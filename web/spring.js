// Feder-Physik nach Apples Modell: Dämpfung (damping ratio) + Antwortzeit (response).
// Jederzeit unterbrechbar: to() startet immer vom aktuellen Wert und übernimmt die Geschwindigkeit.

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Spring {
  constructor({ value = 0, damping = 1, response = 0.35, precision = 0.3, onUpdate = () => {}, onRest = () => {} } = {}) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.damping = damping;
    this.response = response;
    this.precision = precision;
    this.onUpdate = onUpdate;
    this.onRest = onRest;
    this.raf = 0;
    this.last = 0;
    this.tick = this.tick.bind(this);
  }

  get running() { return this.raf !== 0; }

  set(value) {
    this.stop();
    this.value = this.target = value;
    this.velocity = 0;
    this.onUpdate(value);
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  to(target, { velocity, damping, response } = {}) {
    this.target = target;
    if (velocity != null) this.velocity = velocity;
    if (damping != null) this.damping = damping;
    if (response != null) this.response = response;
    if (reducedMotion()) {
      this.set(target);
      this.onRest(target);
      return;
    }
    if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  tick(now) {
    const dt = Math.min((now - this.last) / 1000, 1 / 30);
    this.last = now;
    const k = (2 * Math.PI / this.response) ** 2;          // Steifigkeit
    const c = (4 * Math.PI * this.damping) / this.response; // Dämpfung
    const steps = Math.max(1, Math.ceil(dt * 240));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = -k * (this.value - this.target) - c * this.velocity;
      this.velocity += a * h;
      this.value += this.velocity * h;
    }
    const settled = Math.abs(this.value - this.target) < this.precision &&
                    Math.abs(this.velocity) < this.precision * 10;
    if (settled) {
      this.value = this.target;
      this.velocity = 0;
      this.raf = 0;
      this.onUpdate(this.value);
      this.onRest(this.value);
      return;
    }
    this.onUpdate(this.value);
    this.raf = requestAnimationFrame(this.tick);
  }
}

// Weicher Widerstand jenseits einer Grenze (iOS-Rubber-Banding)
export function rubberband(overshoot, dimension, constant = 0.55) {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

// Apples Momentum-Projektion: wo würde die Bewegung zur Ruhe kommen?
export function project(velocity, decelerationRate = 0.998) {
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

// Geschwindigkeit (px/s) aus den letzten ~100 ms Zeigerbewegung
export class VelocityTracker {
  constructor() { this.samples = []; }
  reset() { this.samples = []; }
  add(value, t = performance.now()) {
    this.samples.push({ value, t });
    while (this.samples.length > 2 && t - this.samples[0].t > 100) this.samples.shift();
  }
  velocity() {
    const s = this.samples;
    if (s.length < 2) return 0;
    const a = s[0], b = s[s.length - 1];
    const dt = (b.t - a.t) / 1000;
    return dt > 0 ? (b.value - a.value) / dt : 0;
  }
}
