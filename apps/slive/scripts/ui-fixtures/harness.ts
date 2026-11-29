// Renders the Slive views from a mock view model. Bundled by ../ui-fixture.mjs; never shipped.
import type { LibraryViewModel, PresenterViewModel } from '../../src/contract';
import { mountForwardCursor, showForwardCursor } from '../../src/forward-cursor';
import { renderLibrary } from '../../src/library-view';
import { mountPresenterView, renderPresenter, renderTime } from '../../src/presenter-view';
import { mountSettings } from '../../src/settings';

type Fixture = {
  theme: 'light' | 'dark';
  presenter: PresenterViewModel;
  library: LibraryViewModel;
  time: { elapsed: string; clock: string };
  open?: 'popover';
  /** Renders the slideshow window, with the forwarding cursor at a fraction of #viewer if given. */
  audience?: { cursor?: [number, number]; darkSlide?: boolean; blackout?: boolean };
  /** The frame controller's #viewer[data-frame-state] while a frame is loading again or failed. */
  frameState?: 'loading' | 'failed';
  /** Opens the settings dialog. With saveFails, toggles the resync checkbox and rejects the save. */
  settings?: { resyncOnResume: boolean; saveFails?: boolean };
};

const fixture = (window as unknown as { __fixture: Fixture }).__fixture;

const thumbnailStyles: Record<string, [string, string]> = {
  dark: ['radial-gradient(120% 90% at 80% 10%,#25545a 0,#101c2c 45%,#2a2340 100%)', '#ffffff'],
  light: ['#ffffff', '#111111'],
  tan: ['#c1926b', '#4a2814'],
  mint: ['#e6f5f0', '#145e55'],
};

/** Placeholder thumbnails drawn as SVG so the fixture needs no network. */
function thumbnail(spec: string): string {
  const [kind = 'light', title = '', author = ''] = spec.slice('fixture:'.length).split('|');
  const fill =
    kind === 'dark'
      ? '<defs><radialGradient id="g" cx="80%" cy="10%" r="120%"><stop offset="0" stop-color="#25545a"/><stop offset=".45" stop-color="#101c2c"/><stop offset="1" stop-color="#2a2340"/></radialGradient></defs><rect width="320" height="180" fill="url(#g)"/>'
      : `<rect width="320" height="180" fill="${thumbnailStyles[kind]?.[0] ?? '#fff'}"/>`;
  const color = thumbnailStyles[kind]?.[1] ?? '#111';
  const escape = (value: string) =>
    value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">${fill}<text x="29" y="94" font-family="system-ui,sans-serif" font-size="20" font-weight="700" fill="${color}">${escape(title)}</text><text x="29" y="114" font-family="system-ui,sans-serif" font-size="9" fill="${color}" opacity=".7">${escape(author)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Placeholder slide documents that mirror the mock's synthetic deck. */
function slideDocument(page: number, shown: number, dark = false): string {
  const body =
    page === 12
      ? `<h4>書き込み遅延の内訳</h4><ul>${[
          'fsync 待ち：p99 の 71%',
          'レプリケーション：22%',
          'ネットワーク：7%',
        ]
          .map((text, index) => `<li class="${index < shown ? '' : 'h'}">${text}</li>`)
          .join('')}</ul><div class="bars">${[71, 22, 7]
          .map((h, index) => `<i class="${index < shown ? '' : 'h'}" style="height:${h}%"></i>`)
          .join('')}</div>`
      : page === 13
        ? '<h4>改善方針</h4><ul><li>グループコミットで fsync をまとめる</li><li>WAL を専用デバイスへ分離する</li><li>レプリカへの送信を並列化する</li></ul>'
        : page === 14
          ? '<h4>グループコミットの効果</h4><ul><li>p99：180ms → 64ms</li><li>スループット：1.8 倍</li></ul>'
          : page === 11
            ? '<h4>計測環境</h4><ul><li>3 ノード、NVMe SSD、10GbE</li><li>書き込み 4KB、同時接続 64</li></ul>'
            : `<div class="title"><h4>${page}</h4><p>佐藤 遥 · 2026/11/18</p></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:${dark ? '#101c2c' : '#fff'};color:${dark ? '#f2f4f7' : '#1b1b1b'};font-family:system-ui,'Noto Sans CJK JP',sans-serif}
body{position:relative;padding:7vw;box-sizing:border-box}
h4{margin:0 0 3.5vw;font-size:4.4vw;font-weight:500;line-height:1.25}
ul{margin:0;padding:0 0 0 3vw;font-size:2.5vw;line-height:2}
.h{visibility:hidden}
.bars{position:absolute;right:8vw;bottom:9vw;display:flex;align-items:flex-end;gap:2vw;height:26vw}
.bars i{width:7vw;background:#2f6fde;border-radius:.6vw .6vw 0 0}
.title{height:100%;display:flex;flex-direction:column;justify-content:center}
.title h4{font-size:5.4vw;margin:0}.title p{font-size:2.2vw;color:#666;margin-top:1.5vw}
</style></head><body>${body}</body></html>`;
}

document.documentElement.dataset.theme = fixture.theme;
const vm = fixture.presenter;
const deck = document.getElementById('deck') as HTMLIFrameElement;

function renderAudience({ cursor, darkSlide, blackout }: NonNullable<Fixture['audience']>): void {
  document.body.classList.add('audience');
  deck.srcdoc = slideDocument(vm.page, vm.clickIndex, darkSlide);
  document.getElementById('blackout')!.hidden = !blackout;
  mountForwardCursor();
  if (!cursor) return;
  const viewer = document.getElementById('viewer')!.getBoundingClientRect();
  showForwardCursor(cursor[0] * viewer.width, cursor[1] * viewer.height);
}

function renderPresenterWindow(): void {
  document.body.classList.add('presenter');
  mountPresenterView();
  deck.srcdoc = slideDocument(vm.page, vm.clickIndex);
  const preview = document.getElementById('next-preview') as HTMLIFrameElement;
  if (vm.next.kind !== 'end') preview.srcdoc = slideDocument(vm.next.page, vm.next.clickIndex);

  for (const group of fixture.library.groups)
    for (const card of group.cards)
      if (card.thumbnailUrl?.startsWith('fixture:'))
        card.thumbnailUrl = thumbnail(card.thumbnailUrl);

  renderPresenter(vm);
  renderLibrary(fixture.library);
  renderTime(fixture.time.elapsed, fixture.time.clock);
  // Rendering twice must give the same DOM.
  renderPresenter(vm);
  renderLibrary(fixture.library);

  if (fixture.open === 'popover') document.getElementById('slideshow-chip')!.click();
}

async function openSettings({
  resyncOnResume,
  saveFails,
}: NonNullable<Fixture['settings']>): Promise<void> {
  const preferences = {
    theme: fixture.theme,
    resyncOnResume,
    connection: 'web',
    url: 'https://slides.example.com',
    localAvailable: false,
  };
  const invoke = async (command: string): Promise<unknown> =>
    command === 'settings_get' ? preferences : undefined;
  (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
    core: { invoke },
    event: { listen: async () => () => {} },
  };
  mountSettings({
    leave: () => {},
    applyTheme: (theme) => {
      for (const button of document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]'))
        button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme));
    },
    setResync: async () => {
      if (saveFails) throw new Error('fixture');
    },
  });
  document.querySelector<HTMLButtonElement>('[data-open-settings]')!.click();
  const dialog = document.getElementById('settings-dialog') as HTMLDialogElement;
  while (!dialog.open) await new Promise((done) => setTimeout(done, 10));
  if (saveFails) {
    const resync = document.getElementById('resync-on-resume') as HTMLInputElement;
    resync.click();
    while (resync.disabled || resync.checked !== resyncOnResume)
      await new Promise((done) => setTimeout(done, 10));
  }
  (document.activeElement as HTMLElement | null)?.blur();
}

if (fixture.frameState) document.getElementById('viewer')!.dataset.frameState = fixture.frameState;
if (fixture.audience) renderAudience(fixture.audience);
else renderPresenterWindow();
void (fixture.settings ? openSettings(fixture.settings) : Promise.resolve()).then(() => {
  (window as unknown as { __fixtureReady: boolean }).__fixtureReady = true;
});
