import type { Client } from '@modelcontextprotocol/client';
import { describe, expect, it, vi } from 'vitest';
import { CALLER_META_KEY } from '../caller-context.ts';
import { SubscriptionLedger, subscribeHeld, unsubscribeHeld } from '../subscriptions.ts';

describe('SubscriptionLedger', () => {
  it('frees a uri only when its last holder lets go', () => {
    const ledger = new SubscriptionLedger();
    const a = 'session-a';
    const b = 'session-b';
    ledger.hold('alpha', 'file:///x', a);
    ledger.hold('alpha', 'file:///x', b);

    expect(ledger.release('alpha', 'file:///x', a)).toBe(false);
    expect(ledger.release('alpha', 'file:///x', b)).toBe(true);
  });

  it('counts a session that subscribes twice as one holder', () => {
    const ledger = new SubscriptionLedger();
    const a = 'session-a';
    ledger.hold('alpha', 'file:///x', a);
    ledger.hold('alpha', 'file:///x', a);

    expect(ledger.release('alpha', 'file:///x', a)).toBe(true);
  });

  it("does not let a session that never subscribed end another's subscription", () => {
    const ledger = new SubscriptionLedger();
    ledger.hold('alpha', 'file:///x', 'session-holder');

    expect(ledger.release('alpha', 'file:///x', 'session-stranger')).toBe(false);
  });

  it('forwards an unsubscribe for a uri nobody holds, as it always was', () => {
    expect(new SubscriptionLedger().release('alpha', 'file:///x', 'session-none')).toBe(true);
  });

  it('keeps instances apart: the same uri on two of them is two subscriptions', () => {
    const ledger = new SubscriptionLedger();
    const a = 'session-a';
    ledger.hold('alpha', 'file:///x', a);
    ledger.hold('w:acme:alpha', 'file:///x', 'session-other');

    expect(ledger.release('alpha', 'file:///x', a)).toBe(true);
  });

  it('releases everything a closing session held, naming only what nobody else holds', () => {
    const ledger = new SubscriptionLedger();
    const closing = 'session-closing';
    const staying = 'session-staying';
    ledger.hold('alpha', 'file:///shared', closing);
    ledger.hold('alpha', 'file:///shared', staying);
    ledger.hold('alpha', 'file:///own', closing);
    ledger.hold('beta', 'file:///own', closing);

    expect(ledger.releaseAll(closing)).toEqual([
      { key: 'alpha', uri: 'file:///own' },
      { key: 'beta', uri: 'file:///own' },
    ]);
    expect(ledger.release('alpha', 'file:///shared', staying)).toBe(true);
  });

  it('forgets every holder of a removed instance', () => {
    const ledger = new SubscriptionLedger();
    const a = 'session-a';
    ledger.hold('alpha', 'file:///x', a);
    ledger.hold('alpha', 'file:///x', 'session-other');
    ledger.forget('alpha');

    expect(ledger.releaseAll(a)).toEqual([]);
  });
});

describe('a subscribe or unsubscribe that claims a caller', () => {
  it('is sent on without the claim, and with the rest of its _meta', async () => {
    const subscribeResource = vi.fn(async () => ({}));
    const unsubscribeResource = vi.fn(async () => ({}));
    const client = { subscribeResource, unsubscribeResource } as Partial<Client> as Client;
    const deps = { holdSubscription: () => {}, releaseSubscription: () => true };
    const held = { deps, name: 'alpha', session: 'session-a' };
    const params = { uri: 'file:///x', _meta: { [CALLER_META_KEY]: { owner: 'key:other' }, 'com.example/kept': 1 } };

    await subscribeHeld(held, client, params);
    await unsubscribeHeld(held, client, params);

    const sent = { uri: 'file:///x', _meta: { 'com.example/kept': 1 } };
    expect(subscribeResource).toHaveBeenCalledWith(sent);
    expect(unsubscribeResource).toHaveBeenCalledWith(sent);
  });
});
