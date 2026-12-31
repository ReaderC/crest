//! The password heuristics as pure judgements: what a field, its label or its
//! wrapper says about itself, and the two pure predicates the walk needs beside
//! them (whether an IsPassword variant is an answer, whether a focused document's
//! empty answer can be trusted), all without UI Automation so the tests run
//! anywhere. Gathering the strings is uia.rs; what they mean is decided here.

// A revealed password field loses its mark: the eye toggle on a login form swaps type=password for
// type=text, IsPassword goes false, and the plain text sits there selectable. What still names it a
// password is the field itself (name, automation id, class: "password", "pwd", 密码 …, and a short
// help text or aria label naming it the same way; a long help text is prose about the field, not
// its name, and does not count) or the label beside it. A one-time-code field is the same case: a password manager shows
// its TOTP in a plain text field labelled 验证码 (TOTP) or "Verification code", IsPassword false, and the code is as
// sendable as a password once read, so its names count here too. autocomplete is not exposed through UI Automation, so it cannot help.
// Only an edit field is judged this way, and a label or a named wrapper only counts when the field
// is the sole edit in that wrapper, so the account field of the same form, or a search box whose
// long help text merely mentions passwords, stays usable. A fully custom field with no mark at all
// cannot be told from a normal one; that residue is documented rather than papered over.
// The wrapper side is kept narrow on purpose: a chat composer's ancestors are the conversation
// itself within a level or two, so an unbounded label scan finds the word password in a message,
// a conversation title, a login area elsewhere on the page, or the field's own typed content,
// and refuses a plain chat box. Only the two nearest plain containers, scanned to their end,
// holding a bare short label outside any other control, count (see wrapper). IsPassword
// answering false cannot veto any of this: a revealed field answers false too, and that is
// exactly the case this heuristic exists for. The string judgements are pure and ungated, so
// their tests run off Windows too; only gathering the strings needs UI Automation.
#[cfg_attr(not(windows), allow(dead_code))]
fn says_password(text: &str, loose: bool) -> bool {
    says_password_mode(text, if loose { 1 } else { 0 })
}

/// The tokens a name or identifier splits into, lowercased, each with whether it starts its
/// alphanumeric run. Splits on punctuation, camel humps ("loginPasswordInput"), an uppercase
/// run giving way to lowercase ("PASSWORDInput", "OTPInput": the split falls before the last
/// capital, the one that starts the next word) and letter/digit boundaries ("password1",
/// "confirmPassword2", "pwd1": registration forms number their fields, and the digit is not
/// part of the word). The run-start flag is what keeps a hashed CSS class from telling: in
/// `___uyOtp` or `___uyOtc` the telling token is the tail of a hash run, not a word the
/// identifier starts with, while "otcInput" and the "OTC" of "idTxtBx_SAOTCC_OTC" start
/// their runs. Pure.
fn password_tokens(text: &str) -> Vec<(String, bool)> {
    let chars: Vec<char> = text.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if !chars[i].is_alphanumeric() {
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && chars[i].is_alphanumeric() {
            i += 1;
        }
        let run = &chars[start..i];
        let mut token_start = 0;
        for j in 1..run.len() {
            let (prev, cur) = (run[j - 1], run[j]);
            let boundary = (prev.is_lowercase() && cur.is_uppercase())
                || (prev.is_uppercase() && cur.is_uppercase() && run.get(j + 1).is_some_and(|next| next.is_lowercase()))
                || (prev.is_alphabetic() && cur.is_numeric())
                || (prev.is_numeric() && cur.is_alphabetic());
            if boundary {
                tokens.push((run[token_start..j].iter().collect::<String>().to_lowercase(), token_start == 0));
                token_start = j;
            }
        }
        tokens.push((run[token_start..].iter().collect::<String>().to_lowercase(), token_start == 0));
    }
    tokens
}

/// Mode 0: a name or label, judged strictly. Mode 1: a field's own automation id / class,
/// where a bare "pass" token also tells. Mode 2: a wrapper's automation id / class, where
/// neither does. The "otp" token counts in mode 0, and in mode 1 only starting its run
/// ("otpInput", "otp-input", "OTPInput"): a hashed CSS class such as GitHub's `___uyOtp`
/// splits into an "otp" token at a hash tail, and an identifier carrying one there says
/// nothing about the field. "totp" is specific enough to count in the field's own
/// automation id or class (mode 1), as Bitwarden's field carries it there and no label
/// at all, but not in a wrapper's (mode 2), which names the panel, not the field. The
/// English one-time-code phrases ("verification code", "auth code", "security code" …)
/// count in modes 0 and 1, as a label or the field's own identifier; the short forms
/// "otc" and "2fa" count only in mode 1 and only starting their run, so a label reading
/// "OTC" (a pharmacy shelf as readily as a code) and a hash tail tell nothing, while
/// Microsoft's `idTxtBx_SAOTCC_OTC` and a "2fa-input" id do. A label reading "2FA"
/// (mode 0, run-start) tells the same way. "mfa" counts in modes 0 and 1. A wrapper
/// (mode 2) gets none of the one-time-code forms: it names the panel. A bare "PIN"
/// label is deliberately not counted: it names too much else (a map pin, a pinned
/// item) for the false refusals it would cause.
fn says_password_mode(text: &str, mode: u8) -> bool {
    let lower = text.to_lowercase();
    const WORDS: &[&str] = &["密码", "密碼", "验证码", "驗證碼", "認証コード", "인증번호", "パスワード", "비밀번호", "пароль", "mot de passe", "contraseña", "senha", "wachtwoord", "hasło", "heslo", "jelszó", "şifre", "รหัสผ่าน"];
    if WORDS.iter().any(|w| lower.contains(w)) {
        return true;
    }
    let tokens = password_tokens(text);
    let single = |token: &str, run_start: bool| {
        matches!(token, "password" | "passwd" | "pwd" | "passwort" | "passcode" | "passphrase")
            || (mode <= 1 && matches!(token, "totp" | "mfa" | "verificationcode" | "authcode" | "securitycode" | "onetimecode"))
            || (mode == 0 && token == "otp")
            || (mode == 1 && token == "pass")
            || (mode == 1 && matches!(token, "otp" | "otc") && run_start)
    };
    if tokens.iter().any(|(token, run_start)| single(token, *run_start)) {
        return true;
    }
    if mode > 1 {
        return false;
    }
    // Adjacent tokens, so "Verification code", "verificationCode" and "one-time code"
    // (one, time, code) all tell the same way. "2fa" splits into "2" and "fa"; the pair
    // counts with the "2" starting its run, in a label (mode 0) as in the field's own
    // identifier (mode 1), as "otc" above.
    tokens.windows(2).any(|pair| {
        let (a, a_start) = (&pair[0].0, pair[0].1);
        let b = &pair[1].0;
        matches!((a.as_str(), b.as_str()), ("verification", "code") | ("auth", "code") | ("authentication", "code") | ("security", "code") | ("sms", "code") | ("verify", "code") | ("confirmation", "code"))
            || (a == "2" && a_start && b == "fa")
    }) || tokens.windows(3).any(|triple| triple[0].0 == "one" && triple[1].0 == "time" && matches!(triple[2].0.as_str(), "code" | "password" | "passcode"))
}

/// A label naming the field a password: short, because a sentence mentioning passwords is prose,
/// not a label. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn label_says_password(text: &str) -> bool {
    text.trim().chars().count() <= 48 && says_password(text, false)
}

/// The field's own strings naming it a password: name, legacy name and its label by reference
/// strictly, automation id and class loosely ("pass-input" is a password field, not a search).
/// Help text and aria properties are judged apart below, because neither is a name. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn field_says_password(strict: &[&str], loose: &[&str]) -> bool {
    strict.iter().any(|text| says_password(text, false)) || loose.iter().any(|text| says_password(text, true))
}

/// A help text or full description naming the field a password, judged as a label: only a
/// short one counts. A short sentence that merely mentions passwords ("We'll never share
/// your password") still refuses the sole edit it describes; that residue is accepted,
/// as telling it from a short naming label would take prose judgement, not a length line. A long description is prose about the field ("Forgot your password?
/// Enter your account name…", "Do not type your password here"), and refusing the account
/// or chat field it describes helps no one; a short one ("Enter the verification code")
/// is the field naming itself. The same 48-character line as a label, so the two are
/// judged the same way. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn help_says_password(text: &str) -> bool {
    label_says_password(text)
}

/// The aria label naming the field a password. AriaProperties is a list of key=value pairs
/// ("label=Password;describedby=password-hint"), and only the label value is the field's
/// name: judging the whole string refused a field whose description merely pointed at a
/// password hint. The label is judged as a label, short like any other; a label carrying
/// a semicolon of its own is cut there, which only ever shortens what is judged. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn aria_label_says_password(text: &str) -> bool {
    for pair in text.split(';') {
        if let Some((key, value)) = pair.split_once('=') {
            if key.trim().eq_ignore_ascii_case("label") {
                return label_says_password(value.trim());
            }
        }
    }
    false
}

/// Whether a wrapper's name or identifier names a panel rather than the field inside it:
/// "password-login-form" and 密码登录面板 are the login area, whose sole edit may be the
/// account field, and refusing that field for the panel's name is a false refusal. A
/// field-level wrapper ("password-wrap", "loginPasswordWrap") carries no such word. Pure.
fn panel_named(text: &str) -> bool {
    let lower = text.to_lowercase();
    ["面板", "表单", "页面"].iter().any(|word| lower.contains(word))
        || password_tokens(text).iter().any(|(token, _)| matches!(token.as_str(), "form" | "panel" | "page" | "section"))
}

/// A wrapper around the field naming it a password, judged more strictly than the field itself:
/// only a short name saying password outright counts (a long container name is page prose as often
/// as it is a mark on this field), or its automation id / class, which are identifiers at any
/// length, still never the loose "pass" token, and never help, description or aria text. A
/// wrapper naming a panel or form does not count at all (panel_named): it names the area,
/// not this field, and the field's own name and label are still judged. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn container_says_password(name: &str, automation_id: &str, class_name: &str) -> bool {
    (!panel_named(name) && label_says_password(name))
        || (!panel_named(automation_id) && says_password_mode(automation_id, 2))
        || (!panel_named(class_name) && says_password_mode(class_name, 2))
}

/// Whether an IsPassword variant is an answer at all: only VT_BOOL (11) is. VT_EMPTY (the Ex query
/// ignoring the default for a provider that does not support the property), VT_NULL and VT_ERROR
/// are no answer: VariantToBoolean converts VT_EMPTY to false with S_OK, so converting first would
/// read "never answered" as the element's own No and defeat the fail-closed Unknown. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn password_variant_answer(vt: u16, value: bool) -> Option<bool> {
    (vt == 11).then_some(value)
}

/// A focused document's empty answer is not trusted the way another control's is. A browser
/// document reports the positive form (a degenerate caret range from a pattern claiming to
/// track selection, with no text) even over a visible selection it cannot see: one inside
/// an aria-hidden region, or spanning the animated word spans a heading is built from, is
/// excluded from its text provider while the user sees it marked and Ctrl+C copies it. No
/// range evidence separates that from a truly empty selection: the endpoints compare equal,
/// the text is empty, the enclosing element is the document itself, and expanding the range
/// finds the neighbouring word either way. So a focused document's degenerate empty range,
/// once its ranges are confirmed not to be a password field's, clears one copy fallback
/// instead of answering empty. The compromise is stated rather than hidden: a truly empty
/// selection in a focused document also copies once; Ctrl+C with nothing selected changes
/// nothing on the clipboard, and the card still answers nothing selected, just slower (the
/// copy waits out its landing window, about a second with the retry). That is a deliberate
/// widening of the copy fallback past a positive empty report, confined to a focused
/// document. A focused custom control's positive empty answer is likewise not trusted in
/// uia.rs (a canvas editor's text pattern can report a caret range over a selection it
/// does not expose, the terminal shape), so the copy fallback decides there too; every
/// other control's positive empty answer still skips the copy. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn document_focus(control_type: i32) -> bool {
    control_type == 50030 // Document
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The revealed-password heuristic on strings alone: a field or label naming itself a password
    /// is caught, a chat composer or a search box is not, and prose that merely mentions passwords
    /// does not label the field beside it.
    #[test]
    fn password_names_are_told_from_chat_and_search_boxes() {
        for yes in ["Password", "loginPasswordInput", "pwd-box", "current-password", "请输入密码", "パスワード", "验证码 (TOTP)", "totp-code", "otpInput"] {
            assert!(says_password(yes, false), "{yes}");
        }
        // Loose only for a field's automation id / class, never for its name or a wrapper's.
        assert!(says_password("pass-input", true));
        assert!(!says_password("pass-input", false));
        for no in ["给 DeepSeek 发送消息", "发消息或输入 / 选择技能", "Message DeepSeek", "Search", "搜索", "passage", "passport number", "compass"] {
            assert!(!says_password(no, true), "{no}");
        }

        assert!(label_says_password("密码："));
        assert!(label_says_password("验证码 (TOTP)"));
        assert!(label_says_password("Password:"));
        assert!(!label_says_password("If you forgot your password, use the link below to reset it and sign in again"), "a sentence is prose, not a label");
        assert!(!label_says_password("给 DeepSeek 发送消息"));

        assert!(field_says_password(&["密码"], &[]));
        assert!(field_says_password(&[""], &["pass-input"]));
        assert!(!field_says_password(&["给 DeepSeek 发送消息"], &["chat-input", "composer"]));
        assert!(!field_says_password(&["Search"], &["search-box"]));
        assert!(!field_says_password(&["账号"], &["username"]));

        assert!(container_says_password("密码", "", ""));
        assert!(container_says_password("password-field", "", ""));
        assert!(container_says_password("", "loginPasswordWrap", ""));
        assert!(!container_says_password("This page explains how to choose a strong password and keep your account safe", "", ""), "a long container name is page prose");
        assert!(container_says_password("This page explains how to choose a strong password and keep your account safe", "password-wrap", ""), "an identifier still tells");
        assert!(!container_says_password("", "pass-wrap", ""), "no loose token on a wrapper");
        // A hashed CSS class splitting into an "otp" token names nothing (GitHub's heading).
        assert!(!says_password("Primer_Brand__Heading--5___uyOtp", true));
        assert!(!container_says_password("", "", "Primer_Brand__Heading--5___uyOtp"));
        assert!(!container_says_password("聊天记录", "", ""));
        // Bitwarden's field: no label, automation id "totp"; the field's own identifier
        // counts, a wrapper's does not.
        assert!(field_says_password(&[""], &["totp"]));
        assert!(!container_says_password("", "", "totp-wrap"));
    }

    /// The numbered, shouted and one-time-code shapes registration and sign-in forms
    /// actually use: a digit after the word, an uppercase run running into the next word,
    /// a passphrase, and the English verification-code phrases. The short forms stay in
    /// the field's own identifier, and a hash tail still tells nothing.
    #[test]
    fn numbered_shouted_and_one_time_code_names_tell() {
        for yes in ["password1", "confirmPassword2", "pwd1", "PASSWORDInput", "OTPInput", "passphrase", "Passphrase", "newPassphrase1"] {
            assert!(says_password(yes, false), "{yes}");
        }
        // English one-time-code labels, strict as a name is judged.
        for yes in ["Verification code", "verificationCode", "One-time code", "one-time password", "Auth code", "Authentication code", "Security code", "MFA code", "Enter the verification code", "SMS code", "Verify code", "Confirmation code", "2FA", "2FA code"] {
            assert!(says_password(yes, false), "{yes}");
        }
        // The field's own identifier, loose: Microsoft's TOTP box, a 2fa id, an otc id.
        for yes in ["idTxtBx_SAOTCC_OTC", "2fa-input", "otcInput", "verification-code-input", "authCode", "otpInput", "otp-input", "otp_code", "OTPInput"] {
            assert!(says_password(yes, true), "{yes}");
        }
        // "otc" is not a label, and none of the one-time-code forms names a
        // wrapper: the panel is not the field. A bare "PIN" label names too much
        // else to count.
        assert!(!says_password("OTC", false));
        assert!(!says_password("PIN", false));
        assert!(!container_says_password("", "verification-code-wrap", ""));
        assert!(!container_says_password("", "", "otc-wrap"));
        assert!(!container_says_password("", "2fa-wrap", ""));
        // A hashed class tail tells nothing, in either spelling.
        for no in ["Primer_Brand__Heading--5___uyOtp", "___uyOtp", "___uyOtc", "___x2fa", "chat-input2", "search2fa"] {
            assert!(!says_password(no, true), "{no}");
        }
        // A wrapper naming the panel, not the field, does not refuse its sole edit;
        // a field-level wrapper still does.
        assert!(!container_says_password("", "password-login-form", ""));
        assert!(!container_says_password("密码登录面板", "", ""));
        assert!(!container_says_password("", "", "password-panel"));
        assert!(container_says_password("", "password-wrap", ""));
        assert!(container_says_password("", "loginPasswordWrap", ""));
    }

    /// Help text and aria properties are not names: a long description mentioning
    /// passwords is prose about the field, a short one is the field naming itself, and
    /// only the aria label value is judged, never a describedby pointer.
    #[test]
    fn long_help_text_and_aria_pointers_do_not_refuse() {
        assert!(help_says_password("Enter your password"));
        assert!(help_says_password("请输入验证码"));
        assert!(!help_says_password("Forgot your password? Enter your account name and we will send a reset link to your email address."));
        assert!(!help_says_password("Do not type your password or verification code in this chat; support will never ask for it."));
        assert!(!help_says_password("Search messages, files and people across every workspace you belong to"));
        assert!(aria_label_says_password("label=Password"));
        assert!(aria_label_says_password("describedby=hint;label=Verification code"));
        assert!(!aria_label_says_password("describedby=password-hint"));
        assert!(!aria_label_says_password("label=Account name;describedby=password-hint"));
        assert!(!aria_label_says_password("label=If you forgot your password, use the link below to reset it and sign in again"));
        assert!(!aria_label_says_password(""));
    }

    /// Only a VT_BOOL IsPassword variant is an answer: VT_EMPTY (0, a provider that does not
    /// support the property), VT_NULL (1) and VT_ERROR (10) are no answer, never a false No.
    /// No focus shape may copy on no answer: a window/pane frame is refused like an edit
    /// (50004) or document (50030) that never answers.
    #[test]
    fn an_unanswered_is_password_is_not_a_no() {
        assert_eq!(password_variant_answer(11, true), Some(true));
        assert_eq!(password_variant_answer(11, false), Some(false));
        for vt in [0, 1, 10, 8] {
            assert_eq!(password_variant_answer(vt, false), None, "vt {vt}");
            assert_eq!(password_variant_answer(vt, true), None, "vt {vt}");
        }
        // Only a focused document's degenerate empty range clears a copy fallback by
        // this predicate; an edit or a frame keeps its positive empty answer. A focused
        // custom control's empty answer is distrusted in uia.rs itself, not here.
        assert!(document_focus(50030)); // Document, as a browser page reports it
        for control in [50004, 50032, 50033, 50025, 0] {
            assert!(!document_focus(control), "control {control}");
        }
    }
}
