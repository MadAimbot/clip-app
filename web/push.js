// Push-Erinnerungen: Anmeldung dieses Geräts (Versand: supabase/functions/push).
import * as api from './api.js';

const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* privater Modus */ } };

export const pushSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const pushOn = () => pushSupported() && Notification.permission === 'granted' && get('clips.push') === 'on';
export const pushMid = () => get('clips.push.mid') === 'on';

function keyBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '='));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function subscribe(mid) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const key = await api.pushKey();
    if (!key) throw new Error('Erinnerungen sind gerade nicht verfügbar.');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  }
  const j = sub.toJSON();
  await api.pushSave(j.endpoint, j.keys.p256dh, j.keys.auth, mid);
}

// Muss direkt aus einem Antippen heraus aufgerufen werden (iOS fragt sonst nicht)
export async function enablePush() {
  const p = await Notification.requestPermission();
  if (p !== 'granted') {
    throw new Error('Mitteilungen sind für Clips blockiert. Du kannst sie in den Einstellungen deines Handys erlauben.');
  }
  await subscribe(pushMid());
  set('clips.push', 'on');
}

export async function setPushMid(on) {
  await subscribe(on);
  set('clips.push.mid', on ? 'on' : 'off');
}

async function removeSub() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  await api.pushRemove(sub.endpoint);
  await sub.unsubscribe();
}

export async function disablePush() {
  await removeSub();
  set('clips.push', 'off');
}

// Beim Start: Adresse auffrischen (kann sich ändern) und dem aktuellen Account zuordnen
export async function syncPush() {
  if (pushOn()) await subscribe(pushMid());
}

// Beim Abmelden: Gerät abmelden, Einstellung für den nächsten Login merken
export async function detachPush() {
  if (pushOn()) await removeSub();
}
