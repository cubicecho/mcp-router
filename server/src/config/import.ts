// First boot on an empty database: the config files an older router kept under DATA_DIR/config move into the tables.
import { existsSync } from 'node:fs';
import { readdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import {
  type ServerConfig,
  type SettingsFile,
  serverConfigSchema,
  settingsFileSchema,
  type WorkspaceFile,
  workspaceFileSchema,
  workspaceMemberSchema,
} from '@mcp-router/shared';
import type { DB } from '../db/client.ts';
import { settings } from '../db/tables/settings.ts';
import { convertRegistrySource } from './registry-source.ts';
import { settingsToRow } from './rows.ts';
import { importWorkspace, upsertServer } from './writes.ts';

/** What an imported file is renamed to, so it is kept but never read again. */
export const IMPORTED_SUFFIX = '.imported';

/** One config file read and validated. */
interface FoundFile<T> {
  file: string;
  value: T;
  /** Whether it held keys the tables have no column for, which are dropped. */
  hasUnknownKeys: boolean;
}

/** Everything read from a config dir. */
interface ConfigFiles {
  settings: FoundFile<SettingsFile> | undefined;
  servers: FoundFile<ServerConfig>[];
  workspaces: FoundFile<WorkspaceFile>[];
}

/** What the import moved into the database. */
export interface ImportSummary {
  /** The files imported, each now renamed with {@link IMPORTED_SUFFIX}. */
  files: string[];
  servers: number;
  workspaces: number;
}

/**
 * Whether a parsed value has keys outside a list.
 *
 * @param value - Parsed JSON.
 * @param known - The keys a schema names.
 * @returns True when it is an object with a key not in `known`.
 */
function hasKeysBeyond(value: unknown, known: readonly string[]): boolean {
  const isObject = typeof value === 'object' && value !== null;
  if (isObject === false) {
    return false;
  }
  return Object.keys(value).some((key) => known.includes(key) === false);
}

/**
 * Lists the top-level members of a record that are objects.
 *
 * @param value - Parsed JSON that should be a record of objects.
 * @returns Its values, or none when it is not an object.
 */
function recordValues(value: unknown): unknown[] {
  return typeof value === 'object' && value !== null ? Object.values(value) : [];
}

/**
 * Reads and validates one config file.
 *
 * @typeParam T - The validated shape.
 * @param file - The file's path, named in the error.
 * @param parse - Validates the parsed JSON, and says whether it held unknown keys; throws to reject it.
 * @returns The file.
 * @throws An Error naming the file when the JSON or the validation fails.
 */
async function readConfigFile<T>(
  file: string,
  parse: (json: unknown) => { value: T; hasUnknownKeys: boolean },
): Promise<FoundFile<T>> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch (cause) {
    throw new Error(`${file} is not valid JSON: ${errorMessage(cause)}`, { cause });
  }
  try {
    return { file, ...parse(json) };
  } catch (cause) {
    throw new Error(`${file} failed validation: ${errorMessage(cause)}`, { cause });
  }
}

/**
 * Reads every `*.json` in a folder, logging and skipping a file that is invalid, as the file-backed store did.
 *
 * @typeParam T - The validated shape.
 * @param dir - The folder; a missing one holds nothing.
 * @param parse - Validates one file's JSON.
 * @returns The valid files, by file name.
 */
async function readConfigFolder<T>(
  dir: string,
  parse: (json: unknown) => { value: T; hasUnknownKeys: boolean },
): Promise<FoundFile<T>[]> {
  const isMissing = existsSync(dir) === false;
  if (isMissing) {
    return [];
  }
  const names = (await readdir(dir)).filter((name) => name.endsWith('.json')).sort();
  const read: FoundFile<T>[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      read.push(await readConfigFile(file, parse));
    } catch (error) {
      // Left in place, not renamed, so it can be fixed and added again by hand.
      console.error(`[db] not importing ${file}: ${errorMessage(error)}`);
    }
  }
  return read;
}

const SETTINGS_KEYS = Object.keys(settingsFileSchema.shape);
const SERVER_KEYS = Object.keys(serverConfigSchema.shape);
const WORKSPACE_KEYS = Object.keys(workspaceFileSchema.shape);
const MEMBER_KEYS = Object.keys(workspaceMemberSchema.shape);

/**
 * Reads every config file under a config dir.
 *
 * @param configDir - `DATA_DIR/config`.
 * @returns What was found.
 * @throws When settings.json is invalid.
 */
async function readConfigDir(configDir: string): Promise<ConfigFiles> {
  const settingsFile = path.join(configDir, 'settings.json');
  return {
    settings: existsSync(settingsFile)
      ? await readConfigFile(settingsFile, (json) => ({
          value: settingsFileSchema.parse(json),
          hasUnknownKeys: hasKeysBeyond(json, SETTINGS_KEYS),
        }))
      : undefined,
    servers: await readConfigFolder(path.join(configDir, 'servers'), (json) => ({
      value: serverConfigSchema.parse(convertRegistrySource(json)),
      hasUnknownKeys: hasKeysBeyond(json, SERVER_KEYS),
    })),
    workspaces: await readConfigFolder(path.join(configDir, 'workspaces'), (json) => {
      const members = typeof json === 'object' && json !== null && 'members' in json ? json.members : {};
      return {
        value: workspaceFileSchema.parse(json),
        hasUnknownKeys:
          hasKeysBeyond(json, WORKSPACE_KEYS) ||
          recordValues(members).some((member) => hasKeysBeyond(member, MEMBER_KEYS)),
      };
    }),
  };
}

/**
 * Fills an empty database: imports the config files under `configDir` in one transaction, then renames each imported
 * file to `<file>.imported`. What the files leave out is seeded: the settings row with its defaults.
 *
 * @param db - A migrated database with no settings row.
 * @param configDir - `DATA_DIR/config`; missing is the same as empty.
 * @returns What was imported.
 * @throws When settings.json is invalid, having stored nothing.
 */
export async function seedDatabase(db: DB, configDir: string): Promise<ImportSummary> {
  const found = await readConfigDir(configDir);
  await db.transaction(async (tx) => {
    const seededSettings = found.settings?.value ?? settingsFileSchema.parse({});
    await tx.insert(settings).values(settingsToRow(seededSettings));
    for (const server of found.servers) {
      await upsertServer(tx, server.value);
    }
    // After the servers, which the memberships point at.
    for (const workspace of found.workspaces) {
      await importWorkspace(tx, workspace.value);
    }
  });

  const imported = [found.settings, ...found.servers, ...found.workspaces].flatMap((read) =>
    read === undefined ? [] : [read],
  );
  for (const { file } of imported) {
    try {
      await rename(file, `${file}${IMPORTED_SUFFIX}`);
    } catch (error) {
      // The rows are committed, and a database with a settings row is never imported into again.
      console.warn(`[db] imported ${file} but could not rename it: ${errorMessage(error)}`);
    }
  }
  const summary: ImportSummary = {
    files: imported.map(({ file }) => file),
    servers: found.servers.length,
    workspaces: found.workspaces.length,
  };
  const importedAny = imported.length > 0;
  if (importedAny) {
    const parts = [
      found.settings === undefined ? 'no settings' : 'settings',
      `${summary.servers} servers`,
      `${summary.workspaces} workspaces`,
    ];
    console.log(`[db] imported ${parts.join(', ')} from ${configDir}; the files are renamed *${IMPORTED_SUFFIX}`);
  }
  const withUnknownKeys = imported.filter((read) => read.hasUnknownKeys).map(({ file }) => file);
  const droppedKeys = withUnknownKeys.length > 0;
  if (droppedKeys) {
    console.warn(`[db] keys with no column were dropped from: ${withUnknownKeys.join(', ')}`);
  }
  return summary;
}
