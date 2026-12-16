import bcrypt from 'bcryptjs';
import db, { ensureDefaultSettings, getSettings } from './db.js';
import { addDays, clock, isWeeklyOff, parseSaturdaysOff } from './utils.js';
import { computePayslip, monthlySummary, PAYSLIP_COLS, taxSoFar, tdsFor } from './payroll.js';
import { leaveBalance } from './leavePolicy.js';
import { removeFiles } from './blobs.js';

/**
 * Puts the public demo company back to a lively, believable state: 12 people, two offices, attendance from the
 * start of two months ago up to yesterday, leave, two published payroll runs, tasks, announcements and history.
 * Runs every night (cron) so whatever visitors changed is undone. Each day's data comes from a seed built from the
 * date, so a past day reads the same after every reset. Today is left to automatic attendance, except for the three
 * demo logins (DEMO_LOGINS in auth.js), which visitors can punch in with themselves.
 */

const DEPARTMENTS = ['Engineering', 'Design', 'Human Resources', 'Sales', 'Operations'];
const OFFICES = [
  { key: 'hq', name: 'Head Office', lat: 23.0225, lng: 72.5714, radius: 200 },
  { key: 'branch', name: 'Prahlad Nagar Branch', lat: 23.0120, lng: 72.5108, radius: 150 },
];
// code, name, email, password (logins only), role, department, office, title, joined, salary, reports to (code)
const PEOPLE = [
  ['CL001', 'Admin User', 'admin@crewline.io', 'admin123', 'admin', 'Human Resources', null, 'System Administrator', '2023-01-02', 90000],
  ['CL002', 'Riya Shah', 'hr@crewline.io', 'hr1234', 'hr', 'Human Resources', 'hq', 'HR Manager', '2023-03-15', 70000],
  ['CL003', 'Arjun Mehta', 'arjun@crewline.io', 'employee123', 'employee', 'Engineering', 'hq', 'Senior Engineer', '2024-06-01', 85000],
  ['CL004', 'Sara Khan', 'sara@crewline.io', 'employee123', 'employee', 'Design', 'hq', 'Product Designer', '2024-06-01', 65000],
  ['CL005', 'Dev Patel', 'dev@crewline.io', 'employee123', 'employee', 'Sales', 'branch', 'Sales Executive', '2024-06-01', 50000],
  ['CL006', 'Neha Joshi', 'neha@crewline.io', 'employee123', 'employee', 'Operations', 'hq', 'Operations Lead', '2024-06-01', 60000],
  ['CL007', 'Kabir Malhotra', 'kabir@crewline.io', null, 'employee', 'Engineering', 'hq', 'Frontend Developer', '2024-09-16', 72000, 'CL003'],
  ['CL008', 'Ananya Rao', 'ananya@crewline.io', null, 'employee', 'Engineering', 'hq', 'QA Engineer', '2025-01-06', 55000, 'CL003'],
  ['CL009', 'Rohit Verma', 'rohit@crewline.io', null, 'employee', 'Sales', 'branch', 'Account Manager', '2024-11-04', 58000],
  ['CL010', 'Ishaan Gupta', 'ishaan@crewline.io', null, 'employee', 'Design', 'hq', 'UI Designer', '2025-04-01', 52000, 'CL004'],
  ['CL011', 'Meera Pillai', 'meera@crewline.io', null, 'employee', 'Operations', 'branch', 'Operations Executive', '2025-02-10', 42000, 'CL006'],
  ['CL012', 'Zoya Sheikh', 'zoya@crewline.io', null, 'employee', 'Engineering', 'hq', 'Backend Developer', null, 78000, 'CL003'],
];
const BANKS = [['HDFC Bank', 'HDFC0', 14], ['ICICI Bank', 'ICIC0', 12], ['State Bank of India', 'SBIN0', 11], ['Axis Bank', 'UTIB0', 15], ['Kotak Mahindra Bank', 'KKBK0', 10]];
const HOLIDAYS = {
  2026: [['01-26', 'Republic Day'], ['03-04', 'Holi'], ['08-15', 'Independence Day'], ['10-02', 'Gandhi Jayanti'], ['11-09', 'Diwali'], ['12-25', 'Christmas']],
  2027: [['01-26', 'Republic Day'], ['03-22', 'Holi'], ['08-15', 'Independence Day'], ['10-02', 'Gandhi Jayanti'], ['10-29', 'Diwali'], ['12-25', 'Christmas']],
};
const TASKS = [
  ['CL003', 'Move payslip PDFs to the new template', 'high', 'progress', 3, 480],
  ['CL007', 'Fix date picker on Safari', 'medium', 'progress', 1, 240],
  ['CL007', 'Dark mode for the reports page', 'low', 'todo', 9, 360],
  ['CL008', 'Regression test: leave approvals', 'high', 'done', -2, 300],
  ['CL008', 'Write test cases for face check-in', 'medium', 'todo', 5, 240],
  ['CL012', 'API rate limits for sign-in', 'high', 'progress', 2, 420],
  ['CL004', 'Onboarding screens redesign', 'medium', 'done', -4, 600],
  ['CL010', 'Icon set for the mobile app', 'low', 'progress', 6, 300],
  ['CL005', 'Follow up with 12 trial customers', 'high', 'todo', 1, 180],
  ['CL009', 'Quarterly sales deck', 'medium', 'done', -1, 360],
  ['CL006', 'Vendor contract renewals', 'medium', 'progress', 4, 240],
  ['CL011', 'Office supplies order for January', 'low', 'todo', 7, 60],
];

/** A small, repeatable random-number generator: the same seed gives the same numbers. */
function seeded(seedText) {
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}
const pad = (n) => String(n).padStart(2, '0');
const at = (date, minutes, seconds = 0) => `${date} ${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:${pad(seconds)}`;
const monthOf = (date) => date.slice(0, 7);
const prevMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
};
const lastDay = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
};
/** Bulk insert from an array of objects (one round trip), returning `returning` columns. */
async function insertMany(table, rows, types, returning = null) {
  if (!rows.length) return [];
  const cols = Object.keys(types);
  const sql = `INSERT INTO ${table} (${cols.join(', ')})
    SELECT ${cols.join(', ')} FROM jsonb_to_recordset(?::jsonb) AS x(${cols.map((c) => `${c} ${types[c]}`).join(', ')})
    ${returning ? `RETURNING ${returning}` : ''}`;
  return db.all(sql, [JSON.stringify(rows)]);
}

export async function resetDemo(when = new Date()) {
  const company = await db.get('SELECT id, timezone FROM companies WHERE is_demo ORDER BY id LIMIT 1');
  if (!company) return { skipped: 'no demo company' };
  const cid = company.id;
  const tz = company.timezone || 'Asia/Kolkata';
  const today = clock(tz, when).date;
  const started = Date.now();

  // 1. Clear what visitors added or changed. Uploaded files go from Blob storage too.
  const files = await db.all(
    `SELECT blob_path FROM documents WHERE company_id = ? UNION ALL SELECT blob_path FROM screenshots WHERE company_id = ? AND blob_path IS NOT NULL
     UNION ALL SELECT blob_path FROM task_comments WHERE company_id = ? AND blob_path IS NOT NULL`, [cid, cid, cid]
  );
  if (files.length) await removeFiles(files.map((f) => f.blob_path)).catch((err) => console.error('demo blob clean-up failed', err.message));
  for (const table of ['audit_log', 'events', 'announcements', 'task_comments', 'tasks', 'documents', 'screenshots', 'payroll_runs',
    'attendance_corrections', 'leaves', 'attendance_attempts', 'attendance', 'daily_logs', 'holidays', 'settings']) {
    await db.run(`DELETE FROM ${table} WHERE company_id = ?`, [cid]);
  }
  await db.run('DELETE FROM users WHERE company_id = ? AND NOT (email = ANY(?::text[]))', [cid, PEOPLE.map((p) => p[2])]);
  await db.run('DELETE FROM geofences WHERE company_id = ?', [cid]);
  await db.run('DELETE FROM departments WHERE company_id = ?', [cid]);
  await db.run("UPDATE companies SET name = 'Crewline Demo', timezone = ? WHERE id = ?", [tz, cid]);

  // 2. Policy: defaults plus 2nd/4th Saturdays off and automatic attendance for everyone but the demo logins.
  await ensureDefaultSettings(db, cid);
  for (const [key, value] of [['saturdays_off', '2,4'], ['auto_attendance_until', '2099-12-31']]) {
    await db.run('UPDATE settings SET value = ? WHERE company_id = ? AND key = ?', [value, cid, key]);
  }
  const settings = await getSettings(cid);
  const satOff = parseSaturdaysOff(settings.saturdays_off);

  // 3. Departments, offices, holidays.
  const dept = {};
  for (const name of DEPARTMENTS) dept[name] = (await db.get('INSERT INTO departments (company_id, name) VALUES (?, ?) RETURNING id', [cid, name])).id;
  const office = {};
  for (const o of OFFICES) {
    office[o.key] = await db.get('INSERT INTO geofences (company_id, name, lat, lng, radius_m) VALUES (?, ?, ?, ?, ?) RETURNING id, lat, lng', [cid, o.name, o.lat, o.lng, o.radius]);
  }
  const year = Number(today.slice(0, 4));
  const holidays = [year - 1, year, year + 1].flatMap((y) => (HOLIDAYS[y] || []).map(([md, name]) => ({ company_id: cid, date: `${y}-${md}`, name })));
  await insertMany('holidays', holidays, { company_id: 'int', date: 'date', name: 'text' });
  const holidaySet = new Set(holidays.map((h) => h.date));

  // 4. People. The six original logins keep their row (and Arjun his enrolled face); the rest are made fresh.
  const users = {};
  for (const [i, [code, name, email, password, role, d, off, title, joined, salary]] of PEOPLE.entries()) {
    const r = seeded(`person-${code}`);
    const surname = name.split(' ').pop().toUpperCase();
    const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
    const letter = () => L[Math.floor(r() * L.length)];
    const digits = (n) => Array.from({ length: n }, () => Math.floor(r() * 10)).join('');
    const [bank, ifsc, len] = BANKS[i % BANKS.length];
    // The newest joiner started three weeks ago, so the board welcomes them; one birthday falls on today.
    const joinedOn = joined || addDays(today, -21);
    const birth = code === 'CL009' ? `1994-${today.slice(5) === '02-29' ? '02-28' : today.slice(5)}` : `${1988 + Math.floor(r() * 12)}-${pad(1 + Math.floor(r() * 12))}-${pad(1 + Math.floor(r() * 28))}`;
    const values = {
      emp_code: code, name, role, department_id: dept[d], geofence_id: off ? office[off].id : null, designation: title,
      phone: `+91 9${digits(9)}`, joined_on: joinedOn, birth_date: birth, salary, status: 'active',
      pan: `${letter()}${letter()}${letter()}P${surname[0]}${1 + Math.floor(r() * 9)}${digits(3)}${letter()}`,
      uan: `10${digits(10)}`, bank_name: bank, bank_account: `${1 + Math.floor(r() * 9)}${digits(len - 1)}`,
      bank_ifsc: `${ifsc}${1 + Math.floor(r() * 9)}${digits(5)}`, pay_mode: 'bank', reports_to: null, two_step: false,
    };
    const hash = await bcrypt.hash(password || `demo-${code}-${digits(8)}`, 8);
    const cols = Object.keys(values);
    const existing = await db.get('SELECT id FROM users WHERE email = ?', [email]);
    users[code] = existing
      ? (await db.get(`UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')}, password_hash = ?, invited_at = NULL WHERE id = ? RETURNING id`,
        [...Object.values(values), hash, existing.id])).id
      : (await db.get(`INSERT INTO users (company_id, email, password_hash, ${cols.join(', ')}) VALUES (?, ?, ?, ${cols.map(() => '?').join(', ')}) RETURNING id`,
        [cid, email, hash, ...Object.values(values)])).id;
  }
  for (const [code, , , , , , , , , , boss] of PEOPLE) {
    if (boss) await db.run('UPDATE users SET reports_to = ? WHERE id = ?', [users[boss], users[code]]);
  }
  // Only Arjun keeps a face, so the Employee demo shows a ready Face ID; nobody else's face from visitors stays.
  await db.run('UPDATE users SET face_descriptors = NULL, recent_faces = NULL WHERE company_id = ? AND email <> ?', [cid, 'arjun@crewline.io']);
  const byId = Object.fromEntries(PEOPLE.map((p) => [users[p[0]], p]));
  const managerId = users.CL002;

  // 5. Leave: some approved in the past, a few waiting for HR.
  const thisMonth = monthOf(today);
  const m1 = prevMonth(thisMonth); // last month, already paid
  const m2 = prevMonth(m1);
  const from = `${m2}-01`;
  const isWorking = (date) => !isWeeklyOff(date, satOff) && !holidaySet.has(date);
  const nthWorking = (start, n, dir = 1) => {
    let d = start;
    let k = 0;
    while (true) {
      d = addDays(d, dir);
      if (isWorking(d) && ++k >= n) return d;
    }
  };
  const leaves = [
    ['CL004', 'casual', nthWorking(`${m2}-01`, 6), 2, 'Family function in Udaipur', 'approved'],
    ['CL006', 'earned', nthWorking(`${m1}-01`, 8), 3, 'Trip to Kerala', 'approved'],
    ['CL005', 'sick', nthWorking(`${thisMonth}-01`, 2), 1, 'Fever', 'approved'],
    ['CL007', 'casual', nthWorking(`${m1}-01`, 14), 1, 'Moving house', 'approved'],
    ['CL010', 'sick', nthWorking(`${m2}-01`, 12), 1, 'Migraine', 'approved'],
    ['CL008', 'casual', nthWorking(`${m1}-01`, 3), 1, 'Bank work', 'rejected'],
    ['CL003', 'casual', nthWorking(today, 5), 2, "Sister's wedding", 'pending'],
    ['CL011', 'sick', nthWorking(today, 1), 1, 'Dentist appointment', 'pending'],
    ['CL009', 'earned', nthWorking(today, 9), 4, 'Year-end holiday with family', 'pending'],
  ].map(([code, type, start, days, reason, status]) => {
    let end = start;
    for (let k = 1; k < days; k++) end = nthWorking(end, 1);
    const reviewed = status === 'approved' || status === 'rejected';
    return {
      company_id: cid, user_id: users[code], type, start_date: start, end_date: end, days, reason, status,
      reviewed_by: reviewed ? managerId : null, reviewed_at: reviewed ? `${addDays(start, -3)} 11:20:00` : null,
      review_note: status === 'rejected' ? 'Release week — please pick another day' : null,
      created_at: `${status === 'pending' ? addDays(today, -1) : addDays(start, -6)} 10:05:00`,
    };
  });
  await insertMany('leaves', leaves, {
    company_id: 'int', user_id: 'int', type: 'text', start_date: 'date', end_date: 'date', days: 'float8', reason: 'text', status: 'text',
    reviewed_by: 'int', reviewed_at: 'timestamp', review_note: 'text', created_at: 'timestamp',
  });
  const onLeave = new Set();
  for (const l of leaves.filter((x) => x.status === 'approved')) {
    for (let d = l.start_date; d <= l.end_date; d = addDays(d, 1)) onLeave.add(`${l.user_id}|${d}`);
  }

  // 6. Attendance up to yesterday, with lunch, the odd short break, late days, half days and failed face scans.
  const attendance = [];
  const extras = []; // breaks and punch-log rows, joined to attendance after insert
  const attempts = [];
  for (let date = from; date < today; date = addDays(date, 1)) {
    if (!isWorking(date)) continue;
    for (const p of PEOPLE) {
      const [code, , , , , , off] = p;
      const uid = users[code];
      const joinedOn = p[8] || addDays(today, -21);
      if (date < joinedOn || onLeave.has(`${uid}|${date}`)) continue;
      const r = seeded(`${code}-${date}`);
      if (r() < 0.03) continue; // absent
      const fence = off ? office[off] : office.hq;
      const late = r() < 0.12;
      let inMin = late ? 9 * 60 + 41 + Math.floor(r() * 30) : 9 * 60 + 8 + Math.floor(r() * 32);
      if (inMin % 5 === 0) inMin += 1;
      const half = r() < 0.025;
      let outMin = half ? 13 * 60 + 40 + Math.floor(r() * 25) : 18 * 60 + 31 + Math.floor(r() * 38);
      if (outMin % 5 === 0) outMin += 2;
      const lunchStart = 13 * 60 + 12 + Math.floor(r() * 25);
      const lunchLen = 38 + Math.floor(r() * 24);
      const breaks = half ? [] : [['lunch', lunchStart, lunchLen]];
      if (!half && r() < 0.35) breaks.push(['break', 16 * 60 + 5 + Math.floor(r() * 40), 8 + Math.floor(r() * 10)]);
      const breakMinutes = breaks.reduce((s, b) => s + b[2], 0);
      const face = Math.round((0.27 + r() * 0.17) * 1000) / 1000;
      const jitter = (v) => v + (r() - 0.5) * 0.0012;
      const lat = jitter(fence.lat), lng = jitter(fence.lng);
      const sIn = Math.floor(r() * 60), sOut = Math.floor(r() * 60);
      // A failed scan before the real punch now and then, so the verification log shows rejections too.
      if (r() < 0.04) {
        attempts.push({ company_id: cid, user_id: uid, action: 'check_in', success: false, reason: r() < 0.5 ? "Face didn't match. Try again in good light." : 'You are outside the office zone',
          lat: jitter(fence.lat + 0.004), lng: jitter(fence.lng), distance_m: null, face_distance: Math.round((0.48 + r() * 0.1) * 1000) / 1000, created_at: at(date, inMin - 2, sIn) });
      }
      attendance.push({
        company_id: cid, user_id: uid, date, check_in: at(date, inMin, sIn), check_out: at(date, outMin, sOut),
        in_lat: lat, in_lng: lng, out_lat: jitter(fence.lat), out_lng: jitter(fence.lng), geofence_id: fence.id, face_distance: face,
        status: half ? 'half_day' : late ? 'late' : 'present', work_minutes: outMin - inMin - breakMinutes, break_minutes: breakMinutes, source: 'app',
      });
      extras.push({ uid, date, breaks, face, lat, lng, inAt: at(date, inMin, sIn), outAt: at(date, outMin, sOut), fence });
    }
  }
  const inserted = await insertMany('attendance', attendance, {
    company_id: 'int', user_id: 'int', date: 'date', check_in: 'timestamp', check_out: 'timestamp', in_lat: 'float8', in_lng: 'float8',
    out_lat: 'float8', out_lng: 'float8', geofence_id: 'int', face_distance: 'float8', status: 'text', work_minutes: 'int', break_minutes: 'int', source: 'text',
  }, 'id, user_id, date::text AS date');
  const attId = Object.fromEntries(inserted.map((a) => [`${a.user_id}|${a.date}`, a.id]));
  const breakRows = [];
  for (const e of extras) {
    const id = attId[`${e.uid}|${e.date}`];
    for (const [type, start, len] of e.breaks) {
      breakRows.push({ company_id: cid, user_id: e.uid, attendance_id: id, type, started_at: at(e.date, start, 7), ended_at: at(e.date, start + len, 41), minutes: len, source: 'app' });
    }
    const dist = () => Math.round(Math.hypot((e.lat - e.fence.lat) * 111000, (e.lng - e.fence.lng) * 102000));
    attempts.push(
      { company_id: cid, user_id: e.uid, action: 'check_in', success: true, reason: null, lat: e.lat, lng: e.lng, distance_m: dist(), face_distance: e.face, created_at: e.inAt },
      { company_id: cid, user_id: e.uid, action: 'check_out', success: true, reason: null, lat: e.lat, lng: e.lng, distance_m: dist(), face_distance: Math.min(e.face + 0.02, 0.44), created_at: e.outAt },
    );
  }
  await insertMany('breaks', breakRows, { company_id: 'int', user_id: 'int', attendance_id: 'int', type: 'text', started_at: 'timestamp', ended_at: 'timestamp', minutes: 'int', source: 'text' });
  await insertMany('attendance_attempts', attempts, {
    company_id: 'int', user_id: 'int', action: 'text', success: 'bool', reason: 'text', lat: 'float8', lng: 'float8', distance_m: 'float8', face_distance: 'float8', created_at: 'timestamp',
  });

  // A forgotten punch-out waiting for HR: Ishaan's last working day before yesterday has no check-out.
  const forgot = nthWorking(today, 2, -1);
  const fid = attId[`${users.CL010}|${forgot}`];
  if (fid) {
    await db.run("UPDATE attendance SET check_out = NULL, out_lat = NULL, out_lng = NULL, work_minutes = 0 WHERE id = ?", [fid]);
    await db.run("DELETE FROM attendance_attempts WHERE user_id = ? AND action = 'check_out' AND created_at::date = ?", [users.CL010, forgot]);
    await db.run(
      `INSERT INTO attendance_corrections (company_id, user_id, date, check_out, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [cid, users.CL010, forgot, at(forgot, 18 * 60 + 47), 'Forgot to punch out — left at 6:47 pm after the design review', `${addDays(forgot, 1)} 09:52:00`]
    );
  }

  // 7. Payroll for the last two months, worked out exactly as "Generate payroll" does, then published.
  const demoUser = { company_id: cid, timezone: tz };
  for (const month of [m2, m1]) {
    const summary = await monthlySummary(cid, month);
    summary.rows = summary.rows.filter((r) => Number(r.salary) > 0);
    const soFar = await taxSoFar(cid, month);
    const generatedAt = `${addDays(lastDay(month), 1)} 10:14:00`;
    const publishedAt = `${addDays(lastDay(month), 1)} 16:32:00`;
    const { id: runId } = await db.get(
      `INSERT INTO payroll_runs (company_id, month, status, working_days, currency, generated_by, generated_at, published_by, published_at)
       VALUES (?, ?, 'published', ?, ?, ?, ?, ?, ?) RETURNING id`,
      [cid, month, summary.workingDays, settings.currency, managerId, generatedAt, managerId, publishedAt]
    );
    for (const row of summary.rows) {
      const balance = (await leaveBalance(demoUser, row.id, Number(month.slice(0, 4)), { settings, until: lastDay(month) }))
        .map((x) => ({ type: x.type, remaining: x.remaining }));
      const adj = row.emp_code === 'CL009' && month === m1 ? { bonus: 5000, adjustment_note: 'Sales target bonus' } : {};
      const base = computePayslip(row, summary.workingDays, settings, adj);
      const tds = tdsFor({ month, settings, soFar: soFar[row.id], thisMonth: base.gross + base.bonus, monthlySalary: Number(row.salary) || 0, hasPan: Boolean(row.pan) });
      const slip = computePayslip(row, summary.workingDays, settings, adj, { tds, leaveBalance: balance });
      const cols = ['company_id', 'run_id', 'user_id', 'emp_code', 'name', 'department', 'designation', ...PAYSLIP_COLS, 'emailed_at', 'email_error'];
      const vals = [cid, runId, row.id, row.emp_code, row.name, row.department, row.designation, ...PAYSLIP_COLS.map((c) => slip[c]),
        publishedAt, null];
      await db.run(`INSERT INTO payslips (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, vals);
    }
  }
  // Employees have opened most of last month's payslips.
  await db.run(
    `UPDATE payslips s SET viewed_at = r.published_at + interval '3 hours' FROM payroll_runs r
     WHERE r.id = s.run_id AND s.company_id = ? AND (s.id % 4 <> 0 OR r.month <> ?)`, [cid, m1]
  );

  // 8. Tasks with time logged on recent working days.
  const taskTime = [];
  for (const [i, [code, title, priority, status, due, estimate]] of TASKS.entries()) {
    const r = seeded(`task-${i}`);
    const created = nthWorking(today, 6 + Math.floor(r() * 8), -1);
    const done = status === 'done' ? nthWorking(today, 1 + Math.floor(r() * 3), -1) : null;
    const { id } = await db.get(
      `INSERT INTO tasks (company_id, title, details, assignee_id, created_by, priority, status, due_date, estimate_minutes, completed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [cid, title, null, users[code], ['CL007', 'CL008', 'CL012'].includes(code) ? users.CL003 : managerId, priority, status,
        addDays(today, due), estimate, done ? `${done} 17:2${i % 10}:00` : null, `${created} 10:3${i % 10}:00`]
    );
    if (status === 'todo') continue;
    let left = Math.round(estimate * (status === 'done' ? 0.9 + r() * 0.3 : 0.3 + r() * 0.4)) * 60;
    for (let d = nthWorking(today, 1, -1); left > 0 && d >= created; d = addDays(d, -1)) {
      if (!isWorking(d) || !attId[`${users[code]}|${d}`]) continue;
      const s = Math.min(left, (60 + Math.floor(r() * 150)) * 60);
      taskTime.push({ task_id: id, user_id: users[code], date: d, seconds: s });
      left -= s;
    }
  }
  await insertMany('task_time', taskTime, { task_id: 'int', user_id: 'int', date: 'date', seconds: 'int' });

  // 9. Notice board, notifications and activity history.
  await insertMany('announcements', [
    { company_id: cid, title: 'Town hall this Friday at 4 pm', body: 'Q4 results, the 2027 roadmap and a few shout-outs. Snacks in the cafeteria after.', created_by: managerId, expires_on: addDays(today, 5), created_at: `${addDays(today, -1)} 11:02:00` },
    { company_id: cid, title: 'New health insurance partner from January', body: 'Cards will be emailed by HR next week. Family members can be added until 31 December.', created_by: managerId, expires_on: addDays(today, 20), created_at: `${addDays(today, -4)} 15:40:00` },
  ], { company_id: 'int', title: 'text', body: 'text', created_by: 'int', expires_on: 'date', created_at: 'timestamp' });

  const pending = leaves.filter((l) => l.status === 'pending');
  await insertMany('events', [
    ...pending.map((l) => ({ company_id: cid, type: 'leave.requested', audience: 'managers', user_id: l.user_id, actor_id: l.user_id, notify: true,
      title: `${byId[l.user_id][1]} requested ${l.type} leave`, body: `${l.days} day${l.days === 1 ? '' : 's'} from ${l.start_date}`, data: { userId: l.user_id }, created_at: l.created_at })),
    ...(fid ? [{ company_id: cid, type: 'attendance.correction', audience: 'managers', user_id: users.CL010, actor_id: users.CL010, notify: true,
      title: 'Ishaan Gupta asked to fix attendance', body: `Missing check-out on ${forgot}`, data: { userId: users.CL010 }, created_at: `${addDays(forgot, 1)} 09:52:00` }] : []),
  ], { company_id: 'int', type: 'text', audience: 'text', user_id: 'int', actor_id: 'int', notify: 'bool', title: 'text', body: 'text', data: 'jsonb', created_at: 'timestamp' });

  const admin = users.CL001;
  const history = [
    [admin, 'Admin User', users.CL012, 'Zoya Sheikh', 'employee', 'added employee', null, addDays(today, -22)],
    [managerId, 'Riya Shah', users.CL005, 'Dev Patel', 'employee', 'changed salary', { salary: [46000, 50000] }, `${m2}-03`],
    [managerId, 'Riya Shah', users.CL006, 'Neha Joshi', 'leave', 'approved leave', { type: [null, 'earned'], days: [null, 3] }, leaves[1].reviewed_at.slice(0, 10)],
    [managerId, 'Riya Shah', users.CL008, 'Ananya Rao', 'leave', 'rejected leave', { type: [null, 'casual'] }, leaves[5].reviewed_at.slice(0, 10)],
    [managerId, 'Riya Shah', null, null, 'payroll', `published payroll for ${new Date(`${m2}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`, null, addDays(lastDay(m2), 1)],
    [managerId, 'Riya Shah', null, null, 'payroll', `published payroll for ${new Date(`${m1}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`, null, addDays(lastDay(m1), 1)],
    [admin, 'Admin User', null, null, 'settings', 'changed attendance policy', { saturdays_off: ['', '2,4'] }, `${m2}-02`],
    [admin, 'Admin User', null, null, 'org', 'added office zone Prahlad Nagar Branch', null, `${m2}-02`],
    [managerId, 'Riya Shah', users.CL009, 'Rohit Verma', 'payroll', 'added a bonus', { bonus: [0, 5000] }, addDays(lastDay(m1), 1)],
  ].filter((h) => h[7] <= today).map(([actor, actorName, target, targetName, area, action, changes, date]) => ({
    company_id: cid, actor_id: actor, actor_name: actorName, target_user_id: target, target_name: targetName, area, action,
    changes, created_at: `${date} ${pad(10 + (action.length % 7))}:${pad((action.length * 7) % 60)}:00`,
  }));
  await insertMany('audit_log', history, {
    company_id: 'int', actor_id: 'int', actor_name: 'text', target_user_id: 'int', target_name: 'text', area: 'text', action: 'text', changes: 'jsonb', created_at: 'timestamp',
  });

  return { company: cid, people: PEOPLE.length, attendance: attendance.length, payroll: [m2, m1], tasks: TASKS.length, ms: Date.now() - started };
}
