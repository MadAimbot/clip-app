// Verbindung zu Supabase: Anmeldung, Gruppe, Hochladen.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY, TIME_ZONE } from './config.js';

export const configured = !SUPABASE_URL.includes('HIER') && !SUPABASE_KEY.includes('HIER');

const sb = configured
  ? createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    })
  : null;

// Aktuelles Datum/Uhrzeit in deutscher Zeit – egal, wo das Handy gerade ist.
export function berlinNow(d = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIME_ZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  );
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

// Jedes Gerät bekommt automatisch ein anonymes Konto. Wer es ist, ergibt sich
// erst beim Beitreten (Name + PIN).
export async function ensureSession() {
  const { data } = await sb.auth.getSession();
  if (data.session) return data.session.user;
  const { data: res, error } = await sb.auth.signInAnonymously();
  if (error) throw error;
  return res.user;
}

export async function getMe() {
  const { data: s } = await sb.auth.getSession();
  const uid = s.session?.user.id;
  if (!uid) return null;
  const { data, error } = await sb
    .from('members')
    .select('id, group_id, name')
    .eq('user_id', uid)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function join(code, name, pin) {
  const { data, error } = await sb.rpc('join_group', { p_code: code, p_name: name, p_pin: pin });
  if (error) throw error;
  if (data.error) throw new Error(data.error);
  return data.member;
}

// Mitglieder + wer heute in welchem Fenster schon etwas hochgeladen hat
export async function todayStatus() {
  const day = berlinNow().date;
  const [members, clips] = await Promise.all([
    sb.from('members').select('id, name').order('created_at'),
    sb.from('clips').select('member_id, slot').eq('day', day),
  ]);
  if (members.error) throw members.error;
  if (clips.error) throw clips.error;
  const done = new Set(clips.data.map((c) => `${c.member_id}:${c.slot}`));
  return members.data.map((m) => ({
    ...m,
    slots: [1, 2, 3].map((s) => done.has(`${m.id}:${s}`)),
  }));
}

export async function uploadClip(blob) {
  const { data: t, error: e1 } = await sb.rpc('clip_target');
  if (e1) throw e1;

  const contentType = (blob.type || 'video/mp4').split(';')[0];
  const ext = contentType.includes('webm') ? 'webm' : contentType.includes('quicktime') ? 'mov' : 'mp4';
  const path = `${t.group_id}/${t.day}/${t.slot}/${t.member_id}.${ext}`;

  const { error: e2 } = await sb.storage.from('clips').upload(path, blob, { upsert: true, contentType });
  if (e2) throw e2;

  const { error: e3 } = await sb.rpc('register_clip', { p_path: path, p_mime: contentType });
  if (e3) throw e3;

  return t;
}
