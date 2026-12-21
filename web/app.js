// Clips – Web-App
import { CLIP_SECONDS, WINDOWS, COLORS } from './config.js';
import * as api from './api.js';
import { Spring, reducedMotion } from './spring.js';
import { Sheet, closeAllSheets } from './sheet.js';
import { startTour } from './tour.js';
import { pushSupported, pushOn, pushMid, enablePush, disablePush, setPushMid, syncPush, detachPush } from './push.js';

// =====================================================================
// Hilfen
// =====================================================================
const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'html') el.innerHTML = v;          // nur für feste Icons, nie für Nutzerdaten
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* privater Modus */ } },
};

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function errMsg(err) {
  const m = err?.message || String(err);
  if (/fetch|network|load failed/i.test(m)) return 'Keine Verbindung. Bitte gleich nochmal versuchen.';
  return m;
}

function initial(name) { return (name || '?').trim().charAt(0).toUpperCase(); }

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const APP_URL = location.origin + location.pathname;

const ICON = {
  check: '<svg viewBox="0 0 12 10"><path d="M1 5l3.5 3.5L11 1.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 10 12"><path d="M1 1v10l8-5z" fill="currentColor"/></svg>',
  chev: '<svg class="row-chev" viewBox="0 0 8 14"><path d="M1 1l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  soundOn: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M15.5 8.5a5 5 0 010 7M18 6a8.5 8.5 0 010 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20.5C6 16 3 12.6 3 8.9 3 6.2 5.1 4.2 7.6 4.2c1.8 0 3.4 1 4.4 2.6 1-1.6 2.600-2.600 4.400-2.600C18.900 4.200 21 6.200 21 8.900c0 3.700-3 7.100-9 11.600z" fill="currentColor"/></svg>',
  tick: '<svg class="tick" viewBox="0 0 16 12"><path d="M1.5 6.5l4 4 9-9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

// Sofortiges Feedback beim Drücken (iOS braucht einen touchstart-Listener für :active)
document.addEventListener('touchstart', () => {}, { passive: true });
document.addEventListener('pointerdown', (e) => {
  const p = e.target.closest('.pressable');
  if (!p || p.disabled) return;
  p.classList.add('is-pressed');
  const up = () => {
    p.classList.remove('is-pressed');
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
});

// =====================================================================
// Zustand
// =====================================================================
const state = { me: null, roomId: null, today: null, films: null, tab: 0, lastActive: undefined };

function show(screen) {
  document.querySelectorAll('#app > .screen').forEach((s) => s.classList.toggle('active', s.id === `screen-${screen}`));
}

const currentRoom = () => state.me?.rooms.find((r) => r.id === state.roomId) || null;

// =====================================================================
// Zeitfenster
// =====================================================================
// Fenster des Raums (vom Admin einstellbar). Minuten ab Mitternacht → Sekunden.
const DEFAULT_MINS = WINDOWS.flatMap((w) => [w.start * 60, w.end * 60]);
function toWins(mins) {
  const m = Array.isArray(mins) && mins.length === 6 ? mins : DEFAULT_MINS;
  return WINDOWS.map((w, i) => ({ label: w.label, start: m[2 * i] * 60, end: m[2 * i + 1] * 60 }));
}
function wins() {
  const t = state.today;
  // Nach Mitternacht, bevor neu geladen wurde: die "morgen"-Zeiten gelten schon
  if (t && t.day !== api.berlinNow().date) return toWins(t.windows_tomorrow);
  return toWins(t?.windows);
}
function winsTomorrow() {
  const t = state.today;
  return toWins(t && t.day === api.berlinNow().date ? t.windows_tomorrow : null);
}
// 43200 → "12", 45000 → "12:30"
function hm(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return m ? `${h}:${String(m).padStart(2, '0')}` : `${h}`;
}
const winText = (w) => `${hm(w.start)}–${hm(w.end)} Uhr`;

function windowState() {
  const { sec } = api.berlinNow();
  const W = wins();
  for (let i = 0; i < W.length; i++) {
    const w = W[i];
    if (sec >= w.start && sec < w.end) return { active: i, endsIn: w.end - sec };
  }
  const next = W.findIndex((w) => w.start > sec);
  if (next >= 0) return { active: -1, next, startsIn: W[next].start - sec };
  return { active: -1, next: 0, startsIn: 86400 - sec + winsTomorrow()[0].start, tomorrow: true };
}

function fmt(s) {
  s = Math.max(0, Math.floor(s));
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

const myRow = () => state.today?.members.find((m) => m.id === state.me?.id);
const myDone = (i) => !!myRow()?.slots[i];
const canRecord = () => {
  const ws = windowState();
  return !!state.roomId && ws.active >= 0 && !!state.today && !myDone(ws.active);
};

// =====================================================================
// Kopfzeile
// =====================================================================
function renderHeader() {
  const me = state.me;
  const room = currentRoom();
  $('room-name').textContent = room ? room.name : 'Kein Raum';
  $('room-dot').style.background = me.color;
  $('avatar-initial').textContent = initial(me.name);
  $('btn-account').style.background = me.color;
}

// =====================================================================
// Tab „Heute“
// =====================================================================
function renderSlots() {
  const ws = windowState();
  const { sec } = api.berlinNow();
  $('slots').replaceChildren(...wins().map((w, i) => {
    const active = ws.active === i;
    const past = sec >= w.end;
    const el = h('div', { class: `slot${active ? ' active' : ''}${past && !active ? ' past' : ''}`, role: 'listitem' },
      h('div', { class: 'slot-label' }, w.label),
      h('div', { class: 'slot-time tabular' }, winText(w)));
    if (myDone(i)) el.append(h('span', { class: 'check', html: ICON.check, 'aria-label': 'Clip hochgeladen' }));
    return el;
  }));
}

function renderStatus() {
  const ws = windowState();
  const can = canRecord();
  document.querySelector('.hero').classList.toggle('live', can);
  const btn = $('btn-record-open');
  btn.classList.toggle('locked', !can);
  btn.setAttribute('aria-disabled', String(!can));

  const label = $('status-label'), timer = $('status-timer'), hint = $('record-hint');
  const W = wins();
  if (!state.roomId) {
    label.textContent = 'Kein Raum zugeteilt';
    timer.textContent = '–:––:––';
    hint.textContent = '';
  } else if (ws.active >= 0 && !myDone(ws.active)) {
    const w = W[ws.active];
    label.textContent = `${w.label} läuft – noch`;
    timer.textContent = fmt(ws.endsIn);
    hint.textContent = 'Tippe, um deinen 5-Sekunden-Clip aufzunehmen';
  } else if (ws.active >= 0) {
    const { sec } = api.berlinNow();
    const nxt = W[ws.active + 1];
    label.textContent = nxt ? `${nxt.label} beginnt in` : 'Morgen geht’s weiter in';
    timer.textContent = fmt(nxt ? nxt.start - sec : 86400 - sec + winsTomorrow()[0].start);
    hint.textContent = `Dein ${W[ws.active].label}-Clip ist drin ✓`;
  } else {
    const w = ws.tomorrow ? winsTomorrow()[ws.next] : W[ws.next];
    label.textContent = ws.tomorrow ? `Morgen ${w.label} in` : `${w.label} beginnt in`;
    timer.textContent = fmt(ws.startsIn);
    hint.textContent = 'Bis dahin ist die Kamera gesperrt';
  }

  if (!$('camera').hidden && ws.active >= 0) {
    $('cam-slot').textContent = `${W[ws.active].label} · noch ${fmt(ws.endsIn)}`;
  }

  // Fenstergrenze überschritten → Stand neu laden
  if (state.lastActive !== undefined && state.lastActive !== ws.active) refreshToday();
  state.lastActive = ws.active;
}

function renderMembers() {
  const ws = windowState();
  const members = state.today?.members || [];
  $('members').replaceChildren(...members.map((m) => {
    const isMe = m.id === state.me.id;
    return h('li', { class: 'member' },
      h('span', { class: 'member-dot', style: `background:${m.color}` }, initial(m.name)),
      h('span', { class: 'member-name' }, m.name, isMe ? h('small', {}, 'du') : null),
      h('span', { class: 'member-slots', 'aria-label': `${m.slots.filter(Boolean).length} von 3 Clips` },
        ...m.slots.map((done, i) => h('i', { class: `${done ? 'done' : ''}${ws.active === i ? ' now' : ''}` }))));
  }));
  $('members').hidden = !members.length;
  $('no-room').hidden = !!state.roomId;
}

function renderToday() {
  renderSlots();
  renderStatus();
  renderMembers();
}

async function refreshToday() {
  if (!state.roomId) {
    state.today = null;
    return renderToday();
  }
  try {
    state.today = await api.roomToday(state.roomId);
  } catch (e) {
    toast(errMsg(e));
  }
  renderToday();
}

(function tickLoop() {
  if (state.me && $('screen-main').classList.contains('active')) renderStatus();
  setTimeout(tickLoop, 1000 - (Date.now() % 1000) + 8);
})();

// =====================================================================
// Tab „Filme“
// =====================================================================
function dayLabel(day) {
  return new Date(`${day}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
}

// Feed: der neueste Tagesfilm läuft sofort (mit Ton), nach oben wischen → ältere Filme.
// Ein einziges <video> wandert von Film zu Film: Hat iOS es einmal für Ton freigegeben,
// bleibt das für alle weiteren Filme so.
const urlCache = new Map();
let feedItems = [];
let feedIndex = -1;
let feedKey = '';
let feedMuted = false;

function cachedUrl(path) {
  const c = urlCache.get(path);
  return c && c.exp > Date.now() ? c.url : null;
}
async function signedUrl(path) {
  const hit = cachedUrl(path);
  if (hit) return hit;
  const url = await api.filmUrl(path);
  urlCache.set(path, { url, exp: Date.now() + 50 * 60 * 1000 });
  return url;
}

// Clips eines Films mit Startzeit. Ältere Split-Screen-Filme: ein Abschnitt pro Fenster.
function filmSegs(d) {
  const chs = d.meta?.chapters || [];
  const clips = chs.flatMap((c) => c.clips || []);
  if (clips.length && clips.every((c) => c.t != null)) return clips;
  return chs.map((_, i) => ({ t: 2 + CLIP_SECONDS * i, d: CLIP_SECONDS }));
}

const VOTE_MIN_CLIPS = 4;
const VOTES_MAX = 3;

function feedList(f) {
  const n = f.days.length;
  return [
    ...f.days.map((d, i) => ({
      path: d.storage_path,
      kicker: i === 0 ? 'Neuester Tagesfilm' : `Tagesfilm · ${i + 1} von ${n}`,
      title: dayLabel(d.day),
      sub: `${Math.round(d.duration_s || 0)} Sek · ${d.participants || 0} dabei`,
      segs: filmSegs(d),
      votable: filmSegs(d).filter((c) => c.id).length >= VOTE_MIN_CLIPS,
    })),
    ...f.years.map((y) => ({
      path: y.storage_path,
      kicker: 'Jahresrückblick',
      title: String(y.year),
      sub: `${Math.max(1, Math.round((y.duration_s || 0) / 60))} Min · die besten Momente`,
      segs: [],
    })),
  ];
}

function renderFilms() {
  const items = feedList(state.films || { days: [], years: [] });
  $('films-empty').hidden = items.length > 0;
  $('feed-sound').hidden = !items.length;
  const key = items.map((x) => x.path + x.sub).join('|');
  if (key === feedKey) return;            // nichts Neues → laufenden Film nicht unterbrechen
  feedKey = key;
  feedItems = items;
  const v = $('feed-video');
  v.pause();
  v.hidden = true;
  $('pane-films').append(v);
  feedIndex = -1;
  $('feed').replaceChildren(...items.map((it, i) =>
    h('section', { class: 'feed-item', 'aria-label': `${it.kicker}: ${it.title}` },
      h('div', { class: 'feed-stage', onclick: feedTap, onpointerdown: feedHold, oncontextmenu: (e) => e.preventDefault() }),
      h('span', { class: 'feed-play', html: ICON.play, 'aria-hidden': 'true' }),
      h('div', { class: 'feed-info' },
        h('p', { class: 'feed-kicker' }, it.kicker),
        h('h2', { class: 'feed-title' }, it.title),
        h('p', { class: 'feed-sub tabular' }, it.sub),
        i === 0 && items.length > 1 && !it.votable ? h('p', { class: 'feed-hint' }, 'Nach oben wischen für ältere Filme') : null),
      it.votable ? h('button', { class: 'feed-vote pressable', onclick: () => openVote(it) }, h('span', { html: ICON.heart }), 'Voten') : null,
      h('div', { class: 'feed-progress' }, ...(it.segs.length ? it.segs : [null]).map(() => h('span', {}, h('i')))))));
  $('feed').scrollTop = 0;
  if (state.tab === 1 && items.length) feedShow(0);
}

function feedShow(i) {
  const it = feedItems[i];
  if (!it) return;
  const v = $('feed-video');
  if (feedIndex !== i) {
    feedIndex = i;
    const item = $('feed').children[i];
    $('feed').querySelectorAll('.feed-item').forEach((el, j) => el.classList.toggle('current', j === i));
    item.querySelector('.feed-stage').append(v);
    v.hidden = false;
    const url = cachedUrl(it.path);
    if (!url) {
      v.removeAttribute('src');
      signedUrl(it.path).then((u) => { if (feedIndex === i) { v.src = u; feedPlay(); } })
        .catch((e) => toast(errMsg(e)));
      return;
    }
    v.src = url;                           // synchron: bleibt Teil der Antipp-Geste (Ton erlaubt)
    const nxt = feedItems[i + 1];
    if (nxt) signedUrl(nxt.path).catch(() => {});   // nächsten Film vorbereiten
  }
  feedPlay();
}

function feedPlay() {
  const v = $('feed-video');
  if (!v.getAttribute('src')) return;
  v.muted = feedMuted;
  updateSoundBtn();
  v.play().catch(() => {
    if (v.muted) return;
    feedMuted = true;                      // iOS hat Ton blockiert → stumm weiter, Ton per Knopf
    v.muted = true;
    updateSoundBtn();
    v.play().catch(() => {});
  });
}

function feedPause() {
  $('feed-video').pause();
}

// Wie bei Storys: rechts tippen = nächster Clip, links = zurück, halten = Pause
let holdTimer, held = false;
function feedHold(e) {
  if (e.button) return;
  held = false;
  clearTimeout(holdTimer);
  const v = $('feed-video');
  if (!v.paused) holdTimer = setTimeout(() => { held = true; v.pause(); }, 220);
  const end = () => {
    clearTimeout(holdTimer);
    if (held) feedPlay();
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);      // Finger wischt → Feed scrollt
}

function feedTap(e) {
  if (held) { held = false; return; }
  const v = $('feed-video');
  if (v.paused) return feedPlay();
  const box = e.currentTarget.getBoundingClientRect();
  feedSkip((e.clientX - box.left) / box.width < 0.33 ? -1 : 1);
}

function feedSkip(dir) {
  const v = $('feed-video');
  const segs = feedItems[feedIndex]?.segs || [];
  if (!segs.length) return v.pause();                 // ohne Abschnitte: Tippen pausiert
  const t = v.currentTime + 0.05;
  const cur = segs.findLastIndex((s) => s.t <= t);    // −1 = Titelbild
  if (dir > 0) {
    if (cur + 1 >= segs.length) return feedEnd();
    v.currentTime = segs[cur + 1].t + 0.03;
  } else {
    const back = cur >= 0 && t - segs[cur].t > 1.5 ? cur : cur - 1;   // erst an den Anfang, dann zurück
    v.currentTime = back < 0 ? 0 : segs[back].t + 0.03;
  }
  feedProgress();
}

// Film zu Ende: Voting-Übersicht, sonst von vorn
function feedEnd() {
  const v = $('feed-video');
  const it = feedItems[feedIndex];
  if (state.tab !== 1) return;
  if (it?.votable) {
    v.pause();
    v.currentTime = 0;
    openVote(it);
  } else {
    v.currentTime = 0;
    feedPlay();
  }
}

function feedProgress() {
  const v = $('feed-video');
  const bars = $('feed').children[feedIndex]?.querySelectorAll('.feed-progress i');
  if (!bars || !v.duration) return;
  const segs = feedItems[feedIndex].segs;
  bars.forEach((b, i) => {
    const s = segs[i] || { t: 0, d: v.duration };
    b.style.transform = `scaleX(${Math.min(Math.max((v.currentTime - s.t) / s.d, 0), 1)})`;
  });
}

// ---------- Voting ----------
function openVote(it) {
  if (!state.votes) return toast('Das Voting lädt noch. Versuch es gleich nochmal.');
  feedPause();
  const { votes, own } = state.votes;
  const clips = it.segs.filter((c) => c.id);
  const mine = () => clips.filter((c) => votes.has(c.id)).length;
  const draw = () => {
    const left = VOTES_MAX - mine();
    $('vote-left').textContent = left === 0 ? 'Alle 3 Votes vergeben' : `Noch ${left} ${left === 1 ? 'Vote' : 'Votes'}`;
    $('vote-grid').replaceChildren(...clips.map((c) => {
      const me = own.has(c.id), on = votes.has(c.id);
      const b = h('button', {
        class: `vote-card pressable${on ? ' on' : ''}`, 'aria-pressed': String(on), disabled: me,
        'aria-label': `${c.name}${me ? ', dein Clip' : ''}`, onclick: () => toggle(c),
      },
        c.thumb ? h('img', { src: `data:image/jpeg;base64,${c.thumb}`, alt: '' }) : null,
        h('span', { class: 'vote-heart', html: ICON.heart }),
        h('span', { class: 'vote-name' }, me ? 'Du' : c.name));
      b.style.setProperty('--c', c.color || '#FFD60A');
      return b;
    }));
  };
  const toggle = async (c) => {
    const on = !votes.has(c.id);
    if (on && mine() >= VOTES_MAX) return toast('Du hast schon 3 Votes vergeben. Tippe einen an, um ihn zurückzunehmen.');
    if (on) votes.add(c.id); else votes.delete(c.id);   // sofort zeigen
    draw();
    try {
      await api.setVote(c.id, on);
    } catch (e) {
      if (on) votes.delete(c.id); else votes.add(c.id);
      draw();
      toast(errMsg(e));
    }
  };
  draw();
  sheets.vote.open();
}

function updateSoundBtn() {
  const b = $('feed-sound');
  b.innerHTML = feedMuted ? ICON.soundOff : ICON.soundOn;
  b.setAttribute('aria-label', feedMuted ? 'Ton einschalten' : 'Ton ausschalten');
}

$('feed-sound').addEventListener('click', () => {
  feedMuted = !feedMuted;
  const v = $('feed-video');
  v.muted = feedMuted;
  updateSoundBtn();
  if (v.paused) feedPlay();
});

{
  const v = $('feed-video');
  const sync = () => $('pane-films').classList.toggle('feed-paused', v.paused && !!v.getAttribute('src'));
  v.addEventListener('play', sync);
  v.addEventListener('pause', sync);
  v.addEventListener('timeupdate', feedProgress);
  v.addEventListener('ended', feedEnd);
  let t;
  $('feed').addEventListener('scroll', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const f = $('feed');
      const i = Math.round(f.scrollTop / Math.max(f.clientHeight, 1));
      if (i !== feedIndex && state.tab === 1) feedShow(i);
    }, 90);
  }, { passive: true });
}

async function refreshFilms() {
  if (!state.roomId) {
    state.films = null;
    return renderFilms();
  }
  try {
    const room = state.roomId;
    const [films, votes] = await Promise.all([api.listFilms(room), api.myVotes(room).catch(() => null)]);
    if (room !== state.roomId) return;                // Raum inzwischen gewechselt
    state.films = films;
    state.votes = votes && { votes: new Set(votes.votes), own: new Set(votes.own) };
    const first = state.films.days[0] || state.films.years[0];
    if (first) await signedUrl(first.storage_path).catch(() => {});   // vorladen → Start mit Ton
  } catch (e) {
    toast(errMsg(e));
  }
  renderFilms();
}

// =====================================================================
// Tab-Leiste mit gleitender Pill (Feder, unterbrechbar)
// =====================================================================
const tabSpring = new Spring({
  value: 0, damping: 1, response: 0.36, precision: 0.0005,
  onUpdate: (p) => {
    $('panes').style.transform = `translate3d(${-p * 50}%, 0, 0)`;
    $('tab-pill').style.transform = `translate3d(${p * 104}px, 0, 0)`;
  },
});

function setTab(i) {
  if (state.tab === i && tabSpring.target === i) return;
  state.tab = i;
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(Number(t.dataset.tab) === i)));
  tabSpring.to(i);
  if (i === 1) {
    if (feedItems.length) feedShow(feedIndex < 0 ? 0 : feedIndex);   // sofort, solange die Geste gilt
    refreshFilms();
  } else {
    feedPause();
  }
}

document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('pointerdown', () => setTab(Number(t.dataset.tab)));   // reagiert schon beim Drücken
  t.addEventListener('click', () => setTab(Number(t.dataset.tab)));
});

// =====================================================================
// Sheets
// =====================================================================
const sheets = {
  account: new Sheet($('sheet-account')),
  admin: new Sheet($('sheet-admin')),
  code: new Sheet($('sheet-code')),
  times: new Sheet($('sheet-times')),
  vote: new Sheet($('sheet-vote')),
};
const sheetByEl = new Map(Object.values(sheets).map((s) => [s.el, s]));
document.querySelectorAll('[data-close]').forEach((b) =>
  b.addEventListener('click', () => sheetByEl.get(b.closest('.sheet'))?.close()));

// ---------- Account / Räume ----------
function openAccount() {
  const me = state.me;
  const av = $('profile-avatar');
  av.textContent = initial(me.name);
  av.style.background = me.color;
  $('profile-name').textContent = me.name;
  $('profile-role').textContent = me.is_admin ? 'Admin' : 'Mitglied';
  $('btn-admin').hidden = !me.is_admin;
  renderPush();

  $('room-list').replaceChildren(...(me.rooms.length ? me.rooms.map((r) =>
    h('li', {},
      h('button', {
        class: 'room-row pressable', role: 'menuitemradio', 'aria-checked': String(r.id === state.roomId),
        onclick: () => { switchRoom(r.id); sheets.account.close(); },
      }, r.name, h('span', { html: ICON.tick })))) :
    [h('li', { class: 'room-row' }, h('span', { class: 'secondary' }, 'Noch keinem Raum zugeteilt'))]));
  sheets.account.open();
}

// ---------- Erinnerungen ----------
function renderPush() {
  $('push-toggle').checked = pushOn();
  $('push-mid').checked = pushMid();
  $('push-mid-row').hidden = !pushOn();
  $('push-card').hidden = pushOn() || !pushSupported() || Notification.permission === 'denied' || store.get('clips.push.ask') === 'no';
}

async function togglePush(on) {
  try {
    if (!pushSupported()) {
      throw new Error(isIOS && !isStandalone
        ? 'Leg Clips zuerst auf den Home-Bildschirm und öffne es von dort.'
        : 'Dieses Gerät unterstützt keine Erinnerungen (iPhone: ab iOS 16.4).');
    }
    if (on) { await enablePush(); toast('Erinnerungen sind an.'); } else { await disablePush(); store.set('clips.push.ask', 'no'); }
  } catch (e) {
    toast(errMsg(e), 5000);
  }
  renderPush();
}
$('push-toggle').addEventListener('change', (e) => togglePush(e.target.checked));
$('push-yes').addEventListener('click', () => togglePush(true));
$('push-later').addEventListener('click', () => { store.set('clips.push.ask', 'no'); renderPush(); });
$('push-mid').addEventListener('change', async (e) => {
  try { await setPushMid(e.target.checked); } catch (err) { toast(errMsg(err)); }
  renderPush();
});

$('btn-room').addEventListener('click', openAccount);
$('btn-account').addEventListener('click', openAccount);
$('btn-tutorial').addEventListener('click', () => { sheets.account.close(); openTutorial(); });
$('btn-admin').addEventListener('click', () => { sheets.account.close(); openAdmin(); });
$('btn-logout').addEventListener('click', async () => {
  try { await detachPush(); } catch { /* Gerät war nicht angemeldet */ }
  try { await api.logout(); } catch { /* egal – lokal trotzdem abmelden */ }
  sheets.account.close();
  state.me = null;
  state.today = null;
  state.films = null;
  feedPause();
  renderFilms();
  $('login-code').value = '';
  showLogin();
});

function switchRoom(id) {
  state.roomId = id;
  store.set('clips.room', id);
  state.films = null;
  renderFilms();                 // Feed des alten Raums sofort leeren
  renderHeader();
  refreshToday();
  refreshFilms();                // neuen Raum vorladen (Start mit Ton beim Antippen)
}

// ---------- Geführte Tour ----------
function tourSteps() {
  const admin = !!state.me?.is_admin;
  return [
    { target: '#btn-room', title: 'Dein Raum',
      text: 'Hier steht, in welchem Raum du gerade bist. Bist du in mehreren Räumen, tippst du hier und wechselst. Jeder Raum hat eigene Clips und Filme.' },
    { target: '#slots', radius: 18, title: 'Drei Fenster am Tag',
      text: `Mittags, nachmittags und abends – in diesem Raum: ${minsText(state.today?.windows)}. Das aktuelle Fenster leuchtet gelb, ein Haken heißt: dein Clip ist drin.` },
    { target: '.hero-timer', title: 'Countdown',
      text: 'Zeigt, wie lange das Fenster noch offen ist – oder wann das nächste beginnt.' },
    { target: '#btn-record-open', pad: 10, round: true, title: 'Aufnehmen',
      text: 'Tippen öffnet die Kamera. Der Auslöser nimmt genau 5 Sekunden auf. Oben rechts drehst du die Kamera. Videos aus der Mediathek gehen nicht, nur was du gerade aufnimmst. Pro Fenster gibt’s einen Clip, danach ist er fest. Das Schloss heißt: gerade gesperrt.' },
    { target: '#members', radius: 18, title: 'Wer ist dabei?',
      text: 'Hier siehst du, wer heute schon Clips hochgeladen hat. Die Clips selbst bleiben bis zum Tagesfilm geheim.' },
    { target: '.tab[data-tab="1"]', title: 'Filme',
      text: 'Nach 23 Uhr kommt der Tagesfilm: alle Clips nacheinander. Rechts tippen springt weiter, links zurück, halten pausiert. Nach oben wischen zeigt die letzten 3 Tage. Ab 4 Clips votest du am Ende für den Jahresfilm.' },
    { target: '#btn-account', title: 'Dein Account',
      text: admin
        ? 'Profil, Abmelden und diese Tour. Als Admin findest du hier auch „Räume & Accounts“: Räume anlegen, Upload-Zeiten ändern, Leute hinzufügen und Codes erneuern.'
        : 'Profil, Abmelden und diese Tour findest du hier. Deinen Code behältst du für dich.' },
    isStandalone
      ? { title: 'Fertig!', text: 'Das war’s. Viel Spaß beim Filmen!' }
      : { title: 'Tipp: Home-Bildschirm', text: 'Safari → Teilen → „Zum Home-Bildschirm“. Dann startet Clips wie eine echte App.' },
  ];
}

function openTutorial() {
  const depth = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--depth')) || 0;
  closeAllSheets();
  if (state.tab !== 0) {
    state.tab = 0;
    tabSpring.set(0);
    document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === '0')));
  }
  $('pane-today').scrollTop = 0;
  setTimeout(() => startTour(tourSteps(), { onDone: tutorialClosed }), depth > 0 ? 480 : 0);
}
function tutorialClosed() {
  if (state.me && !state.me.tutorial_seen) {
    state.me.tutorial_seen = true;
    api.setTutorialSeen().catch(() => {});
  }
}

// ---------- Zugangs-Code ----------
let shownCode = null;
function showCode(res) {
  shownCode = res;
  $('code-for').textContent = `Zugang für ${res.name}`;
  $('code-value').textContent = res.code;
  sheets.code.open();
}
$('btn-code-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shownCode.code);
    toast('Code kopiert');
  } catch {
    toast('Kopieren nicht möglich – bitte abschreiben.');
  }
});
$('btn-code-share').addEventListener('click', async () => {
  const { name, code } = shownCode;
  const text = `Hey ${name}! Hier ist dein Zugang zu Clips 🎬\n\nName: ${name}\nCode: ${code}\n\n${APP_URL}\n` +
               'Öffne den Link in Safari → Teilen → „Zum Home-Bildschirm“ und melde dich dort an.';
  if (navigator.share) {
    try { await navigator.share({ text }); } catch { /* abgebrochen */ }
  } else {
    try { await navigator.clipboard.writeText(text); toast('Nachricht kopiert – jetzt in WhatsApp einfügen'); } catch { toast('Teilen nicht möglich.'); }
  }
});

// ---------- Admin ----------
let admin = null;
let newColor = COLORS[1];
const newRooms = new Set();

async function openAdmin() {
  sheets.admin.open();
  await loadAdmin();
}

async function loadAdmin() {
  try {
    admin = await api.adminOverview();
  } catch (e) {
    return toast(errMsg(e));
  }
  if (!newRooms.size && state.roomId) newRooms.add(state.roomId);
  renderAdmin();
}

function chip(label, pressed, onToggle) {
  return h('button', { type: 'button', class: 'chip pressable', 'aria-pressed': String(pressed), onclick: onToggle }, label);
}

function renderAdmin() {
  $('admin-rooms').replaceChildren(...admin.rooms.map((r) =>
    h('li', {},
      h('button', { class: 'row-btn room-admin-btn pressable', onclick: () => openTimes(r),
                    'aria-label': `Zeiten für ${r.name} ändern` },
        h('span', { class: 'room-admin-text' },
          h('span', {}, r.name),
          h('span', { class: 'secondary tabular room-admin-times' },
            `${r.members} ${r.members === 1 ? 'Mitglied' : 'Mitglieder'} · ${minsText(r.windows)}`),
          r.planned ? h('span', { class: 'room-admin-planned tabular' },
            `Ab ${germanDay(r.planned.from)}: ${minsText(r.planned.mins)}`) : null),
        h('span', { html: ICON.chev })))));

  $('new-acc-colors').replaceChildren(...COLORS.map((c) =>
    h('button', {
      type: 'button', class: 'swatch pressable', role: 'radio', style: `--c:${c}`,
      'aria-checked': String(c === newColor), 'aria-label': `Farbe ${c}`,
      onclick: () => { newColor = c; renderAdmin(); },
    })));

  $('new-acc-rooms').replaceChildren(...admin.rooms.map((r) =>
    chip(r.name, newRooms.has(r.id), () => {
      newRooms.has(r.id) ? newRooms.delete(r.id) : newRooms.add(r.id);
      renderAdmin();
    })));

  $('admin-accounts').replaceChildren(...admin.accounts.map((a) => {
    const rooms = new Set(a.room_ids);
    return h('li', { class: 'acc' },
      h('div', { class: 'acc-head' },
        h('span', { class: 'member-dot', style: `background:${a.color}` }, initial(a.name)),
        h('span', { class: 'member-name' }, a.name),
        a.is_admin ? h('span', { class: 'badge' }, 'Admin') : null,
        a.locked ? h('span', { class: 'badge warn' }, 'Gesperrt') : null,
        h('button', { type: 'button', class: 'small-btn pressable', onclick: () => resetCode(a) }, 'Neuer Code')),
      h('div', { class: 'chips' }, ...admin.rooms.map((r) =>
        chip(r.name, rooms.has(r.id), (e) => toggleAccountRoom(a, r.id, e.currentTarget)))));
  }));
}

async function toggleAccountRoom(acc, roomId, btn) {
  const set = new Set(acc.room_ids);
  set.has(roomId) ? set.delete(roomId) : set.add(roomId);
  btn.setAttribute('aria-pressed', String(set.has(roomId)));   // sofort zeigen
  try {
    await api.adminSetAccountRooms(acc.id, [...set]);
    acc.room_ids = [...set];
    if (acc.id === state.me.id) await reloadMe(true);
    await loadAdmin();
  } catch (e) {
    btn.setAttribute('aria-pressed', String(!set.has(roomId)));
    toast(errMsg(e));
  }
}

async function resetCode(acc) {
  const ok = confirm(`Neuen Code für ${acc.name} erstellen?\n\nDer alte Code und alle Anmeldungen von ${acc.name} werden sofort ungültig.`);
  if (!ok) return;
  try {
    showCode(await api.adminResetCode(acc.id));
    loadAdmin();
  } catch (e) {
    toast(errMsg(e));
  }
}

// ---------- Upload-Zeiten pro Raum ----------
let timesRoom = null;
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const fromHHMM = (v) => { const [hh, mm] = String(v).split(':').map(Number); return hh * 60 + mm; };
const minsText = (m) => toWins(m).map((w) => `${hm(w.start)}–${hm(w.end)}`).join(' · ') + ' Uhr';
const germanDay = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });

function fillTimes(m) {
  $('times-rows').replaceChildren(...WINDOWS.map((w, i) =>
    h('li', { class: 'times-row' },
      h('span', { class: 'times-label' }, w.label),
      h('input', { type: 'time', step: '300', value: toHHMM(m[2 * i]), 'data-i': String(2 * i),
                   'aria-label': `${w.label}, Beginn`, class: 'tabular' }),
      h('span', { class: 'secondary', 'aria-hidden': 'true' }, '–'),
      h('input', { type: 'time', step: '300', value: toHHMM(m[2 * i + 1]), 'data-i': String(2 * i + 1),
                   'aria-label': `${w.label}, Ende`, class: 'tabular' }))));
}

function openTimes(room) {
  timesRoom = room;
  $('times-title').textContent = room.name;
  $('times-now').textContent = `Heute: ${minsText(room.windows)}`;
  $('times-planned').hidden = !room.planned;
  $('times-planned').textContent = room.planned ? `Ab ${germanDay(room.planned.from)}: ${minsText(room.planned.mins)}` : '';
  fillTimes(room.planned?.mins || room.windows || DEFAULT_MINS);
  sheets.times.open();
}

function readTimes() {
  const m = [];
  $('times-rows').querySelectorAll('input').forEach((inp) => { m[Number(inp.dataset.i)] = inp.value ? fromHHMM(inp.value) : NaN; });
  return m;
}

function checkTimes(m) {
  if (m.length !== 6 || m.some((x) => !Number.isFinite(x))) return 'Bitte alle Zeiten ausfüllen.';
  if (m.some((x) => x % 5)) return 'Bitte Zeiten in 5-Minuten-Schritten wählen.';
  for (let i = 0; i < 3; i++) if (m[2 * i + 1] - m[2 * i] < 30) return `${WINDOWS[i].label}: mindestens 30 Minuten.`;
  if (m[2] < m[1] || m[4] < m[3]) return 'Die Fenster müssen der Reihe nach kommen und dürfen sich nicht überschneiden.';
  if (m[5] > 23 * 60) return 'Das letzte Fenster muss spätestens um 23:00 Uhr enden.';
  return '';
}

$('btn-times-default').addEventListener('click', () => fillTimes(DEFAULT_MINS));
$('btn-times-save').addEventListener('click', async () => {
  const m = readTimes();
  const err = checkTimes(m);
  if (err) return toast(err);
  try {
    const from = await api.adminSetRoomWindows(timesRoom.id, m);
    sheets.times.close();
    toast(`Gespeichert – gilt ab ${germanDay(from)}`);
    loadAdmin();
    if (timesRoom.id === state.roomId) refreshToday();
  } catch (e) {
    toast(errMsg(e));
  }
});

$('form-room').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('new-room-name');
  const name = input.value.trim();
  if (!name) return;
  try {
    const id = await api.adminCreateRoom(name);
    input.value = '';
    newRooms.add(id);
    await reloadMe(true);
    await loadAdmin();
    toast(`Raum „${name}“ erstellt`);
  } catch (err) {
    toast(errMsg(err));
  }
});

$('form-account').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('new-acc-name');
  const name = input.value.trim();
  if (!name) return;
  if (!newRooms.size && !confirm(`${name} ist in keinem Raum. Trotzdem anlegen?`)) return;
  try {
    const res = await api.adminCreateAccount(name, newColor, [...newRooms]);
    input.value = '';
    await loadAdmin();
    showCode(res);
  } catch (err) {
    toast(errMsg(err));
  }
});

// =====================================================================
// Kamera
// =====================================================================
let stream = null;
let facing = 'user';
let recorder = null;
let recState = 'idle';     // idle | recording | review | uploading
let clipBlob = null;
let clipUrl = null;
let clipSource = 'camera';
let rafId = 0;
let stopTimer = 0;

function pickMimeType() {
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return candidates.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
}

function setRing(fraction) {
  $('ring-progress').style.strokeDashoffset = String(289.03 * (1 - fraction));
}

function camMode(mode) {   // live | review
  const review = mode === 'review';
  $('live').hidden = review;
  $('playback').hidden = !review;
  $('cam-controls').hidden = review;
  $('preview-bar').hidden = !review;
  $('btn-cam-flip').hidden = review;
}

function showCamError(text) {
  const e = $('cam-error');
  e.textContent = text;
  e.hidden = false;
}

async function openCamera() {
  if (!canRecord()) {
    toast($('record-hint').textContent || 'Gerade ist kein Fenster offen.');
    return;
  }
  recState = 'idle';
  $('camera').hidden = false;
  camMode('live');
  resetShutter();
  renderStatus();
  await startStream();
}

// Ersatzknopf (Kamera des Handys) nur zeigen, wenn die Live-Kamera nicht geht
function showFileFallback(on) {
  $('btn-cam-file').hidden = !on;
  $('cam-file-spacer').hidden = on;
}

async function startStream() {
  stopStream();
  $('cam-error').hidden = true;
  showFileFallback(false);
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    showFileFallback(true);
    return showCamError('Die Live-Kamera wird hier nicht unterstützt. Nimm deinen Clip über den Knopf unten links auf.');
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
      audio: true,
    });
    const live = $('live');
    live.srcObject = stream;
    live.classList.toggle('mirrored', facing === 'user');
    await live.play().catch(() => {});
  } catch (err) {
    showFileFallback(true);
    showCamError(err.name === 'NotAllowedError'
      ? 'Kein Zugriff auf Kamera oder Mikrofon. Erlaube ihn in den Einstellungen – oder nimm den Clip über den Knopf unten links auf.'
      : `Die Kamera konnte nicht starten (${err.name}). Nutze den Knopf unten links.`);
  }
}

function stopStream() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}

function closeCamera() {
  if (recState === 'recording' || recState === 'uploading') return;   // kein Abbruch mitten drin
  stopStream();
  const pb = $('playback');
  pb.pause();
  pb.removeAttribute('src');
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  clipUrl = null;
  clipBlob = null;
  recState = 'idle';
  $('camera').hidden = true;
}

function resetShutter() {
  cancelAnimationFrame(rafId);
  clearTimeout(stopTimer);
  $('btn-shutter').classList.remove('recording');
  $('shutter-count').textContent = '';
  $('btn-cam-close').disabled = false;
  $('btn-cam-flip').disabled = false;
  $('btn-cam-file').disabled = false;
  setRing(0);
}

function startRecording() {
  if (recState !== 'idle' || !stream) return;   // Doppeltipp wird ignoriert
  if (!canRecord()) {
    toast('Das Fenster ist gerade zu Ende gegangen.');
    return closeCamera();
  }
  const mimeType = pickMimeType();
  const chunks = [];
  try {
    recorder = new MediaRecorder(stream, {
      ...(mimeType && { mimeType }),
      videoBitsPerSecond: 1_200_000,
      audioBitsPerSecond: 64_000,
    });
  } catch {
    return toast('Aufnahme wird auf diesem Gerät nicht unterstützt – nutze den Knopf unten links.');
  }

  recState = 'recording';
  $('btn-shutter').classList.add('recording');
  $('btn-cam-close').disabled = true;
  $('btn-cam-flip').disabled = true;
  $('btn-cam-file').disabled = true;

  let started = false;
  const begin = () => {
    if (started) return;
    started = true;
    const t0 = performance.now();
    // Fester Stopp nach exakt 5,0 s – unabhängig von Bildwiederholrate und Tippen
    stopTimer = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, CLIP_SECONDS * 1000);
    const tick = () => {
      const el = (performance.now() - t0) / 1000;
      setRing(Math.min(el / CLIP_SECONDS, 1));
      $('shutter-count').textContent = String(Math.max(Math.ceil(CLIP_SECONDS - el), 0));
      if (el < CLIP_SECONDS) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  };

  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.onstart = begin;
  recorder.onstop = () => {
    resetShutter();
    clipBlob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/mp4' });
    clipSource = 'camera';
    showPreview();
  };
  recorder.onerror = () => {
    resetShutter();
    recState = 'idle';
    toast('Aufnahme fehlgeschlagen. Bitte nochmal.');
  };
  // Ohne Timeslice: Safari liefert die Daten erst beim Stopp – das vermeidet den bekannten Chunk-Bug
  recorder.start();
  setTimeout(begin, 400);   // falls onstart ausbleibt
}

function showPreview() {
  recState = 'review';
  stopStream();
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  clipUrl = URL.createObjectURL(clipBlob);
  const v = $('playback');
  v.src = clipUrl;
  v.classList.toggle('mirrored', clipSource === 'camera' && facing === 'user');
  v.muted = false;
  v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
  const mb = (clipBlob.size / 1024 / 1024).toFixed(2);
  const fmtName = (clipBlob.type || 'video').split(';')[0].replace('video/', '').toUpperCase();
  $('clip-meta').textContent = `${CLIP_SECONDS} Sek · ${mb} MB · ${fmtName}`;
  $('btn-upload').disabled = false;
  $('btn-upload').textContent = 'Hochladen';
  camMode('review');
}

async function upload() {
  if (recState !== 'review' || !clipBlob) return;
  recState = 'uploading';
  const btn = $('btn-upload');
  btn.disabled = true;
  $('btn-retake').disabled = true;
  btn.textContent = 'Lädt hoch …';
  try {
    await api.uploadClip(state.roomId, clipBlob);
    recState = 'review';
    closeCamera();
    toast('Hochgeladen ✓');
    await refreshToday();
  } catch (e) {
    recState = 'review';
    const msg = errMsg(e);
    toast(msg, 5000);
    if (/schon|vorbei/.test(msg)) {
      closeCamera();
      refreshToday();
    } else {
      btn.disabled = false;
      btn.textContent = 'Nochmal versuchen';
    }
  } finally {
    $('btn-retake').disabled = false;
  }
}

$('btn-record-open').addEventListener('click', openCamera);
$('btn-cam-close').addEventListener('click', closeCamera);
$('btn-cam-flip').addEventListener('click', () => {
  if (recState !== 'idle') return;
  facing = facing === 'user' ? 'environment' : 'user';
  startStream();
});
$('btn-shutter').addEventListener('pointerdown', (e) => { e.preventDefault(); startRecording(); });
$('btn-shutter').addEventListener('click', (e) => { if (e.detail === 0) startRecording(); });   // Tastatur
$('btn-retake').addEventListener('click', () => {
  if (recState === 'uploading') return;
  $('playback').pause();
  recState = 'idle';
  camMode('live');
  startStream();
});
$('btn-upload').addEventListener('click', upload);

// Fallback: Kamera des Handys (capture → direkt die Kamera, keine Mediathek)
const MAX_FILE_AGE_MS = 10 * 60 * 1000;
$('btn-cam-file').addEventListener('click', () => {
  if (recState !== 'idle') return;
  $('file-input').setAttribute('capture', facing === 'user' ? 'user' : 'environment');
  $('file-input').click();
});
$('file-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('video/')) return toast('Bitte ein Video aufnehmen.');
  // Falls ein Browser doch die Mediathek anbietet: nur frisch aufgenommene Videos
  if (!file.lastModified || Date.now() - file.lastModified > MAX_FILE_AGE_MS) {
    return toast('Nur Videos, die du gerade aufnimmst. Aus der Mediathek geht nicht.', 4500);
  }
  if (file.size > 50 * 1024 * 1024) return toast('Das Video ist zu groß (max. 50 MB).');
  const probe = document.createElement('video');
  probe.preload = 'metadata';
  probe.onloadedmetadata = () => {
    if (probe.duration > CLIP_SECONDS + 1.5 && Number.isFinite(probe.duration)) {
      toast('Länger als 5 Sekunden – im Film laufen nur die ersten 5.', 4500);
    }
    URL.revokeObjectURL(probe.src);
  };
  probe.src = URL.createObjectURL(file);
  clipBlob = file;
  clipSource = 'file';
  showPreview();
});

// =====================================================================
// Login & Start
// =====================================================================
function showLogin() {
  $('install-hint').hidden = !(isIOS && !isStandalone);
  show('login');
}

$('login-code').addEventListener('input', (e) => {
  const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  e.target.value = raw.length > 2 ? `${raw.slice(0, 2)}-${raw.slice(2)}` : raw;
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('login-name').value.trim();
  const code = $('login-code').value.trim();
  if (!name || !code) return toast('Bitte Vorname und Code eingeben.');
  const btn = $('btn-login');
  btn.disabled = true;
  btn.textContent = 'Anmelden …';
  try {
    await api.login(name, code);
    $('login-code').value = '';
    await enterApp();
  } catch (err) {
    toast(errMsg(err), 4500);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Anmelden';
  }
});

async function reloadMe(keepRoom = false) {
  state.me = await api.me();
  if (!state.me) return;
  const ids = state.me.rooms.map((r) => r.id);
  const wanted = keepRoom ? state.roomId : store.get('clips.room');
  state.roomId = ids.includes(wanted) ? wanted : (ids[0] || null);
  renderHeader();
}

async function enterApp() {
  await reloadMe();
  if (!state.me) return showLogin();
  show('main');
  tabSpring.set(0);
  state.tab = 0;
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === '0')));
  await refreshToday();
  refreshFilms();                // Filme im Hintergrund vorladen → Filme-Tab startet sofort mit Ton
  renderPush();
  syncPush().catch(() => {});
  if (!state.me.tutorial_seen) setTimeout(openTutorial, 450);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return feedPause();
  if (!state.me) return;
  refreshToday();
  if (state.tab === 1) refreshFilms();
});

(async function boot() {
  try {
    await api.ensureSession();
    await enterApp();
  } catch (e) {
    console.error(e);
    showLogin();
    toast(errMsg(e), 5000);
  }
})();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Nur lokal beim Entwickeln: Testzugriff ohne Login (auf GitHub Pages nie aktiv)
if (location.hostname === 'localhost') {
  window.__clips = { state, renderFilms, setTab, urlCache, show, openVote, feedSkip, renderPush, startStream };
}
