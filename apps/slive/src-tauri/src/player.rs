use crate::site_url::{canonical_base_path, native_deck_id};
use serde_json::Value;
use slive_core::{Controller, Deck, DeckRouting};
use std::collections::HashSet;

pub(crate) fn validate_registry(
    decks: &[Deck],
    base_path: &str,
    version: u64,
) -> Result<(), &'static str> {
    if !canonical_base_path(base_path) || (version != 3 && base_path != "/") {
        return Err("invalid player base path");
    }
    let mut ids = HashSet::new();
    for deck in decks {
        let (routing, suffix) = if version == 3 {
            (DeckRouting::DirectoryIndex, "1/")
        } else {
            (DeckRouting::LegacyHistory, "1")
        };
        if !native_deck_id(&deck.id)
            || !ids.insert(&deck.id)
            || deck.revision.trim().is_empty()
            || deck.entry != format!("{base_path}{}/{suffix}", deck.id)
            || deck.routing != Some(routing)
            || (version == 2 && deck.playback.is_none())
            || (version == 3 && deck.playback.is_some())
        {
            return Err("invalid deck registry");
        }
    }
    Controller::new(decks.to_vec()).map_err(|_| "deck registry needs page/click bounds")?;
    Ok(())
}

pub(crate) fn validate_manifest(
    bytes: &[u8],
    expected_base: &str,
) -> Result<(u64, Vec<Deck>), String> {
    let invalid = || "この URL には Slive で開けるスライド情報がありません".to_owned();
    let value: Value = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    let version = value["schemaVersion"].as_u64().ok_or_else(invalid)?;
    if !matches!(version, 1..=3) || value["protocolVersion"].as_u64() != Some(1) {
        return Err(
            "このサイトの形式には対応していません。Slive とサイトのバージョンを確認してください"
                .into(),
        );
    }
    if version < 3 && expected_base != "/" {
        return Err(
            "このサブパスのサイトは旧形式です。Slidock を更新してサイトを再ビルドしてください"
                .into(),
        );
    }
    let base_path = if version == 3 {
        let base = value["basePath"].as_str().ok_or_else(invalid)?;
        if !canonical_base_path(base) || base != expected_base {
            return Err("サイトのベースパスが入力した URL と一致しません。公開先とビルド設定を確認してください".into());
        }
        base
    } else {
        if value.get("basePath").is_some() || value.get("routing").is_some() {
            return Err(invalid());
        }
        "/"
    };

    let mut raw = value["decks"].clone();
    for item in raw.as_array_mut().ok_or_else(invalid)? {
        let deck = item.as_object_mut().ok_or_else(invalid)?;
        if deck.contains_key("basePath")
            || (version < 3 && deck.contains_key("routing"))
            || (version == 3
                && (deck.contains_key("playback") || deck.contains_key("revision-query")))
        {
            return Err(invalid());
        }
        if version < 3 {
            deck.insert(
                "routing".into(),
                serde_json::json!({"kind": "legacy-history"}),
            );
        }
        if version == 1 {
            deck.remove("playback");
        }
    }
    let decks: Vec<Deck> = serde_json::from_value(raw).map_err(|_| invalid())?;
    let mut seen: HashSet<_> = decks.iter().map(|deck| deck.id.as_str()).collect();
    for item in value["unsupportedDecks"].as_array().ok_or_else(invalid)? {
        let id = item["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(invalid)?;
        if !seen.insert(id) || !item["reason"].is_string() {
            return Err(invalid());
        }
    }
    if decks.is_empty() {
        return Err("このサイトには Slive で開けるスライドがありません".into());
    }
    validate_registry(&decks, base_path, version).map_err(|_| invalid())?;
    Ok((version, decks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_static_entry_base_and_normalizes_legacy_wire() {
        let document = json!({
            "schemaVersion":3, "protocolVersion":1, "basePath":"/slides/",
            "decks":[{"id":"topic/deep","revision":"r1","entry":"/slides/topic/deep/1/",
                "routing":{"kind":"directory-index"},"clickTotals":[0, u32::MAX]}],
            "unsupportedDecks":[{"id":"unsupported","reason":"unsupported-clicks"}],
        });
        let validate = |v: &Value, base| validate_manifest(v.to_string().as_bytes(), base);
        let (version, decks) = validate(&document, "/slides/").unwrap();
        assert_eq!(version, 3);
        assert_eq!(decks[0].routing, Some(DeckRouting::DirectoryIndex));
        assert!(validate(&document, "/slides2/").is_err());
        for (location, change) in [
            ("/basePath", json!("/slides")),
            ("/decks/0/entry", json!("/slides/topic/deep/1/?x=1")),
            ("/decks/0/id", json!("topic%2fdeep")),
            ("/decks/0/routing", json!({"kind":"legacy-history"})),
            ("/decks/0/clickTotals", json!([u32::MAX as u64 + 1])),
            ("/decks/0/clickTotals", json!([])),
            ("/unsupportedDecks/0/id", json!("topic/deep")),
            ("/decks", json!([])),
        ] {
            let mut bad = document.clone();
            *bad.pointer_mut(location).unwrap() = change;
            assert!(validate(&bad, "/slides/").is_err(), "{location}");
        }
        let mut bad = document;
        bad["decks"][0]["playback"] = Value::Null;
        assert!(validate(&bad, "/slides/").is_err());

        let mut legacy = json!({
            "schemaVersion": 1, "protocolVersion":1,
            "decks":[{"id":"topic/deep","revision":"r1","entry":"/topic/deep/1","clickTotals":[0]}],
            "unsupportedDecks":[],
        });
        assert_eq!(
            validate(&legacy, "/").unwrap().1[0].routing,
            Some(DeckRouting::LegacyHistory)
        );
        assert!(
            validate(&legacy, "/slides/")
                .unwrap_err()
                .contains("再ビルド")
        );
        legacy["decks"][0]["routing"] = Value::Null;
        assert!(validate(&legacy, "/").is_err());
        legacy["decks"][0]
            .as_object_mut()
            .unwrap()
            .remove("routing");
        legacy["basePath"] = Value::Null;
        assert!(validate(&legacy, "/").is_err());
    }
}
