import db from './db.js';
import { deliver, EMAIL_RE, esc, mailer } from './mail.js';
import { amountInWords, payslipFileName, payslipPdf } from './payslipPdf.js';

/**
 * Emails each employee their own payslip when HR sends payroll: a short summary in the email, the payslip PDF
 * attached, and a link to open it in Crewline. Sending stops at a time budget (Vercel ends a request at 15 s), and whatever
 * is left is picked up by the next call, so the Payroll page keeps calling until nothing remains.
 */
const APP_URL = process.env.APP_URL || 'https://getcrewline.vercel.app';
const monthLabel = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function money(currency) {
  try {
    const f = new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 });
    return (n) => f.format(Number(n) || 0);
  } catch {
    return (n) => `${currency || ''} ${(Number(n) || 0).toLocaleString('en-IN')}`.trim();
  }
}

/**
 * A short summary: net pay up front, three totals, and the PDF attached for the full breakdown.
 * Tables and inline styles only, so it holds up in Gmail, Outlook and phone mail apps.
 */
export function payslipEmail(slip, run, company, { logoUrl = null } = {}) {
  const fmt = money(run.currency);
  const month = monthLabel(run.month);
  const first = slip.name.split(' ')[0];
  const totalEarnings = slip.gross + slip.bonus;
  const totalDeductions = slip.pf + slip.pt + (slip.tds || 0) + slip.other_deduction;
  const words = `${run.currency === 'INR' ? 'Rupees' : run.currency} ${amountInWords(slip.net, run.currency)} only`;
  const days = `${slip.payable_days} of ${slip.working_days}`;
  const link = `${APP_URL}/payslips`;
  const font = "font-family:'Segoe UI',Helvetica,Arial,sans-serif";
  const stat = (label, value, last) => `<td width="33%" style="padding:14px 12px;${last ? '' : 'border-right:1px solid #e2e8f0;'}${font}">
      <div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b">${label}</div>
      <div style="margin-top:4px;font-size:15px;font-weight:700;color:#0f172a;white-space:nowrap">${esc(value)}</div></td>`;
  const notes = [
    slip.lop > 0 ? `Includes ${esc(fmt(slip.lop))} loss of pay for unpaid or absent days.` : null,
    slip.adjustment_note ? `Note from HR: ${esc(slip.adjustment_note)}` : null,
  ].filter(Boolean);
  const preheader = `Net pay ${fmt(slip.net)} for ${month}. Your payslip PDF is attached.`;

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>Payslip for ${esc(month)}</title></head>
<body style="margin:0;padding:0;background:#eef0f5">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#eef0f5">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eef0f5" style="background:#eef0f5">
<tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:520px">
  <tr><td bgcolor="#0f172a" style="background:#0f172a;border-radius:18px 18px 0 0;padding:20px 24px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="${font}">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          ${logoUrl ? `<td style="padding-right:12px"><img src="${esc(logoUrl)}" width="40" height="40" alt="" style="display:block;width:40px;height:40px;border-radius:10px;background:#ffffff;object-fit:contain"></td>` : ''}
          <td style="${font};font-size:16px;font-weight:700;color:#ffffff">${esc(company)}</td>
        </tr></table>
      </td>
      <td align="right" style="${font}">
        <div style="font-size:11px;font-weight:700;letter-spacing:.14em;color:#94a3b8">PAYSLIP</div>
        <div style="margin-top:2px;font-size:14px;font-weight:700;color:#ffffff;white-space:nowrap">${esc(month)}</div>
      </td>
    </tr></table>
  </td></tr>
  <tr><td bgcolor="#ffffff" style="background:#ffffff;border-radius:0 0 18px 18px;padding:28px 24px 26px;${font};color:#0f172a">
    <p style="margin:0;font-size:15px;color:#475569">Hi ${esc(first)}, your salary for ${esc(month)} is ready.</p>
    <div style="margin-top:22px;font-size:11px;font-weight:700;letter-spacing:.14em;color:#4f46e5">NET PAY</div>
    <div style="margin-top:4px;font-size:38px;line-height:1.1;font-weight:800;letter-spacing:-.02em;color:#0f172a">${esc(fmt(slip.net))}</div>
    <div style="margin-top:6px;font-size:13px;color:#64748b">${esc(words)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f8fafc" style="margin-top:22px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px">
      <tr>${stat('Earnings', fmt(totalEarnings))}${stat('Deductions', fmt(totalDeductions))}${stat('Paid days', days, true)}</tr>
    </table>
    ${notes.map((n) => `<p style="margin:14px 0 0;font-size:13px;line-height:1.5;color:#64748b">${n}</p>`).join('')}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px"><tr>
      <td bgcolor="#4f46e5" style="background:#4f46e5;border-radius:10px"><a href="${esc(link)}" style="display:inline-block;padding:12px 22px;${font};font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;white-space:nowrap">View payslip</a></td>
      <td style="padding-left:14px;${font};font-size:13px;color:#64748b">Full breakdown in the attached PDF</td>
    </tr></table>
  </td></tr>
  <tr><td align="center" style="padding:16px 8px 0;${font};font-size:12px;line-height:1.5;color:#94a3b8">Confidential · ${esc(company)} · Sent with Crewline</td></tr>
  </table>
</td></tr></table></body></html>`;

  const text = [
    `${company} · Payslip for ${month}`, '',
    `Hi ${first}, your salary for ${month} is ready.`, '',
    `Net pay: ${fmt(slip.net)} (${words})`,
    `Earnings: ${fmt(totalEarnings)}`, `Deductions: ${fmt(totalDeductions)}`, `Paid days: ${days}`,
    ...(slip.lop > 0 ? ['', `Includes ${fmt(slip.lop)} loss of pay for unpaid or absent days.`] : []),
    ...(slip.adjustment_note ? ['', `Note from HR: ${slip.adjustment_note}`] : []),
    '', 'The full breakdown is in the attached PDF.', `View it in Crewline: ${link}`,
  ].join('\n');
  return { subject: `Your payslip for ${month} · ${company}`, html, text };
}

/**
 * Emails the run's payslips that haven't gone out yet (or only `slipIds`, to send again). Each batch is claimed
 * first, so two requests running at once never email the same payslip. No new batch starts after `deadline`
 * (Vercel ends a request at 15 s); the caller asks again for the rest.
 */
export async function emailPayslips(run, { slipIds = null, deadline = Date.now() + 8000 } = {}) {
  const smtp = mailer();
  if (!smtp) return { emailed: 0, failed: 0, remaining: 0, noSmtp: true };
  const companyRow = await db.get('SELECT name, logo, logo_version FROM companies WHERE id = ?', [run.company_id]);
  const company = companyRow.name;
  // A link, not the image itself: mail apps block images embedded in the email.
  const logoUrl = companyRow.logo ? `${APP_URL}/api/companies/${run.company_id}/logo?v=${companyRow.logo_version}` : null;
  const SLIP_SQL = 'SELECT s.*, u.email FROM payslips s JOIN users u ON u.id = s.user_id WHERE s.id = ANY(?::int[]) ORDER BY s.name';
  // Not yet emailed, not failed, and not being emailed by another request (a claim older than 2 minutes was lost).
  const WAITING = `s.run_id = ? AND s.user_id IS NOT NULL AND s.emailed_at IS NULL AND s.email_error IS NULL
    AND (s.email_claimed_at IS NULL OR s.email_claimed_at < now() - interval '2 minutes')`;
  const claim = async () => (await db.all(
    `UPDATE payslips SET email_claimed_at = now() WHERE id IN (
       SELECT s.id FROM payslips s WHERE ${WAITING} ORDER BY s.name LIMIT 4 FOR UPDATE SKIP LOCKED) RETURNING id`,
    [run.id]
  )).map((r) => r.id);

  const send = async (s) => {
    try {
      if (!EMAIL_RE.test(s.email || '')) throw new Error('No valid email address');
      const { subject, html, text } = payslipEmail(s, run, company, { logoUrl });
      const slip = { ...s, month: run.month, currency: run.currency, published_at: run.published_at };
      const pdf = await payslipPdf(slip, companyRow);
      await deliver(smtp, { to: s.email, subject, text, html, attachments: [{ filename: payslipFileName(slip), content: pdf, contentType: 'application/pdf' }] });
      await db.run('UPDATE payslips SET emailed_at = now(), email_error = NULL, email_claimed_at = NULL WHERE id = ?', [s.id]);
      return true;
    } catch (err) {
      console.error('payslip email failed', s.id, err.message);
      await db.run('UPDATE payslips SET email_error = ?, email_claimed_at = NULL WHERE id = ?', [String(err.message).slice(0, 200), s.id]);
      return false;
    }
  };

  let emailed = 0, failed = 0;
  const tally = (ok) => (ok ? emailed++ : failed++);
  if (slipIds) {
    const rows = await db.all(SLIP_SQL.replace('WHERE', 'WHERE s.run_id = ? AND'), [run.id, slipIds]);
    for (const s of rows) tally(await send(s));
    return { emailed, failed, remaining: 0 };
  }
  while (Date.now() < deadline) {
    const ids = await claim();
    if (!ids.length) break;
    const rows = await db.all(SLIP_SQL, [ids]);
    (await Promise.all(rows.map(send))).forEach(tally);
  }
  const { n } = await db.get(`SELECT COUNT(*)::int AS n FROM payslips s WHERE ${WAITING}`, [run.id]);
  return { emailed, failed, remaining: n };
}
