//! Translating the text selected in another application (the shortcut in shell.rs):
//! reading it directly where UI Automation allows, copying it where that is safe,
//! and refusing where neither can be told apart from a password field or a terminal.
//! Windows only: the shortcut, the settings rows and the card exist only there; on
//! macOS and Linux this module is the password and terminal heuristics and their
//! tests, and a flag that is never set.
//!
//! capture.rs orchestrates one capture, uia.rs establishes what may be read or
//! copied, password.rs judges the strings uia.rs gathers, and guard.rs holds the
//! checks around the simulated copy and the restore after it. The clipboard history
//! itself stays in clipboard.rs, which only asks is_capturing() of this module; the
//! capture in turn uses clipboard::wait_for and the clipboard's private formats
//! (PrivateFormats, through guard.rs), and asks the vault whether its secret is on
//! the clipboard (vault::secret_on_clipboard), writes restores through
//! vault::copy_private_at_seq so a restore never covers a newer copy, and exempts
//! its own restore's private marks through vault::restore_on_clipboard.

mod capture;
mod guard;
mod password;
mod uia;

#[cfg(windows)]
pub use capture::{capture_selection, mask_alt};
pub(crate) use capture::is_capturing;
