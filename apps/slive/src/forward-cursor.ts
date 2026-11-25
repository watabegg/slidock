// Cursor dot shown on the slideshow window for presenter input forwarding (UI lane implements).

/** Mount the dot once in the slideshow (audience) window. */
export function mountForwardCursor(): void {}

/** Show the dot at CSS px relative to #viewer's top-left; restarts the 2 s fade timer. */
export function showForwardCursor(_x: number, _y: number): void {}

/** Hide the dot immediately. */
export function hideForwardCursor(): void {}
