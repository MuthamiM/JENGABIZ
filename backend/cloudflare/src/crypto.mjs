import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createSign,
  hkdfSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

const BLOB_MAGIC = Buffer.from('JBENC1');
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const DUMMY_HASH = scryptSync('not-a-real-password', DUMMY_SALT, 64);

export function safeEqualBytes(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

export function safeEqualHex(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

export function passwordDigest(password, salt) {
  return scryptSync(password, salt, 64).toString('hex');
}

export function verifyPassword(password, saltHex, hashHex) {
  if (!saltHex || !hashHex) {
    scryptSync('not-a-real-password', DUMMY_SALT, 64);
    safeEqualBytes(DUMMY_HASH, DUMMY_HASH);
    return false;
  }
  const actual = Buffer.from(passwordDigest(password, Buffer.from(saltHex, 'hex')), 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  return safeEqualBytes(actual, expected);
}

export function hashToken(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacHex(secret, input) {
  return createHmac('sha256', secret).update(input).digest('hex');
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function signRs256Jwt(serviceAccount, scope) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    iss: serviceAccount.client_email,
    scope,
    aud: 'https://oauth2.googleapis.com/token',
    iat: issuedAt,
    exp: issuedAt + 3600,
  })).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const signature = createSign('RSA-SHA256')
    .update(unsigned)
    .sign(serviceAccount.private_key, 'base64url');
  return `${unsigned}.${signature}`;
}

function readHexKey(value, fallbackBuffer = null) {
  if (typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value.trim())) {
    return Buffer.from(value.trim(), 'hex');
  }
  if (Buffer.isBuffer(value) && value.length === 32) return value;
  return fallbackBuffer;
}

/**
 * Derives field, phone, phone-pepper, and blob keys identically to
 * `backend/email-otp/account_store.mjs` so migrated SQLite ciphertexts decrypt cleanly.
 */
export function createVaultCrypto(env = {}) {
  const masterKey =
    readHexKey(env.JENGABIZ_DB_ENCRYPTION_KEY) ||
    readHexKey(env.JENGABIZ_PHONE_ENCRYPTION_KEY) ||
    randomBytes(32);

  const phoneKey = readHexKey(env.JENGABIZ_PHONE_ENCRYPTION_KEY, masterKey);
  const phonePepper = readHexKey(
    env.JENGABIZ_PHONE_HASH_KEY,
    Buffer.from(
      hkdfSync(
        'sha256',
        masterKey,
        Buffer.from('jengabiz-phone-hash-v1'),
        Buffer.from('pepper'),
        32,
      ),
    ),
  );
  const fieldKey = Buffer.from(
    hkdfSync(
      'sha256',
      masterKey,
      Buffer.from('jengabiz-sqlite-vault-v1'),
      Buffer.from('fields'),
      32,
    ),
  );
  const blobKey = Buffer.from(
    hkdfSync(
      'sha256',
      masterKey,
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
    const cipher = createCipheriv('aes-256-gcm', phoneKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }

  function decryptPhone(value) {
    try {
      const packed = Buffer.from(value, 'base64url');
      if (packed.length < 29) return '';
      const decipher = createDecipheriv('aes-256-gcm', phoneKey, packed.subarray(0, 12));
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

  function decryptBlob(bytes, aad = '') {
    if (!bytes || bytes.length === 0) return new Uint8Array(0);
    const packed = Buffer.from(bytes);
    if (
      packed.length < BLOB_MAGIC.length + 28 ||
      !packed.subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC)
    ) {
      return new Uint8Array(packed);
    }
    try {
      const offset = BLOB_MAGIC.length;
      const decipher = createDecipheriv('aes-256-gcm', blobKey, packed.subarray(offset, offset + 12));
      if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(packed.subarray(offset + 12, offset + 28));
      return new Uint8Array(
        Buffer.concat([decipher.update(packed.subarray(offset + 28)), decipher.final()]),
      );
    } catch {
      return new Uint8Array(0);
    }
  }

  function hashPhone(value) {
    const digits = normalizedPhone(value);
    return digits ? createHmac('sha256', phonePepper).update(digits).digest('hex') : null;
  }

  const configured = Boolean(
    readHexKey(env.JENGABIZ_DB_ENCRYPTION_KEY) || readHexKey(env.JENGABIZ_PHONE_ENCRYPTION_KEY),
  );

  return {
    configured,
    encryptPhone,
    decryptPhone,
    encryptText,
    decryptText,
    decryptBlob,
    hashPhone,
  };
}
