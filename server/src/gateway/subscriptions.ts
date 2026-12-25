import type { Client } from '@modelcontextprotocol/client';
import { withoutClaimedCaller } from './caller-context.ts';
import type { InstanceKey } from './instance-key.ts';
import type { ProxyDeps } from './track.ts';

/** A downstream subscription some session no longer shares with anyone. */
export interface FreedSubscription {
  key: InstanceKey;
  uri: string;
}

/**
 * Counts which sessions hold a `resources/subscribe` on each downstream URI.
 *
 * @remarks
 * Sessions share an instance's one downstream connection and so its subscriptions, so an unsubscribe goes downstream
 * only once the last holder lets go. Holders are sets because subscribing is idempotent per session. A subscribe is
 * still forwarded every time, since a child respawned since the first one holds none of them.
 */
export class SubscriptionLedger {
  private readonly holders = new Map<InstanceKey, Map<string, Set<string>>>();

  /**
   * Notes that a session holds a subscription.
   *
   * @param key - The instance subscribed on.
   * @param uri - The URI as the downstream knows it.
   * @param session - The holder: the id of the 2025 session subscribing.
   */
  hold(key: InstanceKey, uri: string, session: string): void {
    let byUri = this.holders.get(key);
    if (!byUri) {
      byUri = new Map();
      this.holders.set(key, byUri);
    }
    let sessions = byUri.get(uri);
    if (!sessions) {
      sessions = new Set();
      byUri.set(uri, sessions);
    }
    sessions.add(session);
  }

  /**
   * Lets go of a session's subscription.
   *
   * @param key - The instance.
   * @param uri - The URI as the downstream knows it.
   * @param session - The holder letting go.
   * @returns True when no session holds the URI any longer, which is when the downstream should be told; false while
   * another still does, whether or not this one ever held it.
   */
  release(key: InstanceKey, uri: string, session: string): boolean {
    const byUri = this.holders.get(key);
    const sessions = byUri?.get(uri);
    const isUnheld = !byUri || !sessions;
    if (isUnheld) {
      // Nobody holds it: forward, as an unsubscribe always was before the ledger.
      return true;
    }
    sessions.delete(session);
    const isStillHeld = sessions.size > 0;
    if (isStillHeld) {
      return false;
    }
    byUri.delete(uri);
    const isInstanceUnheld = byUri.size === 0;
    if (isInstanceUnheld) {
      this.holders.delete(key);
    }
    return true;
  }

  /**
   * Lets go of everything a session holds, as it closes.
   *
   * @param session - The holder.
   * @returns The subscriptions it was the last holder of, for the downstream to be told.
   */
  releaseAll(session: string): FreedSubscription[] {
    const freed: FreedSubscription[] = [];
    for (const [key, byUri] of [...this.holders]) {
      for (const [uri, sessions] of [...byUri]) {
        // release() only for a holder: it forwards an unsubscribe for a URI nobody holds.
        const wasLastHolder = sessions.has(session) && this.release(key, uri, session);
        if (wasLastHolder) {
          freed.push({ key, uri });
        }
      }
    }
    return freed;
  }

  /**
   * Drops every subscription on an instance that no longer exists.
   *
   * @param key - The removed instance.
   */
  forget(key: InstanceKey): void {
    this.holders.delete(key);
  }
}

/** What a proxy's subscribe and unsubscribe need: the ledger, and the session that holds the subscription. */
export interface HeldSubscription {
  deps: Pick<ProxyDeps, 'holdSubscription' | 'releaseSubscription'>;
  /** The server the URI belongs to, by the name the endpoint exposes it under. */
  name: string;
  /** The id of the upstream 2025 session subscribing. */
  session: string;
}

/**
 * Forwards a subscribe downstream, then notes that the session holds it.
 *
 * @param held - The ledger, the server and the session.
 * @param client - The server's client.
 * @param params - The request, with the URI as the downstream knows it.
 * @returns The downstream's answer.
 */
export async function subscribeHeld(
  held: HeldSubscription,
  client: Client,
  params: SubscribeParams,
): Promise<EmptyResult> {
  const result = await client.subscribeResource(withoutClaimedCaller(params));
  held.deps.holdSubscription(held.name, params.uri, held.session);
  return result;
}

/**
 * Lets go of the session's subscription, forwarding the unsubscribe only when no other session still holds the URI.
 *
 * @param held - The ledger, the server and the session.
 * @param client - The server's client.
 * @param params - The request, with the URI as the downstream knows it.
 * @returns The downstream's answer, or an empty result answered here while another session holds the URI.
 */
export async function unsubscribeHeld(
  held: HeldSubscription,
  client: Client,
  params: SubscribeParams,
): Promise<EmptyResult> {
  const isLastHolder = held.deps.releaseSubscription(held.name, params.uri, held.session);
  return isLastHolder ? client.unsubscribeResource(withoutClaimedCaller(params)) : {};
}

/** A `resources/subscribe` or `resources/unsubscribe`'s params: the URI, as the downstream knows it. */
type SubscribeParams = Parameters<Client['subscribeResource']>[0];
/** What either is answered with. */
type EmptyResult = Awaited<ReturnType<Client['subscribeResource']>>;
