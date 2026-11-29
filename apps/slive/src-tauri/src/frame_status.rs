use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FrameRole {
    Presenter,
    Audience,
}

impl FrameRole {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Presenter => "presenter",
            Self::Audience => "audience",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum FramePhase {
    Loading,
    Ready,
    Failed,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct FrameAttempt {
    pub(crate) deck_id: String,
    pub(crate) revision: String,
    pub(crate) session_revision: u64,
    pub(crate) attempt_id: u64,
}

impl FrameAttempt {
    pub(crate) fn validate(&self) -> bool {
        const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
        !self.deck_id.is_empty()
            && !self.revision.is_empty()
            && self.session_revision <= MAX_SAFE_INTEGER
            && (1..=MAX_SAFE_INTEGER).contains(&self.attempt_id)
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct FrameStatus {
    pub(crate) role: FrameRole,
    #[serde(flatten)]
    pub(crate) attempt: FrameAttempt,
    pub(crate) phase: FramePhase,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn frame_attempt_rejects_unknown_fields_and_invalid_scope() {
        let valid = json!({
            "deckId": "deck",
            "revision": "content",
            "sessionRevision": 0,
            "attemptId": 1,
        });
        for (key, value) in [
            ("deckId", json!("")),
            ("revision", json!("")),
            ("sessionRevision", json!(9_007_199_254_740_992_u64)),
            ("attemptId", json!(0)),
            ("attemptId", json!(9_007_199_254_740_992_u64)),
        ] {
            let mut invalid = valid.clone();
            invalid[key] = value;
            assert!(!from_value::<FrameAttempt>(invalid).unwrap().validate());
        }
        let mut extra = valid.clone();
        extra["role"] = json!("audience");
        assert!(from_value::<FrameAttempt>(extra).is_err());
        assert!(from_value::<FrameRole>(json!("notes")).is_err());
        assert!(from_value::<FramePhase>(json!("anything")).is_err());
        let attempt: FrameAttempt = from_value(valid.clone()).unwrap();
        assert!(attempt.validate());
        assert_eq!(to_value(&attempt).unwrap(), valid);
        let status = FrameStatus {
            role: FrameRole::Audience,
            attempt,
            phase: FramePhase::Failed,
        };
        let mut expected = valid;
        expected["role"] = json!(status.role.label());
        expected["phase"] = json!("failed");
        assert_eq!(to_value(status).unwrap(), expected);
    }
}
