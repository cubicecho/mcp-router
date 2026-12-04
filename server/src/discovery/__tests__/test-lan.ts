import { DiscoveryMethod, type Implementation } from '@cubicecho/mcp-discovery';
import { type LanServer, toMcpEndpoint } from '@cubicecho/mcp-discovery/mdns';

/** How a test server is announced and what it says it is. */
export interface TestLanServer {
  /** The address it announces from. */
  address?: string;
  /** The port it announces. */
  port?: number;
  /** The headers its announcement says to send. */
  requiredHeaders?: string[];
  /** What it says it is; null when it wants credentials first. */
  serverInfo?: Implementation | null;
}

/**
 * A server another host announces, as `watchServers` reports it.
 *
 * @param instance - The mDNS instance name it is announced under.
 * @param [options] - Where it is, what it needs and what it says it is.
 * @returns The server, at `http://<address>:<port>/mcp`.
 */
export function lanServer(instance: string, options: TestLanServer = {}): LanServer {
  const { address = '192.168.1.20', port = 3000, requiredHeaders = [] } = options;
  const serverInfo = options.serverInfo === undefined ? { name: 'mcp-skills', version: '1.0.0' } : options.serverInfo;
  const txt = {
    txtvers: '2',
    path: '/mcp',
    ...(requiredHeaders.length > 0 ? { headers: requiredHeaders.join(',') } : {}),
  };
  const endpoint = toMcpEndpoint({ name: instance, host: 'nas.local', port, addresses: [address], txt });
  const discovered =
    serverInfo === null
      ? null
      : {
          url: endpoint.url,
          method: DiscoveryMethod.Initialize,
          protocolVersions: ['2025-06-18'],
          serverInfo,
          capabilities: {},
          instructions: null,
          ttlMs: null,
        };
  return { key: instance, endpoint, discovered, connection: { url: endpoint.url, requiredHeaders } };
}
