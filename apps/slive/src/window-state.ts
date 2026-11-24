import type { PresenterWindowState, ResizeEdge } from './contract';

export const initialWindowState: PresenterWindowState = {
  platform: 'other',
  maximized: false,
  fullscreen: false,
  edgeResize: true,
};
const edges: ReadonlySet<string> = new Set<ResizeEdge>([
  'North',
  'South',
  'East',
  'West',
  'NorthEast',
  'NorthWest',
  'SouthEast',
  'SouthWest',
]);

export function resizeEdge(event: MouseEvent, state: PresenterWindowState): ResizeEdge | null {
  if (event.button !== 0 || !state.edgeResize || state.maximized || state.fullscreen) return null;
  const edge = event.target instanceof HTMLElement ? event.target.dataset.resizeEdge : undefined;
  return edge && edges.has(edge) ? (edge as ResizeEdge) : null;
}
