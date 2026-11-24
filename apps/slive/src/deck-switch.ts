import type { DeckSwitch, NextPreview } from './contract';

export const initialDeckSwitch: DeckSwitch = { kind: 'idle', requestId: 0 };

export function acceptsSwitch(current: DeckSwitch, next: DeckSwitch): boolean {
  if (next.requestId !== current.requestId) return next.requestId > current.requestId;
  // A slow invoke response can arrive after a terminal event for this request.
  return current.kind === 'pending' && next.kind !== 'pending';
}

export function nextPreview(state: NativeSession, clickTotals: number[]): NextPreview {
  const clickTotal = clickTotals[state.page - 1] ?? 0;
  if (state.clickIndex < clickTotal)
    return {
      kind: 'click',
      page: state.page,
      clickIndex: state.clickIndex + 1,
      clickTotal,
      status: 'loading',
    };
  if (state.page < clickTotals.length)
    return {
      kind: 'page',
      page: state.page + 1,
      clickIndex: 0,
      clickTotal: clickTotals[state.page] ?? 0,
      status: 'loading',
    };
  return { kind: 'end' };
}
