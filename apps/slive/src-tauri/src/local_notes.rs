use crate::config::LocalConfig;
use slive_core::{NoteMap, NotesDocument};
use std::path::Path;

pub struct LocalNotesDocument {
    document: NotesDocument,
    persisted: NoteMap,
}

impl LocalNotesDocument {
    pub fn open(mapping: NoteMap, approved_root: &Path) -> Result<Self, String> {
        let document = NotesDocument::open(mapping.clone(), approved_root)?;
        Ok(Self {
            document,
            persisted: mapping,
        })
    }

    pub fn revision(&self) -> &str {
        &self.persisted.revision
    }

    pub fn read(&self, page: usize) -> Result<String, String> {
        self.document.read(page)
    }

    pub fn source_bytes(&self) -> &[u8] {
        self.document.source_bytes()
    }

    pub fn save(
        &mut self,
        deck_id: &str,
        page: usize,
        expected_revision: &str,
        text: &str,
        mut config: LocalConfig,
        write_config: impl FnOnce(&LocalConfig) -> Result<(), String>,
    ) -> Result<String, String> {
        if config.notes.get(deck_id) != Some(&self.persisted) {
            return Err("private mapping changed outside the session; reload".into());
        }
        if self.revision() != expected_revision {
            return Err("stale editor revision; reload notes".into());
        }
        // The editor keeps its last successful revision when replacing the config fails.
        // The source document still checks its latest bytes against the file on each retry.
        let source_revision = self.document.revision().to_owned();
        let revision = self.document.save(page, &source_revision, text)?;
        let mapping = self.document.mapping();
        config.notes.insert(deck_id.to_owned(), mapping.clone());
        write_config(&config)
            .map_err(|error| format!("notes saved but metadata update failed: {error}"))?;
        self.persisted = mapping;
        Ok(revision)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use slive_core::{NoteSlot, digest};
    use std::fs;

    #[test]
    fn retry_after_config_write_failure_preserves_revision_checks_and_updates_offsets() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("slides.md");
        let bytes = b"<!--one-->\n<!--two-->";
        fs::write(&source, bytes).unwrap();
        let base = digest(bytes);
        let map = NoteMap {
            source: source.clone(),
            revision: base.clone(),
            slots: vec![
                Some(NoteSlot { start: 4, end: 7 }),
                Some(NoteSlot { start: 15, end: 18 }),
            ],
        };
        let config = LocalConfig {
            schema_version: Some(1),
            viewer_base_path: None,
            player_schema_version: None,
            decks: Vec::new(),
            notes: [("deck".into(), map.clone())].into(),
            approved_source_root: dir.path().into(),
            site_root: Some(dir.path().into()),
            viewer_origin: None,
            auth_headers_file: None,
        };
        let mut document = LocalNotesDocument::open(map, dir.path()).unwrap();
        let error = document
            .save("deck", 1, &base, "first attempt", config.clone(), |_| {
                Err("injected write failure".into())
            })
            .unwrap_err();
        assert!(error.starts_with("notes saved but metadata update failed"));
        assert_eq!(
            fs::read_to_string(&source).unwrap(),
            "<!--first attempt-->\n<!--two-->"
        );
        assert_eq!(document.revision(), base);

        let mut changed = config.clone();
        changed.notes.get_mut("deck").unwrap().slots[1] = None;
        assert!(
            document
                .save("deck", 1, &base, "retry", changed, |_| unreachable!())
                .unwrap_err()
                .starts_with("private mapping changed")
        );
        let partial = fs::read(&source).unwrap();
        fs::write(&source, "external edit").unwrap();
        assert!(
            document
                .save(
                    "deck",
                    1,
                    &base,
                    "retry",
                    config.clone(),
                    |_| unreachable!()
                )
                .unwrap_err()
                .starts_with("external source edit detected")
        );
        fs::write(&source, partial).unwrap();

        let revision = document
            .save("deck", 1, &base, "retry", config, |updated| {
                let reopened =
                    NotesDocument::open(updated.notes["deck"].clone(), dir.path()).unwrap();
                assert_eq!(reopened.read(1).unwrap(), "retry");
                assert_eq!(reopened.read(2).unwrap(), "two");
                Ok(())
            })
            .unwrap();
        assert_ne!(revision, base);
        assert_eq!(document.revision(), revision);
    }
}
