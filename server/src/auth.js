import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import db from './db.js';

const DEV_SECRET = 'crewline-dev-secret';
const LIVE = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
// Signs sessions and peppers the stored code hashes. A live server never falls back to the public development value.
if (LIVE && (!process.env.JWT_SECRET || process.env.JWT_SECRET === DEV_SECRET)) {
  throw new Error('JWT_SECRET must be set to a long random value on a live server');
}
export const SECRET = process.env.JWT_SECRET || DEV_SECRET;
const JWT_OPTIONS = { algorithms: ['HS256'] };

/* ---------- Passwords ---------- */
const BCRYPT_COST = 12;
/** A bcrypt hash at the current cost; older hashes are upgraded when their owner next signs in. */
export const hashPassword = (password) => bcrypt.hash(String(password), BCRYPT_COST);
const costOf = (hash) => Number(/^\$2[aby]\$(\d+)\$/.exec(String(hash || ''))?.[1] || 0);
export const needsRehash = (hash) => costOf(hash) > 0 && costOf(hash) < BCRYPT_COST;
// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
let dummyHash;
/** Checks a password against a user row (or none); always does the same work. */
export async function checkPassword(user, password) {
  const hash = user?.password_hash || (dummyHash ||= await bcrypt.hash(crypto.randomBytes(16).toString('hex'), BCRYPT_COST));
  const ok = await bcrypt.compare(String(password || ''), hash);
  return Boolean(user) && ok;
}

/** Constant-time string comparison (shared secrets such as the cron token). */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** How long a sign-in can be kept alive by renewing it (the desktop tracker renews daily); then sign in again. */
export const MAX_SESSION_DAYS = 30;
const DAY = 24 * 3600;

/**
 * A session token. `ses` is when the person actually signed in; a renewed token keeps it, so renewing can never
 * stretch a sign-in past MAX_SESSION_DAYS.
 */
export function signToken(user, { ses = Math.floor(Date.now() / 1000) } = {}) {
  const left = ses + MAX_SESSION_DAYS * DAY - Math.floor(Date.now() / 1000);
  const expiresIn = Math.max(Math.min(7 * DAY, left), 60);
  return jwt.sign({ id: user.id, cid: user.company_id, role: user.role, tv: user.token_version || 0, ses }, SECRET, { expiresIn });
}

/**
 * Short-lived tokens for one job (the two-step sign-in ticket, a remembered device). They carry `uid`, never `id`,
 * and a `purpose`, so requireAuth never accepts one as a session.
 */
export const signPurpose = (purpose, uid, expiresIn) => jwt.sign({ purpose, uid }, SECRET, { expiresIn });
export function verifyPurpose(token, purpose) {
  try {
    const p = jwt.verify(String(token || ''), SECRET, JWT_OPTIONS);
    return p.purpose === purpose && p.uid ? p.uid : null;
  } catch {
    return null;
  }
}

/** Signed short-lived data (e.g. the Google sign-in state cookie); `kind` keeps one kind from passing as another. */
export const signData = (kind, data, expiresIn) => jwt.sign({ kind, data }, SECRET, { expiresIn });
export function verifyData(token, kind) {
  try {
    const p = jwt.verify(String(token || ''), SECRET, JWT_OPTIONS);
    return p.kind === kind ? p.data : null;
  } catch {
    return null;
  }
}

/** True when the person's company makes two-step sign-in compulsory for their role (setting two_step_required). */
export const TWO_STEP_REQUIRED_SQL = `(CASE COALESCE((SELECT s.value FROM settings s WHERE s.company_id = u.company_id AND s.key = 'two_step_required'), 'off')
  WHEN 'everyone' THEN TRUE WHEN 'managers' THEN u.role IN ('admin', 'hr') ELSE FALSE END)`;
const TWO_STEP_SETUP_PATH = /^\/api\/auth\/(me|two-step\/|change-password)/;

/** Loads the user and their company; every route below scopes its queries by req.user.company_id. */
export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
  // The website uses an HttpOnly cookie; the desktop tracker sends its token as a Bearer header.
  const cookie = bearer ? null : readCookie(req, SESSION_COOKIE);
  const token = bearer || cookie;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  // Cookie sessions: a change must come from the app itself (a custom header no other site can add), so a page on
  // another site can't act as the signed-in person (CSRF). The SameSite cookie already blocks most of this.
  if (cookie && !SAFE_METHODS.has(req.method) && req.get('x-crewline-client') !== 'web') {
    return res.status(403).json({ error: 'This request was blocked. Reload the page and try again.' });
  }
  let payload;
  try {
    payload = jwt.verify(token, SECRET, JWT_OPTIONS);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
  if (payload.purpose || !payload.id) return res.status(401).json({ error: 'Invalid or expired session' });
  const user = await db.get(
    `SELECT u.id, u.name, u.email, u.role, u.status, u.company_id, u.token_version, u.two_step, c.timezone, c.is_demo,
            ${TWO_STEP_REQUIRED_SQL} AS two_step_required
     FROM users u JOIN companies c ON c.id = u.company_id WHERE u.id = ?`,
    [payload.id]
  );
  if (!user || user.status !== 'active') return res.status(401).json({ error: 'Account inactive' });
  // A password or email change since this token was issued ends the session.
  if ((payload.tv || 0) !== (user.token_version || 0)) return res.status(401).json({ error: 'Your password or email changed. Please sign in again.' });
  // The company requires two-step sign-in and this person hasn't set it up: only their profile and the setup work.
  if (user.two_step_required && !user.two_step && !TWO_STEP_SETUP_PATH.test(req.originalUrl)) {
    return res.status(403).json({ error: 'Your company requires two-step sign-in. Set it up in Crewline (Profile) to continue.', code: 'two_step_setup' });
  }
  req.user = user;
  req.viaCookie = Boolean(cookie);
  // Tokens from before `ses` existed count from their issue time.
  req.sessionStart = payload.ses || payload.iat;
  next();
}

/* ---------- Website session cookie ---------- */
export const SESSION_COOKIE = 'crewline_session';
const DEVICE_COOKIE = 'crewline_device';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SECURE = LIVE ? '; Secure' : '';

export function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}
const cookieHeader = (name, value, maxAge, path) =>
  `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${Math.max(0, Math.floor(maxAge))}; HttpOnly; SameSite=Lax${SECURE}`;
function addCookie(res, header) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(prev) ? prev : prev ? [String(prev)] : []), header]);
}
/** True when the website asked (it sends this header on every call); the tracker never does. */
export const isWebClient = (req) => req.get('x-crewline-client') === 'web';

/**
 * Sends a sign-in result. The website gets the session (and a remembered-device pass) as HttpOnly cookies that page
 * scripts can't read, and they're left out of the JSON; other clients (the desktop tracker) get them in the JSON.
 */
export function sendSession(req, res, body, status = 200) {
  if (isWebClient(req)) {
    const out = { ...body };
    if (out.token) {
      const exp = jwt.decode(out.token)?.exp || 0;
      addCookie(res, cookieHeader(SESSION_COOKIE, out.token, exp - Date.now() / 1000, '/api'));
      delete out.token;
    }
    if (out.device) {
      addCookie(res, cookieHeader(DEVICE_COOKIE, out.device, 30 * DAY, '/api/auth'));
      delete out.device;
    }
    return res.status(status).json(out);
  }
  return res.status(status).json(body);
}
export const clearSession = (res) => addCookie(res, cookieHeader(SESSION_COOKIE, '', 0, '/api'));
/** The remembered-device pass: the website's cookie, or one sent in the body (the tracker, older website tabs). */
export const deviceOf = (req) => req.body?.device || readCookie(req, DEVICE_COOKIE) || undefined;
/** Moves a Bearer session from an older website tab into the cookie (the page then forgets its stored copy). */
export function upgradeToCookie(req, res) {
  const header = req.headers.authorization || '';
  if (!isWebClient(req) || !header.startsWith('Bearer ')) return;
  const token = header.slice(7);
  const exp = jwt.decode(token)?.exp || 0;
  addCookie(res, cookieHeader(SESSION_COOKIE, token, exp - Date.now() / 1000, '/api'));
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Forbidden' });

export const isManager = (user) => user.role === 'admin' || user.role === 'hr';

// The seeded demo logins must keep working for every visitor.
const DEMO_EMAILS = new Set(['admin@crewline.io', 'hr@crewline.io', 'arjun@crewline.io', 'sara@crewline.io', 'dev@crewline.io', 'neha@crewline.io']);
/** The demo accounts the sign-in page offers (Admin, HR, Employee). */
export const DEMO_LOGINS = ['admin@crewline.io', 'hr@crewline.io', 'arjun@crewline.io'];
export const isProtectedDemoAccount = (companyIsDemo, email) => Boolean(companyIsDemo) && DEMO_EMAILS.has(email);

/**
 * Fixed-window limiter. Counts are kept in Postgres (rate_limits), so they hold across every serverless instance;
 * an in-memory count in front turns away floods without a database call. With `key`, the limit is per account
 * (any address); without it, per internet address.
 */
const TOO_MANY = { error: 'Too many attempts. Please wait a minute and try again.' };
let lastSweep = 0;
export function rateLimit({ windowMs, max, key: keyOf = null }) {
  const hits = new Map();
  return async (req, res, next) => {
    const who = keyOf ? `acct:${String(keyOf(req) || '').slice(0, 200)}` : `ip:${req.ip}`;
    const key = `${req.baseUrl}${req.path}|${who}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start > windowMs) hits.set(key, { start: now, count: 1 });
    else if (++entry.count > max) return res.status(429).json(TOO_MANY);
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
      for (const k of hits.keys()) { if (hits.size <= 4000) break; hits.delete(k); }
    }
    try {
      // Stored as a hash: the table never holds email addresses or IPs.
      const id = crypto.createHash('sha256').update(key).digest('hex');
      const row = await db.get(
        `INSERT INTO rate_limits (key, window_start, hits) VALUES (?, now(), 1)
         ON CONFLICT (key) DO UPDATE SET
           hits = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ?) THEN 1 ELSE rate_limits.hits + 1 END,
           window_start = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ?) THEN now() ELSE rate_limits.window_start END
         RETURNING hits`,
        [id, windowMs / 1000, windowMs / 1000]
      );
      if (now - lastSweep > 3600_000) {
        lastSweep = now;
        await db.run("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'");
      }
      if (row.hits > max) return res.status(429).json(TOO_MANY);
    } catch (err) {
      console.error('rate limit check failed', err.message); // the in-memory count above still applies
    }
    next();
  };
}
