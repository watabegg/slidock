use super::{Controller, Session};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UiErrorCode {
    Forbidden,
    InvalidRequest,
    Busy,
    Unavailable,
    NoteMissing,
    NoteReadFailed,
    NoteInvalid,
    NoteSaveFailed,
    NoteConflict,
    NoteMetadataFailed,
    DeckLoadFailed,
    DeckTimeout,
    DisplayFailed,
    WindowFailed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct UiError {
    pub code: UiErrorCode,
}

impl From<UiErrorCode> for UiError {
    fn from(code: UiErrorCode) -> Self {
        Self { code }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewerRole {
    Presenter,
    Audience,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SwitchOutcome {
    Ready,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum DeckSwitch {
    Idle {
        request_id: u64,
    },
    Pending {
        request_id: u64,
        deck_id: String,
        candidate: Session,
        required_roles: Vec<ViewerRole>,
    },
    Failed {
        request_id: u64,
        deck_id: String,
        error: UiError,
    },
}

impl DeckSwitch {
    pub fn request_id(&self) -> u64 {
        match self {
            Self::Idle { request_id }
            | Self::Pending { request_id, .. }
            | Self::Failed { request_id, .. } => *request_id,
        }
    }

    pub fn is_pending(&self) -> bool {
        matches!(self, Self::Pending { .. })
    }
}

impl Controller {
    pub fn request_deck(&mut self, deck_id: &str, include_audience: bool) -> Result<u64, UiError> {
        let deck = self
            .decks
            .iter()
            .find(|deck| deck.id == deck_id)
            .ok_or(UiErrorCode::InvalidRequest)?;
        let request_id = self.deck_switch.request_id() + 1;
        let mut required_roles = vec![ViewerRole::Presenter];
        if include_audience {
            required_roles.push(ViewerRole::Audience);
        }
        self.switch_ready.clear();
        self.deck_switch = DeckSwitch::Pending {
            request_id,
            deck_id: deck.id.clone(),
            candidate: Session {
                deck_id: deck.id.clone(),
                revision: deck.revision.clone(),
                page: 1,
                click_index: 0,
                blackout: false,
                session_revision: self.session.session_revision + 1,
                timer: self.session.timer.clone(),
            },
            required_roles,
        };
        Ok(request_id)
    }

    pub fn report_deck(&mut self, request: u64, role: ViewerRole, outcome: SwitchOutcome) -> bool {
        let DeckSwitch::Pending {
            request_id,
            candidate,
            required_roles,
            ..
        } = &self.deck_switch
        else {
            return false;
        };
        if request != *request_id
            || !required_roles.contains(&role)
            || self.switch_ready.contains(&role)
        {
            return false;
        }
        if outcome == SwitchOutcome::Failed {
            return self.fail_deck(request, UiErrorCode::DeckLoadFailed);
        }
        self.switch_ready.push(role);
        if self.switch_ready.len() != required_roles.len() {
            return false;
        }
        self.session = candidate.clone();
        self.cancelled_revision = None;
        self.has_opened_deck = true;
        self.deck_switch = DeckSwitch::Idle {
            request_id: request,
        };
        self.switch_ready.clear();
        true
    }

    pub fn expire_deck(&mut self, request_id: u64) -> bool {
        self.fail_deck(request_id, UiErrorCode::DeckTimeout)
    }

    fn fail_deck(&mut self, request: u64, error: UiErrorCode) -> bool {
        let DeckSwitch::Pending {
            request_id,
            deck_id,
            ..
        } = &self.deck_switch
        else {
            return false;
        };
        if request != *request_id {
            return false;
        }
        self.deck_switch = DeckSwitch::Failed {
            request_id: request,
            deck_id: deck_id.clone(),
            error: error.into(),
        };
        self.switch_ready.clear();
        true
    }

    pub fn cancel_deck(&mut self) -> bool {
        let DeckSwitch::Pending { candidate, .. } = &self.deck_switch else {
            return false;
        };
        // The idle event and the next session are delivered independently. A
        // blackout reset at the same position can otherwise look like the
        // commit of a cancelled same-deck selection.
        self.cancelled_revision = Some(candidate.session_revision);
        self.deck_switch = DeckSwitch::Idle {
            request_id: self.deck_switch.request_id(),
        };
        self.switch_ready.clear();
        true
    }

    pub fn clear_blackout(&mut self) -> bool {
        if !self.session.blackout {
            return false;
        }
        self.session.blackout = false;
        self.advance_revision();
        true
    }
    pub(super) fn advance_revision(&mut self) {
        let next = self.session.session_revision + 1;
        self.session.session_revision =
            next + u64::from(self.cancelled_revision.take() == Some(next));
    }
}
