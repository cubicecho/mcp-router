import path from 'node:path';
import { CallVia, serverConfigSchema, settingsFileSchema, workspaceConfigSchema } from '@mcp-router/shared';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { LoggingMessageNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { globalScope, relayNotifications, scopedDeps, scopedInstructions, workspaceScope } from '../endpoint-scope.ts';
import { workspaceInstanceKey } from '../instance-key.ts';
import { GatewayManager } from '../manager.ts';
import { McpMethod } from '../mcp-method.ts';
import { remoteConfig, UNREACHABLE_URL } from './fixtures/gateway-harness.ts';
import { serveRemote } from './fixtures/remote-server.ts';

const settings = settingsFileSchema.parse({});
const acme = workspaceConfigSchema.parse({ name: 'Acme', slug: 'acme', members: { a: {} } });

describe('globalScope', () => {
  it('exposes the enabled servers as they stand at each call, each reaching its own instance', async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([remoteConfig('a', UNREACHABLE_URL), remoteConfig('b', UNREACHABLE_URL)]);
    const scope = globalScope(manager);

    expect(scope.names()).toEqual(['a', 'b']);
    await manager.reconcile([
      remoteConfig('a', UNREACHABLE_URL),
      remoteConfig('b', UNREACHABLE_URL, { enabled: false }),
    ]);
    expect(scope.names()).toEqual(['a']);
    expect(scope.keyFor('b')).toBe('b');
  });
});

describe('workspaceScope', () => {
  it("re-reads its members at each call, and reaches each one's workspace instance", () => {
    let members = ['a'];
    const scope = workspaceScope('acme', () => members);

    expect(scope.names()).toEqual(['a']);
    members = ['a', 'b'];
    expect(scope.names()).toEqual(['a', 'b']);
    expect(scope.keyFor('zed')).toBe(workspaceInstanceKey('acme', 'zed'));
  });
});

describe('scopedDeps', () => {
  it("records counts and activity on the scope's instance, and lists the scope's names", async () => {
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([remoteConfig('a', UNREACHABLE_URL)], [acme]);
    const deps = scopedDeps(
      manager,
      workspaceScope('acme', () => ['a']),
    );

    deps.recordToolCount('a', 3);
    deps.recordActivity('a', {
      at: '2026-01-01T00:00:00.000Z',
      via: CallVia.Aggregate,
      method: McpMethod.ToolsCall,
      ok: true,
      durationMs: 1,
    });

    const key = workspaceInstanceKey('acme', 'a');
    expect(manager.status(key)).toMatchObject({ toolCount: 3, callCount: 1 });
    expect(manager.status('a')).toMatchObject({ toolCount: undefined, callCount: 0 });
    expect(deps.serverNames()).toEqual(['a']);
  });
});

describe('scopedInstructions', () => {
  it('merges only what members have already said, never connecting one', async () => {
    const remote = await serveRemote(() => {}, 'Read the docs first.');
    const manager = new GatewayManager(() => settings);
    await manager.reconcile([remoteConfig('a', remote.url)], [acme]);
    const scope = workspaceScope('acme', () => ['a']);
    try {
      expect(scopedInstructions(manager, scope)).toBeUndefined();
      expect(manager.status(workspaceInstanceKey('acme', 'a'))?.pid).toBeUndefined();

      await manager.getClient(workspaceInstanceKey('acme', 'a'));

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
        serverConfigSchema.parse({
          name: 'a',
          source: { type: 'npm', package: 'none' },
          transport: { type: 'stdio', command: process.execPath, args: [relayServer] },
        }),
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
    const unsubscribe = relayNotifications(
      manager,
      workspaceScope('acme', () => ['a']),
      session,
    );
    try {
      await manager.withClient('a', (downstream) => downstream.callTool({ name: 'log', arguments: {} }));
      await manager.withClient(workspaceInstanceKey('acme', 'a'), (downstream) =>
        downstream.callTool({ name: 'log', arguments: {} }),
      );

      await expect.poll(() => received).toEqual(['working']);
    } finally {
      unsubscribe();
      await client.close();
      await manager.stopAll();
    }
  });
});
