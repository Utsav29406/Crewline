/**
 * Two-step sign-in helpers: authenticator-app codes (RFC 6238 TOTP, the 6-digit codes Google/Microsoft Authenticator
 * show), the app secret kept encrypted in the database, and one-time backup codes.
 */
import crypto from 'node:crypto';

const PEPPER = process.env.JWT_SECRET || 'crewline-dev-secret';
const STEP = 30; // seconds per code
const DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of String(str).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** A new secret for an authenticator app (160 bits, as base32 the apps accept). */
export const newSecret = () => base32Encode(crypto.randomBytes(20));

/** The otpauth:// address the QR code holds. */
export const otpauthUri = (secret, email, issuer = 'Crewline') =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${email}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;

function codeAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * The time step the code belongs to (this one or one either side, for clock drift), or null. Callers store the step
 * and refuse it or an earlier one next time, so a code that was seen can't be used again.
 */
export function totpStep(secret, code, now = Date.now()) {
  const clean = String(code || '').replace(/\D/g, '');
  if (clean.length !== DIGITS) return null;
  const current = Math.floor(now / 1000 / STEP);
  for (const step of [current, current - 1, current + 1]) {
    const a = Buffer.from(codeAt(secret, step));
    if (crypto.timingSafeEqual(a, Buffer.from(clean))) return step;
  }
  return null;
}

/* The app secret is encrypted at rest (AES-256-GCM, key derived from the server secret). */
const KEY = crypto.createHash('sha256').update(`totp-secret|${PEPPER}`).digest();
export function sealSecret(secret) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}
export function openSecret(sealed) {
  const [iv, tag, body] = String(sealed || '').split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

/* Backup codes: 10 one-time codes like "k7m2-x9pq", shown once and stored hashed. */
const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (0/o, 1/l/i)
export const BACKUP_COUNT = 10;
export const cleanBackup = (code) => String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const hashBackup = (userId, code) => crypto.createHash('sha256').update(`${PEPPER}|backup|${userId}|${cleanBackup(code)}`).digest('hex');
export function newBackupCodes() {
  return Array.from({ length: BACKUP_COUNT }, () => {
    const s = Array.from(crypto.randomBytes(8), (b) => BACKUP_ALPHABET[b % BACKUP_ALPHABET.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
/** Looks like a backup code rather than a 6-digit app code. */
export const isBackupShape = (code) => cleanBackup(code).length === 8;
