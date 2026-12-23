import { useEffect, useRef, useState } from 'react';
import { api, API_BASE } from '../api.js';
import { Link } from 'react-router-dom';
import { useApp } from '../context.jsx';
import Icon from '../components/Icon.jsx';
import AuthLayout, { MorphLink } from '../components/AuthLayout.jsx';
import { Field } from '../components/ui.jsx';
import PasswordInput from '../components/PasswordInput.jsx';
import { playWelcome } from '../components/welcomeScreen.js';
import { isNativeApp } from '../native.js';

const DEMO = [
  { label: 'Admin', email: 'admin@crewline.io', password: 'admin123' },
  { label: 'HR', email: 'hr@crewline.io', password: 'hr1234' },
  { label: 'Employee', email: 'arjun@crewline.io', password: 'employee123' },
];

const FEATURES = [
  { icon: 'face', title: 'Face recognition', text: 'Contactless punch-in with on-device recognition and a random gesture check against photos and videos.' },
  { icon: 'map', title: 'Geofencing', text: 'Attendance only counts inside your office perimeter.' },
  { icon: 'chart', title: 'Payroll ready', text: 'Monthly attendance, leave and payable-days reports.' },
];

/** Google's "G" mark, as its sign-in button guidelines ask. */
export function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** Reads (and clears) what the Google sign-in left in the page address: #g=<ticket> or #g_error=<message>. */
function takeGoogleResult() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const ticket = params.get('g');
  const error = params.get('g_error');
  if (ticket || error) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return { ticket, error };
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const replay = (el, cls) => { if (!el) return; el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

/** The sign-in button: ripples when pressed, shrinks into a spinner while signing in and turns into a green tick. */
function GoButton({ goRef, phase, disabled, icon, children }) {
  const ripple = (e) => {
    const el = goRef.current;
    if (!el || phase !== 'idle' || reducedMotion()) return;
    const r = el.getBoundingClientRect(), s = document.createElement('span');
    s.className = 'go-ripple';
    s.style.left = `${e.clientX - r.left}px`;
    s.style.top = `${e.clientY - r.top}px`;
    el.appendChild(s);
    setTimeout(() => s.remove(), 650);
  };
  return (
    <button ref={goRef} onPointerDown={ripple} disabled={phase === 'idle' && disabled} aria-busy={phase !== 'idle'}
      className={`btn btn-primary btn-lg btn-block go${phase !== 'idle' ? ' load' : ''}${phase === 'ok' ? ' ok' : ''}`}>
      <span className="go-label"><Icon name={icon} /> {children}</span>
      <svg className="go-ic" viewBox="0 0 40 40" aria-hidden="true"><circle className="go-ring" cx="20" cy="20" r="16" /><path className="go-tick" d="M12.5 20.5l5 5 10-11" /></svg>
    </button>
  );
}

export default function Login() {
  const { login, verifyCode, finishGoogle, setSignInIntro } = useApp();
  const [phase, setPhase] = useState('idle'); // the sign-in button: idle, load (spinner) or ok (tick)
  const [wince, setWince] = useState(0);
  const [bad, setBad] = useState(false);
  const cardRef = useRef(null);
  const goRef = useRef(null);

  /** The button shrinks into a spinner. */
  const startLoading = () => {
    const el = goRef.current;
    if (el && !reducedMotion()) {
      el.style.width = `${el.offsetWidth}px`;
      void el.offsetWidth;
      el.style.width = '54px';
    }
    setPhase('load');
  };
  /** Back to a full-width button. */
  const stopLoading = () => {
    const el = goRef.current;
    if (el?.style.width) {
      el.style.width = `${el.parentElement.clientWidth}px`;
      setTimeout(() => { if (goRef.current) goRef.current.style.width = ''; }, 520);
    }
    setPhase('idle');
  };
  /** Wrong password or code: the card shakes, the eye winces and the error slides in. */
  const fail = (err) => {
    setError(err.message);
    stopLoading();
    setBad(true);
    setWince((w) => w + 1);
    if (!reducedMotion()) replay(cardRef.current, 'shake');
  };

  // Once signed in: the button turns into a green tick, then a calm "Welcome back" screen leads into the app.
  useEffect(() => {
    setSignInIntro(async (user) => {
      if (reducedMotion() || !cardRef.current) return false;
      setPhase('ok');
      await wait(800);
      await playWelcome(user);
      return true;
    });
    return () => setSignInIntro(null);
  }, [setSignInIntro]);
  const [google, setGoogle] = useState(false);
  const [step, setStep] = useState(null); // { ticket, method, email } once a second step is needed
  const [backup, setBackup] = useState(false); // app users: typing a backup code instead
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const { ticket, error: googleError } = takeGoogleResult();
    if (googleError) setError(googleError);
    if (ticket) {
      setBusy(true);
      startLoading();
      finishGoogle(ticket).then((next) => { if (next) { stopLoading(); setStep(next); setBusy(false); } })
        .catch((err) => { fail(err); setBusy(false); });
    }
    // Google refuses sign-in inside apps' built-in browsers, so the phone app signs in with email and password.
    if (!isNativeApp()) api.get('/auth/providers').then((p) => setGoogle(Boolean(p.google))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const googleUrl = `${API_BASE}/auth/google/start?ret=${encodeURIComponent(window.location.origin)}`;

  /** Demo buttons sign straight in. */
  const tryDemo = async (d) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setBad(false);
    startLoading();
    try {
      await login(d.email, d.password);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setBad(false);
    startLoading();
    try {
      if (step) {
        await verifyCode(step.ticket, code, remember);
      } else {
        const next = await login(email, password);
        if (next) { stopLoading(); setStep(next); }
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Your people," accent="verified in a glance." lead="Attendance, leave and payroll in one soft, calm workspace, secured by face recognition and geofencing." points={FEATURES}>
        <div ref={cardRef} className="card auth-card" style={{ padding: 32 }}>
          <h2 style={{ fontSize: 24 }}>Welcome back</h2>
          <p className="muted" style={{ marginTop: 4 }}>Sign in to your workspace</p>
          {step ? (
            <form className="stack" style={{ marginTop: 22 }} onSubmit={submit}>
              <p className="small" style={{ margin: 0 }}>
                {step.method !== 'app' ? <>We emailed a 6-digit code to <b>{step.email}</b>. It works for 10 minutes.</>
                  : backup ? 'Enter one of the backup codes you saved when you set up two-step sign-in. Each works once.'
                    : 'Open your authenticator app and enter the 6-digit code for Crewline.'}
              </p>
              <Field label={backup ? 'Backup code' : 'Sign-in code'}>
                {backup ? (
                  <input className="input" autoComplete="one-time-code" maxLength={9} autoFocus placeholder="xxxx-xxxx" spellCheck={false}
                    value={code} onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} style={{ letterSpacing: 4, fontSize: 20, textAlign: 'center' }} required />
                ) : (
                  <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus
                    value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} style={{ letterSpacing: 6, fontSize: 20, textAlign: 'center' }} required />
                )}
              </Field>
              <label className="row small" style={{ gap: 8 }}>
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Don't ask again on this device for 30 days
              </label>
              {error && <div key={error} className="badge badge-bad auth-error" role="alert" style={{ textTransform: 'none' }}>{error}</div>}
              <GoButton goRef={goRef} phase={phase} icon="shield" disabled={busy || code.replace(/-/g, '').length !== (backup ? 8 : 6)}>
                Verify and sign in
              </GoButton>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                {step.method === 'app' ? (
                  <button type="button" className="link-btn small" onClick={() => { setBackup((b) => !b); setCode(''); setError(''); }}>
                    {backup ? 'Use the app code' : 'Lost your phone? Use a backup code'}
                  </button>
                ) : (
                  <button type="button" className="link-btn small" onClick={() => api.post('/auth/login/resend', { ticket: step.ticket })
                    .then(() => setError('A new code is on its way.')).catch((err) => setError(err.message))}>Send a new code</button>
                )}
                <button type="button" className="link-btn muted small" onClick={() => { setStep(null); setCode(''); setError(''); setBackup(false); }}>Back</button>
              </div>
            </form>
          ) : (
          <>
            {google && (
              <>
                <a className={`btn btn-block btn-google${busy ? ' disabled' : ''}`} href={googleUrl} aria-disabled={busy} style={{ marginTop: 22 }}>
                  <GoogleMark /> Continue with Google
                </a>
                <div className="or-line small muted">or sign in with work email</div>
              </>
            )}
            <form className="stack" style={{ marginTop: google ? 0 : 22 }} onSubmit={submit}>
              <Field label="Work email">
                <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => { setEmail(e.target.value); setBad(false); }} required />
              </Field>
              <Field label="Password">
                <PasswordInput autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); setBad(false); }} wince={wince} bad={bad} required />
              </Field>
              {error && <div key={error} className="badge badge-bad auth-error" role="alert" style={{ textTransform: 'none' }}>{error}</div>}
              <GoButton goRef={goRef} phase={phase} icon="login" disabled={busy}>Sign in</GoButton>
            </form>
          </>
          )}
          <div className="auth-register">
            <MorphLink to="/join" className="auth-tile">
              <span className="small muted">Joining a team?</span>
              <b>Sign up <Icon name="arrow" size={14} /></b>
            </MorphLink>
            <MorphLink to="/register" className="auth-tile">
              <span className="small muted">New company?</span>
              <b>Register it <Icon name="arrow" size={14} /></b>
            </MorphLink>
          </div>
          <div className="auth-demo">
            <div className="small muted">Try the demo company</div>
            <div className="auth-demo-chips">
              {DEMO.map((d) => (
                <button key={d.email} type="button" className="chip" title={d.email} disabled={busy}
                  onClick={() => { setEmail(d.email); setPassword(d.password); setStep(null); tryDemo(d); }}>
                  {d.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="auth-legal small muted">
          <Link to="/privacy">Privacy Policy</Link>
          <span aria-hidden="true">·</span>
          <Link to="/terms">Terms of Service</Link>
        </div>
    </AuthLayout>
  );
}
