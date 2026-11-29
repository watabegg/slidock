import { dirname } from 'node:path';
import { finished } from 'node:stream/promises';
import { withConfigLock } from '../../dist/config.js';

const [configPath, mode] = process.argv.slice(2);

async function holdLock() {
  process.stdout.write('locked\n');
  process.stdin.resume();
  await finished(process.stdin);
}

try {
  if (mode === '--prepare-hold') {
    const { prepareStage } = await import('../../dist/index.js');
    await prepareStage({
      configPath,
      site: dirname(configPath),
      fixturesRoot: dirname(configPath),
      onProgress: holdLock,
    });
  } else {
    await withConfigLock(configPath, mode === '--hold' ? holdLock : async () => {});
  }
} catch (error) {
  if (error.code !== 'CONFIG_LOCKED') throw error;
  console.error(error.code);
  process.exitCode = 1;
}
