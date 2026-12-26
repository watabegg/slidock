pub mod auth_transport;
pub mod config;
pub mod paths;
mod player;
pub mod server;
pub mod site_url;

#[cfg(any(windows, test))]
pub mod windows_display;

pub mod catalog;

pub mod preferences;
pub mod setup;

#[cfg(any(feature = "desktop", test))]
pub mod local_notes;

#[cfg(any(feature = "desktop", test))]
pub mod slideshow_state;

#[cfg(any(feature = "desktop", test))]
pub mod input_forward;

#[cfg(any(feature = "desktop", test))]
pub fn note_error_code(
    message: &str,
    fallback: slive_core::UiErrorCode,
) -> slive_core::UiErrorCode {
    use slive_core::UiErrorCode::*;
    match message {
        "this slide has no existing notes comment" | "deck has no local source mapping" => {
            NoteMissing
        }
        "notes cannot contain HTML comment delimiters" => NoteInvalid,
        _ if message.starts_with("stale editor revision")
            || message.starts_with("note revision conflict")
            || message.starts_with("external source edit detected")
            || message.starts_with("private mapping changed outside the session") =>
        {
            NoteConflict
        }
        _ if message.starts_with("notes saved but metadata") => NoteMetadataFailed,
        _ => fallback,
    }
}

#[cfg(test)]
#[test]
fn maps_note_errors_without_exposing_details() {
    use slive_core::UiErrorCode::*;
    for (message, expected) in [
        ("this slide has no existing notes comment", NoteMissing),
        ("stale editor revision", NoteConflict),
        ("note revision conflict", NoteConflict),
        ("external source edit detected; reload", NoteConflict),
        ("notes cannot contain HTML comment delimiters", NoteInvalid),
        (
            "notes saved but metadata update failed: io",
            NoteMetadataFailed,
        ),
        ("other failure", NoteSaveFailed),
    ] {
        assert_eq!(note_error_code(message, NoteSaveFailed), expected);
    }
}
