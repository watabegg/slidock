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

#[derive(Clone, Serialize)]
pub(crate) struct FrameStatus {
    pub(crate) role: FrameRole,
    #[serde(flatten)]
    pub(crate) attempt: FrameAttempt,
    pub(crate) phase: FramePhase,
}
