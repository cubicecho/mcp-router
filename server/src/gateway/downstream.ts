import type { Client } from '@modelcontextprotocol/client';
import type { UpstreamCaller } from './upstream.ts';

/** A connected downstream client, as the gateway manager hands it out. */
export type DownstreamClient = Client;

/**
 * Runs one request against a downstream's client, by server name.
 *
 * @remarks
 * Every path to a downstream is handed this in place of the client itself, so the redial of a lost session (see
 * `GatewayManager.withClient`) cannot be stepped around. `caller` is the upstream request it is made for, where the
 * server's questions, progress and log lines go while it runs.
 */
export type WithClient = <R>(
  name: string,
  run: (client: DownstreamClient) => Promise<R>,
  caller?: UpstreamCaller,
) => Promise<R>;
