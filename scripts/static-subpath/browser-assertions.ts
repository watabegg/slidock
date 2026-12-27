export async function assertBrowserRoutes(c) {
  const results = [];
  const assert = (ok, msg) => {
    if (!ok) throw Error(msg);
  };
  const wait = async (fn, label, ms = 15000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      try {
        const v = fn();
        if (v) return v;
      } catch {}
      await new Promise((r) => setTimeout(r, 30));
    }
    throw Error('Timeout ' + label);
  };
  const test = async (name, fn) => {
    try {
      const details = await fn();
      results.push({ name, status: 'PASS', details });
    } catch (e) {
      const diagnostics = {
        url: win()?.location.href,
        text: doc()?.body?.innerText,
        staticEntry: win()?.__slidockStaticEntry,
        runtime: win()?.__slidevLab,
        scripts: [...(doc()?.scripts || [])].map((script) => script.src),
      };
      results.push({ name, status: 'FAIL', error: String(e), stack: e.stack, diagnostics });
    }
    console.log(JSON.stringify(results.at(-1)));
  };
  const frame = document.createElement('iframe');
  frame.style = 'width:1100px;height:720px';
  document.body.append(frame);
  const win = () => frame.contentWindow;
  const doc = () => frame.contentDocument;
  const router = () => doc()?.getElementById('app')?.__vue_app__?.config.globalProperties.$router;
  const load = async (path) => {
    const old = doc();
    frame.src = path;
    await wait(() => doc() !== old && router(), 'new document router');
    await router().isReady();
  };
  const visible = (page) => {
    const e = doc().querySelector(`#slide-content .slidev-page[data-slidev-no="${page}"]`);
    return (
      e &&
      win().getComputedStyle(e).visibility !== 'hidden' &&
      win().getComputedStyle(e).display !== 'none' &&
      e.getBoundingClientRect().width > 0
    );
  };
  const slide = async (n) => wait(() => visible(n), 'slide ' + n);
  const locationState = () => ({
    path: win().location.pathname,
    search: win().location.search,
    hash: win().location.hash,
  });
  await test('catalog-home-click', async () => {
    frame.src = c.base;
    await wait(() => doc()?.querySelectorAll('a.deck-card').length === 3, 'catalog home');
    const a = [...doc().querySelectorAll('a.deck-card')].find(
      (a) => a.getAttribute('href') === c.base + 'topic/deep/1/',
    );
    assert(a, 'nested catalog link exact');
    a.click();
    await wait(() => router(), 'clicked router');
    await slide(1);
    assert(win().location.pathname === c.base + 'topic/deep/1/', 'clicked nested path');
    return locationState();
  });
  await test('slashless-301-query-hash', async () => {
    const q = '?clicks=2&probe=a%2Bb&x=a+b&x=a%20b';
    await load(c.base + 'welcome/1' + q + '#redirect');
    await slide(1);
    assert(win().location.pathname === c.base + 'welcome/1/', 'slashless301 landed canonical');
    assert(
      win().location.search === q && win().location.hash === '#redirect',
      'browser301 raw query/hash retained',
    );
    return locationState();
  });
  await test('index-alias-first-last-reload', async () => {
    for (const id of ['welcome', 'topic/deep', 'disabled']) {
      await load(c.base + id + '/1/index.html?clicks=2&probe=a%2Bb#keep');
      await slide(1);
      assert(win().location.pathname === c.base + id + '/1/', 'index stripped');
      assert(
        win().location.search === '?clicks=2&probe=a%2Bb' && win().location.hash === '#keep',
        'raw index query/hash preserved',
      );
      for (const n of [1, 2]) {
        await load(c.base + id + '/' + n + '/');
        await slide(n);
        const old = doc();
        win().location.reload();
        await wait(() => doc() !== old && router(), 'reload document');
        await slide(n);
      }
      await load(c.base + id + '/index.html?probe=x#alias');
      await slide(1);
      assert(
        win().location.pathname === c.base + id + '/1/' &&
          win().location.hash === '#alias' &&
          win().location.search === '?probe=x',
        'alias normalized',
      );
    }
    return '3 decks × first/last direct and reload; root/index aliases';
  });
  await test('same-document-clicks-navigation-history', async () => {
    await load(c.base + 'welcome/1/?clicks=0&probe=a%2Bb#keep');
    await slide(1);
    const original = doc();
    const checkClicks = async (n) => {
      await wait(() => Number(router().currentRoute.value.query.clicks || 0) === n, 'clicks ' + n);
      await wait(() => {
        const targets = [
          ...doc().querySelectorAll(
            '#slide-content .slidev-page[data-slidev-no="1"] .slidev-vclick-target',
          ),
        ];
        return (
          targets.length === 2 &&
          targets.filter(
            (e) =>
              win().getComputedStyle(e).visibility !== 'hidden' &&
              win().getComputedStyle(e).opacity !== '0',
          ).length === n
        );
      }, 'click DOM ' + n);
    };
    await checkClicks(0);
    for (const n of [1, 2]) {
      doc().querySelector('[title="Go to next slide"]').click();
      await checkClicks(n);
      assert(win().location.hash === '#keep', 'stock click retains hash');
    }
    const first = locationState();
    doc().querySelector('[title="Go to next slide"]').click();
    await slide(2);
    await wait(
      () => win().location.pathname === c.base + 'welcome/2/',
      'canonical stock next path',
    );
    assert(doc() === original, 'no document reload');
    assert(
      win().location.hash === '#keep' &&
        new URLSearchParams(win().location.search).get('probe') === 'a+b',
      'next query/hash retained',
    );
    win().history.back();
    await slide(1);
    await wait(
      () =>
        win().location.pathname.endsWith('/1/') &&
        new URLSearchParams(win().location.search).get('clicks') === '2',
      'back',
    );
    assert(
      win().location.hash === first.hash && win().location.search === first.search,
      'back restores exact state',
    );
    win().history.forward();
    await wait(() => win().location.pathname === c.base + 'welcome/2/', 'forward URL');
    await slide(2);
    assert(win().location.hash === '#keep' && doc() === original, 'forward retains hash/document');
    return { first, last: locationState() };
  });
  await test('guard-only-push-history-probe', async () => {
    await load(c.base + 'welcome/1/?probe=guard#guard');
    await slide(1);
    const before = win().history.length;
    await router().push({ path: '/2', query: { probe: 'guard' }, hash: '#guard' });
    assert(win().location.pathname === c.base + 'welcome/2/', 'guard canonical');
    const after = win().history.length;
    assert(
      after === before,
      'normalization replace removes push entry; source must generate slash first',
    );
    return {
      before,
      after,
      decision: 'patch Slidev path generators so normal push uses canonical slash before guard',
    };
  });
  await test('presenter-overview-direct-reload-inventory', async () => {
    for (const id of ['welcome', 'topic/deep'])
      for (const route of ['presenter/2/', 'overview/']) {
        await load(c.base + id + '/' + route + '?probe=aux#aux');
        await wait(() => doc().querySelector('.slidev-page'), 'aux render');
        const expected = route.startsWith('presenter') ? 'presenter' : 'overview';
        assert(router().currentRoute.value.name === expected, 'actual route ' + expected);
        const old = doc();
        win().location.reload();
        await wait(() => doc() !== old && router(), 'aux reload');
        await router().isReady();
        await wait(() => doc().querySelector('.slidev-page'), 'aux reload rendered');
        assert(router().currentRoute.value.name === expected, 'reloaded route');
      }
    for (const route of [
      'entry/',
      'overview/',
      'notes/',
      'notes-edit/',
      'presenter/',
      'presenter/1/',
      'presenter/2/',
    ])
      assert(
        (await fetch(c.base + 'disabled/' + route)).status === 404,
        'disabled route 404 ' + route,
      );
    return 'presenter enabled direct/reload; disabled routes absent';
  });
  await test('images-font-group-js-200', async () => {
    await load(c.base + 'topic/deep/1/');
    await slide(1);
    await doc().fonts.ready;
    await wait(
      () => doc().querySelector('#slide-content img[alt=local]')?.naturalWidth > 0,
      'local image decoded',
    );
    await doc().fonts.load('16px FixtureLocal');
    assert(doc().fonts.check('16px FixtureLocal'), 'local font loaded');
    const image = doc().querySelector('#slide-content img[alt=local]');
    assert(
      image.src.startsWith(location.origin + c.base + '_profiles/'),
      'fixture image emitted as file',
    );
    assert((await fetch(image.src)).status === 200, 'fixture image HTTP 200');
    const resources = win()
      .performance.getEntriesByType('resource')
      .filter((r) => r.name.startsWith(location.origin));
    assert(
      resources.some(
        (r) =>
          r.name.includes(
            c.manifest.groups.find((g) => g.decks.includes('topic/deep')).assetBase,
          ) && r.name.endsWith('.js'),
      ),
      'group js requested',
    );
    assert(
      resources.some((r) => r.name.endsWith('.ttf')),
      'local font requested',
    );
    assert(
      resources.some((r) => r.name.endsWith('.svg')),
      'local image requested',
    );
    for (const r of resources) assert((await fetch(r.name)).status === 200, 'asset 200 ' + r.name);
    return { image: image.src, resources: resources.map((r) => r.name) };
  });
  await test('missing-page-asset-404-no-bridge', async () => {
    for (const path of [
      'welcome/0/',
      'welcome/3/',
      'welcome/01/',
      'welcome/NaN/',
      c.manifest.groups.find((g) => g.decks.includes('welcome')).assetBase.slice(c.base.length) +
        'assets/missing.js',
      'absent/1/',
    ]) {
      const r = await fetch(c.base + path);
      assert(r.status === 404, '404 ' + path);
      assert(!(await r.text()).includes('__nativeSlidevBridge'), '404 not bridge');
    }
    return 'missing pages/assets are HTTP 404';
  });
  frame.remove();
  return results;
}
