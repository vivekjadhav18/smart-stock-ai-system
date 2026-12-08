import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tempDbPath = path.join(os.tmpdir(), `smartstock-sec-${process.pid}-${Date.now()}.db`);
process.env.SQLITE_DB_PATH = tempDbPath;

const { createApp } = await import('../src/server/app.ts');

let server: Server;
let baseUrl = '';
let adminToken = '';

before(async () => {
  const app = await createApp({ enableVite: false });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const boot = await fetch(`${baseUrl}/api/auth/bootstrap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.10' },
    body: JSON.stringify({
      email: 'sec.admin@smartstock.local',
      fullName: 'Security Admin',
      password: 'StrongPassword#2026',
      createDemoTeam: true,
    }),
  });
  assert.equal(boot.status, 201);
  const data = (await boot.json()) as { token: string };
  adminToken = data.token;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${tempDbPath}${suffix}`);
    } catch {
      // ignore missing cleanup files
    }
  }
});

describe('API Security Headers, Validation, Auth & Rate Limiting', () => {
  it('sets hardened HTTP security headers and strips X-Powered-By', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  it('rejects unauthenticated requests to protected endpoints with 401', async () => {
    for (const endpoint of ['/api/inventory', '/api/dashboard', '/api/admin/users', '/api/procurement/overview']) {
      const res = await fetch(`${baseUrl}${endpoint}`);
      assert.equal(res.status, 401, `Expected 401 for ${endpoint}`);
    }
  });

  it('returns clean JSON errors for malformed JSON bodies, invalid IDs, and unknown routes', async () => {
    const badJson = await fetch(`${baseUrl}/api/inventory`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: '{"broken": ',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = (await badJson.json()) as { error: string };
    assert.match(badJsonBody.error, /Invalid JSON/);

    const badId = await fetch(`${baseUrl}/api/inventory/not-a-number`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(badId.status, 400);

    const notFound = await fetch(`${baseUrl}/api/does-not-exist`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(notFound.status, 404);
    const nfBody = (await notFound.json()) as { error: string };
    assert.match(nfBody.error, /not found/i);
  });

  it('prevents SQL injection payloads in search and login endpoints', async () => {
    const sqliLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.11' },
      body: JSON.stringify({ email: "' OR '1'='1", password: 'anything' }),
    });
    assert.equal(sqliLogin.status, 401);

    const sqliSearch = await fetch(
      `${baseUrl}/api/inventory?search=${encodeURIComponent("'; DROP TABLE products; --")}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(sqliSearch.status, 200);
    const data = (await sqliSearch.json()) as { items: unknown[] };
    assert.equal(data.items.length, 0);

    // Verify products table is completely intact
    const verifyIntact = await fetch(`${baseUrl}/api/inventory`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const intactData = (await verifyIntact.json()) as { items: unknown[] };
    assert.ok(intactData.items.length >= 12);
  });

  it('immediately revokes access for deactivated user tokens and prevents self-deactivation', async () => {
    // Prevent admin from deactivating themselves
    const selfDeactivate = await fetch(`${baseUrl}/api/admin/users/1`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(selfDeactivate.status, 400);

    // Login as Warehouse Employee
    const whLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.12' },
      body: JSON.stringify({ email: 'warehouse@smartstock.local', password: 'StrongPassword#2026' }),
    });
    const { token: whToken } = (await whLogin.json()) as { token: string };

    // Deactivate Warehouse Employee (id 3)
    const usersRes = await fetch(`${baseUrl}/api/admin/users`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const { users } = (await usersRes.json()) as { users: Array<{ id: number; email: string }> };
    const whUser = users.find((u) => u.email === 'warehouse@smartstock.local');
    assert.ok(whUser);

    const deactivate = await fetch(`${baseUrl}/api/admin/users/${whUser.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(deactivate.status, 200);

    // Previously issued token must now fail with 401
    const blocked = await fetch(`${baseUrl}/api/inventory`, {
      headers: { Authorization: `Bearer ${whToken}` },
    });
    assert.equal(blocked.status, 401);
  });

  it('enforces sliding-window rate limiting on excessive authentication attempts', async () => {
    let saw429 = false;
    let retryAfter = '';
    for (let i = 0; i < 30; i++) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.77' },
        body: JSON.stringify({ email: 'nobody@smartstock.local', password: 'bad-password' }),
      });
      if (res.status === 429) {
        saw429 = true;
        retryAfter = res.headers.get('retry-after') || '';
        break;
      }
    }
    assert.equal(saw429, true);
    assert.ok(Number(retryAfter) >= 1);
  });
});
