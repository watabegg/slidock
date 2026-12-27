import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { StageToolsError, withConfigLock, writeConfigAtomically } from '../dist/config.js';

test('config updates hold an exclusive private lock and release it after success or failure', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stage-tools-lock-'));
  const configPath = path.join(directory, 'local-config.json');
  const lockPath = `${configPath}.lock`;
  const config = {
    schemaVersion: 1,
    decks: [],
    notes: {},
    approvedSourceRoot: directory,
    viewerOrigin: 'https://slides.example.com',
  };
  try {
    await withConfigLock(configPath, async (canonicalPath) => {
      assert.equal(canonicalPath, path.join(await realpath(directory), 'local-config.json'));
      if (process.platform !== 'win32') assert.equal((await lstat(lockPath)).mode & 0o777, 0o600);
      await assert.rejects(
        withConfigLock(configPath, async () => {}),
        (error) => error instanceof StageToolsError && error.code === 'CONFIG_LOCKED',
      );
      await writeConfigAtomically(canonicalPath, config);
    });
    assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), config);
    assert.ok((await lstat(lockPath)).isFile());
    await writeFile(lockPath, 'existing sidecar');

    await assert.rejects(
      withConfigLock(configPath, async () => {
        throw new Error('injected config update failure');
      }),
      /injected config update failure/,
    );
    await withConfigLock(configPath, async () => {});
    assert.equal(await readFile(lockPath, 'utf8'), 'existing sidecar');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('killing a Node writer releases the lock on its persistent sidecar', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stage-tools-lock-'));
  const configPath = path.join(directory, 'local-config.json');
  const fixture = fileURLToPath(new URL('./fixtures/config-lock-writer.ts', import.meta.url));
  const child = spawn(process.execPath, [fixture, configPath, '--hold'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill('SIGKILL');
    await exited.catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });

  const [message] = await Promise.race([
    once(child.stdout, 'data', { signal: AbortSignal.timeout(10_000) }),
    exited.then(([code, signal]) => {
      assert.fail(`writer exited before acquiring the lock (${code ?? signal})`);
    }),
  ]);
  assert.equal(message.toString(), 'locked\n');
  await assert.rejects(
    withConfigLock(configPath, async () => {}),
    { code: 'CONFIG_LOCKED' },
  );

  assert.ok(child.kill('SIGKILL'));
  assert.deepEqual(await exited, [null, 'SIGKILL']);
  assert.ok((await lstat(`${configPath}.lock`)).isFile());
  await withConfigLock(configPath, async () => {});
});

test(
  'chmod failure closes the locked handle and leaves the sidecar reusable',
  { skip: process.platform === 'win32' },
  async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'stage-tools-lock-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const configPath = path.join(directory, 'local-config.json');
    const lockPath = `${configPath}.lock`;
    const sample = await open(lockPath, 'a', 0o600);
    await sample.close();

    const failure = Object.assign(new Error('injected fchmod failure'), { code: 'EPERM' });
    let openedHandle;
    t.mock.method(
      Object.getPrototypeOf(sample),
      'chmod',
      async function () {
        // eslint-disable-next-line typescript/no-this-alias -- captures the FileHandle the mock was called on
        openedHandle = this;
        throw failure;
      },
      { times: 1 },
    );

    await assert.rejects(
      withConfigLock(configPath, async () => assert.fail('must abort before the config update')),
      (error) =>
        error instanceof StageToolsError &&
        error.code === 'CONFIG_WRITE_FAILED' &&
        error.cause === failure,
    );
    assert.equal(openedHandle.fd, -1);
    assert.ok((await lstat(lockPath)).isFile());
    await withConfigLock(configPath, async () => {});
  },
);
