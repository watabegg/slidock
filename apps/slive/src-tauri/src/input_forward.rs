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
pub struct PointerForward {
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
    deck_id: String,
    page: usize,
    click_index: u32,
    epoch: u64,
    seq: u64,
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

impl PointerForward {
    pub fn validate(&self) -> bool {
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
            && self.epoch <= MAX_SAFE_INTEGER
            && (1..=MAX_SAFE_INTEGER).contains(&self.seq)
            && valid_wheel
    }

    pub fn in_scope(&self, session: &Session) -> bool {
        self.deck_id == session.deck_id
            && self.page == session.page
            && self.click_index == session.click_index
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
                !PointerForward {
                    u: val,
                    ..input.clone()
                }
                .validate()
            );
        }
        assert!(
            !PointerForward {
                h: 0.0,
                ..input.clone()
            }
            .validate()
        );
        assert!(
            !PointerForward {
                dx: Some(0.0),
                ..input.clone()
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
        let wheel = PointerForward {
            kind: Kind::Wheel,
            dy: Some(-120.0),
            ..input
        };
        assert!(wheel.validate());
        assert!(
            !PointerForward {
                dy: Some(f64::NAN),
                ..wheel.clone()
            }
            .validate()
        );
        assert!(
            !PointerForward {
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
