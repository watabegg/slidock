import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { chromium } from 'playwright-chromium';
import { buildHub } from '../dist/node/index.js';

const repository = resolve(import.meta.dirname, '../../..');
const require = createRequire(import.meta.url);
const theme = dirname(require.resolve('@slidev/theme-default/package.json'));

for (const runtime of ['.', 'examples/slidev52']) {
  test(
    `thumbnail edges and dimensions preserve rounded and 4:3 canvases (${runtime})`,
    { timeout: 180_000 },
    async (t) => {
      await mkdir(join(repository, 'artifacts'), { recursive: true });
      const root = await mkdtemp(join(repository, 'artifacts/thumbnail-edges-'));
      t.after(() => rm(root, { recursive: true, force: true }));
      const sourceRoot = join(root, 'source');
      await mkdir(sourceRoot);
      const browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROMIUM_EXECUTABLE,
      });
      t.after(() => browser.close());
      const page = await browser.newPage();
      for (const aspect of ['16/9', '4/3']) {
        const entry = join(sourceRoot, 'slides.md');
        await writeFile(
          entry,
          `---\naspectRatio: ${aspect}\nfonts:\n  webfonts: []\n---\n<style>\n.slidev-layout { background: white !important; color: black !important }\n</style>\n`,
        );
        const outDir = join(root, aspect.replace('/', '-'));
        await buildHub({
          baseDir: repository,
          dependencyRoot: join(repository, runtime),
          sourceRoot,
          outDir,
          theme,
          decks: [{ id: 'blank', entry }],
          offline: false,
          thumbnails: 'auto',
          chromiumExecutable: process.env.CHROMIUM_EXECUTABLE,
        });
        const png = await readFile(join(outDir, 'thumbnails/blank.png'));
        assert.equal(png.readUInt32BE(16), 1200);
        assert.equal(png.readUInt32BE(20), 675);
        const edges = await page.evaluate(async (base64) => {
          const image = new Image();
          image.src = `data:image/png;base64,${base64}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(image, 0, 0);
          return [
            [0, 337],
            [1199, 337],
            [600, 0],
            [600, 674],
            [600, 337],
          ].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
        }, png.toString('base64'));
        const white = [255, 255, 255, 255];
        assert.deepEqual(edges.slice(2), [white, white, white]);
        if (aspect === '16/9') assert.deepEqual(edges.slice(0, 2), [white, white]);
        else
          assert.deepEqual(edges.slice(0, 2), [
            [0, 0, 0, 255],
            [0, 0, 0, 255],
          ]);
      }
    },
  );
}
