const paths: Record<string, string> = {
  settings:
    '<path d="m9 3-.6 2.2-2 .9-2-.6-2 3.5 1.6 1.6v2.4L2.4 15l2 3.5 2-.6 2 .9L9 21h4l.6-2.2 2-.9 2 .6 2-3.5-1.6-1.6V11l1.6-1.6-2-3.5-2 .6-2-.9L13 3z"/><circle cx="11" cy="12" r="3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon: '<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z"/>',
  back: '<path d="M19 12H5m6-6-6 6 6 6"/>',
  previous: '<path d="m14 6-6 6 6 6"/>',
  next: '<path d="m10 6 6 6-6 6"/>',
  monitor: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M12 16v5m-4 0h8"/>',
  // Monitor with a slash (candidate 3 of the blackout icon study).
  blackout:
    '<rect x="3" y="4" width="18" height="12.5" rx="2"/><path d="M12 16.5V20m-4 0h8"/><path d="M5 21.5 19 2.5"/>',
  // Arrow cursor for forwarding the presenter's mouse to the slideshow.
  pointer: '<path d="M6 3.5v15l3.9-3.7 2.5 5.7 2.4-1-2.5-5.6h5.2z"/>',
  play: '<path d="m8 5 11 7-11 7z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  reset: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/>',
  save: '<path d="M5 3h12l4 4v14H3V3zM7 3v6h10V3M7 21v-8h10v8"/>',
  swap: '<path d="M3 7h18m-4-4 4 4-4 4M21 17H3m4-4-4 4 4 4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>',
  warn: '<path d="M12 4 3 20h18L12 4zm0 6v5m0 3v.01"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m4 20 16-16"/>',
  'window-minimize': '<path d="M6 16h12"/>',
  'window-maximize': '<rect x="6.5" y="6.5" width="11" height="11" rx="1"/>',
  'window-restore':
    '<rect x="6" y="9" width="9" height="9" rx="1"/><path d="M9.5 9V6.5H18V15h-3"/>',
  'window-close': '<path d="m7 7 10 10M7 17 17 7"/>',
};
export function setIcon(element: Element, name: string): void {
  if (element.getAttribute('data-icon-current') === name) return;
  element.setAttribute('data-icon-current', name);
  element.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? ''}</svg>`;
}
export function installIcons(): void {
  document
    .querySelectorAll<HTMLElement>('[data-icon]')
    .forEach((element) => setIcon(element, element.dataset.icon!));
}
