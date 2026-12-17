import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(cfDir, '..', '..');
const wranglerBin = process.env.WRANGLER_BIN || 'npx';

function runWrangler(args, opts = {}) {
  const fullArgs = wranglerBin === 'npx' ? ['-y', 'wrangler@4.141.0', ...args] : args;
  return execFileSync(wranglerBin, fullArgs, {
    cwd: cfDir,
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: { ...process.env, CI: '1', NO_PROXY: '*', no_proxy: '*', HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '' },
    ...opts,
  });
}

function parseEnvFile(filePath) {
  const map = {};
  if (!fs.existsSync(filePath)) return map;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

const sqlQuote = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  return `'${String(v).replaceAll("'", "''")}'`;
};

function exportDockerSqlite() {
  const containerScript = `
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const db = new DatabaseSync("/data/jengabiz.sqlite");
const masterHex = process.env.JENGABIZ_DB_ENCRYPTION_KEY || process.env.JENGABIZ_PHONE_ENCRYPTION_KEY || (fs.existsSync("/data/.db_vault_key") ? fs.readFileSync("/data/.db_vault_key", "utf8").trim() : "");
const masterKey = Buffer.from(masterHex, "hex");
const blobKey = Buffer.from(crypto.hkdfSync("sha256", masterKey, Buffer.from("jengabiz-sqlite-vault-v1"), Buffer.from("blobs"), 32));
const BLOB_MAGIC = Buffer.from("JBENC1");
function decryptBlob(buf, aad) {
  if (!buf || buf.length === 0) return Buffer.alloc(0);
  const packed = Buffer.from(buf);
  if (packed.length < BLOB_MAGIC.length + 28 || !packed.subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC)) return packed;
  const off = BLOB_MAGIC.length;
  const d = crypto.createDecipheriv("aes-256-gcm", blobKey, packed.subarray(off, off + 12));
  if (aad) d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(packed.subarray(off + 12, off + 28));
  return Buffer.concat([d.update(packed.subarray(off + 28)), d.final()]);
}

const toHex = (v) => (v instanceof Uint8Array || Buffer.isBuffer(v)) ? Buffer.from(v).toString("hex") : v;
const normalizeCreds = (rows) => rows.map((r) => ({ ...r, password_salt: toHex(r.password_salt), password_hash: toHex(r.password_hash) }));

const out = {
  accounts: normalizeCreds(db.prepare("SELECT id,email,name,shop_name,phone,phone_ciphertext,phone_hash,country,county,county_detected,referral_code,status,password_salt,password_hash,created_at,name_ciphertext,shop_name_ciphertext,county_ciphertext,marketing_opt_in,cookies_accepted_at,last_seen_at,last_app_version_code FROM accounts").all()),
  sessions: db.prepare("SELECT token_hash,account_id,expires_at,created_at,sync_key_ciphertext FROM sessions").all(),
  admin_users: normalizeCreds(db.prepare("SELECT id,email,name,role,status,password_salt,password_hash,created_at,last_login_at FROM admin_users").all()),
  admin_sessions: db.prepare("SELECT token_hash,admin_id,expires_at,created_at FROM admin_sessions").all(),
  stock_items: db.prepare("SELECT account_id,id,name,category,price,cost_price,stock_remaining,units_sold,sku,image_url,reorder_level,payload_ciphertext FROM stock_items").all(),
  notification_devices: db.prepare("SELECT token,account_id,platform,app_version_code,last_update_push_version,updated_at,status,last_checked_at,uninstalled_at FROM notification_devices").all(),
  referral_rewards: db.prepare("SELECT id,referrer_account_id,referred_account_id,points,created_at FROM referral_rewards").all(),
  stock_images: [],
  account_profile_images: [],
  account_profile_image_collection: [],
  account_security_captures: [],
  mediaFiles: [],
};

const seen = new Set();
function collectMedia(storagePath, fallbackBlob, aad, mimeType) {
  let data = null;
  if (storagePath) {
    const p = path.join("/teledrive-profiles", storagePath);
    if (fs.existsSync(p)) data = fs.readFileSync(p);
  }
  if ((!data || data.length === 0) && fallbackBlob && fallbackBlob.length > 0) {
    data = decryptBlob(fallbackBlob, aad);
  }
  if (storagePath && data && data.length > 0 && !seen.has(storagePath)) {
    seen.add(storagePath);
    out.mediaFiles.push({ key: "teledrive/" + storagePath, mimeType, b64: data.toString("base64") });
  }
  return data ? data.length : 0;
}

for (const r of db.prepare("SELECT * FROM stock_images").all()) {
  const bytes = collectMedia(r.storage_path, r.image_data, "stock-image:" + r.account_id + ":" + r.item_id, r.mime_type);
  out.stock_images.push({ account_id: r.account_id, item_id: r.item_id, mime_type: r.mime_type, storage_path: r.storage_path, file_bytes: bytes, updated_at: r.updated_at });
}
for (const r of db.prepare("SELECT * FROM account_profile_images").all()) {
  const sp = r.storage_path || (r.account_id + "/" + r.image_type + "-" + r.updated_at + ".jpg");
  const bytes = collectMedia(sp, r.image_data, "profile-image:" + r.account_id, r.mime_type);
  out.account_profile_images.push({ account_id: r.account_id, image_type: r.image_type, mime_type: r.mime_type, storage_path: sp, file_bytes: bytes, updated_at: r.updated_at });
}
for (const r of db.prepare("SELECT * FROM account_profile_image_collection").all()) {
  const sp = r.storage_path || (r.account_id + "/" + r.image_type + "-" + r.id + ".jpg");
  const bytes = collectMedia(sp, r.image_data, "profile-collection:" + r.account_id, r.mime_type);
  out.account_profile_image_collection.push({ id: r.id, account_id: r.account_id, image_type: r.image_type, mime_type: r.mime_type, storage_path: sp, file_bytes: bytes, created_at: r.created_at });
}
for (const r of db.prepare("SELECT * FROM account_security_captures").all()) {
  const bytes = collectMedia(r.storage_path, r.image_data, "security-capture:" + r.account_id, r.mime_type);
  out.account_security_captures.push({ id: r.id, account_id: r.account_id, mime_type: r.mime_type, storage_path: r.storage_path, file_bytes: bytes, seq: r.seq, captured_at: r.captured_at, created_at: r.created_at });
}
process.stdout.write(JSON.stringify(out));
`;
  const raw = execFileSync('docker', ['exec', 'jengabiz-email-otp', 'node', '-e', containerScript], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

function buildSqlStatements(d1) {
  const stmts = [];
  for (const r of d1.accounts) {
    stmts.push(`INSERT OR REPLACE INTO accounts (id,email,name,shop_name,phone,phone_ciphertext,phone_hash,country,county,county_detected,referral_code,status,password_salt,password_hash,created_at,name_ciphertext,shop_name_ciphertext,county_ciphertext,marketing_opt_in,cookies_accepted_at,last_seen_at,last_app_version_code) VALUES (${[
      sqlQuote(r.id), sqlQuote(r.email), sqlQuote(r.name), sqlQuote(r.shop_name), sqlQuote(r.phone), sqlQuote(r.phone_ciphertext), sqlQuote(r.phone_hash),
      sqlQuote(r.country), sqlQuote(r.county), sqlQuote(r.county_detected), sqlQuote(r.referral_code), sqlQuote(r.status), sqlQuote(r.password_salt), sqlQuote(r.password_hash),
      sqlQuote(r.created_at), sqlQuote(r.name_ciphertext), sqlQuote(r.shop_name_ciphertext), sqlQuote(r.county_ciphertext),
      sqlQuote(r.marketing_opt_in), sqlQuote(r.cookies_accepted_at), sqlQuote(r.last_seen_at), sqlQuote(r.last_app_version_code),
    ].join(',')});`);
  }
  for (const r of d1.sessions) stmts.push(`INSERT OR REPLACE INTO sessions (token_hash,account_id,expires_at,created_at,sync_key_ciphertext) VALUES (${[sqlQuote(r.token_hash), sqlQuote(r.account_id), sqlQuote(r.expires_at), sqlQuote(r.created_at), sqlQuote(r.sync_key_ciphertext)].join(',')});`);
  for (const r of d1.admin_users) stmts.push(`INSERT OR REPLACE INTO admin_users (id,email,name,role,status,password_salt,password_hash,created_at,last_login_at) VALUES (${[sqlQuote(r.id), sqlQuote(r.email), sqlQuote(r.name), sqlQuote(r.role), sqlQuote(r.status), sqlQuote(r.password_salt), sqlQuote(r.password_hash), sqlQuote(r.created_at), sqlQuote(r.last_login_at)].join(',')});`);
  for (const r of d1.admin_sessions) stmts.push(`INSERT OR REPLACE INTO admin_sessions (token_hash,admin_id,expires_at,created_at) VALUES (${[sqlQuote(r.token_hash), sqlQuote(r.admin_id), sqlQuote(r.expires_at), sqlQuote(r.created_at)].join(',')});`);
  for (const r of d1.stock_items) stmts.push(`INSERT OR REPLACE INTO stock_items (account_id,id,name,category,price,cost_price,stock_remaining,units_sold,sku,image_url,reorder_level,payload_ciphertext) VALUES (${[sqlQuote(r.account_id), sqlQuote(r.id), sqlQuote(r.name), sqlQuote(r.category), sqlQuote(r.price), sqlQuote(r.cost_price), sqlQuote(r.stock_remaining), sqlQuote(r.units_sold), sqlQuote(r.sku), sqlQuote(r.image_url), sqlQuote(r.reorder_level), sqlQuote(r.payload_ciphertext)].join(',')});`);
  for (const r of d1.notification_devices) stmts.push(`INSERT OR REPLACE INTO notification_devices (token,account_id,platform,app_version_code,last_update_push_version,updated_at,status,last_checked_at,uninstalled_at) VALUES (${[sqlQuote(r.token), sqlQuote(r.account_id), sqlQuote(r.platform), sqlQuote(r.app_version_code), sqlQuote(r.last_update_push_version), sqlQuote(r.updated_at), sqlQuote(r.status), sqlQuote(r.last_checked_at), sqlQuote(r.uninstalled_at)].join(',')});`);
  for (const r of d1.referral_rewards) stmts.push(`INSERT OR REPLACE INTO referral_rewards (id,referrer_account_id,referred_account_id,points,created_at) VALUES (${[sqlQuote(r.id), sqlQuote(r.referrer_account_id), sqlQuote(r.referred_account_id), sqlQuote(r.points), sqlQuote(r.created_at)].join(',')});`);
  for (const r of d1.stock_images) stmts.push(`INSERT OR REPLACE INTO stock_images (account_id,item_id,mime_type,image_data,storage_path,file_bytes,updated_at) VALUES (${[sqlQuote(r.account_id), sqlQuote(r.item_id), sqlQuote(r.mime_type), "X''", sqlQuote(r.storage_path), sqlQuote(r.file_bytes), sqlQuote(r.updated_at)].join(',')});`);
  for (const r of d1.account_profile_images) stmts.push(`INSERT OR REPLACE INTO account_profile_images (account_id,image_type,mime_type,image_data,storage_path,file_bytes,updated_at) VALUES (${[sqlQuote(r.account_id), sqlQuote(r.image_type), sqlQuote(r.mime_type), "X''", sqlQuote(r.storage_path), sqlQuote(r.file_bytes), sqlQuote(r.updated_at)].join(',')});`);
  for (const r of d1.account_profile_image_collection) stmts.push(`INSERT OR REPLACE INTO account_profile_image_collection (id,account_id,image_type,mime_type,image_data,storage_path,file_bytes,created_at) VALUES (${[sqlQuote(r.id), sqlQuote(r.account_id), sqlQuote(r.image_type), sqlQuote(r.mime_type), "X''", sqlQuote(r.storage_path), sqlQuote(r.file_bytes), sqlQuote(r.created_at)].join(',')});`);
  for (const r of d1.account_security_captures) stmts.push(`INSERT OR REPLACE INTO account_security_captures (id,account_id,mime_type,image_data,storage_path,file_bytes,seq,captured_at,created_at) VALUES (${[sqlQuote(r.id), sqlQuote(r.account_id), sqlQuote(r.mime_type), "X''", sqlQuote(r.storage_path), sqlQuote(r.file_bytes), sqlQuote(r.seq), sqlQuote(r.captured_at), sqlQuote(r.created_at)].join(',')});`);
  return stmts;
}

const forceMigrate = process.argv.includes('--force-migrate');
const workDir = fs.mkdtempSync('/tmp/jengabiz-cf-sync-');
try {
  console.log('1/4 Ensuring D1 schema migrations are applied...');
  runWrangler(['d1', 'migrations', 'apply', 'jengabiz-db', '--remote']);

  let existingAccounts = 0;
  try {
    const checkOut = runWrangler(['d1', 'execute', 'jengabiz-db', '--remote', '--yes', '--json', '--command=SELECT COUNT(*) AS cnt FROM accounts'], { capture: true }).toString('utf8');
    const parsed = JSON.parse(checkOut);
    existingAccounts = Number(parsed?.[0]?.results?.[0]?.cnt || 0);
  } catch {
    existingAccounts = 0;
  }

  let hasDockerContainer = false;
  try {
    const running = execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' });
    hasDockerContainer = running.split(/\r?\n/).includes('jengabiz-email-otp');
  } catch {
    hasDockerContainer = false;
  }

  if (hasDockerContainer && (existingAccounts === 0 || forceMigrate)) {
    console.log('2/4 Exporting SQLite + TeleDrive from jengabiz-email-otp container...');
    const data = exportDockerSqlite();
    const sqlFile = path.join(workDir, 'migrate.sql');
    fs.writeFileSync(sqlFile, buildSqlStatements(data).join('\n'));
    console.log(`Importing into D1 (${data.accounts.length} accounts, ${data.stock_items.length} items, ${data.account_security_captures.length} captures)...`);
    runWrangler(['d1', 'execute', 'jengabiz-db', '--remote', '--yes', `--file=${sqlFile}`]);

    console.log(`3/4 Uploading ${data.mediaFiles.length} TeleDrive media files to R2 jengabiz-storage...`);
    for (const file of data.mediaFiles) {
      const tmpBin = path.join(workDir, crypto.randomBytes(6).toString('hex'));
      fs.writeFileSync(tmpBin, Buffer.from(file.b64, 'base64'));
      runWrangler(['r2', 'object', 'put', `jengabiz-storage/${file.key}`, `--file=${tmpBin}`, `--content-type=${file.mimeType}`, '--remote']);
      fs.unlinkSync(tmpBin);
    }
  } else {
    console.log(`2-3/4 Skipping SQLite import (D1 already has ${existingAccounts} accounts; pass --force-migrate to re-import).`);
  }

  const latestManifestPath = path.join(repoRoot, 'landing/downloads/latest.json');
  if (fs.existsSync(latestManifestPath)) {
    const latest = JSON.parse(fs.readFileSync(latestManifestPath, 'utf8'));
    const vName = latest.version_name;
    const apkPath = path.join(repoRoot, `landing/downloads/v${vName}/JengaBiz-${vName}.apk`);
    if (fs.existsSync(apkPath)) {
      console.log(`Uploading v${vName} APK to R2 jengabiz-storage...`);
      runWrangler(['r2', 'object', 'put', `jengabiz-storage/downloads/v${vName}/JengaBiz-${vName}.apk`, `--file=${apkPath}`, '--content-type=application/vnd.android.package-archive', '--remote']);
      runWrangler(['r2', 'object', 'put', 'jengabiz-storage/downloads/latest/JengaBiz.apk', `--file=${apkPath}`, '--content-type=application/vnd.android.package-archive', '--remote']);
    }
  }

  console.log('4/4 Syncing secrets to Worker without exposing values...');
  const envMap = parseEnvFile(path.join(repoRoot, '.env'));
  const secrets = {};
  for (const k of ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'JENGABIZ_OTP_HASH_SECRET', 'JENGABIZ_ADMIN_EMAIL', 'JENGABIZ_ADMIN_NAME', 'JENGABIZ_ADMIN_PASSWORD_SALT', 'JENGABIZ_ADMIN_PASSWORD_HASH', 'JENGABIZ_PHONE_ENCRYPTION_KEY', 'JENGABIZ_PHONE_HASH_KEY', 'JENGABIZ_DB_ENCRYPTION_KEY', 'JENGABIZ_SUPPORT_EMAIL']) {
    if (envMap[k]) secrets[k] = envMap[k];
  }
  if (secrets.JENGABIZ_OTP_HASH_SECRET) secrets.OTP_HASH_SECRET = secrets.JENGABIZ_OTP_HASH_SECRET;
  const fcmPath = path.join(repoRoot, 'deployment/secrets/jengabiz-fcm-service-account.json');
  if (fs.existsSync(fcmPath)) {
    secrets.FIREBASE_SERVICE_ACCOUNT_JSON = fs.readFileSync(fcmPath, 'utf8').trim();
  }
  const secretFile = path.join(workDir, 'secrets.json');
  fs.writeFileSync(secretFile, JSON.stringify(secrets), { mode: 0o600 });
  const res = spawnSync(wranglerBin === 'npx' ? 'npx' : wranglerBin, [
    ...(wranglerBin === 'npx' ? ['-y', 'wrangler@4.141.0'] : []),
    'secret', 'bulk', secretFile,
  ], { cwd: cfDir, stdio: 'inherit', env: { ...process.env, NO_PROXY: '*', no_proxy: '*', HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '' } });
  if (res.status !== 0) process.exit(res.status || 1);
  console.log('Migration and secret sync complete.');
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
