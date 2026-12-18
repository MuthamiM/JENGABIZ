import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { hmacHex, safeEqualHex, sha256Hex } from './crypto.mjs';
import {
  buildCampaignEmail,
  buildOtpEmail,
  isFcmUnregisteredError,
  parseFirebaseServiceAccount,
  probeFirebaseDevice,
  sendFirebasePush,
  sendResendMessage,
} from './email_fcm.mjs';
import { createCloudflareStore, detectImageMimeType, normalizeKenyanCounty, validateStockItems } from './store.mjs';

const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_SENDS_PER_HOUR = 5;
const MAX_VERIFY_ATTEMPTS = 5;
const MAX_SENDS_PER_IP_PER_HOUR = 20;
const MAX_BODY_BYTES = 8192;
const MAX_STOCK_BODY_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BODY_BYTES = 1400 * 1024;
const MAX_IMAGE_BYTES = 1024 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 10;
const AUTH_ACTION_WINDOW_MS = 15 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS_PER_IP = 30;
const MAX_AUTH_MUTATIONS_PER_IP = 15;
const SUPPORT_REQUEST_WINDOW_MS = 15 * 60 * 1000;
const MAX_SUPPORT_REQUESTS_PER_IP = 10;
const SUPPORT_TICKET_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_SUPPORT_TICKETS_PER_ACCOUNT = 3;
const SYNC_SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000;
const SYNC_NONCE_TTL_MS = 10 * 60 * 1000;

const ADMIN_LOGIN_PATH = '/email-auth/admin/login';
const ADMIN_ME_PATH = '/email-auth/admin/me';
const ADMIN_LOGOUT_PATH = '/email-auth/admin/logout';
const ADMIN_CHECK_INSTALLS_PATHS = new Set(['/email-auth/admin/check-installs', '/email-auth/admin/devices/check-installs']);
const ADMIN_PUSH_UPDATE_PATH = '/email-auth/admin/devices/push-update';
const ADMIN_BROADCAST_PATHS = new Set(['/email-auth/admin/messaging/broadcast', '/email-auth/admin/messaging/send']);

const ADMIN_READ_PATHS = new Set([
  '/email-auth/admin/overview',
  '/email-auth/admin/shops',
  '/email-auth/admin/users',
  '/email-auth/admin/inventory',
  '/email-auth/admin/referrals',
  '/email-auth/admin/devices',
  '/email-auth/admin/media',
  '/email-auth/admin/security',
  '/email-auth/admin/messaging',
  '/email-auth/admin/system',
  '/email-auth/admin/admins',
  '/email-auth/admin/export',
]);

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function binaryImageResponse(stored, cacheControl = 'private, no-store', extraHeaders = {}) {
  return new Response(stored.imageData, {
    status: 200,
    headers: {
      'content-type': stored.mimeType,
      'content-length': String(stored.imageData.byteLength),
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function safeHeaderAscii(value, fallback = '') {
  const clean = String(value ?? fallback).replace(/[^\x20-\x7E]+/g, ' ').trim();
  return clean || fallback;
}

async function notifyAdminPhone(env, { title, body, tags = 'bell', priority = 'default', click = '' } = {}) {
  const webhookUrl = String(env?.ADMIN_NOTIFY_URL || '').trim();
  if (!webhookUrl) return false;
  try {
    const headers = {
      'Title': safeHeaderAscii(title, 'JengaBiz Alert').slice(0, 120),
      'Priority': priority,
      'Tags': safeHeaderAscii(tags, 'bell').slice(0, 64),
    };
    if (click) headers['Click'] = safeHeaderAscii(click);
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body: String(body ?? '').slice(0, 1500),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim().toLowerCase();
  if (!cleaned || cleaned.length > 254) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned) ? cleaned : '';
}

function requestIp(request) {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim().slice(0, 64);
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim().slice(0, 64);
  return 'unknown';
}

async function readTextLimited(request, maxBytes) {
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw Object.assign(new Error('Payload too large.'), { statusCode: 413 });
  }
  return new TextDecoder().decode(buf);
}

function parseJsonSafe(rawText) {
  if (!rawText) return {};
  try {
    const parsed = JSON.parse(rawText);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function parseUploadedImage(payload) {
  const rawBase64 = typeof payload?.imageBase64 === 'string' ? payload.imageBase64.trim() : '';
  if (!rawBase64 || rawBase64.length > MAX_IMAGE_BODY_BYTES) return null;
  const decoded = Buffer.from(rawBase64, 'base64');
  if (decoded.length === 0 || decoded.length > MAX_IMAGE_BYTES) return null;
  const mimeType = detectImageMimeType(decoded);
  if (!mimeType) return null;
  return { mimeType, imageData: decoded };
}

function toCsv(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return '';
  const headers = [...new Set(list.flatMap((row) => Object.keys(row || {})))];
  const escape = (val) => {
    const s = val == null ? '' : String(val);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [
    headers.map(escape).join(','),
    ...list.map((row) => headers.map((k) => escape(row?.[k])).join(',')),
  ].join('\r\n');
}

function validateProfile(payload) {
  const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
  const shopName = typeof payload?.shopName === 'string' ? payload.shopName.trim() : '';
  const phone = typeof payload?.phone === 'string' ? payload.phone.trim() : '';
  const county = normalizeKenyanCounty(payload?.county);
  const referralCode = typeof payload?.referralCode === 'string' ? payload.referralCode.trim().toUpperCase().slice(0, 24) : '';
  const marketingOptIn = typeof payload?.marketingOptIn === 'boolean' ? payload.marketingOptIn : true;
  const cookiesAccepted = typeof payload?.cookiesAccepted === 'boolean' ? payload.cookiesAccepted : true;
  const password = typeof payload?.password === 'string' ? payload.password : '';
  const items = validateStockItems(payload?.items ?? []);
  if (!items) return null;
  if (!name || name.length > 100 || !shopName || shopName.length > 120) return null;
  if (phone.length > 30 || password.length < 8 || Buffer.byteLength(password) > 1024) return null;
  return { name, shopName, phone, county, referralCode, marketingOptIn, cookiesAccepted, password, items };
}

function withResponseHeaders(baseResponse, extraHeaders) {
  const headers = new Headers(baseResponse.headers);
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v == null) headers.delete(k);
    else headers.set(k, v);
  }
  return new Response(baseResponse.body, {
    status: baseResponse.status,
    statusText: baseResponse.statusText,
    headers,
  });
}

async function resolveLatestManifest(requestUrl, env) {
  if (!env.ASSETS) return null;
  try {
    const manifestReq = new Request(new URL('/downloads/latest.json', requestUrl).toString(), { method: 'GET' });
    const res = await env.ASSETS.fetch(manifestReq);
    if (!res.ok) return null;
    const data = await res.json();
    const versionCode = Number(data?.version_code);
    const versionName = typeof data?.version_name === 'string' ? data.version_name.trim() : '';
    if (!Number.isSafeInteger(versionCode) || versionCode <= 0 || !versionName) return null;
    return {
      versionCode,
      versionName,
      apkUrl: typeof data.apk_url === 'string' ? data.apk_url : '',
      sha256: typeof data.sha256 === 'string' ? data.sha256 : '',
      releaseNotes: Array.isArray(data.release_notes) ? data.release_notes : [],
    };
  } catch {
    return null;
  }
}

async function handleDownloadAsset(request, env, path) {
  if (path.startsWith('/downloads/v1.1.5/')) {
    return new Response('Withdrawn release', {
      status: 410,
      headers: {
        'cache-control': 'no-store, no-cache, must-revalidate',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  const isBinary = /\.(apk|aab)$/i.test(path);
  if (!isBinary) {
    if (!env.ASSETS) return jsonResponse(404, { success: false, message: 'Not found.' });
    const assetRes = await env.ASSETS.fetch(request);
    if (path === '/downloads/latest.json') {
      return withResponseHeaders(assetRes, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store, no-cache, must-revalidate',
        'x-content-type-options': 'nosniff',
      });
    }
    if (path.endsWith('.sha256')) {
      return withResponseHeaders(assetRes, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store, no-cache, must-revalidate',
        'x-content-type-options': 'nosniff',
      });
    }
    return assetRes;
  }

  const key = path.replace(/^\/+/, '');
  if (env.STORAGE) {
    const obj = await env.STORAGE.get(key);
    if (obj) {
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      const isApk = path.toLowerCase().endsWith('.apk');
      headers.set('content-type', isApk ? 'application/vnd.android.package-archive' : 'application/octet-stream');
      if (isApk) headers.set('content-disposition', 'attachment; filename="JengaBiz.apk"');
      headers.set(
        'cache-control',
        /^\/downloads\/v\d+\.\d+\.\d+\//i.test(path) ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      );
      headers.set('x-content-type-options', 'nosniff');
      return new Response(obj.body, { status: 200, headers });
    }
  }

  const ghBase = String(env.GITHUB_RELEASES_BASE_URL || 'https://github.com/MuthamiM/JENGABIZ/releases/download').replace(/\/+$/, '');
  let targetUrl = null;
  const versioned = /^\/downloads\/(v\d+\.\d+\.\d+)\/([^/]+)$/i.exec(path);
  if (versioned) {
    targetUrl = `${ghBase}/${versioned[1]}/${versioned[2]}`;
  } else if (path === '/downloads/latest/JengaBiz.apk') {
    const manifest = await resolveLatestManifest(request.url, env);
    if (manifest?.versionName) {
      targetUrl = `${ghBase}/v${manifest.versionName}/JengaBiz-${manifest.versionName}.apk`;
    }
  }
  if (!targetUrl) {
    return jsonResponse(404, { success: false, message: 'Download artifact not found.' });
  }
  const upstream = await fetch(targetUrl, {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    redirect: 'follow',
  });
  if (!upstream.ok) {
    return jsonResponse(404, { success: false, message: 'Download artifact not found.' });
  }
  const headers = new Headers();
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) headers.set('content-length', contentLength);
  const isApk = path.toLowerCase().endsWith('.apk');
  headers.set('content-type', isApk ? 'application/vnd.android.package-archive' : 'application/octet-stream');
  if (isApk) headers.set('content-disposition', 'attachment; filename="JengaBiz.apk"');
  headers.set(
    'cache-control',
    /^\/downloads\/v\d+\.\d+\.\d+\//i.test(path) ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
  );
  headers.set('x-content-type-options', 'nosniff');
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: 200, headers });
}

export async function handleWorkerRequest(request, env, ctx, { now = Date.now, sendEmailFn = null, sendPushFn = null, probeDeviceFn = null } = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const ua = request.headers.get('user-agent') || '';
  const ip = requestIp(request);

  if (/(acunetix|sqlmap|nikto|wpscan|masscan|nessus|zgrab|nmap|dirbuster|gobuster)/i.test(ua)) {
    if (ctx?.waitUntil) {
      ctx.waitUntil(notifyAdminPhone(env, {
        title: 'JengaBiz Security: Scanner Blocked',
        body: `Blocked scanner (${ua.slice(0, 60)}) on ${path} from ${ip}`,
        tags: 'rotating_light',
        priority: 'high',
      }));
    }
    return new Response('Forbidden', { status: 403, headers: { 'x-content-type-options': 'nosniff' } });
  }
  if ((/\/\./.test(path) && !path.startsWith('/.well-known/')) || /\.(sql|bak|py|sh|env|log|ini)$/i.test(path) || /\/(wp-login\.php|xmlrpc\.php)/i.test(path)) {
    if (ctx?.waitUntil) {
      ctx.waitUntil(notifyAdminPhone(env, {
        title: 'JengaBiz Security: Probe Blocked',
        body: `Blocked probe ${path} from ${ip}`,
        tags: 'shield',
      }));
    }
    return new Response('Not Found', { status: 404, headers: { 'x-content-type-options': 'nosniff' } });
  }

  if (method === 'GET' && path === '/health') {
    return jsonResponse(200, { status: 'ok', runtime: 'cloudflare-workers' });
  }

  // Static landing, legal pages, downloads, and Admin web shell.
  if (path === '/admin') {
    return Response.redirect(new URL('/admin/', url).toString(), 301);
  }
  if (path.startsWith('/downloads/')) {
    return handleDownloadAsset(request, env, path);
  }
  if (!path.startsWith('/email-auth/') && !path.startsWith('/catalog/') && !path.startsWith('/summary/') && !path.startsWith('/sync/')) {
    if (!env.ASSETS) return jsonResponse(404, { success: false, message: 'Not found.' });
    const res = await env.ASSETS.fetch(request);
    if (path.startsWith('/admin/')) {
      return withResponseHeaders(res, {
        'cache-control': 'no-store, no-cache, must-revalidate',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'permissions-policy': 'camera=(), microphone=(), geolocation=()',
        'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      });
    }
    if (path === '/' || path.endsWith('.html')) {
      return withResponseHeaders(res, {
        'cache-control': 'no-store, no-cache, must-revalidate',
        'x-content-type-options': 'nosniff',
      });
    }
    return res;
  }

  if (path.startsWith('/catalog/') || path.startsWith('/summary/') || path.startsWith('/sync/')) {
    return jsonResponse(404, { success: false, message: 'Use /email-auth/* endpoints on this deployment.' });
  }

  const store = createCloudflareStore(env, { now });
  const otpSecret = env.OTP_HASH_SECRET || env.JENGABIZ_OTP_HASH_SECRET || sha256Hex('jengabiz-default-otp-secret');
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  const fromEmail = String(env.RESEND_FROM_EMAIL || '').trim();
  const supportSupportInfo = () => ({
    name: env.JENGABIZ_SUPPORT_NAME || 'MF Technologies',
    email: env.JENGABIZ_SUPPORT_EMAIL || env.JENGABIZ_ADMIN_EMAIL || 'info@mftechnologies.org',
    phoneNumbers: [
      env.JENGABIZ_SUPPORT_PHONE_PRIMARY || '0748329410',
      env.JENGABIZ_SUPPORT_PHONE_SECONDARY || '0712742991',
    ].filter(Boolean),
  });
  const sendEmail = sendEmailFn || (async ({ to, otp, purpose }) => {
    const built = buildOtpEmail({ otp, purpose });
    return sendResendMessage({ apiKey, fromEmail, to, ...built });
  });
  const sendBroadcastEmail = sendEmailFn || ((args) => sendResendMessage({ apiKey, fromEmail, ...args }));
  const sendPush = sendPushFn || ((token, notification) => sendFirebasePush(env, token, notification));
  const probeDevice = probeDeviceFn || ((token) => probeFirebaseDevice(env, token));
  const waitUntil = (promise) => {
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(promise);
    else void promise;
  };

  async function notifyAccountDevicesOfUpdate(accountId, targetToken = null) {
    const latest = await resolveLatestManifest(request.url, env);
    if (!latest) return;
    const devices = targetToken
      ? [await store.getNotificationDevice(accountId, targetToken)].filter(Boolean)
      : await store.listAllNotificationDevices(accountId);
    for (const d of devices) {
      if (d.status && d.status !== 'installed') continue;
      if (d.appVersionCode != null && Number(d.appVersionCode) >= latest.versionCode) continue;
      if (Number(d.lastUpdatePushVersion || 0) >= latest.versionCode) continue;
      try {
        const ok = await sendPush(d.token, {
          title: `Update JengaBiz to v${latest.versionName}`,
          body: `Version ${latest.versionName} is ready. Open Profile → Check for updates to install.`,
          data: {
            type: 'update',
            route: 'update',
            versionCode: String(latest.versionCode),
            versionName: latest.versionName,
            actionLabel: 'Update now',
          },
        });
        if (ok) {
          await store.markDeviceUpdatePushed(d.token, latest.versionCode);
          await store.markNotificationDeviceInstalled(d.token, now());
        }
      } catch (error) {
        if (isFcmUnregisteredError(error)) {
          await store.markNotificationDeviceUninstalled(accountId, d.token, now());
        }
      }
    }
  }

  async function verifySyncSignature(req, reqPath, rawBody, session) {
    if (!session?.syncSigningKey) return false;
    const tsHeader = req.headers.get('x-jenga-timestamp');
    const nonceHeader = req.headers.get('x-jenga-nonce');
    const sigHeader = req.headers.get('x-jenga-signature');
    if (!tsHeader || !nonceHeader || !sigHeader) return false;
    if (!/^\d{10,16}$/.test(tsHeader) || !/^[A-Za-z0-9_-]{8,128}$/.test(nonceHeader) || !/^[a-f0-9]{64}$/i.test(sigHeader)) {
      return false;
    }
    const ts = Number(tsHeader);
    const currentTime = now();
    if (!Number.isSafeInteger(ts) || Math.abs(currentTime - ts) > SYNC_SIGNATURE_MAX_SKEW_MS) return false;
    const nonceOk = await store.checkAndSetSyncNonce(`${session.id}\0${nonceHeader}`, ts + SYNC_NONCE_TTL_MS, currentTime);
    if (!nonceOk) return false;
    const bodyHash = sha256Hex(rawBody);
    const canonical = `${method}\n${reqPath}\n${tsHeader}\n${nonceHeader}\n${bodyHash}`;
    const expected = hmacHex(session.syncSigningKey, canonical);
    return safeEqualHex(sigHeader.toLowerCase(), expected);
  }

  try {
    const stockImageMatch = path.match(/^\/email-auth\/stock\/images\/([A-Za-z0-9_-]{1,128})$/);
    const profileImageMatch = path === '/email-auth/profile/image';
    const profileCollectionMatch = path === '/email-auth/profile/images';
    const profileCollectionItemMatch = path.match(/^\/email-auth\/profile\/images\/([A-Za-z0-9_-]{1,128})$/);
    const securityCaptureMatch = path === '/email-auth/security/camera-capture';
    const securityListMatch = path === '/email-auth/security/captures';
    const adminUserMatch = path.match(/^\/email-auth\/admin\/users\/([A-Za-z0-9_-]{1,128})$/);
    const adminStatusMatch = path.match(/^\/email-auth\/admin\/users\/([A-Za-z0-9_-]{1,128})\/status$/);
    const adminRevokeSessionsMatch = path.match(/^\/email-auth\/admin\/users\/([A-Za-z0-9_-]{1,128})\/revoke-sessions$/);
    const adminMediaStockMatch = path.match(/^\/email-auth\/admin\/media\/stock\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/);
    const adminMediaProfileMatch = path.match(/^\/email-auth\/admin\/media\/profile\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/);
    const adminMediaSecurityMatch = path.match(/^\/email-auth\/admin\/media\/security\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/);

    const isAdminRead = method === 'GET' && (ADMIN_READ_PATHS.has(path) || adminUserMatch || adminMediaStockMatch || adminMediaProfileMatch || adminMediaSecurityMatch);
    const isAdminWrite = method === 'POST' && (
      [ADMIN_LOGIN_PATH, ADMIN_LOGOUT_PATH, ADMIN_PUSH_UPDATE_PATH].includes(path) ||
      ADMIN_CHECK_INSTALLS_PATHS.has(path) ||
      ADMIN_BROADCAST_PATHS.has(path)
    ) ||
      method === 'POST' && Boolean(adminRevokeSessionsMatch) ||
      method === 'PUT' && Boolean(adminStatusMatch);
    const isAdminRoute = isAdminRead || isAdminWrite;

    const isProtectedGet = method === 'GET' && (
      ['/email-auth/stock/items', '/email-auth/me', '/email-auth/storage', '/email-auth/referrals', '/email-auth/profile/image', '/email-auth/profile/images', '/email-auth/security/captures'].includes(path) ||
      Boolean(stockImageMatch) || Boolean(profileCollectionItemMatch)
    );
    const isProtectedWrite =
      (path === '/email-auth/stock/items' && method === 'PUT') ||
      (path === '/email-auth/logout' && method === 'POST') ||
      (path === '/email-auth/notifications/device' && (method === 'POST' || method === 'DELETE')) ||
      (path === '/email-auth/referrals/location' && method === 'PUT') ||
      (path === '/email-auth/profile/preferences' && method === 'PUT') ||
      (Boolean(stockImageMatch) && method === 'PUT') ||
      (profileImageMatch && (method === 'PUT' || method === 'DELETE')) ||
      (securityCaptureMatch && method === 'POST');

    const postPublicPaths = [
      '/email-auth/request-otp',
      '/email-auth/verify-otp',
      '/email-auth/reset-password',
      '/email-auth/support/request',
      '/email-auth/register',
      '/email-auth/migrate',
      '/email-auth/login',
    ];
    const isPostPublic = method === 'POST' && postPublicPaths.includes(path);
    if (!isAdminRoute && !isProtectedGet && !isProtectedWrite && !isPostPublic) {
      return jsonResponse(404, { success: false, message: 'Route not found.' });
    }

    let rawBody = '';
    let payload = {};
    if (method !== 'GET') {
      const limit = path === '/email-auth/stock/items'
        ? MAX_STOCK_BODY_BYTES
        : (stockImageMatch || profileImageMatch || securityCaptureMatch || path === '/email-auth/register' || path === '/email-auth/migrate')
          ? MAX_IMAGE_BODY_BYTES * 6
          : MAX_BODY_BYTES;
      rawBody = await readTextLimited(request, limit);
      payload = parseJsonSafe(rawBody);
      if (payload === null) return jsonResponse(400, { success: false, message: 'Send a valid JSON payload.' });
    }

    const authorization = request.headers.get('authorization') || '';
    const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';

    // ---- Admin Login & Routes ----
    if (path === ADMIN_LOGIN_PATH) {
      const email = normalizeEmail(payload?.email);
      const password = typeof payload?.password === 'string' ? payload.password : '';
      if (!email || password.length < 8 || Buffer.byteLength(password) > 1024) {
        return jsonResponse(400, { success: false, message: 'Enter a valid administrator email and password.' });
      }
      const allowed = await store.consumeRateLimit(`admin\0${requestIp(request)}\0${email}`, LOGIN_WINDOW_MS, MAX_LOGIN_FAILURES);
      if (!allowed) {
        waitUntil(notifyAdminPhone(env, {
          title: 'JengaBiz Security: Admin Brute-Force Locked',
          body: `Locked out admin attempts for ${email} from ${ip}`,
          tags: 'rotating_light',
          priority: 'urgent',
        }));
        return jsonResponse(429, { success: false, message: 'Too many sign-in attempts. Try again later.' });
      }
      const result = await store.adminLogin(email, password);
      if (!result) {
        waitUntil(notifyAdminPhone(env, {
          title: 'JengaBiz Security: Failed Admin Login',
          body: `Failed admin sign-in for ${email} from ${ip}`,
          tags: 'warning',
          priority: 'high',
        }));
        return jsonResponse(401, { success: false, message: 'Administrator email or password is incorrect.' });
      }
      waitUntil(notifyAdminPhone(env, {
        title: 'JengaBiz Admin Sign-In',
        body: `${email} signed in from ${ip}`,
        tags: 'key',
        click: 'https://jengabiz.mftechnologies.org/admin/',
      }));
      return jsonResponse(200, { success: true, ...result });
    }

    if (isAdminRoute) {
      const adminSession = await store.authenticateAdmin(bearer);
      if (!adminSession) return jsonResponse(401, { success: false, message: 'Administrator sign-in is required.' });
      if (path === ADMIN_ME_PATH) return jsonResponse(200, { success: true, admin: adminSession.user });
      if (path === ADMIN_LOGOUT_PATH) {
        await store.revokeAdminSession(adminSession.tokenHash);
        return jsonResponse(200, { success: true });
      }
      if (path === '/email-auth/admin/overview') {
        const res = await store.adminOverview({
          nowMs: now(),
          range: url.searchParams.get('range') || '6m',
          from: url.searchParams.get('from') || '',
          to: url.searchParams.get('to') || '',
          months: url.searchParams.get('months'),
        });
        return jsonResponse(200, { success: true, ...res });
      }
      if (path === '/email-auth/admin/users') {
        const res = await store.adminUsers(url.searchParams.get('q') || '', {
          status: url.searchParams.get('status') || 'all',
          limit: url.searchParams.get('limit') || 60,
          offset: url.searchParams.get('offset') || 0,
        });
        return jsonResponse(200, { success: true, ...res });
      }
      if (adminStatusMatch) {
        const status = typeof payload?.status === 'string' ? payload.status : '';
        if (!['active', 'suspended'].includes(status)) return jsonResponse(400, { success: false, message: 'Choose active or suspended status.' });
        const ok = await store.setCustomerStatus(adminStatusMatch[1], status);
        if (!ok) return jsonResponse(404, { success: false, message: 'Customer account was not found.' });
        waitUntil(notifyAdminPhone(env, {
          title: `JengaBiz Security: Account ${status.toUpperCase()}`,
          body: `Admin ${adminSession.user.email} set ${adminStatusMatch[1]} to ${status}.`,
          tags: 'lock',
          priority: status === 'suspended' ? 'high' : 'default',
        }));
        return jsonResponse(200, { success: true, status });
      }
      if (adminUserMatch) {
        const details = await store.adminUserDetails(adminUserMatch[1]);
        return details ? jsonResponse(200, { success: true, ...details }) : jsonResponse(404, { success: false, message: 'Customer account was not found.' });
      }
      if (path === '/email-auth/admin/shops') {
        const res = await store.adminShopsDirectory(url.searchParams.get('q') || '', {
          county: url.searchParams.get('county') || '',
          limit: url.searchParams.get('limit') || 25,
          offset: url.searchParams.get('offset') || 0,
        });
        return jsonResponse(200, { success: true, ...res });
      }
      if (path === '/email-auth/admin/inventory') {
        const res = await store.adminInventory(url.searchParams.get('q') || '', {
          limit: url.searchParams.get('limit') || 25,
          offset: url.searchParams.get('offset') || 0,
        });
        return jsonResponse(200, { success: true, ...res });
      }
      if (path === '/email-auth/admin/referrals') {
        const res = await store.adminReferrals(url.searchParams.get('q') || '', {
          limit: url.searchParams.get('limit') || 25,
          offset: url.searchParams.get('offset') || 0,
        });
        return jsonResponse(200, { success: true, ...res });
      }
      if (path === '/email-auth/admin/devices') {
        const latest = await resolveLatestManifest(request.url, env);
        const res = await store.adminDevices(url.searchParams.get('q') || '', {
          status: url.searchParams.get('status') || 'all',
          limit: url.searchParams.get('limit') || 25,
          offset: url.searchParams.get('offset') || 0,
          latestVersionCode: latest?.versionCode ?? null,
        });
        return jsonResponse(200, { success: true, latestRelease: latest, ...res });
      }
      if (path === ADMIN_PUSH_UPDATE_PATH) {
        const latest = await resolveLatestManifest(request.url, env);
        if (!latest) return jsonResponse(503, { success: false, message: 'Latest release manifest is unavailable right now.' });
        const targetAccountId = typeof payload?.accountId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(payload.accountId.trim()) ? payload.accountId.trim() : null;
        const devices = (await store.listAllNotificationDevices(targetAccountId)).filter(
          (d) => d.status === 'installed' && (d.appVersionCode == null || Number(d.appVersionCode) < latest.versionCode),
        );
        let sent = 0; let unregistered = 0; let errors = 0; const checkedAt = now();
        await Promise.all(devices.map(async (d) => {
          try {
            const ok = await sendPush(d.token, {
              title: `Update JengaBiz to v${latest.versionName}`,
              body: `Version ${latest.versionName} is ready. Open Profile → Check for updates to install.`,
              data: { type: 'update', route: 'update', versionCode: String(latest.versionCode), versionName: latest.versionName, actionLabel: 'Update now' },
            });
            if (ok) { await store.markDeviceUpdatePushed(d.token, latest.versionCode); await store.markNotificationDeviceInstalled(d.token, checkedAt); sent += 1; }
            else errors += 1;
          } catch (error) {
            if (isFcmUnregisteredError(error)) { await store.markNotificationDeviceUninstalled(d.accountId, d.token, checkedAt); unregistered += 1; }
            else errors += 1;
          }
        }));
        return jsonResponse(200, { success: true, targeted: devices.length, sent, unregistered, errors, versionCode: latest.versionCode, versionName: latest.versionName });
      }
      if (path === '/email-auth/admin/media') {
        const res = await store.adminMedia(url.searchParams.get('q') || '', {
          filter: url.searchParams.get('filter') || 'all',
          limit: url.searchParams.get('limit') || 25,
          offset: url.searchParams.get('offset') || 0,
        });
        return jsonResponse(200, { success: true, ...res });
      }
      if (adminMediaStockMatch) {
        const stored = await store.getStockImage(adminMediaStockMatch[1], adminMediaStockMatch[2]);
        return stored ? binaryImageResponse(stored) : jsonResponse(404, { success: false, message: 'Product image was not found.' });
      }
      if (adminMediaProfileMatch) {
        const stored = await store.getProfileImage(adminMediaProfileMatch[1]);
        return stored ? binaryImageResponse(stored) : jsonResponse(404, { success: false, message: 'Profile image was not found.' });
      }
      if (adminMediaSecurityMatch) {
        const stored = await store.getSecurityCaptureImage(adminMediaSecurityMatch[1], adminMediaSecurityMatch[2]);
        return stored ? binaryImageResponse(stored) : jsonResponse(404, { success: false, message: 'Security capture was not found.' });
      }
      if (path === '/email-auth/admin/security') {
        const res = await store.adminSecurity(url.searchParams.get('q') || '', {
          limit: url.searchParams.get('limit') || 25,
          offset: url.searchParams.get('offset') || 0,
        });
        return jsonResponse(200, { success: true, ...res });
      }
      if (adminRevokeSessionsMatch) {
        const revoked = await store.revokeAccountSessions(adminRevokeSessionsMatch[1]);
        if (revoked === null) return jsonResponse(404, { success: false, message: 'Customer account was not found.' });
        waitUntil(notifyAdminPhone(env, {
          title: 'JengaBiz Security: Sessions Revoked',
          body: `Admin ${adminSession.user.email} revoked ${revoked} session(s) for ${adminRevokeSessionsMatch[1]}.`,
          tags: 'lock',
        }));
        return jsonResponse(200, { success: true, revoked });
      }
      if (path === '/email-auth/admin/messaging') {
        const latest = await resolveLatestManifest(request.url, env);
        const summary = await store.adminMessagingSummary(latest?.versionCode ?? null);
        return jsonResponse(200, {
          success: true, latestRelease: latest,
          emailConfigured: Boolean(apiKey && fromEmail),
          pushConfigured: Boolean(parseFirebaseServiceAccount(env)),
          ...summary,
        });
      }
      if (ADMIN_BROADCAST_PATHS.has(path)) {
        const channel = typeof payload?.channel === 'string' ? payload.channel.trim() : '';
        const segment = typeof payload?.segment === 'string' ? payload.segment.trim() : '';
        const subject = typeof payload?.subject === 'string' ? payload.subject.trim().slice(0, 140) : '';
        const message = typeof payload?.message === 'string' ? payload.message.trim().slice(0, 2000) : '';
        if (!['email', 'push'].includes(channel)) return jsonResponse(400, { success: false, message: 'Choose email or push channel.' });
        const allowedSegments = channel === 'email' ? ['opted_in', 'uninstalled_opted_in'] : ['installed_all', 'outdated_app'];
        if (!allowedSegments.includes(segment)) return jsonResponse(400, { success: false, message: 'Choose a valid recipient segment.' });
        if (!subject || !message) return jsonResponse(400, { success: false, message: 'Subject and message body are required.' });
        if (channel === 'email' && (!apiKey || !fromEmail)) return jsonResponse(503, { success: false, message: 'Email delivery is not configured.' });
        const latest = await resolveLatestManifest(request.url, env);
        const recipients = await store.listMessagingRecipients(segment, latest?.versionCode ?? null);
        let sent = 0; let failed = 0; const checkedAt = now();
        if (channel === 'email') {
          await Promise.all(recipients.map(async (r) => {
            try {
              const formatted = buildCampaignEmail({ subject, message, recipientName: r.name, shopName: r.shopName });
              await sendBroadcastEmail({ to: r.email, ...formatted });
              sent += 1;
            } catch { failed += 1; }
          }));
        } else {
          await Promise.all(recipients.map(async (r) => {
            try {
              const ok = await sendPush(r.token, {
                title: subject,
                body: message,
                data: {
                  type: segment === 'outdated_app' ? 'update' : 'announcement',
                  route: segment === 'outdated_app' ? 'update' : 'notifications',
                  ...(latest?.versionCode ? { versionCode: String(latest.versionCode), versionName: latest.versionName } : {}),
                },
              });
              if (ok) { await store.markNotificationDeviceInstalled(r.token, checkedAt); sent += 1; } else failed += 1;
            } catch (error) {
              if (isFcmUnregisteredError(error)) await store.markNotificationDeviceUninstalled(r.accountId, r.token, checkedAt);
              failed += 1;
            }
          }));
        }
        return jsonResponse(200, { success: true, channel, segment, targeted: recipients.length, sent, failed });
      }
      if (path === '/email-auth/admin/system') {
        const latest = await resolveLatestManifest(request.url, env);
        const health = await store.adminSystemHealth();
        return jsonResponse(200, {
          success: true,
          release: latest,
          ...health,
          integrations: {
            emailConfigured: Boolean(apiKey && fromEmail),
            pushConfigured: Boolean(parseFirebaseServiceAccount(env)),
            encryptionConfigured: store.cryptoConfigured,
          },
          runtime: {
            nodeVersion: 'Cloudflare Workers (V8 + D1 + R2)',
            uptimeSeconds: 0,
            serverTimeIso: new Date(now()).toISOString(),
          },
        });
      }
      if (path === '/email-auth/admin/admins') {
        return jsonResponse(200, { success: true, admins: await store.listAdminAccounts() });
      }
      if (ADMIN_CHECK_INSTALLS_PATHS.has(path)) {
        const targetAccountId = typeof payload?.accountId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(payload.accountId.trim()) ? payload.accountId.trim() : null;
        const devices = await store.listAllNotificationDevices(targetAccountId);
        let installed = 0; let uninstalled = 0; let errors = 0; const checkedAt = now();
        await Promise.all(devices.map(async (d) => {
          const outcome = await probeDevice(d.token);
          if (outcome === 'installed') { await store.markNotificationDeviceInstalled(d.token, checkedAt); installed += 1; }
          else if (outcome === 'uninstalled') { await store.markNotificationDeviceUninstalled(d.accountId, d.token, checkedAt); uninstalled += 1; }
          else errors += 1;
        }));
        return jsonResponse(200, { success: true, checked: devices.length, installed, uninstalled, errors, checkedAt: new Date(checkedAt).toISOString() });
      }
      if (path === '/email-auth/admin/export') {
        const dataset = url.searchParams.get('dataset') || 'all';
        const format = url.searchParams.get('format') || 'json';
        if (!['csv', 'json'].includes(format)) return jsonResponse(400, { success: false, message: 'Export format must be CSV or JSON.' });
        const data = await store.adminExportData(dataset);
        if (!data) return jsonResponse(400, { success: false, message: 'Choose users, inventory, referrals, or all data.' });
        if (format === 'csv' && !Array.isArray(data)) return jsonResponse(400, { success: false, message: 'CSV exports require one dataset at a time.' });
        const body = format === 'csv' ? toCsv(data) : JSON.stringify(data, null, 2);
        const filename = `jengabiz-${dataset}-${new Date(now()).toISOString().slice(0, 10)}.${format}`;
        return new Response(body, {
          status: 200,
          headers: {
            'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
            'content-disposition': `attachment; filename="${filename}"`,
            'cache-control': 'private, no-store',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
          },
        });
      }
    }

    // ---- Public App Login / Registration / Migration ----
    if (path === '/email-auth/login') {
      const email = normalizeEmail(payload?.email);
      const password = typeof payload?.password === 'string' ? payload.password : '';
      if (!email || password.length < 8 || Buffer.byteLength(password) > 1024) {
        return jsonResponse(400, { success: false, message: 'Enter a valid email and password.' });
      }
      const allowed = await store.consumeRateLimit(`login\0${requestIp(request)}\0${email}`, LOGIN_WINDOW_MS, MAX_LOGIN_FAILURES);
      if (!allowed) {
        waitUntil(notifyAdminPhone(env, {
          title: 'JengaBiz Security: Customer Login Locked',
          body: `Rate-limited login attempts for ${email} from ${ip}`,
          tags: 'warning',
          priority: 'high',
        }));
        return jsonResponse(429, { success: false, message: 'Too many sign-in attempts. Try again later.' });
      }
      const res = await store.login(email, password);
      if (res?.suspended) {
        return jsonResponse(403, {
          success: false, code: 'ACCOUNT_SUSPENDED',
          message: 'This account is suspended. Contact MF Technologies support.',
          support: supportSupportInfo(),
        });
      }
      if (!res) return jsonResponse(401, { success: false, message: 'Email or password is incorrect.' });
      if (res.user?.id) waitUntil(notifyAccountDevicesOfUpdate(res.user.id));
      return jsonResponse(200, { success: true, ...res });
    }

    if (path === '/email-auth/register' || path === '/email-auth/migrate') {
      const allowed = await store.consumeRateLimit(`reg\0${requestIp(request)}`, AUTH_ACTION_WINDOW_MS, MAX_AUTH_MUTATIONS_PER_IP);
      if (!allowed) return jsonResponse(429, { success: false, message: 'Too many account attempts. Try again later.' });
      const email = normalizeEmail(payload?.email);
      const proof = typeof payload?.verificationToken === 'string' ? payload.verificationToken : '';
      const proofHash = proof ? hmacHex(otpSecret, `grant\0${proof}`) : '';
      const grant = proofHash ? await store.getGrant(proofHash) : null;
      const account = validateProfile(payload || {});
      if (!email || !account) return jsonResponse(400, { success: false, message: 'Check the account details and try again.' });
      if (!grant || grant.email !== email || Number(grant.expires_at) <= now()) {
        if (proofHash) await store.deleteGrant(proofHash);
        return jsonResponse(401, { success: false, message: 'Verify your email again before creating the account.' });
      }
      const created = await store.register({ email, ...account });
      if (created.conflict) return jsonResponse(409, { success: false, message: 'An account already exists for this email. Sign in with its current password.' });
      if (created.invalidReferral) return jsonResponse(400, { success: false, message: 'That referral code is invalid or cannot be used for this account.' });
      if (created.referralLocationRequired) return jsonResponse(400, { success: false, message: 'The inviter must enable location before this referral code can be used.' });
      await store.deleteGrant(proofHash);
      waitUntil(notifyAdminPhone(env, {
        title: `New JengaBiz Shop: ${account.shopName}`,
        body: `${account.name} (${email})${account.county ? ` · ${account.county}` : ''}`,
        tags: 'shopping_bags',
        priority: 'high',
        click: 'https://jengabiz.mftechnologies.org/admin/',
      }));
      return jsonResponse(201, { success: true, ...created });
    }

    if (path === '/email-auth/logout') {
      const session = await store.authenticate(bearer);
      if (!session) return jsonResponse(401, { success: false, message: 'Sign in again to continue.' });
      const deviceToken = typeof payload?.deviceToken === 'string' ? payload.deviceToken.trim() : '';
      if (deviceToken.length > 0 && deviceToken.length <= 4096) await store.removeNotificationDevice(session.id, deviceToken);
      await store.revokeSession(session.tokenHash);
      return jsonResponse(200, { success: true });
    }

    if (stockImageMatch && method === 'GET') {
      const itemId = stockImageMatch[1];
      const session = bearer ? await store.authenticate(bearer) : null;
      const stored = await store.getStockImage(session?.id, itemId);
      if (!stored) {
        if (!session && !itemId.startsWith('sample_')) return jsonResponse(401, { success: false, message: 'Sign in again to continue.' });
        return jsonResponse(404, { success: false, message: 'Product image was not found.' });
      }
      return binaryImageResponse(stored, 'public, max-age=86400');
    }

    // ---- Authenticated User Routes ----
    if (isProtectedGet || isProtectedWrite) {
      const session = await store.authenticate(bearer);
      if (!session) return jsonResponse(401, { success: false, message: 'Sign in again to continue.' });
      const headerVer = Number(request.headers.get('x-app-version-code'));
      waitUntil(store.touchAccountActivity(session.id, Number.isSafeInteger(headerVer) && headerVer > 0 ? headerVer : null, now()));

      const requiresSyncSignature =
        (path === '/email-auth/stock/items' && method === 'PUT') ||
        (Boolean(stockImageMatch) && method === 'PUT') ||
        (profileImageMatch && ['PUT', 'DELETE'].includes(method)) ||
        (path === '/email-auth/profile/preferences' && method === 'PUT') ||
        (path === '/email-auth/referrals/location' && method === 'PUT') ||
        (path === '/email-auth/notifications/device' && ['POST', 'DELETE'].includes(method)) ||
        (securityCaptureMatch && method === 'POST');
      if (requiresSyncSignature && !(await verifySyncSignature(request, path, rawBody, session))) {
        waitUntil(notifyAdminPhone(env, {
          title: 'JengaBiz Security: Sync Signature Rejected',
          body: `Blocked unsigned/tampered ${method} ${path} for ${session.user?.email || session.id} from ${ip}`,
          tags: 'shield',
          priority: 'high',
        }));
        return jsonResponse(403, {
          success: false, code: 'INVALID_SYNC_SIGNATURE',
          message: 'Signed sync verification failed. Sign in again to refresh credentials.',
        });
      }

      if (path === '/email-auth/me') return jsonResponse(200, { success: true, user: session.user });
      if (path === '/email-auth/profile/preferences' && method === 'PUT') {
        if (typeof payload?.marketingOptIn !== 'boolean') return jsonResponse(400, { success: false, message: 'Provide a valid marketing preference.' });
        const user = await store.updateAccountPreferences(session.id, { marketingOptIn: payload.marketingOptIn });
        return user ? jsonResponse(200, { success: true, user }) : jsonResponse(404, { success: false, message: 'Account was not found.' });
      }
      if (path === '/email-auth/storage') {
        return jsonResponse(200, { success: true, storage: await store.getStorageUsage(session.id) });
      }
      if (path === '/email-auth/referrals') {
        const summary = await store.getReferralSummary(session.id);
        return summary ? jsonResponse(200, { success: true, ...summary }) : jsonResponse(404, { success: false, message: 'Referral account was not found.' });
      }
      if (path === '/email-auth/referrals/location') {
        const county = typeof payload?.county === 'string' ? payload.county.trim() : '';
        if (!county || county.length > 100) return jsonResponse(400, { success: false, message: 'Could not detect a supported Kenyan county from this device.' });
        const user = await store.updateReferralLocation(session.id, county);
        if (user === false) return jsonResponse(409, { success: false, message: 'Location is locked after a referral has earned points.' });
        if (!user) return jsonResponse(400, { success: false, message: 'Could not detect a supported Kenyan county from this device.' });
        return jsonResponse(200, { success: true, user });
      }
      if (path === '/email-auth/notifications/device') {
        const deviceToken = typeof payload?.deviceToken === 'string' ? payload.deviceToken.trim() : '';
        if (!deviceToken || deviceToken.length > 4096) return jsonResponse(400, { success: false, message: 'A valid device token is required.' });
        if (method === 'DELETE') {
          await store.removeNotificationDevice(session.id, deviceToken);
          return jsonResponse(200, { success: true });
        }
        const platform = typeof payload?.platform === 'string' ? payload.platform.toLowerCase() : '';
        if (!['android', 'ios'].includes(platform)) return jsonResponse(400, { success: false, message: 'Platform must be android or ios.' });
        const ver = Number.isSafeInteger(payload?.appVersionCode) && payload.appVersionCode > 0 ? payload.appVersionCode : null;
        await store.saveNotificationDevice(session.id, deviceToken, platform, now(), ver);
        waitUntil(notifyAccountDevicesOfUpdate(session.id, deviceToken));
        return jsonResponse(200, { success: true });
      }
      if (stockImageMatch) {
        const itemId = stockImageMatch[1];
        const up = parseUploadedImage(payload);
        if (!up) return jsonResponse(400, { success: false, message: 'Choose a valid JPEG, PNG, or WebP image up to 1 MB.' });
        const saved = await store.saveStockImage(session.id, itemId, up.mimeType, up.imageData, now());
        if (saved === 'quota') return jsonResponse(413, { success: false, message: 'Storage full (5.1 GB limit reached).' });
        if (!saved) return jsonResponse(404, { success: false, message: 'Save the product before uploading its image.' });
        return jsonResponse(200, { success: true, imageUrl: `stock-image:${itemId}` });
      }
      if (profileCollectionMatch) {
        return jsonResponse(200, { success: true, collection: await store.listProfileImageCollection(session.id) });
      }
      if (profileCollectionItemMatch) {
        const stored = await store.getProfileImage(session.id, profileCollectionItemMatch[1]);
        return stored ? binaryImageResponse(stored, 'private, no-store', { 'x-profile-image-type': stored.imageType }) : jsonResponse(404, { success: false, message: 'Profile photo was not found.' });
      }
      if (profileImageMatch) {
        if (method === 'GET') {
          const stored = await store.getProfileImage(session.id);
          return stored ? binaryImageResponse(stored, 'private, no-store', { 'x-profile-image-type': stored.imageType }) : jsonResponse(404, { success: false, message: 'Profile photo was not found.' });
        }
        if (method === 'PUT') {
          const imageType = typeof payload?.imageType === 'string' ? payload.imageType.trim().toLowerCase() : '';
          if (!['personal', 'shop'].includes(imageType)) return jsonResponse(400, { success: false, message: 'Choose Personal photo or Shop photo.' });
          const up = parseUploadedImage(payload);
          if (!up) return jsonResponse(400, { success: false, message: 'Choose a valid JPEG, PNG, or WebP image up to 1 MB.' });
          const saved = await store.saveProfileImage(session.id, imageType, up.mimeType, up.imageData, now());
          return saved ? jsonResponse(200, { success: true, ...saved }) : jsonResponse(404, { success: false, message: 'Account was not found.' });
        }
        const removed = await store.removeProfileImage(session.id);
        return jsonResponse(200, { success: true, removed: removed > 0 });
      }
      if (securityCaptureMatch) {
        const rawCaps = Array.isArray(payload?.captures) ? payload.captures : [payload];
        const results = [];
        for (let i = 0; i < rawCaps.length; i++) {
          const parsed = parseUploadedImage(rawCaps[i]);
          if (!parsed) continue;
          const saved = await store.saveSecurityCapture(session.id, parsed.mimeType, parsed.imageData, Number(rawCaps[i]?.seq) || (i + 1), Number(rawCaps[i]?.capturedAt) || now());
          if (saved) results.push(saved);
        }
        if (results.length === 0) return jsonResponse(400, { success: false, message: 'Provide valid camera image captures (JPEG/PNG up to 1 MB).' });
        return jsonResponse(200, { success: true, savedCount: results.length, captures: results });
      }
      if (securityListMatch) {
        return jsonResponse(200, { success: true, captures: await store.listSecurityCaptures(session.id) });
      }
      if (method === 'GET') {
        return jsonResponse(200, { success: true, items: await store.listStock(session.id) });
      }
      const items = validateStockItems(payload?.items);
      if (!items) return jsonResponse(400, { success: false, message: 'Stock data is invalid or too large.' });
      const prevItems = await store.listStock(session.id);
      const savedCount = await store.replaceStock(session.id, items);
      const srcToken = typeof payload?.sourceDeviceToken === 'string' ? payload.sourceDeviceToken.slice(0, 4096) : null;
      const prevMap = new Map(prevItems.map((i) => [i.id, i]));
      const alerts = [];
      for (const item of items) {
        const prev = prevMap.get(item.id);
        if (!prev) continue;
        const isOut = prev.stockRemaining > 0 && item.stockRemaining === 0;
        const isLow = prev.stockRemaining > item.reorderLevel && item.stockRemaining > 0 && item.stockRemaining <= item.reorderLevel;
        const isHalf = !isOut && item.stockRemaining > 0 && item.unitsSold > prev.unitsSold && prev.unitsSold < prev.stockRemaining && item.unitsSold >= item.stockRemaining;
        if (!isOut && !isLow && !isHalf) continue;
        alerts.push({
          title: isOut ? 'Out of stock' : isLow ? 'Low stock alert' : 'Stock update',
          body: isOut ? `${item.name} has run out. Restock it now.` : isLow ? `${item.name} has only ${item.stockRemaining} left (alert level: ${item.reorderLevel}).` : `${item.name} is at least 50% sold. ${item.stockRemaining} units remain.`,
          data: { itemId: item.id, itemName: item.name, stockRemaining: String(item.stockRemaining), reorderLevel: String(item.reorderLevel), alertType: isOut ? 'out_of_stock' : isLow ? 'low_stock' : 'half_sold', route: 'stock', actionLabel: isOut || isLow ? 'Restock product' : 'View in Stock' },
        });
      }
      if (alerts.length > 0) {
        waitUntil((async () => {
          const devs = (await store.listNotificationDevices(session.id)).filter((d) => d.token !== srcToken);
          for (const d of devs) {
            for (const alert of alerts) {
              try {
                if (await sendPush(d.token, alert)) await store.markNotificationDeviceInstalled(d.token, now());
              } catch (err) {
                if (isFcmUnregisteredError(err)) await store.markNotificationDeviceUninstalled(session.id, d.token, now());
              }
            }
          }
        })());
      }
      return jsonResponse(200, { success: true, savedCount });
    }

    // ---- Email OTP, Password Reset, and Support Requests ----
    const email = normalizeEmail(payload?.email);
    if (!email) return jsonResponse(400, { success: false, message: 'Enter a valid email address.' });

    if (path === '/email-auth/request-otp') {
      const purpose = typeof payload?.purpose === 'string' ? payload.purpose : 'account_verification';
      if (!['account_verification', 'password_reset'].includes(purpose)) return jsonResponse(400, { success: false, message: 'Choose account verification or password reset.' });
      const currentTime = now();
      const sourceIp = requestIp(request);
      const ipAllowed = await store.consumeRateLimit(`otp_ip\0${sourceIp}`, 60 * 60 * 1000, MAX_SENDS_PER_IP_PER_HOUR, currentTime);
      if (!ipAllowed) return jsonResponse(429, { success: false, message: 'Too many codes requested. Try again later.' });
      if (await store.isAccountSuspended(email)) {
        return jsonResponse(403, {
          success: false, code: 'ACCOUNT_SUSPENDED',
          message: purpose === 'password_reset' ? 'Password reset is unavailable for this suspended account. Contact MF Technologies support.' : 'Verification codes are unavailable for this suspended account. Contact MF Technologies support.',
          support: supportSupportInfo(),
        });
      }
      const existing = await store.getOtpChallenge(email);
      if (existing && currentTime - Number(existing.last_sent_at) < RESEND_COOLDOWN_MS) {
        return jsonResponse(429, { success: false, message: 'Wait a minute before requesting another code.' });
      }
      if (existing && Number(existing.hour_window_started_at) > currentTime - 60 * 60 * 1000 && Number(existing.send_count) >= MAX_SENDS_PER_HOUR) {
        return jsonResponse(429, { success: false, message: 'Too many codes requested. Try again later.' });
      }
      if (!sendEmailFn && (!apiKey || !fromEmail)) return jsonResponse(503, { success: false, message: 'Email verification is temporarily unavailable.' });

      const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
      try {
        await sendEmail({ to: email, otp, purpose });
      } catch {
        return jsonResponse(503, { success: false, message: 'Could not send your email code. Please try again shortly.' });
      }
      const inHour = existing && Number(existing.hour_window_started_at) > currentTime - 60 * 60 * 1000;
      await store.upsertOtpChallenge({
        email,
        digest: hmacHex(otpSecret, `${email}\0${otp}`),
        expiresAt: currentTime + OTP_TTL_MS,
        attempts: 0,
        lastSentAt: currentTime,
        hourWindowStartedAt: inHour ? Number(existing.hour_window_started_at) : currentTime,
        sendCount: inHour ? Number(existing.send_count) + 1 : 1,
      });
      return jsonResponse(200, { success: true, message: 'A verification code was sent to your email address.' });
    }

    if (path === '/email-auth/reset-password') {
      if (!(await store.consumeRateLimit(`reset\0${requestIp(request)}`, AUTH_ACTION_WINDOW_MS, MAX_AUTH_MUTATIONS_PER_IP))) {
        return jsonResponse(429, { success: false, message: 'Too many password reset attempts. Try again later.' });
      }
      if (await store.isAccountSuspended(email)) {
        return jsonResponse(403, { success: false, code: 'ACCOUNT_SUSPENDED', message: 'Password reset is unavailable for this suspended account. Contact MF Technologies support.', support: supportSupportInfo() });
      }
      const verificationToken = typeof payload?.verificationToken === 'string' ? payload.verificationToken : '';
      const tokenHash = verificationToken ? hmacHex(otpSecret, `grant\0${verificationToken}`) : '';
      const grant = tokenHash ? await store.getGrant(tokenHash) : null;
      const newPassword = typeof payload?.newPassword === 'string' ? payload.newPassword : '';
      if (newPassword.length < 8 || Buffer.byteLength(newPassword) > 1024) {
        return jsonResponse(400, { success: false, message: 'Use a new password with at least 8 characters.' });
      }
      if (!grant || grant.email !== email || Number(grant.expires_at) <= now()) {
        if (tokenHash) await store.deleteGrant(tokenHash);
        return jsonResponse(401, { success: false, message: 'Verify your email again before resetting your password.' });
      }
      const result = await store.resetPassword(email, newPassword);
      if (result?.reused) {
        return jsonResponse(400, { success: false, code: 'PASSWORD_REUSED', message: 'Choose a new password you have not used before.' });
      }
      await store.deleteGrant(tokenHash);
      if (!result?.updated) return jsonResponse(404, { success: false, message: 'No account was found for this email address.' });
      waitUntil(notifyAdminPhone(env, {
        title: 'JengaBiz Security: Password Reset',
        body: `Password updated via OTP for ${email} from ${ip}`,
        tags: 'lock',
      }));
      return jsonResponse(200, { success: true, message: 'Password changed. Sign in with your new password.' });
    }

    if (path === '/email-auth/support/request') {
      const password = typeof payload?.password === 'string' ? payload.password : '';
      const reason = typeof payload?.reason === 'string'
        ? payload.reason.trim().replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        : '';
      if (password.length < 8 || Buffer.byteLength(password) > 1024) return jsonResponse(400, { success: false, message: 'Sign in with your current password before requesting a review.' });
      if (reason.length < 20 || reason.length > 2000) return jsonResponse(400, { success: false, message: 'Explain why this account should be reviewed in 20 to 2,000 characters.' });
      if (!(await store.consumeRateLimit(`sup_ip\0${requestIp(request)}`, SUPPORT_REQUEST_WINDOW_MS, MAX_SUPPORT_REQUESTS_PER_IP))) {
        return jsonResponse(429, { success: false, message: 'Too many support attempts. Try again later.', support: supportSupportInfo() });
      }
      const account = await store.getSuspendedAccountForSupport(email, password);
      if (!account) return jsonResponse(403, { success: false, message: 'Could not verify a suspended account with those credentials.' });
      if (!(await store.consumeRateLimit(`sup_acc\0${account.id}`, SUPPORT_TICKET_WINDOW_MS, MAX_SUPPORT_TICKETS_PER_ACCOUNT))) {
        return jsonResponse(429, { success: false, message: 'A review request was already sent for this account.', support: supportSupportInfo() });
      }
      const ticketId = `sup_${randomUUID()}`;
      await store.saveSupportTicket({ id: ticketId, accountId: account.id, email: account.email, reason, createdAt: now() });
      if (apiKey && fromEmail) {
        const supEmail = supportSupportInfo().email;
        waitUntil(sendBroadcastEmail({
          to: supEmail,
          subject: `Suspended Account Review Request: ${account.shopName}`,
          text: `Ticket: ${ticketId}\nAccount ID: ${account.id}\nEmail: ${account.email}\n\n${reason}`,
          html: `<p><strong>Ticket:</strong> ${ticketId}</p><p><strong>Account:</strong> ${account.email} (${account.shopName})</p><p>${reason}</p>`,
        }).catch(() => {}));
      }
      waitUntil(notifyAdminPhone(env, {
        title: `JengaBiz Support: ${account.shopName}`,
        body: `${account.email} requested review (${ticketId}): ${reason.slice(0, 180)}`,
        tags: 'warning',
        priority: 'high',
        click: 'https://jengabiz.mftechnologies.org/admin/',
      }));
      return jsonResponse(201, { success: true, ticketId, message: 'Your review request was sent to MF Technologies.' });
    }

    // ---- Verify OTP ----
    if (!(await store.consumeRateLimit(`verify\0${requestIp(request)}`, AUTH_ACTION_WINDOW_MS, MAX_VERIFY_ATTEMPTS_PER_IP))) {
      return jsonResponse(429, { success: false, verified: false, message: 'Too many verification attempts. Try again later.' });
    }
    const challenge = await store.getOtpChallenge(email);
    const otp = typeof payload?.otp === 'string' ? payload.otp.trim() : '';
    if (!challenge || Number(challenge.expires_at) <= now()) {
      await store.deleteOtpChallenge(email);
      return jsonResponse(400, { success: false, verified: false, message: 'That code is invalid or expired. Request a new code.' });
    }
    if (!/^\d{6}$/.test(otp) || !safeEqualHex(challenge.digest, hmacHex(otpSecret, `${email}\0${otp}`))) {
      if (Number(challenge.attempts) + 1 >= MAX_VERIFY_ATTEMPTS) await store.deleteOtpChallenge(email);
      else await store.incrementOtpAttempt(email);
      return jsonResponse(400, { success: false, verified: false, message: 'That code is invalid or expired. Request a new code.' });
    }
    await store.deleteOtpChallenge(email);
    const token = randomBytes(32).toString('base64url');
    await store.saveGrant(hmacHex(otpSecret, `grant\0${token}`), email, now() + OTP_TTL_MS);
    return jsonResponse(200, { success: true, verified: true, verificationToken: token });
  } catch (error) {
    if (error?.statusCode === 413) return jsonResponse(413, { success: false, message: 'Payload too large.' });
    return jsonResponse(500, { success: false, message: 'The request could not be completed.' });
  }
}

export default {
  fetch(request, env, ctx) {
    return handleWorkerRequest(request, env, ctx);
  },

  async scheduled(controller, env, ctx) {
    const day = new Date(controller?.scheduledTime || Date.now()).toISOString().slice(0, 10);
    const [accountsRes, itemsRes, devicesRes, referralsRes] = await Promise.all([
      env.DB.prepare('SELECT id, email, status, marketing_opt_in, county, created_at FROM accounts').all(),
      env.DB.prepare('SELECT account_id, id, category, image_url FROM stock_items').all(),
      env.DB.prepare('SELECT account_id, status, app_version_code, app_version_name, last_seen_at FROM notification_devices').all(),
      env.DB.prepare('SELECT id, referrer_account_id, referred_account_id, points, created_at FROM referrals').all(),
    ]);
    const accounts = accountsRes.results || [];
    const items = itemsRes.results || [];
    const devices = devicesRes.results || [];
    const referrals = referralsRes.results || [];
    if (env.STORAGE) {
      await env.STORAGE.put(
        `backups/${day}.json`,
        JSON.stringify({ exportedAt: new Date().toISOString(), accounts, items, devices, referrals }),
        { httpMetadata: { contentType: 'application/json; charset=utf-8' } },
      );
    }
    ctx.waitUntil(notifyAdminPhone(env, {
      title: 'JengaBiz Daily R2 Backup Complete',
      body: `Backed up ${accounts.length} shops, ${items.length} stock items, ${devices.length} devices to jengabiz-storage/backups/${day}.json.`,
      tags: 'white_check_mark',
      priority: 'low',
    }));
  },
};
