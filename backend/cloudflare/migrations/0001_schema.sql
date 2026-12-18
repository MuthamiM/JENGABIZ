PRAGMA foreign_keys = ON;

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
  created_at TEXT NOT NULL,
  name_ciphertext TEXT,
  shop_name_ciphertext TEXT,
  county_ciphertext TEXT,
  marketing_opt_in INTEGER NOT NULL DEFAULT 1,
  cookies_accepted_at TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NOT NULL DEFAULT '',
  last_app_version_code INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS accounts_referral_code_unique
  ON accounts(referral_code) WHERE referral_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  sync_key_ciphertext TEXT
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
  payload_ciphertext TEXT,
  PRIMARY KEY (account_id, id)
);
CREATE INDEX IF NOT EXISTS stock_account_idx ON stock_items(account_id);

CREATE TABLE IF NOT EXISTS stock_images (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  image_data BLOB NOT NULL,
  storage_path TEXT,
  file_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, item_id)
);

CREATE TABLE IF NOT EXISTS account_profile_images (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  image_type TEXT NOT NULL CHECK (image_type IN ('personal', 'shop')),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  image_data BLOB NOT NULL,
  storage_path TEXT,
  file_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS account_profile_image_collection (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  image_type TEXT NOT NULL CHECK (image_type IN ('personal', 'shop')),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  image_data BLOB NOT NULL,
  storage_path TEXT,
  file_bytes INTEGER NOT NULL DEFAULT 0,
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
  file_bytes INTEGER NOT NULL DEFAULT 0,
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
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'installed',
  last_checked_at INTEGER,
  uninstalled_at INTEGER
);
CREATE INDEX IF NOT EXISTS notification_devices_account_idx ON notification_devices(account_id);

CREATE TABLE IF NOT EXISTS referral_rewards (
  id TEXT PRIMARY KEY,
  referrer_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  referred_account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  points INTEGER NOT NULL CHECK (points IN (50, 75)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS referral_rewards_referrer_idx ON referral_rewards(referrer_account_id);

CREATE TABLE IF NOT EXISTS email_otps (
  email TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER NOT NULL,
  hour_window_started_at INTEGER NOT NULL,
  send_count INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS verification_grants (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS verification_grants_expires_idx ON verification_grants(expires_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits(window_started_at);

CREATE TABLE IF NOT EXISTS sync_nonces (
  nonce_key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_nonces_expires_idx ON sync_nonces(expires_at);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS support_tickets_account_idx ON support_tickets(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS password_history (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS password_history_account_idx ON password_history(account_id, created_at DESC);
