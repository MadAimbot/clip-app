-- =====================================================================
-- Clips – Update 006: Upload-Zeiten pro Raum (vom Admin einstellbar)
-- Immer 3 Fenster, frei verschiebbar, spätestens bis 23:00 Uhr.
-- Änderungen gelten ab dem nächsten Tag (der laufende Tag bleibt unverändert).
-- Gefahrlos wiederholbar.
-- =====================================================================
begin;

-- Zeitplan je Raum: {Start1, Ende1, Start2, Ende2, Start3, Ende3} in Minuten ab Mitternacht
create table if not exists public.room_schedules (
  room_id    uuid not null references public.rooms(id) on delete cascade,
  valid_from date not null,
  mins       smallint[] not null check (array_length(mins, 1) = 6),
  created_at timestamptz not null default now(),
  primary key (room_id, valid_from)
);
alter table public.room_schedules enable row level security;   -- nur über Funktionen
grant select on public.room_schedules to service_role;          -- Mac-/GitHub-Skript

create or replace function public.default_windows()
returns smallint[] language sql immutable set search_path = public as $$
  select '{720,900,960,1140,1200,1380}'::smallint[]   -- 12–15, 16–19, 20–23 Uhr
$$;

-- Gültige Fenster eines Raums an einem Tag
create or replace function public.room_windows(p_room uuid, p_day date)
returns smallint[] language sql stable security definer set search_path = public as $$
  select coalesce(
    (select s.mins from public.room_schedules s
      where s.room_id = p_room and s.valid_from <= p_day
      order by s.valid_from desc limit 1),
    public.default_windows())
$$;

-- Welches Fenster (1–3) läuft in einem Raum zu einem Zeitpunkt? null = keins
create or replace function public.room_slot(p_room uuid, ts timestamptz)
returns smallint language plpgsql stable security definer set search_path = public as $$
declare
  local timestamp := ts at time zone 'Europe/Berlin';
  m int := extract(hour from local)::int * 60 + extract(minute from local)::int;
  w smallint[] := public.room_windows(p_room, local::date);
begin
  for i in 1..3 loop
    if m >= w[2*i-1] and m < w[2*i] then return i; end if;
  end loop;
  return null;
end $$;

-- Upload-Ziel: jetzt raumabhängig
create or replace function public.clip_target(p_room uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_acc  uuid := public.current_account_id();
  v_slot smallint := public.room_slot(p_room, now());
  v_day  date := (now() at time zone 'Europe/Berlin')::date;
begin
  if v_acc is null then raise exception 'Bitte neu anmelden.'; end if;
  if not public.is_room_member(p_room) then raise exception 'Kein Zugriff auf diesen Raum.'; end if;
  if v_slot is null then raise exception 'Gerade läuft kein Zeitfenster.'; end if;
  if exists (select 1 from public.clips where room_id = p_room and account_id = v_acc and day = v_day and slot = v_slot) then
    raise exception 'Du hast in diesem Fenster schon einen Clip.';
  end if;
  return jsonb_build_object('room_id', p_room, 'account_id', v_acc, 'day', v_day, 'slot', v_slot);
end $$;

-- Clip eintragen: Fensterprüfung jetzt raumabhängig (5 Minuten Kulanz bleibt)
create or replace function public.register_clip(p_path text, p_mime text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_acc  uuid := public.current_account_id();
  v_room uuid;
  v_day  date;
  v_slot smallint;
  t      timestamptz := now() - interval '5 minutes';  -- Kulanz für langsame Uploads
begin
  if v_acc is null then raise exception 'Bitte neu anmelden.'; end if;

  v_room := split_part(p_path, '/', 1)::uuid;
  v_day  := split_part(p_path, '/', 2)::date;
  v_slot := split_part(p_path, '/', 3)::smallint;

  if not public.is_room_member(v_room)
     or split_part(split_part(p_path, '/', 4), '.', 1) <> v_acc::text then
    raise exception 'Ungültiger Pfad.';
  end if;

  if not coalesce(
       (v_day = (now() at time zone 'Europe/Berlin')::date and v_slot = public.room_slot(v_room, now()))
    or (v_day = (t at time zone 'Europe/Berlin')::date and v_slot = public.room_slot(v_room, t)),
    false) then
    raise exception 'Das Zeitfenster ist schon vorbei.';
  end if;

  if not exists (select 1 from storage.objects where bucket_id = 'clips' and name = p_path) then
    raise exception 'Datei nicht gefunden.';
  end if;

  begin
    insert into public.clips (room_id, account_id, day, slot, storage_path, mime)
    values (v_room, v_acc, v_day, v_slot, p_path, p_mime);
  exception when unique_violation then
    raise exception 'Du hast in diesem Fenster schon einen Clip.';
  end;
end $$;

-- Heute im Raum: liefert jetzt auch die Fenster von heute und morgen
create or replace function public.room_today(p_room uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_day date := (now() at time zone 'Europe/Berlin')::date;
begin
  if not public.is_room_member(p_room) then
    raise exception 'Kein Zugriff auf diesen Raum.';
  end if;
  return jsonb_build_object(
    'day', v_day,
    'windows', to_jsonb(public.room_windows(p_room, v_day)),
    'windows_tomorrow', to_jsonb(public.room_windows(p_room, v_day + 1)),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'color', a.color,
        'slots', (
          select jsonb_agg(exists (
            select 1 from public.clips c
            where c.room_id = p_room and c.account_id = a.id and c.day = v_day and c.slot = s
          ) order by s)
          from generate_series(1, 3) s
        )
      ) order by lower(a.name))
      from public.room_members rm join public.accounts a on a.id = rm.account_id
      where rm.room_id = p_room
    ), '[]'::jsonb)
  );
end $$;

-- Admin-Übersicht: Räume mit heutigen und geplanten Zeiten
create or replace function public.admin_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_day date := (now() at time zone 'Europe/Berlin')::date;
begin
  if not public.is_admin() then raise exception 'Nur für Admins.'; end if;
  return jsonb_build_object(
    'rooms', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'name', r.name,
        'members', (select count(*) from public.room_members rm where rm.room_id = r.id),
        'windows', to_jsonb(public.room_windows(r.id, v_day)),
        'planned', (select jsonb_build_object('from', s.valid_from, 'mins', to_jsonb(s.mins))
                      from public.room_schedules s
                     where s.room_id = r.id and s.valid_from > v_day
                     order by s.valid_from desc limit 1)
      ) order by r.created_at)
      from public.rooms r
    ), '[]'::jsonb),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'color', a.color, 'is_admin', a.is_admin,
        'locked', a.login_fails >= 10,
        'room_ids', coalesce((select jsonb_agg(rm.room_id) from public.room_members rm where rm.account_id = a.id), '[]'::jsonb)
      ) order by a.is_admin desc, lower(a.name))
      from public.accounts a
    ), '[]'::jsonb)
  );
end $$;

-- Admin: Zeiten eines Raums ab morgen ändern
create or replace function public.admin_set_room_windows(p_room uuid, p_mins int[])
returns date language plpgsql security definer set search_path = public as $$
declare
  v_from date := (now() at time zone 'Europe/Berlin')::date + 1;
begin
  if not public.is_admin() then raise exception 'Nur für Admins.'; end if;
  if not exists (select 1 from public.rooms where id = p_room) then raise exception 'Raum nicht gefunden.'; end if;
  if p_mins is null or array_length(p_mins, 1) <> 6 then raise exception 'Bitte alle drei Fenster ausfüllen.'; end if;
  for i in 1..6 loop
    if p_mins[i] is null or p_mins[i] < 0 or p_mins[i] % 5 <> 0 then
      raise exception 'Ungültige Uhrzeit.';
    end if;
  end loop;
  for i in 1..3 loop
    if p_mins[2*i] - p_mins[2*i-1] < 30 then
      raise exception 'Jedes Fenster muss mindestens 30 Minuten lang sein.';
    end if;
  end loop;
  if p_mins[3] < p_mins[2] or p_mins[5] < p_mins[4] then
    raise exception 'Die Fenster dürfen sich nicht überschneiden und müssen der Reihe nach kommen.';
  end if;
  if p_mins[6] > 1380 then raise exception 'Das letzte Fenster muss spätestens um 23:00 Uhr enden.'; end if;

  delete from public.room_schedules where room_id = p_room and valid_from > v_from;
  insert into public.room_schedules (room_id, valid_from, mins)
  values (p_room, v_from, p_mins::smallint[])
  on conflict (room_id, valid_from) do update set mins = excluded.mins, created_at = now();
  return v_from;
end $$;

-- Rechte: nichts öffentlich, App-Funktionen nur für Sitzungen
revoke execute on function public.default_windows(), public.room_windows(uuid, date),
  public.room_slot(uuid, timestamptz), public.admin_set_room_windows(uuid, int[]) from public, anon;
grant execute on function public.admin_set_room_windows(uuid, int[]) to authenticated;
grant execute on function public.room_windows(uuid, date) to service_role;

commit;
