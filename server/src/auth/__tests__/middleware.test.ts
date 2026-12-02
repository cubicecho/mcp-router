import { ErrorCode, HttpStatus } from '@mcp-router/shared';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetTestDb } from '../../db/__tests__/test-db.ts';
import type { Database } from '../../db/client.ts';
import type { Auth } from '../better-auth.ts';
import { listKeys, revokeKey } from '../keys.ts';
import {
  createApiKeyMiddleware,
  createCallerMiddleware,
  createOriginMiddleware,
  isLoopbackOrigin,
} from '../middleware.ts';
import { createTestAuth, mintTestKey, signInTestOperator } from './test-auth.ts';

/** An admin's access to keys. */
const EVERYONE = { userId: '', isAdmin: true };

describe('the credential guards', () => {
  let database: Database;
  let auth: Auth;
  let key: string;

  beforeAll(async () => {
    database = await createTestDb();
  });

  afterAll(() => database.close());

  beforeEach(async () => {
    await resetTestDb(database);
    auth = createTestAuth(database.db);
    key = await mintTestKey(database.db, auth);
  });

  /** An app with a guarded /mcp and /admin/mcp, each answering 200 once through. */
  const appWith = () => {
    const app = express();
    app.use('/mcp', createApiKeyMiddleware(auth), (_req, res) => res.json({ ok: true }));
    app.use('/admin/mcp', createCallerMiddleware(auth), (_req, res) => res.json({ ok: true }));
    return app;
  };

  it('refuses /mcp with no key, with the envelope and a hint', async () => {
    const res = await request(appWith()).post('/mcp');
    expect(res.status).toBe(HttpStatus.Unauthorized);
    expect(res.body.code).toBe(ErrorCode.Unauthenticated);
    expect(res.body.error).toContain('x-api-key');
  });

  it('takes a key as Authorization: Bearer or as x-api-key', async () => {
    expect((await request(appWith()).post('/mcp').set('Authorization', `Bearer ${key}`)).status).toBe(HttpStatus.Ok);
    expect((await request(appWith()).post('/mcp').set('x-api-key', key)).status).toBe(HttpStatus.Ok);
  });

  it('refuses a wrong key, a non-bearer scheme, and a revoked key', async () => {
    expect((await request(appWith()).post('/mcp').set('Authorization', 'Bearer mcpr_wrong')).status).toBe(
      HttpStatus.Unauthorized,
    );
    expect((await request(appWith()).post('/mcp').set('Authorization', `Basic ${key}`)).status).toBe(
      HttpStatus.Unauthorized,
    );
    const [listed] = await listKeys(database.db, EVERYONE);
    await revokeKey(database.db, listed?.id ?? '', EVERYONE);
    expect((await request(appWith()).post('/mcp').set('x-api-key', key)).status).toBe(HttpStatus.Unauthorized);
  });

  it('answers two different keys in one request with 400', async () => {
    const res = await request(appWith()).post('/mcp').set('Authorization', `Bearer ${key}`).set('x-api-key', 'other');
    expect(res.status).toBe(HttpStatus.BadRequest);
    expect(res.body.code).toBe(ErrorCode.BadUserInput);
  });

  it('never opens /mcp to a session, but opens /admin/mcp to one', async () => {
    const { token } = await signInTestOperator(database.db, auth);
    expect((await request(appWith()).post('/mcp').set('Authorization', `Bearer ${token}`)).status).toBe(
      HttpStatus.Unauthorized,
    );
    expect((await request(appWith()).post('/admin/mcp').set('Authorization', `Bearer ${token}`)).status).toBe(
      HttpStatus.Ok,
    );
    expect((await request(appWith()).post('/admin/mcp').set('x-api-key', key)).status).toBe(HttpStatus.Ok);
    expect((await request(appWith()).post('/admin/mcp')).status).toBe(HttpStatus.Unauthorized);
  });

  it('opens /mcp without a key while the setting is on, and leaves /admin/mcp guarded', async () => {
    let isOpen = true;
    const app = express();
    app.use('/mcp', createApiKeyMiddleware(auth, { isOpen: () => isOpen }), (_req, res) => res.json({ ok: true }));
    app.use('/admin/mcp', createCallerMiddleware(auth), (_req, res) => res.json({ ok: true }));
    expect((await request(app).post('/mcp')).status).toBe(HttpStatus.Ok);
    expect((await request(app).post('/mcp/echo')).status).toBe(HttpStatus.Ok);
    expect((await request(app).post('/admin/mcp')).status).toBe(HttpStatus.Unauthorized);
    // Read on every request: turning it off closes it at once.
    isOpen = false;
    expect((await request(app).post('/mcp')).status).toBe(HttpStatus.Unauthorized);
  });
});

describe('isLoopbackOrigin', () => {
  it('recognizes loopback hosts on any port', () => {
    for (const origin of ['http://localhost', 'http://localhost:6274', 'http://127.0.0.1:3001', 'http://[::1]:80']) {
      expect(isLoopbackOrigin(origin)).toBe(true);
    }
  });

  it('rejects non-loopback and malformed origins', () => {
    for (const origin of ['http://evil.com', 'https://mcp.example.com', 'not-a-url', '']) {
      expect(isLoopbackOrigin(origin)).toBe(false);
    }
  });
});

describe('origin middleware', () => {
  function appWith(allowed: string[]) {
    const app = express();
    app.use(createOriginMiddleware(() => allowed));
    app.post('/mcp', (_req, res) => res.json({ ok: true }));
    return app;
  }

  it('allows requests with no Origin (native MCP clients, curl)', async () => {
    const res = await request(appWith([])).post('/mcp');
    expect(res.status).toBe(HttpStatus.Ok);
  });

  it('allows loopback origins without configuration', async () => {
    const res = await request(appWith([])).post('/mcp').set('Origin', 'http://localhost:6274');
    expect(res.status).toBe(HttpStatus.Ok);
  });

  it('rejects a foreign origin with 403 (DNS-rebinding guard)', async () => {
    const res = await request(appWith([])).post('/mcp').set('Origin', 'http://evil.com');
    expect(res.status).toBe(HttpStatus.Forbidden);
    expect(res.body.error).toContain('evil.com');
  });

  it('allows a configured foreign origin', async () => {
    const res = await request(appWith(['https://mcp.example.com']))
      .post('/mcp')
      .set('Origin', 'https://mcp.example.com');
    expect(res.status).toBe(HttpStatus.Ok);
  });
});
