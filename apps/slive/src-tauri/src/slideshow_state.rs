use serde::Serialize;
use slive_core::{UiError, UiErrorCode};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Hidden,
    Checking,
    Confirmed,
    Unconfirmed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Operation {
    Apply,
    Swap,
    End,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub display_index: Option<usize>,
    pub display_name: Option<String>,
    pub fullscreen: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Actual {
    pub visible: Option<bool>,
    pub fullscreen: Option<bool>,
    pub display_index: Option<usize>,
    pub display_name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideshowState {
    pub revision: u64,
    pub phase: Phase,
    pub request: Option<Request>,
    pub actual: Actual,
    pub busy: Option<Operation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed_operation: Option<Operation>,
    pub error: Option<UiError>,
}

impl Default for SlideshowState {
    fn default() -> Self {
        Self {
            revision: 0,
            phase: Phase::Hidden,
            request: None,
            actual: Actual {
                visible: Some(false),
                ..Actual::default()
            },
            busy: None,
            failed_operation: None,
            error: None,
        }
    }
}

pub fn observed_phase(request: Option<&Request>, actual: &Actual) -> Phase {
    if actual.visible == Some(false) {
        return Phase::Hidden;
    }
    let matches = actual.display_index.is_some_and(|observed| {
        request.is_none_or(|requested| {
            requested
                .display_index
                .is_none_or(|index| index == observed)
                && requested
                    .display_name
                    .as_ref()
                    .is_none_or(|name| actual.display_name.as_ref() == Some(name))
        })
    });
    if actual.visible == Some(true) && matches {
        Phase::Confirmed
    } else {
        Phase::Unconfirmed
    }
}

impl SlideshowState {
    pub fn begin(&mut self, operation: Operation, request: Request) -> Result<(), UiError> {
        if self.busy.is_some() {
            return Err(UiErrorCode::Busy.into());
        }
        self.request = Some(request);
        self.phase = Phase::Checking;
        self.busy = Some(operation);
        self.error = None;
        self.failed_operation = None;
        Ok(())
    }

    pub fn observe(&mut self, actual: Actual, expired: bool) {
        let phase = observed_phase(self.request.as_ref(), &actual);
        self.actual = actual;
        if self.phase == Phase::Checking {
            // Let the compositor apply placement and fullscreen before settling.
            let fullscreen_matches = self
                .request
                .as_ref()
                .is_some_and(|request| self.actual.fullscreen == Some(request.fullscreen));
            if !expired && (phase != Phase::Confirmed || !fullscreen_matches) {
                return;
            }
            let operation = self.busy.take();
            if phase == Phase::Hidden {
                self.error = Some(UiErrorCode::DisplayFailed.into());
                self.failed_operation = operation;
            }
        }
        self.phase = phase;
    }

    pub fn finish_end(&mut self, actual: Actual, failed: bool) {
        if actual.visible == Some(false) {
            self.request = None;
        }
        self.phase = observed_phase(self.request.as_ref(), &actual);
        self.actual = actual;
        self.busy = None;
        self.error = failed.then(|| UiErrorCode::DisplayFailed.into());
        self.failed_operation = failed.then_some(Operation::End);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirmed_requires_observed_visibility_and_the_requested_monitor() {
        let request = Request {
            display_index: Some(1),
            display_name: None,
            fullscreen: true,
        };
        let mut actual = Actual {
            visible: Some(true),
            display_index: Some(1),
            fullscreen: Some(false),
            display_name: None,
        };
        assert_eq!(observed_phase(Some(&request), &actual), Phase::Confirmed);
        actual.display_index = Some(0);
        assert_eq!(observed_phase(Some(&request), &actual), Phase::Unconfirmed);
        actual.display_index = None;
        assert_eq!(observed_phase(Some(&request), &actual), Phase::Unconfirmed);
        actual.visible = None;
        assert_eq!(observed_phase(Some(&request), &actual), Phase::Unconfirmed);
        actual.visible = Some(false);
        assert_eq!(observed_phase(Some(&request), &actual), Phase::Hidden);
    }

    #[test]
    fn display_failure_retains_the_operation_independently_of_visibility() {
        let request = Request {
            display_index: None,
            display_name: None,
            fullscreen: false,
        };
        let hidden = Actual {
            visible: Some(false),
            ..Actual::default()
        };
        let mut state = SlideshowState::default();
        state.begin(Operation::Apply, request.clone()).unwrap();
        state.observe(hidden.clone(), true);
        assert_eq!(state.phase, Phase::Hidden);
        assert_eq!(state.failed_operation, Some(Operation::Apply));
        state.finish_end(hidden, true);
        assert_eq!(state.phase, Phase::Hidden);
        assert_eq!(state.failed_operation, Some(Operation::End));
        assert_eq!(state.error, Some(UiErrorCode::DisplayFailed.into()));
        state.begin(Operation::Apply, request).unwrap();
        assert_eq!(state.failed_operation, None);
    }

    #[test]
    fn end_supersedes_checking_and_releases_the_next_apply() {
        let mut state = SlideshowState::default();
        let request = Request {
            display_index: None,
            display_name: None,
            fullscreen: true,
        };
        state.begin(Operation::Apply, request.clone()).unwrap();
        assert_eq!(
            state.begin(Operation::Swap, request.clone()),
            Err(UiErrorCode::Busy.into())
        );
        state.observe(
            Actual {
                visible: Some(false),
                ..Actual::default()
            },
            false,
        );
        assert_eq!(state.phase, Phase::Checking);
        state.finish_end(
            Actual {
                visible: Some(false),
                ..Actual::default()
            },
            false,
        );
        assert_eq!(state.phase, Phase::Hidden);
        assert_eq!(state.request, None);
        assert_eq!(state.busy, None);
        state.begin(Operation::Apply, request).unwrap();
    }
}
