import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tempDbPath = path.join(os.tmpdir(), `smartstock-unit-${process.pid}-${Date.now()}.db`);
process.env.SQLITE_DB_PATH = tempDbPath;

const [validation, auth, procurement] = await Promise.all([
  import('../src/server/validation.ts'),
  import('../src/server/auth.ts'),
  import('../src/server/services/procurement.ts'),
]);

after(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${tempDbPath}${suffix}`);
    } catch {
      // ignore missing cleanup files
    }
  }
});

describe('Validation & Sanitization Helpers', () => {
  it('escapes dangerous HTML characters to prevent XSS', () => {
    const raw = `<script>alert("xss")</script> & 'quoted'`;
    const escaped = validation.escapeHtml(raw);
    assert.equal(
      escaped,
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quoted&#39;'
    );
    assert.equal(validation.escapeHtml(null), '');
  });

  it('sanitizes Content-Disposition filenames to safe ASCII tokens', () => {
    assert.equal(validation.sanitizeHeaderFilename('PO-2026-1234.html'), 'PO-2026-1234.html');
    assert.equal(
      validation.sanitizeHeaderFilename('bad"\r\nfilename;../../evil.html'),
      'bad___filename_.._.._evil.html'
    );
  });

  it('validates positive integers, positive numbers, and non-negative numbers strictly', () => {
    assert.equal(validation.parsePositiveInt('42', 'id'), 42);
    assert.throws(() => validation.parsePositiveInt('0', 'id'));
    assert.throws(() => validation.parsePositiveInt('-5', 'id'));
    assert.throws(() => validation.parsePositiveInt('3.14', 'id'));
    assert.throws(() => validation.parsePositiveInt('abc', 'id'));

    assert.equal(validation.parsePositiveNumber(12.5, 'qty'), 12.5);
    assert.throws(() => validation.parsePositiveNumber(0, 'qty'));
    assert.throws(() => validation.parsePositiveNumber(-1, 'qty'));
    assert.throws(() => validation.parsePositiveNumber(Number.POSITIVE_INFINITY, 'qty'));

    assert.equal(validation.parseNonNegativeNumber(0, 'stock'), 0);
    assert.throws(() => validation.parseNonNegativeNumber(-0.01, 'stock'));
  });

  it('validates email addresses and ISO calendar dates accurately', () => {
    assert.equal(validation.isValidEmail('manager@smartstock.local'), true);
    assert.equal(validation.isValidEmail('not-an-email'), false);
    assert.equal(validation.isValidEmail('a@b'), false);

    assert.equal(validation.isValidIsoDate('2026-08-15'), true);
    assert.equal(validation.isValidIsoDate('2026-02-30'), false);
    assert.equal(validation.isValidIsoDate('08/15/2026'), false);
  });
});

describe('Authentication Crypto & Token Verification', () => {
  it('hashes and verifies passwords with unique random salts', () => {
    const h1 = auth.hashPassword('SecurePass#2026');
    const h2 = auth.hashPassword('SecurePass#2026');
    assert.notEqual(h1, h2);
    assert.equal(auth.verifyPassword('SecurePass#2026', h1), true);
    assert.equal(auth.verifyPassword('WrongPass#2026', h1), false);
    assert.equal(auth.verifyPassword('SecurePass#2026', 'malformed-hash'), false);
  });

  it('signs and verifies HMAC session tokens and rejects tampered or oversized tokens', () => {
    const token = auth.signAuthToken(7, 'admin@smartstock.local', 'Administrator');
    const decoded = auth.verifyAuthToken(token);
    assert.ok(decoded);
    assert.equal(decoded.uid, 7);
    assert.equal(decoded.email, 'admin@smartstock.local');
    assert.equal(decoded.role, 'Administrator');

    const [payloadPart, sigPart] = token.split('.');
    const tamperedSig = `${sigPart.slice(0, -2)}XX`;
    assert.equal(auth.verifyAuthToken(`${payloadPart}.${tamperedSig}`), null);

    const forgedPayload = Buffer.from(
      JSON.stringify({ uid: 1, email: 'admin@smartstock.local', role: 'Administrator', exp: Date.now() + 60000 })
    ).toString('base64url');
    assert.equal(auth.verifyAuthToken(`${forgedPayload}.${sigPart}`), null);

    assert.equal(auth.verifyAuthToken('a'.repeat(2500)), null);
    assert.equal(auth.verifyAuthToken('invalid-token'), null);
  });
});

describe('Inventory Reorder Point & Stock Status Calculations', () => {
  it('computes reorder point using avg_daily_consumption * lead_time + safety_stock rounded up', () => {
    assert.equal(procurement.calculateReorderPoint(40, 5, 150), 350);
    assert.equal(procurement.calculateReorderPoint(12.3, 3, 20), 57);
  });

  it('classifies stock status thresholds accurately', () => {
    assert.equal(procurement.getStockStatus(0, 100), 'OUT_OF_STOCK');
    assert.equal(procurement.getStockStatus(100, 100), 'LOW_STOCK');
    assert.equal(procurement.getStockStatus(99, 100), 'LOW_STOCK');
    assert.equal(procurement.getStockStatus(101, 100), 'SUFFICIENT_STOCK');
  });
});
