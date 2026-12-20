-- =====================================================================
-- Clips – Update 009: Push-Erinnerungen pro Zeitfenster
-- Jede Minute prüft push_tick(), ob in einem Raum etwas fällig ist, und
-- weckt dann die Edge Function "push" (supabase/functions/push).
--   start: Fenster beginnt            → alle
--   mid:   Halbzeit (freiwillig)      → nur wer noch keinen Clip hat
--   end:   15 Minuten vor Schluss     → nur wer noch keinen Clip hat
-- =====================================================================
create table if not exists public.push_subs (
  endpoint   text primary key,
  account_id uuid not null references public.accounts(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  mid        boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_account_idx on public.push_subs(account_id);

create table if not exists public.push_jobs (
  room_id    uuid not null references public.rooms(id) on delete cascade,
  day        date not null,
  slot       smallint not null,
  kind       text not null check (kind in ('start', 'mid', 'end')),
  ends       smallint not null,
  created_at timestamptz not null default now(),
  done_at    timestamptz,
  primary key (room_id, day, slot, kind)
);

-- Schlüssel: erzeugt die Edge Function beim ersten Aufruf selbst
create table if not exists public.push_config (
  id            boolean primary key default true check (id),
  secret        text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  vapid_public  text,
  vapid_private text
);
insert into public.push_config default values on conflict do nothing;

alter table public.push_subs   enable row level security;
alter table public.push_jobs   enable row level security;
alter table public.push_config enable row level security;
revoke all on public.push_subs, public.push_jobs, public.push_config from anon, authenticated;
grant select, delete on public.push_subs to service_role;
grant select, update on public.push_config to service_role;

-- ---------- App ----------
create or replace function public.push_key()
returns text language sql stable security definer set search_path = public as $$
  select vapid_public from public.push_config where public.current_account_id() is not null
$$;

create or replace function public.push_save(p_endpoint text, p_p256dh text, p_auth text, p_mid boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_acc uuid := public.current_account_id();
begin
  if v_acc is null then raise exception 'Bitte neu anmelden.'; end if;
  -- nur echte Push-Dienste, damit niemand die Function auf fremde Adressen lenkt
  if p_endpoint !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)/'
     or length(p_endpoint) > 1000 or length(p_p256dh) > 200 or length(p_auth) > 100 then
    raise exception 'Dieser Browser wird für Erinnerungen nicht unterstützt.';
  end if;
  insert into public.push_subs (endpoint, account_id, p256dh, auth, mid)
  values (p_endpoint, v_acc, p_p256dh, p_auth, coalesce(p_mid, false))
  on conflict (endpoint) do update set account_id = excluded.account_id, p256dh = excluded.p256dh,
    auth = excluded.auth, mid = excluded.mid;
end $$;

create or replace function public.push_remove(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subs where endpoint = p_endpoint and account_id = public.current_account_id()
$$;

-- ---------- Versand ----------
create or replace function public.push_tick()
returns int language plpgsql security definer set search_path = public as $$
declare
  t timestamp := now() at time zone 'Europe/Berlin';
  m int := extract(hour from t)::int * 60 + extract(minute from t)::int;
  n int;
begin
  insert into public.push_jobs (room_id, day, slot, kind, ends)
  select r.id, t::date, s.slot, k.kind, w.mins[2 * s.slot]
    from public.rooms r
    cross join lateral (select public.room_windows(r.id, t::date) as mins) w
    cross join generate_series(1, 3) as s(slot)
    cross join lateral (values
      ('start', w.mins[2 * s.slot - 1]::int),
      ('mid',   case when w.mins[2 * s.slot] - w.mins[2 * s.slot - 1] >= 60
                     then (w.mins[2 * s.slot] + w.mins[2 * s.slot - 1]) / 2 end),
      ('end',   case when w.mins[2 * s.slot] - w.mins[2 * s.slot - 1] >= 30
                     then w.mins[2 * s.slot] - 15 end)) as k(kind, at)
   where m >= k.at and m < k.at + 8          -- kurze Aussetzer werden nachgeholt, Altes nicht
  on conflict do nothing;
  get diagnostics n = row_count;
  if n > 0 then
    perform net.http_post(
      url     := 'https://xcaoqjwduarajugbkzyl.supabase.co/functions/v1/push',
      headers := jsonb_build_object('Content-Type', 'application/json',
                   'x-push-secret', (select secret from public.push_config)),
      body    := '{}'::jsonb);
    delete from public.push_jobs where day < t::date - 7;
  end if;
  return n;
end $$;

-- Holt fällige Nachrichten genau einmal ab. Gleiche Fenster in mehreren Räumen → eine Nachricht.
create or replace function public.push_take()
returns table (endpoint text, p256dh text, auth text, kind text, slot smallint, ends smallint, rooms text)
language sql security definer set search_path = public as $$
  with j as (
    update public.push_jobs set done_at = now()
     where done_at is null and created_at > now() - interval '10 minutes' returning *
  )
  select p.endpoint, p.p256dh, p.auth, j.kind, j.slot, j.ends, string_agg(r.name, ', ' order by r.name)
    from j
    join public.rooms r on r.id = j.room_id
    join public.room_members rm on rm.room_id = j.room_id
    join public.push_subs p on p.account_id = rm.account_id
   where (j.kind = 'start' or not exists (select 1 from public.clips c
            where c.room_id = j.room_id and c.account_id = rm.account_id and c.day = j.day and c.slot = j.slot))
     and (j.kind <> 'mid' or p.mid)
   group by p.endpoint, p.p256dh, p.auth, j.kind, j.slot, j.ends
$$;

revoke execute on function public.push_key(), public.push_save(text, text, text, boolean), public.push_remove(text),
  public.push_tick(), public.push_take() from public, anon, authenticated;
grant execute on function public.push_key(), public.push_save(text, text, text, boolean), public.push_remove(text) to authenticated;
grant execute on function public.push_take() to service_role;

select cron.unschedule(jobname) from cron.job where jobname = 'push-erinnerungen';
select cron.schedule('push-erinnerungen', '* * * * *', 'select public.push_tick()');
