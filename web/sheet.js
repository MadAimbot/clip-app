// Ziehbare Bottom Sheets im iOS-Stil:
// 1:1-Tracking, Rubber-Banding nach oben, Momentum-Projektion beim Loslassen,
// Feder-Animation ab der aktuellen Position, App weicht im Hintergrund nach hinten.
import { Spring, rubberband, project, VelocityTracker } from './spring.js';

const root = document.documentElement;
const scrim = document.getElementById('scrim');
const live = new Set();   // alle Sheets, die gerade (teilweise) sichtbar sind
const stack = [];         // geöffnete Sheets, oberstes zuletzt

function applyDepth() {
  let depth = 0;
  for (const s of live) depth = Math.max(depth, s.progress);
  root.style.setProperty('--depth', depth.toFixed(4));
  scrim.style.opacity = String(depth);
  scrim.style.pointerEvents = stack.length ? 'auto' : 'none';
}

scrim.addEventListener('click', () => stack[stack.length - 1]?.close());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') stack[stack.length - 1]?.close();
});

export class Sheet {
  constructor(el, { onClose } = {}) {
    this.el = el;
    this.onCloseCb = onClose;
    this.body = el.querySelector('.sheet-body');
    this.height = 0;
    this.y = 0;
    this.progress = 0;
    this.isOpen = false;
    this.spring = new Spring({
      damping: 1,
      response: 0.38,
      onUpdate: (y) => this.render(y),
      onRest: (y) => {
        if (!this.isOpen && y >= this.height) {
          this.el.hidden = true;
          live.delete(this);
          applyDepth();
        }
      },
    });
    this.bindDrag();
  }

  measure() {
    this.height = this.el.getBoundingClientRect().height || window.innerHeight * 0.6;
  }

  render(y) {
    this.y = y;
    this.el.style.transform = `translate3d(0, ${y}px, 0)`;
    this.progress = this.height ? Math.min(Math.max(1 - y / this.height, 0), 1) : 0;
    applyDepth();
  }

  open() {
    const wasHidden = this.el.hidden;
    this.el.hidden = false;
    this.measure();
    if (wasHidden) this.spring.set(this.height);
    this.isOpen = true;
    live.add(this);
    if (!stack.includes(this)) stack.push(this);
    this.el.style.zIndex = String(100 + stack.length);
    applyDepth();
    this.spring.to(0, { damping: 1, response: 0.4 });
    this.el.setAttribute('aria-hidden', 'false');
  }

  close(velocity = 0) {
    if (!this.isOpen) return;
    this.isOpen = false;
    const i = stack.indexOf(this);
    if (i >= 0) stack.splice(i, 1);
    this.measure();
    this.spring.to(this.height + 24, { velocity, damping: 1, response: 0.34 });
    this.el.setAttribute('aria-hidden', 'true');
    applyDepth();
    this.onCloseCb?.();
  }

  bindDrag() {
    const vt = new VelocityTracker();
    let startY = 0, startVal = 0, dragging = false, tracking = false, pid = null;

    const interactive = (t) => t.closest('input, textarea, select, button, a, video, label, .no-drag');

    this.el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || interactive(e.target)) return;
      const inBody = this.body && this.body.contains(e.target);
      // Im scrollbaren Inhalt nur ziehen, wenn ganz oben gescrollt
      if (inBody && this.body.scrollTop > 0) return;
      tracking = true;
      dragging = false;
      pid = e.pointerId;
      startY = e.clientY;
      startVal = this.y;          // ab der sichtbaren Position, nicht dem Ziel
      vt.reset();
      vt.add(e.clientY);
    });

    this.el.addEventListener('pointermove', (e) => {
      if (!tracking || e.pointerId !== pid) return;
      const dy = e.clientY - startY;
      if (!dragging) {
        if (Math.abs(dy) < 8) return;       // Hysterese gegen versehentliches Ziehen
        const inBody = this.body && this.body.contains(e.target);
        const scrollable = this.body && this.body.scrollHeight > this.body.clientHeight + 1;
        if (inBody && scrollable && dy < 0) { tracking = false; return; } // nach oben = scrollen
        dragging = true;
        this.spring.stop();
        this.el.setPointerCapture(pid);
        startY = e.clientY;
        startVal = this.y;
      }
      vt.add(e.clientY);
      let y = startVal + (e.clientY - startY);
      if (y < 0) y = -rubberband(-y, this.height);
      this.render(y);
      e.preventDefault();
    });

    const end = (e) => {
      if (!tracking || e.pointerId !== pid) return;
      tracking = false;
      if (!dragging) return;
      dragging = false;
      const v = vt.velocity();
      const projected = this.y + project(v);
      if (projected > this.height * 0.5) {
        this.close(v);
      } else {
        // Zurückfedern – leichte Überschwingung nur, weil ein Schwung vorausging
        this.spring.to(0, { velocity: v, damping: Math.abs(v) > 300 ? 0.82 : 1, response: 0.3 });
      }
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
  }
}

export function closeAllSheets() {
  [...stack].reverse().forEach((s) => s.close());
}
