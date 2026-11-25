// Cursor dot shown on the slideshow window for presenter input forwarding.

const idleMs = 2000;

let dot: HTMLElement | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function element(): HTMLElement | null {
  dot ??= document.getElementById('forward-cursor');
  return dot;
}

/** Mount the dot once in the slideshow (audience) window. */
export function mountForwardCursor(): void {
  dot = document.getElementById('forward-cursor');
  hideForwardCursor();
}

/** Show the dot at CSS px relative to #viewer's top-left; restarts the 2 s fade timer. */
export function showForwardCursor(x: number, y: number): void {
  const target = element();
  if (!target) return;
  clearTimeout(idleTimer);
  target.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  delete target.dataset.idle;
  target.hidden = false;
  // The CSS fades the dot out (300 ms) once data-idle is set.
  idleTimer = setTimeout(() => {
    target.dataset.idle = 'true';
  }, idleMs);
}

/** Hide the dot immediately. */
export function hideForwardCursor(): void {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  const target = element();
  if (!target) return;
  target.hidden = true;
  delete target.dataset.idle;
}
