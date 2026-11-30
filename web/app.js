// Clips – Web-App
import { CLIP_SECONDS, WINDOWS } from './config.js';
import * as api from './api.js';

// ---------- Hilfen ----------
const $ = (id) => document.getElementById(id);

function show(screen) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  $(`screen-${screen}`).classList.add('active');
}

let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function errMsg(err) {
  const m = err?.message || String(err);
  if (/fetch|network/i.test(m)) return 'Keine Verbindung. Bitte später nochmal versuchen.';
  return m;
}

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function currentWindow() {
  const { hour, minute } = api.berlinNow();
  const h = hour + minute / 60;
  const idx = WINDOWS.findIndex((w) => h >= w.start && h < w.end);
  return idx === -1 ? null : { index: idx, ...WINDOWS[idx] };
}

// ---------- Zustand ----------
let me = null;
let status = []; // [{id, name, slots:[bool,bool,bool]}]

// ---------- Start ----------
function renderHome() {
  const w = currentWindow();
  const btn = $('btn-open-camera');
  const hint = $('record-hint');

  if (w) {
    $('window-info').textContent = `Fenster ${w.index + 1} von 3 läuft – bis ${w.end}:00 Uhr`;
    btn.disabled = false;
    const mine = status.find((m) => m.id === me?.id);
    hint.textContent = mine?.slots[w.index]
      ? 'Erledigt ✔ – neu aufnehmen ersetzt deinen Clip'
      : 'Tippe, um deinen 5-Sekunden-Clip aufzunehmen';
  } else {
    const { hour } = api.berlinNow();
    const next = WINDOWS.find((x) => x.start > hour);
    $('window-info').textContent = next
      ? `Nächstes Fenster ab ${next.start}:00 Uhr`
      : `Für heute ist Schluss – morgen ab ${WINDOWS[0].start}:00 Uhr`;
    btn.disabled = !!me; // ohne Gruppe (Testmodus) darf man trotzdem aufnehmen
    hint.textContent = me ? 'Gerade läuft kein Zeitfenster' : 'Testmodus – noch ohne Server';
  }

  const ul = $('members');
  ul.innerHTML = '';
  for (const m of status) {
    const li = document.createElement('li');
    if (m.id === me?.id) li.classList.add('me');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = m.name;
    const dots = document.createElement('span');
    dots.className = 'slots';
    m.slots.forEach((done, i) => {
      const d = document.createElement('i');
      if (done) d.classList.add('done');
      if (w && w.index === i) d.classList.add('now');
      dots.append(d);
    });
    li.append(name, dots);
    ul.append(li);
  }
}

async function refreshStatus() {
  if (!me) return renderHome();
  try {
    status = await api.todayStatus();
  } catch (e) {
    console.error(e);
  }
  renderHome();
}

// ---------- Beitreten ----------
function showJoin() {
  $('install-hint').hidden = !(isIOS && !isStandalone);
  const code = new URLSearchParams(location.search).get('code');
  if (code) $('join-code').value = code.toUpperCase();
  show('join');
}

$('join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('btn-join');
  btn.disabled = true;
  btn.textContent = 'Moment …';
  try {
    me = await api.join($('join-code').value, $('join-name').value, $('join-pin').value);
    toast(`Willkommen, ${me.name}!`);
    show('home');
    await refreshStatus();
  } catch (err) {
    toast(errMsg(err), 5000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Beitreten';
  }
});

// ---------- Kamera ----------
let stream = null;
let facing = 'user'; // 'user' = Selfie, 'environment' = Rückkamera
let recorder = null;
let clipBlob = null;
let clipUrl = null;

// iPhone (Safari) nimmt nur MP4 auf, Android/Chrome meist beides.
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

async function openCamera() {
  show('camera');
  $('cam-error').hidden = true;
  stopStream();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: facing,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 30 },
      },
      audio: true,
    });
    const live = $('live');
    live.srcObject = stream;
    live.classList.toggle('mirrored', facing === 'user');
    await live.play().catch(() => {});
  } catch (err) {
    console.error(err);
    const e = $('cam-error');
    e.hidden = false;
    e.textContent =
      err.name === 'NotAllowedError'
        ? 'Kein Zugriff auf Kamera/Mikrofon. Bitte in den Einstellungen erlauben.'
        : `Kamera konnte nicht gestartet werden (${err.name}).`;
  }
}

function stopStream() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}

function closeCamera() {
  if (recorder && recorder.state === 'recording') recorder.stop();
  stopStream();
  show('home');
}

function setProgress(fraction) {
  $('ring-progress').style.strokeDashoffset = String(283 * (1 - fraction));
}

function startRecording() {
  if (!stream || (recorder && recorder.state === 'recording')) return;

  const mimeType = pickMimeType();
  const chunks = [];
  try {
    recorder = new MediaRecorder(stream, {
      ...(mimeType && { mimeType }),
      videoBitsPerSecond: 1_200_000, // ~1 MB pro 5-Sekunden-Clip
      audioBitsPerSecond: 64_000,
    });
  } catch (err) {
    console.error(err);
    toast('Aufnahme wird auf diesem Gerät nicht unterstützt.');
    return;
  }

  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    clipBlob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/mp4' });
    showPreview();
  };

  $('btn-record').classList.add('recording');
  $('btn-flip').disabled = true;
  $('btn-close-camera').disabled = true;

  recorder.start(250);
  const t0 = performance.now();

  const tick = () => {
    const elapsed = (performance.now() - t0) / 1000;
    setProgress(Math.min(elapsed / CLIP_SECONDS, 1));
    $('countdown').textContent = String(Math.max(Math.ceil(CLIP_SECONDS - elapsed), 0));
    if (elapsed >= CLIP_SECONDS) {
      if (recorder.state === 'recording') recorder.stop();
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function resetRecordUi() {
  $('btn-record').classList.remove('recording');
  $('countdown').textContent = '';
  $('btn-flip').disabled = false;
  $('btn-close-camera').disabled = false;
  setProgress(0);
}

// ---------- Vorschau ----------
function showPreview() {
  resetRecordUi();
  stopStream();
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  clipUrl = URL.createObjectURL(clipBlob);

  const v = $('playback');
  v.src = clipUrl;
  v.classList.toggle('mirrored', facing === 'user');
  v.muted = false;
  v.play().catch(() => {
    v.muted = true; // iOS spielt ohne Tippen manchmal nur stumm ab
    v.play().catch(() => {});
  });

  const mb = (clipBlob.size / 1024 / 1024).toFixed(2);
  const fmt = clipBlob.type.split(';')[0].replace('video/', '').toUpperCase();
  $('clip-meta').textContent = `${CLIP_SECONDS} Sek. · ${mb} MB · ${fmt}`;
  $('btn-upload').disabled = false;
  $('btn-upload').textContent = 'Hochladen';
  show('preview');
}

function retake() {
  $('playback').pause();
  openCamera();
}

async function upload() {
  if (!me) {
    toast('Testmodus: Supabase ist noch nicht eingerichtet.');
    return;
  }
  const btn = $('btn-upload');
  btn.disabled = true;
  btn.textContent = 'Lädt hoch …';
  try {
    await api.uploadClip(clipBlob);
    $('playback').pause();
    toast('Hochgeladen ✔');
    show('home');
    await refreshStatus();
  } catch (err) {
    console.error(err);
    toast(errMsg(err), 5000);
    btn.disabled = false;
    btn.textContent = 'Nochmal versuchen';
  }
}

// ---------- Ereignisse ----------
$('btn-open-camera').addEventListener('click', openCamera);
$('btn-close-camera').addEventListener('click', closeCamera);
$('btn-flip').addEventListener('click', () => {
  facing = facing === 'user' ? 'environment' : 'user';
  openCamera();
});
$('btn-record').addEventListener('click', startRecording);
$('btn-retake').addEventListener('click', retake);
$('btn-upload').addEventListener('click', upload);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && $('screen-home').classList.contains('active')) {
    refreshStatus();
  }
});
setInterval(() => $('screen-home').classList.contains('active') && renderHome(), 60_000);

// ---------- Hochfahren ----------
async function boot() {
  if (!api.configured) {
    show('home');
    renderHome();
    return;
  }
  try {
    await api.ensureSession();
    me = await api.getMe();
  } catch (err) {
    console.error(err);
    show('home');
    renderHome();
    toast(errMsg(err), 6000);
    return;
  }
  if (!me) return showJoin();
  show('home');
  await refreshStatus();
}

boot();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW:', e));
}
