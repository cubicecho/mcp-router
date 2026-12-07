import path from 'node:path';
import { CallVia, serverConfigSchema, settingsFileSchema } from '@mcp-router/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { LoggingMessageNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import {
  type EndpointScope,
  globalScope,
  keyFor,
  relayNotifications,
  scopedDeps,
  scopedInstructions,
  scopeNames,
  serverScope,
} from '../endpoint-scope.ts';
import { workspaceInstanceKey } from '../instance-key.ts';
import { GatewayManager } from '../manager.ts';
import { McpMethod } from '../mcp-method.ts';
import { remoteConfig, UNREACHABLE_URL } from './fixtures/gateway-harness.ts';
import { storedServer, storedWorkspace, testId } from './fixtures/ids.ts';
import { serveRemote } from './fixtures/remote-server.ts';

const settings = settingsFileSchema.parse({});
const acme = storedWorkspace({ name: 'Acme', slug: 'acme', enabled: true, members: { a: { enabled: true } } });
/** The instance of server `a` in workspace acme. */
const acmeA = workspaceInstanceKey(acme.id, testId('a'));

/**
 * Scopes an endpoint to acme's member `a`, as the workspace aggregate does.
 *
 * @returns The scope.
 */
const acmeScope = (): EndpointScope => ({ servers: () => [{ name: 'a', key: acmeA }] });

describe('globalScope', () => {
  it('exposes the enabled servers as they stand at each call, each reaching its own instance', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([remoteConfig('a', UNREACHABLE_URL), remoteConfig('b', UNREACHABLE_URL)]);
    const scope = globalScope(manager);

    expect(scope.servers()).toEqual([
      { name: 'a', key: testId('a') },
      { name: 'b', key: testId('b') },
    ]);
    await manager.reconcile([
      remoteConfig('a', UNREACHABLE_URL),
      remoteConfig('b', UNREACHABLE_URL, { enabled: false }),
    ]);
    expect(scopeNames(scope)).toEqual(['a']);
  });
});

describe('keyFor', () => {
  it('finds the instance a name reaches, and hands back a name the scope does not expose as it is', () => {
    const scope = acmeScope();

    expect(keyFor(scope, 'a')).toBe(acmeA);
    // No instance is keyed by a name, so the gateway answers it as an unknown server.
    expect(keyFor(scope, 'zed')).toBe('zed');
  });
});

describe('serverScope', () => {
  it("reaches one server's own instance by its id", () => {
    expect(serverScope({ id: testId('a'), name: 'a' }).servers()).toEqual([{ name: 'a', key: testId('a') }]);
  });
});

describe('scopedDeps', () => {
  it("records counts and activity on the scope's instance, and lists the scope's names", async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([remoteConfig('a', UNREACHABLE_URL)], [acme]);
    const deps = scopedDeps(manager, acmeScope());

    deps.recordToolCount('a', 3);
    deps.recordActivity('a', {
      at: '2026-01-01T00:00:00.000Z',
      via: CallVia.Aggregate,
      method: McpMethod.ToolsCall,
      ok: true,
      durationMs: 1,
    });

    expect(manager.status(acmeA)).toMatchObject({ toolCount: 3, callCount: 1 });
    expect(manager.status(testId('a'))).toMatchObject({ toolCount: undefined, callCount: 0 });
    expect(deps.serverNames()).toEqual(['a']);
  });
});

describe('scopedInstructions', () => {
  it('merges only what members have already said, never connecting one', async () => {
    const remote = await serveRemote(() => {}, 'Read the docs first.');
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([remoteConfig('a', remote.url)], [acme]);
    const scope = acmeScope();
    try {
      expect(scopedInstructions(manager, scope)).toBeUndefined();
      expect(manager.status(acmeA)?.pid).toBeUndefined();

      await manager.getClient(acmeA);

      expect(scopedInstructions(manager, scope)).toContain('## a\n\nRead the docs first.');
    } finally {
      await manager.stopAll();
      await remote.close();
    }
  });
});

describe('relayNotifications', () => {
  it("relays the notifications of the scope's instances only", async () => {
    const relayServer = path.join(import.meta.dirname, 'fixtures/relay-server.ts');
    const manager = new GatewayManager(() => settings);
    await manager.reconcile(
      [
        storedServer(
          serverConfigSchema.parse({
            name: 'a',
            source: { type: 'npm', package: 'none' },
            transport: { type: 'stdio', command: process.execPath, args: [relayServer] },
          }),
        ),
      ],
      [acme],
    );
    const session = new Server({ name: 'session', version: '1.0.0' }, { capabilities: { logging: {} } });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const received: unknown[] = [];
    client.setNotificationHandler(LoggingMessageNotificationSchema, (notification) => {
      received.push(notification.params.data);
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await session.connect(serverTransport);
    await client.connect(clientTransport);
    const unsubscribe = relayNotifications(manager, acmeScope(), session);
    try {
      await manager.withClient(testId('a'), (downstream) => downstream.callTool({ name: 'log', arguments: {} }));
      await manager.withClient(acmeA, (downstream) => downstream.callTool({ name: 'log', arguments: {} }));

      await expect.poll(() => received).toEqual(['working']);
    } finally {
      unsubscribe();
      await client.close();
      await manager.stopAll();
    }
  });
});
