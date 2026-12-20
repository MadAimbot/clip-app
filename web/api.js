// Verbindung zu Supabase: Sitzung, Login, Räume, Upload, Filme, Admin.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY, TIME_ZONE } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

// Deutsche Zeit, egal wo das Handy gerade ist
export function berlinNow(d = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(d).map((x) => [x.type, x.value])
  );
  const h = Number(p.hour), m = Number(p.minute), s = Number(p.second);
  return { date: `${p.year}-${p.month}-${p.day}`, h, m, s, sec: h * 3600 + m * 60 + s };
}

async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  if (data && typeof data === 'object' && data.error) throw new Error(data.error);
  return data;
}

// Jedes Gerät hat eine unsichtbare anonyme Sitzung. Zugriff gibt es erst,
// wenn sie per Name + persönlichem Code mit einem Account verknüpft ist.
export async function ensureSession() {
  const { data } = await sb.auth.getSession();
  if (data.session) return;
  const { error } = await sb.auth.signInAnonymously();
  if (error) throw error;
}

export const me = () => rpc('me');
export const login = (name, code) => rpc('login', { p_name: name, p_code: code });
export const logout = () => rpc('logout');
export const setTutorialSeen = () => rpc('set_tutorial_seen');
export const roomToday = (roomId) => rpc('room_today', { p_room: roomId });

export async function uploadClip(roomId, blob) {
  const t = await rpc('clip_target', { p_room: roomId });
  const contentType = (blob.type || 'video/mp4').split(';')[0];
  const ext = contentType.includes('webm') ? 'webm' : contentType.includes('quicktime') ? 'mov' : 'mp4';
  const path = `${t.room_id}/${t.day}/${t.slot}/${t.account_id}.${ext}`;
  const { error } = await sb.storage.from('clips').upload(path, blob, { upsert: false, contentType });
  if (error) {
    if (/exists|duplicate|security policy/i.test(error.message)) throw new Error('Du hast in diesem Fenster schon einen Clip.');
    throw new Error(error.message);
  }
  await rpc('register_clip', { p_path: path, p_mime: contentType });
}

export async function listFilms(roomId) {
  const [days, years] = await Promise.all([
    sb.from('daily_films').select('day, storage_path, duration_s, participants, meta')
      .eq('room_id', roomId).order('day', { ascending: false }).limit(5),
    sb.from('year_films').select('year, storage_path, duration_s')
      .eq('room_id', roomId).order('year', { ascending: false }),
  ]);
  if (days.error) throw new Error(days.error.message);
  if (years.error) throw new Error(years.error.message);
  return { days: days.data, years: years.data };
}

export async function filmUrl(path) {
  const { data, error } = await sb.storage.from('films').createSignedUrl(path, 3600);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

export const myVotes = (roomId) => rpc('my_votes', { p_room: roomId });
export const setVote = (clipId, on) => rpc('set_vote', { p_clip: clipId, p_on: on });

// ---------- Push ----------
export const pushKey = () => rpc('push_key');
export const pushSave = (endpoint, p256dh, auth, mid) =>
  rpc('push_save', { p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth, p_mid: mid });
export const pushRemove = (endpoint) => rpc('push_remove', { p_endpoint: endpoint });

// ---------- Admin ----------
export const adminOverview = () => rpc('admin_overview');
export const adminCreateRoom = (name) => rpc('admin_create_room', { p_name: name });
export const adminCreateAccount = (name, color, roomIds) =>
  rpc('admin_create_account', { p_name: name, p_color: color, p_room_ids: roomIds });
export const adminSetAccountRooms = (accountId, roomIds) =>
  rpc('admin_set_account_rooms', { p_account: accountId, p_room_ids: roomIds });
export const adminResetCode = (accountId) => rpc('admin_reset_code', { p_account: accountId });
export const adminSetRoomWindows = (roomId, mins) =>
  rpc('admin_set_room_windows', { p_room: roomId, p_mins: mins });
