import { errorMessage } from '@cubicecho/server-kit/graphql';
import { McpNotification } from './mcp-method.ts';
import { namespaceName } from './naming.ts';
import type { UpstreamNotification, UpstreamServer } from './upstream.ts';

/**
 * Re-target a downstream notification for an upstream client.
 *
 * @param notification - The notification as the downstream sent it; not mutated.
 * @param [prefix] - The server name the endpoint exposes it under; absent on a 1:1 endpoint.
 * @returns A copy with a `resources/updated` URI namespaced when `prefix` is given, else the notification itself.
 *
 * @remarks
 * The rewritten URI matches the `<server>__`-prefixed ones the client saw in `resources/list`; list_changed and log
 * messages carry nothing to rewrite.
 */
export function namespaceNotification(notification: UpstreamNotification, prefix?: string): UpstreamNotification {
  const uri = notification.params?.uri;
  const isPrefixedUpdate =
    prefix && notification.method === McpNotification.ResourcesUpdated && typeof uri === 'string';
  if (isPrefixedUpdate) {
    return { ...notification, params: { ...notification.params, uri: namespaceName(prefix, uri) } };
  }
  return notification;
}

/**
 * Push a relayed downstream notification to a 2025 session, on its GET stream.
 *
 * @param server - The session's instance.
 * @param notification - What to send; it is not awaited.
 *
 * @remarks
 * A stream the client does not hold is not an error (the SDK keeps or drops it); any real send failure is logged,
 * never thrown, so one dead session can't break relay.
 */
export function pushNotification(server: UpstreamServer, notification: UpstreamNotification): void {
  server.notification(notification).catch((err: unknown) => {
    console.warn(`[gateway] failed to relay notification "${notification.method}": ${errorMessage(err)}`);
  });
}
