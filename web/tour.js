// Geführte Tour: Ein Spotlight wandert per Feder von Element zu Element,
// daneben eine kurze Erklärung. Unterbrechbar: "Weiter" mitten in der Bewegung
// startet die nächste Bewegung ab der aktuell sichtbaren Position.
import { Spring } from './spring.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const lerp = (a, b, t) => a + (b - a) * t;
const visible = (el) => !!el && !el.hidden && el.getClientRects().length > 0;

export function startTour(steps, { onDone } = {}) {
  const root = $('tour');
  const hole = $('tour-hole');
  const bubble = $('tour-bubble');
  const list = steps.filter((s) => !s.target || visible(document.querySelector(s.target)));
  if (!list.length) return onDone?.();

  let i = 0;
  let cur = null;    // aktuell sichtbares Rechteck
  let from = null;
  let to = null;

  const paint = (r) => {
    cur = r;
    hole.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
    hole.style.width = `${Math.max(r.w, 0)}px`;
    hole.style.height = `${Math.max(r.h, 0)}px`;
    hole.style.borderRadius = `${Math.max(r.r, 0)}px`;
  };

  const spring = new Spring({
    value: 1, damping: 1, response: 0.42, precision: 0.0005,
    onUpdate: (p) => from && to && paint({
      x: lerp(from.x, to.x, p), y: lerp(from.y, to.y, p),
      w: lerp(from.w, to.w, p), h: lerp(from.h, to.h, p), r: lerp(from.r, to.r, p),
    }),
  });

  function rectFor(step) {
    const el = step.target && document.querySelector(step.target);
    if (!el) return { x: innerWidth / 2, y: innerHeight / 2, w: 0, h: 0, r: 0 };
    const b = el.getBoundingClientRect();
    const pad = step.pad ?? 8;
    const h = b.height + pad * 2;
    return { x: b.left - pad, y: b.top - pad, w: b.width + pad * 2, h, r: step.round ? h / 2 : (step.radius ?? Math.min(26, h / 2)) };
  }

  function placeBubble(r, step) {
    const bw = Math.min(340, innerWidth - 32);
    bubble.style.width = `${bw}px`;
    const bh = bubble.offsetHeight;
    const safeTop = 16 + (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-t-px')) || 0);
    let top;
    if (!step.target) {
      top = innerHeight / 2 - bh / 2;
    } else {
      const below = r.y + r.h + 14;
      const above = r.y - 14 - bh;
      top = below + bh <= innerHeight - 24 ? below : Math.max(safeTop, above);
    }
    const left = clamp(step.target ? r.x + r.w / 2 - bw / 2 : innerWidth / 2 - bw / 2, 16, innerWidth - bw - 16);
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
  }

  function show(idx) {
    const step = list[idx];
    step.before?.();
    const el = step.target && document.querySelector(step.target);
    if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' });

    $('tour-title').textContent = step.title;
    $('tour-text').textContent = step.text;
    $('tour-count').textContent = `${idx + 1} von ${list.length}`;
    $('tour-next').textContent = idx === list.length - 1 ? 'Los geht’s' : 'Weiter';
    $('tour-skip').hidden = idx === list.length - 1;

    requestAnimationFrame(() => {
      to = rectFor(step);
      from = cur || { x: to.x + to.w / 2, y: to.y + to.h / 2, w: 0, h: 0, r: 0 };
      bubble.classList.remove('in');
      placeBubble(to, step);
      void bubble.offsetWidth;   // Einblenden neu starten
      bubble.classList.add('in');
      spring.set(0);
      spring.to(1);
    });
  }

  const next = () => (i < list.length - 1 ? show(++i) : finish());
  const onKey = (e) => {
    if (e.key === 'Escape') finish();
    else if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); next(); }
  };
  const onResize = () => {
    to = rectFor(list[i]);
    spring.stop();
    paint(to);
    placeBubble(to, list[i]);
  };

  function finish() {
    spring.stop();
    root.hidden = true;
    bubble.classList.remove('in');
    cur = null;
    $('tour-next').removeEventListener('click', next);
    $('tour-skip').removeEventListener('click', finish);
    hole.removeEventListener('click', next);
    document.removeEventListener('keydown', onKey);
    removeEventListener('resize', onResize);
    onDone?.();
  }

  $('tour-next').addEventListener('click', next);
  $('tour-skip').addEventListener('click', finish);
  hole.addEventListener('click', next);
  document.addEventListener('keydown', onKey);
  addEventListener('resize', onResize);

  root.hidden = false;
  show(0);
  $('tour-next').focus({ preventScroll: true });
}
