import { type StoredServer, type StoredWorkspace, serverConfigSchema, settingsFileSchema } from '@mcp-router/shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { GatewayManager } from '../../manager.ts';
import type { ServerLookup } from '../../members.ts';
import { storedServer } from './ids.ts';
import { type RemoteServer, serveRemote } from './remote-server.ts';

/** A URL nothing listens on, for a server that never connects. */
export const UNREACHABLE_URL = 'http://127.0.0.1:1/mcp';

/** A manager over in-process remote servers, and the config it was reconciled with. */
export interface GatewayHarness {
  manager: GatewayManager;
  /** Answers for the servers the harness was given, as the config store would. */
  servers: ServerLookup;
  /** Stops the manager and every remote server. */
  close: () => Promise<void>;
}

/**
 * Builds a remote server's config.
 *
 * @param name - The server's name.
 * @param url - Where it listens.
 * @param [extra] - Any other config fields, such as `enabled`.
 * @returns The parsed config, with the id {@link storedServer} gives it.
 */
export function remoteConfig(name: string, url: string, extra: Record<string, unknown> = {}): StoredServer {
  return storedServer(
    serverConfigSchema.parse({
      name,
      source: { type: 'remote' },
      transport: { type: 'streamable-http', url },
      ...extra,
    }),
  );
}

/**
 * Starts one remote server per entry and a manager reconciled over them and the workspaces.
 *
 * @param remotes - Each server's name and its surfaces; `null` for one whose URL nothing listens on.
 * @param [workspaces] - Reconciled beside the servers.
 * @returns The harness; call `close` when done.
 */
export async function startGateway(
  remotes: Record<string, ((server: McpServer) => void) | null>,
  workspaces: StoredWorkspace[] = [],
): Promise<GatewayHarness> {
  const running: RemoteServer[] = [];
  const configs: StoredServer[] = [];
  for (const [name, define] of Object.entries(remotes)) {
    if (define === null) {
      configs.push(remoteConfig(name, UNREACHABLE_URL));
      continue;
    }
    const remote = await serveRemote(define);
    running.push(remote);
    configs.push(remoteConfig(name, remote.url));
  }
  const settings = settingsFileSchema.parse({});
  const manager = new GatewayManager(() => settings);
  await manager.reconcile(configs, workspaces);
  return {
    manager,
    servers: { getServer: (id) => configs.find((config) => config.id === id) },
    close: async () => {
      await manager.stopAll();
      await Promise.all(running.map((remote) => remote.close()));
    },
  };
}
