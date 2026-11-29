use serde::{Deserialize, Deserializer, Serialize};
use slive_core::Session;

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Move,
    Down,
    Up,
    Cancel,
    Click,
    Wheel,
    Leave,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PointerSample {
    kind: Kind,
    u: f64,
    v: f64,
    w: f64,
    h: f64,
    button: i8,
    buttons: u8,
    mods: u8,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    dx: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    dy: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    dz: Option<f64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    delta_mode: Option<u8>,
    page: usize,
    click_index: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PointerForward {
    #[serde(flatten)]
    sample: PointerSample,
    deck_id: String,
    epoch: u64,
    seq: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum PointerResync {
    Chunk(PointerResyncChunk),
    Cancel(PointerResyncCancel),
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PointerResyncChunk {
    deck_id: String,
    epoch: u64,
    seq: u64,
    index: usize,
    count: usize,
    samples: Vec<PointerSample>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PointerResyncCancel {
    deck_id: String,
    epoch: u64,
    seq: u64,
    cancel_resync: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum PointerResyncResult {
    Promoted,
    Completed,
    Failed,
    Cancelled,
    Unsupported,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PointerResyncOutcome {
    request_id: u64,
    document_token: String,
    deck_id: String,
    revision: String,
    result: PointerResyncResult,
}

impl PointerResyncOutcome {
    pub fn validate(&self) -> bool {
        self.request_id <= MAX_SAFE_INTEGER
            && !self.document_token.is_empty()
            && !self.deck_id.is_empty()
            && !self.revision.is_empty()
    }
}

fn valid_sequence(epoch: u64, seq: u64) -> bool {
    epoch <= MAX_SAFE_INTEGER && (1..=MAX_SAFE_INTEGER).contains(&seq)
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

impl PointerSample {
    fn validate(&self) -> bool {
        let deltas = [self.dx, self.dy, self.dz];
        let valid_wheel = if self.kind == Kind::Wheel {
            deltas
                .into_iter()
                .flatten()
                .all(|delta| (-100_000.0..=100_000.0).contains(&delta))
                && self.delta_mode.is_none_or(|mode| mode <= 2)
        } else {
            deltas.iter().all(Option::is_none) && self.delta_mode.is_none()
        };
        (-4.0..=5.0).contains(&self.u)
            && (-4.0..=5.0).contains(&self.v)
            && self.w > 0.0
            && self.w <= 16_384.0
            && self.h > 0.0
            && self.h <= 16_384.0
            && (-1..=4).contains(&self.button)
            && self.buttons <= 31
            && self.mods <= 15
            && (1..=MAX_SAFE_INTEGER).contains(&(self.page as u64))
            && valid_wheel
    }
}

impl PointerForward {
    pub fn validate(&self) -> bool {
        valid_sequence(self.epoch, self.seq) && self.sample.validate()
    }

    pub fn in_scope(&self, session: &Session) -> bool {
        self.deck_id == session.deck_id
            && self.sample.page == session.page
            && self.sample.click_index == session.click_index
    }
}

impl PointerResync {
    pub fn validate(&self) -> bool {
        match self {
            Self::Chunk(chunk) => chunk.validate(),
            Self::Cancel(cancel) => {
                cancel.cancel_resync && valid_sequence(cancel.epoch, cancel.seq)
            }
        }
    }

    pub fn in_scope(&self, session: &Session) -> bool {
        let deck_id = match self {
            Self::Chunk(chunk) => &chunk.deck_id,
            Self::Cancel(cancel) => &cancel.deck_id,
        };
        *deck_id == session.deck_id
    }
}

impl PointerResyncChunk {
    fn validate(&self) -> bool {
        valid_sequence(self.epoch, self.seq)
            && (1..=10).contains(&self.count)
            && self.index < self.count
            && self.samples.len() <= 2_000
            && self.samples.iter().all(PointerSample::validate)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn sample() -> Value {
        json!({
            "kind": "move", "u": 0.5, "v": 0.5, "w": 730, "h": 410,
            "button": -1, "buttons": 0, "mods": 0,
            "deckId": "probe", "page": 2, "clickIndex": 1, "epoch": 100, "seq": 1
        })
    }

    #[test]
    fn validates_pointer_payload() {
        let input: PointerForward = serde_json::from_value(sample()).unwrap();
        assert!(input.validate());
        for val in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 5.1, -4.1] {
            assert!(
                !PointerSample {
                    u: val,
                    ..input.sample.clone()
                }
                .validate()
            );
        }
        assert!(
            !PointerSample {
                h: 0.0,
                ..input.sample.clone()
            }
            .validate()
        );
        assert!(
            !PointerSample {
                dx: Some(0.0),
                ..input.sample.clone()
            }
            .validate()
        );
        assert!(
            !PointerForward {
                seq: MAX_SAFE_INTEGER + 1,
                ..input.clone()
            }
            .validate()
        );
        let wheel = PointerSample {
            kind: Kind::Wheel,
            dy: Some(-120.0),
            ..input.sample
        };
        assert!(wheel.validate());
        assert!(
            !PointerSample {
                dy: Some(f64::NAN),
                ..wheel.clone()
            }
            .validate()
        );
        assert!(
            !PointerSample {
                delta_mode: Some(3),
                ..wheel
            }
            .validate()
        );
    }

    #[test]
    fn rejects_unknown_kind_or_fields_and_explicit_null_delta() {
        for (key, value) in [
            ("kind", json!("reset")),
            ("extra", json!(1)),
            ("dx", Value::Null),
        ] {
            let mut payload = sample();
            payload[key] = value;
            assert!(serde_json::from_value::<PointerForward>(payload).is_err());
        }
    }

    #[test]
    fn validates_resync_chunks_and_nested_samples() {
        let input: PointerForward = serde_json::from_value(sample()).unwrap();
        let mut chunk = PointerResyncChunk {
            deck_id: input.deck_id,
            epoch: input.epoch,
            seq: input.seq,
            index: 9,
            count: 10,
            samples: vec![input.sample; 2_000],
        };
        assert!(chunk.validate());
        chunk.samples.push(chunk.samples[0].clone());
        assert!(!chunk.validate());
        chunk.samples.truncate(1);
        chunk.samples[0].u = 6.0;
        assert!(!chunk.validate());
        chunk.samples.clear();
        chunk.count = 9;
        assert!(!chunk.validate());
        chunk.count = 11;
        assert!(!chunk.validate());
        chunk.count = 0;
        assert!(!chunk.validate());
        chunk.count = 10;
        assert!(chunk.validate());
        chunk.seq = 0;
        assert!(!chunk.validate());
        let mut payload = serde_json::to_value(&chunk).unwrap();
        payload["extra"] = json!(true);
        assert!(serde_json::from_value::<PointerResync>(payload).is_err());
        let mut payload = serde_json::to_value(&chunk).unwrap();
        payload["samples"] = json!([sample()]);
        assert!(serde_json::from_value::<PointerResync>(payload).is_err());
    }

    #[test]
    fn validates_resync_cancellation() {
        let cancel = json!({ "deckId": "probe", "epoch": 100, "seq": 1, "cancelResync": true });
        let input: PointerResync = serde_json::from_value(cancel.clone()).unwrap();
        assert!(input.validate());
        assert_eq!(serde_json::to_value(input).unwrap(), cancel);

        for (key, value) in [("cancelResync", json!(false)), ("seq", json!(0))] {
            let mut payload = cancel.clone();
            payload[key] = value;
            assert!(
                !serde_json::from_value::<PointerResync>(payload)
                    .unwrap()
                    .validate()
            );
        }
        for (key, value) in [("cancelResync", json!("true")), ("samples", json!([]))] {
            let mut payload = cancel.clone();
            payload[key] = value;
            assert!(serde_json::from_value::<PointerResync>(payload).is_err());
        }
    }

    #[test]
    fn scopes_to_deck_page_and_click() {
        let input: PointerForward = serde_json::from_value(sample()).unwrap();
        let session = Session {
            deck_id: "probe".to_owned(),
            revision: "v1".to_owned(),
            page: 2,
            click_index: 1,
            blackout: true,
            session_revision: 22,
            timer: slive_core::Timer {
                elapsed_ms: 0,
                started_at: None,
            },
        };
        assert!(input.in_scope(&session));
        assert!(!input.in_scope(&Session {
            page: 1,
            ..session.clone()
        }));
        assert!(!input.in_scope(&Session {
            click_index: 0,
            ..session.clone()
        }));
        assert!(!input.in_scope(&Session {
            deck_id: "other".to_owned(),
            ..session
        }));
    }
}
