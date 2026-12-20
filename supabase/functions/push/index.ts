// Verschickt fällige Push-Erinnerungen. Wird von push_tick() (SQL 009) geweckt.
// Die Schlüssel liegen in public.push_config und werden beim ersten Aufruf hier erzeugt.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import webpush from 'npm:web-push@3.6.7';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
const LABELS = ['', 'Mittags', 'Nachmittags', 'Abends'];
const hm = (m: number) => `${Math.floor(m / 60)}${m % 60 ? ':' + String(m % 60).padStart(2, '0') : ''}`;

function message(j: { kind: string; slot: number; ends: number; rooms: string }) {
  const label = LABELS[j.slot];
  const end = hm(j.ends);
  if (j.kind === 'start') return { title: `${label} ist offen`, body: `Du kannst bis ${end} Uhr deinen Clip hochladen. (${j.rooms})` };
  if (j.kind === 'mid') return { title: 'Dein Clip fehlt noch', body: `${label} läuft noch bis ${end} Uhr. (${j.rooms})` };
  return { title: 'Noch 15 Minuten', body: `${label} endet um ${end} Uhr und dein Clip fehlt noch. (${j.rooms})` };
}

Deno.serve(async (req) => {
  const { data: cfg, error } = await sb.from('push_config').select('*').single();
  if (error) return new Response('config', { status: 500 });
  if (req.headers.get('x-push-secret') !== cfg.secret) return new Response('forbidden', { status: 403 });

  if (!cfg.vapid_private) {
    const k = webpush.generateVAPIDKeys();
    const { error: e } = await sb.from('push_config')
      .update({ vapid_public: k.publicKey, vapid_private: k.privateKey }).eq('id', true).is('vapid_private', null);
    if (e) return new Response('keys', { status: 500 });
    return Response.json({ keys: 'created' });
  }

  const { data: jobs, error: e2 } = await sb.rpc('push_take');
  if (e2) return new Response('take', { status: 500 });
  const opts = {
    vapidDetails: { subject: 'https://madaimbot.github.io/clip-app/', publicKey: cfg.vapid_public, privateKey: cfg.vapid_private },
    TTL: 15 * 60, urgency: 'high' as const,
  };
  const codes: Record<string, number> = {};
  await Promise.all((jobs ?? []).map(async (j: any) => {
    const payload = JSON.stringify({ ...message(j), tag: `slot-${j.slot}` });
    try {
      const r = await webpush.sendNotification({ endpoint: j.endpoint, keys: { p256dh: j.p256dh, auth: j.auth } }, payload, opts);
      codes[r.statusCode] = (codes[r.statusCode] ?? 0) + 1;
    } catch (err: any) {
      const c = err?.statusCode ?? 'error';
      codes[c] = (codes[c] ?? 0) + 1;
      if (c === 404 || c === 410) await sb.from('push_subs').delete().eq('endpoint', j.endpoint);   // abgemeldetes Gerät
    }
  }));
  return Response.json({ sent: codes });
});
