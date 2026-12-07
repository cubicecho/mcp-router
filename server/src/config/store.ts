import { EventEmitter } from 'node:events';
import { hostname } from 'node:os';
import path from 'node:path';
import { hostSlug } from '@cubicecho/mcp-discovery';
import { errorMessage } from '@cubicecho/server-kit/graphql';
import {
  type Registry,
  type ServerConfig,
  type SettingsFile,
  type StoredServer,
  type StoredWorkspace,
  serverConfigSchema,
  settingsFileSchema,
  type WorkspaceConfig,
  workspaceConfigSchema,
} from '@mcp-router/shared';
import { asc, eq } from 'drizzle-orm';
import type { DB } from '../db/client.ts';
import { registries } from '../db/tables/registries.ts';
import { servers } from '../db/tables/servers.ts';
import { SETTINGS_ROW_ID, type SettingsRow, settings } from '../db/tables/settings.ts';
import type { WorkspaceMemberRow } from '../db/tables/workspace-members.ts';
import { workspaceMembers } from '../db/tables/workspace-members.ts';
import { workspaces } from '../db/tables/workspaces.ts';
import { seedDatabase } from './import.ts';
import { registryFromRow, serverFromRow, settingsFromRow, settingsToRow, workspaceFromRows } from './rows.ts';
import { upsertServer, upsertWorkspace } from './writes.ts';

/** The instance id written when the hostname has nothing usable in it. */
const FALLBACK_INSTANCE_ID = 'router';

/**
 * Hands back what a write just stored, as the reload after it read it.
 *
 * @param stored - The row as reloaded.
 * @param what - Names it in the error.
 * @returns The row.
 * @throws When the reload skipped it, which happens only when it fails validation as read back.
 */
function storedOrThrow<T>(stored: T | undefined, what: string): T {
  if (stored === undefined) {
    throw new Error(`Saved ${what}, but it did not read back as valid`);
  }
  return stored;
}

/** Everything the database holds, as last loaded. */
export interface ConfigState {
  settings: SettingsFile;
  registries: Registry[];
  servers: StoredServer[];
  workspaces: StoredWorkspace[];
}

/** What a store reads and writes. */
export interface ConfigStoreDeps {
  db: DB;
  /** The data directory. On first boot the config files in its `config` folder are imported. */
  dataDir: string;
}

/**
 * Owns the router's config: the settings row and the registries, servers, workspaces and workspace_members tables.
 *
 * @remarks
 * Reads are served from memory, loaded by `init` and `reload`. Every write goes to the database first, then reloads
 * memory from it, then emits a typed 'change' event. Anything else that writes the tables calls `reload()` after it
 * commits, which emits 'change' too.
 */
export class ConfigStore extends EventEmitter<{ change: [ConfigState] }> {
  readonly dataDir: string;
  /** `<dataDir>/config`, where an older router kept its files. Read once, on first boot. */
  readonly configDir: string;

  private readonly db: DB;
  private settings: SettingsFile = settingsFileSchema.parse({});
  private registries: Registry[] = [];
  /** By id. */
  private servers = new Map<string, StoredServer>();
  /** By id. */
  private workspaces = new Map<string, StoredWorkspace>();

  /**
   * Holds the database; nothing is read or written until `init`.
   *
   * @param deps - The database, and the data directory.
   */
  constructor({ db, dataDir }: ConfigStoreDeps) {
    super();
    this.db = db;
    this.dataDir = dataDir;
    this.configDir = path.join(dataDir, 'config');
  }

  /** On an empty database, import the config files (or seed defaults), then load everything. */
  async init(): Promise<void> {
    const isEmpty = (await this.readSettingsRow()) === undefined;
    if (isEmpty) {
      await seedDatabase(this.db, this.configDir);
    }
    await this.loadAll();
  }

  /**
   * Re-reads everything from the database and emits 'change'. Whatever writes the tables directly calls this after
   * it commits.
   *
   * @returns The new state. An invalid server or workspace is logged and skipped.
   * @throws When the settings row is invalid.
   */
  async reload(): Promise<ConfigState> {
    await this.loadAll();
    const state = this.snapshot();
    this.emit('change', state);
    return state;
  }

  /**
   * Reads everything held in memory at once.
   *
   * @returns The current state, with servers and workspaces sorted by name.
   */
  snapshot(): ConfigState {
    return {
      settings: this.settings,
      registries: this.registries,
      servers: this.getServers(),
      workspaces: this.getWorkspaces(),
    };
  }

  /**
   * Reads the settings.
   *
   * @returns The settings as last loaded or saved.
   */
  getSettings(): SettingsFile {
    return this.settings;
  }

  /**
   * Lists the registries.
   *
   * @returns The registries in the order they were added.
   */
  getRegistries(): Registry[] {
    return this.registries;
  }

  /**
   * Finds a registry.
   *
   * @param name - The registry's name.
   * @returns The registry, or undefined when there is none by that name.
   */
  getRegistry(name: string): Registry | undefined {
    return this.registries.find((r) => r.name === name);
  }

  /**
   * Lists the server configs.
   *
   * @returns A new array, sorted by name.
   */
  getServers(): StoredServer[] {
    return [...this.servers.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Finds a server config.
   *
   * @param id - The server's id.
   * @returns The config, or undefined when there is none with that id.
   */
  getServer(id: string): StoredServer | undefined {
    return this.servers.get(id);
  }

  /**
   * Finds a server config by the name it is served under.
   *
   * @param name - The server's name.
   * @returns The config, or undefined when there is none by that name.
   */
  getServerByName(name: string): StoredServer | undefined {
    return [...this.servers.values()].find((server) => server.name === name);
  }

  /**
   * Merges a partial settings update and stores it.
   *
   * @param patch - The fields to change; the rest keep their values.
   * @returns The merged settings.
   * @throws When the result fails validation, having changed nothing.
   */
  async updateSettings(patch: Partial<SettingsFile>): Promise<SettingsFile> {
    const next = settingsFileSchema.parse({ ...this.settings, ...patch });
    await this.writeSettings(next);
    await this.reload();
    return this.settings;
  }

  /**
   * Creates or replaces a server config. Replacing keeps the server's workspace memberships.
   *
   * @param config - The config; its `name` says which server it replaces.
   * @returns The config as stored, with its id.
   * @throws When it fails validation, or the row it wrote does not read back.
   */
  async saveServer(config: ServerConfig): Promise<StoredServer> {
    const parsed = serverConfigSchema.parse(config);
    const id = await this.db.transaction((tx) => upsertServer(tx, parsed));
    await this.reload();
    return storedOrThrow(this.servers.get(id), `server "${parsed.name}"`);
  }

  /**
   * Removes a server config, and with it the server's place in every workspace.
   *
   * @param id - The server's id; an unknown one is not an error.
   */
  async deleteServer(id: string): Promise<void> {
    await this.db.delete(servers).where(eq(servers.id, id));
    await this.reload();
  }

  /**
   * Lists the workspace configs.
   *
   * @returns A new array, sorted by name.
   */
  getWorkspaces(): StoredWorkspace[] {
    return [...this.workspaces.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Finds a workspace config.
   *
   * @param id - The workspace's id.
   * @returns The config, or undefined when there is none with that id.
   */
  getWorkspace(id: string): StoredWorkspace | undefined {
    return this.workspaces.get(id);
  }

  /**
   * Finds a workspace config by the slug it is served under.
   *
   * @param slug - The workspace's slug.
   * @returns The config, or undefined when there is none by that slug.
   */
  getWorkspaceBySlug(slug: string): StoredWorkspace | undefined {
    return [...this.workspaces.values()].find((workspace) => workspace.slug === slug);
  }

  /**
   * Creates or replaces a workspace config with exactly the members it names.
   *
   * @param config - The config; its `slug` says which workspace it replaces. A member whose server does not exist is not
   * stored (logged).
   * @returns The config as stored, with its id.
   * @throws When it fails validation, or the row it wrote does not read back.
   */
  async saveWorkspace(config: WorkspaceConfig): Promise<StoredWorkspace> {
    const parsed = workspaceConfigSchema.parse(config);
    const id = await this.db.transaction((tx) => upsertWorkspace(tx, parsed));
    await this.reload();
    return storedOrThrow(this.workspaces.get(id), `workspace "${parsed.slug}"`);
  }

  /**
   * Removes a workspace config and its memberships.
   *
   * @param id - The workspace's id; an unknown one is not an error.
   */
  async deleteWorkspace(id: string): Promise<void> {
    await this.db.delete(workspaces).where(eq(workspaces.id, id));
    await this.reload();
  }

  /**
   * Reads the one settings row.
   *
   * @returns The row, or undefined when there is none yet.
   */
  private async readSettingsRow(): Promise<SettingsRow | undefined> {
    const [row] = await this.db.select().from(settings).where(eq(settings.id, SETTINGS_ROW_ID));
    return row;
  }

  /**
   * Stores settings in the one settings row, creating it when it is missing.
   *
   * @param value - Validated settings.
   */
  private async writeSettings(value: SettingsFile): Promise<void> {
    const values = settingsToRow(value);
    await this.db
      .insert(settings)
      .values({ id: SETTINGS_ROW_ID, ...values })
      .onConflictDoUpdate({ target: settings.id, set: { ...values, updatedAt: new Date() } });
  }

  /** Replaces everything in memory with what the database holds. */
  private async loadAll(): Promise<void> {
    this.settings = await this.loadSettings();
    this.registries = await this.loadRegistries();
    this.servers = await this.loadServers();
    this.workspaces = await this.loadWorkspaces();
  }

  /**
   * Reads the settings row, storing it when the instance id had to be filled in.
   *
   * @returns The settings.
   * @throws When the row fails validation.
   */
  private async loadSettings(): Promise<SettingsFile> {
    const row = await this.readSettingsRow();
    let loaded: SettingsFile;
    try {
      loaded = row === undefined ? settingsFileSchema.parse({}) : settingsFromRow(row);
    } catch (cause) {
      throw new Error(`The settings row failed validation: ${errorMessage(cause)}`, { cause });
    }
    const next = { ...loaded };
    // Kept once written, so renaming the machine does not change the router's identity on the network.
    if (next.instanceId === undefined) {
      next.instanceId = hostSlug(hostname(), FALLBACK_INSTANCE_ID);
    }
    const isChanged = row === undefined || next.instanceId !== loaded.instanceId;
    if (isChanged) {
      await this.writeSettings(next);
    }
    return next;
  }

  /**
   * Reads the registries.
   *
   * @returns The registries, oldest first.
   * @throws When a row fails validation.
   */
  private async loadRegistries(): Promise<Registry[]> {
    const rows = await this.db.select().from(registries).orderBy(asc(registries.createdAt), asc(registries.name));
    return rows.map(registryFromRow);
  }

  /**
   * Reads every server, logging and skipping a row that fails validation.
   *
   * @returns The configs by id.
   */
  private async loadServers(): Promise<Map<string, StoredServer>> {
    const loaded = new Map<string, StoredServer>();
    for (const row of await this.db.select().from(servers)) {
      try {
        loaded.set(row.id, serverFromRow(row));
      } catch (error) {
        // One bad row must not take the router down; report and skip it.
        console.error(`[db] ignoring invalid server "${row.name}": ${errorMessage(error)}`);
      }
    }
    return loaded;
  }

  /**
   * Reads every workspace with its members, logging and skipping one that fails validation.
   *
   * @returns The configs by id.
   */
  private async loadWorkspaces(): Promise<Map<string, StoredWorkspace>> {
    const memberRows = await this.db.select().from(workspaceMembers).orderBy(asc(workspaceMembers.createdAt));
    const membersByWorkspace = new Map<string, WorkspaceMemberRow[]>();
    for (const row of memberRows) {
      const members = membersByWorkspace.get(row.workspaceId) ?? [];
      membersByWorkspace.set(row.workspaceId, [...members, row]);
    }
    const loaded = new Map<string, StoredWorkspace>();
    for (const row of await this.db.select().from(workspaces)) {
      try {
        loaded.set(row.id, workspaceFromRows(row, membersByWorkspace.get(row.id) ?? []));
      } catch (error) {
        // One bad row must not take the router down; report and skip it.
        console.error(`[db] ignoring invalid workspace "${row.slug}": ${errorMessage(error)}`);
      }
    }
    return loaded;
  }
}
