import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type {
  NativeDeck,
  ValidatedNativeDeck,
  ValidatedPlayerDocument,
} from '@slidock/protocol/contracts';

export type StageToolsErrorCode =
  | 'INVALID_INPUT'
  | 'CONFIG_LOCKED'
  | 'CONFIG_WRITE_FAILED'
  | 'PREPARE_FAILED'
  | 'CONNECT_FAILED';

export class StageToolsError extends Error {
  readonly code: StageToolsErrorCode;

  constructor(code: StageToolsErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'StageToolsError';
    this.code = code;
  }
}

export type StageNoteSlot = { start: number; end: number } | null;

export type StageDeckNotes = {
  source: string;
  revision: string;
  slots: StageNoteSlot[];
};

type LocalStagePaths = {
  notes: Record<string, StageDeckNotes>;
  approvedSourceRoot: string;
  siteRoot: string;
};

type StageConfigV2 = {
  schemaVersion: 2;
  viewerBasePath: string;
  playerSchemaVersion: ValidatedPlayerDocument['schemaVersion'];
  decks: ValidatedNativeDeck[];
};

export type LocalStageConfig = LocalStagePaths &
  ({ schemaVersion: 1; decks: NativeDeck[] } | StageConfigV2);

export type RemoteStageConfig = {
  notes: Record<string, never>;
  approvedSourceRoot: string;
  viewerOrigin: string;
  authHeadersFile?: string;
} & StageConfigV2;

export type StageConfig = LocalStageConfig | RemoteStageConfig;

function absolutePath(value: string): string {
  if (!path.isAbsolute(value) || value.includes('\0'))
    throw new StageToolsError('INVALID_INPUT', 'config path must be an absolute path');
  return path.resolve(value);
}

async function canonicalConfigPath(configPath: string): Promise<string> {
  const absolute = absolutePath(configPath);
  const directory = path.dirname(absolute);
  await fs.mkdir(directory, { recursive: true });
  const realDirectory = await fs.realpath(directory);
  return path.join(realDirectory, path.basename(absolute));
}

async function lockConfigFile(handle: FileHandle, canonicalPath: string): Promise<void> {
  const { flockSync } = await import('fs-ext-extra-prebuilt');
  try {
    flockSync(handle.fd, 'exnb');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EAGAIN' && code !== 'EWOULDBLOCK') throw error;
    throw new StageToolsError(
      'CONFIG_LOCKED',
      `native config is already being updated: ${canonicalPath}`,
      { cause: error },
    );
  }
}

export async function withConfigLock<T>(
  configPath: string,
  operation: (canonicalPath: string) => Promise<T>,
): Promise<T> {
  const canonicalPath = await canonicalConfigPath(configPath);
  let handle: FileHandle | undefined;
  try {
    try {
      handle = await fs.open(
        `${canonicalPath}.lock`,
        fsConstants.O_CREAT | fsConstants.O_RDWR,
        0o600,
      );
      await lockConfigFile(handle, canonicalPath);
      if (process.platform !== 'win32') await handle.chmod(0o600);
    } catch (error) {
      if (error instanceof StageToolsError) throw error;
      throw new StageToolsError(
        'CONFIG_WRITE_FAILED',
        `could not lock native config ${canonicalPath}`,
        { cause: error },
      );
    }
    return await operation(canonicalPath);
  } finally {
    // Keep the sidecar so every writer locks the same file.
    await handle?.close().catch(() => {});
  }
}

export async function writeConfigAtomically(
  configPath: string,
  config: StageConfig,
): Promise<void> {
  const destination = absolutePath(configPath);
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    await fs.chmod(temporary, 0o600);
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw new StageToolsError(
      'CONFIG_WRITE_FAILED',
      `could not write native config ${destination}`,
      {
        cause: error,
      },
    );
  }
}
