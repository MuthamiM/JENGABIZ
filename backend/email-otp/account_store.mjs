import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

// Sessions stay valid until explicitly revoked. Keep the existing schema field
// at the largest safe integer for compatibility with older server builds.
const PERSISTENT_SESSION_EXPIRY = Number.MAX_SAFE_INTEGER;
const ADMIN_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ITEMS = 5000;
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const DUMMY_HASH = scryptSync('not-a-real-password', DUMMY_SALT, 64);
const MAX_STOCK_IMAGE_STORAGE_BYTES = Math.floor(5.1 * 1024 * 1024 * 1024); // 5.1 GB per user (5,476,083,302 bytes)
const MAX_PROFILE_IMAGE_BYTES = 1024 * 1024;
const BLOB_MAGIC = Buffer.from('JBENC1');
const REDACTED_TEXT = '[encrypted]';
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const IMAGE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const EXTENSION_MIME_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function detectImageMimeType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}
const KENYAN_COUNTIES = [
  'Mombasa', 'Kwale', 'Kilifi', 'Tana River', 'Lamu', 'Taita-Taveta',
  'Garissa', 'Wajir', 'Mandera', 'Marsabit', 'Isiolo', 'Meru',
  'Tharaka-Nithi', 'Embu', 'Kitui', 'Machakos', 'Makueni', 'Nyandarua',
  'Nyeri', 'Kirinyaga', "Murang'a", 'Kiambu', 'Turkana', 'West Pokot',
  'Samburu', 'Trans Nzoia', 'Uasin Gishu', 'Elgeyo-Marakwet', 'Nandi',
  'Baringo', 'Laikipia', 'Nakuru', 'Narok', 'Kajiado', 'Kericho', 'Bomet',
  'Kakamega', 'Vihiga', 'Bungoma', 'Busia', 'Siaya', 'Kisumu', 'Homa Bay',
  'Migori', 'Kisii', 'Nyamira', 'Nairobi',
];
const COUNTY_BY_KEY = new Map(KENYAN_COUNTIES.map((county) => [
  county.toLowerCase().replace(/[^a-z0-9]/g, ''), county,
]));
COUNTY_BY_KEY.set('nairobcity', 'Nairobi');

export function initializeAccountStore(
  db,
  {
    encryptPhone,
    decryptPhone,
    hashPhone,
    encryptText,
    decryptText,
    encryptBlob,
  },
) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      shop_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      phone_ciphertext TEXT,
      phone_hash TEXT,
      country TEXT NOT NULL DEFAULT '',
      county TEXT NOT NULL DEFAULT '',
      county_detected INTEGER NOT NULL DEFAULT 0,
      referral_code TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_account_idx ON sessions(account_id);
    CREATE TABLE IF NOT EXISTS admin_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('super_admin', 'admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS admin_sessions_admin_idx ON admin_sessions(admin_id);
    CREATE TABLE IF NOT EXISTS stock_items (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price REAL NOT NULL,
      cost_price REAL NOT NULL,
      stock_remaining INTEGER NOT NULL,
      units_sold INTEGER NOT NULL,
      sku TEXT NOT NULL,
      image_url TEXT NOT NULL,
      reorder_level INTEGER NOT NULL,
      PRIMARY KEY (account_id, id)
    );
    CREATE INDEX IF NOT EXISTS stock_account_idx ON stock_items(account_id);
    CREATE TABLE IF NOT EXISTS stock_images (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
      image_data BLOB NOT NULL,
      storage_path TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, item_id)
    );
    CREATE TABLE IF NOT EXISTS account_profile_images (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      image_type TEXT NOT NULL CHECK (image_type IN ('personal', 'shop')),
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
      image_data BLOB NOT NULL,
      storage_path TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_profile_image_collection (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      image_type TEXT NOT NULL CHECK (image_type IN ('personal', 'shop')),
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
      image_data BLOB NOT NULL,
      storage_path TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS profile_collection_account_idx
      ON account_profile_image_collection(account_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS account_security_captures (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
      image_data BLOB NOT NULL,
      storage_path TEXT,
      seq INTEGER NOT NULL DEFAULT 1,
      captured_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS security_captures_account_idx
      ON account_security_captures(account_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS notification_devices (
      token TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      platform TEXT NOT NULL CHECK (platform IN ('android', 'ios')),
      app_version_code INTEGER,
      last_update_push_version INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notification_devices_account_idx ON notification_devices(account_id);
    CREATE TABLE IF NOT EXISTS referral_rewards (
      id TEXT PRIMARY KEY,
      referrer_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      referred_account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
      points INTEGER NOT NULL CHECK (points IN (50, 75)),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS password_history (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS password_history_account_idx ON password_history(account_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS referral_rewards_referrer_idx ON referral_rewards(referrer_account_id);
    PRAGMA user_version = 4;
  `);

  db.prepare('UPDATE sessions SET expires_at = ? WHERE expires_at <> ?')
    .run(PERSISTENT_SESSION_EXPIRY, PERSISTENT_SESSION_EXPIRY);

  const accountColumns = new Set(
    db.prepare('PRAGMA table_info(accounts)').all().map((column) => column.name),
  );
  if (!accountColumns.has('country')) {
    db.exec("ALTER TABLE accounts ADD COLUMN country TEXT NOT NULL DEFAULT ''");
  }
  if (!accountColumns.has('county')) {
    db.exec("ALTER TABLE accounts ADD COLUMN county TEXT NOT NULL DEFAULT ''");
  }
  if (!accountColumns.has('county_detected')) {
    db.exec('ALTER TABLE accounts ADD COLUMN county_detected INTEGER NOT NULL DEFAULT 0');
  }
  if (!accountColumns.has('referral_code')) {
    db.exec('ALTER TABLE accounts ADD COLUMN referral_code TEXT');
  }
  if (!accountColumns.has('phone_ciphertext')) {
    db.exec('ALTER TABLE accounts ADD COLUMN phone_ciphertext TEXT');
  }
  if (!accountColumns.has('phone_hash')) {
    db.exec('ALTER TABLE accounts ADD COLUMN phone_hash TEXT');
  }
  if (!accountColumns.has('status')) {
    db.exec("ALTER TABLE accounts ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  }
  if (!accountColumns.has('name_ciphertext')) {
    db.exec('ALTER TABLE accounts ADD COLUMN name_ciphertext TEXT');
  }
  if (!accountColumns.has('shop_name_ciphertext')) {
    db.exec('ALTER TABLE accounts ADD COLUMN shop_name_ciphertext TEXT');
  }
  if (!accountColumns.has('county_ciphertext')) {
    db.exec('ALTER TABLE accounts ADD COLUMN county_ciphertext TEXT');
  }
  if (!accountColumns.has('marketing_opt_in')) {
    db.exec('ALTER TABLE accounts ADD COLUMN marketing_opt_in INTEGER NOT NULL DEFAULT 1');
  }
  if (!accountColumns.has('cookies_accepted_at')) {
    db.exec("ALTER TABLE accounts ADD COLUMN cookies_accepted_at TEXT NOT NULL DEFAULT ''");
  }
  if (!accountColumns.has('last_seen_at')) {
    db.exec("ALTER TABLE accounts ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT ''");
  }
  if (!accountColumns.has('last_app_version_code')) {
    db.exec('ALTER TABLE accounts ADD COLUMN last_app_version_code INTEGER');
  }

  const sessionColumns = new Set(
    db.prepare('PRAGMA table_info(sessions)').all().map((column) => column.name),
  );
  if (!sessionColumns.has('sync_key_ciphertext')) {
    db.exec('ALTER TABLE sessions ADD COLUMN sync_key_ciphertext TEXT');
  }

  const stockColumns = new Set(
    db.prepare('PRAGMA table_info(stock_items)').all().map((column) => column.name),
  );
  if (!stockColumns.has('payload_ciphertext')) {
    db.exec('ALTER TABLE stock_items ADD COLUMN payload_ciphertext TEXT');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS accounts_referral_code_unique
      ON accounts(referral_code) WHERE referral_code IS NOT NULL;
  `);

  const deviceColumns = new Set(
    db.prepare('PRAGMA table_info(notification_devices)').all().map((column) => column.name),
  );
  if (!deviceColumns.has('app_version_code')) {
    db.exec('ALTER TABLE notification_devices ADD COLUMN app_version_code INTEGER');
  }
  if (!deviceColumns.has('last_update_push_version')) {
    db.exec('ALTER TABLE notification_devices ADD COLUMN last_update_push_version INTEGER NOT NULL DEFAULT 0');
  }
  if (!deviceColumns.has('status')) {
    db.exec("ALTER TABLE notification_devices ADD COLUMN status TEXT NOT NULL DEFAULT 'installed'");
  }
  if (!deviceColumns.has('last_checked_at')) {
    db.exec('ALTER TABLE notification_devices ADD COLUMN last_checked_at INTEGER');
  }
  if (!deviceColumns.has('uninstalled_at')) {
    db.exec('ALTER TABLE notification_devices ADD COLUMN uninstalled_at INTEGER');
  }

  const stockImageColumns = new Set(
    db.prepare('PRAGMA table_info(stock_images)').all().map((column) => column.name),
  );
  if (!stockImageColumns.has('storage_path')) {
    db.exec('ALTER TABLE stock_images ADD COLUMN storage_path TEXT');
  }

  const profileImageColumns = new Set(
    db.prepare('PRAGMA table_info(account_profile_images)').all().map((column) => column.name),
  );
  if (!profileImageColumns.has('storage_path')) {
    db.exec('ALTER TABLE account_profile_images ADD COLUMN storage_path TEXT');
  }
  const unindexedProfiles = db.prepare(`
    SELECT p.account_id, p.image_type, p.mime_type, p.image_data, p.storage_path, p.updated_at
    FROM account_profile_images p
    WHERE NOT EXISTS (
      SELECT 1 FROM account_profile_image_collection c WHERE c.account_id = p.account_id
    )
  `).all();
  if (unindexedProfiles.length) {
    const seedCollection = db.prepare(`
      INSERT INTO account_profile_image_collection
        (id, account_id, image_type, mime_type, image_data, storage_path, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of unindexedProfiles) {
      seedCollection.run(
        randomUUID(),
        row.account_id,
        row.image_type,
        row.mime_type,
        row.image_data ?? Buffer.alloc(0),
        row.storage_path ?? null,
        row.updated_at,
      );
    }
  }

  const missingCodes = db.prepare(
    "SELECT id FROM accounts WHERE referral_code IS NULL OR referral_code = ''",
  ).all();
  const updateCode = db.prepare('UPDATE accounts SET referral_code = ? WHERE id = ?');
  for (const account of missingCodes) {
    updateCode.run(generateReferralCode(db), account.id);
  }

  const legacyPhones = db.prepare(`
    SELECT id, phone FROM accounts
    WHERE phone IS NOT NULL AND phone <> '' AND phone_ciphertext IS NULL
  `).all();
  if (legacyPhones.length) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const migratePhone = db.prepare(`
        UPDATE accounts SET phone = '', phone_ciphertext = ?, phone_hash = ? WHERE id = ?
      `);
      for (const row of legacyPhones) {
        migratePhone.run(encryptPhone(row.phone), hashPhone(row.phone), row.id);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  if (typeof encryptText === 'function') {
    const legacyAccounts = db.prepare(`
      SELECT id, name, shop_name, county, phone, phone_ciphertext,
        name_ciphertext, shop_name_ciphertext, county_ciphertext
      FROM accounts
      WHERE name_ciphertext IS NULL
        OR shop_name_ciphertext IS NULL
        OR county_ciphertext IS NULL
        OR name <> ?
        OR shop_name <> ?
        OR county <> ''
    `).all(REDACTED_TEXT, REDACTED_TEXT);
    if (legacyAccounts.length) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const updateAccount = db.prepare(`
          UPDATE accounts
          SET name = ?, shop_name = ?, county = '',
            name_ciphertext = ?, shop_name_ciphertext = ?, county_ciphertext = ?,
            phone = '', phone_ciphertext = COALESCE(phone_ciphertext, ?),
            phone_hash = COALESCE(phone_hash, ?)
          WHERE id = ?
        `);
        for (const row of legacyAccounts) {
          const decryptedName = row.name_ciphertext && typeof decryptText === 'function'
            ? (decryptText(row.name_ciphertext, `account:${row.id}:name`) ?? row.name)
            : (row.name === REDACTED_TEXT ? '' : row.name);
          const decryptedShop = row.shop_name_ciphertext && typeof decryptText === 'function'
            ? (decryptText(row.shop_name_ciphertext, `account:${row.id}:shop_name`) ?? row.shop_name)
            : (row.shop_name === REDACTED_TEXT ? '' : row.shop_name);
          const decryptedCounty = row.county_ciphertext && typeof decryptText === 'function'
            ? (decryptText(row.county_ciphertext, `account:${row.id}:county`) ?? row.county)
            : row.county;
          const plainPhone = row.phone_ciphertext && typeof decryptPhone === 'function'
            ? decryptPhone(row.phone_ciphertext)
            : row.phone;
          updateAccount.run(
            REDACTED_TEXT,
            REDACTED_TEXT,
            row.name_ciphertext ?? encryptText(decryptedName, `account:${row.id}:name`),
            row.shop_name_ciphertext ?? encryptText(decryptedShop, `account:${row.id}:shop_name`),
            row.county_ciphertext ?? encryptText(decryptedCounty ?? '', `account:${row.id}:county`),
            encryptPhone(plainPhone),
            hashPhone(plainPhone),
            row.id,
          );
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    const legacyStock = db.prepare(`
      SELECT account_id, id, name, category, price, cost_price,
        stock_remaining, units_sold, sku, image_url, reorder_level
      FROM stock_items
      WHERE payload_ciphertext IS NULL
    `).all();
    if (legacyStock.length) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const updateStock = db.prepare(`
          UPDATE stock_items
          SET payload_ciphertext = ?,
            name = ?, category = 'encrypted',
            price = 0, cost_price = 0, stock_remaining = 0,
            units_sold = 0, sku = '', image_url = '', reorder_level = 0
          WHERE account_id = ? AND id = ?
        `);
        for (const row of legacyStock) {
          const payload = {
            id: row.id,
            name: row.name,
            category: row.category,
            price: Number(row.price),
            costPrice: Number(row.cost_price),
            stockRemaining: Number(row.stock_remaining),
            unitsSold: Number(row.units_sold),
            sku: row.sku,
            imageUrl: row.image_url,
            reorderLevel: Number(row.reorder_level),
          };
          updateStock.run(
            encryptText(JSON.stringify(payload), `stock:${row.account_id}:${row.id}`),
            REDACTED_TEXT,
            row.account_id,
            row.id,
          );
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  if (typeof encryptBlob === 'function') {
    const isEncryptedBlob = (value) => {
      if (!value || value.length < BLOB_MAGIC.length) return true;
      return Buffer.from(value).subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC);
    };
    const migrateTableBlobs = (selectSql, updateSql, aadForRow, keyArgs) => {
      const rows = db.prepare(selectSql).all();
      const pending = rows.filter((r) => !isEncryptedBlob(r.image_data));
      if (!pending.length) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        const stmt = db.prepare(updateSql);
        for (const row of pending) {
          stmt.run(encryptBlob(Buffer.from(row.image_data), aadForRow(row)), ...keyArgs(row));
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    };
    migrateTableBlobs(
      'SELECT account_id, item_id, image_data FROM stock_images WHERE length(image_data) > 0',
      'UPDATE stock_images SET image_data = ? WHERE account_id = ? AND item_id = ?',
      (row) => `stock-image:${row.account_id}:${row.item_id}`,
      (row) => [row.account_id, row.item_id],
    );
    migrateTableBlobs(
      'SELECT account_id, image_data FROM account_profile_images WHERE length(image_data) > 0',
      'UPDATE account_profile_images SET image_data = ? WHERE account_id = ?',
      (row) => `profile-image:${row.account_id}`,
      (row) => [row.account_id],
    );
    migrateTableBlobs(
      'SELECT id, account_id, image_data FROM account_profile_image_collection WHERE length(image_data) > 0',
      'UPDATE account_profile_image_collection SET image_data = ? WHERE id = ?',
      (row) => `profile-collection:${row.account_id}`,
      (row) => [row.id],
    );
    migrateTableBlobs(
      'SELECT id, account_id, image_data FROM account_security_captures WHERE length(image_data) > 0',
      'UPDATE account_security_captures SET image_data = ? WHERE id = ?',
      (row) => `security-capture:${row.account_id}`,
      (row) => [row.id],
    );
  }
  return db;
}

function generateReferralCode(db) {
  let code;
  do {
    code = randomBytes(6).toString('hex').toUpperCase();
  } while (db.prepare('SELECT 1 FROM accounts WHERE referral_code = ?').get(code));
  return code;
}

function profile(row, decryptPhone, decryptText) {
  const id = row.id ?? row.account_id;
  const decryptedName = row.name_ciphertext && typeof decryptText === 'function'
    ? decryptText(row.name_ciphertext, `account:${id}:name`)
    : null;
  const decryptedShop = row.shop_name_ciphertext && typeof decryptText === 'function'
    ? decryptText(row.shop_name_ciphertext, `account:${id}:shop_name`)
    : null;
  const decryptedCounty = row.county_ciphertext && typeof decryptText === 'function'
    ? decryptText(row.county_ciphertext, `account:${id}:county`)
    : null;
  return {
    id,
    name: decryptedName ?? (row.name === REDACTED_TEXT ? '' : (row.name ?? '')),
    shopName: decryptedShop ?? (row.shop_name === REDACTED_TEXT ? '' : (row.shop_name ?? '')),
    phone: row.phone_ciphertext ? decryptPhone(row.phone_ciphertext) : (row.phone ?? ''),
    email: row.email,
    country: row.country ?? '',
    county: decryptedCounty ?? (row.county ?? ''),
    countyDetected: row.county_detected === 1,
    referralCode: row.referral_code ?? '',
    marketingOptIn: row.marketing_opt_in !== 0,
    cookiesAcceptedAt: row.cookies_accepted_at ?? '',
    createdAt: row.created_at,
  };
}

function normalizedLocationPart(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeKenyanCounty(value) {
  const key = String(value ?? '')
    .trim()
    .replace(/\s+county$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return COUNTY_BY_KEY.get(key) ?? null;
}

function hasReferralLocation(country, county) {
  const normalizedCountry = normalizedLocationPart(country);
  return (normalizedCountry === 'ke' || normalizedCountry === 'kenya') &&
    normalizeKenyanCounty(county) !== null;
}

function referralPoints(referrer, referred) {
  const sameCounty = normalizeKenyanCounty(referrer.county) ===
    normalizeKenyanCounty(referred.county);
  return sameCounty ? 50 : 75;
}

function passwordDigest(password, salt) {
  return scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
}

export function validateStockItems(value) {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  const ids = new Set();
  const items = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const id = typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim().slice(0, 128)
      : randomUUID();
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const category = typeof raw.category === 'string' ? raw.category.trim() : 'General';
    const sku = typeof raw.sku === 'string' ? raw.sku.trim() : '';
    const imageUrl = typeof raw.imageUrl === 'string' ? raw.imageUrl.trim() : '';
    const price = Number(raw.price ?? 0);
    const costPrice = Number(raw.costPrice ?? 0);
    const stockRemaining = Number(raw.stockRemaining ?? 0);
    const unitsSold = Number(raw.unitsSold ?? 0);
    const reorderLevel = Number(raw.reorderLevel ?? 10);
    const safeImageReference = imageUrl === '' ||
      imageUrl === `stock-image:${id}` ||
      (() => {
        try {
          const url = new URL(imageUrl);
          return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
        } catch {
          return false;
        }
      })();
    if (!name || name.length > 160 || category.length > 100 || sku.length > 128 || imageUrl.length > 2048 || !safeImageReference) return null;
    if (ids.has(id)) return null;
    if (![price, costPrice].every((n) => Number.isFinite(n) && n >= 0 && n <= 1_000_000_000)) return null;
    if (![stockRemaining, unitsSold, reorderLevel].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 9_999_999)) return null;
    ids.add(id);
    items.push({ id, name, category: category || 'General', price, costPrice, stockRemaining, unitsSold, sku, imageUrl, reorderLevel });
  }
  return items;
}

function parseOptionalOwnerId(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function createAccountStore(db, {
  now = Date.now,
  phoneEncryptionKey = process.env.JENGABIZ_PHONE_ENCRYPTION_KEY,
  phoneHashKey = process.env.JENGABIZ_PHONE_HASH_KEY,
  dbEncryptionKey = process.env.JENGABIZ_DB_ENCRYPTION_KEY || process.env.JENGABIZ_PHONE_ENCRYPTION_KEY,
  keyFilePath = '',
  adminEmail = process.env.JENGABIZ_ADMIN_EMAIL,
  adminName = process.env.JENGABIZ_ADMIN_NAME || 'MF Technologies Admin',
  adminPasswordSalt = process.env.JENGABIZ_ADMIN_PASSWORD_SALT,
  adminPasswordHash = process.env.JENGABIZ_ADMIN_PASSWORD_HASH,
  profileUploadsDir = process.env.JENGABIZ_PROFILE_UPLOADS_DIR || '',
  profileUploadsUid = process.env.JENGABIZ_PROFILE_UPLOADS_UID,
  profileUploadsGid = process.env.JENGABIZ_PROFILE_UPLOADS_GID,
} = {}) {
  const resolvedUploadsDir = typeof profileUploadsDir === 'string' && profileUploadsDir.trim()
    ? resolve(profileUploadsDir.trim())
    : null;
  const ownerUid = parseOptionalOwnerId(profileUploadsUid);
  const ownerGid = parseOptionalOwnerId(profileUploadsGid);

  function applyPermissions(targetPath, mode) {
    try {
      chmodSync(targetPath, mode);
    } catch {}
    if (process.getuid?.() === 0 && (ownerUid !== null || ownerGid !== null)) {
      try {
        chownSync(targetPath, ownerUid ?? -1, ownerGid ?? -1);
      } catch {}
    }
  }

  function safeUploadPath(relativePath) {
    if (!resolvedUploadsDir || typeof relativePath !== 'string' || !relativePath) return null;
    const candidate = resolve(resolvedUploadsDir, relativePath);
    if (candidate !== resolvedUploadsDir && !candidate.startsWith(`${resolvedUploadsDir}${sep}`)) {
      return null;
    }
    return candidate;
  }

  function listTeleDriveStockFilenames(accountId) {
    if (!resolvedUploadsDir || !SAFE_ACCOUNT_ID.test(accountId)) return [];
    const stocksDir = safeUploadPath(join(accountId, 'stocks'));
    if (!stocksDir || !existsSync(stocksDir)) return [];
    try {
      return readdirSync(stocksDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  function matchTeleDriveStockFilename(fileName, itemId) {
    if (!fileName || typeof itemId !== 'string' || !itemId) return null;
    const safeId = itemId.replace(/[^A-Za-z0-9_-]/g, '_');
    const dot = fileName.lastIndexOf('.');
    if (dot <= 0) return null;
    const ext = fileName.slice(dot + 1).toLowerCase();
    if (!Object.hasOwn(EXTENSION_MIME_TYPES, ext)) return null;
    const stem = fileName.slice(0, dot);
    if (stem === safeId || stem.endsWith(`-${safeId}`)) {
      return EXTENSION_MIME_TYPES[ext];
    }
    return null;
  }

  function findTeleDriveStockImage(accountId, itemId) {
    if (!resolvedUploadsDir || !SAFE_ACCOUNT_ID.test(accountId)) return null;
    const names = listTeleDriveStockFilenames(accountId);
    for (const fileName of names) {
      const extMime = matchTeleDriveStockFilename(fileName, itemId);
      if (!extMime) continue;
      const relativePath = join(accountId, 'stocks', fileName);
      const targetPath = safeUploadPath(relativePath);
      if (!targetPath || !existsSync(targetPath)) continue;
      try {
        const diskData = readFileSync(targetPath);
        if (!diskData || diskData.length === 0 || diskData.length > MAX_PROFILE_IMAGE_BYTES) {
          continue;
        }
        return {
          mimeType: detectImageMimeType(diskData) || extMime,
          imageData: diskData,
          storagePath: relativePath,
        };
      } catch {}
    }
    return null;
  }

  function removeEmptyAccountDir(accountId) {
    if (!SAFE_ACCOUNT_ID.test(accountId)) return;
    const accountDir = safeUploadPath(accountId);
    if (!accountDir || !existsSync(accountDir)) return;
    const stocksDir = join(accountDir, 'stocks');
    if (existsSync(stocksDir)) {
      for (const entry of readdirSync(stocksDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.startsWith('.tmp-')) {
          try {
            unlinkSync(join(stocksDir, entry.name));
          } catch {}
        }
      }
      try {
        if (readdirSync(stocksDir).length === 0) {
          rmdirSync(stocksDir);
        }
      } catch {}
    }
    const entries = readdirSync(accountDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.startsWith('.tmp-')) {
        try {
          unlinkSync(join(accountDir, entry.name));
        } catch {}
      }
    }
    if (readdirSync(accountDir).length === 0) {
      try {
        rmdirSync(accountDir);
      } catch {}
    }
  }
  function readOrCreateVaultKey(explicitKey, filePath) {
    if (typeof explicitKey === 'string' && /^[a-f0-9]{64}$/i.test(explicitKey)) {
      return Buffer.from(explicitKey, 'hex');
    }
    if (Buffer.isBuffer(explicitKey) && explicitKey.length === 32) {
      return explicitKey;
    }
    if (typeof filePath === 'string' && filePath.trim()) {
      const target = filePath.trim();
      try {
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        applyPermissions(dirname(target), 0o700);
        if (existsSync(target)) {
          const existingHex = readFileSync(target, 'utf8').trim();
          if (/^[a-f0-9]{64}$/i.test(existingHex)) {
            applyPermissions(target, 0o600);
            return Buffer.from(existingHex, 'hex');
          }
        }
        const generated = randomBytes(32);
        writeFileSync(target, generated.toString('hex'), { mode: 0o600 });
        applyPermissions(target, 0o600);
        return generated;
      } catch {
        // Fall through to ephemeral in-memory key when directory is unavailable.
      }
    }
    return randomBytes(32);
  }

  function readKey(value, fallbackBuffer = null) {
    if (typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)) {
      return Buffer.from(value, 'hex');
    }
    if (Buffer.isBuffer(value) && value.length === 32) return value;
    return fallbackBuffer ?? randomBytes(32);
  }

  const vaultMasterKey = readOrCreateVaultKey(dbEncryptionKey, keyFilePath);
  const encryptionKey = readKey(phoneEncryptionKey, vaultMasterKey);
  const phonePepper = readKey(
    phoneHashKey,
    Buffer.from(
      hkdfSync(
        'sha256',
        vaultMasterKey,
        Buffer.from('jengabiz-phone-hash-v1'),
        Buffer.from('pepper'),
        32,
      ),
    ),
  );
  const fieldKey = Buffer.from(
    hkdfSync(
      'sha256',
      vaultMasterKey,
      Buffer.from('jengabiz-sqlite-vault-v1'),
      Buffer.from('fields'),
      32,
    ),
  );
  const blobKey = Buffer.from(
    hkdfSync(
      'sha256',
      vaultMasterKey,
      Buffer.from('jengabiz-sqlite-vault-v1'),
      Buffer.from('blobs'),
      32,
    ),
  );

  const normalizedPhone = (value) => String(value ?? '').replace(/\D/g, '');
  function encryptPhone(value) {
    const plaintext = String(value ?? '');
    if (!plaintext) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }
  function decryptPhone(value) {
    try {
      const packed = Buffer.from(value, 'base64url');
      if (packed.length < 29) return '';
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, packed.subarray(0, 12));
      decipher.setAuthTag(packed.subarray(12, 28));
      return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }
  function encryptText(value, aad = '') {
    const plaintext = String(value ?? '');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', fieldKey, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return `v1:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')}`;
  }
  function decryptText(value, aad = '') {
    if (typeof value !== 'string' || !value.startsWith('v1:')) return null;
    try {
      const packed = Buffer.from(value.slice(3), 'base64url');
      if (packed.length < 28) return null;
      const decipher = createDecipheriv('aes-256-gcm', fieldKey, packed.subarray(0, 12));
      if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(packed.subarray(12, 28));
      return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
  function encryptBlob(buffer, aad = '') {
    if (!buffer || buffer.length === 0) return Buffer.alloc(0);
    const raw = Buffer.from(buffer);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', blobKey, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(raw), cipher.final()]);
    return Buffer.concat([BLOB_MAGIC, iv, cipher.getAuthTag(), encrypted]);
  }
  function decryptBlob(buffer, aad = '') {
    if (!buffer || buffer.length === 0) return Buffer.alloc(0);
    const packed = Buffer.from(buffer);
    if (packed.length < BLOB_MAGIC.length + 28 || !packed.subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC)) {
      return packed;
    }
    try {
      const offset = BLOB_MAGIC.length;
      const decipher = createDecipheriv('aes-256-gcm', blobKey, packed.subarray(offset, offset + 12));
      if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(packed.subarray(offset + 12, offset + 28));
      return Buffer.concat([decipher.update(packed.subarray(offset + 28)), decipher.final()]);
    } catch {
      return Buffer.alloc(0);
    }
  }
  function hashPhone(value) {
    const normalized = normalizedPhone(value);
    return normalized ? createHmac('sha256', phonePepper).update(normalized).digest('hex') : null;
  }

  function decryptAccountRow(row) {
    if (!row) return null;
    const id = row.id ?? row.account_id;
    const name = (row.name_ciphertext ? decryptText(row.name_ciphertext, `account:${id}:name`) : null) ??
      (row.name === REDACTED_TEXT ? '' : (row.name ?? ''));
    const shopName = (row.shop_name_ciphertext ? decryptText(row.shop_name_ciphertext, `account:${id}:shop_name`) : null) ??
      (row.shop_name === REDACTED_TEXT ? '' : (row.shop_name ?? row.shopName ?? ''));
    const county = (row.county_ciphertext ? decryptText(row.county_ciphertext, `account:${id}:county`) : null) ??
      (row.county ?? '');
    const phone = row.phone_ciphertext ? decryptPhone(row.phone_ciphertext) : (row.phone ?? '');
    return {
      ...row,
      id,
      name,
      shopName,
      shop_name: shopName,
      county,
      phone,
    };
  }

  function decryptStockRow(row) {
    const accountId = row.account_id ?? row.accountId;
    if (row.payload_ciphertext && accountId) {
      const jsonText = decryptText(row.payload_ciphertext, `stock:${accountId}:${row.id}`);
      if (jsonText) {
        try {
          const parsed = JSON.parse(jsonText);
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
      name: row.name === REDACTED_TEXT ? '' : (row.name ?? ''),
      category: row.category === 'encrypted' ? 'General' : (row.category ?? 'General'),
      price: Number(row.price ?? 0),
      costPrice: Number(row.costPrice ?? row.cost_price ?? 0),
      stockRemaining: Number(row.stockRemaining ?? row.stock_remaining ?? 0),
      unitsSold: Number(row.unitsSold ?? row.units_sold ?? 0),
      sku: row.sku ?? '',
      imageUrl: row.imageUrl ?? row.image_url ?? '',
      reorderLevel: Number(row.reorderLevel ?? row.reorder_level ?? 10),
    };
  }

  initializeAccountStore(db, {
    encryptPhone,
    decryptPhone,
    hashPhone,
    encryptText,
    decryptText,
    encryptBlob,
  });

  const normalizedAdminEmail = String(adminEmail ?? '').trim().toLowerCase();
  if (normalizedAdminEmail && adminPasswordSalt && adminPasswordHash &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedAdminEmail) &&
      /^[a-f0-9]{32}$/i.test(adminPasswordSalt) && /^[a-f0-9]{128}$/i.test(adminPasswordHash)) {
    const existingAdmin = db.prepare('SELECT id, password_salt, password_hash FROM admin_users WHERE email = ?')
      .get(normalizedAdminEmail);
    if (!existingAdmin) {
      db.prepare(`
        INSERT INTO admin_users (id, email, name, role, status, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, 'super_admin', 'active', ?, ?, ?)
      `).run(`adm_${randomUUID()}`, normalizedAdminEmail, adminName, adminPasswordSalt,
        adminPasswordHash, new Date(now()).toISOString());
    } else if (existingAdmin.password_salt !== adminPasswordSalt ||
               existingAdmin.password_hash !== adminPasswordHash) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`
          UPDATE admin_users SET name = ?, role = 'super_admin', status = 'active',
            password_salt = ?, password_hash = ? WHERE email = ?
        `).run(adminName, adminPasswordSalt, adminPasswordHash, normalizedAdminEmail);
        db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(existingAdmin.id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  const passwordDigest = (password, salt) =>
    scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });

  function safeEqual(left, right) {
    return left.length === right.length && timingSafeEqual(left, right);
  }

  function insertItems(accountId, items) {
    const insert = db.prepare(`
      INSERT INTO stock_items
        (account_id, id, name, category, price, cost_price, stock_remaining,
         units_sold, sku, image_url, reorder_level, payload_ciphertext)
      VALUES (?, ?, ?, 'encrypted', 0, 0, 0, 0, '', '', 0, ?)
    `);
    for (const item of items) {
      const payloadCiphertext = encryptText(
        JSON.stringify({
          id: item.id,
          name: item.name,
          category: item.category,
          price: item.price,
          costPrice: item.costPrice,
          stockRemaining: item.stockRemaining,
          unitsSold: item.unitsSold,
          sku: item.sku,
          imageUrl: item.imageUrl,
          reorderLevel: item.reorderLevel,
        }),
        `stock:${accountId}:${item.id}`,
      );
      insert.run(accountId, item.id, REDACTED_TEXT, payloadCiphertext);
    }
  }

  function createSession(accountId) {
    const token = randomBytes(32).toString('base64url');
    const syncSigningKey = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const timestamp = now();
    db.prepare(`
      INSERT INTO sessions (token_hash, account_id, expires_at, created_at, sync_key_ciphertext)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      tokenHash,
      accountId,
      PERSISTENT_SESSION_EXPIRY,
      timestamp,
      encryptText(syncSigningKey, `session:${tokenHash}`),
    );
    return { token, syncSigningKey };
  }

  function hashToken(value) {
    return createHash('sha256').update(value).digest('hex');
  }

  function withTransaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function register({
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
    return withTransaction(() => {
      if (db.prepare('SELECT 1 FROM accounts WHERE email = ?').get(email)) {
        return { conflict: true };
      }
      const normalizedCode = String(referralCode).trim().toUpperCase();
      const normalizedCounty = normalizeKenyanCounty(county);
      const referrer = normalizedCode
        ? decryptAccountRow(db.prepare('SELECT * FROM accounts WHERE referral_code = ?').get(normalizedCode))
        : null;
      if (normalizedCode && !referrer) return { invalidReferral: true };
      if (referrer) {
        const normalizedPhoneHash = hashPhone(phone);
        if (referrer.email === email ||
            (normalizedPhoneHash && referrer.phone_hash && normalizedPhoneHash === referrer.phone_hash)) {
          return { invalidReferral: true };
        }
        if (!normalizedCounty ||
            !hasReferralLocation(referrer.country, referrer.county)) {
          return { referralLocationRequired: true };
        }
      }
      const id = `usr_${randomUUID()}`;
      const createdAt = new Date(now()).toISOString();
      const salt = randomBytes(16);
      const digest = passwordDigest(password, salt);
      const safeCounty = normalizedCounty ?? '';
      const optInInt = marketingOptIn === false ? 0 : 1;
      const cookiesAcceptedAt = cookiesAccepted === false ? '' : createdAt;
      db.prepare(`
        INSERT INTO accounts
          (id, email, name, shop_name, phone, phone_ciphertext, phone_hash,
           name_ciphertext, shop_name_ciphertext, county_ciphertext,
           country, county, county_detected, referral_code,
           marketing_opt_in, cookies_accepted_at, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        email,
        REDACTED_TEXT,
        REDACTED_TEXT,
        encryptPhone(phone),
        hashPhone(phone),
        encryptText(name, `account:${id}:name`),
        encryptText(shopName, `account:${id}:shop_name`),
        encryptText(safeCounty, `account:${id}:county`),
        'KE',
        normalizedCounty && normalizedCode ? 1 : 0,
        generateReferralCode(db),
        optInInt,
        cookiesAcceptedAt,
        salt.toString('hex'),
        digest,
        createdAt,
      );
      db.prepare(`
        INSERT INTO password_history (id, account_id, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(`pwh_${randomUUID()}`, id, salt.toString('hex'), digest, now());
      insertItems(id, items);
      if (referrer) {
        db.prepare(`
          INSERT INTO referral_rewards
            (id, referrer_account_id, referred_account_id, points, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          randomUUID(),
          referrer.id,
          id,
          referralPoints(referrer, { county: normalizedCounty }),
          now(),
        );
      }
      const session = createSession(id);
      return {
        conflict: false,
        sessionToken: session.token,
        syncSigningKey: session.syncSigningKey,
        user: {
          id,
          email,
          name,
          shopName,
          phone,
          country: 'KE',
          county: safeCounty,
          referralCode: db.prepare('SELECT referral_code FROM accounts WHERE id = ?').get(id).referral_code,
          marketingOptIn: optInInt === 1,
          cookiesAcceptedAt,
          createdAt,
        },
      };
    });
  }

  function updateAccountPreferences(accountId, { marketingOptIn } = {}) {
    const account = db.prepare('SELECT id FROM accounts WHERE id = ?').get(accountId);
    if (!account) return null;
    if (typeof marketingOptIn === 'boolean') {
      db.prepare('UPDATE accounts SET marketing_opt_in = ? WHERE id = ?')
        .run(marketingOptIn ? 1 : 0, accountId);
    }
    return profile(
      db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId),
      decryptPhone,
      decryptText,
    );
  }

  function updateReferralLocation(accountId, county) {
    const normalizedCounty = normalizeKenyanCounty(county);
    if (!normalizedCounty) return null;
    return withTransaction(() => {
      const account = decryptAccountRow(
        db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId),
      );
      if (!account) return null;
      const hasRewards = db.prepare(`
        SELECT 1 FROM referral_rewards
        WHERE referrer_account_id = ? OR referred_account_id = ?
        LIMIT 1
      `).get(accountId, accountId);
      if (hasRewards &&
          normalizeKenyanCounty(account.county) !== normalizedCounty) {
        return false;
      }
      db.prepare('UPDATE accounts SET country = ?, county = ?, county_ciphertext = ?, county_detected = 1 WHERE id = ?')
        .run('KE', '', encryptText(normalizedCounty, `account:${accountId}:county`), accountId);
      return profile(db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId), decryptPhone, decryptText);
    });
  }

  function getReferralSummary(accountId) {
    const accountRow = db.prepare(
      'SELECT id, referral_code, country, county, county_ciphertext, county_detected FROM accounts WHERE id = ?',
    ).get(accountId);
    if (!accountRow) return null;
    const account = decryptAccountRow(accountRow);
    const totals = db.prepare(`
      SELECT COUNT(*) AS referralCount,
        COALESCE(SUM(points), 0) AS totalPoints,
        SUM(CASE WHEN points = 50 THEN 1 ELSE 0 END) AS sameCountyCount,
        SUM(CASE WHEN points = 75 THEN 1 ELSE 0 END) AS differentCountyCount
      FROM referral_rewards WHERE referrer_account_id = ?
    `).get(accountId);
    const totalPoints = Number(totals.totalPoints ?? 0);
    const threshold = 200;
    return {
      referralCode: account.referral_code,
      country: account.country ?? '',
      county: account.county ?? '',
      hasLocation: account.county_detected === 1 &&
        hasReferralLocation(account.country, account.county),
      referralCount: Number(totals.referralCount ?? 0),
      sameCountyCount: Number(totals.sameCountyCount ?? 0),
      differentCountyCount: Number(totals.differentCountyCount ?? 0),
      totalPoints,
      pointsToRedemption: Math.max(0, threshold - totalPoints),
      redemptionThreshold: threshold,
      redemptionAvailable: totalPoints >= threshold,
      redemptionImplemented: false,
    };
  }

  function login(email, password) {
    const row = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
    const salt = row ? Buffer.from(row.password_salt, 'hex') : DUMMY_SALT;
    const expected = row ? Buffer.from(row.password_hash, 'hex') : DUMMY_HASH;
    const candidate = Buffer.from(passwordDigest(password, salt), 'hex');
    const matches = candidate.length === expected.length && timingSafeEqual(candidate, expected);
    if (!row || !matches) return null;
    if (row.status !== 'active') return { suspended: true };
    const session = createSession(row.id);
    return {
      sessionToken: session.token,
      syncSigningKey: session.syncSigningKey,
      user: profile(row, decryptPhone, decryptText),
    };
  }

  function isAccountSuspended(email) {
    return db.prepare('SELECT 1 FROM accounts WHERE email = ? AND status = ?')
      .get(email, 'suspended') !== undefined;
  }

  function getSuspendedAccountForSupport(email, password) {
    const row = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
    const salt = row ? Buffer.from(row.password_salt, 'hex') : DUMMY_SALT;
    const expected = row ? Buffer.from(row.password_hash, 'hex') : DUMMY_HASH;
    const candidate = Buffer.from(passwordDigest(password, salt), 'hex');
    const matches = candidate.length === expected.length && timingSafeEqual(candidate, expected);
    if (!row || row.status !== 'suspended' || !matches) return null;
    const decrypted = decryptAccountRow(row);
    return {
      id: decrypted.id,
      name: decrypted.name,
      shopName: decrypted.shopName,
      phone: decrypted.phone,
      email: decrypted.email,
    };
  }

  function resetPassword(email, password) {
    const account = db.prepare('SELECT id, password_salt, password_hash FROM accounts WHERE email = ?').get(email);
    if (!account) return { found: false, reused: false, updated: false };

    const history = db.prepare('SELECT password_salt, password_hash FROM password_history WHERE account_id = ?').all(account.id);
    const matchesHash = (saltHex, hashHex) => {
      if (!saltHex || !hashHex) return false;
      const candidate = Buffer.from(passwordDigest(password, Buffer.from(saltHex, 'hex')), 'hex');
      const expected = Buffer.from(hashHex, 'hex');
      return candidate.length === expected.length && timingSafeEqual(candidate, expected);
    };
    if (matchesHash(account.password_salt, account.password_hash) || history.some((h) => matchesHash(h.password_salt, h.password_hash))) {
      return { found: true, reused: true, updated: false };
    }

    const salt = randomBytes(16);
    const digest = passwordDigest(password, salt);
    const ts = now();
    return withTransaction(() => {
      const updated = db.prepare(`
        UPDATE accounts SET password_salt = ?, password_hash = ? WHERE id = ?
      `).run(salt.toString('hex'), digest, account.id);
      if (history.length === 0 && account.password_salt && account.password_hash) {
        db.prepare(`
          INSERT INTO password_history (id, account_id, password_salt, password_hash, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(`pwh_${randomUUID()}`, account.id, account.password_salt, account.password_hash, Math.max(0, ts - 1));
      }
      db.prepare(`
        INSERT INTO password_history (id, account_id, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(`pwh_${randomUUID()}`, account.id, salt.toString('hex'), digest, ts);
      db.prepare('DELETE FROM sessions WHERE account_id = ?').run(account.id);
      return { found: true, reused: false, updated: updated.changes === 1 };
    });
  }

  function authenticate(token) {
    if (typeof token !== 'string' || token.length < 40 || token.length > 128) return null;
    const tokenHash = hashToken(token);
    const row = db.prepare(`
      SELECT sessions.account_id, sessions.expires_at, sessions.sync_key_ciphertext, accounts.*
      FROM sessions JOIN accounts ON accounts.id = sessions.account_id
      WHERE sessions.token_hash = ?
    `).get(tokenHash);
    if (!row || row.status !== 'active') return null;
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
      .run(PERSISTENT_SESSION_EXPIRY, tokenHash);
    const syncSigningKey = row.sync_key_ciphertext
      ? decryptText(row.sync_key_ciphertext, `session:${tokenHash}`)
      : null;
    return {
      id: row.account_id,
      user: profile(row, decryptPhone, decryptText),
      tokenHash,
      syncSigningKey,
    };
  }

  function publicAdmin(row) {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at ?? null,
    };
  }

  function adminLogin(email, password) {
    const normalizedEmail = String(email ?? '').trim().toLowerCase();
    const row = db.prepare('SELECT * FROM admin_users WHERE email = ?').get(normalizedEmail);
    const salt = row ? Buffer.from(row.password_salt, 'hex') : DUMMY_SALT;
    const expected = row ? Buffer.from(row.password_hash, 'hex') : DUMMY_HASH;
    const candidate = passwordDigest(String(password ?? ''), salt);
    const matches = safeEqual(candidate, expected);
    if (!row || !matches || row.status !== 'active') return null;

    const token = randomBytes(32).toString('base64url');
    const timestamp = now();
    db.prepare(`
      INSERT INTO admin_sessions (token_hash, admin_id, expires_at, created_at)
      VALUES (?, ?, ?, ?)
    `).run(hashToken(token), row.id, timestamp + ADMIN_SESSION_TTL_MS, timestamp);
    db.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?')
      .run(new Date(timestamp).toISOString(), row.id);
    return { sessionToken: token, admin: publicAdmin({ ...row, last_login_at: new Date(timestamp).toISOString() }) };
  }

  function authenticateAdmin(token) {
    if (typeof token !== 'string' || token.length < 40 || token.length > 128) return null;
    const tokenHash = hashToken(token);
    const timestamp = now();
    const row = db.prepare(`
      SELECT admin_sessions.admin_id, admin_sessions.expires_at, admin_users.*
      FROM admin_sessions JOIN admin_users ON admin_users.id = admin_sessions.admin_id
      WHERE admin_sessions.token_hash = ?
    `).get(tokenHash);
    if (!row || row.status !== 'active' || row.expires_at <= timestamp) {
      if (row) db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    db.prepare('UPDATE admin_sessions SET expires_at = ? WHERE token_hash = ?')
      .run(timestamp + ADMIN_SESSION_TTL_MS, tokenHash);
    return { id: row.admin_id, user: publicAdmin(row), tokenHash };
  }

  function revokeAdminSession(tokenHash) {
    db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
  }

  function listAdminAccounts() {
    return db.prepare(`
      SELECT id, email, name, role, status, created_at AS createdAt,
        last_login_at AS lastLoginAt
      FROM admin_users ORDER BY created_at ASC
    `).all();
  }

  function accountStockMap() {
    const map = new Map();
    const rows = db.prepare(`
      SELECT account_id, id, name, category, price, cost_price, stock_remaining,
        units_sold, sku, image_url, reorder_level, payload_ciphertext
      FROM stock_items
    `).all();
    for (const row of rows) {
      let list = map.get(row.account_id);
      if (!list) {
        list = [];
        map.set(row.account_id, list);
      }
      list.push(decryptStockRow(row));
    }
    return map;
  }

  function deviceSummaryByAccount() {
    const map = new Map();
    const rows = db.prepare(`
      SELECT account_id AS accountId, platform, app_version_code AS appVersionCode,
        COALESCE(status, 'installed') AS status,
        updated_at AS updatedAt,
        last_checked_at AS lastCheckedAt,
        uninstalled_at AS uninstalledAt
      FROM notification_devices
    `).all();
    for (const row of rows) {
      let bucket = map.get(row.accountId);
      if (!bucket) {
        bucket = {
          installedCount: 0,
          uninstalledCount: 0,
          maxVersionCode: null,
          lastCheckedAt: null,
          uninstalledAt: null,
          lastDeviceSeenAt: null,
        };
        map.set(row.accountId, bucket);
      }
      if (row.status === 'uninstalled') {
        bucket.uninstalledCount += 1;
        if (row.uninstalledAt && (!bucket.uninstalledAt || row.uninstalledAt > bucket.uninstalledAt)) {
          bucket.uninstalledAt = row.uninstalledAt;
        }
      } else {
        bucket.installedCount += 1;
      }
      if (row.appVersionCode && (!bucket.maxVersionCode || row.appVersionCode > bucket.maxVersionCode)) {
        bucket.maxVersionCode = row.appVersionCode;
      }
      if (row.lastCheckedAt && (!bucket.lastCheckedAt || row.lastCheckedAt > bucket.lastCheckedAt)) {
        bucket.lastCheckedAt = row.lastCheckedAt;
      }
      if (row.updatedAt && (!bucket.lastDeviceSeenAt || row.updatedAt > bucket.lastDeviceSeenAt)) {
        bucket.lastDeviceSeenAt = row.updatedAt;
      }
    }
    return map;
  }

  function resolveInstallInfo(accountRow, deviceBucket) {
    const installStatus = !deviceBucket
      ? 'unknown'
      : deviceBucket.installedCount > 0
        ? 'installed'
        : deviceBucket.uninstalledCount > 0
          ? 'uninstalled'
          : 'unknown';
    const appVersionCode = deviceBucket?.maxVersionCode ?? accountRow.lastAppVersionCode ?? null;
    const lastSeenAt = accountRow.lastSeenAt ||
      (deviceBucket?.lastDeviceSeenAt ? new Date(deviceBucket.lastDeviceSeenAt).toISOString() : '');
    const installCheckedAt = deviceBucket?.lastCheckedAt
      ? new Date(deviceBucket.lastCheckedAt).toISOString()
      : '';
    const uninstalledAt = installStatus === 'uninstalled' && deviceBucket?.uninstalledAt
      ? new Date(deviceBucket.uninstalledAt).toISOString()
      : '';
    return {
      installStatus,
      appVersionCode,
      lastSeenAt,
      installCheckedAt,
      uninstalledAt,
      installedDeviceCount: deviceBucket?.installedCount ?? 0,
      uninstalledDeviceCount: deviceBucket?.uninstalledCount ?? 0,
    };
  }

  function adminUsers(search = '', { status = 'all', limit = 60, offset = 0 } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 60)));
    const safeOffset = Math.max(0, Math.min(1_000_000_000, Math.floor(Number(offset) || 0)));
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const digitsTerm = term.replace(/\D+/g, '');
    const phoneHash = hashPhone(search);
    const statusFilter = ['active', 'suspended'].includes(status) ? status : null;
    const stockByAccount = accountStockMap();
    const devicesByAccount = deviceSummaryByAccount();
    const referredByMap = new Map();
    for (const refRow of db.prepare(`
      SELECT r.referred_account_id AS referredId, r.points AS points, r.created_at AS referredAt,
        inv.id AS referrerId, inv.name AS referrerName, inv.shop_name AS referrerShop,
        inv.name_ciphertext AS referrerNameCiphertext, inv.shop_name_ciphertext AS referrerShopCiphertext,
        inv.email AS referrerEmail, inv.phone_ciphertext AS referrerPhoneCiphertext,
        inv.phone AS referrerPhone, inv.referral_code AS referrerCode
      FROM referral_rewards r
      JOIN accounts inv ON inv.id = r.referrer_account_id
    `).all()) {
      const inv = decryptAccountRow({
        id: refRow.referrerId,
        name: refRow.referrerName,
        name_ciphertext: refRow.referrerNameCiphertext,
        shop_name: refRow.referrerShop,
        shop_name_ciphertext: refRow.referrerShopCiphertext,
        phone_ciphertext: refRow.referrerPhoneCiphertext,
        phone: refRow.referrerPhone,
      });
      referredByMap.set(refRow.referredId, {
        id: refRow.referrerId,
        name: inv.name,
        shopName: inv.shopName,
        email: refRow.referrerEmail,
        phone: inv.phone,
        referralCode: refRow.referrerCode ?? '',
        points: Number(refRow.points ?? 0),
        referredAt: refRow.referredAt,
      });
    }
    const rows = db.prepare(`
      SELECT a.id, a.name, a.shop_name, a.email, a.phone_ciphertext, a.phone,
        a.phone_hash, a.name_ciphertext, a.shop_name_ciphertext, a.county_ciphertext,
        a.country, a.county, a.referral_code AS referralCode,
        a.marketing_opt_in AS marketingOptIn, a.cookies_accepted_at AS cookiesAcceptedAt,
        a.last_seen_at AS lastSeenAt, a.last_app_version_code AS lastAppVersionCode,
        a.created_at AS createdAt, a.status,
        (SELECT COUNT(*) FROM referral_rewards r WHERE r.referrer_account_id = a.id) AS referralCount,
        (SELECT COALESCE(SUM(points), 0) FROM referral_rewards r WHERE r.referrer_account_id = a.id) AS referralPoints,
        (SELECT COUNT(*) FROM sessions ss WHERE ss.account_id = a.id) AS sessionCount,
        (SELECT COUNT(*) FROM notification_devices nd WHERE nd.account_id = a.id AND COALESCE(nd.status, 'installed') = 'installed') AS deviceCount
      FROM accounts a
      WHERE (? IS NULL OR a.status = ?)
      ORDER BY a.created_at DESC
    `).all(statusFilter, statusFilter).map((row) => {
      const account = decryptAccountRow(row);
      const digits = normalizedPhone(account.phone);
      const items = stockByAccount.get(row.id) ?? [];
      let unitsOnHand = 0;
      let unitsSold = 0;
      for (const item of items) {
        unitsOnHand += item.stockRemaining;
        unitsSold += item.unitsSold;
      }
      const referredBy = referredByMap.get(row.id) ?? null;
      const install = resolveInstallInfo(row, devicesByAccount.get(row.id));
      return {
        id: row.id,
        name: account.name,
        shopName: account.shopName,
        email: row.email,
        phone: account.phone,
        phoneMasked: digits ? `•••• ${digits.slice(-4)}` : '',
        phoneHash: row.phone_hash,
        country: row.country,
        county: account.county,
        referralCode: row.referralCode ?? '',
        referredBy,
        marketingOptIn: row.marketingOptIn !== 0,
        cookiesAcceptedAt: row.cookiesAcceptedAt ?? '',
        ...install,
        createdAt: row.createdAt,
        status: row.status,
        productCount: items.length,
        unitsOnHand,
        unitsSold,
        referralCount: Number(row.referralCount),
        referralPoints: Number(row.referralPoints),
        sessionCount: Number(row.sessionCount),
        deviceCount: Number(row.deviceCount),
      };
    }).filter((entry) => {
      if (!term) return true;
      const phoneDigits = normalizedPhone(entry.phone);
      return entry.name.toLowerCase().includes(term) ||
        entry.shopName.toLowerCase().includes(term) ||
        entry.email.toLowerCase().includes(term) ||
        entry.phone.toLowerCase().includes(term) ||
        (digitsTerm.length >= 3 && phoneDigits.includes(digitsTerm)) ||
        entry.county.toLowerCase().includes(term) ||
        entry.referralCode.toLowerCase().includes(term) ||
        (entry.referredBy?.shopName?.toLowerCase().includes(term) ?? false) ||
        (entry.referredBy?.email?.toLowerCase().includes(term) ?? false) ||
        (entry.referredBy?.referralCode?.toLowerCase().includes(term) ?? false) ||
        (phoneHash && entry.phoneHash === phoneHash);
    });
    const paged = rows.slice(safeOffset, safeOffset + safeLimit).map(({ phoneHash: _, ...rest }) => rest);
    return { items: paged, total: rows.length, limit: safeLimit, offset: safeOffset };
  }

  function adminUserDetails(accountId) {
    const row = db.prepare(`
      SELECT id, name, shop_name, email, phone_ciphertext, phone,
        phone_hash AS phoneHash, name_ciphertext, shop_name_ciphertext, county_ciphertext,
        country, county, county_detected AS countyDetected,
        referral_code AS referralCode, marketing_opt_in AS marketingOptIn,
        cookies_accepted_at AS cookiesAcceptedAt,
        last_seen_at AS lastSeenAt, last_app_version_code AS lastAppVersionCode,
        created_at AS createdAt, status
      FROM accounts WHERE id = ?
    `).get(accountId);
    if (!row) return null;
    const decrypted = decryptAccountRow(row);
    const install = resolveInstallInfo(row, deviceSummaryByAccount().get(accountId));
    const user = {
      id: decrypted.id,
      name: decrypted.name,
      shopName: decrypted.shopName,
      email: decrypted.email,
      phone: decrypted.phone,
      phoneHash: row.phoneHash,
      country: decrypted.country,
      county: decrypted.county,
      countyDetected: row.countyDetected === 1,
      referralCode: row.referralCode,
      marketingOptIn: row.marketingOptIn !== 0,
      cookiesAcceptedAt: row.cookiesAcceptedAt ?? '',
      ...install,
      createdAt: row.createdAt,
      status: row.status,
    };
    const storedImageIds = new Set(
      db.prepare('SELECT item_id FROM stock_images WHERE account_id = ?').all(accountId).map((r) => r.item_id),
    );
    const stock = listStock(accountId)
      .map((item) => ({ ...item, hasImage: storedImageIds.has(item.id) ? 1 : 0 }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    const referrals = db.prepare(`
      SELECT r.id, r.points, r.created_at AS createdAt,
        CASE WHEN r.referrer_account_id = ? THEN 'invited' ELSE 'referred' END AS direction,
        other.id AS otherId, other.name AS otherName, other.shop_name AS otherShop,
        other.name_ciphertext AS otherNameCiphertext, other.shop_name_ciphertext AS otherShopCiphertext,
        other.phone_ciphertext AS otherPhoneCiphertext, other.phone AS otherPhone,
        other.county_ciphertext AS otherCountyCiphertext, other.county AS otherCounty,
        other.referral_code AS otherReferralCode, other.marketing_opt_in AS otherMarketingOptIn,
        other.email AS otherEmail
      FROM referral_rewards r
      JOIN accounts other ON other.id = CASE
        WHEN r.referrer_account_id = ? THEN r.referred_account_id
        ELSE r.referrer_account_id END
      WHERE r.referrer_account_id = ? OR r.referred_account_id = ?
      ORDER BY r.created_at DESC
    `).all(accountId, accountId, accountId, accountId).map((ref) => {
      const otherDecrypted = decryptAccountRow({
        id: ref.otherId,
        name: ref.otherName,
        name_ciphertext: ref.otherNameCiphertext,
        shop_name: ref.otherShop,
        shop_name_ciphertext: ref.otherShopCiphertext,
        phone_ciphertext: ref.otherPhoneCiphertext,
        phone: ref.otherPhone,
        county_ciphertext: ref.otherCountyCiphertext,
        county: ref.otherCounty,
      });
      return {
        id: ref.id,
        points: ref.points,
        createdAt: ref.createdAt,
        direction: ref.direction,
        otherId: ref.otherId,
        otherName: otherDecrypted.name,
        otherShop: otherDecrypted.shopName,
        otherEmail: ref.otherEmail,
        otherPhone: otherDecrypted.phone,
        otherCounty: otherDecrypted.county,
        otherReferralCode: ref.otherReferralCode ?? '',
        otherMarketingOptIn: ref.otherMarketingOptIn !== 0,
      };
    });
    const extra = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM sessions WHERE account_id = ?) AS sessionCount,
        (SELECT COUNT(*) FROM notification_devices WHERE account_id = ?) AS deviceCount,
        (SELECT COUNT(*) FROM stock_images WHERE account_id = ?) AS imageCount
    `).get(accountId, accountId, accountId);
    return {
      user,
      stock,
      referrals,
      activity: {
        sessionCount: Number(extra.sessionCount),
        deviceCount: install.installedDeviceCount,
        installedDeviceCount: install.installedDeviceCount,
        uninstalledDeviceCount: install.uninstalledDeviceCount,
        installStatus: install.installStatus,
        installCheckedAt: install.installCheckedAt,
        lastSeenAt: install.lastSeenAt,
        imageCount: Number(extra.imageCount),
      },
    };
  }

  function setCustomerStatus(accountId, status) {
    if (!['active', 'suspended'].includes(status)) return false;
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db.prepare('UPDATE accounts SET status = ? WHERE id = ?').run(status, accountId);
      if (result.changes === 1 && status === 'suspended') {
        db.prepare('DELETE FROM sessions WHERE account_id = ?').run(accountId);
        db.prepare('DELETE FROM notification_devices WHERE account_id = ?').run(accountId);
      }
      db.exec('COMMIT');
      return result.changes === 1;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function adminExportData(dataset = 'all') {
    const allowed = new Set(['users', 'inventory', 'referrals', 'all']);
    if (!allowed.has(dataset)) return null;
    const stockByAccount = accountStockMap();
    const devicesByAccount = deviceSummaryByAccount();
    const users = () => db.prepare(`
      SELECT id, name, shop_name, email,
        phone_ciphertext, phone, phone_hash AS phoneHash,
        name_ciphertext, shop_name_ciphertext, county_ciphertext,
        country, county, referral_code AS referralCode,
        marketing_opt_in AS marketingOptIn, cookies_accepted_at AS cookiesAcceptedAt,
        last_seen_at AS lastSeenAt, last_app_version_code AS lastAppVersionCode,
        created_at AS createdAt, status,
        (SELECT COUNT(*) FROM referral_rewards r WHERE r.referrer_account_id = accounts.id) AS referralCount,
        (SELECT COALESCE(SUM(points), 0) FROM referral_rewards r WHERE r.referrer_account_id = accounts.id) AS referralPoints
      FROM accounts ORDER BY created_at ASC
    `).all().map((row) => {
      const account = decryptAccountRow(row);
      const install = resolveInstallInfo(row, devicesByAccount.get(row.id));
      const items = stockByAccount.get(row.id) ?? [];
      let unitsOnHand = 0;
      let unitsSold = 0;
      for (const item of items) {
        unitsOnHand += item.stockRemaining;
        unitsSold += item.unitsSold;
      }
      return {
        id: row.id,
        name: account.name,
        shopName: account.shopName,
        email: row.email,
        phone: account.phone,
        phoneHash: row.phoneHash,
        country: row.country,
        county: account.county,
        referralCode: row.referralCode ?? '',
        referralCount: Number(row.referralCount ?? 0),
        referralPoints: Number(row.referralPoints ?? 0),
        marketingOptIn: row.marketingOptIn !== 0,
        cookiesAcceptedAt: row.cookiesAcceptedAt ?? '',
        installStatus: install.installStatus,
        appVersionCode: install.appVersionCode,
        lastSeenAt: install.lastSeenAt,
        installCheckedAt: install.installCheckedAt,
        uninstalledAt: install.uninstalledAt,
        createdAt: row.createdAt,
        status: row.status,
        productCount: items.length,
        unitsOnHand,
        unitsSold,
      };
    });
    const inventory = () => db.prepare(`
      SELECT a.id AS accountId, a.shop_name, a.shop_name_ciphertext, a.email AS accountEmail,
        s.account_id, s.id, s.name, s.category, s.price, s.cost_price,
        s.stock_remaining, s.units_sold, s.sku, s.image_url, s.reorder_level, s.payload_ciphertext,
        EXISTS(SELECT 1 FROM stock_images i
          WHERE i.account_id = s.account_id AND i.item_id = s.id) AS hasStoredImage
      FROM stock_items s JOIN accounts a ON a.id = s.account_id
    `).all().map((row) => {
      const item = decryptStockRow(row);
      const account = decryptAccountRow({
        id: row.accountId,
        shop_name: row.shop_name,
        shop_name_ciphertext: row.shop_name_ciphertext,
      });
      return {
        accountId: row.accountId,
        shopName: account.shopName,
        accountEmail: row.accountEmail,
        productId: item.id,
        name: item.name,
        category: item.category,
        price: item.price,
        costPrice: item.costPrice,
        stockRemaining: item.stockRemaining,
        unitsSold: item.unitsSold,
        sku: item.sku,
        imageUrl: item.imageUrl,
        reorderLevel: item.reorderLevel,
        hasStoredImage: Boolean(row.hasStoredImage),
      };
    }).sort((a, b) =>
      a.shopName.localeCompare(b.shopName, undefined, { sensitivity: 'base' }) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
    const referrals = () => db.prepare(`
      SELECT r.id, r.points, r.created_at AS createdAt,
        referrer.id AS referrerId, referrer.name AS referrerName,
        referrer.name_ciphertext AS referrerNameCiphertext,
        referrer.shop_name AS referrerShop,
        referrer.shop_name_ciphertext AS referrerShopCiphertext,
        referrer.phone_ciphertext AS referrerPhoneCiphertext, referrer.phone AS referrerPhone,
        referrer.county_ciphertext AS referrerCountyCiphertext, referrer.county AS referrerCounty,
        referrer.referral_code AS referrerCode, referrer.marketing_opt_in AS referrerMarketingOptIn,
        referrer.email AS referrerEmail,
        referred.id AS referredId, referred.name AS referredName,
        referred.name_ciphertext AS referredNameCiphertext,
        referred.shop_name AS referredShop,
        referred.shop_name_ciphertext AS referredShopCiphertext,
        referred.phone_ciphertext AS referredPhoneCiphertext, referred.phone AS referredPhone,
        referred.county_ciphertext AS referredCountyCiphertext, referred.county AS referredCounty,
        referred.referral_code AS referredCode, referred.marketing_opt_in AS referredMarketingOptIn,
        referred.email AS referredEmail
      FROM referral_rewards r
      JOIN accounts referrer ON referrer.id = r.referrer_account_id
      JOIN accounts referred ON referred.id = r.referred_account_id
      ORDER BY r.created_at ASC
    `).all().map((row) => {
      const referrerAcc = decryptAccountRow({
        id: row.referrerId,
        name: row.referrerName,
        name_ciphertext: row.referrerNameCiphertext,
        shop_name: row.referrerShop,
        shop_name_ciphertext: row.referrerShopCiphertext,
        phone_ciphertext: row.referrerPhoneCiphertext,
        phone: row.referrerPhone,
        county_ciphertext: row.referrerCountyCiphertext,
        county: row.referrerCounty,
      });
      const referredAcc = decryptAccountRow({
        id: row.referredId,
        name: row.referredName,
        name_ciphertext: row.referredNameCiphertext,
        shop_name: row.referredShop,
        shop_name_ciphertext: row.referredShopCiphertext,
        phone_ciphertext: row.referredPhoneCiphertext,
        phone: row.referredPhone,
        county_ciphertext: row.referredCountyCiphertext,
        county: row.referredCounty,
      });
      return {
        id: row.id,
        points: row.points,
        createdAt: row.createdAt,
        referrerId: row.referrerId,
        referrerName: referrerAcc.name,
        referrerShop: referrerAcc.shopName,
        referrerEmail: row.referrerEmail,
        referrerPhone: referrerAcc.phone,
        referrerCounty: referrerAcc.county,
        referrerCode: row.referrerCode ?? '',
        referrerMarketingOptIn: row.referrerMarketingOptIn !== 0,
        referredId: row.referredId,
        referredName: referredAcc.name,
        referredShop: referredAcc.shopName,
        referredEmail: row.referredEmail,
        referredPhone: referredAcc.phone,
        referredCounty: referredAcc.county,
        referredCode: row.referredCode ?? '',
        referredMarketingOptIn: row.referredMarketingOptIn !== 0,
      };
    });
    if (dataset === 'users') return users();
    if (dataset === 'inventory') return inventory();
    if (dataset === 'referrals') return referrals();
    return { generatedAt: new Date(now()).toISOString(), users: users(), inventory: inventory(), referrals: referrals() };
  }

  function listStock(accountId) {
    const items = db.prepare(`
      SELECT account_id, id, name, category, price, cost_price AS costPrice,
        stock_remaining AS stockRemaining, units_sold AS unitsSold,
        sku, image_url AS imageUrl, reorder_level AS reorderLevel, payload_ciphertext
      FROM stock_items WHERE account_id = ? ORDER BY rowid
    `).all(accountId).map(decryptStockRow);
    const missingUrl = items.some((item) => !item.imageUrl);
    if (!missingUrl) return items;
    const storedImageIds = new Set(
      db.prepare('SELECT item_id FROM stock_images WHERE account_id = ?').all(accountId).map((r) => r.item_id),
    );
    const teleDriveFiles = listTeleDriveStockFilenames(accountId);
    return items.map((item) => {
      if (item.imageUrl) return item;
      const inDb = storedImageIds.has(item.id);
      const inTeleDrive = !inDb && teleDriveFiles.some(
        (fileName) => matchTeleDriveStockFilename(fileName, item.id) !== null,
      );
      return (inDb || inTeleDrive)
        ? { ...item, imageUrl: `stock-image:${item.id}` }
        : item;
    });
  }

  function resolveOverviewWindow({ nowMs, range = '6m', from = '', to = '', months = null }) {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const endDate = new Date(nowMs);
    const utcDayStart = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0);
    const utcMonthStart = (year, monthIndex) => Date.UTC(year, monthIndex, 1, 0, 0, 0, 0);
    const fmtDate = (ms) => new Date(ms).toISOString().slice(0, 10);
    const parseYmd = (value) => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return null;
      const ms = Date.parse(`${value.trim()}T00:00:00.000Z`);
      return Number.isFinite(ms) ? ms : null;
    };

    const allowed = new Set(['today', '7d', '30d', '3m', '6m', '12m', 'ytd', 'all', 'custom']);
    let effectiveRange = allowed.has(range) ? range : '6m';
    if (months !== null && Number.isFinite(Number(months)) && range === '6m') {
      const m = Math.max(1, Math.min(24, Math.floor(Number(months))));
      if (m === 3) effectiveRange = '3m';
      else if (m === 12) effectiveRange = '12m';
    }

    let startMs;
    let endMs = nowMs;
    let label = 'Last 6 months';

    if (effectiveRange === 'today') {
      startMs = utcDayStart(endDate);
      label = 'Today';
    } else if (effectiveRange === '7d') {
      startMs = utcDayStart(new Date(nowMs - 6 * DAY_MS));
      label = 'Last 7 days';
    } else if (effectiveRange === '30d') {
      startMs = utcDayStart(new Date(nowMs - 29 * DAY_MS));
      label = 'Last 30 days';
    } else if (effectiveRange === '3m') {
      startMs = utcMonthStart(endDate.getUTCFullYear(), endDate.getUTCMonth() - 2);
      label = 'Last 3 months';
    } else if (effectiveRange === '12m') {
      startMs = utcMonthStart(endDate.getUTCFullYear(), endDate.getUTCMonth() - 11);
      label = 'Last 12 months';
    } else if (effectiveRange === 'ytd') {
      startMs = Date.UTC(endDate.getUTCFullYear(), 0, 1, 0, 0, 0, 0);
      label = `Year ${endDate.getUTCFullYear()}`;
    } else if (effectiveRange === 'all') {
      const earliestAcc = db.prepare('SELECT MIN(created_at) AS minAt FROM accounts').get()?.minAt;
      const earliestRef = db.prepare('SELECT MIN(created_at) AS minAt FROM referral_rewards').get()?.minAt;
      const candidates = [
        earliestAcc ? Date.parse(earliestAcc) : null,
        earliestRef ? Number(earliestRef) : null,
      ].filter((v) => Number.isFinite(v));
      startMs = candidates.length
        ? utcDayStart(new Date(Math.min(...candidates)))
        : utcMonthStart(endDate.getUTCFullYear(), endDate.getUTCMonth() - 5);
      label = 'All time';
    } else if (effectiveRange === 'custom') {
      const parsedFrom = parseYmd(from);
      const parsedTo = parseYmd(to);
      if (parsedFrom !== null && parsedTo !== null) {
        const low = Math.min(parsedFrom, parsedTo);
        const high = Math.max(parsedFrom, parsedTo);
        startMs = low;
        endMs = high + DAY_MS - 1;
        label = low === high ? fmtDate(low) : `${fmtDate(low)} – ${fmtDate(high)}`;
      } else {
        effectiveRange = '6m';
        startMs = utcMonthStart(endDate.getUTCFullYear(), endDate.getUTCMonth() - 5);
      }
    } else {
      startMs = utcMonthStart(endDate.getUTCFullYear(), endDate.getUTCMonth() - 5);
      label = 'Last 6 months';
    }

    const spanDays = Math.max(1, Math.ceil((endMs - startMs + 1) / DAY_MS));
    const buckets = [];
    let granularity = 'month';
    if (effectiveRange === 'today' || spanDays === 1) {
      granularity = 'hour';
      const base = utcDayStart(new Date(startMs));
      for (let i = 0; i < 6; i++) {
        const bStart = base + i * 4 * 60 * 60 * 1000;
        const bEnd = bStart + 4 * 60 * 60 * 1000 - 1;
        buckets.push({
          key: `h${i}`,
          label: `${String(i * 4).padStart(2, '0')}h`,
          startMs: bStart,
          endMs: bEnd,
          count: 0,
        });
      }
    } else if (spanDays <= 14) {
      granularity = 'day';
      const firstDay = utcDayStart(new Date(startMs));
      for (let i = 0; i < spanDays; i++) {
        const dStart = firstDay + i * DAY_MS;
        const d = new Date(dStart);
        buckets.push({
          key: fmtDate(dStart),
          label: d.toLocaleString('en', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
          startMs: dStart,
          endMs: dStart + DAY_MS - 1,
          count: 0,
        });
      }
    } else if (spanDays <= 60) {
      granularity = 'day_group';
      const numBuckets = Math.min(10, spanDays);
      const firstDay = utcDayStart(new Date(startMs));
      const totalSpan = Math.max(DAY_MS, utcDayStart(new Date(endMs)) + DAY_MS - firstDay);
      const step = Math.ceil(totalSpan / numBuckets);
      for (let i = 0; i < numBuckets; i++) {
        const bStart = firstDay + i * step;
        const bEnd = Math.min(firstDay + totalSpan - 1, bStart + step - 1);
        if (bStart > endMs) break;
        const d = new Date(bStart);
        buckets.push({
          key: `g${i}`,
          label: d.toLocaleString('en', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
          startMs: bStart,
          endMs: bEnd,
          count: 0,
        });
      }
    } else {
      granularity = 'month';
      const s = new Date(startMs);
      const e = new Date(endMs);
      const monthsList = [];
      let y = s.getUTCFullYear();
      let m = s.getUTCMonth();
      const endY = e.getUTCFullYear();
      const endM = e.getUTCMonth();
      while (y < endY || (y === endY && m <= endM)) {
        const mStart = Date.UTC(y, m, 1, 0, 0, 0, 0);
        const mEnd = Date.UTC(y, m + 1, 1, 0, 0, 0, 0) - 1;
        const d = new Date(mStart);
        monthsList.push({
          key: d.toISOString().slice(0, 7),
          label: d.toLocaleString('en', { month: 'short', timeZone: 'UTC' }),
          startMs: mStart,
          endMs: mEnd,
          count: 0,
        });
        m += 1;
        if (m >= 12) {
          m = 0;
          y += 1;
        }
      }
      if (monthsList.length <= 12) {
        buckets.push(...monthsList);
      } else {
        const step = Math.ceil(monthsList.length / 12);
        for (let i = 0; i < monthsList.length; i += step) {
          const slice = monthsList.slice(i, i + step);
          buckets.push({
            key: `${slice[0].key}..${slice[slice.length - 1].key}`,
            label: slice[0].label,
            startMs: slice[0].startMs,
            endMs: slice[slice.length - 1].endMs,
            count: 0,
          });
        }
      }
    }

    return {
      range: effectiveRange,
      label,
      fromDate: fmtDate(startMs),
      toDate: fmtDate(Math.min(nowMs, endMs)),
      startMs,
      endMs,
      granularity,
      buckets,
    };
  }

  function adminOverview({ nowMs = now(), range = '6m', from = '', to = '', months = null } = {}) {
    const windowInfo = resolveOverviewWindow({ nowMs, range, from, to, months });
    const { startMs, endMs, buckets } = windowInfo;

    const devicesByAccount = deviceSummaryByAccount();
    const allAccounts = db.prepare(`
      SELECT id, name, shop_name, name_ciphertext, shop_name_ciphertext,
        phone, phone_ciphertext, email, county, county_ciphertext,
        referral_code AS referralCode, marketing_opt_in AS marketingOptIn,
        last_seen_at AS lastSeenAt, last_app_version_code AS lastAppVersionCode,
        status, created_at AS createdAt
      FROM accounts
      ORDER BY created_at DESC
    `).all().map((row) => {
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

    const inRangeAccounts = allAccounts.filter(
      (acc) => acc.createdAtMs >= startMs && acc.createdAtMs <= endMs,
    );
    const inRangeAccountIds = new Set(inRangeAccounts.map((acc) => acc.id));

    for (const acc of inRangeAccounts) {
      for (const bucket of buckets) {
        if (acc.createdAtMs >= bucket.startMs && acc.createdAtMs <= bucket.endMs) {
          bucket.count += 1;
          break;
        }
      }
    }

    const stockRows = db.prepare(`
      SELECT s.account_id, s.id, s.name, s.category, s.price, s.cost_price,
        s.stock_remaining, s.units_sold, s.sku, s.image_url, s.reorder_level,
        s.payload_ciphertext, a.shop_name, a.shop_name_ciphertext
      FROM stock_items s JOIN accounts a ON a.id = s.account_id
    `).all();
    const productCountByAccount = new Map();
    const summarizeStock = (accountIdFilter) => {
      let products = 0;
      let unitsOnHand = 0;
      let unitsSold = 0;
      let outOfStock = 0;
      let lowStock = 0;
      const candidates = [];
      for (const row of stockRows) {
        if (!accountIdFilter) {
          productCountByAccount.set(
            row.account_id,
            (productCountByAccount.get(row.account_id) ?? 0) + 1,
          );
        }
        if (accountIdFilter && !accountIdFilter.has(row.account_id)) continue;
        const item = decryptStockRow(row);
        const acc = decryptAccountRow({
          id: row.account_id,
          shop_name: row.shop_name,
          shop_name_ciphertext: row.shop_name_ciphertext,
        });
        products += 1;
        unitsOnHand += item.stockRemaining;
        unitsSold += item.unitsSold;
        if (item.stockRemaining === 0) outOfStock += 1;
        else if (item.stockRemaining <= item.reorderLevel) lowStock += 1;
        if (item.stockRemaining <= item.reorderLevel) {
          candidates.push({
            name: item.name,
            category: item.category,
            stockRemaining: item.stockRemaining,
            reorderLevel: item.reorderLevel,
            shopName: acc.shopName,
          });
        }
      }
      candidates.sort((a, b) =>
        (a.stockRemaining === 0 ? 0 : 1) - (b.stockRemaining === 0 ? 0 : 1) ||
        a.stockRemaining - b.stockRemaining ||
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
      );
      return {
        products,
        unitsOnHand,
        unitsSold,
        outOfStock,
        lowStock,
        lowStockItems: candidates.slice(0, 8),
      };
    };

    const allStock = summarizeStock(null);
    const rangeStock = windowInfo.range === 'all' ? allStock : summarizeStock(inRangeAccountIds);

    const allReferrals = db.prepare(`
      SELECT r.points, r.created_at AS createdAt,
        referrer.id AS referrerId, referrer.shop_name AS referrerShop,
        referrer.shop_name_ciphertext AS referrerShopCiphertext,
        referred.id AS referredId, referred.shop_name AS referredShop,
        referred.shop_name_ciphertext AS referredShopCiphertext
      FROM referral_rewards r
      JOIN accounts referrer ON referrer.id = r.referrer_account_id
      JOIN accounts referred ON referred.id = r.referred_account_id
      ORDER BY r.created_at DESC
    `).all().map((row) => ({
      points: Number(row.points),
      createdAt: Number(row.createdAt),
      referrerShop: decryptAccountRow({
        id: row.referrerId,
        shop_name: row.referrerShop,
        shop_name_ciphertext: row.referrerShopCiphertext,
      }).shopName,
      referredShop: decryptAccountRow({
        id: row.referredId,
        shop_name: row.referredShop,
        shop_name_ciphertext: row.referredShopCiphertext,
      }).shopName,
    }));

    const inRangeReferrals = allReferrals.filter(
      (r) => r.createdAt >= startMs && r.createdAt <= endMs,
    );

    const summarizeAccounts = (list) => ({
      shops: list.length,
      activeUsers: list.filter((a) => a.status === 'active').length,
      suspendedUsers: list.filter((a) => a.status === 'suspended').length,
      installedAccounts: list.filter((a) => a.installStatus === 'installed').length,
      uninstalledAccounts: list.filter((a) => a.installStatus === 'uninstalled').length,
    });
    const allAccountStats = summarizeAccounts(allAccounts);
    const rangeAccountStats = summarizeAccounts(inRangeAccounts);

    const allReferralPoints = allReferrals.reduce((s, r) => s + r.points, 0);
    const rangeReferralPoints = inRangeReferrals.reduce((s, r) => s + r.points, 0);

    const totals = {
      shops: rangeAccountStats.shops,
      activeUsers: rangeAccountStats.activeUsers,
      suspendedUsers: rangeAccountStats.suspendedUsers,
      installedAccounts: rangeAccountStats.installedAccounts,
      uninstalledAccounts: rangeAccountStats.uninstalledAccounts,
      products: rangeStock.products,
      unitsOnHand: rangeStock.unitsOnHand,
      unitsSold: rangeStock.unitsSold,
      outOfStock: rangeStock.outOfStock,
      lowStock: rangeStock.lowStock,
      referrals: inRangeReferrals.length,
      referralPoints: rangeReferralPoints,
    };
    const allTimeTotals = {
      shops: allAccountStats.shops,
      activeUsers: allAccountStats.activeUsers,
      suspendedUsers: allAccountStats.suspendedUsers,
      installedAccounts: allAccountStats.installedAccounts,
      uninstalledAccounts: allAccountStats.uninstalledAccounts,
      products: allStock.products,
      unitsOnHand: allStock.unitsOnHand,
      unitsSold: allStock.unitsSold,
      outOfStock: allStock.outOfStock,
      lowStock: allStock.lowStock,
      referrals: allReferrals.length,
      referralPoints: allReferralPoints,
    };

    const recentShops = inRangeAccounts.slice(0, 6).map((acc) => ({
      id: acc.id,
      name: acc.name,
      shopName: acc.shopName,
      phone: acc.phone,
      email: acc.email,
      county: acc.county,
      referralCode: acc.referralCode,
      marketingOptIn: acc.marketingOptIn,
      installStatus: acc.installStatus,
      appVersionCode: acc.appVersionCode,
      lastSeenAt: acc.lastSeenAt,
      status: acc.status,
      createdAt: acc.createdAt,
      productCount: productCountByAccount.get(acc.id) ?? 0,
    }));

    return {
      period: {
        range: windowInfo.range,
        label: windowInfo.label,
        fromDate: windowInfo.fromDate,
        toDate: windowInfo.toDate,
        granularity: windowInfo.granularity,
      },
      totals,
      allTimeTotals,
      signups: buckets.map(({ key, label, count }) => ({ key, label, count })),
      recentShops,
      lowStockItems: rangeStock.lowStockItems,
      recentReferrals: inRangeReferrals.slice(0, 6),
    };
  }

  function adminShops(search = '', limit = 100) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100));
    const term = String(search).trim().slice(0, 120).toLowerCase();
    return db.prepare(`
      SELECT a.id, a.name, a.shop_name, a.name_ciphertext, a.shop_name_ciphertext,
        a.email, a.county, a.county_ciphertext, a.created_at AS createdAt,
        (SELECT COUNT(*) FROM stock_items s WHERE s.account_id = a.id) AS productCount
      FROM accounts a
      ORDER BY a.created_at DESC
    `).all().map((row) => {
      const acc = decryptAccountRow(row);
      return {
        id: row.id,
        name: acc.name,
        shopName: acc.shopName,
        email: row.email,
        county: acc.county,
        createdAt: row.createdAt,
        productCount: Number(row.productCount),
      };
    }).filter((entry) => {
      if (!term) return true;
      return entry.name.toLowerCase().includes(term) ||
        entry.shopName.toLowerCase().includes(term) ||
        entry.email.toLowerCase().includes(term) ||
        entry.county.toLowerCase().includes(term);
    }).slice(0, safeLimit);
  }

  function adminInventory(search = '', { limit = 25, offset = 0 } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 25)));
    const safeOffset = Math.max(0, Math.min(1_000_000_000, Math.floor(Number(offset) || 0)));
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const rows = db.prepare(`
      SELECT s.account_id, s.id, s.name, s.category, s.sku, s.price,
        s.cost_price, s.stock_remaining, s.units_sold, s.image_url, s.reorder_level,
        s.payload_ciphertext, a.shop_name, a.shop_name_ciphertext,
        a.email AS accountEmail,
        EXISTS(SELECT 1 FROM stock_images i
          WHERE i.account_id = s.account_id AND i.item_id = s.id) AS hasImage
      FROM stock_items s JOIN accounts a ON a.id = s.account_id
    `).all().map((row) => {
      const item = decryptStockRow(row);
      const acc = decryptAccountRow({
        id: row.account_id,
        shop_name: row.shop_name,
        shop_name_ciphertext: row.shop_name_ciphertext,
      });
      const status = item.stockRemaining === 0
        ? 'Out of stock'
        : item.stockRemaining <= item.reorderLevel
          ? 'Low stock'
          : 'In stock';
      return {
        id: item.id,
        name: item.name,
        category: item.category,
        sku: item.sku,
        price: item.price,
        costPrice: item.costPrice,
        stockRemaining: item.stockRemaining,
        unitsSold: item.unitsSold,
        reorderLevel: item.reorderLevel,
        shopName: acc.shopName,
        accountEmail: row.accountEmail,
        hasImage: row.hasImage,
        status,
      };
    }).filter((entry) => {
      if (!term) return true;
      return entry.name.toLowerCase().includes(term) ||
        entry.category.toLowerCase().includes(term) ||
        entry.sku.toLowerCase().includes(term) ||
        entry.shopName.toLowerCase().includes(term) ||
        entry.accountEmail.toLowerCase().includes(term);
    }).sort((a, b) =>
      (a.stockRemaining === 0 ? 0 : a.stockRemaining <= a.reorderLevel ? 1 : 2) -
        (b.stockRemaining === 0 ? 0 : b.stockRemaining <= b.reorderLevel ? 1 : 2) ||
      a.stockRemaining - b.stockRemaining ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
    return {
      items: rows.slice(safeOffset, safeOffset + safeLimit),
      total: rows.length,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function adminReferrals(search = '', { limit = 25, offset = 0 } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 25)));
    const safeOffset = Math.max(0, Math.min(1_000_000_000, Math.floor(Number(offset) || 0)));
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const digitsTerm = term.replace(/\D+/g, '');
    const rows = db.prepare(`
      SELECT r.id, r.points, r.created_at AS createdAt,
        referrer.id AS referrerId, referrer.name AS referrerName,
        referrer.name_ciphertext AS referrerNameCiphertext,
        referrer.shop_name AS referrerShop,
        referrer.shop_name_ciphertext AS referrerShopCiphertext,
        referrer.phone_ciphertext AS referrerPhoneCiphertext, referrer.phone AS referrerPhone,
        referrer.county_ciphertext AS referrerCountyCiphertext, referrer.county AS referrerCounty,
        referrer.referral_code AS referrerCode, referrer.marketing_opt_in AS referrerMarketingOptIn,
        referrer.email AS referrerEmail,
        referred.id AS referredId, referred.name AS referredName,
        referred.name_ciphertext AS referredNameCiphertext,
        referred.shop_name AS referredShop,
        referred.shop_name_ciphertext AS referredShopCiphertext,
        referred.phone_ciphertext AS referredPhoneCiphertext, referred.phone AS referredPhone,
        referred.county_ciphertext AS referredCountyCiphertext, referred.county AS referredCounty,
        referred.referral_code AS referredCode, referred.marketing_opt_in AS referredMarketingOptIn,
        referred.email AS referredEmail
      FROM referral_rewards r
      JOIN accounts referrer ON referrer.id = r.referrer_account_id
      JOIN accounts referred ON referred.id = r.referred_account_id
      ORDER BY r.created_at DESC
    `).all().map((row) => {
      const referrerAcc = decryptAccountRow({
        id: row.referrerId,
        name: row.referrerName,
        name_ciphertext: row.referrerNameCiphertext,
        shop_name: row.referrerShop,
        shop_name_ciphertext: row.referrerShopCiphertext,
        phone_ciphertext: row.referrerPhoneCiphertext,
        phone: row.referrerPhone,
        county_ciphertext: row.referrerCountyCiphertext,
        county: row.referrerCounty,
      });
      const referredAcc = decryptAccountRow({
        id: row.referredId,
        name: row.referredName,
        name_ciphertext: row.referredNameCiphertext,
        shop_name: row.referredShop,
        shop_name_ciphertext: row.referredShopCiphertext,
        phone_ciphertext: row.referredPhoneCiphertext,
        phone: row.referredPhone,
        county_ciphertext: row.referredCountyCiphertext,
        county: row.referredCounty,
      });
      return {
        id: row.id,
        points: row.points,
        createdAt: row.createdAt,
        referrerId: row.referrerId,
        referrerName: referrerAcc.name,
        referrerShop: referrerAcc.shopName,
        referrerEmail: row.referrerEmail,
        referrerPhone: referrerAcc.phone,
        referrerCounty: referrerAcc.county,
        referrerCode: row.referrerCode ?? '',
        referrerMarketingOptIn: row.referrerMarketingOptIn !== 0,
        referredId: row.referredId,
        referredName: referredAcc.name,
        referredShop: referredAcc.shopName,
        referredEmail: row.referredEmail,
        referredPhone: referredAcc.phone,
        referredCounty: referredAcc.county,
        referredCode: row.referredCode ?? '',
        referredMarketingOptIn: row.referredMarketingOptIn !== 0,
      };
    }).filter((entry) => {
      if (!term) return true;
      return entry.referrerName.toLowerCase().includes(term) ||
        entry.referrerShop.toLowerCase().includes(term) ||
        entry.referrerEmail.toLowerCase().includes(term) ||
        entry.referrerPhone.toLowerCase().includes(term) ||
        entry.referrerCounty.toLowerCase().includes(term) ||
        entry.referrerCode.toLowerCase().includes(term) ||
        entry.referredName.toLowerCase().includes(term) ||
        entry.referredShop.toLowerCase().includes(term) ||
        entry.referredEmail.toLowerCase().includes(term) ||
        entry.referredPhone.toLowerCase().includes(term) ||
        entry.referredCounty.toLowerCase().includes(term) ||
        entry.referredCode.toLowerCase().includes(term) ||
        (digitsTerm.length >= 3 && (
          normalizedPhone(entry.referrerPhone).includes(digitsTerm) ||
          normalizedPhone(entry.referredPhone).includes(digitsTerm)
        ));
    });
    return {
      referrals: rows.slice(safeOffset, safeOffset + safeLimit),
      total: rows.length,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function replaceStock(accountId, items) {
    withTransaction(() => {
      db.prepare('DELETE FROM stock_items WHERE account_id = ?').run(accountId);
      insertItems(accountId, items);
      const itemsWithStoredImages = new Set(items
        .filter((item) => item.imageUrl === `stock-image:${item.id}`)
        .map((item) => item.id));
      const storedImages = db.prepare(
        'SELECT item_id, storage_path AS storagePath FROM stock_images WHERE account_id = ?',
      ).all(accountId);
      const removeImage = db.prepare(
        'DELETE FROM stock_images WHERE account_id = ? AND item_id = ?',
      );
      for (const image of storedImages) {
        if (!itemsWithStoredImages.has(image.item_id)) {
          if (image.storagePath) {
            const diskPath = safeUploadPath(image.storagePath);
            if (diskPath && existsSync(diskPath)) {
              try { unlinkSync(diskPath); } catch {}
            }
          }
          for (const fileName of listTeleDriveStockFilenames(accountId)) {
            if (matchTeleDriveStockFilename(fileName, image.item_id) !== null) {
              const diskPath = safeUploadPath(join(accountId, 'stocks', fileName));
              if (diskPath && existsSync(diskPath)) {
                try { unlinkSync(diskPath); } catch {}
              }
            }
          }
          removeImage.run(accountId, image.item_id);
        }
      }
    });
    return items.length;
  }

  function saveStockImage(accountId, itemId, mimeType, imageData, updatedAt = now()) {
    if (!SAFE_ACCOUNT_ID.test(accountId) ||
        !Object.hasOwn(IMAGE_EXTENSIONS, mimeType) ||
        !Buffer.isBuffer(imageData) ||
        imageData.length === 0 ||
        imageData.length > MAX_PROFILE_IMAGE_BYTES) {
      return false;
    }
    const itemRow = db.prepare(
      'SELECT account_id, id, name, payload_ciphertext FROM stock_items WHERE account_id = ? AND id = ?',
    ).get(accountId, itemId);
    if (!itemRow) return false;
    const item = decryptStockRow(itemRow);
    const used = db.prepare(`
      SELECT COALESCE(SUM(length(image_data)), 0) AS bytes
      FROM stock_images WHERE account_id = ? AND item_id <> ?
    `).get(accountId, itemId).bytes;
    if (used + imageData.length > MAX_STOCK_IMAGE_STORAGE_BYTES) return 'quota';

    let relativePath = null;
    if (resolvedUploadsDir) {
      const safeId = itemId.replace(/[^A-Za-z0-9_-]/g, '_');
      const safeName = item.name
        ? item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
        : '';
      const ext = IMAGE_EXTENSIONS[mimeType];
      const fileName = safeName ? `${safeName}-${safeId}.${ext}` : `stock-${safeId}.${ext}`;
      relativePath = join(accountId, 'stocks', fileName);
      const targetPath = safeUploadPath(relativePath);
      const stocksDir = safeUploadPath(join(accountId, 'stocks'));

      if (targetPath && stocksDir) {
        mkdirSync(resolvedUploadsDir, { recursive: true, mode: 0o700 });
        applyPermissions(resolvedUploadsDir, 0o700);
        mkdirSync(stocksDir, { recursive: true, mode: 0o700 });
        applyPermissions(stocksDir, 0o700);

        const existingRow = db.prepare(
          'SELECT storage_path FROM stock_images WHERE account_id = ? AND item_id = ?',
        ).get(accountId, itemId);
        if (existingRow?.storage_path && existingRow.storage_path !== relativePath) {
          const oldPath = safeUploadPath(existingRow.storage_path);
          if (oldPath && existsSync(oldPath)) {
            try { unlinkSync(oldPath); } catch {}
          }
        }

        const tempPath = join(stocksDir, `.tmp-${randomUUID()}`);
        try {
          writeFileSync(tempPath, imageData, { mode: 0o600 });
          applyPermissions(tempPath, 0o600);
          renameSync(tempPath, targetPath);
          applyPermissions(targetPath, 0o600);
        } catch (error) {
          try {
            if (existsSync(tempPath)) unlinkSync(tempPath);
          } catch {}
          throw error;
        }
      }
    }

    const encryptedBlob = encryptBlob(imageData, `stock-image:${accountId}:${itemId}`);
    db.prepare(`
      INSERT INTO stock_images (account_id, item_id, mime_type, image_data, storage_path, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, item_id) DO UPDATE SET
        mime_type = excluded.mime_type,
        image_data = excluded.image_data,
        storage_path = excluded.storage_path,
        updated_at = excluded.updated_at
    `).run(accountId, itemId, mimeType, encryptedBlob, relativePath, updatedAt);
    return true;
  }

  function getStockImage(accountId, itemId) {
    let row = null;
    if (accountId) {
      row = db.prepare(`
        SELECT account_id AS accountId, mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath
        FROM stock_images WHERE account_id = ? AND item_id = ?
      `).get(accountId, itemId);
    }
    if (!row && accountId && resolvedUploadsDir) {
      const recovered = findTeleDriveStockImage(accountId, itemId);
      if (recovered) {
        try {
          const itemExists = db.prepare(
            'SELECT 1 AS found FROM stock_items WHERE account_id = ? AND id = ?',
          ).get(accountId, itemId);
          if (itemExists) {
            const encryptedBlob = encryptBlob(
              recovered.imageData,
              `stock-image:${accountId}:${itemId}`,
            );
            db.prepare(`
              INSERT INTO stock_images (account_id, item_id, mime_type, image_data, storage_path, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(account_id, item_id) DO UPDATE SET
                mime_type = excluded.mime_type,
                image_data = excluded.image_data,
                storage_path = excluded.storage_path,
                updated_at = excluded.updated_at
            `).run(accountId, itemId, recovered.mimeType, encryptedBlob, recovered.storagePath, now());
          }
        } catch {}
        return {
          mimeType: recovered.mimeType,
          imageData: recovered.imageData,
        };
      }
    }
    if (!row && (!accountId || itemId.startsWith('sample_'))) {
      row = db.prepare(`
        SELECT account_id AS accountId, mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath
        FROM stock_images WHERE item_id = ?
      `).get(itemId);
    }
    if (!row) return null;

    const currentAccountId = row.accountId || accountId;
    const decryptedBlob = row.imageData && row.imageData.length > 0
      ? decryptBlob(row.imageData, `stock-image:${currentAccountId}:${itemId}`)
      : Buffer.alloc(0);
    let targetPath = row.storagePath ? safeUploadPath(row.storagePath) : null;
    if (resolvedUploadsDir) {
      if ((!targetPath || !existsSync(targetPath)) && currentAccountId) {
        const diskMatch = findTeleDriveStockImage(currentAccountId, itemId);
        if (diskMatch) {
          targetPath = safeUploadPath(diskMatch.storagePath);
          if (row.storagePath !== diskMatch.storagePath) {
            db.prepare('UPDATE stock_images SET storage_path = ? WHERE account_id = ? AND item_id = ?')
              .run(diskMatch.storagePath, currentAccountId, itemId);
            row.storagePath = diskMatch.storagePath;
          }
        }
      }
      if (!targetPath && currentAccountId) {
        const itemRow = db.prepare(
          'SELECT account_id, id, name, payload_ciphertext FROM stock_items WHERE account_id = ? AND id = ?',
        ).get(currentAccountId, itemId);
        const item = itemRow ? decryptStockRow(itemRow) : null;
        const safeId = itemId.replace(/[^A-Za-z0-9_-]/g, '_');
        const safeName = item?.name
          ? item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
          : '';
        const ext = IMAGE_EXTENSIONS[row.mimeType] || 'jpg';
        const fileName = safeName ? `${safeName}-${safeId}.${ext}` : `stock-${safeId}.${ext}`;
        const relPath = join(currentAccountId, 'stocks', fileName);
        targetPath = safeUploadPath(relPath);
        if (targetPath) {
          db.prepare('UPDATE stock_images SET storage_path = ? WHERE account_id = ? AND item_id = ?')
            .run(relPath, currentAccountId, itemId);
          row.storagePath = relPath;
        }
      }
      if (targetPath && !existsSync(targetPath) && decryptedBlob.length > 0) {
        try {
          const dir = dirname(targetPath);
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          applyPermissions(dir, 0o700);
          writeFileSync(targetPath, decryptedBlob, { mode: 0o600 });
          applyPermissions(targetPath, 0o600);
        } catch {}
      }
    }

    let finalData = decryptedBlob;
    if (targetPath && existsSync(targetPath)) {
      try {
        const diskData = readFileSync(targetPath);
        if (diskData && diskData.length > 0) {
          finalData = diskData;
        }
      } catch {}
    }

    if (!finalData || finalData.length === 0) return null;

    return {
      mimeType: detectImageMimeType(finalData) || row.mimeType,
      imageData: finalData,
    };
  }

  function syncStockImagesToTeleDrive() {
    if (!resolvedUploadsDir) return;
    try {
      const rows = db.prepare(`
        SELECT si.account_id, si.item_id, si.mime_type, si.image_data, si.storage_path,
          it.name, it.payload_ciphertext
        FROM stock_images si
        LEFT JOIN stock_items it ON it.account_id = si.account_id AND it.id = si.item_id
      `).all();
      for (const row of rows) {
        if (!row.image_data || row.image_data.length === 0) continue;
        const decryptedBlob = decryptBlob(row.image_data, `stock-image:${row.account_id}:${row.item_id}`);
        if (!decryptedBlob || decryptedBlob.length === 0) continue;
        const item = row.payload_ciphertext
          ? decryptStockRow({ account_id: row.account_id, id: row.item_id, name: row.name, payload_ciphertext: row.payload_ciphertext })
          : { name: row.name };
        const safeId = row.item_id.replace(/[^A-Za-z0-9_-]/g, '_');
        const safeName = item.name
          ? item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
          : '';
        const ext = IMAGE_EXTENSIONS[row.mime_type] || 'jpg';
        const fileName = safeName ? `${safeName}-${safeId}.${ext}` : `stock-${safeId}.${ext}`;
        const relativePath = join(row.account_id, 'stocks', fileName);
        const targetPath = safeUploadPath(relativePath);
        if (targetPath) {
          const stocksDir = dirname(targetPath);
          mkdirSync(resolvedUploadsDir, { recursive: true, mode: 0o700 });
          applyPermissions(resolvedUploadsDir, 0o700);
          mkdirSync(stocksDir, { recursive: true, mode: 0o700 });
          applyPermissions(stocksDir, 0o700);
          if (!existsSync(targetPath)) {
            writeFileSync(targetPath, decryptedBlob, { mode: 0o600 });
            applyPermissions(targetPath, 0o600);
          }
          if (row.storage_path !== relativePath) {
            db.prepare('UPDATE stock_images SET storage_path = ? WHERE account_id = ? AND item_id = ?')
              .run(relativePath, row.account_id, row.item_id);
          }
        }
      }
    } catch {}
  }

  function saveProfileImage(
    accountId,
    imageType,
    mimeType,
    imageData,
    updatedAt = now(),
  ) {
    if (!SAFE_ACCOUNT_ID.test(accountId) ||
        !['personal', 'shop'].includes(imageType) ||
        !Object.hasOwn(IMAGE_EXTENSIONS, mimeType) ||
        !Buffer.isBuffer(imageData) ||
        imageData.length === 0 ||
        imageData.length > MAX_PROFILE_IMAGE_BYTES) {
      return null;
    }
    const account = db.prepare('SELECT 1 AS found FROM accounts WHERE id = ?').get(accountId);
    if (!account) return null;

    const entryId = randomUUID();
    const recordActiveAndCollection = (activeBlob, collectionBlob, relativePath) => withTransaction(() => {
      db.prepare(`
        INSERT INTO account_profile_image_collection
          (id, account_id, image_type, mime_type, image_data, storage_path, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(entryId, accountId, imageType, mimeType, collectionBlob, relativePath, updatedAt);
      db.prepare(`
        INSERT INTO account_profile_images
          (account_id, image_type, mime_type, image_data, storage_path, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          image_type = excluded.image_type,
          mime_type = excluded.mime_type,
          image_data = excluded.image_data,
          storage_path = excluded.storage_path,
          updated_at = excluded.updated_at
      `).run(accountId, imageType, mimeType, activeBlob, relativePath, updatedAt);
    });
    const collectionCountFor = () => Number(db.prepare(
      'SELECT COUNT(*) AS count FROM account_profile_image_collection WHERE account_id = ?',
    ).get(accountId)?.count ?? 0);
    const activeBlob = encryptBlob(imageData, `profile-image:${accountId}`);
    const collectionBlob = encryptBlob(imageData, `profile-collection:${accountId}`);

    if (resolvedUploadsDir) {
      const isoStamp = new Date(updatedAt)
        .toISOString()
        .replace(/[-:.]/g, '')
        .replace('T', '-')
        .slice(0, 19);
      const shortId = entryId.replace(/-/g, '').slice(0, 8);
      const fileName = `${imageType}-${isoStamp}-${shortId}.${IMAGE_EXTENSIONS[mimeType]}`;
      const relativePath = join(accountId, fileName);
      const accountDir = safeUploadPath(accountId);
      const targetPath = safeUploadPath(relativePath);
      if (!accountDir || !targetPath) return null;

      mkdirSync(resolvedUploadsDir, { recursive: true, mode: 0o700 });
      applyPermissions(resolvedUploadsDir, 0o700);
      mkdirSync(accountDir, { recursive: true, mode: 0o700 });
      applyPermissions(accountDir, 0o700);

      const tempPath = join(accountDir, `.tmp-${randomUUID()}`);
      try {
        writeFileSync(tempPath, imageData, { mode: 0o600 });
        applyPermissions(tempPath, 0o600);
        renameSync(tempPath, targetPath);
        applyPermissions(targetPath, 0o600);
      } catch (error) {
        try {
          if (existsSync(tempPath)) unlinkSync(tempPath);
        } catch {}
        throw error;
      }

      try {
        recordActiveAndCollection(activeBlob, collectionBlob, relativePath);
      } catch (error) {
        try {
          if (existsSync(targetPath)) unlinkSync(targetPath);
        } catch {}
        throw error;
      }
      return {
        id: entryId,
        imageType,
        mimeType,
        storage: 'teledrive',
        storagePath: relativePath,
        collectionCount: collectionCountFor(),
      };
    }

    recordActiveAndCollection(activeBlob, collectionBlob, null);
    return {
      id: entryId,
      imageType,
      mimeType,
      storage: 'database',
      storagePath: null,
      collectionCount: collectionCountFor(),
    };
  }

  function listProfileImageCollection(accountId) {
    const active = db.prepare(`
      SELECT storage_path AS storagePath, updated_at AS updatedAt
      FROM account_profile_images WHERE account_id = ?
    `).get(accountId);
    const rows = db.prepare(`
      SELECT
        id,
        image_type AS imageType,
        mime_type AS mimeType,
        storage_path AS storagePath,
        created_at AS createdAt
      FROM account_profile_image_collection
      WHERE account_id = ?
      ORDER BY created_at DESC, rowid DESC
    `).all(accountId);
    return rows.map((row) => ({
      id: row.id,
      imageType: row.imageType,
      mimeType: row.mimeType,
      storagePath: row.storagePath ?? null,
      createdAt: Number(row.createdAt),
      isActive: Boolean(
        active && (row.storagePath
          ? active.storagePath === row.storagePath
          : active.updatedAt === row.createdAt),
      ),
    }));
  }

  function getProfileImage(accountId, entryId = null) {
    const row = entryId
      ? db.prepare(`
          SELECT
            image_type AS imageType,
            mime_type AS mimeType,
            image_data AS imageData,
            storage_path AS storagePath
          FROM account_profile_image_collection
          WHERE account_id = ? AND id = ?
        `).get(accountId, entryId)
      : db.prepare(`
          SELECT
            image_type AS imageType,
            mime_type AS mimeType,
            image_data AS imageData,
            storage_path AS storagePath
          FROM account_profile_images WHERE account_id = ?
        `).get(accountId);
    if (!row) return null;
    if (row.storagePath) {
      const fullPath = safeUploadPath(row.storagePath);
      if (fullPath && existsSync(fullPath)) {
        return {
          imageType: row.imageType,
          mimeType: row.mimeType,
          imageData: readFileSync(fullPath),
          storagePath: row.storagePath,
        };
      }
    }
    if (row.imageData && row.imageData.length > 0) {
      const decryptedBlob = decryptBlob(
        row.imageData,
        entryId ? `profile-collection:${accountId}` : `profile-image:${accountId}`,
      );
      if (row.storagePath && decryptedBlob.length > 0) {
        const fullPath = safeUploadPath(row.storagePath);
        if (fullPath && !existsSync(fullPath)) {
          try {
            mkdirSync(dirname(fullPath), { recursive: true, mode: 0o700 });
            applyPermissions(dirname(fullPath), 0o700);
            writeFileSync(fullPath, decryptedBlob, { mode: 0o600 });
            applyPermissions(fullPath, 0o600);
          } catch {}
        }
      }
      return {
        imageType: row.imageType,
        mimeType: row.mimeType,
        imageData: decryptedBlob,
        storagePath: row.storagePath ?? null,
      };
    }
    const collectionFallback = db.prepare(`
      SELECT
        image_type AS imageType,
        mime_type AS mimeType,
        image_data AS imageData,
        storage_path AS storagePath
      FROM account_profile_image_collection
      WHERE account_id = ?
      ORDER BY created_at DESC
    `).all(accountId).find((entry) => {
      if (entry.storagePath) {
        const p = safeUploadPath(entry.storagePath);
        if (p && existsSync(p)) return true;
      }
      return entry.imageData && entry.imageData.length > 0;
    });
    if (collectionFallback) {
      if (collectionFallback.storagePath) {
        const p = safeUploadPath(collectionFallback.storagePath);
        if (p && existsSync(p)) {
          return {
            imageType: collectionFallback.imageType,
            mimeType: collectionFallback.mimeType,
            imageData: readFileSync(p),
            storagePath: collectionFallback.storagePath,
          };
        }
      }
      if (collectionFallback.imageData && collectionFallback.imageData.length > 0) {
        return {
          imageType: collectionFallback.imageType,
          mimeType: collectionFallback.mimeType,
          imageData: decryptBlob(collectionFallback.imageData, `profile-collection:${accountId}`),
          storagePath: collectionFallback.storagePath ?? null,
        };
      }
    }
    return null;
  }

  function removeProfileImage(accountId) {
    const row = db.prepare(`
      SELECT storage_path AS storagePath, updated_at AS updatedAt
      FROM account_profile_images WHERE account_id = ?
    `).get(accountId);
    const changes = withTransaction(() => {
      const deleted = db.prepare(
        'DELETE FROM account_profile_images WHERE account_id = ?',
      ).run(accountId).changes;
      if (row?.storagePath) {
        db.prepare(
          'DELETE FROM account_profile_image_collection WHERE account_id = ? AND storage_path = ?',
        ).run(accountId, row.storagePath);
      } else if (row?.updatedAt !== undefined) {
        db.prepare(
          'DELETE FROM account_profile_image_collection WHERE account_id = ? AND storage_path IS NULL AND created_at = ?',
        ).run(accountId, row.updatedAt);
      }
      return deleted;
    });
    if (row?.storagePath) {
      const fullPath = safeUploadPath(row.storagePath);
      if (fullPath && existsSync(fullPath)) {
        try {
          unlinkSync(fullPath);
        } catch {}
      }
    }
    removeEmptyAccountDir(accountId);
    return changes;
  }

  function saveSecurityCapture(
    accountId,
    mimeType,
    imageData,
    seq = 1,
    capturedAt = now(),
  ) {
    if (!SAFE_ACCOUNT_ID.test(accountId) ||
        !Object.hasOwn(IMAGE_EXTENSIONS, mimeType) ||
        !Buffer.isBuffer(imageData) ||
        imageData.length === 0 ||
        imageData.length > MAX_PROFILE_IMAGE_BYTES) {
      return null;
    }
    const account = db.prepare('SELECT 1 AS found FROM accounts WHERE id = ?').get(accountId);
    if (!account) return null;

    const entryId = randomUUID();
    const createdAt = now();
    const safeSeq = Math.max(1, Math.min(10, Number(seq) || 1));

    if (resolvedUploadsDir) {
      const isoStamp = new Date(capturedAt)
        .toISOString()
        .replace(/[-:.]/g, '')
        .replace('T', '-')
        .slice(0, 19);
      const shortId = entryId.replace(/-/g, '').slice(0, 8);
      const fileName = `security-${isoStamp}-${safeSeq}-${shortId}.${IMAGE_EXTENSIONS[mimeType]}`;
      const relativePath = join(accountId, fileName);
      const accountDir = safeUploadPath(accountId);
      const targetPath = safeUploadPath(relativePath);
      if (!accountDir || !targetPath) return null;

      mkdirSync(resolvedUploadsDir, { recursive: true, mode: 0o700 });
      applyPermissions(resolvedUploadsDir, 0o700);
      mkdirSync(accountDir, { recursive: true, mode: 0o700 });
      applyPermissions(accountDir, 0o700);

      const tempPath = join(accountDir, `.tmp-${randomUUID()}`);
      try {
        writeFileSync(tempPath, imageData, { mode: 0o600 });
        applyPermissions(tempPath, 0o600);
        renameSync(tempPath, targetPath);
        applyPermissions(targetPath, 0o600);
      } catch (error) {
        try {
          if (existsSync(tempPath)) unlinkSync(tempPath);
        } catch {}
        throw error;
      }

      try {
        db.prepare(`
          INSERT INTO account_security_captures
            (id, account_id, mime_type, image_data, storage_path, seq, captured_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(entryId, accountId, mimeType, Buffer.alloc(0), relativePath, safeSeq, capturedAt, createdAt);
      } catch (error) {
        try {
          if (existsSync(targetPath)) unlinkSync(targetPath);
        } catch {}
        throw error;
      }
      return {
        id: entryId,
        storage: 'teledrive',
        storagePath: relativePath,
        fileName,
        seq: safeSeq,
        capturedAt,
      };
    }

    db.prepare(`
      INSERT INTO account_security_captures
        (id, account_id, mime_type, image_data, storage_path, seq, captured_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entryId,
      accountId,
      mimeType,
      encryptBlob(imageData, `security-capture:${accountId}`),
      null,
      safeSeq,
      capturedAt,
      createdAt,
    );

    return {
      id: entryId,
      storage: 'database',
      storagePath: null,
      fileName: null,
      seq: safeSeq,
      capturedAt,
    };
  }

  function listSecurityCaptures(accountId, limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    return db.prepare(`
      SELECT
        id,
        mime_type AS mimeType,
        storage_path AS storagePath,
        seq,
        captured_at AS capturedAt,
        created_at AS createdAt
      FROM account_security_captures
      WHERE account_id = ?
      ORDER BY created_at DESC, seq ASC
      LIMIT ?
    `).all(accountId, safeLimit).map((row) => ({
      id: row.id,
      mimeType: row.mimeType,
      storagePath: row.storagePath ?? null,
      seq: Number(row.seq),
      capturedAt: Number(row.capturedAt),
      createdAt: Number(row.createdAt),
    }));
  }

  function touchAccountActivity(accountId, appVersionCode = null, atMs = now()) {
    const validVersionCode = Number.isSafeInteger(appVersionCode) && appVersionCode > 0
      ? appVersionCode
      : null;
    const iso = new Date(atMs).toISOString();
    if (validVersionCode != null) {
      db.prepare(`
        UPDATE accounts
        SET last_seen_at = ?,
            last_app_version_code = CASE
              WHEN last_app_version_code IS NULL OR ? > last_app_version_code THEN ?
              ELSE last_app_version_code
            END
        WHERE id = ?
      `).run(iso, validVersionCode, validVersionCode, accountId);
    } else {
      db.prepare('UPDATE accounts SET last_seen_at = ? WHERE id = ?').run(iso, accountId);
    }
  }

  function saveNotificationDevice(
    accountId,
    token,
    platform,
    updatedAt = now(),
    appVersionCode = null,
  ) {
    const validVersionCode = Number.isSafeInteger(appVersionCode) && appVersionCode > 0
      ? appVersionCode
      : null;
    db.prepare(`
      INSERT INTO notification_devices
        (token, account_id, platform, app_version_code, last_update_push_version, status, last_checked_at, uninstalled_at, updated_at)
      VALUES (?, ?, ?, ?, 0, 'installed', ?, NULL, ?)
      ON CONFLICT(token) DO UPDATE SET
        account_id = excluded.account_id,
        platform = excluded.platform,
        app_version_code = excluded.app_version_code,
        status = 'installed',
        last_checked_at = excluded.last_checked_at,
        uninstalled_at = NULL,
        updated_at = excluded.updated_at
    `).run(token, accountId, platform, validVersionCode, updatedAt, updatedAt);
    touchAccountActivity(accountId, validVersionCode, updatedAt);
  }

  function markNotificationDeviceInstalled(token, checkedAt = now()) {
    return db.prepare(`
      UPDATE notification_devices
      SET status = 'installed', last_checked_at = ?, uninstalled_at = NULL
      WHERE token = ?
    `).run(checkedAt, token).changes;
  }

  function markNotificationDeviceUninstalled(accountId, token, checkedAt = now()) {
    return db.prepare(`
      UPDATE notification_devices
      SET status = 'uninstalled',
          last_checked_at = ?,
          uninstalled_at = COALESCE(uninstalled_at, ?)
      WHERE account_id = ? AND token = ?
    `).run(checkedAt, checkedAt, accountId, token).changes;
  }

  function removeNotificationDevice(accountId, token) {
    return db.prepare('DELETE FROM notification_devices WHERE account_id = ? AND token = ?')
      .run(accountId, token).changes;
  }

  function listAllNotificationDevices(accountId = null) {
    const sql = accountId
      ? `SELECT account_id AS accountId, token, platform, app_version_code AS appVersionCode,
           COALESCE(status, 'installed') AS status, last_checked_at AS lastCheckedAt,
           uninstalled_at AS uninstalledAt, updated_at AS updatedAt
         FROM notification_devices WHERE account_id = ?`
      : `SELECT account_id AS accountId, token, platform, app_version_code AS appVersionCode,
           COALESCE(status, 'installed') AS status, last_checked_at AS lastCheckedAt,
           uninstalled_at AS uninstalledAt, updated_at AS updatedAt
         FROM notification_devices`;
    return accountId ? db.prepare(sql).all(accountId) : db.prepare(sql).all();
  }

  function listNotificationDevices(accountId) {
    return db.prepare(`
      SELECT
        token,
        platform,
        app_version_code AS appVersionCode,
        last_update_push_version AS lastUpdatePushVersion
      FROM notification_devices
      WHERE account_id = ? AND COALESCE(status, 'installed') = 'installed'
    `).all(accountId);
  }

  function getNotificationDevice(accountId, token) {
    return db.prepare(`
      SELECT
        token,
        platform,
        app_version_code AS appVersionCode,
        last_update_push_version AS lastUpdatePushVersion
      FROM notification_devices
      WHERE account_id = ? AND token = ?
    `).get(accountId, token) ?? null;
  }

  function markDeviceUpdatePushed(token, versionCode) {
    if (!Number.isSafeInteger(versionCode) || versionCode <= 0) return;
    db.prepare(`
      UPDATE notification_devices
      SET last_update_push_version = MAX(last_update_push_version, ?)
      WHERE token = ?
    `).run(versionCode, token);
  }

  function revokeSession(tokenHash) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  function getStorageUsage(accountId) {
    const stockImageBytes = db.prepare(`
      SELECT COALESCE(SUM(length(image_data)), 0) AS bytes, COUNT(*) AS count
      FROM stock_images WHERE account_id = ?
    `).get(accountId);
    const profileImageBytes = db.prepare(`
      SELECT COALESCE(SUM(length(image_data)), 0) AS bytes, COUNT(*) AS count
      FROM account_profile_images WHERE account_id = ?
    `).get(accountId);
    const usedBytes = Number(stockImageBytes?.bytes || 0) + Number(profileImageBytes?.bytes || 0);
    return {
      usedBytes,
      totalBytes: MAX_STOCK_IMAGE_STORAGE_BYTES,
      limitGb: 5.1,
      percentUsed: Math.min(100, Math.round((usedBytes / MAX_STOCK_IMAGE_STORAGE_BYTES) * 10000) / 100),
      isFull: usedBytes >= MAX_STOCK_IMAGE_STORAGE_BYTES,
      stockImageCount: Number(stockImageBytes?.count || 0),
    };
  }

  function clampPagination(limit, offset, fallbackLimit = 25) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || fallbackLimit)));
    const safeOffset = Math.max(0, Math.min(1_000_000_000, Math.floor(Number(offset) || 0)));
    return { safeLimit, safeOffset };
  }

  function walkTeleDriveStats() {
    if (!resolvedUploadsDir || !existsSync(resolvedUploadsDir)) {
      return { teledriveConfigured: Boolean(resolvedUploadsDir), exists: false, fileCount: 0, totalBytes: 0 };
    }
    let fileCount = 0;
    let totalBytes = 0;
    const stack = [resolvedUploadsDir];
    while (stack.length > 0) {
      const dir = stack.pop();
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile() && !entry.name.startsWith('.tmp-')) {
          fileCount += 1;
          try {
            totalBytes += Number(statSync(full).size || 0);
          } catch {}
        }
      }
    }
    return { teledriveConfigured: true, exists: true, fileCount, totalBytes };
  }

  function adminShopsDirectory(search = '', { county = '', limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const countyFilter = String(county).trim().slice(0, 80).toLowerCase();
    const stockByAccount = accountStockMap();
    const devicesByAccount = deviceSummaryByAccount();
    const imageCountByAccount = new Map(
      db.prepare('SELECT account_id AS accountId, COUNT(*) AS cnt FROM stock_images GROUP BY account_id')
        .all().map((r) => [r.accountId, Number(r.cnt || 0)]),
    );
    const referralPointsByAccount = new Map(
      db.prepare('SELECT referrer_account_id AS accountId, COALESCE(SUM(points), 0) AS pts FROM referral_rewards GROUP BY referrer_account_id')
        .all().map((r) => [r.accountId, Number(r.pts || 0)]),
    );

    const allShops = db.prepare(`
      SELECT a.id, a.name, a.shop_name, a.email, a.phone_ciphertext, a.phone,
        a.name_ciphertext, a.shop_name_ciphertext, a.county_ciphertext,
        a.country, a.county, a.referral_code AS referralCode, a.marketing_opt_in AS marketingOptIn,
        a.last_seen_at AS lastSeenAt, a.last_app_version_code AS lastAppVersionCode,
        a.created_at AS createdAt, a.status
      FROM accounts a
      ORDER BY a.created_at DESC
    `).all().map((row) => {
      const acc = decryptAccountRow(row);
      const items = stockByAccount.get(row.id) ?? [];
      let unitsOnHand = 0;
      let unitsSold = 0;
      let stockValue = 0;
      let lowStockCount = 0;
      for (const item of items) {
        unitsOnHand += item.stockRemaining;
        unitsSold += item.unitsSold;
        stockValue += item.stockRemaining * item.price;
        if (item.stockRemaining <= item.reorderLevel) lowStockCount += 1;
      }
      const install = resolveInstallInfo(row, devicesByAccount.get(row.id));
      return {
        id: row.id,
        name: acc.name,
        shopName: acc.shopName,
        email: row.email,
        phone: acc.phone,
        country: row.country || 'Kenya',
        county: acc.county || '',
        referralCode: row.referralCode ?? '',
        marketingOptIn: row.marketingOptIn !== 0,
        status: row.status,
        ...install,
        productCount: items.length,
        unitsOnHand,
        unitsSold,
        stockValue: Math.round(stockValue * 100) / 100,
        lowStockCount,
        imageCount: imageCountByAccount.get(row.id) ?? 0,
        referralPoints: referralPointsByAccount.get(row.id) ?? 0,
        createdAt: row.createdAt,
      };
    });

    const countyAgg = new Map();
    let totalStockValue = 0;
    let totalProducts = 0;
    for (const shop of allShops) {
      totalStockValue += shop.stockValue;
      totalProducts += shop.productCount;
      const key = shop.county || 'Unspecified';
      const cur = countyAgg.get(key) || { county: key, shops: 0, products: 0, unitsSold: 0 };
      cur.shops += 1;
      cur.products += shop.productCount;
      cur.unitsSold += shop.unitsSold;
      countyAgg.set(key, cur);
    }
    const countyBreakdown = [...countyAgg.values()].sort(
      (a, b) => b.shops - a.shops || b.products - a.products || a.county.localeCompare(b.county),
    );

    const filtered = allShops.filter((shop) => {
      if (countyFilter && countyFilter !== 'all') {
        if ((shop.county || 'unspecified').toLowerCase() !== countyFilter) return false;
      }
      if (!term) return true;
      return shop.shopName.toLowerCase().includes(term) ||
        shop.name.toLowerCase().includes(term) ||
        shop.email.toLowerCase().includes(term) ||
        shop.county.toLowerCase().includes(term) ||
        shop.phone.toLowerCase().includes(term);
    });

    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit),
      total: filtered.length,
      limit: safeLimit,
      offset: safeOffset,
      countyBreakdown: countyBreakdown.slice(0, 12),
      counties: countyBreakdown.map((c) => c.county),
      summary: {
        totalShops: allShops.length,
        countiesActive: countyBreakdown.filter((c) => c.county !== 'Unspecified').length,
        totalStockValue: Math.round(totalStockValue * 100) / 100,
        totalProducts,
      },
    };
  }

  function adminDevices(search = '', { status = 'all', limit = 25, offset = 0, latestVersionCode = null } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const statusFilter = ['installed', 'uninstalled', 'outdated'].includes(status) ? status : 'all';

    const rows = db.prepare(`
      SELECT d.token, d.account_id AS accountId, d.platform, d.app_version_code AS appVersionCode,
        d.last_update_push_version AS lastUpdatePushVersion,
        COALESCE(d.status, 'installed') AS status,
        d.last_checked_at AS lastCheckedAt, d.uninstalled_at AS uninstalledAt,
        d.updated_at AS updatedAt,
        a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext,
        a.email, a.phone, a.phone_ciphertext, a.county, a.county_ciphertext,
        a.marketing_opt_in AS marketingOptIn
      FROM notification_devices d
      JOIN accounts a ON a.id = d.account_id
      ORDER BY d.updated_at DESC
    `).all();

    const versionMap = new Map();
    let installedCount = 0;
    let uninstalledCount = 0;
    let outdatedCount = 0;

    const mapped = rows.map((row) => {
      const acc = decryptAccountRow({
        id: row.accountId,
        name: row.name,
        name_ciphertext: row.name_ciphertext,
        shop_name: row.shop_name,
        shop_name_ciphertext: row.shop_name_ciphertext,
        phone: row.phone,
        phone_ciphertext: row.phone_ciphertext,
        county: row.county,
        county_ciphertext: row.county_ciphertext,
      });
      const ver = row.appVersionCode != null ? Number(row.appVersionCode) : null;
      const isOutdated = Boolean(
        latestVersionCode && row.status === 'installed' && (ver == null || ver < latestVersionCode),
      );
      if (row.status === 'installed') installedCount += 1;
      else if (row.status === 'uninstalled') uninstalledCount += 1;
      if (isOutdated) outdatedCount += 1;

      const vKey = ver != null ? String(ver) : 'unknown';
      const vEntry = versionMap.get(vKey) || { versionCode: ver, label: ver != null ? `v${ver}` : 'Unknown', total: 0, installed: 0, uninstalled: 0 };
      vEntry.total += 1;
      if (row.status === 'installed') vEntry.installed += 1;
      else vEntry.uninstalled += 1;
      versionMap.set(vKey, vEntry);

      const tok = String(row.token || '');
      return {
        accountId: row.accountId,
        shopName: acc.shopName,
        name: acc.name,
        email: row.email,
        phone: acc.phone,
        county: acc.county,
        marketingOptIn: row.marketingOptIn !== 0,
        platform: row.platform || 'android',
        appVersionCode: ver,
        lastUpdatePushVersion: Number(row.lastUpdatePushVersion || 0),
        status: row.status,
        isOutdated,
        tokenHint: tok.length > 16 ? `${tok.slice(0, 8)}…${tok.slice(-6)}` : '••••',
        lastCheckedAt: row.lastCheckedAt != null ? Number(row.lastCheckedAt) : null,
        uninstalledAt: row.uninstalledAt != null ? Number(row.uninstalledAt) : null,
        updatedAt: Number(row.updatedAt || 0),
      };
    });

    const filtered = mapped.filter((entry) => {
      if (statusFilter === 'installed' && entry.status !== 'installed') return false;
      if (statusFilter === 'uninstalled' && entry.status !== 'uninstalled') return false;
      if (statusFilter === 'outdated' && !entry.isOutdated) return false;
      if (!term) return true;
      return entry.shopName.toLowerCase().includes(term) ||
        entry.name.toLowerCase().includes(term) ||
        entry.email.toLowerCase().includes(term) ||
        entry.county.toLowerCase().includes(term) ||
        (entry.appVersionCode != null && `v${entry.appVersionCode}`.includes(term));
    });

    const versionSummary = [...versionMap.values()].sort(
      (a, b) => (b.versionCode ?? -1) - (a.versionCode ?? -1),
    );

    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit),
      total: filtered.length,
      limit: safeLimit,
      offset: safeOffset,
      versionSummary,
      summary: {
        totalDevices: mapped.length,
        installedCount,
        uninstalledCount,
        outdatedCount,
      },
    };
  }

  function adminMedia(search = '', { filter = 'all', limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const filterKey = ['synced', 'missing'].includes(filter) ? filter : 'all';

    const imageRows = db.prepare(`
      SELECT account_id AS accountId, item_id AS itemId, mime_type AS mimeType,
        length(image_data) AS dbBytes, storage_path AS storagePath, updated_at AS updatedAt
      FROM stock_images
    `).all();
    const imageMap = new Map();
    for (const img of imageRows) {
      imageMap.set(`${img.accountId}::${img.itemId}`, img);
    }

    const items = db.prepare(`
      SELECT s.account_id, s.id, s.name, s.category, s.sku, s.image_url, s.payload_ciphertext,
        a.shop_name, a.shop_name_ciphertext, a.email AS accountEmail
      FROM stock_items s
      JOIN accounts a ON a.id = s.account_id
    `).all().map((row) => {
      const dec = decryptStockRow(row);
      const acc = decryptAccountRow({
        id: row.account_id,
        shop_name: row.shop_name,
        shop_name_ciphertext: row.shop_name_ciphertext,
      });
      const img = imageMap.get(`${row.account_id}::${dec.id}`) || null;
      let bytes = img ? Number(img.dbBytes || 0) : 0;
      let teledriveSaved = false;
      if (img?.storagePath && resolvedUploadsDir) {
        const full = safeUploadPath(img.storagePath);
        if (full && existsSync(full)) {
          teledriveSaved = true;
          try { bytes = Number(statSync(full).size || bytes); } catch {}
        }
      }
      const hasImage = Boolean(img) || Boolean(teledriveSaved);
      return {
        accountId: row.account_id,
        itemId: dec.id,
        itemName: dec.name,
        category: dec.category,
        sku: dec.sku,
        imageUrl: dec.imageUrl || '',
        shopName: acc.shopName,
        accountEmail: row.accountEmail,
        hasImage,
        teledriveSaved,
        storagePath: img?.storagePath ?? null,
        mimeType: img?.mimeType ?? null,
        bytes,
        updatedAt: img?.updatedAt != null ? Number(img.updatedAt) : null,
      };
    });

    const withPhotos = items.filter((it) => it.hasImage).length;
    const missingPhotos = items.length - withPhotos;
    const teledriveStats = walkTeleDriveStats();
    const profilePhotos = Number(db.prepare('SELECT COUNT(*) AS cnt FROM account_profile_images').get()?.cnt || 0);
    const securityCaptures = Number(db.prepare('SELECT COUNT(*) AS cnt FROM account_security_captures').get()?.cnt || 0);

    const filtered = items.filter((entry) => {
      if (filterKey === 'synced' && !entry.hasImage) return false;
      if (filterKey === 'missing' && entry.hasImage) return false;
      if (!term) return true;
      return entry.itemName.toLowerCase().includes(term) ||
        entry.shopName.toLowerCase().includes(term) ||
        entry.accountEmail.toLowerCase().includes(term) ||
        entry.itemId.toLowerCase().includes(term) ||
        entry.category.toLowerCase().includes(term);
    }).sort((a, b) => Number(a.hasImage) - Number(b.hasImage) || (b.updatedAt || 0) - (a.updatedAt || 0));

    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit),
      total: filtered.length,
      limit: safeLimit,
      offset: safeOffset,
      summary: {
        totalItems: items.length,
        withPhotos,
        missingPhotos,
        teledriveConfigured: teledriveStats.teledriveConfigured,
        teledriveFiles: teledriveStats.fileCount,
        teledriveBytes: teledriveStats.totalBytes,
        profilePhotos,
        securityCaptures,
      },
    };
  }

  function adminSecurity(search = '', { limit = 25, offset = 0 } = {}) {
    const { safeLimit, safeOffset } = clampPagination(limit, offset, 25);
    const term = String(search).trim().slice(0, 120).toLowerCase();
    const currentTime = now();

    const activeAccountSessions = db.prepare(`
      SELECT a.id AS accountId, a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext,
        a.email, a.status, a.last_seen_at AS lastSeenAt,
        COUNT(s.token_hash) AS sessionCount,
        MAX(s.expires_at) AS maxExpiresAt
      FROM sessions s
      JOIN accounts a ON a.id = s.account_id
      WHERE s.expires_at > ?
      GROUP BY a.id
      ORDER BY sessionCount DESC, maxExpiresAt DESC
    `).all(currentTime).map((row) => {
      const acc = decryptAccountRow(row);
      return {
        accountId: row.accountId,
        name: acc.name,
        shopName: acc.shopName,
        email: row.email,
        status: row.status,
        lastSeenAt: row.lastSeenAt || '',
        sessionCount: Number(row.sessionCount || 0),
        maxExpiresAt: Number(row.maxExpiresAt || 0),
      };
    });

    const allCaptures = db.prepare(`
      SELECT c.id, c.account_id AS accountId, c.mime_type AS mimeType,
        c.storage_path AS storagePath, c.seq, c.captured_at AS capturedAt, c.created_at AS createdAt,
        a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext, a.email
      FROM account_security_captures c
      JOIN accounts a ON a.id = c.account_id
      ORDER BY c.captured_at DESC, c.created_at DESC
    `).all().map((row) => {
      const acc = decryptAccountRow(row);
      return {
        id: row.id,
        accountId: row.accountId,
        name: acc.name,
        shopName: acc.shopName,
        email: row.email,
        mimeType: row.mimeType,
        seq: Number(row.seq || 1),
        storagePath: row.storagePath ?? null,
        capturedAt: Number(row.capturedAt || row.createdAt || 0),
      };
    }).filter((entry) => {
      if (!term) return true;
      return entry.shopName.toLowerCase().includes(term) ||
        entry.name.toLowerCase().includes(term) ||
        entry.email.toLowerCase().includes(term) ||
        entry.id.toLowerCase().includes(term);
    });

    const activeCustomerSessions = Number(
      db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE expires_at > ?').get(currentTime)?.cnt || 0,
    );
    const activeAdminSessions = Number(
      db.prepare('SELECT COUNT(*) AS cnt FROM admin_sessions WHERE expires_at > ?').get(currentTime)?.cnt || 0,
    );
    const suspendedAccounts = Number(
      db.prepare("SELECT COUNT(*) AS cnt FROM accounts WHERE status = 'suspended'").get()?.cnt || 0,
    );

    return {
      captures: allCaptures.slice(safeOffset, safeOffset + safeLimit),
      total: allCaptures.length,
      limit: safeLimit,
      offset: safeOffset,
      activeAccountSessions: activeAccountSessions.slice(0, 30),
      summary: {
        activeCustomerSessions,
        activeAdminSessions,
        suspendedAccounts,
        totalCaptures: allCaptures.length,
      },
    };
  }

  function getSecurityCaptureImage(accountId, captureId) {
    if (!SAFE_ACCOUNT_ID.test(accountId)) return null;
    const row = db.prepare(`
      SELECT mime_type AS mimeType, image_data AS imageData, storage_path AS storagePath
      FROM account_security_captures
      WHERE account_id = ? AND id = ?
    `).get(accountId, captureId);
    if (!row) return null;
    if (row.storagePath && resolvedUploadsDir) {
      const targetPath = safeUploadPath(row.storagePath);
      if (targetPath && existsSync(targetPath)) {
        return { mimeType: row.mimeType, imageData: readFileSync(targetPath) };
      }
    }
    if (row.imageData && row.imageData.length > 0) {
      return {
        mimeType: row.mimeType,
        imageData: decryptBlob(row.imageData, `security-capture:${accountId}`),
      };
    }
    return null;
  }

  function revokeAccountSessions(accountId) {
    const account = db.prepare('SELECT 1 AS found FROM accounts WHERE id = ?').get(accountId);
    if (!account) return null;
    return db.prepare('DELETE FROM sessions WHERE account_id = ?').run(accountId).changes;
  }

  function listMessagingRecipients(segment, latestVersionCode = null) {
    const devicesByAccount = deviceSummaryByAccount();
    const accountsRows = db.prepare(`
      SELECT id, name, name_ciphertext, shop_name, shop_name_ciphertext,
        email, marketing_opt_in AS marketingOptIn, last_app_version_code AS lastAppVersionCode, status
      FROM accounts
      WHERE status = 'active'
      ORDER BY created_at DESC
    `).all().map((row) => {
      const acc = decryptAccountRow(row);
      const install = resolveInstallInfo(row, devicesByAccount.get(row.id));
      return {
        accountId: row.id,
        name: acc.name,
        shopName: acc.shopName,
        email: row.email,
        marketingOptIn: row.marketingOptIn !== 0,
        installStatus: install.installStatus,
        appVersionCode: install.appVersionCode,
      };
    });

    const devicesRows = db.prepare(`
      SELECT d.token, d.account_id AS accountId, d.platform, d.app_version_code AS appVersionCode,
        COALESCE(d.status, 'installed') AS status, a.marketing_opt_in AS marketingOptIn,
        a.name, a.name_ciphertext, a.shop_name, a.shop_name_ciphertext, a.email
      FROM notification_devices d
      JOIN accounts a ON a.id = d.account_id
      WHERE a.status = 'active'
    `).all().map((row) => {
      const acc = decryptAccountRow(row);
      return {
        token: row.token,
        accountId: row.accountId,
        name: acc.name,
        shopName: acc.shopName,
        email: row.email,
        marketingOptIn: row.marketingOptIn !== 0,
        status: row.status,
        appVersionCode: row.appVersionCode != null ? Number(row.appVersionCode) : null,
      };
    });

    if (segment === 'opted_in') {
      return accountsRows.filter((a) => a.marketingOptIn);
    }
    if (segment === 'uninstalled_opted_in') {
      return accountsRows.filter((a) => a.marketingOptIn && a.installStatus === 'uninstalled');
    }
    if (segment === 'installed_all') {
      return devicesRows.filter((d) => d.status === 'installed');
    }
    if (segment === 'outdated_app') {
      return devicesRows.filter(
        (d) => d.status === 'installed' && latestVersionCode && (d.appVersionCode == null || d.appVersionCode < latestVersionCode),
      );
    }
    return [];
  }

  function adminMessagingSummary(latestVersionCode = null) {
    const allActive = db.prepare(`
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN marketing_opt_in != 0 THEN 1 ELSE 0 END) AS optedIn,
        SUM(CASE WHEN marketing_opt_in = 0 THEN 1 ELSE 0 END) AS optedOut
      FROM accounts WHERE status = 'active'
    `).get();
    const uninstalledOptedIn = listMessagingRecipients('uninstalled_opted_in', latestVersionCode).length;
    const installedDevices = listMessagingRecipients('installed_all', latestVersionCode).length;
    const outdatedDevices = listMessagingRecipients('outdated_app', latestVersionCode).length;
    return {
      optedInAccounts: Number(allActive?.optedIn || 0),
      optedOutAccounts: Number(allActive?.optedOut || 0),
      totalActiveAccounts: Number(allActive?.total || 0),
      uninstalledOptedInCount: uninstalledOptedIn,
      installedPushDevices: installedDevices,
      outdatedPushDevices: outdatedDevices,
    };
  }

  function adminSystemHealth() {
    const count = (table) => Number(db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get()?.cnt || 0);
    const storage = walkTeleDriveStats();
    return {
      tables: {
        accounts: count('accounts'),
        sessions: count('sessions'),
        adminUsers: count('admin_users'),
        adminSessions: count('admin_sessions'),
        stockItems: count('stock_items'),
        stockImages: count('stock_images'),
        profileImages: count('account_profile_images'),
        securityCaptures: count('account_security_captures'),
        notificationDevices: count('notification_devices'),
        referralRewards: count('referral_rewards'),
      },
      storage,
    };
  }

  syncStockImagesToTeleDrive();

  return {
    register,
    updateAccountPreferences,
    updateReferralLocation,
    getReferralSummary,
    login,
    isAccountSuspended,
    getSuspendedAccountForSupport,
    resetPassword,
    authenticate,
    listStock,
    adminOverview,
    adminShops,
    adminShopsDirectory,
    adminDevices,
    adminMedia,
    adminSecurity,
    getSecurityCaptureImage,
    revokeAccountSessions,
    listMessagingRecipients,
    adminMessagingSummary,
    adminSystemHealth,
    adminUsers,
    adminUserDetails,
    setCustomerStatus,
    adminInventory,
    adminReferrals,
    adminExportData,
    adminLogin,
    authenticateAdmin,
    revokeAdminSession,
    listAdminAccounts,
    replaceStock,
    saveStockImage,
    getStockImage,
    getStorageUsage,
    saveProfileImage,
    getProfileImage,
    listProfileImageCollection,
    removeProfileImage,
    saveSecurityCapture,
    listSecurityCaptures,
    touchAccountActivity,
    saveNotificationDevice,
    markNotificationDeviceInstalled,
    markNotificationDeviceUninstalled,
    removeNotificationDevice,
    listAllNotificationDevices,
    listNotificationDevices,
    getNotificationDevice,
    markDeviceUpdatePushed,
    revokeSession,
  };
}
