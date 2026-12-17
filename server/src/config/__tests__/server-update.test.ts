import { type ServerConfig, serverConfigSchema } from '@mcp-router/shared';
import { describe, expect, it } from 'vitest';
import { applyServerUpdate } from '../server-update.ts';

/**
 * Builds a remote server's config as the store reads it back.
 *
 * @param extra - The fields the test is about.
 * @returns The parsed config.
 */
const remoteServer = (extra: Record<string, unknown> = {}): ServerConfig =>
  serverConfigSchema.parse({
    name: 'weather',
    source: { type: 'remote' },
    transport: { type: 'streamable-http', url: 'https://weather.example.com/mcp' },
    ...extra,
  });

const SIGNED_IN = {
  clientId: 'router',
  redirectUri: 'https://router.example.com/oauth/callback',
  tokens: { access_token: 'abc' },
  tokensSavedAt: '2026-12-01T00:00:00.000Z',
};

describe('applyServerUpdate', () => {
  it('clears the idle timeout override when given null', () => {
    const existing = remoteServer({ idleTimeoutMs: 60_000 });

    const next = applyServerUpdate(existing, { idleTimeoutMs: null });

    expect(next).not.toHaveProperty('idleTimeoutMs');
  });

  it('sets the idle timeout override when given a number', () => {
    const existing = remoteServer({ idleTimeoutMs: 60_000 });

    const next = applyServerUpdate(existing, { idleTimeoutMs: 120_000 });

    expect(next.idleTimeoutMs).toBe(120_000);
  });

  it('leaves the idle timeout override alone when the edit does not name it', () => {
    const existing = remoteServer({ idleTimeoutMs: 60_000 });

    const next = applyServerUpdate(existing, { displayName: 'Weather' });

    expect(next).toMatchObject({ idleTimeoutMs: 60_000, displayName: 'Weather' });
  });

  it('replaces the OAuth client and drops the tokens obtained with the old one', () => {
    const existing = remoteServer({ oauth: SIGNED_IN });

    const next = applyServerUpdate(existing, { oauthClient: { clientId: 'other-client' } });

    expect(next.oauth?.clientId).toBe('other-client');
    expect(next.oauth).not.toHaveProperty('tokens');
  });

  it('removes the OAuth client when given null', () => {
    const existing = remoteServer({ oauth: { clientId: 'router', clientSecret: 'shh' } });

    const next = applyServerUpdate(existing, { oauthClient: null });

    expect(next.oauth).toBeUndefined();
  });

  it('drops the sign-in when the URL moves to another origin', () => {
    const existing = remoteServer({ oauth: SIGNED_IN });

    const next = applyServerUpdate(existing, {
      transport: { type: 'streamable-http', url: 'https://elsewhere.example.com/mcp', headers: {} },
    });

    expect(next.oauth).toEqual({ clientId: 'router' });
  });

  it('keeps the sign-in when the URL stays on the same origin', () => {
    const existing = remoteServer({ oauth: SIGNED_IN });

    const next = applyServerUpdate(existing, {
      transport: { type: 'streamable-http', url: 'https://weather.example.com/v2/mcp', headers: {} },
    });

    expect(next.oauth).toEqual(SIGNED_IN);
  });
});
