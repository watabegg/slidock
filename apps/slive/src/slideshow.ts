import type { SlideshowState } from './contract';

export const initialSlideshow: SlideshowState = {
  revision: 0,
  phase: 'hidden',
  request: null,
  actual: { visible: false, displayIndex: null, displayName: null, fullscreen: null },
  busy: null,
  error: null,
};

export function slideshowActions(
  state: SlideshowState,
  opened: boolean,
  pending: boolean,
  displays: number,
) {
  const visible = state.actual.visible === true;
  const canApply = opened && !pending && state.busy === null;
  return {
    blackout: visible && !pending,
    startSlideshow: canApply,
    swapSlideshow: canApply && visible && displays >= 2,
    endSlideshow: state.phase !== 'hidden' && state.busy !== 'end',
  };
}
