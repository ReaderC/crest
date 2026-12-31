//! Reading the selection through UI Automation: what the focused element, its
//! ancestors and a bounded scan of its descendants can establish about the
//! selection and the password state, before any copy is simulated. Windows only;
//! the string judgements live in password.rs.

#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::Duration;

#[cfg(windows)]
use super::password::{container_says_password, document_focus, field_says_password, label_says_password, password_variant_answer};

/// What UI Automation could establish about the focused element.
#[cfg(windows)]
pub(super) enum Uia {
    /// The selection, read directly, from a field confirmed not to be a password field.
    Text(String),
    /// Nothing is selected, so nothing is read or copied and the simulated copy is skipped: UI
    /// Automation positively reports no selection (the text pattern supports selection and every
    /// range it returns is degenerate, with no pattern on the focused chain unable to answer, and
    /// the focus is not a document: a focused document's degenerate empty range is not trusted,
    /// see document_focus),
    /// the selection it returns is whitespace
    /// alone, or the focus holds no text selection at all (a menu, the desktop's icon list). An empty
    /// selection carries no password state worth confirming (there is nothing to refuse), so this
    /// says nothing about the field; a selection that exists but cannot be confirmed is `Unconfirmed`.
    Empty,
    /// A password field: refused.
    Password,
    /// The password state could not be confirmed (timeout, failed query): refused, fail-closed.
    Unconfirmed,
    /// Confirmed not a password field (by the enclosing element itself when a selection was found
    /// with direct reading off, by the focused element itself when no pattern answered), but no
    /// text was read: the caller copies instead.
    Copy,
}

/// The selection through UI Automation's TextPattern, on its own thread with a short wait: a hung app
/// must not hold the shortcut (the thread is left to finish on its own then). A timeout is Unconfirmed,
/// never a licence to copy. The password check runs even with direct reading switched off (`read`
/// false): copying a password field's selection is no better, so the ancestor walk below then only
/// establishes the enclosing element's password state and reads no text.
#[cfg(windows)]
pub(super) fn uia_selection(read: bool) -> Uia {
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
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
    // unaffected), and that is the fail-closed side to err on. A window/pane frame that never
    // answers is refused the same way: an embedded terminal or a remote desktop looks exactly
    // like a self-drawn chat client there, and Ctrl+C in one of those stops a command.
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
            // property read, not seven.
            for id in [UIA_NamePropertyId, UIA_HelpTextPropertyId, UIA_FullDescriptionPropertyId, UIA_LegacyIAccessibleNamePropertyId, UIA_AriaPropertiesPropertyId] {
                if field_says_password(&[&prop_text(element, id)], &[]) {
                    return true;
                }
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
                if depth < 3 {
                    let bare = bare && matches!(kind, t if t == UIA_GroupControlTypeId.0 || t == UIA_PaneControlTypeId.0 || t == UIA_CustomControlTypeId.0);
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
                // Only a plain container can be a field wrapper: a document or window naming
                // itself is the page talking, not this field.
                if matches!(control_type(&parent), t if t == UIA_GroupControlTypeId.0 || t == UIA_PaneControlTypeId.0 || t == UIA_CustomControlTypeId.0) {
                    let (edits, labelled) = wrapper(automation, &walker, &parent, element);
                    if edits == 1 && (labelled || names_itself(&parent, true)) {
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
    /// unless a farther element confirms the same selection (fail-closed).
    Unconfirmed,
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
fn read_selection(automation: &windows::Win32::UI::Accessibility::IUIAutomation, element: &windows::Win32::UI::Accessibility::IUIAutomationElement, read: bool, document_empty_copies: bool) -> Sel {
    use windows::core::Interface;
    use windows::Win32::UI::Accessibility::{IUIAutomationTextPattern, SupportedTextSelection_None, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start, UIA_TextPatternId};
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
        // With nothing selected, GetSelection returns the degenerate range at the insertion point:
        // start and end at the same place. Every range degenerate is a positive "nothing selected",
        // answered at once; a range that will not compare, or one with extent (whitespace, an
        // embedded object), is left to the copy fallback as before. The cap keeps a pathological
        // provider from making the shortcut walk ranges forever; past it, copy decides.
        // A degenerate range is a positive answer only from a pattern that claims to support
        // selection. One reporting SupportedTextSelection_None (a terminal's text pattern does)
        // returns the caret range even while text is visibly selected, so trusting its degenerate
        // range would answer "nothing selected" over a real selection and never reach the direct
        // read the terminal does expose. Such a pattern says nothing here; the walk goes on, and
        // the copy fallback (refused in a terminal, with its own card) decides where it may.
        let mut degenerate = count <= 16;
        for index in 0..count.min(16) {
            match ranges.GetElement(index).and_then(|range| range.CompareEndpoints(TextPatternRangeEndpoint_Start, &range, TextPatternRangeEndpoint_End)) {
                Ok(0) => {}
                _ => {
                    degenerate = false;
                    break;
                }
            }
        }
        if degenerate && !read && !document_empty_copies {
            // With direct reading off there is no text evidence to consult, and a degenerate
            // range is taken as nothing selected even from a pattern reporting
            // SupportedTextSelection_None (a browser document does, over a caret range):
            // answering None there fell through to a simulated copy of an empty selection.
            // A terminal is not hurt by this: its Empty is turned into the manual-copy card
            // by the terminal gate in capture_selection, never into a copy. A focused
            // document is the exception (document_focus): its degenerate range may sit over
            // a selection it cannot see, so it goes through the password confirmation below
            // and clears the copy fallback like a selection that exists.
            return Sel::Empty;
        }
        // With reading on, a degenerate verdict is not taken on the endpoint comparison alone:
        // some providers (a terminal's) compare equal over a real selection, and the range's own
        // text is the evidence. The password check below still runs before any text is read; a
        // range whose text is empty or whitespace then answers Empty as before.
        // A selection exists: only now does its password state matter, and an empty one above
        // is answered as empty whatever the field is. Every range that will be read or copied
        // is confirmed on its own enclosing element first: a multi-range selection can span
        // controls, and the first range's answer says nothing about the rest. A positive
        // password answer refuses; an enclosing element that cannot be reached, or will not
        // answer, leaves the selection unconfirmed and no text is read at all: another
        // element's false (the focus, a wrapper, the pattern's owner) must not clear a range
        // whose own field could not be asked. The pattern's owner answering password itself
        // refuses too, whatever its ranges' enclosing elements say.
        if is_password(&automation, element) == Pw::Yes || looks_like_password(&automation, element) {
            return Sel::Password;
        }
        let mut checked = Vec::new();
        for index in 0..count.min(16) {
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
            if looks_like_password(&automation, &enclosing) {
                return Sel::Password;
            }
            checked.push(range);
        }
        if !read {
            return Sel::Selection;
        }
        // One past the tool's 5,000-character limit, so an over-long selection still reads as over-long
        // there without hauling the whole of it through first. Whitespace alone is no selection
        // to translate, answered as empty rather than copied.
        // Some providers (Windows Terminal's TermControl) throw on GetText(5001) or on the first
        // range while the selection is perfectly readable another way: try every range, an
        // unbounded GetText(-1) truncated here, and a cloned range, before giving up. Every
        // range here was confirmed above, so these retries read no unchecked field.
        let mut read_any = false;
        let mut collected = String::new();
        for range in &checked {
            let text = range
                .GetText(5001)
                .or_else(|_| range.GetText(-1))
                .or_else(|_| range.Clone().and_then(|clone| clone.GetText(-1)));
            if let Ok(text) = text {
                read_any = true;
                if !collected.is_empty() {
                    collected.push('\n');
                }
                collected.push_str(&text.to_string());
                if collected.chars().count() > 5001 {
                    break;
                }
            }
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
        let window_pane_focus = matches!(control_type(&focused), 50032 | 50033);
        let no_text_focus = prop_text(&focused, UIA_ClassNamePropertyId) == "SysListView32"
            || matches!(control_type(&focused), 50007 | 50008 | 50009..=50011 | 50023 | 50024 | 50028 | 50029);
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
        // Whether any text pattern on the focused chain answered at all, and whether
        // the focused element itself, an edit field, reported a degenerate range:
        // both decide the verdict below.
        let mut pattern_answered = false;
        let mut focused_edit_empty = false;
        // A self-drawn editor (a canvas) reports no selection of its own; an ancestor document's
        // degenerate range must not then kill the copy fallback that reads it. A focused
        // document's own degenerate empty range is not trusted either (document_focus): it
        // is the same shape over a selection the document cannot see.
        let focused_document = document_focus(control_type(&focused));
        let empty_trusted = control_type(&focused) != 50025 && !focused_document; // Custom
        let started = std::time::Instant::now();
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
            let answer = read_selection(&automation, &current, read, focused_document && step == 0);
            // Only an Empty counts as a pattern answering here (Text and Selection return
            // below): Unseen is a pattern that cannot answer about the selection, which is
            // the shape a terminal-type pattern reports, so it does not clear a window/pane
            // frame for the copy fallback.
            if matches!(answer, Sel::Empty) {
                pattern_answered = true;
            }
            if step == 0 && control_type(&focused) == 50004 && matches!(answer, Sel::Empty) {
                focused_edit_empty = true;
            }
            match answer {
                // Every range was confirmed by its own enclosing element before any text
                // was read (see read_selection); nothing here needs the focused element's
                // answer, and an unconfirmed selection is never cleared by it.
                Sel::Text(text) => return Uia::Text(text),
                Sel::Selection => return Uia::Copy,
                Sel::Unconfirmed => saw_unconfirmed = true,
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
        // exposing the selection. Before answering Empty or falling to the copy, scan a bounded
        // descendant set (breadth-first, depth 8, 128 elements, inside the caller's 300 ms) for
        // a text pattern with a real selection, even after an ancestor answered empty or
        // unconfirmed, as that answer may be a wrapper's, not the control holding the selection.
        // A password answer there refuses as anywhere; an unconfirmed selection is remembered,
        // not read.
        {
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
                        match read_selection(&automation, &element, read, false) {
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
        // No pattern answered at all (a self-drawn app): the focused element's own confirmation is
        // the only one there is, and without it the copy is refused rather than guessed at. A
        // window/pane frame with no pattern answering is refused whatever IsPassword says:
        // Windows answers false for any window with no accessibility of its own, so a terminal
        // inside an IDE, PuTTY inside another program and a remote desktop all report that
        // shape with a plain "no", and
        // there Ctrl+C stops the running command. The same shape a self-drawn chat client
        // reports is therefore refused too until an opt-in switch for such apps exists. An
        // ancestor answering Yes, or a name saying password, has already refused above either way.
        // An Empty from the chain is trusted only where no pattern on it answered
        // Unseen: the document that cannot see a cross-element or aria-hidden
        // selection and a wrapper above it reporting its own degenerate caret are
        // both on that chain, and the wrapper's Empty is not evidence about the
        // selection the document could not see. With the veto, the copy fallback
        // decides under its gates (password confirmed above, terminal and
        // image/files refused in capture_selection); a truly empty selection there
        // copies nothing, leaves the clipboard as it was, and still answers empty,
        // just slower. The one exception is the focused element itself being an
        // edit field that reported a degenerate range: that is its own "nothing
        // selected", and the page around an iframe answering Unseen does not
        // overrule it, or a web terminal in an iframe gets the Ctrl+C. no_text_focus
        // is not vetoed: a menu or the desktop list holds no selection for a pattern to miss.
        return if saw_unconfirmed {
            Uia::Unconfirmed
        } else if (saw_empty && (!saw_unseen || focused_edit_empty)) || no_text_focus {
            Uia::Empty
        } else if focused_pw == Pw::Unknown
            || (window_pane_focus && !pattern_answered)
        {
            Uia::Unconfirmed
        } else {
            Uia::Copy
        };
    }
}
