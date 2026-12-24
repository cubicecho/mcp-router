import type { AggregateDeps } from './aggregate-proxy.ts';
import { EndpointKind, type EndpointOrigin } from './caller-context.ts';
import type { InstanceKey, ScopedServer } from './instance-key.ts';
import { mergeInstructions } from './instructions.ts';
import type { GatewayManager } from './manager.ts';
import { namespaceNotification } from './notifications.ts';
import type { OutputSchemas } from './output-schemas.ts';
import type { UpstreamNotification } from './upstream.ts';

/** For one endpoint: which servers it exposes, by name, and which instance each one reaches. */
export interface EndpointScope {
  /** The servers exposed right now. Re-read on every call, because a session outlives config edits. */
  servers(): ScopedServer[];
  /** Says which endpoint it is. Re-read on every call, because a workspace's slug can change. */
  origin(): EndpointOrigin;
}

/**
 * Lists the names a scope exposes.
 *
 * @param scope - The endpoint's scope.
 * @returns The names, in the scope's order.
 */
export function scopeNames(scope: EndpointScope): string[] {
  return scope.servers().map((server) => server.name);
}

/**
 * Finds the instance a name reaches through a scope.
 *
 * @param scope - The endpoint's scope.
 * @param name - A server's name, as the endpoint namespaces it.
 * @returns The instance's key; for a name the scope does not expose, the name itself, which no instance is keyed by
 * (instances are keyed by id), so the gateway answers it as an unknown server named in its own words.
 */
export function keyFor(scope: EndpointScope, name: string): InstanceKey {
  return scope.servers().find((server) => server.name === name)?.key ?? name;
}

/**
 * Scopes an endpoint to every enabled server, each reaching its global instance.
 *
 * @param manager - Asked for the enabled servers on every call.
 * @returns The scope of the global aggregate.
 */
export function globalScope(manager: GatewayManager): EndpointScope {
  return { servers: () => manager.enabledServers(), origin: () => ({ endpoint: EndpointKind.Aggregate }) };
}

/**
 * Builds what a proxy server needs from the manager, with every name resolved through the scope.
 *
 * @param manager - Where the calls, tool counts and activity end up.
 * @param scope - Maps each exposed name to its instance.
 * @param outputSchemas - The endpoint's record of what its tools answer.
 * @returns The deps, taking server names as the endpoint exposes them.
 */
export function scopedDeps(manager: GatewayManager, scope: EndpointScope, outputSchemas: OutputSchemas): AggregateDeps {
  return {
    withClient: (name, run, caller) => manager.withClient(keyFor(scope, name), run, caller),
    isolation: (name) => manager.isolation(keyFor(scope, name)),
    forwarding: (name) => {
      const headers = manager.forwardedHeaders(keyFor(scope, name));
      return headers === null ? null : { ...scope.origin(), headers };
    },
    openHandle: (name, owner) => manager.openHandle(keyFor(scope, name), owner),
    closeHandle: (name, handle, owner) => manager.closeHandle(keyFor(scope, name), handle, owner),
    withHandle: (name, handle, owner, run, caller) =>
      manager.withHandle(keyFor(scope, name), handle, owner, run, caller),
    recordToolCount: (name, count) => manager.recordToolCount(keyFor(scope, name), count),
    recordActivity: (name, record) => manager.recordActivity(keyFor(scope, name), record),
    callTimeoutMs: (name) => manager.callTimeoutMs(keyFor(scope, name)),
    holdSubscription: (name, uri, session) => manager.holdSubscription(keyFor(scope, name), uri, session),
    releaseSubscription: (name, uri, session) => manager.releaseSubscription(keyFor(scope, name), uri, session),
    outputSchemas,
    serverNames: () => scopeNames(scope),
  };
}

/**
 * Merges the instructions for an aggregate session, from whatever its members have already said.
 *
 * @param manager - Holds each instance's last handshake.
 * @param scope - The members to merge, in the order `names()` gives.
 * @returns The merged text, or undefined when no member has said anything.
 *
 * @remarks
 * Never connects: a member not yet spawned in this process contributes nothing, and is picked up by the next session
 * to initialize after it wakes.
 */
export function scopedInstructions(manager: GatewayManager, scope: EndpointScope): string | undefined {
  return mergeInstructions(scope.servers().map(({ name, key }) => [name, manager.handshake(key).instructions]));
}

/**
 * Relay notifications from the instances a scope exposes to an endpoint.
 *
 * @param manager - The source of downstream notifications.
 * @param scope - Decides which instances are relayed; re-read for every notification.
 * @param deliver - Hands one to the endpoint's clients.
 * @param namespaced - Whether the endpoint names its servers `<server>__`: true for an aggregate, whose
 * `resources/updated` URIs are rewritten to match its listings; false for a 1:1 endpoint, which relays as it came.
 * @returns An unsubscribe function.
 */
export function relayNotifications(
  manager: GatewayManager,
  scope: EndpointScope,
  deliver: (notification: UpstreamNotification) => void,
  namespaced: boolean,
): () => void {
  return manager.onNotification((key, notification) => {
    const exposed = scope.servers().find((candidate) => candidate.key === key);
    if (exposed !== undefined) {
      deliver(namespaced ? namespaceNotification(notification, exposed.name) : notification);
    }
  });
}
