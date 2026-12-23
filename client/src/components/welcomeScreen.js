// Full-screen "Welcome back" shown after signing in, in the site's own soft colours.
// It lives on <body>, outside React, so it can stay up while the sign-in page is swapped for the app.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const initialsOf = (name = '') =>
  name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';


function build(user) {
  const root = document.createElement('div');
  root.className = 'wb';
  root.setAttribute('role', 'status');
  root.innerHTML = `
    <div class="wb-box">
      <div class="wb-av">
        <svg class="wb-ring" viewBox="0 0 100 100" aria-hidden="true">
          <defs><linearGradient id="wb-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent-2)"/>
          </linearGradient></defs>
          <circle cx="50" cy="50" r="48" pathLength="100"/>
        </svg>
        <div class="wb-face"><span></span></div>
        <div class="wb-ok"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.5l4.2 4.2 8.8-9.4" pathLength="20"/></svg></div>
      </div>
      <h1></h1>
      <p></p>
    </div>`;
  const first = (user?.name || '').trim().split(/\s+/)[0];
  root.querySelector('.wb-face span').textContent = initialsOf(user?.name);
  root.querySelector('h1').textContent = first ? `Welcome back, ${first}` : 'Welcome back';
  root.querySelector('p').textContent = ['Signed in securely', user?.company_name].filter(Boolean).join(' · ');
  return root;
}

/**
 * Fades the sign-in page out and the welcome in, holds it, then hands over to the app.
 * Resolves once the app may be shown; the welcome then blurs away by itself.
 */
export async function playWelcome(user) {
  const auth = document.querySelector('.auth, .auth-solo');
  const el = build(user);
  document.body.appendChild(el);
  auth?.classList.add('auth-away');
  await wait(2700);
  // Let the app render underneath first, then blur the welcome away over it.
  setTimeout(() => {
    el.classList.add('leave');
    setTimeout(() => el.remove(), 700);
  }, 60);
}
