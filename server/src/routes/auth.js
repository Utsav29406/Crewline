import { Router } from 'express';
import crypto from 'node:crypto';
import db, { tx, ensureDefaultSettings, isUniqueViolation } from '../db.js';
import {
  signToken, signPurpose, verifyPurpose, signData, verifyData, requireAuth, rateLimit, isProtectedDemoAccount, TWO_STEP_REQUIRED_SQL,
  SECRET, hashPassword, checkPassword, needsRehash, sendSession, clearSession, deviceOf, upgradeToCookie, isWebClient,
} from '../auth.js';
import { newSecret, otpauthUri, totpStep, sealSecret, openSecret, newBackupCodes, hashBackup, isBackupShape } from '../twoFactor.js';
import { cleanEmail, EMAIL_RE as EMAIL, mailer, sendMail, simpleEmail } from '../mail.js';
import { isValidTimeZone, logoError } from '../utils.js';

const router = Router();

export const PROFILE_SQL = `
  SELECT u.id, u.company_id, u.emp_code, u.name, u.email, u.role, u.designation, u.phone, u.joined_on, u.salary,
         u.pan, u.uan, u.bank_name, u.bank_account, u.bank_ifsc, u.pay_mode,
         u.status, u.birth_date, u.two_step, u.two_step_method, COALESCE(array_length(u.backup_codes, 1), 0) AS backup_codes_left,
         ${TWO_STEP_REQUIRED_SQL} AS two_step_required, u.invited_at, (u.password_hash NOT LIKE '!google-only:%') AS has_password, u.department_id, u.geofence_id, d.name AS department, g.name AS geofence,
         u.reports_to, r.name AS reports_to_name,
         (SELECT COUNT(*) FROM users j WHERE j.reports_to = u.id AND j.status = 'active')::int AS juniors,
         (u.face_descriptors IS NOT NULL) AS face_enrolled,
         COALESCE(u.tracker_seen_at >= (now() AT TIME ZONE c.timezone) - interval '14 days', false) AS tracker_connected,
         COALESCE((SELECT s.value FROM settings s WHERE s.company_id = u.company_id AND s.key = 'tracker_prompt'), '1') AS tracker_prompt,
         c.name AS company_name, c.timezone, c.is_demo,
         CASE WHEN c.logo IS NULL THEN NULL ELSE c.logo_version END AS company_logo_v
  FROM users u
  JOIN companies c ON c.id = u.company_id
  LEFT JOIN departments d ON d.id = u.department_id
  LEFT JOIN geofences g ON g.id = u.geofence_id
  LEFT JOIN users r ON r.id = u.reports_to`;

export const getProfile = (id, companyId) =>
  companyId == null
    ? db.get(`${PROFILE_SQL} WHERE u.id = ?`, [id])
    : db.get(`${PROFILE_SQL} WHERE u.id = ? AND u.company_id = ?`, [id, companyId]);

// A whole office signs in from one internet address at 9:30, so the tight limit is per account (password guessing),
// with a looser one per address on top.
const loginPerAccount = rateLimit({ windowMs: 60_000, max: 10, key: (req) => String(req.body?.email || '').toLowerCase().trim() });
const loginPerAddress = rateLimit({ windowMs: 60_000, max: 300 });
router.post('/login', loginPerAddress, loginPerAccount, async (req, res) => {
  const { email, password } = req.body || {};
  const user = await db.get('SELECT * FROM users WHERE email = ?', [cleanEmail(email)]);
  if (!(await checkPassword(user, password))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (user.status === 'pending') return res.status(403).json({ error: 'Your request to join is waiting for HR approval. You can sign in once they approve it.' });
  if (user.status !== 'active') return res.status(403).json({ error: 'Account is inactive' });
  // Older, weaker hashes are upgraded now that the password is known (the session is unaffected).
  if (needsRehash(user.password_hash)) {
    await db.run('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?', [await hashPassword(password), user.id, user.password_hash])
      .catch((err) => console.error('password rehash failed', user.id, err.message));
  }
  await signIn(req, res, user, deviceOf(req));
});

/* ---------- Two-step sign-in: after the password (or Google), a code from an authenticator app or by email ---------- */
const CODE_MINUTES = 10;
const MAX_CODE_ATTEMPTS = 5;
const MAX_WRONG_CODES = 5; // then the second step locks for LOCK_MINUTES
const LOCK_MINUTES = 15;
const hashCode = (userId, code) => crypto.createHash('sha256').update(`${SECRET}|${userId}|${code}`).digest('hex');
const maskEmail = (email) => email.replace(/^(.{2})[^@]*(@.*)$/, (_, a, b) => `${a}•••${b}`);
const methodOf = (user) => (user.two_step_method === 'app' && user.totp_secret ? 'app' : 'email');

/** Emails a fresh code (replacing any earlier one for the same purpose). */
async function sendCode(user, purpose) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await db.run('DELETE FROM login_codes WHERE user_id = ? AND purpose = ?', [user.id, purpose]);
  await db.run(
    `INSERT INTO login_codes (user_id, purpose, code_hash, expires_at) VALUES (?, ?, ?, now() + make_interval(mins => ?))`,
    [user.id, purpose, hashCode(user.id, code), CODE_MINUTES]
  );
  const company = (await db.get('SELECT name FROM companies WHERE id = ?', [user.company_id]))?.name;
  const heading = purpose === 'login' ? 'Your Crewline sign-in code' : 'Confirm two-step sign-in';
  const { html, text } = simpleEmail({
    company, heading, code,
    lines: [`Enter this code in Crewline. It works for ${CODE_MINUTES} minutes.`, "If you didn't try to sign in, change your password: someone else knows it."],
  });
  await sendMail({ to: user.email, subject: `${code} is your Crewline code`, text, html });
}

/** True when the emailed code matches; each wrong try counts, and a code is used once. */
async function checkCode(userId, purpose, code) {
  const row = await db.get(
    `UPDATE login_codes SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ? AND expires_at > now() AND attempts < ? RETURNING id, code_hash`,
    [userId, purpose, MAX_CODE_ATTEMPTS]
  );
  if (!row) return false;
  const a = Buffer.from(row.code_hash);
  const b = Buffer.from(hashCode(userId, String(code || '').replace(/[^0-9]/g, '')));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  await db.run('DELETE FROM login_codes WHERE id = ?', [row.id]);
  return true;
}

/** An authenticator code, each one accepted once (a later step must follow the last one used). */
async function checkAppCode(user, code) {
  let step;
  try {
    step = totpStep(openSecret(user.totp_secret), code);
  } catch {
    return false; // secret unreadable (e.g. JWT_SECRET changed): HR can reset two-step for this person
  }
  if (step == null) return false;
  return Boolean(await db.get(
    'UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?) RETURNING id',
    [step, user.id, step]
  ));
}

/** A one-time backup code; it's struck off when used. */
const useBackupCode = async (user, code) => Boolean(await db.get(
  'UPDATE users SET backup_codes = array_remove(backup_codes, ?) WHERE id = ? AND ? = ANY(backup_codes) RETURNING id',
  [hashBackup(user.id, code), user.id, hashBackup(user.id, code)]
));

/** The second step at sign-in: an app code or backup code for app users, the emailed code otherwise. */
async function checkSecondStep(user, code) {
  if (methodOf(user) === 'app') return isBackupShape(code) ? useBackupCode(user, code) : checkAppCode(user, code);
  return checkCode(user.id, 'login', code);
}

/**
 * Finishes a first step (password or Google): a session, or the second step when the person has two-step on and
 * this device wasn't remembered. Email users get their code now; app users open their authenticator.
 */
export async function signIn(req, res, user, device) {
  if (user.two_step && verifyPurpose(device, 'device') !== user.id) {
    const method = methodOf(user);
    if (method === 'email') {
      try {
        await sendCode(user, 'login');
      } catch (err) {
        console.error('sign-in code email failed', user.id, err.message);
        return res.status(503).json({ error: "We couldn't email your sign-in code. Try again in a minute." });
      }
    }
    return res.json({ twoStep: true, method, ticket: signPurpose('login', user.id, '10m'), email: maskEmail(user.email) });
  }
  // A pass the website still kept in its storage moves into the cookie (sendSession sets it and leaves it out of the reply).
  const carry = isWebClient(req) && req.body?.device && verifyPurpose(req.body.device, 'device') === user.id ? { device: req.body.device } : {};
  sendSession(req, res, { token: signToken(user), user: await getProfile(user.id), ...carry });
}

router.post('/login/verify', rateLimit({ windowMs: 60_000, max: 20 }), async (req, res) => {
  const userId = verifyPurpose(req.body?.ticket, 'login');
  const user = userId && await db.get('SELECT *, (two_step_locked_until > now()) AS locked FROM users WHERE id = ? AND status = ?', [userId, 'active']);
  if (!user) return res.status(401).json({ error: 'This sign-in expired. Enter your password again.' });
  if (user.locked) return res.status(429).json({ error: `Too many wrong codes. Try again in ${LOCK_MINUTES} minutes.` });
  if (!(await checkSecondStep(user, req.body?.code))) {
    // Wrong codes add up per person (not per device), so guessing from many addresses still locks after a few tries.
    const r = await db.get(
      `UPDATE users SET two_step_fails = CASE WHEN two_step_fails + 1 >= ? THEN 0 ELSE two_step_fails + 1 END,
         two_step_locked_until = CASE WHEN two_step_fails + 1 >= ? THEN now() + make_interval(mins => ?) ELSE two_step_locked_until END
       WHERE id = ? RETURNING (two_step_locked_until > now()) AS locked`,
      [MAX_WRONG_CODES, MAX_WRONG_CODES, LOCK_MINUTES, user.id]
    );
    if (r?.locked) return res.status(429).json({ error: `Too many wrong codes. Try again in ${LOCK_MINUTES} minutes.` });
    return res.status(400).json({ error: methodOf(user) === 'app' ? 'That code is wrong. Use the newest code from your authenticator app.' : 'That code is wrong or has expired' });
  }
  await db.run('UPDATE users SET two_step_fails = 0, two_step_locked_until = NULL WHERE id = ?', [user.id]);
  sendSession(req, res, {
    token: signToken(user), user: await getProfile(user.id),
    ...(req.body?.remember && { device: signPurpose('device', user.id, '30d') }),
  });
});

router.post('/login/resend', rateLimit({ windowMs: 60_000, max: 3 }), async (req, res) => {
  const userId = verifyPurpose(req.body?.ticket, 'login');
  const user = userId && await db.get('SELECT * FROM users WHERE id = ? AND status = ?', [userId, 'active']);
  if (!user) return res.status(401).json({ error: 'This sign-in expired. Enter your password again.' });
  if (methodOf(user) === 'app') return res.status(400).json({ error: 'Your code comes from your authenticator app, or use a backup code' });
  try {
    await sendCode(user, 'login');
  } catch (err) {
    console.error('sign-in code email failed', user.id, err.message);
    return res.status(503).json({ error: "We couldn't email your sign-in code. Try again in a minute." });
  }
  res.json({ ok: true });
});

/* Profile: anyone can turn it on, by email code or authenticator app, by proving it works once. */
const DEMO_TWO_STEP = { error: 'Demo accounts are shared by everyone, so two-step sign-in stays off. Register your own company to try it.' };
const isDemoLogin = (req) => isProtectedDemoAccount(req.user.is_demo, req.user.email);
const newBackups = (userId) => {
  const codes = newBackupCodes();
  return { codes, hashes: codes.map((c) => hashBackup(userId, c)) };
};

// Email: a code to the work address proves it arrives.
router.post('/two-step/start', requireAuth, rateLimit({ windowMs: 60_000, max: 3 }), async (req, res) => {
  if (isDemoLogin(req)) return res.status(403).json(DEMO_TWO_STEP);
  if (!mailer()) return res.status(503).json({ error: 'Email is not set up on the server, so codes cannot be sent. Use an authenticator app instead.' });
  try {
    await sendCode(req.user, 'enable');
  } catch (err) {
    console.error('two-step code email failed', req.user.id, err.message);
    return res.status(503).json({ error: "We couldn't email the code. Try again in a minute." });
  }
  res.json({ email: maskEmail(req.user.email) });
});
router.post('/two-step/enable', requireAuth, rateLimit({ windowMs: 60_000, max: 10, key: (req) => req.user.id }), async (req, res) => {
  if (isDemoLogin(req)) return res.status(403).json(DEMO_TWO_STEP);
  if (!(await checkCode(req.user.id, 'enable', req.body?.code))) return res.status(400).json({ error: 'That code is wrong or has expired' });
  await db.run(
    `UPDATE users SET two_step = TRUE, two_step_method = 'email', totp_secret = NULL, totp_last_step = NULL, backup_codes = NULL,
       two_step_fails = 0, two_step_locked_until = NULL WHERE id = ?`,
    [req.user.id]
  );
  sendSession(req, res, { ok: true, device: signPurpose('device', req.user.id, '30d') });
});

// Authenticator app: a new secret (shown as a QR code), saved only once a code from the app matches.
router.post('/two-step/app/start', requireAuth, rateLimit({ windowMs: 60_000, max: 10 }), async (req, res) => {
  if (isDemoLogin(req)) return res.status(403).json(DEMO_TWO_STEP);
  const secret = newSecret();
  res.json({ secret, uri: otpauthUri(secret, req.user.email), setup: signData('totp-setup', { uid: req.user.id, secret }, '15m') });
});
router.post('/two-step/app/enable', requireAuth, rateLimit({ windowMs: 60_000, max: 10 }), async (req, res) => {
  if (isDemoLogin(req)) return res.status(403).json(DEMO_TWO_STEP);
  const setup = verifyData(req.body?.setup, 'totp-setup');
  if (!setup || setup.uid !== req.user.id) return res.status(400).json({ error: 'This setup expired. Start again.' });
  const step = totpStep(setup.secret, req.body?.code);
  if (step == null) {
    return res.status(400).json({ error: "That code doesn't match. Check the phone's time is set automatically, then enter the newest code." });
  }
  const { codes, hashes } = newBackups(req.user.id);
  await db.run(
    `UPDATE users SET two_step = TRUE, two_step_method = 'app', totp_secret = ?, totp_last_step = ?, backup_codes = ?,
       two_step_fails = 0, two_step_locked_until = NULL WHERE id = ?`,
    [sealSecret(setup.secret), step, hashes, req.user.id]
  );
  await db.run('DELETE FROM login_codes WHERE user_id = ?', [req.user.id]);
  sendSession(req, res, { ok: true, codes, device: signPurpose('device', req.user.id, '30d') });
});

// New backup codes (the old ones stop working), confirmed with a code from the app.
router.post('/two-step/backup-codes', requireAuth, rateLimit({ windowMs: 60_000, max: 5 }), async (req, res) => {
  const user = await db.get('SELECT id, two_step, two_step_method, totp_secret FROM users WHERE id = ?', [req.user.id]);
  if (!user.two_step || methodOf(user) !== 'app') return res.status(400).json({ error: 'Backup codes are for authenticator app sign-in' });
  if (!(await checkAppCode(user, req.body?.code))) return res.status(400).json({ error: 'That code is wrong. Use the newest code from your authenticator app.' });
  const { codes, hashes } = newBackups(user.id);
  await db.run('UPDATE users SET backup_codes = ? WHERE id = ?', [hashes, user.id]);
  res.json({ codes });
});

// Off: with the password, or (for app users, e.g. people who only use Google) a code from the app.
router.post('/two-step/disable', requireAuth, rateLimit({ windowMs: 60_000, max: 5, key: (req) => req.user.id }), async (req, res) => {
  if (req.user.two_step_required) return res.status(403).json({ error: 'Your company requires two-step sign-in, so it stays on. You can switch method instead.' });
  const row = await db.get('SELECT id, password_hash, two_step_method, totp_secret FROM users WHERE id = ?', [req.user.id]);
  const byPassword = req.body?.password && await checkPassword(row, req.body.password);
  const byCode = !byPassword && req.body?.code && methodOf(row) === 'app' && await checkAppCode(row, req.body.code);
  if (!byPassword && !byCode) return res.status(400).json({ error: req.body?.code ? 'That code is wrong' : 'Password is incorrect' });
  await db.run(
    `UPDATE users SET two_step = FALSE, two_step_method = 'email', totp_secret = NULL, totp_last_step = NULL, backup_codes = NULL,
       two_step_fails = 0, two_step_locked_until = NULL WHERE id = ?`,
    [req.user.id]
  );
  await db.run('DELETE FROM login_codes WHERE user_id = ?', [req.user.id]);
  res.json({ ok: true });
});

/** Self-service signup: creates an isolated company workspace and its first admin. */
/* ---------- Register a company: the admin's email is confirmed with a code before the workspace exists ---------- */

const REGISTER_CODE_MINUTES = 10;
// Stored in signup_codes under "register:<email>", so it never mixes with a staff sign-up code for the same address.
const registerKey = (email) => `register:${email}`;
const registerHash = (email, code) =>
  crypto.createHash('sha256').update(`${SECRET}|register|${email}|${code}`).digest('hex');

/** The register form, checked the same way at both steps; returns the clean values or an error. */
function registerInput(body = {}) {
  const v = {
    company: String(body.company_name || '').trim(),
    name: String(body.name || '').trim(),
    email: cleanEmail(body.email),
    password: String(body.password || ''),
    timezone: String(body.timezone || 'Asia/Kolkata'),
    logo: body.logo ? String(body.logo) : null,
  };
  if (v.company.length < 2 || v.company.length > 80) return { error: 'Company name must be 2–80 characters' };
  if (v.name.length < 2) return { error: 'Please enter your full name' };
  if (!EMAIL.test(v.email)) return { error: 'Please enter a valid work email' };
  if (v.password.length < 8) return { error: 'Password must be at least 8 characters' };
  if (!isValidTimeZone(v.timezone)) return { error: 'Unknown timezone' };
  if (v.logo && logoError(v.logo)) return { error: logoError(v.logo) };
  return v;
}
const EXISTS = { error: 'An account with this email already exists. Sign in instead.' };

/** Step 1: check the form and email a code to the address, which proves the person owns it. */
router.post('/register/start', rateLimit({ windowMs: 60_000, max: 10 }), rateLimit({ windowMs: 60_000, max: 3, key: (req) => cleanEmail(req.body?.email) }), async (req, res) => {
  const v = registerInput(req.body);
  if (v.error) return res.status(400).json(v);
  if (await db.get('SELECT 1 FROM users WHERE email = ?', [v.email])) return res.status(409).json(EXISTS);
  if (!mailer()) return res.status(503).json({ error: 'Email is not set up on the server, so we cannot send a code' });
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await db.run(
    `INSERT INTO signup_codes (email, code_hash, attempts, expires_at) VALUES (?, ?, 0, now() + make_interval(mins => ?))
     ON CONFLICT (email) DO UPDATE SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at, created_at = now()`,
    [registerKey(v.email), registerHash(v.email, code), REGISTER_CODE_MINUTES]
  );
  const { html, text } = simpleEmail({
    company: v.company, heading: 'Confirm your email', code,
    lines: [`Enter this code in Crewline to create the ${v.company} workspace. It works for ${REGISTER_CODE_MINUTES} minutes.`,
      "If you didn't try to register, ignore this email; nothing is created without the code."],
  });
  try {
    await sendMail({ to: v.email, subject: `${code} is your Crewline code`, text, html });
  } catch (err) {
    console.error('register code email failed', v.email, err.message);
    return res.status(503).json({ error: "We couldn't email your code. Check the address and try again." });
  }
  res.json({ sent: true });
});

/** Step 2: the same form plus the emailed code creates the company and its admin. */
router.post('/register', rateLimit({ windowMs: 60_000, max: 10 }), async (req, res) => {
  const v = registerInput(req.body);
  if (v.error) return res.status(400).json(v);
  const row = await db.get(
    'UPDATE signup_codes SET attempts = attempts + 1 WHERE email = ? AND expires_at > now() AND attempts < 5 RETURNING code_hash',
    [registerKey(v.email)]
  );
  const given = registerHash(v.email, String(req.body?.code || '').replace(/\D/g, ''));
  if (!row || !crypto.timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(given))) {
    return res.status(400).json({ error: 'That code is wrong or has expired' });
  }
  try {
    const userId = await tx(async (t) => {
      const { id: companyId } = await t.get(
        'INSERT INTO companies (name, timezone, logo, logo_version) VALUES (?, ?, ?, ?) RETURNING id',
        [v.company, v.timezone, v.logo, v.logo ? 1 : 0]
      );
      await ensureDefaultSettings(t, companyId);
      const { id } = await t.get(
        `INSERT INTO users (company_id, emp_code, name, email, password_hash, role, designation, joined_on)
         VALUES (?, 'EMP001', ?, ?, ?, 'admin', 'Administrator', CURRENT_DATE) RETURNING id`,
        [companyId, v.name, v.email, await hashPassword(v.password)]
      );
      await t.run('DELETE FROM signup_codes WHERE email = ?', [registerKey(v.email)]);
      return id;
    });
    const profile = await getProfile(userId);
    sendSession(req, res, { token: signToken(profile), user: profile }, 201);
  } catch (err) {
    if (isUniqueViolation(err)) return res.status(409).json(EXISTS);
    throw err;
  }
});

router.get('/me', requireAuth, async (req, res) => {
  upgradeToCookie(req, res); // an open tab from before the session cookie moves over without signing in again
  res.json(await getProfile(req.user.id));
});

/** Signs the website out (its session cookie can't be removed by page scripts). */
router.post('/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

router.post('/change-password', requireAuth, rateLimit({ windowMs: 60_000, max: 5, key: (req) => req.user.id }), async (req, res) => {
  if (isProtectedDemoAccount(req.user.is_demo, req.user.email)) {
    return res.status(403).json({ error: 'Demo account passwords are fixed so everyone can sign in. Register your own company to change it.' });
  }
  const { current, next } = req.body || {};
  const row = await db.get('SELECT password_hash, token_version FROM users WHERE id = ?', [req.user.id]);
  // People who joined with Google never had a password, so they can set one without a current password.
  const googleOnly = String(row.password_hash).startsWith('!google-only:');
  if (!googleOnly && !(await checkPassword(row, current))) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  if (!next || String(next).length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  // Other sessions end; this one gets a fresh token below.
  const updated = await db.get(
    'UPDATE users SET password_hash = ?, invited_at = NULL, token_version = token_version + 1 WHERE id = ? RETURNING id, company_id, role, token_version',
    [await hashPassword(next), req.user.id]
  );
  sendSession(req, res, { ok: true, token: signToken(updated) });
});

export default router;
