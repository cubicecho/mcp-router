import path from 'node:path';
import { type SettingsFile, settingsFileSchema } from '@mcp-router/shared';
import { describe, expect, it } from 'vitest';
import {
  databaseUrl,
  dataDir,
  envToken,
  isMcpOpen,
  listenHost,
  listenPort,
  oidcConfig,
  publicUrl,
  refuseBadAuthConfig,
  retiredVariableWarnings,
  routerUrl,
  trustProxy,
} from '../env.ts';

describe('databaseUrl', () => {
  it('returns a postgres:// or postgresql:// URL, trimmed', () => {
    expect(databaseUrl({ DATABASE_URL: ' postgres://u:p@postgres:5432/router ' })).toBe(
      'postgres://u:p@postgres:5432/router',
    );
    expect(databaseUrl({ DATABASE_URL: 'postgresql://db/router' })).toBe('postgresql://db/router');
  });

  it.each([{}, { DATABASE_URL: '' }, { DATABASE_URL: '   ' }])('refuses a missing DATABASE_URL (%o)', (env) => {
    expect(() => databaseUrl(env)).toThrow('DATABASE_URL is not set');
  });

  it.each(['memory://', '/data/pg', 'mysql://u:secret@db/router'])('refuses a non-Postgres URL: %s', (url) => {
    expect(() => databaseUrl({ DATABASE_URL: url })).toThrow('DATABASE_URL must be a postgres://');
    expect(() => databaseUrl({ DATABASE_URL: url })).not.toThrow('secret');
  });
});

describe('listenPort', () => {
  it('uses the settings port when PORT is unset or empty', () => {
    expect(listenPort(3001, {})).toBe(3001);
    expect(listenPort(3001, { PORT: '' })).toBe(3001);
  });

  it('prefers PORT over the settings port', () => {
    expect(listenPort(3001, { PORT: '8080' })).toBe(8080);
  });

  it.each(['abc', '80.5', '-1', '70000'])('refuses PORT=%s and says what to set', (raw) => {
    expect(() => listenPort(3001, { PORT: raw })).toThrow(`PORT is "${raw}", which is not a port number`);
  });
});

describe('refuseBadAuthConfig', () => {
  const strong = { BETTER_AUTH_SECRET: 'a'.repeat(64) };

  it('refuses the placeholder token, which would become a guessable API key', () => {
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_TOKEN: 'change-me' })).toThrow('openssl rand -hex 32');
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_TOKEN: 'change-me' })).toThrow();
  });

  it('accepts any other token, or none', () => {
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_TOKEN: 'a-real-secret' })).not.toThrow();
    expect(() => refuseBadAuthConfig({})).not.toThrow();
  });

  it('refuses an MCP_ROUTER_API_KEY that is short, a placeholder, or the router token', () => {
    const key = 'b'.repeat(64);
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_API_KEY: 'short' })).toThrow('openssl rand -hex 32');
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_API_KEY: 'change-me-to-a-long-random-string' })).toThrow(
      'at least 32 characters',
    );
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_API_KEY: key, MCP_ROUTER_TOKEN: key })).toThrow('same value');
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_API_KEY: key, MCP_ROUTER_TOKEN: 'c'.repeat(64) })).not.toThrow();
    expect(() => refuseBadAuthConfig({ MCP_ROUTER_API_KEY: '  ' })).not.toThrow();
  });

  it('refuses a missing, published or short signing secret in production only', () => {
    expect(() => refuseBadAuthConfig({ NODE_ENV: 'production' })).toThrow('BETTER_AUTH_SECRET is not set');
    expect(() =>
      refuseBadAuthConfig({ NODE_ENV: 'production', BETTER_AUTH_SECRET: 'change-me-to-a-long-random-string' }),
    ).toThrow('published default');
    expect(() => refuseBadAuthConfig({ NODE_ENV: 'production', BETTER_AUTH_SECRET: 'short' })).toThrow('shorter');
    expect(() => refuseBadAuthConfig({ NODE_ENV: 'production', ...strong })).not.toThrow();
  });

  it('refuses half an OIDC setup, an issuer that is not a URL, and an unknown client auth', () => {
    expect(() => refuseBadAuthConfig({ OIDC_ISSUER: 'https://id.example.com' })).toThrow('go together');
    expect(() => refuseBadAuthConfig({ OIDC_CLIENT_ID: 'router' })).toThrow('go together');
    expect(() => refuseBadAuthConfig({ OIDC_ISSUER: 'nope', OIDC_CLIENT_ID: 'r', OIDC_CLIENT_SECRET: 's' })).toThrow(
      'not a URL',
    );
    expect(() =>
      refuseBadAuthConfig({ OIDC_ISSUER: 'https://id.example.com', OIDC_CLIENT_ID: 'public-client' }),
    ).toThrow('confidential');
    expect(() =>
      refuseBadAuthConfig({
        OIDC_ISSUER: 'https://id.example.com',
        OIDC_CLIENT_ID: 'r',
        OIDC_CLIENT_SECRET: 's',
        OIDC_CLIENT_AUTH: 'magic',
      }),
    ).toThrow('OIDC_CLIENT_AUTH');
  });
});

describe('oidcConfig', () => {
  it('reads the provider when all three are set, keeping the issuer as written', () => {
    const env = { OIDC_ISSUER: 'https://id.example.com/', OIDC_CLIENT_ID: 'router', OIDC_CLIENT_SECRET: 's' };
    expect(oidcConfig(env)).toEqual({
      issuer: 'https://id.example.com/',
      clientId: 'router',
      clientSecret: 's',
      clientAuth: 'client_secret_basic',
      name: 'SSO',
    });
    expect(oidcConfig({ OIDC_ISSUER: 'https://id.example.com' })).toBeNull();
  });
});

describe('isMcpOpen', () => {
  const settings = (over: Partial<SettingsFile>) => settingsFileSchema.parse({ ...over });

  it('opens /mcp only with the setting on, at a private address', () => {
    expect(isMcpOpen(settings({ openMcp: false }), {})).toBe(false);
    expect(isMcpOpen(settings({ openMcp: true }), {})).toBe(true);
    expect(isMcpOpen(settings({ openMcp: true }), { PUBLIC_URL: 'http://router.lan:3000' })).toBe(true);
    expect(isMcpOpen(settings({ openMcp: true }), { PUBLIC_URL: 'https://router.example.com' })).toBe(false);
  });
});

describe('retiredVariableWarnings', () => {
  it('says what to do instead of SECURE_LOCAL_NET', () => {
    expect(retiredVariableWarnings({})).toEqual([]);
    expect(retiredVariableWarnings({ SECURE_LOCAL_NET: 'true' })[0]).toContain('recover.ts');
  });
});

describe('publicUrl', () => {
  it('is PUBLIC_URL trimmed and without a trailing slash, or undefined when unset', () => {
    expect(publicUrl({ PUBLIC_URL: ' https://router.example.com/ ' })).toBe('https://router.example.com');
    expect(publicUrl({ PUBLIC_URL: '' })).toBeUndefined();
    expect(publicUrl({})).toBeUndefined();
  });

  it.each(['router.example.com', 'ftp://router.example.com'])('refuses a PUBLIC_URL that is not http(s): %s', (url) => {
    expect(() => publicUrl({ PUBLIC_URL: url })).toThrow('PUBLIC_URL');
  });
});

describe('routerUrl', () => {
  it('is PUBLIC_URL, or localhost on the port', () => {
    expect(routerUrl({ port: 3000 }, { PUBLIC_URL: 'https://router.example.com/' })).toBe('https://router.example.com');
    expect(routerUrl({ port: 3000 }, {})).toBe('http://localhost:3000');
    expect(routerUrl({ port: 3000 }, { PORT: '8080' })).toBe('http://localhost:8080');
  });
});

describe('trustProxy', () => {
  it('is off by default, and reads hop counts, switches and Express values', () => {
    expect(trustProxy({})).toBe(false);
    expect(trustProxy({ TRUST_PROXY: '1' })).toBe(1);
    expect(trustProxy({ TRUST_PROXY: 'true' })).toBe(true);
    expect(trustProxy({ TRUST_PROXY: 'off' })).toBe(false);
    expect(trustProxy({ TRUST_PROXY: 'loopback' })).toBe('loopback');
  });
});

describe('dataDir', () => {
  it('resolves DATA_DIR, or ./data when it is unset', () => {
    expect(dataDir({ DATA_DIR: '/srv/router' })).toBe('/srv/router');
    expect(dataDir({})).toBe(path.resolve('./data'));
  });
});

describe('listenHost', () => {
  it('prefers HOST over the settings host', () => {
    expect(listenHost('0.0.0.0', { HOST: '127.0.0.1' })).toBe('127.0.0.1');
    expect(listenHost('0.0.0.0', {})).toBe('0.0.0.0');
    expect(listenHost(undefined, {})).toBeUndefined();
  });
});

describe('envToken', () => {
  it('reads MCP_ROUTER_TOKEN, and treats an empty value as unset', () => {
    expect(envToken({ MCP_ROUTER_TOKEN: 'secret' })).toBe('secret');
    expect(envToken({ MCP_ROUTER_TOKEN: '' })).toBeUndefined();
    expect(envToken({})).toBeUndefined();
  });
});
