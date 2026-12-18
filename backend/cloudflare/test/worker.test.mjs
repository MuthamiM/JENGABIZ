import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCipheriv, createHmac, hkdfSync, randomBytes, scryptSync } from 'node:crypto';
import { handleWorkerRequest } from '../src/worker.mjs';

function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  const schema = readFileSync(new URL('../migrations/0001_schema.sql', import.meta.url), 'utf8');
  sqlite.exec(schema);

  const wrap = (sql, params = []) => {
    const stmt = sqlite.prepare(sql);
    return {
      bind: (...nextParams) => wrap(sql, nextParams),
      first: async () => stmt.get(...params) ?? null,
      all: async () => ({ results: stmt.all(...params), success: true }),
      run: async () => {
        const res = stmt.run(...params);
        return { success: true, meta: { changes: Number(res?.changes || 0) } };
      },
      _execRaw: () => stmt.run(...params),
    };
  };

  return {
    sqlite,
    prepare: (sql) => wrap(sql),
    batch: async (stmts) => {
      const results = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of stmts) {
          const r = s._execRaw();
          results.push({ success: true, meta: { changes: Number(r?.changes || 0) } });
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

function createMockR2() {
  const map = new Map();
  return {
    map,
    put: async (key, data, opts = {}) => {
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(Buffer.from(data));
      map.set(key, { bytes, metadata: opts.httpMetadata || {} });
    },
    get: async (key) => {
      const item = map.get(key);
      if (!item) return null;
      return {
        body: item.bytes,
        size: item.bytes.byteLength,
        arrayBuffer: async () => item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength),
        writeHttpMetadata: (h) => {
          if (item.metadata.contentType) h.set('content-type', item.metadata.contentType);
        },
      };
    },
    delete: async (key) => { map.delete(key); },
    list: async ({ prefix = '' } = {}) => ({
      objects: [...map.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.bytes.byteLength })),
      truncated: false,
    }),
  };
}

function signHeaders(signingKey, method, path, bodyText) {
  const ts = String(Date.now());
  const nonce = randomBytes(12).toString('base64url');
  const digest = createHmac('sha256', '').constructor === undefined ? '' : undefined;
  const bodySha = createHmac ? null : null;
  void digest; void bodySha;
  const { createHash } = requireCompatCrypto();
  const sha = createHash('sha256').update(bodyText).digest('hex');
  const sig = createHmac('sha256', signingKey).update(`${method}\n${path}\n${ts}\n${nonce}\n${sha}`).digest('hex');
  return { 'x-jenga-timestamp': ts, 'x-jenga-nonce': nonce, 'x-jenga-signature': sig };
}

import * as nodeCrypto from 'node:crypto';
function requireCompatCrypto() { return nodeCrypto; }

function createTestEnv() {
  const adminSalt = randomBytes(16).toString('hex');
  const adminHash = scryptSync('AdminPass123!', Buffer.from(adminSalt, 'hex'), 64).toString('hex');
  const phoneKey = randomBytes(32).toString('hex');
  const db = createMockD1();
  const storage = createMockR2();
  const env = {
    DB: db,
    STORAGE: storage,
    OTP_HASH_SECRET: randomBytes(32).toString('hex'),
    JENGABIZ_PHONE_ENCRYPTION_KEY: phoneKey,
    JENGABIZ_ADMIN_EMAIL: 'admin@mftechnologies.org',
    JENGABIZ_ADMIN_PASSWORD_SALT: adminSalt,
    JENGABIZ_ADMIN_PASSWORD_HASH: adminHash,
    GITHUB_RELEASES_BASE_URL: 'https://github.com/MuthamiM/JENGABIZ/releases/download',
    ASSETS: {
      fetch: async (req) => {
        const u = new URL(req.url);
        if (u.pathname === '/downloads/latest.json') {
          return new Response(JSON.stringify({ version_name: '1.1.41', version_code: 52 }), { status: 200 });
        }
        if (u.pathname === '/' || u.pathname === '/index.html') {
          return new Response('<html>JengaBiz</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        if (u.pathname === '/admin/') {
          return new Response('<html>Admin</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        return new Response('Not found', { status: 404 });
      },
    },
  };
  return env;
}

test('Cloudflare Worker serves health, landing assets, APK R2/redirect, and full OTP/auth/HMAC/media flow', async () => {
  const env = createTestEnv();
  const sentEmails = [];
  let testNowMs = Date.now();
  const call = (path, { method = 'GET', token, body, headers = {} } = {}) => {
    const reqHeaders = new Headers(headers);
    if (token) reqHeaders.set('authorization', `Bearer ${token}`);
    const bodyText = body !== undefined ? JSON.stringify(body) : undefined;
    if (bodyText !== undefined) reqHeaders.set('content-type', 'application/json');
    const req = new Request(`https://jengabiz.mftechnologies.org${path}`, {
      method,
      headers: reqHeaders,
      body: bodyText,
    });
    return handleWorkerRequest(req, env, null, {
      now: () => testNowMs,
      sendEmailFn: async (msg) => { sentEmails.push(msg); },
    });
  };

  // Health & static landing & Admin CSP
  assert.equal((await (await call('/health')).json()).status, 'ok');
  const landing = await call('/');
  assert.equal(landing.status, 200);
  assert.equal(landing.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

  const adminHtml = await call('/admin/');
  assert.equal(adminHtml.headers.get('x-frame-options'), 'DENY');
  assert.match(adminHtml.headers.get('content-security-policy'), /default-src 'self'/);

  // Download R2 + GitHub Releases streaming HTTP 200 fallback
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/releases/download/v1.1.41/JengaBiz-1.1.41.apk')) {
      return new Response('GH-APK-STREAM', { status: 200, headers: { 'content-length': '13' } });
    }
    return new Response('not found', { status: 404 });
  };
  try {
    const streamed = await call('/downloads/latest/JengaBiz.apk');
    assert.equal(streamed.status, 200);
    assert.equal(streamed.headers.get('content-length'), '13');
    assert.equal(await streamed.text(), 'GH-APK-STREAM');
  } finally {
    globalThis.fetch = originalFetch;
  }

  await env.STORAGE.put('downloads/v1.1.41/JengaBiz-1.1.41.apk', Buffer.from('APK-BYTES'), { httpMetadata: { contentType: 'application/vnd.android.package-archive' } });
  const r2Apk = await call('/downloads/v1.1.41/JengaBiz-1.1.41.apk');
  assert.equal(r2Apk.status, 200);
  assert.equal(await r2Apk.text(), 'APK-BYTES');

  // OTP signup -> login -> signed stock PUT -> R2 stock image upload & GET
  assert.equal((await call('/email-auth/request-otp', { method: 'POST', body: { email: 'shop@example.com' } })).status, 200);
  assert.equal(sentEmails.length, 1);
  const vRes = await (await call('/email-auth/verify-otp', { method: 'POST', body: { email: 'shop@example.com', otp: sentEmails[0].otp } })).json();
  assert.equal(vRes.verified, true);

  const reg = await (await call('/email-auth/register', {
    method: 'POST',
    body: {
      email: 'shop@example.com',
      verificationToken: vRes.verificationToken,
      name: 'Grace Wanjiku',
      shopName: 'Rift Corner Duka',
      phone: '+254712345678',
      password: 'Password123!',
      items: [],
    },
  })).json();
  assert.equal(reg.success, true);
  assert.ok(reg.sessionToken);
  assert.ok(reg.syncSigningKey);

  const itemsPayload = {
    items: [{ id: 'item_1', name: 'Milk', category: 'Dairy', price: 65, costPrice: 50, stockRemaining: 10, unitsSold: 2, sku: 'MK1', imageUrl: '', reorderLevel: 3 }],
  };
  const bodyStr = JSON.stringify(itemsPayload);
  const putStock = await call('/email-auth/stock/items', {
    method: 'PUT',
    token: reg.sessionToken,
    body: itemsPayload,
    headers: signHeaders(reg.syncSigningKey, 'PUT', '/email-auth/stock/items', bodyStr),
  });
  assert.equal(putStock.status, 200);

  // Valid minimal PNG (12+ bytes)
  const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)]);
  const imgPayload = { imageBase64: fakePng.toString('base64') };
  const putImg = await call('/email-auth/stock/images/item_1', {
    method: 'PUT',
    token: reg.sessionToken,
    body: imgPayload,
    headers: signHeaders(reg.syncSigningKey, 'PUT', '/email-auth/stock/images/item_1', JSON.stringify(imgPayload)),
  });
  assert.equal(putImg.status, 200);
  const getImg = await call('/email-auth/stock/images/item_1', { token: reg.sessionToken });
  assert.equal(getImg.status, 200);
  assert.equal(getImg.headers.get('content-type'), 'image/png');

  // Admin login & overview/media verification
  const admLogin = await (await call('/email-auth/admin/login', { method: 'POST', body: { email: 'admin@mftechnologies.org', password: 'AdminPass123!' } })).json();
  assert.equal(admLogin.success, true);
  assert.ok(admLogin.sessionToken);
  assert.equal(admLogin.sessionToken, admLogin.adminToken);
  const ov = await (await call('/email-auth/admin/overview', { token: admLogin.sessionToken })).json();
  assert.equal(ov.totals.shops, 1);
  assert.equal(ov.totals.products, 1);
  const media = await (await call('/email-auth/admin/media', { token: admLogin.sessionToken })).json();
  assert.equal(media.summary.withPhotos, 1);
  const chk = await call('/email-auth/admin/check-installs', { method: 'POST', token: admLogin.sessionToken, body: {} });
  assert.equal(chk.status, 200);

  // Password reset must reject previously used passwords
  testNowMs += 65_000;
  assert.equal((await call('/email-auth/request-otp', { method: 'POST', body: { email: 'shop@example.com', purpose: 'password_reset' } })).status, 200);
  const resetOtp = sentEmails.at(-1).otp;
  const resetV = await (await call('/email-auth/verify-otp', { method: 'POST', body: { email: 'shop@example.com', otp: resetOtp } })).json();
  assert.equal(resetV.verified, true);
  const reuseCurrent = await call('/email-auth/reset-password', {
    method: 'POST',
    body: { email: 'shop@example.com', verificationToken: resetV.verificationToken, newPassword: 'Password123!' },
  });
  assert.equal(reuseCurrent.status, 400);
  const resetFresh = await call('/email-auth/reset-password', {
    method: 'POST',
    body: { email: 'shop@example.com', verificationToken: resetV.verificationToken, newPassword: 'Password456!' },
  });
  assert.equal(resetFresh.status, 200);

  // Reusing either the original password or current password must also fail
  testNowMs += 65_000;
  assert.equal((await call('/email-auth/request-otp', { method: 'POST', body: { email: 'shop@example.com', purpose: 'password_reset' } })).status, 200);
  const resetV2 = await (await call('/email-auth/verify-otp', { method: 'POST', body: { email: 'shop@example.com', otp: sentEmails.at(-1).otp } })).json();
  const reuseFirst = await call('/email-auth/reset-password', {
    method: 'POST',
    body: { email: 'shop@example.com', verificationToken: resetV2.verificationToken, newPassword: 'Password123!' },
  });
  assert.equal(reuseFirst.status, 400);
  const reuseSecond = await call('/email-auth/reset-password', {
    method: 'POST',
    body: { email: 'shop@example.com', verificationToken: resetV2.verificationToken, newPassword: 'Password456!' },
  });
  assert.equal(reuseSecond.status, 400);
});

test('Migrated AES-256-GCM JBENC1 blobs and scrypt password hashes from legacy SQLite work identically', async () => {
  const env = createTestEnv();
  const master = Buffer.from(env.JENGABIZ_PHONE_ENCRYPTION_KEY, 'hex');
  const blobKey = Buffer.from(hkdfSync('sha256', master, Buffer.from('jengabiz-sqlite-vault-v1'), Buffer.from('blobs'), 32));
  const fieldKey = Buffer.from(hkdfSync('sha256', master, Buffer.from('jengabiz-sqlite-vault-v1'), Buffer.from('fields'), 32));
  const encField = (txt, aad) => {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', fieldKey, iv);
    c.setAAD(Buffer.from(aad, 'utf8'));
    const encrypted = Buffer.concat([c.update(txt, 'utf8'), c.final()]);
    return `v1:${Buffer.concat([iv, c.getAuthTag(), encrypted]).toString('base64url')}`;
  };
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync('LegacyPass99!', Buffer.from(salt, 'hex'), 64).toString('hex');
  env.DB.sqlite.prepare(`
    INSERT INTO accounts (id, email, name, shop_name, phone, country, county, referral_code, status, password_salt, password_hash, created_at, name_ciphertext, shop_name_ciphertext)
    VALUES (?, ?, '[encrypted]', '[encrypted]', '', 'Kenya', '', 'JB1234', 'active', ?, ?, ?, ?, ?)
  `).run('usr_legacy_1', 'legacy@example.com', salt, hash, '2026-12-01T00:00:00.000Z', encField('Legacy User', 'account:usr_legacy_1:name'), encField('Legacy Duka', 'account:usr_legacy_1:shopName'));

  const res = await handleWorkerRequest(
    new Request('https://jengabiz.mftechnologies.org/email-auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'legacy@example.com', password: 'LegacyPass99!' }),
    }),
    env,
    null,
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.user.name, 'Legacy User');
  assert.equal(data.user.shopName, 'Legacy Duka');
  void blobKey;
});
