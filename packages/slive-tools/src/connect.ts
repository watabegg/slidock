import path from 'node:path';
import { parseRemoteSiteUrl } from '@slidock/protocol/contracts';
import type { RemoteStageConfig } from './config.js';
import { StageToolsError, withConfigLock, writeConfigAtomically } from './config.js';
import { readAuthHeadersFile } from './auth-headers.mjs';
import { fetchPlayerDocument, normalizeOrigin } from './connect-core.mjs';

export type ConnectStageOptions = {
  origin: string;
  configPath: string;
  headersFile?: string;
  fetchImpl?: typeof fetch;
};
export type ConnectStageResult = {
  config: RemoteStageConfig;
  configPath: string;
  unsupportedDecks: Array<{ id: string; reason: string }>;
};

function requireAbsolutePath(name: string, value: string): string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0'))
    throw new StageToolsError('INVALID_INPUT', `${name} must be an absolute path`);
  return path.resolve(value);
}

/** Fetch and validate remote metadata before atomically changing the selected config. */
export async function connectStage(options: ConnectStageOptions): Promise<ConnectStageResult> {
  try {
    const configInput = requireAbsolutePath('configPath', options.configPath);
    const headersFile =
      options.headersFile === undefined
        ? undefined
        : requireAbsolutePath('headersFile', options.headersFile);
    const site = parseRemoteSiteUrl(options.origin);

    return await withConfigLock(configInput, async (configPath) => {
      const auth =
        headersFile === undefined
          ? undefined
          : await readAuthHeadersFile(headersFile, site.origin, normalizeOrigin);
      const result = await fetchPlayerDocument(site.siteUrl, {
        fetchImpl: options.fetchImpl,
        requestHeaders: auth?.headers,
      });
      const config: RemoteStageConfig = {
        schemaVersion: 2,
        viewerBasePath: result.basePath,
        playerSchemaVersion: result.schemaVersion,
        decks: result.decks,
        notes: {},
        approvedSourceRoot: path.dirname(configPath),
        viewerOrigin: site.origin,
        ...(auth === undefined ? {} : { authHeadersFile: auth.absolutePath }),
      };
      await writeConfigAtomically(configPath, config);
      return { config, configPath, unsupportedDecks: result.unsupportedDecks };
    });
  } catch (error) {
    if (error instanceof StageToolsError) throw error;
    const message = error instanceof Error ? error.message : 'stage connection failed';
    if (options?.headersFile === undefined)
      throw new StageToolsError('CONNECT_FAILED', message, { cause: error });
    throw new StageToolsError('CONNECT_FAILED', message);
  }
}
