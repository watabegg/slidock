export function injectSlideNavigationConfig(
  html: string,
  navigation: Record<string, unknown> = {},
) {
  const headEnd = /<\/head\s*>/iu;
  if (!headEnd.test(html)) throw new Error('Slidev HTML has no closing head element');
  const json = JSON.stringify(navigation).replaceAll('<', '\\u003c');
  return html.replace(
    headEnd,
    (closing) =>
      `<script type="application/json" id="slidock-slide-navigation">${json}</script>${closing}`,
  );
}
