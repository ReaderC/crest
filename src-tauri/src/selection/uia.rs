//! Reading the selection through UI Automation: what the focused element, its
//! ancestors and a bounded scan of its descendants can establish about the
//! selection and the password state, before any copy is simulated. Windows only;
//! the string judgements live in password.rs.

#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::Duration;

#[cfg(windows)]
use super::password::{aria_label_says_password, container_says_password, document_focus, field_says_password, help_says_password, label_says_password, password_variant_answer};

/// What UI Automation could establish about the focused element.
#[cfg(windows)]
pub(super) enum Uia {
    /// The selection, read directly, from a field confirmed not to be a password field.
    Text(String),
    /// Nothing is selected, so nothing is read or copied and the simulated copy is skipped: UI
    /// Automation positively reports no selection (the text pattern supports selection and every
    /// range it returns is degenerate, with no pattern on the focused chain unable to answer, and
    /// the focus is neither a document nor a custom control: a focused document's degenerate
    /// empty range is not trusted, see document_focus, and a canvas editor's is not either),
    /// a degenerate range's text is whitespace alone under the same conditions (a range with
    /// extent whose text is whitespace is not answered here; the copy fallback decides and
    /// still answers empty), or the focus holds no text selection at all (a menu, the desktop's
    /// icon list). An empty selection carries no password state worth confirming (there is
    /// nothing to refuse), so this says nothing about the field; a selection that exists but
    /// cannot be confirmed is `Unconfirmed`.
    Empty,
    /// A password field: refused.
    Password,
    /// The password state could not be confirmed (timeout, failed query): refused, fail-closed.
    Unconfirmed,
    /// A selection exists and its ranges were confirmed not to be a password field's, but the
    /// text a direct read would return cannot be trusted to be the selection alone: the range
    /// spans several interactive elements inside a plain container, the shape of a provider
    /// widening the range to neighbouring elements the user did not select. No text is carried
    /// here, so none can be sent by mistake; the caller falls back to the simulated copy, which
    /// copies the selection itself under its usual gates, and refuses with its own error where
    /// the copy is refused.
    Imprecise,
    /// No text was read and the caller copies instead. The confirmation behind it depends on
    /// the route: a selection found with direct reading off was confirmed by every range's
    /// enclosing element; a selection no pattern could answer about was confirmed only by the
    /// focused element itself. Another element's pattern answering for a selection is taken at
    /// its own ranges' confirmation, without proving it is the same selection an earlier
    /// pattern could not confirm; an unconfirmed answer is remembered and still refuses where
    /// nothing readable replaced it.
    Copy,
}

/// The selection through UI Automation's TextPattern, on its own thread with a short wait: a hung app
/// must not hold the shortcut (the thread is left to finish on its own then). A timeout is Unconfirmed,
/// never a licence to copy. The password check runs even with direct reading switched off (`read`
/// false): copying a password field's selection is no better, so the ancestor walk below then only
/// establishes the enclosing element's password state and reads no text.
/// Reads still running, including ones the caller already gave up on: a hung app's thread is
/// left to finish, and repeated presses must not pile up abandoned threads without bound.
#[cfg(windows)]
static UIA_IN_FLIGHT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

#[cfg(windows)]
struct UiaInFlight;

#[cfg(windows)]
impl Drop for UiaInFlight {
    fn drop(&mut self) {
        UIA_IN_FLIGHT.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

#[cfg(windows)]
pub(super) fn uia_selection(read: bool) -> Uia {
    use std::sync::atomic::Ordering;
    if UIA_IN_FLIGHT.fetch_add(1, Ordering::SeqCst) >= 4 {
        UIA_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        return Uia::Unconfirmed;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let _in_flight = UiaInFlight;
        let _ = tx.send(uia_read(read));
    });
    rx.recv_timeout(Duration::from_millis(300)).unwrap_or(Uia::Unconfirmed)
}

#[cfg(windows)]
#[derive(PartialEq)]
enum Pw {
    Yes,
    No,
    Unknown,
}

#[cfg(windows)]
fn uia_read(read: bool) -> Uia {
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows::Win32::System::Variant::{VariantClear, VariantToBoolean, VariantToString, VT_BOOL};
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker, UIA_AriaPropertiesPropertyId, UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId, UIA_CustomControlTypeId, UIA_EditControlTypeId, UIA_FullDescriptionPropertyId, UIA_GroupControlTypeId, UIA_HelpTextPropertyId, UIA_IsPasswordPropertyId, UIA_LegacyIAccessibleNamePropertyId, UIA_NamePropertyId, UIA_PaneControlTypeId, UIA_TextControlTypeId, UIA_PROPERTY_ID};
    // The element or one of its parents is a password field: in a browser the focused element is often a
    // wrapper around the input, and the selection's enclosing element can sit inside it either way.
    // A parent answering true therefore vetoes at any depth, but a parent answering false confirms
    // nothing about the element itself (a document or a form around a password field answers false
    // too), so No is only the element's own readable false, and an element that never answers is
    // Unknown, not No, however its parents answered. The Ex query with the default ignored is what
    // makes that distinction: the plain query answers the property's default (false) for an element
    // whose provider does not support IsPassword at all, which would read as its own No; ignored, it
    // answers VT_EMPTY instead. The variant's type is checked before converting, because
    // VariantToBoolean turns VT_EMPTY into false with S_OK: converted blindly, "never answered"
    // would read as the element's own No. Only a VT_BOOL is an answer (password_variant_answer);
    // anything else leaves the element Unknown. The price is refusing a copy from a text field
    // whose provider never answers (a chat box in a browser answers false itself, so it is
    // unaffected), and that is the fail-closed side to err on. A window/pane frame is refused
    // the copy on the same shape unless a pattern on the focused chain positively answered
    // empty or a descendant's selection was confirmed on its own ranges: an embedded terminal
    // or a remote desktop looks exactly like a self-drawn chat client there, and Ctrl+C in one
    // of those stops a command.
    unsafe fn is_password(automation: &IUIAutomation, element: &IUIAutomationElement) -> Pw {
        unsafe {
            let mut own_no = false;
            let mut current = element.clone();
            let walker = automation.ControlViewWalker().ok();
            for depth in 0..16 {
                if let Ok(mut value) = current.GetCurrentPropertyValueEx(UIA_IsPasswordPropertyId, true) {
                    let answered = value.Anonymous.Anonymous.vt == VT_BOOL;
                    if answered {
                        if let Ok(b) = VariantToBoolean(&value) {
                            if password_variant_answer(value.Anonymous.Anonymous.vt.0, b.as_bool()) == Some(true) {
                                let _ = VariantClear(&mut value);
                                return Pw::Yes;
                            }
                            if depth == 0 {
                                own_no = true;
                            }
                        }
                    }
                    let _ = VariantClear(&mut value);
                }
                let Some(walker) = &walker else { break };
                let Ok(parent) = walker.GetParentElement(&current) else { break };
                current = parent;
            }
            if own_no { Pw::No } else { Pw::Unknown }
        }
    }

    unsafe fn prop_text(element: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> String {
        unsafe {
            let Ok(mut value) = element.GetCurrentPropertyValue(id) else { return String::new() };
            let mut buf = [0u16; 512];
            let text = if VariantToString(&value, &mut buf).is_ok() {
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                String::from_utf16_lossy(&buf[..end])
            } else {
                String::new()
            };
            let _ = VariantClear(&mut value);
            text
        }
    }
    unsafe fn control_type(element: &IUIAutomationElement) -> i32 {
        unsafe { element.CurrentControlType().map_or(0, |t| t.0) }
    }
    // The strings judged are gathered here; what they say is the pure field_says_password /
    // container_says_password in password.rs.
    unsafe fn names_itself(element: &IUIAutomationElement, container: bool) -> bool {
        unsafe {
            if container {
                return container_says_password(
                    &prop_text(element, UIA_NamePropertyId),
                    &prop_text(element, UIA_AutomationIdPropertyId),
                    &prop_text(element, UIA_ClassNamePropertyId),
                );
            }
            // Gathered one at a time, as before, so a field that names itself at once costs one
            // property read, not seven. Name and legacy name are names, judged strictly; help
            // text and full description are prose unless short, and only the aria label value
            // is a name (help_says_password, aria_label_says_password in password.rs).
            for id in [UIA_NamePropertyId, UIA_LegacyIAccessibleNamePropertyId] {
                if field_says_password(&[&prop_text(element, id)], &[]) {
                    return true;
                }
            }
            for id in [UIA_HelpTextPropertyId, UIA_FullDescriptionPropertyId] {
                if help_says_password(&prop_text(element, id)) {
                    return true;
                }
            }
            if aria_label_says_password(&prop_text(element, UIA_AriaPropertiesPropertyId)) {
                return true;
            }
            for id in [UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId] {
                if field_says_password(&[], &[&prop_text(element, id)]) {
                    return true;
                }
            }
            if let Ok(label) = element.CurrentLabeledBy() {
                if field_says_password(&[&prop_text(&label, UIA_NamePropertyId)], &[]) {
                    return true;
                }
            }
            false
        }
    }
    // One wrapper around the field: how many edit fields it holds (stopping past one, which already
    // disqualifies it) and whether a bare text label inside it says password. Bare means the text
    // sits under plain containers only: text inside the field itself is its typed content, inside a
    // button, link or list item a caption or a title, and none of those labels this field. A label
    // is short, too; a sentence mentioning passwords is prose. The scan must also finish: a wrapper
    // too large to scan whole is a page region, not a field wrapper, and a truncated count cannot
    // prove this is its sole edit, nor that the one edit seen is this field, so it disqualifies
    // itself however the part seen looked. A label, an input wrap, an eye toggle and a hint fit
    // well inside the cap; a conversation, a sidebar or a login area elsewhere on the page do not.
    unsafe fn wrapper(automation: &IUIAutomation, walker: &IUIAutomationTreeWalker, root: &IUIAutomationElement, field: &IUIAutomationElement) -> (usize, bool) {
        unsafe {
            let mut edits = 0;
            let mut own = false;
            let mut labelled = false;
            // (element, depth, bare)
            let mut stack = vec![(root.clone(), 0usize, true)];
            let mut seen = 0;
            while let Some((element, depth, bare)) = stack.pop() {
                seen += 1;
                if seen > 24 {
                    return (2, false);
                }
                let kind = control_type(&element);
                match kind {
                    t if t == UIA_EditControlTypeId.0 => {
                        edits += 1;
                        if edits > 1 {
                            return (edits, labelled);
                        }
                        own = automation.CompareElements(&element, field).is_ok_and(|same| same.as_bool());
                    }
                    t if t == UIA_TextControlTypeId.0 && bare => {
                        if label_says_password(&prop_text(&element, UIA_NamePropertyId)) {
                            labelled = true;
                        }
                    }
                    _ => {}
                }
                if depth < 4 {
                    // The root is the wrapper being judged, so its own kind does not taint the
                    // label under it: a native dialog's window root holds the label and the
                    // field side by side. Below the root only plain containers keep a text
                    // bare. Depth 4, not 3, so a second edit nested one container deeper is
                    // still counted against the sole-edit rule; the 24-element cap is what
                    // bounds the scan either way.
                    let bare = depth == 0 || (bare && matches!(kind, t if t == UIA_GroupControlTypeId.0 || t == UIA_PaneControlTypeId.0 || t == UIA_CustomControlTypeId.0));
                    if let Ok(mut child) = walker.GetFirstChildElement(&element) {
                        loop {
                            stack.push((child.clone(), depth + 1, bare));
                            // Disqualify as soon as the queued elements alone pass the cap, instead
                            // of enumerating every sibling of a page region first: seen plus queued
                            // is a floor on the finished scan, so the verdict is already (2, false).
                            if seen + stack.len() > 24 {
                                return (2, false);
                            }
                            match walker.GetNextSiblingElement(&child) {
                                Ok(next) => child = next,
                                Err(_) => break,
                            }
                        }
                    }
                }
            }
            // The sole edit seen must be this field: a wrapper whose one visible edit is some other
            // field, with this one below the scanned depth, labels that field, not this one.
            (if own { edits } else { 2 }, labelled)
        }
    }
    unsafe fn looks_like_password(automation: &IUIAutomation, element: &IUIAutomationElement) -> bool {
        unsafe {
            if control_type(element) != UIA_EditControlTypeId.0 {
                return false;
            }
            if names_itself(element, false) {
                return true;
            }
            let Ok(walker) = automation.ControlViewWalker() else { return false };
            let mut current = element.clone();
            // Two levels: a label beside the field, or beside the wrap around it. Higher than that
            // is the form, the page region or the conversation, whose text says nothing about
            // this field; a field marked only from that far out still names itself or is labelled
            // by reference, both checked above.
            for _ in 0..2 {
                let Ok(parent) = walker.GetParentElement(&current) else { break };
                // Only a plain container can be a field wrapper: a document naming itself is
                // the page talking, not this field. A window parent is the native-dialog
                // shape, label and field side by side under the dialog, so its bare label
                // counts; the window's own name never does, as a title naming the app or
                // the dialog says nothing about this field.
                let parent_kind = control_type(&parent);
                if matches!(parent_kind, t if t == UIA_GroupControlTypeId.0 || t == UIA_PaneControlTypeId.0 || t == UIA_CustomControlTypeId.0 || t == 50032) {
                    // 50032: Window
                    let (edits, labelled) = wrapper(automation, &walker, &parent, element);
                    if edits == 1 && (labelled || (parent_kind != 50032 && names_itself(&parent, true))) {
                        return true;
                    }
                }
                current = parent;
            }
            false
        }
    }
/// What one element's text pattern could say about the selection.
#[cfg(windows)]
enum Sel {
    /// The selection, read only after every range's enclosing element confirmed it is no
    /// password field. No other element's answer substitutes for a range's own: the focused
    /// element is often a wrapper around the field, and its false says nothing about the
    /// field a range came from.
    Text(String),
    /// Direct reading is off: a selection exists, no text was read, and every range's
    /// enclosing element confirmed it is no password field, so the copy may go ahead.
    Selection,
    Empty,
    Password,
    /// A selection exists but some range's password state could not be confirmed (its
    /// enclosing element could not be reached, or would not answer): no text was read and
    /// no copy is cleared on this element's word. The caller remembers it and refuses
    /// unless another element's pattern answers with a selection confirmed on its own
    /// ranges; that it is the same selection is not proven, only that what would be read
    /// or copied was confirmed where it was found (fail-closed).
    Unconfirmed,
    /// The ranges were confirmed, but a direct read cannot be trusted to return the
    /// selection alone (see Uia::Imprecise): no text was read. The caller remembers it
    /// while looking for a narrower pattern that can answer exactly, and otherwise
    /// answers Imprecise so the copy fallback decides.
    Imprecise,
    /// A pattern is there but cannot answer about the selection: no ranges at all, ranges
    /// with extent but no readable text, a caret range from a pattern that does not claim
    /// to track selection, or a provider that throws. A selection may exist where this
    /// pattern cannot see it (spanning elements, aria-hidden), so on the focused chain
    /// this vetoes another element's Empty: that Empty may be a wrapper's caret, not the
    /// selection's absence. The copy fallback then decides, under its usual gates.
    Unseen,
    /// No pattern: try the next ancestor.
    None,
}

#[cfg(windows)]
fn read_selection(automation: &windows::Win32::UI::Accessibility::IUIAutomation, element: &windows::Win32::UI::Accessibility::IUIAutomationElement, read: bool, document_empty_copies: bool, started: std::time::Instant) -> Sel {
    use windows::core::Interface;
    use windows::Win32::UI::Accessibility::{IUIAutomationTextPattern, SupportedTextSelection_None, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, UIA_TextPatternId};
    // The caller's wait is 300 ms and no single provider call can be interrupted, so the
    // budget is checked between calls: past it, this pattern answers Unconfirmed rather
    // than starting another round of cross-process calls whose answer would arrive after
    // the caller already refused. A single call running past the budget is the residue;
    // the caller's timeout covers it and the in-flight cap bounds the abandoned threads.
    let over_budget = || started.elapsed() > Duration::from_millis(250);
    unsafe {
        let Ok(pattern) = element.GetCurrentPattern(UIA_TextPatternId).and_then(|p| p.cast::<IUIAutomationTextPattern>()) else {
            return Sel::None;
        };
        // A control that does not support text selection cannot say there is none: its empty answer
        // would be a guess, and the copy fallback is what reads such apps. Only a pattern that
        // claims selection support (single or multiple) may report Empty below; reading actual
        // selected text goes on either way, as before.
        let supports_selection = matches!(pattern.SupportedTextSelection(), Ok(supported) if supported != SupportedTextSelection_None);
        // A provider may throw on the first GetSelection while its selection settles (a
        // terminal's does); one immediate retry costs nothing next to the walk.
        // A pattern that cannot answer may still be a password field's: its owner answering
        // password refuses before the unseen verdict below can clear a copy fallback.
        macro_rules! unseen {
            () => {
                if is_password(&automation, element) == Pw::Yes || looks_like_password(&automation, element) {
                    Sel::Password
                } else {
                    Sel::Unseen
                }
            };
        }
        let ranges = match pattern.GetSelection().or_else(|_| pattern.GetSelection()) {
            Ok(ranges) => ranges,
            Err(_) => return unseen!(),
        };
        let Ok(count) = ranges.Length() else {
            return unseen!();
        };
        if count < 1 {
            // No ranges at all is not a positive "nothing selected": Chromium's text
            // provider returns an empty array both for no selection and for a selection
            // spanning multiple elements (a heading built from animated word spans,
            // aria-hidden under an aria-label, is exactly that), and the two cannot be
            // told apart here. Answering Empty would trust a guess and kill the copy
            // fallback that reads such a selection; answering Unseen lets the walk and
            // the descendant scan look for a pattern that can answer, and the copy
            // decide where none can. A truly empty selection still answers Empty from
            // the degenerate caret range below, which is the positive form, but only
            // where no pattern on the focused chain answered Unseen: a wrapper above
            // this document can report its own degenerate caret while the selection
            // sits in the part this pattern cannot see, and that Empty must not win.
            return unseen!();
        }
        if count > 16 {
            // More ranges than will be confirmed one by one: confirming the first 16 and
            // reading or copying the rest unchecked would let an unconfirmed range (a
            // revealed password among them) through, and reading only the first 16 would
            // silently truncate. The whole selection is unconfirmed instead; the owner
            // answering password still refuses as a password.
            if is_password(&automation, element) == Pw::Yes || looks_like_password(&automation, element) {
                return Sel::Password;
            }
            return Sel::Unconfirmed;
        }
        // With nothing selected, GetSelection returns the degenerate range at the insertion point:
        // start and end at the same place. Every range degenerate is a positive "nothing selected"
        // from a pattern that claims to support selection, answered at once and whatever the
        // field is: nothing is selected, so there is nothing to refuse as a password and no
        // descendant scan may overrule it with a password field elsewhere in the form. A range
        // that will not compare, or one with extent (whitespace, an embedded object), is not
        // degenerate and goes through the confirmation below.
        // A pattern reporting SupportedTextSelection_None (a terminal's text pattern does)
        // returns the caret range even while text is visibly selected, so with reading on its
        // degenerate range is not taken on the endpoint comparison alone: the range's own text
        // below is the evidence, and the password check still runs before any text is read.
        // With direct reading off there is no text evidence to consult, and a degenerate range
        // is taken as nothing selected even from such a pattern (a browser document does, over
        // a caret range): answering otherwise fell through to a simulated copy of an empty
        // selection. A terminal is not hurt by this: its Empty is turned into the manual-copy
        // card by the terminal gate in capture_selection, never into a copy. A focused document
        // is the exception either way (document_focus): its degenerate range may sit over a
        // selection it cannot see, so it goes through the password confirmation below and
        // clears the copy fallback like a selection that exists.
        let mut degenerate = true;
        for index in 0..count {
            match ranges.GetElement(index).and_then(|range| range.CompareEndpoints(TextPatternRangeEndpoint_Start, &range, TextPatternRangeEndpoint_End)) {
                Ok(0) => {}
                _ => {
                    degenerate = false;
                    break;
                }
            }
        }
        if degenerate && !document_empty_copies && (supports_selection || !read) {
            return Sel::Empty;
        }
        // A selection exists: only now does its password state matter, and an empty one above
        // is answered as empty whatever the field is. Every range that will be read or copied
        // is confirmed on its own enclosing element first: a multi-range selection can span
        // controls, and the first range's answer says nothing about the rest. A positive
        // password answer refuses; an enclosing element that cannot be reached, or will not
        // answer, leaves the selection unconfirmed and no text is read at all: another
        // element's false (the focus, a wrapper, the pattern's owner) must not clear a range
        // whose own field could not be asked. The pattern's owner answering password itself
        // refuses too, whatever its ranges' enclosing elements say.
        if over_budget() {
            return Sel::Unconfirmed;
        }
        if is_password(&automation, element) == Pw::Yes || looks_like_password(&automation, element) {
            return Sel::Password;
        }
        let mut checked = Vec::new();
        let mut enclosing_kinds = Vec::new();
        for index in 0..count {
            if over_budget() {
                return Sel::Unconfirmed;
            }
            let Ok(range) = ranges.GetElement(index) else {
                return Sel::Unconfirmed;
            };
            let Ok(enclosing) = range.GetEnclosingElement() else {
                return Sel::Unconfirmed;
            };
            match is_password(&automation, &enclosing) {
                Pw::Yes => return Sel::Password,
                Pw::No => {}
                Pw::Unknown => return Sel::Unconfirmed,
            }
            // A control type that will not answer (0) is unknown, not "not an edit": the
            // revealed-password heuristic judges only edits, so an enclosing element whose
            // kind cannot be told apart from one is unconfirmed, fail-closed.
            let enclosing_kind = control_type(&enclosing);
            if enclosing_kind == 0 {
                return Sel::Unconfirmed;
            }
            if looks_like_password(&automation, &enclosing) {
                return Sel::Password;
            }
            checked.push(range);
            enclosing_kinds.push(enclosing_kind);
        }
        if !read {
            // The copy copies the selection itself, so a range widened past it (below)
            // cannot leak neighbouring text on this route and needs no defence here.
            return Sel::Selection;
        }
        if !degenerate {
            // A provider can widen a range past the selection to neighbouring elements
            // (Chromium does over a page header: one word selected, the range covering the
            // links beside it, its enclosing element an unnamed group that confirms
            // nothing about the contents). The children the range spans are the signal
            // shaped like the fault: a range over several interactive elements inside a
            // plain container is not read, however clean its enclosing element answered.
            // Only a group or custom enclosing element is checked this way, so a document,
            // an edit field, a text element and a terminal control (whose range spans no
            // interactive children) keep their direct read; a legitimate selection across
            // links in a paragraph falls back to the copy, which copies exactly what was
            // selected, at the price of the clipboard round trip. The children are also
            // password-checked before any text is read, so a revealed password or code
            // field the range widened over refuses instead of riding along. The threshold
            // (two interactive children, at most 32 children checked) is the part to tune
            // from on-device probes of what providers report for widened and legitimate
            // ranges. GetChildren or its length failing is not read as "no children":
            // the check that exists to confirm the range could not run, so the range
            // answers Imprecise and the copy decides, fail-closed like a child element
            // that will not answer below. Reporting no children at all is an answer,
            // and reads as before.
            for (range, enclosing_kind) in checked.iter().zip(&enclosing_kinds) {
                if !matches!(*enclosing_kind, t if t == UIA_GroupControlTypeId.0 || t == UIA_CustomControlTypeId.0) {
                    continue;
                }
                let Ok(children) = range.GetChildren() else { return Sel::Imprecise };
                let Ok(child_count) = children.Length() else { return Sel::Imprecise };
                if child_count > 32 {
                    // Too many children to confirm: imprecise, like the other
                    // child-check failures, so a refused copy answers with
                    // the imprecise card rather than the gate's own reason.
                    return Sel::Imprecise;
                }
                // Count first, password-check second. Two or more interactive children
                // already settle it: the copy fallback copies only the selection, so a
                // password neighbour cannot ride along and need not be confirmed first.
                // Checking every child up front also spends the read budget on ancestor
                // walks for children the count alone would have dismissed, and a budget
                // blown there answered Unconfirmed where the copy would have read the
                // selection exactly (the GitHub header in a normal window).
                let mut interactive = 0;
                let mut kinds = Vec::new();
                for index in 0..child_count {
                    if over_budget() {
                        return Sel::Imprecise;
                    }
                    let Ok(child) = children.GetElement(index) else {
                        return Sel::Imprecise;
                    };
                    let child_kind = control_type(&child);
                    kinds.push(child_kind);
                    // Button, Edit, Hyperlink, ListItem, MenuItem, TabItem: the controls a
                    // widened range picks up beside the selection. Text and plain
                    // containers do not count; a paragraph's spans are not neighbours
                    // leaking in.
                    if matches!(child_kind, 50000 | 50004 | 50005 | 50007 | 50011 | 50019) {
                        interactive += 1;
                        if interactive >= 2 {
                            return Sel::Imprecise;
                        }
                    }
                }
                // Fewer than two interactive children: this range may still be read, so
                // every child it spans is password-checked before any text is taken. A
                // container child (group, pane, custom, or a kind that will not answer)
                // is not checked through: the password walk goes up from an element,
                // never down into it, so a revealed password field wrapped in such a
                // container would answer clean and ride along. Rather than scan down
                // into every container a range spans, a container child makes the
                // range Imprecise and the copy, which takes the selection alone,
                // decides. A paragraph's own spans report as text, not containers, so
                // ordinary prose keeps its direct read; a selection the provider
                // reports through wrapper containers pays the clipboard round trip,
                // and where the copy is refused it answers imprecise instead of
                // reading text nobody confirmed.
                if kinds.iter().any(|kind| matches!(*kind, t if t == UIA_GroupControlTypeId.0 || t == UIA_PaneControlTypeId.0 || t == UIA_CustomControlTypeId.0 || t == 0)) {
                    return Sel::Imprecise;
                }
                for (index, child_kind) in kinds.iter().enumerate() {
                    if over_budget() {
                        return Sel::Imprecise;
                    }
                    let Ok(child) = children.GetElement(index as i32) else {
                        return Sel::Imprecise;
                    };
                    let child_pw = is_password(&automation, &child);
                    if child_pw == Pw::Yes || looks_like_password(&automation, &child) {
                        return Sel::Password;
                    }
                    if child_pw == Pw::Unknown && *child_kind == UIA_EditControlTypeId.0 {
                        return Sel::Unconfirmed;
                    }
                }
            }
        }
        // One past the tool's 5,000-character limit, so an over-long selection still reads as over-long
        // there without hauling the whole of it through first. Whitespace alone is no selection
        // to translate, answered as empty rather than copied where the range is degenerate (below).
        // Some providers (Windows Terminal's TermControl) throw on GetText(5001) while the
        // selection is perfectly readable another way: a cloned range bounded the same way is
        // tried before the unbounded GetText(-1), and only the head of that answer is kept
        // here (the provider still builds the whole string on its side; that allocation is
        // the residue). Every range here was confirmed above, so these retries read no
        // unchecked field. A range that will not read at all while others did is not a
        // partial selection to translate: it answers Unseen and the copy decides whole.
        let mut read_any = false;
        let mut failed = false;
        let mut collected = String::new();
        for range in &checked {
            if over_budget() {
                return Sel::Unconfirmed;
            }
            let text = range
                .GetText(5001)
                .or_else(|_| range.Clone().and_then(|clone| clone.GetText(5001)))
                .or_else(|_| range.GetText(-1))
                .or_else(|_| range.Clone().and_then(|clone| clone.GetText(-1)));
            match text {
                Ok(text) => {
                    read_any = true;
                    if !collected.is_empty() {
                        collected.push('\n');
                    }
                    // 5,001 characters are at most 10,002 UTF-16 units; keeping that head
                    // preserves the over-long verdict without copying a huge selection whole.
                    let units: &[u16] = &text;
                    collected.push_str(&String::from_utf16_lossy(&units[..units.len().min(10_004)]));
                    if collected.chars().count() > 5001 {
                        break;
                    }
                }
                Err(_) => failed = true,
            }
        }
        if failed && collected.chars().count() <= 5001 {
            return Sel::Unseen;
        }
        if collected.trim().is_empty() {
            // Empty is a positive answer only from a degenerate range: start and end
            // at the same place, with no text. A non-degenerate range with no readable
            // text is a selection the direct read cannot get the text of (a browser
            // heading built from split or animated spans reports ranges with extent
            // whose GetText comes back empty, while ordinary menu text on the same
            // page reads fine), so that empty text must not kill the copy fallback,
            // which reads the selection the pattern could not. It answers Unseen and
            // lets the walk, then the copy, decide; every range was password-checked
            // above, and a terminal's copy is refused by its gate either way. A
            // degenerate range on a pattern reporting SupportedTextSelection_None is
            // likewise no positive answer: that pattern does not claim to track the
            // selection at all, so its caret range says nothing about a selection in
            // a part of the page it cannot see, and answers Unseen for the same reason.
            // A focused document's degenerate empty range is the remaining shape, and it
            // is not trusted either (document_focus): the same positive form covers a
            // selection inside an aria-hidden region or spanning animated word spans,
            // which the document's provider excludes while Ctrl+C copies it, and no
            // range evidence tells that from a truly empty selection. Every range was
            // confirmed above, so it clears the copy fallback directly; a truly empty
            // selection copies nothing and still answers empty, just slower.
            if read_any && degenerate && supports_selection && document_empty_copies {
                Sel::Selection
            } else if read_any && degenerate && supports_selection {
                Sel::Empty
            } else {
                Sel::Unseen
            }
        } else {
            Sel::Text(collected.chars().take(5001).collect())
        }
    }
}

    unsafe {
        let started = std::time::Instant::now();
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(automation) = CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) else {
            return Uia::Unconfirmed;
        };
        let Ok(focused) = automation.GetFocusedElement() else {
            return Uia::Unconfirmed;
        };
        let focused_pw = is_password(&automation, &focused);
        if focused_pw == Pw::Yes || looks_like_password(&automation, &focused) {
            return Uia::Password;
        }
        // Focus that holds no text selection: the desktop's icon list (a simulated copy there
        // would take files, not text), a menu (Alt alone opened it), and a list, tree or data
        // item. An item is not a text selection: in a password manager Ctrl+C on an entry
        // copies its password, in a file manager it copies files, and neither may reach the
        // card or a translation service. With no readable selection on any ancestor these
        // answer "nothing selected", not a copy and not a password refusal; the copy gates
        // in capture.rs never see them. A real text selection inside such an item (renaming, an
        // editor in a cell) is still read directly by the walk below when direct reading is on; only
        // the simulated copy is refused, and with direct reading off the answer is empty
        // at once rather than a copy that cannot be told from the entry itself.
        // Asked once: a control type that will not answer is 0, unknown, and the verdict
        // below treats it as such rather than as a kind that holds no selection.
        let focused_kind = control_type(&focused);
        let window_pane_focus = matches!(focused_kind, 50032 | 50033);
        let no_text_focus = prop_text(&focused, UIA_ClassNamePropertyId) == "SysListView32"
            || matches!(focused_kind, 50007 | 50008 | 50009..=50011 | 50023 | 50024 | 50028 | 50029);
        // ListItem, List, Menu, MenuBar, MenuItem, Tree, TreeItem, DataGrid, DataItem
        if !read && no_text_focus {
            return Uia::Empty;
        }
        // The focused element often exposes no text pattern of its own (a browser's document
        // wrapper, a pane around the text): the selection lives on an ancestor. Walk up looking
        // for one that can answer, so a readable selection is read directly and never reaches
        // the simulated-copy gates (terminal, image clipboard) in capture.rs. The walk runs with direct
        // reading off too, reading no text then: the focused element alone cannot clear the copy,
        // because it is often a wrapper around the field and the selection's enclosing element is
        // the field itself, whose own answer is the one that counts.
        let walker = automation.ControlViewWalker().ok();
        let mut current = focused.clone();
        let mut saw_empty = false;
        let mut saw_unseen = false;
        let mut saw_unconfirmed = false;
        let mut saw_imprecise = false;
        // Whether any text pattern on the focused chain answered at all, and whether
        // the focused element itself, an edit field, reported a degenerate range:
        // both decide the verdict below.
        let mut pattern_answered = false;
        let mut focused_edit_empty = false;
        // A self-drawn editor (a canvas, a custom control) reports no selection of its own;
        // an ancestor document's degenerate range must not then kill the copy fallback that
        // reads it, and neither may its own. A focused document's degenerate empty range is
        // not trusted either (document_focus): it is the same shape over a selection the
        // document cannot see. Every other focus keeps its positive empty answer.
        let focused_document = document_focus(focused_kind);
        let empty_trusted = focused_kind != 50025 && !focused_document; // Custom
        for step in 0..16 {
            // The caller's wait is 300 ms: an empty answer already in hand beats timing out
            // into a password refusal while walking further ancestors, unless a pattern on
            // the chain already answered Unseen, which vetoes that Empty below and makes
            // the rest of the walk worth finishing.
            if saw_empty && !saw_unseen && started.elapsed() > Duration::from_millis(200) {
                break;
            }
            // Only the focused element itself, when it is a document, gets its degenerate
            // empty range turned into a copy clearance; an ancestor document's empty answer
            // over a focused edit stays an empty answer, so an empty input does not copy.
            let answer = read_selection(&automation, &current, read, focused_document && step == 0, started);
            // Only an Empty counts as a pattern answering here (Text and Selection return
            // below): Unseen is a pattern that cannot answer about the selection, which is
            // the shape a terminal-type pattern reports, so it does not clear a window/pane
            // frame for the copy fallback.
            if matches!(answer, Sel::Empty) {
                pattern_answered = true;
            }
            if step == 0 && focused_kind == 50004 && matches!(answer, Sel::Empty) {
                focused_edit_empty = true;
            }
            match answer {
                // Every range was confirmed by its own enclosing element before any text
                // was read (see read_selection); nothing here needs the focused element's
                // answer, and an unconfirmed selection is never cleared by it.
                Sel::Text(text) => return Uia::Text(text),
                Sel::Selection => return Uia::Copy,
                Sel::Unconfirmed => saw_unconfirmed = true,
                // Remembered, not answered yet: a farther pattern may report the same
                // selection narrowly enough to read exactly.
                Sel::Imprecise => saw_imprecise = true,
                Sel::Password => return Uia::Password,
                Sel::Empty => saw_empty = empty_trusted,
                Sel::Unseen => saw_unseen = true,
                Sel::None => {}
            }
            let Some(walker) = &walker else { break };
            let Ok(parent) = walker.GetParentElement(&current) else { break };
            current = parent;
        }
        // The selection may live below the focus, not on it or an ancestor: a terminal window's
        // frame holds the terminal control as a child, and that child's text pattern is the one
        // exposing the selection. A bounded descendant scan (breadth-first, depth 8, 128
        // elements, budget checked between elements against the caller's 300 ms; a single
        // provider call can still overrun it) looks for a pattern with a real selection. It
        // runs only where the walk left the selection's whereabouts open: a window, pane,
        // custom or no-text focus, an Unseen, Unconfirmed or Imprecise answer on the chain,
        // or no trusted Empty at all. A trusted Empty from the focused chain is not scanned
        // past: the descendants of a login form hold its password field, and finding a
        // selection there when the user selected nothing in the focused field would refuse
        // (or read) on an answer that was never the user's selection. The focused edit's own
        // Empty is trusted the same way even where the chain answered Unseen.
        let trusted_empty = saw_empty && !saw_unseen;
        let scan_descendants = !focused_edit_empty
            && (window_pane_focus || focused_kind == 50025 || no_text_focus || saw_unseen || saw_unconfirmed || saw_imprecise || !trusted_empty);
        if scan_descendants {
            if let Some(walker) = &walker {
                // Breadth-first, so a shallow terminal control is reached before a deep tab strip
                // eats the budget; a window frame's control tree (tabs, panes, the terminal) is
                // deeper and wider than 3 levels / 32 elements. The cap is 128, not more: every
                // element costs cross-process UIA calls while the capture lock is held, and the
                // common terminal case needs no scan at all: Windows Terminal focuses the
                // TermControl itself, which the ancestor walk above already read. This scan is
                // only for a frame focus, where the control sits a few levels down.
                let mut queue = std::collections::VecDeque::from([(focused.clone(), 0usize)]);
                let mut seen = 0;
                while let Some((element, depth)) = queue.pop_front() {
                    seen += 1;
                    if seen > 128 || started.elapsed() > Duration::from_millis(200) {
                        break;
                    }
                    if depth > 0 {
                        match read_selection(&automation, &element, read, false, started) {
                            // A descendant's selection stands on its own ranges'
                            // confirmation alone: the focused frame's answer, whatever
                            // it was, does not clear a field below it, and a descendant
                            // answering password itself was refused in read_selection.
                            Sel::Text(text) => return Uia::Text(text),
                            // A descendant's selection does not clear the copy
                            // where the verdict below would refuse it: window/pane
                            // focus with no pattern on the focused chain answering
                            // is the embedded-terminal shape, and the descendant
                            // holding the selection may be that terminal. Reading
                            // it directly above is still fine; only the copy is not.
                            Sel::Selection if !(window_pane_focus && !pattern_answered) => return Uia::Copy,
                            Sel::Selection => {}
                            Sel::Unconfirmed => saw_unconfirmed = true,
                            Sel::Imprecise => saw_imprecise = true,
                            Sel::Password => return Uia::Password,
                            // Unseen is not tracked here: only the focused chain's
                            // patterns veto an Empty. A page is full of descendant
                            // patterns that cannot answer, and counting them would
                            // distrust every empty answer and copy on every press.
                            Sel::Empty | Sel::Unseen | Sel::None => {}
                        }
                    }
                    if depth < 8 {
                        if let Ok(mut child) = walker.GetFirstChildElement(&element) {
                            loop {
                                queue.push_back((child.clone(), depth + 1));
                                if seen + queue.len() > 128 {
                                    break;
                                }
                                match walker.GetNextSiblingElement(&child) {
                                    Ok(next) => child = next,
                                    Err(_) => break,
                                }
                            }
                        }
                    }
                }
            }
        }
        // The verdict, in order. An unconfirmed selection refuses: no copy is cleared on a
        // range whose field could not be asked, and an imprecise one does not clear it
        // either where the focus kind itself would not answer or a window/pane frame had no
        // pattern answering on its chain, as the copy there may land in an embedded
        // terminal. A no-text focus answers empty over an imprecise descendant: copying
        // there takes the entry, not a selection. An imprecise selection otherwise goes to
        // the copy fallback as Imprecise, never as the widened text.
        // An Empty from the chain is trusted only where no pattern on it answered Unseen:
        // the document that cannot see a cross-element or aria-hidden selection and a
        // wrapper above it reporting its own degenerate caret are both on that chain, and
        // the wrapper's Empty is not evidence about the selection the document could not
        // see. With the veto, the copy fallback decides under its gates (terminal and
        // image/files refused in capture_selection); a truly empty selection there copies
        // nothing, leaves the clipboard as it was, and still answers empty, just slower.
        // The one exception is the focused element itself being an edit field that reported
        // a degenerate range: that is its own "nothing selected", and the page around an
        // iframe answering Unseen does not overrule it, or a web terminal in an iframe gets
        // the Ctrl+C.
        // What is left is a copy on the focused element's own confirmation: no pattern
        // answered, or only patterns that could not answer about the selection. Without
        // that confirmation the copy is refused rather than guessed at, and a window/pane
        // frame with no pattern answering on its chain is refused whatever IsPassword
        // says: Windows answers false for any window with no accessibility of its own, so a
        // terminal inside an IDE, PuTTY inside another program and a remote desktop all
        // report that shape with a plain "no", and there Ctrl+C stops the running command.
        // The same shape a self-drawn chat client reports is therefore refused too until an
        // opt-in switch for such apps exists. An ancestor answering Yes, or a name saying
        // password, has already refused above either way.
        return if saw_unconfirmed || (saw_imprecise && (focused_kind == 0 || (window_pane_focus && !pattern_answered))) {
            Uia::Unconfirmed
        } else if no_text_focus {
            Uia::Empty
        } else if saw_imprecise {
            Uia::Imprecise
        } else if saw_empty && (!saw_unseen || focused_edit_empty) {
            Uia::Empty
        } else if focused_pw == Pw::Unknown || focused_kind == 0 || (window_pane_focus && !pattern_answered) {
            Uia::Unconfirmed
        } else {
            Uia::Copy
        };
    }
}
