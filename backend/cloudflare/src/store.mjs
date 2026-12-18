import { randomBytes, randomUUID } from 'node:crypto';
import {
  createVaultCrypto,
  hashToken,
  passwordDigest,
  verifyPassword,
} from './crypto.mjs';

const PERSISTENT_SESSION_EXPIRY = Number.MAX_SAFE_INTEGER;
const ADMIN_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ITEMS = 5000;
const MAX_STOCK_IMAGE_STORAGE_BYTES = Math.floor(5.1 * 1024 * 1024 * 1024);
const MAX_PROFILE_IMAGE_BYTES = 1024 * 1024;
const REDACTED_TEXT = '[encrypted]';
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;

const IMAGE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const KENYAN_COUNTIES = [
  'Baringo', 'Bomet', 'Bungoma', 'Busia', 'Elgeyo-Marakwet', 'Embu', 'Garissa',
  'Homa Bay', 'Isiolo', 'Kajiado', 'Kakamega', 'Kericho', 'Kiambu', 'Kilifi',
  'Kirinyaga', 'Kisii', 'Kisumu', 'Kitui', 'Kwale', 'Laikipia', 'Lamu',
  'Machakos', 'Makueni', 'Mandera', 'Marsabit', 'Meru', 'Migori', 'Mombasa',
  'Muranga', "Murang'a", 'Nairobi', 'Nakuru', 'Nandi', 'Narok', 'Nyamira',
  'Nyandarua', 'Nyeri', 'Samburu', 'Siaya', 'Taita-Taveta', 'Tana River',
  'Tharaka-Nithi', 'Trans Nzoia', 'Turkana', 'Uasin Gishu', 'Vihiga', 'Wajir',
  'West Pokot',
];

const COUNTY_BY_KEY = new Map(
  KENYAN_COUNTIES.map((c) => [c.toLowerCase().replace(/[^a-z0-9]/g, ''), c]),
);
COUNTY_BY_KEY.set('nairobicity', 'Nairobi');

export function detectImageMimeType(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'image/png';
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'image/webp';
  return null;
}

export function normalizeKenyanCounty(value) {
  if (typeof value !== 'string') return '';
  let key = value.trim().toLowerCase().replace(/county/g, '').replace(/[^a-z0-9]/g, '');
  if (!key) return '';
  const match = COUNTY_BY_KEY.get(key);
  if (!match) return '';
  return match === 'Muranga' ? "Murang'a" : match;
}

function normalizedLocationPart(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function hasReferralLocation(country, county) {
  return normalizeKenyanCounty(county).length > 0 &&
    (!String(country || '').trim() || normalizedLocationPart(country) === 'kenya' || normalizedLocationPart(country) === 'ke');
}

function referralPoints(referrer, referred) {
  if (!referrer || !referred) return 50;
  return normalizedLocationPart(referrer.county) &&
    normalizedLocationPart(referrer.county) === normalizedLocationPart(referred.county)
    ? 75
    : 50;
}

export function validateStockItems(value) {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  const items = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 128) : '';
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 160) : '';
    if (!id || !name) return null;
    const category = typeof raw.category === 'string' ? raw.category.trim().slice(0, 80) : 'General';
    const price = Number(raw.price ?? 0);
    const costPrice = Number(raw.costPrice ?? 0);
    const stockRemaining = Number(raw.stockRemaining ?? 0);
    const unitsSold = Number(raw.unitsSold ?? 0);
    const reorderLevel = Number(raw.reorderLevel ?? 10);
    if (
      ![price, costPrice, stockRemaining, unitsSold, reorderLevel].every(Number.isFinite) ||
      [price, costPrice, stockRemaining, unitsSold, reorderLevel].some((n) => n < 0)
    ) return null;
    const rawImageUrl = typeof raw.imageUrl === 'string' ? raw.imageUrl.trim() : '';
    let imageUrl = '';
    if (rawImageUrl.startsWith('stock-image:')) {
      imageUrl = rawImageUrl.slice(0, 500);
    } else if (/^https?:\/\//i.test(rawImageUrl)) {
      try {
        imageUrl = new URL(rawImageUrl).toString().slice(0, 1000);
      } catch {
        imageUrl = '';
      }
    }
    const sku = typeof raw.sku === 'string' ? raw.sku.trim().slice(0, 80) : '';
    items.push({
      id,
      name,
      category: category || 'General',
      price,
      costPrice,
      stockRemaining,
      unitsSold,
      sku,
      imageUrl,
      reorderLevel,
    });
  }
  return items;
}

function clampPagination(limit, offset, fallbackLimit = 25) {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || fallbackLimit)));
  const safeOffset = Math.max(0, Math.min(1_000_000_000, Math.floor(Number(offset) || 0)));
  return { safeLimit, safeOffset };
}

function r2KeyFor(relativePath) {
  const cleaned = String(relativePath || '').replace(/^\/+/, '').replace(/\.\./g, '');
  return cleaned ? `teledrive/${cleaned}` : null;
}

export function createCloudflareStore(env, { now = Date.now } = {}) {
  const db = env.DB;
  const bucket = env.STORAGE || null;
  const vault = createVaultCrypto(env);

  function decryptAccountRow(row) {
    if (!row) return null;
    const id = row.id ?? row.account_id;
    let name = row.name ?? '';
    let shopName = row.shop_name ?? '';
    let county = row.county ?? '';
    if (row.name_ciphertext) {
      const dec = vault.decryptText(row.name_ciphertext, `account:${id}:name`);
      if (dec !== null) name = dec;
    }
    if (row.shop_name_ciphertext) {
      const dec = vault.decryptText(row.shop_name_ciphertext, `account:${id}:shopName`);
      if (dec !== null) shopName = dec;
    }
    if (row.county_ciphertext) {
      const dec = vault.decryptText(row.county_ciphertext, `account:${id}:county`);
      if (dec !== null) county = dec;
    }
    const phone = row.phone_ciphertext
      ? vault.decryptPhone(row.phone_ciphertext)
      : row.phone === REDACTED_TEXT
        ? ''
        : row.phone ?? '';
    return {
      ...row,
      id,
      name: name === REDACTED_TEXT ? '' : name,
      shopName: shopName === REDACTED_TEXT ? '' : shopName,
      county: county === REDACTED_TEXT ? '' : county,
      phone,
    };
  }

  function decryptStockRow(row) {
    if (!row) return null;
    const accountId = row.account_id ?? row.accountId;
    if (row.payload_ciphertext) {
      const dec = vault.decryptText(row.payload_ciphertext, `stock:${accountId}:${row.id}`);
      if (dec !== null) {
        try {
          const parsed = JSON.parse(dec);
          return {
            id: row.id,
            name: String(parsed.name ?? ''),
            category: String(parsed.category ?? 'General'),
            price: Number(parsed.price ?? 0),
            costPrice: Number(parsed.costPrice ?? 0),
            stockRemaining: Number(parsed.stockRemaining ?? 0),
            unitsSold: Number(parsed.unitsSold ?? 0),
            sku: String(parsed.sku ?? ''),
            imageUrl: String(parsed.imageUrl ?? ''),
            reorderLevel: Number(parsed.reorderLevel ?? 10),
          };
        } catch {}
      }
    }
    return {
      id: row.id,
      name: row.name === REDACTED_TEXT ? '' : row.name ?? '',
      category: row.category === 'encrypted' ? 'General' : row.category ?? 'General',
      price: Number(row.price ?? 0),
      costPrice: Number(row.cost_price ?? row.costPrice ?? 0),
      stockRemaining: Number(row.stock_remaining ?? row.stockRemaining ?? 0),
      unitsSold: Number(row.units_sold ?? row.unitsSold ?? 0),
      sku: row.sku ?? '',
      imageUrl: row.image_url ?? row.imageUrl ?? '',
      reorderLevel: Number(row.reorder_level ?? row.reorderLevel ?? 10),
    };
  }

  function publicProfile(row) {
    const dec = decryptAccountRow(row);
    const hasRefLoc = hasReferralLocation(row.country, dec.county);
    return {
      id: row.id,
      name: dec.name,
      shopName: dec.shopName,
      phone: dec.phone,
      email: row.email,
      country: hasRefLoc ? row.country || 'Kenya' : '',
      county: hasRefLoc ? dec.county : '',
      countyDetected: row.county_detected === 1 && hasRefLoc,
      referralCode: row.referral_code ?? '',
      marketingOptIn: row.marketing_opt_in !== 0,
      cookiesAcceptedAt: row.cookies_accepted_at ?? '',
      status: row.status ?? 'active',
      createdAt: row.created_at,
    };
  }

  async function ensureSeedAdmin() {
    const email = typeof env.JENGABIZ_ADMIN_EMAIL === 'string'
      ? env.JENGABIZ_ADMIN_EMAIL.trim().toLowerCase()
      : '';
    const salt = typeof env.JENGABIZ_ADMIN_PASSWORD_SALT === 'string'
      ? env.JENGABIZ_ADMIN_PASSWORD_SALT.trim().toLowerCase()
      : '';
    const hash = typeof env.JENGABIZ_ADMIN_PASSWORD_HASH === 'string'
      ? env.JENGABIZ_ADMIN_PASSWORD_HASH.trim().toLowerCase()
      : '';
    if (!email || !/^[a-f0-9]{16,128}$/.test(salt) || !/^[a-f0-9]{128}$/.test(hash)) {
      return;
    }
    const adminName = String(env.JENGABIZ_ADMIN_NAME || 'MF Technologies Admin').trim().slice(0, 120) || 'MF Technologies Admin';
    await db.prepare(`
      INSERT INTO admin_users (id, email, name, role, status, password_salt, password_hash, created_at)
      VALUES (?, ?, ?, 'super_admin', 'active', ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        name = excluded.name,
        role = 'super_admin',
        status = 'active',
        password_salt = excluded.password_salt,
        password_hash = excluded.password_hash
    `).bind(
      `adm_${hashToken(email).slice(0, 12)}`,
      email,
      adminName,
      salt,
      hash,
      new Date(now()).toISOString(),
    ).run();
  }

  async function createSession(accountId) {
    const token = randomBytes(32).toString('base64url');
    const syncSigningKey = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    await db.prepare(`
      INSERT INTO sessions (token_hash, account_id, expires_at, created_at, sync_key_ciphertext)
      VALUES (?, ?, ?, ?, ?)
    `).bind(
      tokenHash,
      accountId,
      PERSISTENT_SESSION_EXPIRY,
      now(),
      vault.encryptText(syncSigningKey, `session:${tokenHash}`),
    ).run();
    return { token, syncSigningKey };
  }

  function insertItemStatements(accountId, items) {
    return items.map((item) => {
      const cipher = vault.encryptText(
        JSON.stringify(item),
        `stock:${accountId}:${item.id}`,
      );
      return db.prepare(`
        INSERT INTO stock_items
          (account_id, id, name, category, price, cost_price, stock_remaining,
           units_sold, sku, image_url, reorder_level, payload_ciphertext)
        VALUES (?, ?, ?, 'encrypted', 0, 0, 0, 0, '', '', 0, ?)
      `).bind(accountId, item.id, REDACTED_TEXT, cipher);
    });
  }

  async function generateUniqueReferralCode() {
    for (let i = 0; i < 8; i++) {
      const candidate = `JB${randomBytes(3).toString('hex').toUpperCase()}`;
      const exists = await db.prepare('SELECT 1 FROM accounts WHERE referral_code = ?').bind(candidate).first();
      if (!exists) return candidate;
    }
    return `JB${randomBytes(5).toString('hex').toUpperCase()}`;
  }

  async function consumeRateLimit(key, windowMs, maxAttempts, currentTime = now()) {
    const row = await db.prepare('SELECT window_started_at AS w, count AS c FROM rate_limits WHERE bucket_key = ?')
      .bind(key).first();
    if (!row || Number(row.w) + windowMs <= currentTime) {
      await db.prepare(`
        INSERT INTO rate_limits (bucket_key, window_started_at, count)
        VALUES (?, ?, 1)
        ON CONFLICT(bucket_key) DO UPDATE SET window_started_at = excluded.window_started_at, count = 1
      `).bind(key, currentTime).run();
      return true;
    }
    if (Number(row.c) >= maxAttempts) return false;
    await db.prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket_key = ?').bind(key).run();
    return true;
  }

  async function checkAndSetSyncNonce(nonceKey, expiresAt, currentTime = now()) {
    await db.prepare('DELETE FROM sync_nonces WHERE expires_at <= ?').bind(currentTime).run();
    const exists = await db.prepare('SELECT 1 FROM sync_nonces WHERE nonce_key = ?').bind(nonceKey).first();
    if (exists) return false;
    await db.prepare('INSERT INTO sync_nonces (nonce_key, expires_at) VALUES (?, ?)')
      .bind(nonceKey, expiresAt).run();
    return true;
  }

  async function register({
    email,
    name,
    shopName,
    phone,
    county = '',
    referralCode = '',
    marketingOptIn = true,
    cookiesAccepted = true,
    password,
    items = [],
  }) {
    if (await db.prepare('SELECT 1 FROM accounts WHERE email = ?').bind(email).first()) {
      return { conflict: true };
    }
    const normalizedCode = String(referralCode || '').trim().toUpperCase();
    const normalizedCounty = normalizeKenyanCounty(county);
    const referrerRow = normalizedCode
      ? await db.prepare('SELECT * FROM accounts WHERE referral_code = ?').bind(normalizedCode).first()
      : null;
    if (normalizedCode && !referrerRow) return { invalidReferral: true };
    const referrer = referrerRow ? decryptAccountRow(referrerRow) : null;
    const phoneDigest = vault.hashPhone(phone);
    if (referrer) {
      if (referrer.email === email || (phoneDigest && referrerRow.phone_hash && referrerRow.phone_hash === phoneDigest)) {
        return { invalidReferral: true };
      }
      if (!normalizedCounty || !hasReferralLocation(referrerRow.country, referrer.county)) {
        return { referralLocationRequired: !hasReferralLocation(referrerRow.country, referrer.county), invalidReferral: !normalizedCounty };
      }
    }

    const id = `usr_${randomUUID()}`;
    const salt = randomBytes(16).toString('hex');
    const hash = passwordDigest(password, Buffer.from(salt, 'hex'));
    const createdAt = new Date(now()).toISOString();
    const accountCode = await generateUniqueReferralCode();
    const detectedCountry = normalizedCounty ? 'Kenya' : '';
    const countyDetected = normalizedCounty ? 1 : 0;

    const stmts = [
      db.prepare(`
        INSERT INTO accounts (
          id, email, name, shop_name, phone, phone_ciphertext, phone_hash,
          country, county, county_detected, referral_code, status, password_salt, password_hash,
          created_at, name_ciphertext, shop_name_ciphertext, county_ciphertext,
          marketing_opt_in, cookies_accepted_at, last_seen_at
        ) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        id,
        email,
        REDACTED_TEXT,
        REDACTED_TEXT,
        vault.encryptPhone(phone),
        phoneDigest,
        detectedCountry,
        normalizedCounty ? REDACTED_TEXT : '',
        countyDetected,
        accountCode,
        salt,
        hash,
        createdAt,
        vault.encryptText(name, `account:${id}:name`),
        vault.encryptText(shopName, `account:${id}:shopName`),
        normalizedCounty ? vault.encryptText(normalizedCounty, `account:${id}:county`) : null,
        marketingOptIn ? 1 : 0,
        cookiesAccepted ? createdAt : '',
        createdAt,
      ),
      ...insertItemStatements(id, items),
      db.prepare(`
        INSERT INTO password_history (id, account_id, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).bind(`pwh_${randomUUID()}`, id, salt, hash, now()),
    ];

    if (referrerRow) {
      const pts = referralPoints(
        { county: referrer.county },
        { county: normalizedCounty },
      );
      stmts.push(
        db.prepare(`
          INSERT INTO referral_rewards (id, referrer_account_id, referred_account_id, points, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).bind(`ref_${randomUUID()}`, referrerRow.id, id, pts, now()),
      );
    }

    await db.batch(stmts);
    const { token, syncSigningKey } = await createSession(id);
    const createdRow = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first();
    return {
      sessionToken: token,
      syncSigningKey,
      user: publicProfile(createdRow),
    };
  }

  async function login(email, password) {
    const row = await db.prepare('SELECT * FROM accounts WHERE email = ?').bind(email).first();
    if (!row) {
      verifyPassword(password, null, null);
      return null;
    }
    if (!verifyPassword(password, row.password_salt, row.password_hash)) return null;
    if (row.status === 'suspended') return { suspended: true };
    const { token, syncSigningKey } = await createSession(row.id);
    return { sessionToken: token, syncSigningKey, user: publicProfile(row) };
  }

  async function isAccountSuspended(email) {
    const row = await db.prepare('SELECT status FROM accounts WHERE email = ?').bind(email).first();
    return row?.status === 'suspended';
  }

  async function getSuspendedAccountForSupport(email, password) {
    const row = await db.prepare('SELECT * FROM accounts WHERE email = ?').bind(email).first();
    if (!row) {
      verifyPassword(password, null, null);
      return null;
    }
    if (!verifyPassword(password, row.password_salt, row.password_hash) || row.status !== 'suspended') {
      return null;
    }
    return publicProfile(row);
  }

  async function resetPassword(email, password) {
    const row = await db.prepare('SELECT id, status, password_salt, password_hash FROM accounts WHERE email = ?').bind(email).first();
    if (!row) return { found: false, reused: false, updated: false };

    const history = (await db.prepare(
      'SELECT password_salt, password_hash FROM password_history WHERE account_id = ?',
    ).bind(row.id).all()).results || [];

    if (verifyPassword(password, row.password_salt, row.password_hash)) {
      return { found: true, reused: true, updated: false };
    }
    for (const prev of history) {
      if (verifyPassword(password, prev.password_salt, prev.password_hash)) {
        return { found: true, reused: true, updated: false };
      }
    }

    const salt = randomBytes(16).toString('hex');
    const hash = passwordDigest(password, Buffer.from(salt, 'hex'));
    const ts = now();
    const stmts = [
      db.prepare('UPDATE accounts SET password_salt = ?, password_hash = ? WHERE id = ?').bind(salt, hash, row.id),
      db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(row.id),
    ];
    if (history.length === 0 && row.password_salt && row.password_hash) {
      stmts.push(
        db.prepare('INSERT INTO password_history (id, account_id, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
          .bind(`pwh_${randomUUID()}`, row.id, row.password_salt, row.password_hash, Math.max(0, ts - 1)),
      );
    }
    stmts.push(
      db.prepare('INSERT INTO password_history (id, account_id, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(`pwh_${randomUUID()}`, row.id, salt, hash, ts),
    );
    await db.batch(stmts);
    return { found: true, reused: false, updated: true };
  }

  async function authenticate(token) {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const row = await db.prepare(`
      SELECT a.*, s.expires_at AS sessionExpiresAt, s.sync_key_ciphertext AS syncKeyCiphertext
      FROM sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = ?
    `).bind(tokenHash).first();
    if (!row || Number(row.sessionExpiresAt) <= now() || row.status === 'suspended') {
      if (row) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
      return null;
    }
    const syncSigningKey = row.syncKeyCiphertext
      ? vault.decryptText(row.syncKeyCiphertext, `session:${tokenHash}`)
      : null;
    return {
      id: row.id,
      tokenHash,
      syncSigningKey,
      user: publicProfile(row),
    };
  }

  async function adminLogin(email, password) {
    await ensureSeedAdmin();
    const row = await db.prepare('SELECT * FROM admin_users WHERE email = ?').bind(email).first();
    if (!row || row.status !== 'active') {
      verifyPassword(password, null, null);
      return null;
    }
    if (!verifyPassword(password, row.password_salt, row.password_hash)) return null;
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const ts = now();
    await db.batch([
      db.prepare('INSERT INTO admin_sessions (token_hash, admin_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
        .bind(tokenHash, row.id, ts + ADMIN_SESSION_TTL_MS, ts),
      db.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?').bind(new Date(ts).toISOString(), row.id),
    ]);
    return {
      sessionToken: token,
      adminToken: token,
      admin: {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        status: row.status,
        createdAt: row.created_at,
        lastLoginAt: new Date(ts).toISOString(),
      },
    };
  }

  async function authenticateAdmin(token) {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const row = await db.prepare(`
      SELECT u.*, s.expires_at AS sessionExpiresAt
      FROM admin_sessions s JOIN admin_users u ON u.id = s.admin_id
      WHERE s.token_hash = ?
    `).bind(tokenHash).first();
    if (!row || Number(row.sessionExpiresAt) <= now() || row.status !== 'active') {
      if (row) await db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(tokenHash).run();
      return null;
    }
    return {
      tokenHash,
      user: {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        status: row.status,
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at ?? null,
      },
    };
  }

  async function listAdminAccounts() {
    await ensureSeedAdmin();
    const { results } = await db.prepare(
      'SELECT id, email, name, role, status, created_at AS createdAt, last_login_at AS lastLoginAt FROM admin_users ORDER BY created_at ASC',
    ).all();
    return results || [];
  }

  async function deviceSummaryByAccount() {
    const { results } = await db.prepare(`
      SELECT account_id AS accountId, platform, app_version_code AS appVersionCode,
        COALESCE(status, 'installed') AS status, last_checked_at AS lastCheckedAt,
        uninstalled_at AS uninstalledAt, updated_at AS updatedAt
      FROM notification_devices ORDER BY updated_at DESC
    `).all();
    const map = new Map();
    for (const r of results || []) {
      const entry = map.get(r.accountId) || {
        installedCount: 0,
        uninstalledCount: 0,
        latestVersionCode: null,
        latestCheckedAt: null,
        latestUninstalledAt: null,
      };
      if (r.status === 'installed') entry.installedCount += 1;
      else if (r.status === 'uninstalled') entry.uninstalledCount += 1;
      if (r.appVersionCode != null && (entry.latestVersionCode == null || Number(r.appVersionCode) > entry.latestVersionCode)) {
        entry.latestVersionCode = Number(r.appVersionCode);
      }
      if (r.lastCheckedAt != null && (entry.latestCheckedAt == null || Number(r.lastCheckedAt) > entry.latestCheckedAt)) {
        entry.latestCheckedAt = Number(r.lastCheckedAt);
      }
      if (r.uninstalledAt != null && (entry.latestUninstalledAt == null || Number(r.uninstalledAt) > entry.latestUninstalledAt)) {
        entry.latestUninstalledAt = Number(r.uninstalledAt);
      }
      map.set(r.accountId, entry);
    }
    return map;
  }

  function resolveInstallInfo(accRow, dev) {
    const appVersionCode = dev?.latestVersionCode ?? (accRow.lastAppVersionCode != null ? Number(accRow.lastAppVersionCode) : null);
    const installed = dev?.installedCount ?? 0;
    const uninstalled = dev?.uninstalledCount ?? 0;
    const installStatus = installed > 0 ? 'installed' : uninstalled > 0 ? 'uninstalled' : 'unknown';
    return {
      installStatus,
      installedDeviceCount: installed,
      uninstalledDeviceCount: uninstalled,
      appVersionCode,
      lastSeenAt: accRow.lastSeenAt || accRow.last_seen_at || '',
      installCheckedAt: dev?.latestCheckedAt ?? null,
      uninstalledAt: dev?.latestUninstalledAt ?? null,
    };
  }

  async function listStock(accountId) {
    const { results: items } = await db.prepare(`
      SELECT account_id, id, name, category, price, cost_price, stock_remaining,
        units_sold, sku, image_url, reorder_level, payload_ciphertext
      FROM stock_items WHERE account_id = ? ORDER BY rowid
    `).bind(accountId).all();
    const decrypted = (items || []).map(decryptStockRow);
    const missingUrl = decrypted.some((item) => !item.imageUrl);
    if (!missingUrl) return decrypted;
    const { results: storedIds } = await db.prepare('SELECT item_id FROM stock_images WHERE account_id = ?').bind(accountId).all();
    const storedSet = new Set((storedIds || []).map((r) => r.item_id));
    return decrypted.map((item) => ({
      ...item,
      imageUrl: item.imageUrl || (storedSet.has(item.id) ? `stock-image:${item.id}` : ''),
    }));
  }

  async function replaceStock(accountId, items) {
    const existingImages = (await db.prepare('SELECT item_id, storage_path FROM stock_images WHERE account_id = ?').bind(accountId).all()).results || [];
    const keepIds = new Set(items.filter((i) => !i.imageUrl || i.imageUrl.startsWith('stock-image:')).map((i) => i.id));
    const stmts = [
      db.prepare('DELETE FROM stock_items WHERE account_id = ?').bind(accountId),
      ...insertItemStatements(accountId, items),
    ];
    const r2Deletes = [];
    for (const img of existingImages) {
      if (!keepIds.has(img.item_id)) {
        stmts.push(db.prepare('DELETE FROM stock_images WHERE account_id = ? AND item_id = ?').bind(accountId, img.item_id));
        const key = r2KeyFor(img.storage_path);
        if (key && bucket) r2Deletes.push(bucket.delete(key).catch(() => {}));
      }
    }
    await db.batch(stmts);
    if (r2Deletes.length > 0) await Promise.all(r2Deletes);
    return items.length;
  }

  async function saveStockImage(accountId, itemId, mimeType, imageData, updatedAt = now()) {
    if (!SAFE_ACCOUNT_ID.test(accountId) || !Object.hasOwn(IMAGE_EXTENSIONS, mimeType) || !imageData || imageData.length === 0 || imageData.length > MAX_PROFILE_IMAGE_BYTES) {
      return false;
    }
    const itemRow = await db.prepare('SELECT account_id, id, name, payload_ciphertext FROM stock_items WHERE account_id = ? AND id = ?')
      .bind(accountId, itemId).first();
    if (!itemRow) return false;
    const decItem = decryptStockRow(itemRow);
    const usedRow = await db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN file_bytes > 0 THEN file_bytes ELSE length(image_data) END), 0) AS bytes
      FROM stock_images WHERE account_id = ? AND item_id <> ?
    `).bind(accountId, itemId).first();
    if (Number(usedRow?.bytes || 0) + imageData.length > MAX_STOCK_IMAGE_STORAGE_BYTES) return 'quota';

    const safeId = itemId.replace(/[^A-Za-z0-9_-]/g, '_');
    const safeName = decItem.name ? decItem.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) : '';
    const ext = IMAGE_EXTENSIONS[mimeType];
    const fileName = safeName ? `${safeName}-${safeId}.${ext}` : `stock-${safeId}.${ext}`;
    const relativePath = `${accountId}/stocks/${fileName}`;

    const prev = await db.prepare('SELECT storage_path FROM stock_images WHERE account_id = ? AND item_id = ?')
      .bind(accountId, itemId).first();
    if (bucket) {
      await bucket.put(r2KeyFor(relativePath), imageData, { httpMetadata: { contentType: mimeType } });
      if (prev?.storage_path && prev.storage_path !== relativePath) {
        await bucket.delete(r2KeyFor(prev.storage_path)).catch(() => {});
      }
    }
    await db.prepare(`
      INSERT INTO stock_images (account_id, item_id, mime_type, image_data, storage_path, file_bytes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, item_id) DO UPDATE SET
        mime_type = excluded.mime_type,
        image_data = excluded.image_data,
        storage_path = excluded.storage_path,
        file_bytes = excluded.file_bytes,
        updated_at = excluded.updated_at
    `).bind(accountId, itemId, mimeType, new Uint8Array(0), relativePath, imageData.length, updatedAt).run();
    return true;
  }

  async function readBinaryFromR2OrBlob(storagePath, blob, aad) {
    if (bucket && storagePath) {
      const obj = await bucket.get(r2KeyFor(storagePath));
      if (obj) {
        const bytes = new Uint8Array(await obj.arrayBuffer());
        if (bytes.length > 0) return bytes;
      }
    }
    if (blob && blob.length > 0) {
      return vault.decryptBlob(blob, aad);
    }
    return new Uint8Array(0);
  }

  async function getStockImage(accountId, itemId) {
    let row = null;
    if (accountId) {
      row = await db.prepare(
        'SELECT account_id AS accountId, mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath FROM stock_images WHERE account_id = ? AND item_id = ?',
      ).bind(accountId, itemId).first();
    }
    if (!row && (!accountId || itemId.startsWith('sample_'))) {
      row = await db.prepare(
        'SELECT account_id AS accountId, mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath FROM stock_images WHERE item_id = ? LIMIT 1',
      ).bind(itemId).first();
    }
    if (!row) return null;
    const owner = row.accountId || accountId;
    const finalData = await readBinaryFromR2OrBlob(row.storagePath, row.imageData, `stock-image:${owner}:${itemId}`);
    if (!finalData || finalData.length === 0) return null;
    return { mimeType: detectImageMimeType(finalData) || row.mimeType, imageData: finalData };
  }

  async function saveProfileImage(accountId, imageType, mimeType, imageData, updatedAt = now()) {
    if (!SAFE_ACCOUNT_ID.test(accountId) || !['personal', 'shop'].includes(imageType) || !Object.hasOwn(IMAGE_EXTENSIONS, mimeType) || !imageData || imageData.length === 0 || imageData.length > MAX_PROFILE_IMAGE_BYTES) {
      return null;
    }
    const account = await db.prepare('SELECT 1 AS found FROM accounts WHERE id = ?').bind(accountId).first();
    if (!account) return null;
    const entryId = randomUUID();
    const isoStamp = new Date(updatedAt).toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 19);
    const shortId = entryId.replace(/-/g, '').slice(0, 8);
    const fileName = `${imageType}-${isoStamp}-${shortId}.${IMAGE_EXTENSIONS[mimeType]}`;
    const relativePath = `${accountId}/${fileName}`;
    if (bucket) {
      await bucket.put(r2KeyFor(relativePath), imageData, { httpMetadata: { contentType: mimeType } });
    }
    await db.batch([
      db.prepare(`
        INSERT INTO account_profile_image_collection
          (id, account_id, image_type, mime_type, image_data, storage_path, file_bytes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(entryId, accountId, imageType, mimeType, new Uint8Array(0), relativePath, imageData.length, updatedAt),
      db.prepare(`
        INSERT INTO account_profile_images
          (account_id, image_type, mime_type, image_data, storage_path, file_bytes, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          image_type = excluded.image_type,
          mime_type = excluded.mime_type,
          image_data = excluded.image_data,
          storage_path = excluded.storage_path,
          file_bytes = excluded.file_bytes,
          updated_at = excluded.updated_at
      `).bind(accountId, imageType, mimeType, new Uint8Array(0), relativePath, imageData.length, updatedAt),
    ]);
    const cnt = await db.prepare('SELECT COUNT(*) AS cnt FROM account_profile_image_collection WHERE account_id = ?')
      .bind(accountId).first();
    return {
      id: entryId,
      imageType,
      mimeType,
      storage: 'teledrive',
      storagePath: relativePath,
      collectionCount: Number(cnt?.cnt || 0),
    };
  }

  async function listProfileImageCollection(accountId) {
    const active = await db.prepare('SELECT storage_path AS storagePath, updated_at AS updatedAt FROM account_profile_images WHERE account_id = ?').bind(accountId).first();
    const { results } = await db.prepare(`
      SELECT id, image_type AS imageType, mime_type AS mimeType, storage_path AS storagePath, created_at AS createdAt
      FROM account_profile_image_collection WHERE account_id = ? ORDER BY created_at DESC, rowid DESC
    `).bind(accountId).all();
    return (results || []).map((row) => ({
      id: row.id,
      imageType: row.imageType,
      mimeType: row.mimeType,
      storagePath: row.storagePath ?? null,
      createdAt: Number(row.createdAt),
      isActive: Boolean(active && (row.storagePath ? active.storagePath === row.storagePath : Number(active.updatedAt) === Number(row.createdAt))),
    }));
  }

  async function getProfileImage(accountId, entryId = null) {
    const row = entryId
      ? await db.prepare('SELECT image_type AS imageType, mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath FROM account_profile_image_collection WHERE account_id = ? AND id = ?')
          .bind(accountId, entryId).first()
      : await db.prepare('SELECT image_type AS imageType, mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath FROM account_profile_images WHERE account_id = ?')
          .bind(accountId).first();
    if (!row) return null;
    const bytes = await readBinaryFromR2OrBlob(
      row.storagePath,
      row.imageData,
      entryId ? `profile-collection:${accountId}` : `profile-image:${accountId}`,
    );
    if (!bytes || bytes.length === 0) return null;
    return {
      imageType: row.imageType,
      mimeType: row.mimeType,
      imageData: bytes,
      storagePath: row.storagePath ?? null,
    };
  }

  async function removeProfileImage(accountId) {
    const row = await db.prepare('SELECT storage_path AS storagePath, updated_at AS updatedAt FROM account_profile_images WHERE account_id = ?')
      .bind(accountId).first();
    if (!row) return 0;
    const stmts = [db.prepare('DELETE FROM account_profile_images WHERE account_id = ?').bind(accountId)];
    if (row.storagePath) {
      stmts.push(db.prepare('DELETE FROM account_profile_image_collection WHERE account_id = ? AND storage_path = ?').bind(accountId, row.storagePath));
    } else if (row.updatedAt !== undefined) {
      stmts.push(db.prepare('DELETE FROM account_profile_image_collection WHERE account_id = ? AND storage_path IS NULL AND created_at = ?').bind(accountId, row.updatedAt));
    }
    const res = await db.batch(stmts);
    if (bucket && row.storagePath) await bucket.delete(r2KeyFor(row.storagePath)).catch(() => {});
    return Number(res[0]?.meta?.changes || 1);
  }

  async function saveSecurityCapture(accountId, mimeType, imageData, seq = 1, capturedAt = now()) {
    if (!SAFE_ACCOUNT_ID.test(accountId) || !Object.hasOwn(IMAGE_EXTENSIONS, mimeType) || !imageData || imageData.length === 0 || imageData.length > MAX_PROFILE_IMAGE_BYTES) {
      return null;
    }
    const account = await db.prepare('SELECT 1 AS found FROM accounts WHERE id = ?').bind(accountId).first();
    if (!account) return null;
    const entryId = randomUUID();
    const createdAt = now();
    const safeSeq = Math.max(1, Math.min(10, Number(seq) || 1));
    const isoStamp = new Date(capturedAt).toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 19);
    const shortId = entryId.replace(/-/g, '').slice(0, 8);
    const fileName = `security-${isoStamp}-${safeSeq}-${shortId}.${IMAGE_EXTENSIONS[mimeType]}`;
    const relativePath = `${accountId}/${fileName}`;
    if (bucket) {
      await bucket.put(r2KeyFor(relativePath), imageData, { httpMetadata: { contentType: mimeType } });
    }
    await db.prepare(`
      INSERT INTO account_security_captures
        (id, account_id, mime_type, image_data, storage_path, file_bytes, seq, captured_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(entryId, accountId, mimeType, new Uint8Array(0), relativePath, imageData.length, safeSeq, capturedAt, createdAt).run();
    return {
      id: entryId,
      storage: 'teledrive',
      storagePath: relativePath,
      fileName,
      seq: safeSeq,
      capturedAt,
    };
  }

  async function listSecurityCaptures(accountId, limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const { results } = await db.prepare(`
      SELECT id, mime_type AS mimeType, storage_path AS storagePath, seq, captured_at AS capturedAt, created_at AS createdAt
      FROM account_security_captures WHERE account_id = ? ORDER BY created_at DESC, seq ASC LIMIT ?
    `).bind(accountId, safeLimit).all();
    return (results || []).map((row) => ({
      id: row.id,
      mimeType: row.mimeType,
      storagePath: row.storagePath ?? null,
      seq: Number(row.seq),
      capturedAt: Number(row.capturedAt),
      createdAt: Number(row.createdAt),
    }));
  }

  async function getSecurityCaptureImage(accountId, captureId) {
    if (!SAFE_ACCOUNT_ID.test(accountId)) return null;
    const row = await db.prepare(
      'SELECT mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath FROM account_security_captures WHERE account_id = ? AND id = ?',
    ).bind(accountId, captureId).first();
    if (!row) return null;
    const bytes = await readBinaryFromR2OrBlob(row.storagePath, row.imageData, `security-capture:${accountId}`);
    if (!bytes || bytes.length === 0) return null;
    return { mimeType: row.mimeType, imageData: bytes };
  }

  async function getStorageUsage(accountId) {
    const stockRow = await db.prepare(
      'SELECT COALESCE(SUM(CASE WHEN file_bytes > 0 THEN file_bytes ELSE length(image_data) END), 0) AS bytes, COUNT(*) AS count FROM stock_images WHERE account_id = ?',
    ).bind(accountId).first();
    const profRow = await db.prepare(
      'SELECT COALESCE(SUM(CASE WHEN file_bytes > 0 THEN file_bytes ELSE length(image_data) END), 0) AS bytes, COUNT(*) AS count FROM account_profile_image_collection WHERE account_id = ?',
    ).bind(accountId).first();
    const stockBytes = Number(stockRow?.bytes || 0);
    const profileBytes = Number(profRow?.bytes || 0);
    return {
      quotaBytes: MAX_STOCK_IMAGE_STORAGE_BYTES,
      usedBytes: stockBytes,
      remainingBytes: Math.max(0, MAX_STOCK_IMAGE_STORAGE_BYTES - stockBytes),
      stockBytes,
      stockImageCount: Number(stockRow?.count || 0),
      profileBytes,
      profileImageCount: Number(profRow?.count || 0),
    };
  }

  async function walkTeleDriveStats() {
    if (!bucket) return { teledriveConfigured: false, exists: false, fileCount: 0, totalBytes: 0 };
    let cursor;
    let fileCount = 0;
    let totalBytes = 0;
    do {
      const page = await bucket.list({ prefix: 'teledrive/', limit: 1000, cursor });
      for (const obj of page.objects || []) {
        fileCount += 1;
        totalBytes += Number(obj.size || 0);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return { teledriveConfigured: true, exists: true, fileCount, totalBytes };
  }

  async function updateAccountPreferences(accountId, { marketingOptIn } = {}) {
    await db.prepare('UPDATE accounts SET marketing_opt_in = ? WHERE id = ?').bind(marketingOptIn ? 1 : 0, accountId).run();
    const row = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first();
    return row ? publicProfile(row) : null;
  }

  async function updateReferralLocation(accountId, county) {
    const row = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first();
    if (!row) return null;
    const normalizedCounty = normalizeKenyanCounty(county);
    if (!normalizedCounty) return null;
    const dec = decryptAccountRow(row);
    const earned = await db.prepare('SELECT COUNT(*) AS count FROM referral_rewards WHERE referrer_account_id = ?').bind(accountId).first();
    if (Number(earned?.count || 0) > 0 && hasReferralLocation(row.country, dec.county) &&
      normalizedLocationPart(dec.county) !== normalizedLocationPart(normalizedCounty)) {
      return false;
    }
    await db.prepare(`
      UPDATE accounts SET country = 'Kenya', county = ?, county_ciphertext = ?, county_detected = 1 WHERE id = ?
    `).bind(REDACTED_TEXT, vault.encryptText(normalizedCounty, `account:${accountId}:county`), accountId).run();
    const updated = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first();
    return updated ? publicProfile(updated) : null;
  }

  async function getReferralSummary(accountId) {
    const row = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first();
    if (!row) return null;
    let code = row.referral_code;
    if (!code) {
      code = await generateUniqueReferralCode();
      await db.prepare('UPDATE accounts SET referral_code = ? WHERE id = ?').bind(code, accountId).run();
      row.referral_code = code;
    }
    const totals = await db.prepare(
      'SELECT COUNT(*) AS referralCount, COALESCE(SUM(points), 0) AS totalPoints FROM referral_rewards WHERE referrer_account_id = ?',
    ).bind(accountId).first();
    const { results: recentRows } = await db.prepare(`
      SELECT a.id AS accountId, a.shop_name AS shopName, a.shop_name_ciphertext AS shopNameCiphertext,
        a.county AS county, a.county_ciphertext AS countyCiphertext, r.points, r.created_at AS createdAt
      FROM referral_rewards r JOIN accounts a ON a.id = r.referred_account_id
      WHERE r.referrer_account_id = ? ORDER BY r.created_at DESC LIMIT 20
    `).bind(accountId).all();
    const user = publicProfile(row);
    return {
      referralCode: code,
      locationConfigured: Boolean(user.county),
      county: user.county,
      totalPoints: Number(totals?.totalPoints || 0),
      referralCount: Number(totals?.referralCount || 0),
      referrals: (recentRows || []).map((entry) => {
        const dec = decryptAccountRow({
          id: entry.accountId,
          shop_name: entry.shopName,
          shop_name_ciphertext: entry.shopNameCiphertext,
          county: entry.county,
          county_ciphertext: entry.countyCiphertext,
        });
        return { shopName: dec.shopName, county: dec.county, points: Number(entry.points), createdAt: Number(entry.createdAt) };
      }),
    };
  }

  function resolveOverviewWindow({ nowMs, range = '6m', from = '', to = '', months = null }) {
    const endDate = new Date(nowMs);
    const utcDayEnd = (y, m, d) => Date.UTC(y, m, d, 23, 59, 59, 999);
    const utcDayStart = (y, m, d) => Date.UTC(y, m, d, 0, 0, 0, 0);
    const parseIsoDate = (raw) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw || '').trim());
      if (!m) return null;
      const y = Number(m[1]); const mo = Number(m[2]) - 1; const d = Number(m[3]);
      const probe = new Date(Date.UTC(y, mo, d));
      if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo || probe.getUTCDate() !== d) return null;
      return { year: y, month: mo, day: d };
    };
    const buildDailyBuckets = (startMs, endMs) => {
      const list = [];
      for (let t = startMs; t <= endMs; t += 86400000) {
        const dt = new Date(t);
        list.push({
          key: dt.toISOString().slice(0, 10),
          label: dt.toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
          startMs: t,
          endMs: t + 86400000 - 1,
          count: 0,
        });
      }
      return list;
    };
    const buildMonthlyBuckets = (sY, sM, eY, eM) => {
      const list = [];
      let y = sY; let m = sM;
      while (y < eY || (y === eY && m <= eM)) {
        const bStart = Date.UTC(y, m, 1, 0, 0, 0, 0);
        const bEnd = Date.UTC(y, m + 1, 0, 23, 59, 59, 999);
        const d = new Date(bStart);
        list.push({
          key: `${y}-${String(m + 1).padStart(2, '0')}`,
          label: `${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${String(y).slice(2)}`,
          startMs: bStart,
          endMs: bEnd,
          count: 0,
        });
        m += 1;
        if (m >= 12) { m = 0; y += 1; }
      }
      return list;
    };

    const allowed = new Set(['7d', '30d', '90d', '6m', '12m', 'all', 'custom']);
    let rangeKey = allowed.has(range) ? range : '6m';
    if (!range && months != null) {
      const mc = Number(months);
      if (mc === 1) rangeKey = '30d';
      else if (mc === 3) rangeKey = '90d';
      else if (mc === 12) rangeKey = '12m';
      else rangeKey = '6m';
    }
    if (rangeKey === 'custom') {
      const f = parseIsoDate(from); const t = parseIsoDate(to);
      if (f && t) {
        const sMs = utcDayStart(f.year, f.month, f.day);
        const eMs = utcDayEnd(t.year, t.month, t.day);
        if (sMs <= eMs) {
          const days = Math.max(1, Math.round((eMs - sMs + 1) / 86400000));
          const capped = days <= 1095 ? days : 1095;
          const adjStart = eMs + 1 - capped * 86400000;
          const sd = new Date(adjStart);
          const buckets = capped <= 62 ? buildDailyBuckets(adjStart, eMs) : buildMonthlyBuckets(sd.getUTCFullYear(), sd.getUTCMonth(), t.year, t.month);
          return { range: 'custom', label: `${sd.toISOString().slice(0, 10)} → ${new Date(eMs).toISOString().slice(0, 10)}`, fromDate: sd.toISOString().slice(0, 10), toDate: new Date(eMs).toISOString().slice(0, 10), granularity: capped <= 62 ? 'day' : 'month', startMs: adjStart, endMs: eMs, buckets };
        }
      }
      rangeKey = '6m';
    }
    const ey = endDate.getUTCFullYear(); const em = endDate.getUTCMonth(); const ed = endDate.getUTCDate();
    const endMs = utcDayEnd(ey, em, ed);
    if (rangeKey === '7d' || rangeKey === '30d') {
      const span = rangeKey === '7d' ? 7 : 30;
      const startMs = endMs + 1 - span * 86400000;
      return { range: rangeKey, label: rangeKey === '7d' ? 'Last 7 days' : 'Last 30 days', fromDate: new Date(startMs).toISOString().slice(0, 10), toDate: new Date(endMs).toISOString().slice(0, 10), granularity: 'day', startMs, endMs, buckets: buildDailyBuckets(startMs, endMs) };
    }
    if (rangeKey === '90d' || rangeKey === '6m' || rangeKey === '12m') {
      const span = rangeKey === '90d' ? 3 : rangeKey === '12m' ? 12 : 6;
      const sd = new Date(Date.UTC(ey, em - (span - 1), 1));
      const startMs = sd.getTime();
      return { range: rangeKey, label: rangeKey === '90d' ? 'Last 3 months' : rangeKey === '12m' ? 'Last 12 months' : 'Last 6 months', fromDate: sd.toISOString().slice(0, 10), toDate: new Date(endMs).toISOString().slice(0, 10), granularity: 'month', startMs, endMs, buckets: buildMonthlyBuckets(sd.getUTCFullYear(), sd.getUTCMonth(), ey, em) };
    }
    const sd = new Date(Date.UTC(ey, em - 11, 1));
    return { range: 'all', label: 'All time', fromDate: '', toDate: new Date(endMs).toISOString().slice(0, 10), granularity: 'month', startMs: 0, endMs, buckets: buildMonthlyBuckets(sd.getUTCFullYear(), sd.getUTCMonth(), ey, em) };
  }

  async function adminOverview({ nowMs = now(), range = '6m', from = '', to = '', months = null } = {}) {
    const windowInfo = resolveOverviewWindow({ nowMs, range, from, to, months });
    const devicesByAccount = await deviceSummaryByAccount();
    const { results: accRows } = await db.prepare(`
      SELECT id, name, shop_name, name_ciphertext, shop_name_ciphertext,
        phone, phone_ciphertext, email, county, county_ciphertext,
        referral_code AS referralCode, marketing_opt_in AS marketingOptIn,
        last_seen_at AS lastSeenAt, last_app_version_code AS lastAppVersionCode,
        status, created_at AS createdAt
      FROM accounts ORDER BY created_at DESC
    `).all();
    const allAccounts = (accRows || []).map((row) => {
      const acc = decryptAccountRow(row);
      const install = resolveInstallInfo(row, devicesByAccount.get(row.id));
      const createdAtMs = Date.parse(row.createdAt);
      return {
        id: row.id,
        name: acc.name,
        shopName: acc.shopName,
        phone: acc.phone,
        email: row.email,
        county: acc.county,
        referralCode: row.referralCode ?? '',
        marketingOptIn: row.marketingOptIn !== 0,
        ...install,
        status: row.status,
        createdAt: row.createdAt,
        createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
      };
    });
    const inRange = allAccounts.filter((a) => a.createdAtMs >= windowInfo.startMs && a.createdAtMs <= windowInfo.endMs);
    const inRangeIds = new Set(inRange.map((a) => a.id));
    for (const acc of inRange) {
      for (const b of windowInfo.buckets) {
        if (acc.createdAtMs >= b.startMs && acc.createdAtMs <= b.endMs) { b.count += 1; break; }
      }
    }
    const { results: stockRows } = await db.prepare(`
      SELECT s.*, a.shop_name, a.shop_name_ciphertext FROM stock_items s JOIN accounts a ON a.id = s.account_id
    `).all();
    const productCountByAccount = new Map();
    const summarizeStock = (filterSet) => {
      let products = 0; let unitsOnHand = 0; let unitsSold = 0; let outOfStock = 0; let lowStock = 0;
      const candidates = [];
      for (const row of stockRows || []) {
        if (!filterSet) productCountByAccount.set(row.account_id, (productCountByAccount.get(row.account_id) ?? 0) + 1);
        if (filterSet && !filterSet.has(row.account_id)) continue;
        const item = decryptStockRow(row);
        const acc = decryptAccountRow({ id: row.account_id, shop_name: row.shop_name, shop_name_ciphertext: row.shop_name_ciphertext });
        products += 1; unitsOnHand += item.stockRemaining; unitsSold += item.unitsSold;
        if (item.stockRemaining === 0) outOfStock += 1;
        else if (item.stockRemaining <= item.reorderLevel) lowStock += 1;
        if (item.stockRemaining <= item.reorderLevel) {
          candidates.push({ name: item.name, category: item.category, stockRemaining: item.stockRemaining, reorderLevel: item.reorderLevel, shopName: acc.shopName });
        }
      }
      candidates.sort((a, b) => (a.stockRemaining === 0 ? 0 : 1) - (b.stockRemaining === 0 ? 0 : 1) || a.stockRemaining - b.stockRemaining || a.name.localeCompare(b.name));
      return { products, unitsOnHand, unitsSold, outOfStock, lowStock, lowStockItems: candidates.slice(0, 8) };
    };
    const allStock = summarizeStock(null);
    const rangeStock = windowInfo.range === 'all' ? allStock : summarizeStock(inRangeIds);
    const { results: refRows } = await db.prepare(`
      SELECT r.points, r.created_at AS createdAt,
        referrer.id AS referrerId, referrer.shop_name AS referrerShop, referrer.shop_name_ciphertext AS referrerShopCiphertext,
        referred.id AS referredId, referred.shop_name AS referredShop, referred.shop_name_ciphertext AS referredShopCiphertext
      FROM referral_rewards r
      JOIN accounts referrer ON referrer.id = r.referrer_account_id
      JOIN accounts referred ON referred.id = r.referred_account_id
      ORDER BY r.created_at DESC
    `).all();
    const allReferrals = (refRows || []).map((row) => ({
      points: Number(row.points),
      createdAt: Number(row.createdAt),
      referrerShop: decryptAccountRow({ id: row.referrerId, shop_name: row.referrerShop, shop_name_ciphertext: row.referrerShopCiphertext }).shopName,
      referredShop: decryptAccountRow({ id: row.referredId, shop_name: row.referredShop, shop_name_ciphertext: row.referredShopCiphertext }).shopName,
    }));
    const inRangeRefs = allReferrals.filter((r) => r.createdAt >= windowInfo.startMs && r.createdAt <= windowInfo.endMs);
    const summarizeAccs = (list) => ({
      shops: list.length,
      activeUsers: list.filter((a) => a.status === 'active').length,
      suspendedUsers: list.filter((a) => a.status === 'suspended').length,
      installedAccounts: list.filter((a) => a.installStatus === 'installed').length,
      uninstalledAccounts: list.filter((a) => a.installStatus === 'uninstalled').length,
    });
    const rAcc = summarizeAccs(inRange);
    const aAcc = summarizeAccs(allAccounts);
    return {
      period: { range: windowInfo.range, label: windowInfo.label, fromDate: windowInfo.fromDate, toDate: windowInfo.toDate, granularity: windowInfo.granularity },
      totals: { ...rAcc, products: rangeStock.products, unitsOnHand: rangeStock.unitsOnHand, unitsSold: rangeStock.unitsSold, outOfStock: rangeStock.outOfStock, lowStock: rangeStock.lowStock, referrals: inRangeRefs.length, referralPoints: inRangeRefs.reduce((s, r) => s + r.points, 0) },
      allTimeTotals: { ...aAcc, products: allStock.products, unitsOnHand: allStock.unitsOnHand, unitsSold: allStock.unitsSold, outOfStock: allStock.outOfStock, lowStock: allStock.lowStock, referrals: allReferrals.length, referralPoints: allReferrals.reduce((s, r) => s + r.points, 0) },
      signups: windowInfo.buckets.map(({ key, label, count }) => ({ key, label, count })),
      recentShops: inRange.slice(0, 6).map((acc) => ({ ...acc, productCount: productCountByAccount.get(acc.id) ?? 0 })),
      lowStockItems: rangeStock.lowStockItems,
      recentReferrals: inRangeRefs.slice(0, 6),
    };
  }

  async function adminUsers(search = '', { status = 'all', limit = 60, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 60);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const statusFilter = ['active', 'suspended'].includes(status) ? status : 'all';
    const devicesByAccount = await deviceSummaryByAccount();
    const { results: stockRows } = await db.prepare('SELECT account_id, id, stock_remaining, payload_ciphertext FROM stock_items').all();
    const stockStats = new Map();
    for (const r of stockRows || []) {
      const dec = decryptStockRow(r);
      const cur = stockStats.get(r.account_id) || { productCount: 0, unitsOnHand: 0 };
      cur.productCount += 1; cur.unitsOnHand += dec.stockRemaining;
      stockStats.set(r.account_id, cur);
    }
    const { results: refRows } = await db.prepare('SELECT referrer_account_id AS id, COALESCE(SUM(points), 0) AS pts, COUNT(*) AS cnt FROM referral_rewards GROUP BY referrer_account_id').all();
    const refMap = new Map((refRows || []).map((r) => [r.id, { points: Number(r.pts || 0), count: Number(r.cnt || 0) }]));
    const { results: rows } = await db.prepare('SELECT * FROM accounts ORDER BY created_at DESC').all();
    const all = (rows || []).map((row) => {
      const acc = decryptAccountRow(row);
      const install = resolveInstallInfo(row, devicesByAccount.get(row.id));
      const st = stockStats.get(row.id) || { productCount: 0, unitsOnHand: 0 };
      const rf = refMap.get(row.id) || { points: 0, count: 0 };
      return {
        id: row.id, name: acc.name, shopName: acc.shopName, email: row.email, phone: acc.phone,
        country: row.country, county: acc.county, referralCode: row.referral_code ?? '',
        marketingOptIn: row.marketing_opt_in !== 0, ...install,
        status: row.status, createdAt: row.created_at,
        productCount: st.productCount, unitsOnHand: st.unitsOnHand,
        referralPoints: rf.points, referralCount: rf.count,
      };
    }).filter((entry) => {
      if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
      if (!term) return true;
      return entry.name.toLowerCase().includes(term) || entry.shopName.toLowerCase().includes(term) || entry.email.toLowerCase().includes(term) || entry.phone.toLowerCase().includes(term) || entry.county.toLowerCase().includes(term);
    });
    return { items: all.slice(safeOffset, safeOffset + safeLimit), total: all.length, limit: safeLimit, offset: safeOffset };
  }

  async function adminUserDetails(accountId) {
    const row = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first();
    if (!row) return null;
    const dec = decryptAccountRow(row);
    const install = resolveInstallInfo(row, (await deviceSummaryByAccount()).get(accountId));
    const user = {
      id: dec.id, name: dec.name, shopName: dec.shopName, email: row.email, phone: dec.phone,
      phoneHash: row.phone_hash, country: row.country, county: dec.county,
      countyDetected: row.county_detected === 1, referralCode: row.referral_code,
      marketingOptIn: row.marketing_opt_in !== 0, cookiesAcceptedAt: row.cookies_accepted_at ?? '',
      ...install, createdAt: row.created_at, status: row.status,
    };
    const imgRows = (await db.prepare('SELECT item_id FROM stock_images WHERE account_id = ?').bind(accountId).all()).results || [];
    const imgSet = new Set(imgRows.map((r) => r.item_id));
    const stock = (await listStock(accountId)).map((item) => ({ ...item, hasImage: imgSet.has(item.id) ? 1 : 0 })).sort((a, b) => a.name.localeCompare(b.name));
    const { results: refs } = await db.prepare(`
      SELECT r.id, r.points, r.created_at AS createdAt,
        CASE WHEN r.referrer_account_id = ? THEN 'invited' ELSE 'referred' END AS direction,
        other.id AS otherId, other.name AS otherName, other.shop_name AS otherShop,
        other.name_ciphertext AS otherNameCiphertext, other.shop_name_ciphertext AS otherShopCiphertext,
        other.phone_ciphertext AS otherPhoneCiphertext, other.phone AS otherPhone,
        other.county_ciphertext AS otherCountyCiphertext, other.county AS otherCounty,
        other.referral_code AS otherReferralCode, other.marketing_opt_in AS otherMarketingOptIn,
        other.email AS otherEmail
      FROM referral_rewards r JOIN accounts other ON other.id = CASE WHEN r.referrer_account_id = ? THEN r.referred_account_id ELSE r.referrer_account_id END
      WHERE r.referrer_account_id = ? OR r.referred_account_id = ? ORDER BY r.created_at DESC
    `).bind(accountId, accountId, accountId, accountId).all();
    const extra = await db.prepare(`
      SELECT (SELECT COUNT(*) FROM sessions WHERE account_id = ?) AS sessionCount,
        (SELECT COUNT(*) FROM stock_images WHERE account_id = ?) AS imageCount
    `).bind(accountId, accountId).first();
    return {
      user,
      stock,
      referrals: (refs || []).map((r) => {
        const od = decryptAccountRow({
          id: r.otherId, name: r.otherName, name_ciphertext: r.otherNameCiphertext,
          shop_name: r.otherShop, shop_name_ciphertext: r.otherShopCiphertext,
          phone_ciphertext: r.otherPhoneCiphertext, phone: r.otherPhone,
          county_ciphertext: r.otherCountyCiphertext, county: r.otherCounty,
        });
        return {
          id: r.id, points: Number(r.points), createdAt: Number(r.createdAt), direction: r.direction,
          otherId: r.otherId, otherName: od.name, otherShop: od.shopName, otherEmail: r.otherEmail,
          otherPhone: od.phone, otherCounty: od.county, otherReferralCode: r.otherReferralCode ?? '',
          otherMarketingOptIn: r.otherMarketingOptIn !== 0,
        };
      }),
      activity: {
        sessionCount: Number(extra?.sessionCount || 0),
        deviceCount: install.installedDeviceCount,
        installedDeviceCount: install.installedDeviceCount,
        uninstalledDeviceCount: install.uninstalledDeviceCount,
        installStatus: install.installStatus,
        installCheckedAt: install.installCheckedAt,
        lastSeenAt: install.lastSeenAt,
        imageCount: Number(extra?.imageCount || 0),
      },
    };
  }

  async function setCustomerStatus(accountId, status) {
    if (!['active', 'suspended'].includes(status)) return false;
    const res = await db.prepare('UPDATE accounts SET status = ? WHERE id = ?').bind(status, accountId).run();
    if (Number(res?.meta?.changes || 0) === 1 && status === 'suspended') {
      await db.batch([
        db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(accountId),
        db.prepare('DELETE FROM notification_devices WHERE account_id = ?').bind(accountId),
      ]);
      return true;
    }
    return Number(res?.meta?.changes || 0) === 1;
  }

  async function adminShopsDirectory(search = '', { county = '', limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const countyFilter = String(county).trim().slice(0, 80).toLowerCase();
    const devicesByAccount = await deviceSummaryByAccount();
    const { results: stockRows } = await db.prepare('SELECT * FROM stock_items').all();
    const stockByAcc = new Map();
    for (const r of stockRows || []) {
      const list = stockByAcc.get(r.account_id) || [];
      list.push(decryptStockRow(r));
      stockByAcc.set(r.account_id, list);
    }
    const imgCounts = new Map(((await db.prepare('SELECT account_id AS a, COUNT(*) AS c FROM stock_images GROUP BY account_id').all()).results || []).map((r) => [r.a, Number(r.c || 0)]));
    const refPts = new Map(((await db.prepare('SELECT referrer_account_id AS a, COALESCE(SUM(points),0) AS p FROM referral_rewards GROUP BY referrer_account_id').all()).results || []).map((r) => [r.a, Number(r.p || 0)]));
    const { results: accRows } = await db.prepare('SELECT * FROM accounts ORDER BY created_at DESC').all();
    const allShops = (accRows || []).map((row) => {
      const acc = decryptAccountRow(row);
      const items = stockByAcc.get(row.id) || [];
      let unitsOnHand = 0; let unitsSold = 0; let stockValue = 0; let lowStockCount = 0;
      for (const it of items) {
        unitsOnHand += it.stockRemaining; unitsSold += it.unitsSold; stockValue += it.stockRemaining * it.price;
        if (it.stockRemaining <= it.reorderLevel) lowStockCount += 1;
      }
      return {
        id: row.id, name: acc.name, shopName: acc.shopName, email: row.email, phone: acc.phone,
        country: row.country || 'Kenya', county: acc.county || '', referralCode: row.referral_code ?? '',
        marketingOptIn: row.marketing_opt_in !== 0, status: row.status,
        ...resolveInstallInfo(row, devicesByAccount.get(row.id)),
        productCount: items.length, unitsOnHand, unitsSold,
        stockValue: Math.round(stockValue * 100) / 100, lowStockCount,
        imageCount: imgCounts.get(row.id) ?? 0, referralPoints: refPts.get(row.id) ?? 0,
        createdAt: row.created_at,
      };
    });
    const countyAgg = new Map(); let totalStockValue = 0; let totalProducts = 0;
    for (const s of allShops) {
      totalStockValue += s.stockValue; totalProducts += s.productCount;
      const k = s.county || 'Unspecified';
      const cur = countyAgg.get(k) || { county: k, shops: 0, products: 0, unitsSold: 0 };
      cur.shops += 1; cur.products += s.productCount; cur.unitsSold += s.unitsSold;
      countyAgg.set(k, cur);
    }
    const countyBreakdown = [...countyAgg.values()].sort((a, b) => b.shops - a.shops || b.products - a.products);
    const filtered = allShops.filter((s) => {
      if (countyFilter && countyFilter !== 'all' && (s.county || 'unspecified').toLowerCase() !== countyFilter) return false;
      if (!term) return true;
      return s.shopName.toLowerCase().includes(term) || s.name.toLowerCase().includes(term) || s.email.toLowerCase().includes(term) || s.county.toLowerCase().includes(term) || s.phone.toLowerCase().includes(term);
    });
    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit),
      total: filtered.length, limit: safeLimit, offset: safeOffset,
      countyBreakdown: countyBreakdown.slice(0, 12), counties: countyBreakdown.map((c) => c.county),
      summary: { totalShops: allShops.length, countiesActive: countyBreakdown.filter((c) => c.county !== 'Unspecified').length, totalStockValue: Math.round(totalStockValue * 100) / 100, totalProducts },
    };
  }

  async function adminInventory(search = '', { limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const { results } = await db.prepare(`
      SELECT s.*, a.shop_name, a.shop_name_ciphertext, a.email AS accountEmail,
        EXISTS(SELECT 1 FROM stock_images i WHERE i.account_id = s.account_id AND i.item_id = s.id) AS hasImage
      FROM stock_items s JOIN accounts a ON a.id = s.account_id
    `).all();
    const rows = (results || []).map((row) => {
      const item = decryptStockRow(row);
      const acc = decryptAccountRow({ id: row.account_id, shop_name: row.shop_name, shop_name_ciphertext: row.shop_name_ciphertext });
      const status = item.stockRemaining === 0 ? 'Out of stock' : item.stockRemaining <= item.reorderLevel ? 'Low stock' : 'In stock';
      return { ...item, shopName: acc.shopName, accountEmail: row.accountEmail, hasImage: Number(row.hasImage) > 0, status };
    }).filter((e) => !term || e.name.toLowerCase().includes(term) || e.category.toLowerCase().includes(term) || e.sku.toLowerCase().includes(term) || e.shopName.toLowerCase().includes(term) || e.accountEmail.toLowerCase().includes(term))
      .sort((a, b) => (a.stockRemaining === 0 ? 0 : a.stockRemaining <= a.reorderLevel ? 1 : 2) - (b.stockRemaining === 0 ? 0 : b.stockRemaining <= b.reorderLevel ? 1 : 2) || a.stockRemaining - b.stockRemaining || a.name.localeCompare(b.name));
    return { items: rows.slice(safeOffset, safeOffset + safeLimit), total: rows.length, limit: safeLimit, offset: safeOffset };
  }

  async function adminReferrals(search = '', { limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const { results } = await db.prepare(`
      SELECT r.id, r.points, r.created_at AS createdAt,
        referrer.id AS referrerId, referrer.name AS referrerName, referrer.name_ciphertext AS referrerNameCiphertext,
        referrer.shop_name AS referrerShop, referrer.shop_name_ciphertext AS referrerShopCiphertext,
        referrer.phone_ciphertext AS referrerPhoneCiphertext, referrer.phone AS referrerPhone,
        referrer.county_ciphertext AS referrerCountyCiphertext, referrer.county AS referrerCounty,
        referrer.referral_code AS referrerCode, referrer.marketing_opt_in AS referrerMarketingOptIn, referrer.email AS referrerEmail,
        referred.id AS referredId, referred.name AS referredName, referred.name_ciphertext AS referredNameCiphertext,
        referred.shop_name AS referredShop, referred.shop_name_ciphertext AS referredShopCiphertext,
        referred.phone_ciphertext AS referredPhoneCiphertext, referred.phone AS referredPhone,
        referred.county_ciphertext AS referredCountyCiphertext, referred.county AS referredCounty,
        referred.referral_code AS referredCode, referred.marketing_opt_in AS referredMarketingOptIn, referred.email AS referredEmail
      FROM referral_rewards r
      JOIN accounts referrer ON referrer.id = r.referrer_account_id
      JOIN accounts referred ON referred.id = r.referred_account_id
      ORDER BY r.created_at DESC
    `).all();
    const rows = (results || []).map((row) => {
      const rr = decryptAccountRow({ id: row.referrerId, name: row.referrerName, name_ciphertext: row.referrerNameCiphertext, shop_name: row.referrerShop, shop_name_ciphertext: row.referrerShopCiphertext, phone_ciphertext: row.referrerPhoneCiphertext, phone: row.referrerPhone, county_ciphertext: row.referrerCountyCiphertext, county: row.referrerCounty });
      const rd = decryptAccountRow({ id: row.referredId, name: row.referredName, name_ciphertext: row.referredNameCiphertext, shop_name: row.referredShop, shop_name_ciphertext: row.referredShopCiphertext, phone_ciphertext: row.referredPhoneCiphertext, phone: row.referredPhone, county_ciphertext: row.referredCountyCiphertext, county: row.referredCounty });
      return {
        id: row.id, points: Number(row.points), createdAt: Number(row.createdAt),
        referrerId: row.referrerId, referrerName: rr.name, referrerShop: rr.shopName, referrerEmail: row.referrerEmail, referrerPhone: rr.phone, referrerCounty: rr.county, referrerCode: row.referrerCode ?? '', referrerMarketingOptIn: row.referrerMarketingOptIn !== 0,
        referredId: row.referredId, referredName: rd.name, referredShop: rd.shopName, referredEmail: row.referredEmail, referredPhone: rd.phone, referredCounty: rd.county, referredCode: row.referredCode ?? '', referredMarketingOptIn: row.referredMarketingOptIn !== 0,
      };
    }).filter((e) => !term || e.referrerShop.toLowerCase().includes(term) || e.referredShop.toLowerCase().includes(term) || e.referrerEmail.toLowerCase().includes(term) || e.referredEmail.toLowerCase().includes(term) || e.referrerCode.toLowerCase().includes(term));
    return { items: rows.slice(safeOffset, safeOffset + safeLimit), total: rows.length, limit: safeLimit, offset: safeOffset };
  }

  async function adminDevices(search = '', { status = 'all', limit = 25, offset = 0, latestVersionCode = null } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const statusFilter = ['installed', 'uninstalled', 'outdated'].includes(status) ? status : 'all';
    const { results } = await db.prepare(`
      SELECT d.*, a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext,
        a.email, a.phone, a.phone_ciphertext, a.county, a.county_ciphertext, a.marketing_opt_in
      FROM notification_devices d JOIN accounts a ON a.id = d.account_id ORDER BY d.updated_at DESC
    `).all();
    const versionMap = new Map();
    let installedCount = 0; let uninstalledCount = 0; let outdatedCount = 0;
    const mapped = (results || []).map((row) => {
      const acc = decryptAccountRow({ id: row.account_id, name: row.name, name_ciphertext: row.name_ciphertext, shop_name: row.shop_name, shop_name_ciphertext: row.shop_name_ciphertext, phone: row.phone, phone_ciphertext: row.phone_ciphertext, county: row.county, county_ciphertext: row.county_ciphertext });
      const ver = row.app_version_code != null ? Number(row.app_version_code) : null;
      const st = row.status || 'installed';
      const isOutdated = Boolean(latestVersionCode && st === 'installed' && (ver == null || ver < latestVersionCode));
      if (st === 'installed') installedCount += 1; else if (st === 'uninstalled') uninstalledCount += 1;
      if (isOutdated) outdatedCount += 1;
      const vKey = ver != null ? String(ver) : 'unknown';
      const vEntry = versionMap.get(vKey) || { versionCode: ver, label: ver != null ? `v${ver}` : 'Unknown', total: 0, installed: 0, uninstalled: 0 };
      vEntry.total += 1; if (st === 'installed') vEntry.installed += 1; else vEntry.uninstalled += 1;
      versionMap.set(vKey, vEntry);
      const tok = String(row.token || '');
      return {
        accountId: row.account_id, shopName: acc.shopName, name: acc.name, email: row.email, phone: acc.phone, county: acc.county,
        marketingOptIn: row.marketing_opt_in !== 0, platform: row.platform || 'android', appVersionCode: ver,
        lastUpdatePushVersion: Number(row.last_update_push_version || 0), status: st, isOutdated,
        tokenHint: tok.length > 16 ? `${tok.slice(0, 8)}…${tok.slice(-6)}` : '••••',
        lastCheckedAt: row.last_checked_at != null ? Number(row.last_checked_at) : null,
        uninstalledAt: row.uninstalled_at != null ? Number(row.uninstalled_at) : null,
        updatedAt: Number(row.updated_at || 0),
      };
    });
    const filtered = mapped.filter((e) => {
      if (statusFilter === 'installed' && e.status !== 'installed') return false;
      if (statusFilter === 'uninstalled' && e.status !== 'uninstalled') return false;
      if (statusFilter === 'outdated' && !e.isOutdated) return false;
      if (!term) return true;
      return e.shopName.toLowerCase().includes(term) || e.name.toLowerCase().includes(term) || e.email.toLowerCase().includes(term) || e.county.toLowerCase().includes(term);
    });
    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit), total: filtered.length, limit: safeLimit, offset: safeOffset,
      versionSummary: [...versionMap.values()].sort((a, b) => (b.versionCode ?? -1) - (a.versionCode ?? -1)),
      summary: { totalDevices: mapped.length, installedCount, uninstalledCount, outdatedCount },
    };
  }

  async function adminMedia(search = '', { filter = 'all', limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const filterKey = ['synced', 'missing'].includes(filter) ? filter : 'all';
    const { results: imageRows } = await db.prepare(`
      SELECT account_id AS accountId, item_id AS itemId, mime_type AS mimeType,
        CASE WHEN file_bytes > 0 THEN file_bytes ELSE length(image_data) END AS dbBytes,
        storage_path AS storagePath, updated_at AS updatedAt
      FROM stock_images
    `).all();
    const imageMap = new Map((imageRows || []).map((r) => [`${r.accountId}::${r.itemId}`, r]));
    const { results: stockRows } = await db.prepare(`
      SELECT s.*, a.shop_name, a.shop_name_ciphertext, a.email AS accountEmail
      FROM stock_items s JOIN accounts a ON a.id = s.account_id
    `).all();
    const items = (stockRows || []).map((row) => {
      const dec = decryptStockRow(row);
      const acc = decryptAccountRow({ id: row.account_id, shop_name: row.shop_name, shop_name_ciphertext: row.shop_name_ciphertext });
      const img = imageMap.get(`${row.account_id}::${dec.id}`) || null;
      const teledriveSaved = Boolean(img?.storagePath);
      const hasImage = Boolean(img);
      return {
        accountId: row.account_id, itemId: dec.id, itemName: dec.name, category: dec.category, sku: dec.sku,
        imageUrl: dec.imageUrl || '', shopName: acc.shopName, accountEmail: row.accountEmail,
        hasImage, teledriveSaved, storagePath: img?.storagePath ?? null, mimeType: img?.mimeType ?? null,
        bytes: img ? Number(img.dbBytes || 0) : 0, updatedAt: img?.updatedAt != null ? Number(img.updatedAt) : null,
      };
    });
    const withPhotos = items.filter((i) => i.hasImage).length;
    const teledriveStats = await walkTeleDriveStats();
    const profilePhotos = Number((await db.prepare('SELECT COUNT(*) AS cnt FROM account_profile_images').first())?.cnt || 0);
    const securityCaptures = Number((await db.prepare('SELECT COUNT(*) AS cnt FROM account_security_captures').first())?.cnt || 0);
    const filtered = items.filter((e) => {
      if (filterKey === 'synced' && !e.hasImage) return false;
      if (filterKey === 'missing' && e.hasImage) return false;
      if (!term) return true;
      return e.itemName.toLowerCase().includes(term) || e.shopName.toLowerCase().includes(term) || e.accountEmail.toLowerCase().includes(term) || e.itemId.toLowerCase().includes(term) || e.category.toLowerCase().includes(term);
    }).sort((a, b) => Number(a.hasImage) - Number(b.hasImage) || (b.updatedAt || 0) - (a.updatedAt || 0));
    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit), total: filtered.length, limit: safeLimit, offset: safeOffset,
      summary: {
        totalItems: items.length, withPhotos, missingPhotos: items.length - withPhotos,
        teledriveConfigured: teledriveStats.teledriveConfigured, teledriveFiles: teledriveStats.fileCount,
        teledriveBytes: teledriveStats.totalBytes, profilePhotos, securityCaptures,
      },
    };
  }

  async function adminSecurity(search = '', { limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const currentTime = now();
    const { results: sessRows } = await db.prepare(`
      SELECT a.id AS accountId, a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext,
        a.email, a.status, a.last_seen_at AS lastSeenAt,
        COUNT(s.token_hash) AS sessionCount, MAX(s.expires_at) AS maxExpiresAt
      FROM sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.expires_at > ? GROUP BY a.id ORDER BY sessionCount DESC, maxExpiresAt DESC
    `).bind(currentTime).all();
    const activeAccountSessions = (sessRows || []).map((row) => {
      const acc = decryptAccountRow(row);
      return {
        accountId: row.accountId, name: acc.name, shopName: acc.shopName, email: row.email,
        status: row.status, lastSeenAt: row.lastSeenAt || '',
        sessionCount: Number(row.sessionCount || 0), maxExpiresAt: Number(row.maxExpiresAt || 0),
      };
    });
    const { results: capRows } = await db.prepare(`
      SELECT c.id, c.account_id AS accountId, c.mime_type AS mimeType, c.storage_path AS storagePath,
        c.seq, c.captured_at AS capturedAt, c.created_at AS createdAt,
        a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext, a.email
      FROM account_security_captures c JOIN accounts a ON a.id = c.account_id
      ORDER BY c.captured_at DESC, c.created_at DESC
    `).all();
    const allCaptures = (capRows || []).map((row) => {
      const acc = decryptAccountRow(row);
      return {
        id: row.id, accountId: row.accountId, name: acc.name, shopName: acc.shopName, email: row.email,
        mimeType: row.mimeType, seq: Number(row.seq || 1), storagePath: row.storagePath ?? null,
        capturedAt: Number(row.capturedAt || row.createdAt || 0),
      };
    }).filter((e) => !term || e.shopName.toLowerCase().includes(term) || e.name.toLowerCase().includes(term) || e.email.toLowerCase().includes(term) || e.id.toLowerCase().includes(term));
    const counts = await db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM sessions WHERE expires_at > ?) AS activeCustomerSessions,
        (SELECT COUNT(*) FROM admin_sessions WHERE expires_at > ?) AS activeAdminSessions,
        (SELECT COUNT(*) FROM accounts WHERE status = 'suspended') AS suspendedAccounts
    `).bind(currentTime, currentTime).first();
    return {
      captures: allCaptures.slice(safeOffset, safeOffset + safeLimit), total: allCaptures.length, limit: safeLimit, offset: safeOffset,
      activeAccountSessions: activeAccountSessions.slice(0, 30),
      summary: {
        activeCustomerSessions: Number(counts?.activeCustomerSessions || 0),
        activeAdminSessions: Number(counts?.activeAdminSessions || 0),
        suspendedAccounts: Number(counts?.suspendedAccounts || 0),
        totalCaptures: allCaptures.length,
      },
    };
  }

  async function adminExportData(dataset = 'all') {
    if (!new Set(['users', 'inventory', 'referrals', 'all']).has(dataset)) return null;
    const users = async () => (await adminUsers('', { limit: 200, offset: 0 })).items;
    const inventory = async () => (await adminInventory('', { limit: 200, offset: 0 })).items;
    const referrals = async () => (await adminReferrals('', { limit: 200, offset: 0 })).items;
    if (dataset === 'users') return users();
    if (dataset === 'inventory') return inventory();
    if (dataset === 'referrals') return referrals();
    return { generatedAt: new Date(now()).toISOString(), users: await users(), inventory: await inventory(), referrals: await referrals() };
  }

  async function listMessagingRecipients(segment, latestVersionCode = null) {
    const devicesByAcc = await deviceSummaryByAccount();
    const { results: accRows } = await db.prepare('SELECT * FROM accounts WHERE status = \'active\' ORDER BY created_at DESC').all();
    const accs = (accRows || []).map((row) => {
      const acc = decryptAccountRow(row);
      const install = resolveInstallInfo(row, devicesByAcc.get(row.id));
      return { accountId: row.id, name: acc.name, shopName: acc.shopName, email: row.email, marketingOptIn: row.marketing_opt_in !== 0, installStatus: install.installStatus, appVersionCode: install.appVersionCode };
    });
    const { results: devRows } = await db.prepare(`
      SELECT d.*, a.marketing_opt_in AS marketingOptIn, a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext, a.email
      FROM notification_devices d JOIN accounts a ON a.id = d.account_id WHERE a.status = 'active'
    `).all();
    const devs = (devRows || []).map((row) => {
      const acc = decryptAccountRow({ id: row.account_id, name: row.name, name_ciphertext: row.name_ciphertext, shop_name: row.shop_name, shop_name_ciphertext: row.shop_name_ciphertext });
      return { token: row.token, accountId: row.account_id, name: acc.name, shopName: acc.shopName, email: row.email, marketingOptIn: row.marketingOptIn !== 0, status: row.status || 'installed', appVersionCode: row.app_version_code != null ? Number(row.app_version_code) : null };
    });
    if (segment === 'opted_in') return accs.filter((a) => a.marketingOptIn);
    if (segment === 'uninstalled_opted_in') return accs.filter((a) => a.marketingOptIn && a.installStatus === 'uninstalled');
    if (segment === 'installed_all') return devs.filter((d) => d.status === 'installed');
    if (segment === 'outdated_app') return devs.filter((d) => d.status === 'installed' && latestVersionCode && (d.appVersionCode == null || d.appVersionCode < latestVersionCode));
    return [];
  }

  async function adminMessagingSummary(latestVersionCode = null) {
    const allActive = await db.prepare(`
      SELECT COUNT(*) AS total, SUM(CASE WHEN marketing_opt_in != 0 THEN 1 ELSE 0 END) AS optedIn,
        SUM(CASE WHEN marketing_opt_in = 0 THEN 1 ELSE 0 END) AS optedOut
      FROM accounts WHERE status = 'active'
    `).first();
    const [uninstalledOptedIn, installedDevices, outdatedDevices] = await Promise.all([
      listMessagingRecipients('uninstalled_opted_in', latestVersionCode),
      listMessagingRecipients('installed_all', latestVersionCode),
      listMessagingRecipients('outdated_app', latestVersionCode),
    ]);
    return {
      optedInAccounts: Number(allActive?.optedIn || 0),
      optedOutAccounts: Number(allActive?.optedOut || 0),
      totalActiveAccounts: Number(allActive?.total || 0),
      uninstalledOptedInCount: uninstalledOptedIn.length,
      installedPushDevices: installedDevices.length,
      outdatedPushDevices: outdatedDevices.length,
    };
  }

  async function adminSystemHealth() {
    const row = await db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM accounts) AS accounts,
        (SELECT COUNT(*) FROM sessions) AS sessions,
        (SELECT COUNT(*) FROM admin_users) AS adminUsers,
        (SELECT COUNT(*) FROM admin_sessions) AS adminSessions,
        (SELECT COUNT(*) FROM stock_items) AS stockItems,
        (SELECT COUNT(*) FROM stock_images) AS stockImages,
        (SELECT COUNT(*) FROM account_profile_images) AS profileImages,
        (SELECT COUNT(*) FROM account_security_captures) AS securityCaptures,
        (SELECT COUNT(*) FROM notification_devices) AS notificationDevices,
        (SELECT COUNT(*) FROM referral_rewards) AS referralRewards
    `).first();
    const storage = await walkTeleDriveStats();
    return {
      tables: {
        accounts: Number(row?.accounts || 0),
        sessions: Number(row?.sessions || 0),
        adminUsers: Number(row?.adminUsers || 0),
        adminSessions: Number(row?.adminSessions || 0),
        stockItems: Number(row?.stockItems || 0),
        stockImages: Number(row?.stockImages || 0),
        profileImages: Number(row?.profileImages || 0),
        securityCaptures: Number(row?.securityCaptures || 0),
        notificationDevices: Number(row?.notificationDevices || 0),
        referralRewards: Number(row?.referralRewards || 0),
      },
      storage,
    };
  }

  return {
    cryptoConfigured: vault.configured,
    now,
    ensureSeedAdmin,
    consumeRateLimit,
    checkAndSetSyncNonce,
    register,
    login,
    isAccountSuspended,
    getSuspendedAccountForSupport,
    resetPassword,
    authenticate,
    revokeSession: (tokenHash) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run(),
    revokeAccountSessions: async (accountId) => {
      const exists = await db.prepare('SELECT 1 FROM accounts WHERE id = ?').bind(accountId).first();
      if (!exists) return null;
      const res = await db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(accountId).run();
      return Number(res?.meta?.changes || 0);
    },
    adminLogin,
    authenticateAdmin,
    revokeAdminSession: (tokenHash) => db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(tokenHash).run(),
    listAdminAccounts,
    touchAccountActivity: async (accountId, appVersionCode = null, atMs = now()) => {
      const ver = Number.isSafeInteger(appVersionCode) && appVersionCode > 0 ? appVersionCode : null;
      const iso = new Date(atMs).toISOString();
      if (ver != null) {
        await db.prepare(`
          UPDATE accounts SET last_seen_at = ?, last_app_version_code = CASE WHEN last_app_version_code IS NULL OR ? > last_app_version_code THEN ? ELSE last_app_version_code END WHERE id = ?
        `).bind(iso, ver, ver, accountId).run();
      } else {
        await db.prepare('UPDATE accounts SET last_seen_at = ? WHERE id = ?').bind(iso, accountId).run();
      }
    },
    updateAccountPreferences,
    updateReferralLocation,
    getReferralSummary,
    listStock,
    replaceStock,
    saveStockImage,
    getStockImage,
    saveProfileImage,
    listProfileImageCollection,
    getProfileImage,
    removeProfileImage,
    saveSecurityCapture,
    listSecurityCaptures,
    getSecurityCaptureImage,
    getStorageUsage,
    saveNotificationDevice: (accountId, token, platform, updatedAt = now(), appVersionCode = null) => db.prepare(`
      INSERT INTO notification_devices (token, account_id, platform, app_version_code, status, updated_at)
      VALUES (?, ?, ?, ?, 'installed', ?)
      ON CONFLICT(token) DO UPDATE SET
        account_id = excluded.account_id,
        platform = excluded.platform,
        app_version_code = COALESCE(excluded.app_version_code, notification_devices.app_version_code),
        status = 'installed',
        uninstalled_at = NULL,
        updated_at = excluded.updated_at
    `).bind(token, accountId, platform, appVersionCode, updatedAt).run(),
    markNotificationDeviceInstalled: (token, checkedAt = now()) => db.prepare(
      "UPDATE notification_devices SET status = 'installed', last_checked_at = ?, uninstalled_at = NULL WHERE token = ?",
    ).bind(checkedAt, token).run(),
    markNotificationDeviceUninstalled: (accountId, token, checkedAt = now()) => db.prepare(
      "UPDATE notification_devices SET status = 'uninstalled', last_checked_at = ?, uninstalled_at = COALESCE(uninstalled_at, ?) WHERE account_id = ? AND token = ?",
    ).bind(checkedAt, checkedAt, accountId, token).run(),
    removeNotificationDevice: (accountId, token) => db.prepare(
      'DELETE FROM notification_devices WHERE account_id = ? AND token = ?',
    ).bind(accountId, token).run(),
    listNotificationDevices: async (accountId) =>
      (await db.prepare('SELECT token, platform, app_version_code AS appVersionCode, last_update_push_version AS lastUpdatePushVersion, updated_at AS updatedAt FROM notification_devices WHERE account_id = ?').bind(accountId).all()).results || [],
    listAllNotificationDevices: async (accountId = null) => accountId
      ? (await db.prepare("SELECT token, account_id AS accountId, platform, app_version_code AS appVersionCode, last_update_push_version AS lastUpdatePushVersion, COALESCE(status, 'installed') AS status, last_checked_at AS lastCheckedAt, uninstalled_at AS uninstalledAt, updated_at AS updatedAt FROM notification_devices WHERE account_id = ? ORDER BY updated_at DESC").bind(accountId).all()).results || []
      : (await db.prepare("SELECT token, account_id AS accountId, platform, app_version_code AS appVersionCode, last_update_push_version AS lastUpdatePushVersion, COALESCE(status, 'installed') AS status, last_checked_at AS lastCheckedAt, uninstalled_at AS uninstalledAt, updated_at AS updatedAt FROM notification_devices ORDER BY updated_at DESC").all()).results || [],
    getNotificationDevice: (accountId, token) => db.prepare(
      "SELECT token, account_id AS accountId, platform, app_version_code AS appVersionCode, last_update_push_version AS lastUpdatePushVersion, COALESCE(status, 'installed') AS status FROM notification_devices WHERE account_id = ? AND token = ?",
    ).bind(accountId, token).first(),
    markDeviceUpdatePushed: (token, versionCode) => db.prepare(
      'UPDATE notification_devices SET last_update_push_version = ? WHERE token = ?',
    ).bind(versionCode, token).run(),
    adminOverview,
    adminUsers,
    adminUserDetails,
    setCustomerStatus,
    adminShopsDirectory,
    adminInventory,
    adminReferrals,
    adminDevices,
    adminMedia,
    adminSecurity,
    adminExportData,
    listMessagingRecipients,
    adminMessagingSummary,
    adminSystemHealth,
    // D1 OTP & grant helpers:
    getOtpChallenge: (email) => db.prepare('SELECT * FROM email_otps WHERE email = ?').bind(email).first(),
    upsertOtpChallenge: (c) => db.prepare(`
      INSERT INTO email_otps (email, digest, expires_at, attempts, last_sent_at, hour_window_started_at, send_count)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        digest = excluded.digest, expires_at = excluded.expires_at, attempts = excluded.attempts,
        last_sent_at = excluded.last_sent_at, hour_window_started_at = excluded.hour_window_started_at, send_count = excluded.send_count
    `).bind(c.email, c.digest, c.expiresAt, c.attempts, c.lastSentAt, c.hourWindowStartedAt, c.sendCount).run(),
    incrementOtpAttempt: (email) => db.prepare('UPDATE email_otps SET attempts = attempts + 1 WHERE email = ?').bind(email).run(),
    deleteOtpChallenge: (email) => db.prepare('DELETE FROM email_otps WHERE email = ?').bind(email).run(),
    saveGrant: (tokenHash, email, expiresAt) => db.prepare(
      'INSERT INTO verification_grants (token_hash, email, expires_at) VALUES (?, ?, ?) ON CONFLICT(token_hash) DO UPDATE SET email = excluded.email, expires_at = excluded.expires_at',
    ).bind(tokenHash, email, expiresAt).run(),
    getGrant: (tokenHash) => db.prepare('SELECT * FROM verification_grants WHERE token_hash = ?').bind(tokenHash).first(),
    deleteGrant: (tokenHash) => db.prepare('DELETE FROM verification_grants WHERE token_hash = ?').bind(tokenHash).run(),
    saveSupportTicket: (ticket) => db.prepare(
      'INSERT INTO support_tickets (id, account_id, email, reason, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(ticket.id, ticket.accountId, ticket.email, ticket.reason, ticket.createdAt).run(),
  };
}
