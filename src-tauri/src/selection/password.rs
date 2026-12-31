//! The password heuristics as pure judgements: what a field, its label or its
//! wrapper says about itself, and the two pure predicates the walk needs beside
//! them (whether an IsPassword variant is an answer, whether a focused document's
//! empty answer can be trusted), all without UI Automation so the tests run
//! anywhere. Gathering the strings is uia.rs; what they mean is decided here.

// A revealed password field loses its mark: the eye toggle on a login form swaps type=password for
// type=text, IsPassword goes false, and the plain text sits there selectable. What still names it a
// password is the field itself (name, help text, automation id, class: "password", "pwd", 密码 …)
// or the label beside it. A one-time-code field is the same case: a password manager shows
// its TOTP in a plain text field labelled 验证码 (TOTP), IsPassword false, and the code is as
// sendable as a password once read, so its names count here too. autocomplete is not exposed through UI Automation, so it cannot help.
// Only an edit field is judged this way, and a label or a named wrapper only counts when the field
// is the sole edit in that wrapper, so the account field of the same form, or a search box on a
// page that merely mentions passwords, stays usable. A fully custom field with no mark at all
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

/// Mode 0: a name or label, judged strictly. Mode 1: a field's own automation id / class,
/// where a bare "pass" token also tells. Mode 2: a wrapper's automation id / class, where
/// neither does. The "otp" token counts only in mode 0: a hashed CSS class such as
/// GitHub's `___uyOtp` splits into an "otp" token, and an identifier carrying one says
/// nothing about the field. "totp" is specific enough to count in the field's own
/// automation id or class (mode 1), as Bitwarden's field carries it there and no label
/// at all, but not in a wrapper's (mode 2), which names the panel, not the field.
fn says_password_mode(text: &str, mode: u8) -> bool {
    let lower = text.to_lowercase();
    const WORDS: &[&str] = &["密码", "密碼", "验证码", "驗證碼", "認証コード", "인증번호", "パスワード", "비밀번호", "пароль", "mot de passe", "contraseña", "senha", "wachtwoord", "hasło", "heslo", "jelszó", "şifre", "รหัสผ่าน"];
    if WORDS.iter().any(|w| lower.contains(w)) {
        return true;
    }
    // Tokens split on punctuation and camel humps, so "loginPasswordInput" and "pwd-box" both tell.
    let mut token = String::new();
    let mut prev_lower = false;
    let check = |token: &str| matches!(token, "password" | "passwd" | "pwd" | "passwort" | "passcode") || (mode <= 1 && token == "totp") || (mode == 0 && token == "otp") || (mode == 1 && token == "pass");
    for c in text.chars() {
        if c.is_alphanumeric() {
            if c.is_uppercase() && prev_lower && check(&token.to_lowercase()) {
                return true;
            }
            if c.is_uppercase() && prev_lower {
                token.clear();
            }
            prev_lower = c.is_lowercase() || c.is_numeric();
            token.push(c);
        } else {
            if check(&token.to_lowercase()) {
                return true;
            }
            token.clear();
            prev_lower = false;
        }
    }
    check(&token.to_lowercase())
}

/// A label naming the field a password: short, because a sentence mentioning passwords is prose,
/// not a label. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn label_says_password(text: &str) -> bool {
    text.trim().chars().count() <= 48 && says_password(text, false)
}

/// The field's own strings naming it a password: name, help, description, legacy name, aria text
/// and its label by reference strictly, automation id and class loosely ("pass-input" is a password
/// field, not a search). Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn field_says_password(strict: &[&str], loose: &[&str]) -> bool {
    strict.iter().any(|text| says_password(text, false)) || loose.iter().any(|text| says_password(text, true))
}

/// A wrapper around the field naming it a password, judged more strictly than the field itself:
/// only a short name saying password outright counts (a long container name is page prose as often
/// as it is a mark on this field), or its automation id / class, which are identifiers at any
/// length, still never the loose "pass" token, and never help, description or aria text. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn container_says_password(name: &str, automation_id: &str, class_name: &str) -> bool {
    label_says_password(name) || says_password_mode(automation_id, 2) || says_password_mode(class_name, 2)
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
/// document; every other control's positive empty answer still skips the copy. Pure.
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
        // Only a focused document's degenerate empty range clears a copy fallback; an
        // edit, a frame or a custom control keeps its positive empty answer.
        assert!(document_focus(50030)); // Document, as a browser page reports it
        for control in [50004, 50032, 50033, 50025, 0] {
            assert!(!document_focus(control), "control {control}");
        }
    }
}
