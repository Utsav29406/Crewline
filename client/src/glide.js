/**
 * One highlight that glides to the pressed button, for every button group in the app: the sidebar menu, the phone
 * tab bar and all in-page tabs. The highlight is the group's ::before (styles.css), placed with CSS variables, so
 * React's own elements are never touched. A new group, or a size change, places it without moving; a new active
 * button in the same group makes it glide there.
 */
const GROUPS = [
  ['.sidebar', '.nav-link.active'],
  ['.tabbar', '.tab-item.active'],
  ['.tabs', '.tab.active'],
];

export function startGlide() {
  if (typeof window === 'undefined' || !window.ResizeObserver) return;
  const last = new WeakMap(); // group → the button the highlight sits under
  const spots = new WeakMap(); // group → where it was last placed
  const watched = new Set();
  let queued = false;

  const sizes = new ResizeObserver(() => schedule());
  const watch = (el) => { if (!watched.has(el)) { watched.add(el); sizes.observe(el); } };

  function place(group, active) {
    const g = group.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (!a.width || !g.width) return; // not shown (the phone tab bar on a computer)
    const x = a.left - g.left - group.clientLeft + group.scrollLeft;
    const y = a.top - g.top - group.clientTop + group.scrollTop;
    const key = `${x},${y},${a.width},${a.height}`;
    const prev = last.get(group);
    if (prev === active && spots.get(group) === key) return;
    const s = group.style;
    s.setProperty('--glide-x', `${x}px`);
    s.setProperty('--glide-y', `${y}px`);
    s.setProperty('--glide-w', `${a.width}px`);
    s.setProperty('--glide-h', `${a.height}px`);
    spots.set(group, key);
    if (prev && prev !== active && prev.isConnected) group.dataset.glide = 'on';
    else {
      group.dataset.glide = 'jump';
      requestAnimationFrame(() => requestAnimationFrame(() => { if (group.dataset.glide === 'jump') group.dataset.glide = 'on'; }));
    }
    last.set(group, active);
  }

  function update() {
    queued = false;
    for (const [sel, activeSel] of GROUPS) {
      for (const group of document.querySelectorAll(sel)) {
        const all = group.querySelectorAll(activeSel);
        const active = all[all.length - 1]; // tab bar: "More" (last) wins while the menu is open
        if (!active) {
          delete group.dataset.glide;
          last.delete(group);
          continue;
        }
        watch(group);
        watch(active);
        place(group, active);
      }
    }
    for (const el of watched) if (!el.isConnected) { sizes.unobserve(el); watched.delete(el); }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  }

  new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', schedule);
  schedule();
}
