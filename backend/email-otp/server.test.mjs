import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildOtpEmail, createEmailOtpHandler } from './server.mjs';

const sessionSyncKeys = new Map();

function rememberSessionKey(body) {
  if (body?.sessionToken && body?.syncSigningKey) {
    sessionSyncKeys.set(body.sessionToken, body.syncSigningKey);
  }
}

function signSyncRequest({ method, path, bodyText, signingKey, timestampMs = Date.now(), nonce = randomBytes(12).toString('base64url') }) {
  const ts = String(timestampMs);
  const bodyDigest = createHash('sha256').update(bodyText, 'utf8').digest('hex');
  const canonical = `${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${bodyDigest}`;
  const sig = createHmac('sha256', Buffer.from(signingKey, 'utf8')).update(canonical, 'utf8').digest('hex');
  return {
    'x-jenga-timestamp': ts,
    'x-jenga-nonce': nonce,
    'x-jenga-signature': sig,
  };
}

async function withService(options, action) {
  const server = createServer(createEmailOtpHandler(options));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    await action(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function post(baseUrl, path, payload) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  rememberSessionKey(body);
  return { status: response.status, body };
}

async function request(baseUrl, path, { method = 'GET', payload, token, syncKey, headers = {} } = {}) {
  const bodyText = payload === undefined ? '' : JSON.stringify(payload);
  const resolvedSyncKey = syncKey === undefined ? (token ? sessionSyncKeys.get(token) : null) : syncKey;
  const pathname = new URL(path, 'http://localhost').pathname;
  const signedHeaders = method.toUpperCase() !== 'GET' && token && resolvedSyncKey
    ? signSyncRequest({ method, path: pathname, bodyText, signingKey: resolvedSyncKey })
    : {};
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...signedHeaders,
      ...headers,
    },
    ...(payload === undefined ? {} : { body: bodyText }),
  });
  const body = await response.json();
  rememberSessionKey(body);
  return { status: response.status, body };
}

test('sends a hidden six digit email code and verifies it once', async () => {
  let sentMessage;
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    makeOtp: () => '246810',
    sendEmail: async (message) => { sentMessage = message; },
  }, async (baseUrl) => {
    const requested = await post(baseUrl, '/email-auth/request-otp', {
      email: ' Musa@example.com ',
    });
    assert.equal(requested.status, 200);
    assert.equal(requested.body.success, true);
    assert.equal(JSON.stringify(requested.body).includes('246810'), false);
    assert.equal(sentMessage.to, 'musa@example.com');
    assert.equal(sentMessage.purpose, 'account_verification');

    const verifyMail = buildOtpEmail({ otp: '246810', purpose: 'account_verification' });
    assert.equal(verifyMail.subject, 'Your JengaBiz verification code');
    assert.match(verifyMail.html, /https:\/\/jengabiz\.mftechnologies\.org\/assets\/jengabiz_mark\.png/);
    assert.match(verifyMail.html, /alt="JengaBiz"/);
    assert.match(verifyMail.html, /Verify your email/);

    const resetMail = buildOtpEmail({ otp: '654321', purpose: 'password_reset' });
    assert.equal(resetMail.subject, 'Reset your JengaBiz password');
    assert.match(resetMail.html, /https:\/\/jengabiz\.mftechnologies\.org\/assets\/jengabiz_mark\.png/);
    assert.match(resetMail.html, /alt="JengaBiz"/);
    assert.match(resetMail.html, /Reset your password/);
    assert.match(resetMail.html, /654321/);

    const resetRequested = await post(baseUrl, '/email-auth/request-otp', {
      email: 'reset-user@example.com',
      purpose: 'password_reset',
    });
    assert.equal(resetRequested.status, 200);
    assert.equal(sentMessage.to, 'reset-user@example.com');
    assert.equal(sentMessage.purpose, 'password_reset');

    const verified = await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '246810',
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.verified, true);
    assert.equal(typeof verified.body.verificationToken, 'string');

    const replay = await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '246810',
    });
    assert.equal(replay.status, 400);
    assert.equal(replay.body.verified, false);
  });
});

test('verified account, session, and stock data persist in scoped SQLite records', async () => {
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    makeOtp: () => '246810',
    sendEmail: async () => {},
  }, async (baseUrl) => {
    await post(baseUrl, '/email-auth/request-otp', { email: 'musa@example.com' });
    const verification = await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '246810',
    });
    const verificationToken = verification.body.verificationToken;
    const firstStock = [{
      id: 'item-1', name: 'Maize Flour', category: 'Food', price: 200,
      costPrice: 170, stockRemaining: 12, unitsSold: 4, sku: 'MF-1',
      imageUrl: '', reorderLevel: 5,
    }];
    const registered = await post(baseUrl, '/email-auth/register', {
      email: 'musa@example.com',
      verificationToken,
      name: 'Musa Mangi',
      shopName: 'Umoja Shop',
      phone: '',
      password: 'correct horse battery',
      items: firstStock,
    });
    assert.equal(registered.status, 201);
    assert.equal(registered.body.user.email, 'musa@example.com');
    assert.equal('passwordHash' in registered.body.user, false);
    assert.equal('password' in registered.body.user, false);

    const anonymousStock = await request(baseUrl, '/email-auth/stock/items');
    assert.equal(anonymousStock.status, 401);
    const sessionToken = registered.body.sessionToken;
    const savedStock = await request(baseUrl, '/email-auth/stock/items', {
      token: sessionToken,
    });
    assert.deepEqual(savedStock.body.items, firstStock);

    const updatedStock = [{ ...firstStock[0], stockRemaining: 9 }];
    const update = await request(baseUrl, '/email-auth/stock/items', {
      method: 'PUT',
      token: sessionToken,
      payload: { items: updatedStock },
    });
    assert.equal(update.body.savedCount, 1);

    const login = await post(baseUrl, '/email-auth/login', {
      email: 'musa@example.com',
      password: 'correct horse battery',
    });
    assert.equal(login.status, 200);
    const afterLogin = await request(baseUrl, '/email-auth/stock/items', {
      token: login.body.sessionToken,
    });
    assert.deepEqual(afterLogin.body.items, updatedStock);

    const wrongPassword = await post(baseUrl, '/email-auth/login', {
      email: 'musa@example.com',
      password: 'incorrect password',
    });
    assert.equal(wrongPassword.status, 401);
    assert.equal(JSON.stringify(wrongPassword.body).includes('incorrect password'), false);
  });
});

test('Kenya referrals use detected counties and award points by county', async () => {
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    makeOtp: () => '246810',
    sendEmail: async () => {},
  }, async (baseUrl) => {
    async function register(email, { county = '', referralCode = '' } = {}) {
      await post(baseUrl, '/email-auth/request-otp', { email });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email,
        otp: '246810',
      });
      return post(baseUrl, '/email-auth/register', {
        email,
        verificationToken: verification.body.verificationToken,
        name: 'QA Owner',
        shopName: 'QA Shop',
        phone: '',
        password: 'correct horse battery',
        county,
        referralCode,
        items: [],
      });
    }

    const inviter = await register('inviter@example.com');
    assert.equal(inviter.status, 201);
    const inviterToken = inviter.body.sessionToken;
    const savedLocation = await request(
      baseUrl,
      '/email-auth/referrals/location',
      {
        method: 'PUT',
        token: inviterToken,
        payload: { country: 'Uganda', county: 'Nairobi County' },
      },
    );
    assert.equal(savedLocation.status, 200);
    assert.equal(savedLocation.body.user.country, 'KE');
    assert.equal(savedLocation.body.user.county, 'Nairobi');
    assert.equal(savedLocation.body.user.countyDetected, true);

    const referralCode = inviter.body.user.referralCode;
    const sameCounty = await register('same@example.com', {
      county: 'Nairobi County',
      referralCode,
    });
    const differentCounty = await register('different@example.com', {
      county: 'Mombasa County',
      referralCode,
    });
    const invalidCounty = await register('invalid@example.com', {
      county: 'California',
      referralCode,
    });
    assert.equal(sameCounty.status, 201);
    assert.equal(differentCounty.status, 201);
    assert.equal(invalidCounty.status, 400);
    assert.match(invalidCounty.body.message, /location/i);

    const summary = await request(baseUrl, '/email-auth/referrals', {
      token: inviterToken,
    });
    assert.equal(summary.status, 200);
    assert.equal(summary.body.totalPoints, 125);
    assert.equal(summary.body.sameCountyCount, 1);
    assert.equal(summary.body.differentCountyCount, 1);
    assert.equal(summary.body.referralCount, 2);
  });
});

test('stock images require a signed-in shop and stay isolated to that account', async () => {
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    makeOtp: () => '246810',
    sendEmail: async () => {},
  }, async (baseUrl) => {
    async function register(email) {
      await post(baseUrl, '/email-auth/request-otp', { email });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email,
        otp: '246810',
      });
      const registered = await post(baseUrl, '/email-auth/register', {
        email,
        verificationToken: verification.body.verificationToken,
        name: 'QA Shop Owner',
        shopName: 'QA Shop',
        phone: '',
        password: 'correct horse battery',
        items: [{
          id: 'image-item', name: 'Image Item', category: 'General',
          price: 10, costPrice: 5, stockRemaining: 2, unitsSold: 0,
          sku: '', imageUrl: '', reorderLevel: 1,
        }],
      });
      return registered.body.sessionToken;
    }

    const ownerToken = await register('owner@example.com');
    const otherToken = await register('other@example.com');
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const imagePath = '/email-auth/stock/images/image-item';

    const anonymous = await fetch(`${baseUrl}${imagePath}`);
    assert.equal(anonymous.status, 401);

    const invalidUpload = await request(baseUrl, imagePath, {
      method: 'PUT',
      token: ownerToken,
      payload: { mimeType: 'image/png', imageBase64: Buffer.from('bad').toString('base64') },
    });
    assert.equal(invalidUpload.status, 400);

    const uploaded = await request(baseUrl, imagePath, {
      method: 'PUT',
      token: ownerToken,
      payload: { mimeType: 'image/png', imageBase64: png.toString('base64') },
    });
    assert.equal(uploaded.status, 200);
    assert.equal(uploaded.body.imageUrl, 'stock-image:image-item');

    const ownerImage = await fetch(`${baseUrl}${imagePath}`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerImage.status, 200);
    assert.equal(ownerImage.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await ownerImage.arrayBuffer()), png);

    const otherImage = await fetch(`${baseUrl}${imagePath}`, {
      headers: { authorization: `Bearer ${otherToken}` },
    });
    assert.equal(otherImage.status, 404);

    const removed = await request(baseUrl, '/email-auth/stock/items', {
      method: 'PUT',
      token: ownerToken,
      payload: { items: [{
        id: 'image-item', name: 'Image Item', category: 'General',
        price: 10, costPrice: 5, stockRemaining: 2, unitsSold: 0,
        sku: '', imageUrl: '', reorderLevel: 1,
      }] },
    });
    assert.equal(removed.status, 200);
    const deletedImage = await fetch(`${baseUrl}${imagePath}`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(deletedImage.status, 404);
  });
});

test('sessions remain valid until explicitly revoked', async () => {
  let currentTime = 1_000_000;
  const day = 24 * 60 * 60 * 1000;
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    now: () => currentTime,
    makeOtp: () => '246810',
    sendEmail: async () => {},
  }, async (baseUrl) => {
    await post(baseUrl, '/email-auth/request-otp', { email: 'musa@example.com' });
    const verification = await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '246810',
    });
    const registered = await post(baseUrl, '/email-auth/register', {
      email: 'musa@example.com',
      verificationToken: verification.body.verificationToken,
      name: 'Musa Mangi',
      shopName: 'Umoja Shop',
      phone: '',
      password: 'correct horse battery',
      items: [],
    });
    const token = registered.body.sessionToken;

    currentTime += 5 * 365 * day;
    const restored = await request(baseUrl, '/email-auth/me', { token });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.user.email, 'musa@example.com');
    assert.equal((await request(baseUrl, '/email-auth/stock/items', { token })).status, 200);

    const signedOut = await request(baseUrl, '/email-auth/logout', {
      method: 'POST',
      token,
      payload: {},
    });
    assert.equal(signedOut.status, 200);
    assert.equal((await request(baseUrl, '/email-auth/me', { token })).status, 401);
  });
});

test('stock alert device tokens are account scoped and alerts fire on low or empty transitions', async () => {
  const pushes = [];
  const stock = [{
    id: 'item-1', name: 'Maize Flour', category: 'Food', price: 200,
    costPrice: 170, stockRemaining: 12, unitsSold: 4, sku: 'MF-1',
    imageUrl: '', reorderLevel: 5,
  }];
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    makeOtp: () => '246810',
    sendEmail: async () => {},
    sendPush: async (token, notification) => {
      pushes.push({ token, ...notification });
      return true;
    },
  }, async (baseUrl) => {
    await post(baseUrl, '/email-auth/request-otp', { email: 'musa@example.com' });
    const verification = await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '246810',
    });
    const registered = await post(baseUrl, '/email-auth/register', {
      email: 'musa@example.com',
      verificationToken: verification.body.verificationToken,
      name: 'Musa Mangi',
      shopName: 'Umoja Shop',
      phone: '',
      password: 'correct horse battery',
      items: stock,
    });
    const token = registered.body.sessionToken;
    const anonymous = await request(baseUrl, '/email-auth/notifications/device', {
      method: 'POST',
      payload: { deviceToken: 'device-token-1', platform: 'android' },
    });
    assert.equal(anonymous.status, 401);

    const subscribed = await request(baseUrl, '/email-auth/notifications/device', {
      method: 'POST',
      token,
      payload: { deviceToken: 'device-token-1', platform: 'android' },
    });
    assert.equal(subscribed.status, 200);

    await request(baseUrl, '/email-auth/stock/items', {
      method: 'PUT',
      token,
      payload: { items: [{ ...stock[0], stockRemaining: 8, unitsSold: 8 }] },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].token, 'device-token-1');
    assert.equal(pushes[0].title, 'Stock update');
    assert.equal(pushes[0].body, 'Maize Flour is at least 50% sold. 8 units remain.');

    await request(baseUrl, '/email-auth/stock/items', {
      method: 'PUT',
      token,
      payload: { items: [{ ...stock[0], stockRemaining: 5, unitsSold: 11 }] },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pushes.length, 2);
    assert.equal(pushes[1].title, 'Low stock alert');
    assert.equal(pushes[1].data.stockRemaining, '5');
    assert.equal(pushes[1].data.alertType, 'low_stock');
    assert.equal(pushes[1].data.route, 'stock');
    assert.equal(pushes[1].data.actionLabel, 'Restock product');

    await request(baseUrl, '/email-auth/stock/items', {
      method: 'PUT',
      token,
      payload: { items: [{ ...stock[0], stockRemaining: 0, unitsSold: 16 }] },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pushes.length, 3);
    assert.equal(pushes[2].title, 'Out of stock');
  });
});

test('resend is throttled and a later resend invalidates the old code', async () => {
  let currentTime = 100000;
  let sendCount = 0;
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    now: () => currentTime,
    makeOtp: () => (++sendCount === 1 ? '111111' : '222222'),
    sendEmail: async () => {},
  }, async (baseUrl) => {
    assert.equal((await post(baseUrl, '/email-auth/request-otp', {
      email: 'musa@example.com',
    })).status, 200);
    assert.equal((await post(baseUrl, '/email-auth/request-otp', {
      email: 'musa@example.com',
    })).status, 429);

    currentTime += 60000;
    assert.equal((await post(baseUrl, '/email-auth/request-otp', {
      email: 'musa@example.com',
    })).status, 200);
    assert.equal((await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '111111',
    })).status, 400);
    assert.equal((await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '222222',
    })).body.verified, true);
  });
});

test('rejects expired codes and hides email provider failures', async () => {
  let currentTime = 100000;
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    now: () => currentTime,
    makeOtp: () => '123456',
    sendEmail: async () => {},
  }, async (baseUrl) => {
    await post(baseUrl, '/email-auth/request-otp', { email: 'musa@example.com' });
    currentTime += 10 * 60 * 1000 + 1;
    assert.equal((await post(baseUrl, '/email-auth/verify-otp', {
      email: 'musa@example.com',
      otp: '123456',
    })).status, 400);
  });

  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    sendEmail: async () => { throw new Error('private provider detail'); },
  }, async (baseUrl) => {
    const response = await post(baseUrl, '/email-auth/request-otp', {
      email: 'musa@example.com',
    });
    assert.equal(response.status, 503);
    assert.equal(JSON.stringify(response.body).includes('private provider detail'), false);
  });
});

test('fails closed if the server has no email sender configured', async () => {
  await withService({
    apiKey: '',
    fromEmail: '',
    sendEmail: async () => assert.fail('email sender must not be called'),
  }, async (baseUrl) => {
    const response = await post(baseUrl, '/email-auth/request-otp', {
      email: 'musa@example.com',
    });
    assert.equal(response.status, 503);
    assert.equal(response.body.success, false);
  });
});

test('suspended accounts receive 201 ticketId from support/request even when upstream is slow', async () => {
  const receivedSupportPayloads = [];
  const supportServer = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    receivedSupportPayloads.push(JSON.parse(body || '{}'));
    // Simulate >8s slow response? Keep fast in unit test while verifying JSON + 201 flow.
    await new Promise((resolve) => setTimeout(resolve, 60));
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      data: { id: 'TKT-1099', status: 'received' },
    }));
  });
  await new Promise((resolve) => supportServer.listen(0, '127.0.0.1', resolve));
  const supportAddr = supportServer.address();
  const saltBytes = randomBytes(16);
  const adminPassword = 'admin-secret-password';
  const adminPasswordSalt = saltBytes.toString('hex');
  const adminPasswordHash = scryptSync(adminPassword, saltBytes, 64).toString('hex');

  try {
    await withService({
      apiKey: 'test-key',
      fromEmail: 'verify@example.com',
      hashSecret: 'test-hash-secret',
      makeOtp: () => '246810',
      sendEmail: async () => {},
      adminEmail: 'admin@example.com',
      adminPasswordSalt,
      adminPasswordHash,
      mfSupportContactUrl: `http://127.0.0.1:${supportAddr.port}/api/contact`,
    }, async (baseUrl) => {
      await post(baseUrl, '/email-auth/request-otp', { email: 'musa@example.com' });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email: 'musa@example.com',
        otp: '246810',
      });
      const registered = await post(baseUrl, '/email-auth/register', {
        email: 'musa@example.com',
        verificationToken: verification.body.verificationToken,
        name: 'Musa Mangi',
        shopName: 'Umoja Shop',
        phone: '+254700111222',
        password: 'customer-password-123',
        items: [],
      });
      assert.equal(registered.status, 201);

      const adminLogin = await post(baseUrl, '/email-auth/admin/login', {
        email: 'admin@example.com',
        password: adminPassword,
      });
      assert.equal(adminLogin.status, 200);
      const suspended = await request(
        baseUrl,
        `/email-auth/admin/users/${registered.body.user.id}/status`,
        {
          method: 'PATCH',
          token: adminLogin.body.sessionToken,
          payload: { status: 'suspended' },
        },
      );
      assert.equal(suspended.status, 200);

      const resetBlocked = await post(baseUrl, '/email-auth/request-otp', {
        email: 'musa@example.com',
        purpose: 'password_reset',
      });
      assert.equal(resetBlocked.status, 403);
      assert.equal(resetBlocked.body.code, 'ACCOUNT_SUSPENDED');
      assert.match(resetBlocked.body.message, /Password reset is unavailable/);

      const review = await post(baseUrl, '/email-auth/support/request', {
        email: 'musa@example.com',
        password: 'customer-password-123',
        reason: 'Please review my shop suspension after updating details.',
      });
      assert.equal(review.status, 201);
      assert.equal(review.body.success, true);
      assert.equal(review.body.ticketId, 'TKT-1099');
      assert.equal(receivedSupportPayloads.length, 1);
      assert.equal(JSON.stringify(receivedSupportPayloads[0]).includes('customer-password-123'), false);
    });
  } finally {
    await new Promise((resolve) => supportServer.close(resolve));
  }
});

test('legacy app devices receive an update push after login while current apps do not', async () => {
  const pushes = [];
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    makeOtp: () => '246810',
    sendEmail: async () => {},
    getLatestRelease: async () => ({ versionCode: 22, versionName: '1.1.11' }),
    sendPush: async (token, notification) => {
      pushes.push({ token, ...notification });
      return true;
    },
  }, async (baseUrl) => {
    await post(baseUrl, '/email-auth/request-otp', { email: 'legacy@example.com' });
    const verification = await post(baseUrl, '/email-auth/verify-otp', {
      email: 'legacy@example.com',
      otp: '246810',
    });
    const registered = await post(baseUrl, '/email-auth/register', {
      email: 'legacy@example.com',
      verificationToken: verification.body.verificationToken,
      name: 'Legacy Owner',
      shopName: 'Legacy Shop',
      phone: '',
      password: 'correct horse battery',
      items: [],
    });
    assert.equal(registered.status, 201);

    // Simulate an older app (<= 1.1.10) registering without appVersionCode.
    const oldDeviceReg = await request(baseUrl, '/email-auth/notifications/device', {
      method: 'POST',
      token: registered.body.sessionToken,
      payload: { deviceToken: 'old-app-token', platform: 'android' },
    });
    assert.equal(oldDeviceReg.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].token, 'old-app-token');
    assert.equal(pushes[0].title, 'Update JengaBiz to v1.1.11');
    assert.equal(pushes[0].data.route, 'update');
    assert.equal(pushes[0].data.versionCode, '22');

    // Logging in again on that same old device does not duplicate push for v22.
    const login = await post(baseUrl, '/email-auth/login', {
      email: 'legacy@example.com',
      password: 'correct horse battery',
    });
    assert.equal(login.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(pushes.length, 1);

    // Simulate a device already running v1.1.11 (appVersionCode: 22).
    const newDeviceReg = await request(baseUrl, '/email-auth/notifications/device', {
      method: 'POST',
      token: login.body.sessionToken,
      payload: {
        deviceToken: 'new-app-token',
        platform: 'android',
        appVersionCode: 22,
      },
    });
    assert.equal(newDeviceReg.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(pushes.length, 1);
  });
});

test('profile photo uploads update active photo and preserve per-user collection in TeleDrive', async () => {
  const teledriveDir = mkdtempSync(join(tmpdir(), 'jengabiz-teledrive-'));
  const samplePng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]);
  const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
  const updatedJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x01, 0xff, 0xd9]);

  try {
    await withService({
      apiKey: 'test-key',
      fromEmail: 'verify@example.com',
      hashSecret: 'test-hash-secret',
      makeOtp: () => '246810',
      sendEmail: async () => {},
      profileUploadsDir: teledriveDir,
    }, async (baseUrl) => {
      const unauthPut = await request(baseUrl, '/email-auth/profile/image', {
        method: 'PUT',
        payload: {
          imageType: 'personal',
          mimeType: 'image/png',
          imageBase64: samplePng.toString('base64'),
        },
      });
      assert.equal(unauthPut.status, 401);

      await post(baseUrl, '/email-auth/request-otp', { email: 'photo@example.com' });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email: 'photo@example.com',
        otp: '246810',
      });
      const registered = await post(baseUrl, '/email-auth/register', {
        email: 'photo@example.com',
        verificationToken: verification.body.verificationToken,
        name: 'Photo Owner',
        shopName: 'Photo Shop',
        phone: '',
        password: 'correct horse battery',
        items: [],
      });
      assert.equal(registered.status, 201);
      const token = registered.body.sessionToken;
      const accountId = registered.body.user.id;

      await post(baseUrl, '/email-auth/request-otp', { email: 'other@example.com' });
      const verificationB = await post(baseUrl, '/email-auth/verify-otp', {
        email: 'other@example.com',
        otp: '246810',
      });
      const registeredB = await post(baseUrl, '/email-auth/register', {
        email: 'other@example.com',
        verificationToken: verificationB.body.verificationToken,
        name: 'Second Owner',
        shopName: 'Second Shop',
        phone: '',
        password: 'correct horse battery',
        items: [],
      });
      assert.equal(registeredB.status, 201);
      const tokenB = registeredB.body.sessionToken;
      const accountIdB = registeredB.body.user.id;

      const badType = await request(baseUrl, '/email-auth/profile/image', {
        method: 'PUT',
        token,
        payload: {
          imageType: 'banner',
          mimeType: 'image/png',
          imageBase64: samplePng.toString('base64'),
        },
      });
      assert.equal(badType.status, 400);

      const badMagic = await request(baseUrl, '/email-auth/profile/image', {
        method: 'PUT',
        token,
        payload: {
          imageType: 'personal',
          mimeType: 'image/jpeg',
          imageBase64: samplePng.toString('base64'),
        },
      });
      assert.equal(badMagic.status, 400);

      const uploadPersonal = await request(baseUrl, '/email-auth/profile/image', {
        method: 'PUT',
        token,
        payload: {
          imageType: 'personal',
          mimeType: 'image/png',
          imageBase64: samplePng.toString('base64'),
        },
      });
      assert.equal(uploadPersonal.status, 200);
      assert.equal(uploadPersonal.body.imageType, 'personal');
      assert.equal(uploadPersonal.body.storage, 'teledrive');
      assert.equal(uploadPersonal.body.collectionCount, 1);

      const userDir = join(teledriveDir, accountId);
      const filesAfterFirst = readdirSync(userDir);
      assert.equal(filesAfterFirst.length, 1);
      const personalFilePath = join(userDir, filesAfterFirst[0]);
      assert.deepEqual(readFileSync(personalFilePath), samplePng);

      // Changing pic updates active profile photo AND keeps the previous upload in this user's collection.
      const uploadShop = await request(baseUrl, '/email-auth/profile/image', {
        method: 'PUT',
        token,
        payload: {
          imageType: 'shop',
          mimeType: 'image/jpeg',
          imageBase64: sampleJpeg.toString('base64'),
        },
      });
      assert.equal(uploadShop.status, 200);
      assert.equal(uploadShop.body.imageType, 'shop');
      assert.equal(uploadShop.body.storage, 'teledrive');
      assert.equal(uploadShop.body.collectionCount, 2);

      // Changing the same type again keeps all 3 in this user's collection.
      const uploadShopAgain = await request(baseUrl, '/email-auth/profile/image', {
        method: 'PUT',
        token,
        payload: {
          imageType: 'shop',
          mimeType: 'image/jpeg',
          imageBase64: updatedJpeg.toString('base64'),
        },
      });
      assert.equal(uploadShopAgain.status, 200);
      assert.equal(uploadShopAgain.body.collectionCount, 3);

      const filesAfterChanges = readdirSync(userDir);
      assert.equal(filesAfterChanges.length, 3);
      assert.equal(existsSync(personalFilePath), true);

      const fetchedActive = await fetch(`${baseUrl}/email-auth/profile/image`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(fetchedActive.status, 200);
      assert.equal(fetchedActive.headers.get('content-type'), 'image/jpeg');
      assert.equal(fetchedActive.headers.get('x-profile-image-type'), 'shop');
      assert.deepEqual(Buffer.from(await fetchedActive.arrayBuffer()), updatedJpeg);

      // Even if local disk active file is moved/deleted by TeleDrive, SQLite retains the blob
      // and re-creates the file on disk on demand!
      const listBefore = await fetch(`${baseUrl}/email-auth/profile/images`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const listBeforeJson = await listBefore.json();
      const activeEntry = listBeforeJson.collection.find((e) => e.isActive);
      assert.ok(activeEntry && activeEntry.storagePath);
      const activeFilePath = join(teledriveDir, activeEntry.storagePath);
      assert.ok(existsSync(activeFilePath));
      unlinkSync(activeFilePath);
      assert.ok(!existsSync(activeFilePath));

      const fetchedFromDb = await fetch(`${baseUrl}/email-auth/profile/image`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(fetchedFromDb.status, 200);
      assert.equal(fetchedFromDb.headers.get('content-type'), 'image/jpeg');
      assert.deepEqual(Buffer.from(await fetchedFromDb.arrayBuffer()), updatedJpeg);
      // Verify active disk file was re-created
      assert.ok(existsSync(activeFilePath));

      const listCollection = await fetch(`${baseUrl}/email-auth/profile/images`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(listCollection.status, 200);
      const listJson = await listCollection.json();
      assert.equal(listJson.collection.length, 3);
      assert.equal(listJson.collection.filter((entry) => entry.isActive).length, 1);

      // Separate account saves into its own isolated TeleDrive collection folder.
      const uploadOther = await request(baseUrl, '/email-auth/profile/image', {
        method: 'PUT',
        token: tokenB,
        payload: {
          imageType: 'personal',
          mimeType: 'image/png',
          imageBase64: samplePng.toString('base64'),
        },
      });
      assert.equal(uploadOther.status, 200);
      assert.equal(uploadOther.body.collectionCount, 1);
      assert.equal(readdirSync(join(teledriveDir, accountIdB)).length, 1);

      // Removing current active photo clears GET /email-auth/profile/image while keeping prior collection entries intact.
      const deleted = await request(baseUrl, '/email-auth/profile/image', {
        method: 'DELETE',
        token,
        payload: {},
      });
      assert.equal(deleted.status, 200);
      assert.equal(deleted.body.removed, true);
      assert.equal(readdirSync(userDir).length, 2);

      const afterDelete = await fetch(`${baseUrl}/email-auth/profile/image`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(afterDelete.status, 404);
    });
  } finally {
    rmSync(teledriveDir, { recursive: true, force: true });
  }
});


test('security camera captures save to account folder in TeleDrive and list captures', async () => {
  const teledriveDir = mkdtempSync(join(tmpdir(), 'jengabiz-teledrive-sec-'));
  const validJpeg = (tag) => Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]),
    Buffer.from(`-camera-capture-${tag}-`),
    Buffer.from([0xff, 0xd9]),
  ]);

  try {
    await withService({
      apiKey: 'test-key',
      fromEmail: 'verify@example.com',
      hashSecret: 'test-hash-secret',
      profileUploadsDir: teledriveDir,
      makeOtp: () => '998877',
      sendEmail: async () => {},
    }, async (baseUrl) => {
      await post(baseUrl, '/email-auth/request-otp', { email: 'security-cam@example.com' });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email: 'security-cam@example.com',
        otp: '998877',
      });
      const registered = await post(baseUrl, '/email-auth/register', {
        email: 'security-cam@example.com',
        verificationToken: verification.body.verificationToken,
        name: 'Cam Owner',
        shopName: 'Cam Shop',
        phone: '',
        password: 'correct horse battery',
        items: [],
      });
      assert.equal(registered.status, 201);
      const token = registered.body.sessionToken;
      const accountId = registered.body.user.id;

      const fakeJpegs = [validJpeg(1), validJpeg(2), validJpeg(3)];

      const uploadBatch = await request(baseUrl, '/email-auth/security/camera-capture', {
        method: 'POST',
        token,
        payload: {
          captures: fakeJpegs.map((data, index) => ({
            mimeType: 'image/jpeg',
            imageBase64: data.toString('base64'),
            seq: index + 1,
            capturedAt: Date.now() + index * 100,
          })),
        },
      });

      assert.equal(uploadBatch.status, 200);
      assert.equal(uploadBatch.body.success, true);
      assert.equal(uploadBatch.body.savedCount, 3);
      assert.equal(uploadBatch.body.captures.length, 3);
      assert.equal(uploadBatch.body.captures[0].storage, 'teledrive');

      const userDir = join(teledriveDir, accountId);
      const savedFiles = readdirSync(userDir).filter((name) => name.startsWith('security-'));
      assert.equal(savedFiles.length, 3);

      const listResponse = await fetch(`${baseUrl}/email-auth/security/captures`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(listResponse.status, 200);
      const listJson = await listResponse.json();
      assert.equal(listJson.success, true);
      assert.equal(listJson.captures.length, 3);
    });
  } finally {
    rmSync(teledriveDir, { recursive: true, force: true });
  }
});

test('stock images sync to TeleDrive stocks folder and clean up when items removed', async () => {
  const teledriveDir = mkdtempSync(join(tmpdir(), 'jengabiz-teledrive-stocks-'));
  const samplePng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]);

  try {
    await withService({
      apiKey: 'test-key',
      fromEmail: 'verify@example.com',
      hashSecret: 'test-hash-secret',
      profileUploadsDir: teledriveDir,
      makeOtp: () => '112233',
      sendEmail: async () => {},
    }, async (baseUrl) => {
      await post(baseUrl, '/email-auth/request-otp', { email: 'stocksync@example.com' });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email: 'stocksync@example.com',
        otp: '112233',
      });
      const registered = await post(baseUrl, '/email-auth/register', {
        email: 'stocksync@example.com',
        verificationToken: verification.body.verificationToken,
        name: 'TeleDrive Sync Shop',
        shopName: 'TeleDrive Shop',
        phone: '',
        password: 'password123',
        items: [{
          id: 'item-laptop',
          name: 'HP EliteBook',
          category: 'Computers',
          price: 45000,
          costPrice: 38000,
          stockRemaining: 5,
          unitsSold: 2,
          sku: 'HP-EB-840',
          imageUrl: '',
          reorderLevel: 2,
        }],
      });
      assert.equal(registered.status, 201);
      const token = registered.body.sessionToken;
      const accountId = registered.body.user.id;

      // Upload stock image
      const upload = await request(baseUrl, '/email-auth/stock/images/item-laptop', {
        method: 'PUT',
        token,
        payload: {
          mimeType: 'image/png',
          imageBase64: samplePng.toString('base64'),
        },
      });
      assert.equal(upload.status, 200);
      assert.equal(upload.body.imageUrl, 'stock-image:item-laptop');

      // Check TeleDrive stocks folder on disk
      const userStocksDir = join(teledriveDir, accountId, 'stocks');
      assert.ok(existsSync(userStocksDir), 'stocks directory should exist');
      const files = readdirSync(userStocksDir);
      assert.equal(files.length, 1);
      assert.ok(files[0].startsWith('hp-elitebook-item-laptop'));
      assert.ok(files[0].endsWith('.png'));

      const diskFilePath = join(userStocksDir, files[0]);
      assert.deepEqual(readFileSync(diskFilePath), samplePng);

      // Verify deletion from disk and re-creation from DB blob on fetch
      unlinkSync(diskFilePath);
      assert.ok(!existsSync(diskFilePath));

      const fetchedImage = await fetch(`${baseUrl}/email-auth/stock/images/item-laptop`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(fetchedImage.status, 200);
      assert.deepEqual(Buffer.from(await fetchedImage.arrayBuffer()), samplePng);
      assert.ok(existsSync(diskFilePath), 'disk file should be recreated on demand');

      // Update stock items removing the image reference cleans up disk file
      const updateItems = await request(baseUrl, '/email-auth/stock/items', {
        method: 'PUT',
        token,
        payload: {
          items: [{
            id: 'item-laptop',
            name: 'HP EliteBook',
            category: 'Computers',
            price: 45000,
            costPrice: 38000,
            stockRemaining: 5,
            unitsSold: 2,
            sku: 'HP-EB-840',
            imageUrl: '',
            reorderLevel: 2,
          }],
        },
      });
      assert.equal(updateItems.status, 200);
      assert.ok(!existsSync(diskFilePath), 'disk file should be unlinked when image reference is removed');
    });
  } finally {
    rmSync(teledriveDir, { recursive: true, force: true });
  }
});

test('SQLite at rest encrypts account PII, stock items, and blobs while enforcing HMAC sync signatures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jengabiz-hardening-'));
  const dbPath = join(dir, 'vault.sqlite');
  const db = new DatabaseSync(dbPath);
  const encKey = randomBytes(32).toString('hex');
  const hashKey = randomBytes(32).toString('hex');
  let clock = 1_700_000_000_000;
  try {
    await withService({
      database: db,
      dbEncryptionKey: encKey,
      phoneEncryptionKey: encKey,
      phoneHashKey: hashKey,
      apiKey: 'test-key',
      fromEmail: 'verify@example.com',
      hashSecret: 'test-hash-secret',
      now: () => clock,
      makeOtp: () => '246810',
      sendEmail: async () => {},
    }, async (baseUrl) => {
      await post(baseUrl, '/email-auth/request-otp', { email: 'vault@example.com' });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email: 'vault@example.com',
        otp: '246810',
      });
      const registered = await post(baseUrl, '/email-auth/register', {
        email: 'vault@example.com',
        verificationToken: verification.body.verificationToken,
        name: 'Secret Owner Name',
        shopName: 'Secret Hardware Store',
        phone: '+254712345678',
        county: 'Nakuru',
        password: 'correct horse battery',
        items: [{
          id: 'item-secret',
          name: 'Secret Cement Bag',
          category: 'Building',
          price: 850,
          costPrice: 720,
          stockRemaining: 40,
          unitsSold: 12,
          sku: 'CEM-42',
          imageUrl: '',
          reorderLevel: 5,
        }],
      });
      assert.equal(registered.status, 201);
      const token = registered.body.sessionToken;
      const syncKey = registered.body.syncSigningKey;
      assert.equal(typeof syncKey, 'string');
      assert.ok(syncKey.length >= 32);

      const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6]);
      const imgPayload = { mimeType: 'image/png', imageBase64: png.toString('base64') };
      const imgPut = await request(baseUrl, '/email-auth/stock/images/item-secret', {
        method: 'PUT',
        token,
        syncKey: null,
        headers: signSyncRequest({
          method: 'PUT',
          path: '/email-auth/stock/images/item-secret',
          bodyText: JSON.stringify(imgPayload),
          signingKey: syncKey,
          timestampMs: clock,
          nonce: 'img-nonce-1',
        }),
        payload: imgPayload,
      });
      assert.equal(imgPut.status, 200);

      // Verify raw SQLite columns are redacted and encrypted at rest
      const rawAccount = db.prepare('SELECT name, shop_name, county, phone, name_ciphertext, shop_name_ciphertext, county_ciphertext FROM accounts WHERE email = ?')
        .get('vault@example.com');
      assert.equal(rawAccount.name, '[encrypted]');
      assert.equal(rawAccount.shop_name, '[encrypted]');
      assert.equal(rawAccount.county, '');
      assert.equal(rawAccount.phone, '');
      assert.ok(rawAccount.name_ciphertext.startsWith('v1:'));
      assert.ok(rawAccount.shop_name_ciphertext.startsWith('v1:'));
      assert.ok(rawAccount.county_ciphertext.startsWith('v1:'));

      const rawStock = db.prepare('SELECT name, category, price, stock_remaining, sku, payload_ciphertext FROM stock_items WHERE id = ?')
        .get('item-secret');
      assert.equal(rawStock.name, '[encrypted]');
      assert.equal(rawStock.category, 'encrypted');
      assert.equal(rawStock.price, 0);
      assert.equal(rawStock.stock_remaining, 0);
      assert.equal(rawStock.sku, '');
      assert.ok(rawStock.payload_ciphertext.startsWith('v1:'));

      const rawBlob = db.prepare('SELECT image_data FROM stock_images WHERE item_id = ?')
        .get('item-secret');
      assert.equal(Buffer.from(rawBlob.image_data).subarray(0, 6).toString('ascii'), 'JBENC1');

      // Missing signature is rejected with 403
      const unsigned = await request(baseUrl, '/email-auth/stock/items', {
        method: 'PUT',
        token,
        syncKey: null,
        payload: { items: [] },
      });
      assert.equal(unsigned.status, 403);
      assert.equal(unsigned.body.code, 'INVALID_SYNC_SIGNATURE');

      // Tampered payload with mismatched signature is rejected with 403
      const signedHeaders = signSyncRequest({
        method: 'PUT',
        path: '/email-auth/stock/items',
        bodyText: JSON.stringify({ items: [] }),
        signingKey: syncKey,
        timestampMs: clock,
        nonce: 'fixed-nonce-1',
      });
      const tampered = await request(baseUrl, '/email-auth/stock/items', {
        method: 'PUT',
        token,
        syncKey: null,
        headers: signedHeaders,
        payload: { items: [{ id: 'item-secret', name: 'Tampered', category: 'Building', price: 1, costPrice: 1, stockRemaining: 1, unitsSold: 0, sku: '', imageUrl: '', reorderLevel: 0 }] },
      });
      assert.equal(tampered.status, 403);

      // Stale timestamp (> 5 min) is rejected with 403
      const stale = await request(baseUrl, '/email-auth/stock/items', {
        method: 'PUT',
        token,
        syncKey: null,
        headers: signSyncRequest({
          method: 'PUT',
          path: '/email-auth/stock/items',
          bodyText: JSON.stringify({ items: [] }),
          signingKey: syncKey,
          timestampMs: clock - 10 * 60 * 1000,
          nonce: 'stale-nonce',
        }),
        payload: { items: [] },
      });
      assert.equal(stale.status, 403);

      // Valid signed request succeeds, and replaying the exact nonce is rejected with 403
      const validBody = {
        items: [{
          id: 'item-secret',
          name: 'Secret Cement Bag',
          category: 'Building',
          price: 900,
          costPrice: 720,
          stockRemaining: 35,
          unitsSold: 17,
          sku: 'CEM-42',
          imageUrl: 'stock-image:item-secret',
          reorderLevel: 5,
        }],
      };
      const replayHeaders = signSyncRequest({
        method: 'PUT',
        path: '/email-auth/stock/items',
        bodyText: JSON.stringify(validBody),
        signingKey: syncKey,
        timestampMs: clock,
        nonce: 'unique-nonce-42',
      });
      const firstSync = await request(baseUrl, '/email-auth/stock/items', {
        method: 'PUT',
        token,
        syncKey: null,
        headers: replayHeaders,
        payload: validBody,
      });
      assert.equal(firstSync.status, 200);
      assert.equal(firstSync.body.savedCount, 1);

      const replayedSync = await request(baseUrl, '/email-auth/stock/items', {
        method: 'PUT',
        token,
        syncKey: null,
        headers: replayHeaders,
        payload: validBody,
      });
      assert.equal(replayedSync.status, 403);
      assert.equal(replayedSync.body.code, 'INVALID_SYNC_SIGNATURE');

      const fetchedImage = await fetch(`${baseUrl}/email-auth/stock/images/item-secret`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(fetchedImage.status, 200);
      assert.deepEqual(Buffer.from(await fetchedImage.arrayBuffer()), png);
    });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admin overview filters accounts, stock, referrals, and chart buckets by date range', async () => {
  const adminSalt = randomBytes(16).toString('hex');
  const adminPassword = 'admin-secret-password';
  const adminHash = scryptSync(adminPassword, Buffer.from(adminSalt, 'hex'), 64, {
    N: 16384, r: 8, p: 1,
  }).toString('hex');
  const dayMs = 24 * 60 * 60 * 1000;
  let clock = Date.parse('2026-12-06T10:00:00.000Z') - 40 * dayMs;

  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    adminEmail: 'admin@mftechnologies.org',
    adminPasswordSalt: adminSalt,
    adminPasswordHash: adminHash,
    now: () => clock,
    makeOtp: () => '246810',
    sendEmail: async () => {},
  }, async (baseUrl) => {
    async function registerAt(email, shopName, items) {
      await post(baseUrl, '/email-auth/request-otp', { email });
      const verification = await post(baseUrl, '/email-auth/verify-otp', {
        email,
        otp: '246810',
      });
      return post(baseUrl, '/email-auth/register', {
        email,
        verificationToken: verification.body.verificationToken,
        name: shopName,
        shopName,
        phone: '',
        password: 'correct horse battery',
        items,
      });
    }

    // 40 days ago: old shop
    const oldAcc = await registerAt('oldshop@example.com', 'Old Shop', [{
      id: 'old-1', name: 'Old Rice', category: 'Food', price: 100, costPrice: 70,
      stockRemaining: 10, unitsSold: 5, sku: 'OLD-1', imageUrl: '', reorderLevel: 2,
    }]);
    assert.equal(oldAcc.status, 201);

    // 2 days ago: recent shop
    clock = Date.parse('2026-12-06T10:00:00.000Z') - 2 * dayMs;
    const recentAcc = await registerAt('recentshop@example.com', 'Recent Shop', [{
      id: 'rec-1', name: 'Recent Flour', category: 'Food', price: 200, costPrice: 150,
      stockRemaining: 3, unitsSold: 8, sku: 'REC-1', imageUrl: '', reorderLevel: 5,
    }]);
    assert.equal(recentAcc.status, 201);

    // Today
    clock = Date.parse('2026-12-06T10:00:00.000Z');
    const adminLogin = await post(baseUrl, '/email-auth/admin/login', {
      email: 'admin@mftechnologies.org',
      password: adminPassword,
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.body.sessionToken;

    const sevenDay = await request(baseUrl, '/email-auth/admin/overview?range=7d', {
      token: adminToken,
    });
    assert.equal(sevenDay.status, 200);
    assert.equal(sevenDay.body.period.range, '7d');
    assert.equal(sevenDay.body.period.granularity, 'day');
    assert.equal(sevenDay.body.signups.length, 7);
    assert.equal(sevenDay.body.totals.shops, 1);
    assert.equal(sevenDay.body.totals.products, 1);
    assert.equal(sevenDay.body.totals.unitsSold, 8);
    assert.equal(sevenDay.body.allTimeTotals.shops, 2);
    assert.equal(sevenDay.body.allTimeTotals.products, 2);
    assert.equal(sevenDay.body.recentShops.length, 1);
    assert.equal(sevenDay.body.recentShops[0].shopName, 'Recent Shop');

    const todayOverview = await request(baseUrl, '/email-auth/admin/overview?range=today', {
      token: adminToken,
    });
    assert.equal(todayOverview.status, 200);
    assert.equal(todayOverview.body.period.granularity, 'hour');
    assert.equal(todayOverview.body.signups.length, 6);
    assert.equal(todayOverview.body.totals.shops, 0);

    const customOldOnly = await request(
      baseUrl,
      '/email-auth/admin/overview?range=custom&from=2026-10-20&to=2026-11-10',
      { token: adminToken },
    );
    assert.equal(customOldOnly.status, 200);
    assert.equal(customOldOnly.body.period.range, 'custom');
    assert.equal(customOldOnly.body.totals.shops, 1);
    assert.equal(customOldOnly.body.recentShops[0].shopName, 'Old Shop');

    const allTime = await request(baseUrl, '/email-auth/admin/overview?range=all', {
      token: adminToken,
    });
    assert.equal(allTime.status, 200);
    assert.equal(allTime.body.totals.shops, 2);
    assert.equal(allTime.body.totals.products, 2);
  });
});

test('marketing preference syncs, and admin dashboard receives full phones and referral follow-up details', async () => {
  const adminSalt = randomBytes(16).toString('hex');
  const adminPassword = 'admin-password-1234';
  const adminHash = scryptSync(adminPassword, Buffer.from(adminSalt, 'hex'), 64, {
    N: 16384, r: 8, p: 1,
  }).toString('hex');
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    adminEmail: 'admin@mftechnologies.org',
    adminPasswordSalt: adminSalt,
    adminPasswordHash: adminHash,
    makeOtp: () => '334455',
    sendEmail: async () => {},
  }, async (baseUrl) => {
    const registerUser = async ({ email, name, shopName, phone, county = '', referralCode = '', marketingOptIn = true }) => {
      await post(baseUrl, '/email-auth/request-otp', { email });
      const verify = await post(baseUrl, '/email-auth/verify-otp', { email, otp: '334455' });
      return post(baseUrl, '/email-auth/register', {
        email,
        verificationToken: verify.body.verificationToken,
        name,
        shopName,
        phone,
        county,
        referralCode,
        marketingOptIn,
        cookiesAccepted: true,
        password: 'password123',
        items: [],
      });
    };

    const inviter = await registerUser({
      email: 'inviter@example.com',
      name: 'Grace Inviter',
      shopName: 'Grace Hardware',
      phone: '+254712346332',
      county: 'Nakuru',
      marketingOptIn: false,
    });
    assert.equal(inviter.status, 201);
    assert.equal(inviter.body.user.marketingOptIn, false);
    assert.ok(inviter.body.user.cookiesAcceptedAt);

    // Toggle marketing preference on via signed PUT /email-auth/profile/preferences
    const updatedPref = await request(baseUrl, '/email-auth/profile/preferences', {
      method: 'PUT',
      token: inviter.body.sessionToken,
      payload: { marketingOptIn: true },
    });
    assert.equal(updatedPref.status, 200);
    assert.equal(updatedPref.body.user.marketingOptIn, true);

    const referred = await registerUser({
      email: 'referred@example.com',
      name: 'Peter New',
      shopName: 'Peter Store',
      phone: '+254799880655',
      county: 'Nairobi',
      referralCode: inviter.body.user.referralCode,
      marketingOptIn: true,
    });
    assert.equal(referred.status, 201);

    const adminLogin = await post(baseUrl, '/email-auth/admin/login', {
      email: 'admin@mftechnologies.org',
      password: 'admin-password-1234',
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.body.sessionToken;

    const usersResp = await request(baseUrl, '/email-auth/admin/users', { token: adminToken });
    assert.equal(usersResp.status, 200);
    const inviterRow = usersResp.body.items.find((u) => u.email === 'inviter@example.com');
    const referredRow = usersResp.body.items.find((u) => u.email === 'referred@example.com');
    assert.equal(inviterRow.phone, '+254712346332');
    assert.equal(inviterRow.referralCount, 1);
    assert.equal(inviterRow.referralPoints, 75);
    assert.equal(inviterRow.marketingOptIn, true);
    assert.equal(referredRow.phone, '+254799880655');
    assert.equal(referredRow.referredBy?.shopName, 'Grace Hardware');

    // Searching by partial phone digits finds matching customer
    const phoneSearch = await request(baseUrl, '/email-auth/admin/users?q=6332', { token: adminToken });
    assert.equal(phoneSearch.status, 200);
    assert.equal(phoneSearch.body.items.length, 1);
    assert.equal(phoneSearch.body.items[0].email, 'inviter@example.com');

    const refResp = await request(baseUrl, '/email-auth/admin/referrals', { token: adminToken });
    assert.equal(refResp.status, 200);
    assert.equal(refResp.body.referrals.length, 1);
    assert.equal(refResp.body.referrals[0].referrerPhone, '+254712346332');
    assert.equal(refResp.body.referrals[0].referredPhone, '+254799880655');
    assert.equal(refResp.body.referrals[0].referrerCounty, 'Nakuru');
    assert.equal(refResp.body.referrals[0].referredCounty, 'Nairobi');
    assert.equal(refResp.body.referrals[0].referrerCode, inviter.body.user.referralCode);
  });
});

test('install tracking preserves UNREGISTERED uninstall signals and supports live admin FCM check', async () => {
  const adminSalt = randomBytes(16).toString('hex');
  const adminPassword = 'admin-install-password';
  const adminHash = scryptSync(adminPassword, Buffer.from(adminSalt, 'hex'), 64, {
    N: 16384, r: 8, p: 1,
  }).toString('hex');
  const tokenState = new Map([
    ['fcm-active-token', 'installed'],
    ['fcm-removed-token', 'uninstalled'],
  ]);
  await withService({
    apiKey: 'test-key',
    fromEmail: 'verify@example.com',
    hashSecret: 'test-hash-secret',
    adminEmail: 'admin@mftechnologies.org',
    adminPasswordSalt: adminSalt,
    adminPasswordHash: adminHash,
    makeOtp: () => '778899',
    sendEmail: async () => {},
    probeDeviceInstall: async (deviceToken) => tokenState.get(deviceToken) || 'error',
  }, async (baseUrl) => {
    const createAccount = async (email, shopName, fcmToken, appVersionCode) => {
      await post(baseUrl, '/email-auth/request-otp', { email });
      const verify = await post(baseUrl, '/email-auth/verify-otp', { email, otp: '778899' });
      const reg = await post(baseUrl, '/email-auth/register', {
        email,
        verificationToken: verify.body.verificationToken,
        name: shopName,
        shopName,
        phone: '+254700000111',
        password: 'password123',
        items: [],
      });
      await request(baseUrl, '/email-auth/notifications/device', {
        method: 'POST',
        token: reg.body.sessionToken,
        payload: { deviceToken: fcmToken, platform: 'android', appVersionCode },
      });
      await request(baseUrl, '/email-auth/me', {
        token: reg.body.sessionToken,
        headers: { 'x-app-version-code': String(appVersionCode) },
      });
      return reg;
    };

    await createAccount('installed@example.com', 'Active Shop', 'fcm-active-token', 46);
    await createAccount('removed@example.com', 'Removed Shop', 'fcm-removed-token', 42);

    const adminLogin = await post(baseUrl, '/email-auth/admin/login', {
      email: 'admin@mftechnologies.org',
      password: adminPassword,
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.body.sessionToken;

    const probeResp = await request(baseUrl, '/email-auth/admin/check-installs', {
      method: 'POST',
      token: adminToken,
      payload: {},
    });
    assert.equal(probeResp.status, 200);
    assert.equal(probeResp.body.checked, 2);
    assert.equal(probeResp.body.installed, 1);
    assert.equal(probeResp.body.uninstalled, 1);

    const usersResp = await request(baseUrl, '/email-auth/admin/users', { token: adminToken });
    const activeUser = usersResp.body.items.find((u) => u.email === 'installed@example.com');
    const removedUser = usersResp.body.items.find((u) => u.email === 'removed@example.com');
    assert.equal(activeUser.installStatus, 'installed');
    assert.equal(activeUser.appVersionCode, 46);
    assert.ok(activeUser.lastSeenAt);
    assert.equal(removedUser.installStatus, 'uninstalled');
    assert.ok(removedUser.uninstalledAt);
  });
});

test('stock images recover from TeleDrive files and image/jpg uploads succeed', async () => {
  const uploadsDir = mkdtempSync(join(tmpdir(), 'jengabiz-teledrive-recover-'));
  const database = new DatabaseSync(':memory:');
  const jpegBytes = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ]);
  try {
    await withService({
      apiKey: 'test-key',
      fromEmail: 'verify@example.com',
      hashSecret: 'test-hash-secret',
      profileUploadsDir: uploadsDir,
      database,
      makeOtp: () => '445566',
      sendEmail: async () => {},
    }, async (baseUrl) => {
      await post(baseUrl, '/email-auth/request-otp', { email: 'merchant-img@example.com' });
      const verify = await post(baseUrl, '/email-auth/verify-otp', {
        email: 'merchant-img@example.com',
        otp: '445566',
      });
      const reg = await post(baseUrl, '/email-auth/register', {
        email: 'merchant-img@example.com',
        verificationToken: verify.body.verificationToken,
        name: 'Musa Test',
        shopName: 'Musa Shop',
        phone: '+254700000123',
        password: 'password123',
        items: [{
          id: 'item_teledrive_1',
          name: 'HP EliteBook',
          category: 'Electronics',
          price: 45000,
          costPrice: 32000,
          stockRemaining: 5,
          unitsSold: 2,
          sku: 'HP-1',
          imageUrl: '',
          reorderLevel: 2,
        }],
      });
      assert.equal(reg.status, 201);
      const token = reg.body.sessionToken;
      const accountId = reg.body.user.id;

      // Upload JPEG bytes using image/jpg alias
      const upload = await request(baseUrl, '/email-auth/stock/images/item_teledrive_1', {
        method: 'PUT',
        token,
        payload: {
          mimeType: 'image/jpg',
          imageBase64: jpegBytes.toString('base64'),
        },
      });
      assert.equal(upload.status, 200);
      assert.equal(upload.body.imageUrl, 'stock-image:item_teledrive_1');

      // Delete DB stock_images row and simulate missing imageUrl on stock_items while TeleDrive still holds file
      database.prepare('DELETE FROM stock_images WHERE account_id = ?').run(accountId);
      const itemsResp = await request(baseUrl, '/email-auth/stock/items', { token });
      assert.equal(itemsResp.status, 200);
      assert.equal(itemsResp.body.items[0].imageUrl, 'stock-image:item_teledrive_1');

      // Fetch image endpoint recovers directly from TeleDrive and serves JPEG
      const res = await fetch(`${baseUrl}/email-auth/stock/images/item_teledrive_1`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/jpeg');
      const fetchedBytes = Buffer.from(await res.arrayBuffer());
      assert.deepEqual(fetchedBytes, jpegBytes);
    });
  } finally {
    database.close();
    rmSync(uploadsDir, { recursive: true, force: true });
  }
});

test('extended admin APIs serve shops, devices, media, security, messaging campaigns, and system health', async () => {
  const uploadsDir = mkdtempSync(join(tmpdir(), 'jengabiz-admin-ops-'));
  const database = new DatabaseSync(':memory:');
  const adminSalt = randomBytes(16).toString('hex');
  const adminPassword = 'admin-ops-password-123';
  const adminHash = scryptSync(adminPassword, Buffer.from(adminSalt, 'hex'), 64, {
    N: 16384, r: 8, p: 1,
  }).toString('hex');
  const jpegBytes = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ]);
  const pushedMessages = [];
  const broadcastEmails = [];
  try {
    await withService({
      apiKey: 'test-key',
      fromEmail: 'hello@mftechnologies.org',
      hashSecret: 'test-hash-secret',
      profileUploadsDir: uploadsDir,
      database,
      adminEmail: 'ops@mftechnologies.org',
      adminPasswordSalt: adminSalt,
      adminPasswordHash: adminHash,
      makeOtp: () => '991122',
      sendEmail: async () => {},
      sendBroadcastEmail: async (payload) => { broadcastEmails.push(payload); },
      sendPush: async (tok, msg) => {
        pushedMessages.push({ tok, msg });
        return true;
      },
      probeDeviceInstall: async (tok) => (tok === 'tok-removed' ? 'uninstalled' : 'installed'),
      getLatestRelease: async () => ({
        versionCode: 49,
        versionName: '1.1.38',
        apkUrl: 'https://jengabiz.mftechnologies.org/downloads/v1.1.38/JengaBiz-1.1.38.apk',
        sha256: 'a'.repeat(64),
        releasedAt: '2026-12-06',
      }),
    }, async (baseUrl) => {
      const regUser = async (email, shopName, county, marketingOptIn) => {
        await post(baseUrl, '/email-auth/request-otp', { email });
        const verify = await post(baseUrl, '/email-auth/verify-otp', { email, otp: '991122' });
        const reg = await post(baseUrl, '/email-auth/register', {
          email,
          verificationToken: verify.body.verificationToken,
          name: `${shopName} Owner`,
          shopName,
          phone: '+254712000999',
          country: 'Kenya',
          county,
          marketingOptIn,
          password: 'password123',
          items: [{
            id: `prod_${shopName.toLowerCase().replace(/\s+/g, '_')}`,
            name: 'SSD 512GB',
            category: 'Storage',
            price: 6500,
            costPrice: 4500,
            stockRemaining: 4,
            unitsSold: 9,
            sku: 'SSD-512',
            imageUrl: '',
            reorderLevel: 5,
          }],
        });
        assert.equal(reg.status, 201);
        return reg.body;
      };

      const nairobiMerchant = await regUser('nairobi@example.com', 'Rift Tech', 'Nairobi', true);
      const nakuruMerchant = await regUser('nakuru@example.com', 'Rift OptOut', 'Nakuru', false);

      await request(baseUrl, '/email-auth/stock/images/prod_rift_tech', {
        method: 'PUT',
        token: nairobiMerchant.sessionToken,
        payload: { mimeType: 'image/jpeg', imageBase64: jpegBytes.toString('base64') },
      });
      await request(baseUrl, '/email-auth/security/camera-capture', {
        method: 'POST',
        token: nairobiMerchant.sessionToken,
        payload: { mimeType: 'image/jpeg', imageBase64: jpegBytes.toString('base64'), seq: 1 },
      });
      await request(baseUrl, '/email-auth/notifications/device', {
        method: 'POST',
        token: nairobiMerchant.sessionToken,
        payload: { deviceToken: 'tok-outdated', platform: 'android', appVersionCode: 47 },
      });
      await request(baseUrl, '/email-auth/notifications/device', {
        method: 'POST',
        token: nakuruMerchant.sessionToken,
        payload: { deviceToken: 'tok-removed', platform: 'android', appVersionCode: 48 },
      });

      const unauth = await request(baseUrl, '/email-auth/admin/shops');
      assert.equal(unauth.status, 401);

      const adminLogin = await post(baseUrl, '/email-auth/admin/login', {
        email: 'ops@mftechnologies.org',
        password: adminPassword,
      });
      assert.equal(adminLogin.status, 200);
      const adminToken = adminLogin.body.sessionToken;

      const checkResp = await request(baseUrl, '/email-auth/admin/check-installs', {
        method: 'POST',
        token: adminToken,
        payload: {},
      });
      assert.equal(checkResp.status, 200);

      // 1. Shops & counties
      const shopsResp = await request(baseUrl, '/email-auth/admin/shops?county=Nairobi', { token: adminToken });
      assert.equal(shopsResp.status, 200);
      assert.equal(shopsResp.body.items.length, 1);
      assert.equal(shopsResp.body.items[0].shopName, 'Rift Tech');
      assert.equal(shopsResp.body.summary.countiesActive, 2);

      // 2. Devices & push update
      const devResp = await request(baseUrl, '/email-auth/admin/devices', { token: adminToken });
      assert.equal(devResp.status, 200);
      assert.equal(devResp.body.summary.installedCount, 1);
      assert.equal(devResp.body.summary.uninstalledCount, 1);
      assert.equal(devResp.body.summary.outdatedCount, 1);
      assert.ok(devResp.body.items.every((d) => !('token' in d)));

      pushedMessages.length = 0;
      const pushUpdate = await request(baseUrl, '/email-auth/admin/devices/push-update', {
        method: 'POST',
        token: adminToken,
        payload: {},
      });
      assert.equal(pushUpdate.status, 200);
      assert.equal(pushUpdate.body.sent, 1);
      assert.equal(pushedMessages.length, 1);
      assert.equal(pushedMessages[0].tok, 'tok-outdated');

      // 3. Media & TeleDrive preview
      const mediaMissing = await request(baseUrl, '/email-auth/admin/media?filter=missing', { token: adminToken });
      assert.equal(mediaMissing.status, 200);
      assert.equal(mediaMissing.body.summary.withPhotos, 1);
      assert.equal(mediaMissing.body.summary.missingPhotos, 1);
      assert.equal(mediaMissing.body.items[0].shopName, 'Rift OptOut');

      const previewRes = await fetch(
        `${baseUrl}/email-auth/admin/media/stock/${encodeURIComponent(nairobiMerchant.user.id)}/prod_rift_tech`,
        { headers: { authorization: `Bearer ${adminToken}` } },
      );
      assert.equal(previewRes.status, 200);
      assert.deepEqual(Buffer.from(await previewRes.arrayBuffer()), jpegBytes);

      // 4. Security, capture preview, and session revocation
      const secResp = await request(baseUrl, '/email-auth/admin/security', { token: adminToken });
      assert.equal(secResp.status, 200);
      assert.equal(secResp.body.summary.totalCaptures, 1);
      assert.equal(secResp.body.summary.activeCustomerSessions, 2);
      const captureId = secResp.body.captures[0].id;
      const capPreview = await fetch(
        `${baseUrl}/email-auth/admin/media/security/${encodeURIComponent(nairobiMerchant.user.id)}/${encodeURIComponent(captureId)}`,
        { headers: { authorization: `Bearer ${adminToken}` } },
      );
      assert.equal(capPreview.status, 200);
      assert.deepEqual(Buffer.from(await capPreview.arrayBuffer()), jpegBytes);

      const revoke = await request(baseUrl, `/email-auth/admin/users/${encodeURIComponent(nakuruMerchant.user.id)}/revoke-sessions`, {
        method: 'POST',
        token: adminToken,
        payload: {},
      });
      assert.equal(revoke.status, 200);
      assert.equal(revoke.body.revoked, 1);

      // 5. Messaging campaigns respect marketing opt-in
      const msgSummary = await request(baseUrl, '/email-auth/admin/messaging', { token: adminToken });
      assert.equal(msgSummary.status, 200);
      assert.equal(msgSummary.body.optedInAccounts, 1);
      assert.equal(msgSummary.body.optedOutAccounts, 1);

      const emailBroadcast = await request(baseUrl, '/email-auth/admin/messaging/broadcast', {
        method: 'POST',
        token: adminToken,
        payload: { channel: 'email', segment: 'opted_in', subject: 'Sync your stock', message: 'Photos ready!' },
      });
      assert.equal(emailBroadcast.status, 200);
      assert.equal(emailBroadcast.body.sent, 1);
      assert.equal(broadcastEmails.length, 1);
      assert.equal(broadcastEmails[0].to, 'nairobi@example.com');

      // 6. System & releases
      const sysResp = await request(baseUrl, '/email-auth/admin/system', { token: adminToken });
      assert.equal(sysResp.status, 200);
      assert.equal(sysResp.body.release.versionName, '1.1.38');
      assert.equal(sysResp.body.tables.accounts, 2);
      assert.equal(sysResp.body.integrations.emailConfigured, true);
    });
  } finally {
    database.close();
    rmSync(uploadsDir, { recursive: true, force: true });
  }
});



