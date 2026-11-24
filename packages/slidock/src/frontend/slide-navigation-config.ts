import { getSiteBasePath } from '@slidock/slidock/client';

export function readSlideNavigation(): { href: string; label: string | null } | null {
  if (typeof window === 'undefined' || window.parent !== window) return null;
  const query = new URLSearchParams(window.location.search);
  if (['embedded', 'labThumbnail', 'nativePreview', 'nativeProtocol'].some((key) => query.has(key)))
    return null;
  const raw = document.getElementById('slidock-slide-navigation')?.textContent;
  let config: { enabled?: unknown; homeHref?: unknown; homeLabel?: unknown } | null = null;
  if (raw) {
    try {
      config = JSON.parse(raw);
    } catch {
      // A missing or malformed optional config uses the site's base path.
    }
  }
  if (config?.enabled === false) return null;
  return {
    href: typeof config?.homeHref === 'string' ? config.homeHref : getSiteBasePath(),
    label: typeof config?.homeLabel === 'string' ? config.homeLabel : null,
  };
}
