import { useEffect, useRef, useState } from 'react';

const SCRAMBLE = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789#$%&@';
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Restarts a one-off CSS animation class on an element. */
const replay = (el, cls) => {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
};

/**
 * A password box with an animated show/hide eye: the eye springs open and the letters flip in one by one; while
 * shown it follows the pointer, looks along the text as you type and blinks now and then. Bump `wince` (a counter)
 * after a wrong password to make the eye flinch; `bad` outlines the box in red. Other props go to the <input>.
 */
export default function PasswordInput({ value, onChange, wince = 0, bad = false, ...rest }) {
  const [shown, setShown] = useState(false);
  const [type, setType] = useState('password');
  const [masking, setMasking] = useState(false);
  const input = useRef(null);
  const overlay = useRef(null);
  const eye = useRef(null);
  const pupil = useRef(null);
  const animating = useRef(false);
  const typingUntil = useRef(0);
  const timers = useRef([]);

  const later = (fn, ms) => timers.current.push(setTimeout(fn, ms));
  const look = (dx, dy) => { if (pupil.current) pupil.current.style.transform = `translate(${dx}px, ${dy}px)`; };

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // A wrong password: the eye flinches.
  useEffect(() => {
    if (!wince) return;
    replay(eye.current, 'wince');
    const t = setTimeout(() => eye.current?.classList.remove('wince'), 550);
    return () => clearTimeout(t);
  }, [wince]);

  // While shown: follow the pointer, and blink every few seconds.
  useEffect(() => {
    if (!shown) return undefined;
    const onMove = (e) => {
      if (Date.now() < typingUntil.current || !eye.current) return;
      const r = eye.current.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy) || 1, m = Math.min(2.6, d / 26);
      look((dx / d) * m, (dy / d) * m * 0.65);
    };
    let blinkTimer;
    const blink = () => {
      blinkTimer = setTimeout(() => {
        if (!animating.current) {
          replay(eye.current, 'blink');
          setTimeout(() => eye.current?.classList.remove('blink'), 220);
        }
        blink();
      }, 2600 + Math.random() * 2600);
    };
    document.addEventListener('pointermove', onMove);
    blink();
    return () => { document.removeEventListener('pointermove', onMove); clearTimeout(blinkTimer); };
  }, [shown]);

  const lookAtCaret = () => {
    if (!shown || !input.current) return;
    typingUntil.current = Date.now() + 1400;
    const len = Math.max(input.current.value.length, 1), pos = input.current.selectionStart ?? len;
    look(-2.7 + 1.9 * Math.min(1, pos / Math.max(len, 14)), 0.7);
  };

  const toggle = () => {
    if (animating.current) return;
    const show = !shown;
    setShown(show);
    replay(eye.current, 'pop');
    if (show) replay(eye.current, 'burst');
    const text = value || '';
    if (!text || reducedMotion() || !overlay.current) { setType(show ? 'text' : 'password'); return; }

    // Letters flip from dots (or back) one at a time on a layer over the box, then the box itself changes type.
    animating.current = true;
    const box = overlay.current;
    box.textContent = '';
    box.style.transform = `translateX(${-(input.current?.scrollLeft || 0)}px)`;
    const spans = [...text].map((ch) => {
      const s = document.createElement('span');
      s.textContent = show ? '•' : ch;
      if (show) s.className = 'pw-dot';
      box.appendChild(s);
      return s;
    });
    setMasking(true);
    const n = spans.length, step = Math.min(48, 480 / n);
    spans.forEach((s, i) => later(() => {
      s.className = show ? 'pw-flip' : 'pw-flip pw-dot';
      if (!show) { s.textContent = '•'; return; }
      let k = 0;
      const t = setInterval(() => {
        if (k++ < 3) s.textContent = SCRAMBLE[(Math.random() * SCRAMBLE.length) | 0];
        else { s.textContent = text[i]; clearInterval(t); }
      }, 40);
      timers.current.push(t);
    }, (show ? i : n - 1 - i) * step));
    later(() => {
      setType(show ? 'text' : 'password');
      setMasking(false);
      box.textContent = '';
      animating.current = false;
    }, (n - 1) * step + (show ? 330 : 300));
  };

  return (
    <div className={`pw-field${masking ? ' masking' : ''}${bad ? ' bad' : ''}`}>
      <input {...rest} ref={input} className="input" type={type} value={value} spellCheck={false}
        onChange={(e) => { onChange?.(e); lookAtCaret(); }} onKeyUp={lookAtCaret} />
      <span className="pw-reveal" ref={overlay} aria-hidden="true" />
      <button type="button" className="pw-eye" ref={eye} onClick={toggle} aria-pressed={shown}
        aria-label={shown ? 'Hide password' : 'Show password'} title={shown ? 'Hide password' : 'Show password'}>
        <svg className="pw-eye-ic" viewBox="0 0 24 24" aria-hidden="true">
          <g className="pw-ball">
            <path d="M2 12c2.4-4.3 5.8-6.5 10-6.5s7.6 2.2 10 6.5c-2.4 4.3-5.8 6.5-10 6.5S4.4 16.3 2 12z" />
            <g className="pw-pupil" ref={pupil}><circle cx="12" cy="12" r="3.3" /><circle className="pw-glint" cx="13.2" cy="10.8" r="1" /></g>
          </g>
          <g className="pw-lashes">
            <path d="M2.5 11.5c2.4 3.4 5.6 5 9.5 5s7.1-1.6 9.5-5" />
            <path d="M5.6 14.6 4.2 16.7M9.4 16.1l-.6 2.4M14.6 16.1l.6 2.4M18.4 14.6l1.4 2.1" />
          </g>
        </svg>
        {[0, 45, 90, 135, 180, 225, 270, 315].map((r) => <span key={r} className="pw-spark" style={{ '--r': `${r}deg` }} />)}
      </button>
    </div>
  );
}
