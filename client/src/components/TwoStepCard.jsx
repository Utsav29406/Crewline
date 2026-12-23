import { useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../context.jsx';
import Icon from './Icon.jsx';
import { Badge, Field } from './ui.jsx';
import PasswordInput from './PasswordInput.jsx';

const rememberDevice = (device) => { try { if (device) localStorage.setItem('crewline.device', device); } catch { /* private window */ } };
const groups = (key) => key.replace(/(.{4})/g, '$1 ').trim();

function CodeInput({ value, onChange, label = 'Code from the app' }) {
  return (
    <Field label={label}>
      <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} style={{ letterSpacing: 6, fontSize: 18, textAlign: 'center', maxWidth: 220 }} />
    </Field>
  );
}

/** The backup codes, shown once: copy them, then confirm. */
function BackupCodes({ codes, onDone }) {
  const { toast } = useApp();
  const copy = () => navigator.clipboard?.writeText(codes.join('\n')).then(() => toast('Backup codes copied'), () => toast('Select the codes and copy them', 'error'));
  return (
    <div className="stack">
      <p className="small" style={{ margin: 0 }}>
        <b>Save these backup codes</b> somewhere safe (a password manager or on paper). If you lose your phone, each one signs you in once.
        They won't be shown again.
      </p>
      <div className="backup-codes tnum">{codes.map((c) => <code key={c}>{c}</code>)}</div>
      <div className="row wrap" style={{ gap: 10 }}>
        <button className="btn" onClick={copy}><Icon name="file" size={16} /> Copy codes</button>
        <button className="btn btn-primary" onClick={onDone}><Icon name="check" size={16} /> I've saved them</button>
      </div>
    </div>
  );
}

/**
 * Two-step sign-in in Profile (and on the setup screen when the company requires it): an authenticator app with
 * backup codes, or a code emailed at each sign-in on a new device.
 */
export default function TwoStepCard({ required = false }) {
  const { user, refreshUser, toast } = useApp();
  // null | 'app' (scan + confirm) | 'codes' (show backup codes) | 'email' (code sent) | 'off' | 'renew'
  const [stage, setStage] = useState(null);
  const [setup, setSetup] = useState(null); // { secret, setup, qr }
  const [codes, setCodes] = useState([]);
  const [value, setValue] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [busy, setBusy] = useState(false);
  const usesApp = user.two_step && user.two_step_method === 'app';

  const run = async (fn) => {
    setBusy(true);
    try { await fn(); } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  const reset = (next = null) => { setStage(next); setValue(''); };

  const startApp = () => run(async () => {
    const r = await api.post('/auth/two-step/app/start', {});
    const { default: QRCode } = await import('qrcode');
    const qr = await QRCode.toDataURL(r.uri, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
    setSetup({ ...r, qr });
    reset('app');
  });
  const enableApp = () => run(async () => {
    const r = await api.post('/auth/two-step/app/enable', { setup: setup.setup, code: value });
    rememberDevice(r.device);
    setCodes(r.codes);
    setSetup(null);
    reset('codes');
  });
  const startEmail = () => run(async () => {
    const r = await api.post('/auth/two-step/start', {});
    setSentTo(r.email);
    reset('email');
  });
  const enableEmail = () => run(async () => {
    const r = await api.post('/auth/two-step/enable', { code: value });
    rememberDevice(r.device);
    toast('Two-step sign-in is on');
    reset();
    refreshUser();
  });
  const renewCodes = () => run(async () => {
    const r = await api.post('/auth/two-step/backup-codes', { code: value });
    setCodes(r.codes);
    reset('codes');
  });
  const disable = () => run(async () => {
    const byCode = usesApp && /^\d{6}$/.test(value);
    await api.post('/auth/two-step/disable', byCode ? { code: value } : { password: value });
    toast('Two-step sign-in is off');
    reset();
    refreshUser();
  });
  const finishCodes = () => {
    setCodes([]);
    reset();
    toast('Two-step sign-in is on');
    refreshUser();
  };

  const status = !user.two_step ? 'Off' : usesApp ? 'Authenticator app' : 'Email code';
  return (
    <div className="card stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Two-step sign-in</h2>
        <Badge tone={user.two_step ? 'good' : required ? 'warn' : 'muted'}>{status}</Badge>
      </div>

      {stage === 'codes' ? (
        <BackupCodes codes={codes} onDone={finishCodes} />
      ) : stage === 'app' && setup ? (
        <>
          <ol className="small" style={{ margin: 0, paddingLeft: 20 }}>
            <li>In Google Authenticator, Microsoft Authenticator or a similar app, add an account and scan this code.</li>
            <li>Type the 6-digit code the app shows.</li>
          </ol>
          <div className="row wrap" style={{ gap: 18, alignItems: 'center' }}>
            <img className="qr" src={setup.qr} alt="QR code to add Crewline to your authenticator app" width={180} height={180} />
            <div className="stack" style={{ gap: 6, minWidth: 0 }}>
              <span className="small muted">Can't scan? Enter this key instead:</span>
              <code className="setup-key">{groups(setup.secret)}</code>
            </div>
          </div>
          <CodeInput value={value} onChange={setValue} />
          <div className="row wrap" style={{ gap: 10 }}>
            <button className="btn btn-primary" disabled={busy || value.length !== 6} onClick={enableApp}>{busy ? <span className="spin" /> : <Icon name="shield" />} Turn on</button>
            <button className="btn" onClick={() => { setSetup(null); reset(); }}>Cancel</button>
          </div>
        </>
      ) : stage === 'email' ? (
        <>
          <CodeInput value={value} onChange={setValue} label={`Code sent to ${sentTo}`} />
          <div className="row wrap" style={{ gap: 10 }}>
            <button className="btn btn-primary" disabled={busy || value.length !== 6} onClick={enableEmail}>Turn on</button>
            <button className="btn" onClick={() => reset()}>Cancel</button>
          </div>
        </>
      ) : stage === 'renew' ? (
        <>
          <p className="small" style={{ margin: 0 }}>New backup codes replace the old ones, which stop working.</p>
          <CodeInput value={value} onChange={setValue} />
          <div className="row wrap" style={{ gap: 10 }}>
            <button className="btn btn-primary" disabled={busy || value.length !== 6} onClick={renewCodes}>Make new codes</button>
            <button className="btn" onClick={() => reset()}>Cancel</button>
          </div>
        </>
      ) : stage === 'off' ? (
        <>
          <Field label={usesApp ? 'Your password, or a code from the app' : 'Your password'}>
            <PasswordInput autoFocus value={value} onChange={(e) => setValue(e.target.value)} autoComplete="current-password" />
          </Field>
          <div className="row wrap" style={{ gap: 10 }}>
            <button className="btn btn-danger" disabled={busy || !value} onClick={disable}>Turn off</button>
            <button className="btn" onClick={() => reset()}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            {!user.two_step
              ? 'After your password (or Google), Crewline also asks for a code, so a stolen password alone can’t open your account. A device you trust can skip the code for 30 days.'
              : usesApp
                ? `At sign-in on a new device, enter the code from your authenticator app. ${user.backup_codes_left} backup code${user.backup_codes_left === 1 ? '' : 's'} left for when you don’t have your phone.`
                : `At sign-in on a new device, Crewline emails a 6-digit code to ${user.email}.`}
            {required && ' Your company requires it.'}
          </p>
          {!user.two_step ? (
            <div className="row wrap" style={{ gap: 10 }}>
              <button className="btn btn-primary" disabled={busy} onClick={startApp}><Icon name="shield" /> Use an authenticator app</button>
              <button className="btn" disabled={busy} onClick={startEmail}><Icon name="send" size={16} /> Email me codes instead</button>
            </div>
          ) : (
            <div className="row wrap" style={{ gap: 10 }}>
              {usesApp
                ? <button className="btn" disabled={busy} onClick={startEmail}>Switch to email codes</button>
                : <button className="btn" disabled={busy} onClick={startApp}>Switch to an authenticator app</button>}
              {usesApp && <button className="btn" onClick={() => reset('renew')}>New backup codes</button>}
              {!required && <button className="btn btn-danger" onClick={() => reset('off')}>Turn off</button>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
