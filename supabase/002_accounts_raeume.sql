-- =====================================================================
-- Clips – Update 002: Accounts, Räume, Admin, strenge 1-Clip-Regel
--
-- ⚠️ NUR EINMAL komplett im Supabase SQL Editor ausführen.
-- Ersetzt das alte Gruppen-Modell aus schema.sql (alte Test-Daten gehen verloren).
-- Start-Accounts legt danach das Mac-Skript an:  python3 mac/clips.py seed
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Altes Modell entfernen
-- ---------------------------------------------------------------------
drop policy if exists "clips: eigenen Clip hochladen" on storage.objects;
drop policy if exists "clips: eigenen Clip ersetzen"  on storage.objects;
drop policy if exists "clips: Gruppe darf ansehen"    on storage.objects;
drop policy if exists "films: Gruppe darf ansehen"    on storage.objects;

drop function if exists public.join_group(text, text, text);
drop function if exists public.clip_target();
drop function if exists public.register_clip(text, text);
drop table    if exists public.daily_films, public.clips, public.members, public.groups cascade;
drop function if exists public.my_group_id();
drop function if exists public.my_member_id();
drop function if exists public.berlin_slot(timestamptz);

-- Einzelclips bis 50 MB (für den Datei-/Systemkamera-Fallback)
update storage.buckets set file_size_limit = 52428800 where id = 'clips';

-- ---------------------------------------------------------------------
-- Tabellen
-- ---------------------------------------------------------------------
create table public.accounts (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(btrim(name)) between 1 and 30),
  color         text not null default '#FFD60A' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  code_hash     text not null,
  is_admin      boolean not null default false,
  tutorial_seen boolean not null default false,
  login_fails   int not null default 0,
  created_at    timestamptz not null default now()
);
create unique index accounts_name_ci on public.accounts (lower(name));

create table public.rooms (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (char_length(btrim(name)) between 1 and 40),
  created_at timestamptz not null default now()
);

create table public.room_members (
  room_id    uuid not null references public.rooms(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  primary key (room_id, account_id)
);

-- Ein Gerät (= anonyme Supabase-Sitzung) gehört nach dem Login zu genau einem Account.
create table public.sessions (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.clips (
  id           uuid primary key default gen_random_uuid(),
  room_id      uuid not null references public.rooms(id) on delete cascade,
  account_id   uuid not null references public.accounts(id) on delete cascade,
  day          date not null,
  slot         smallint not null check (slot between 1 and 3),
  storage_path text not null,
  mime         text,
  audio_rms    numeric,          -- vom Mac-Skript gemessen
  archived_at  timestamptz,      -- gesetzt, sobald lokal archiviert und online gelöscht
  created_at   timestamptz not null default now(),
  unique (room_id, account_id, day, slot)   -- strenge 1-Clip-Sperre
);
create index clips_unarchived on public.clips (room_id, day) where archived_at is null;

create table public.daily_films (
  room_id      uuid not null references public.rooms(id) on delete cascade,
  day          date not null,
  storage_path text not null,
  duration_s   numeric,
  participants int,
  created_at   timestamptz not null default now(),
  primary key (room_id, day)
);

create table public.year_films (
  room_id      uuid not null references public.rooms(id) on delete cascade,
  year         int not null,
  storage_path text not null,
  duration_s   numeric,
  created_at   timestamptz not null default now(),
  primary key (room_id, year)
);

-- ---------------------------------------------------------------------
-- Hilfsfunktionen
-- ---------------------------------------------------------------------

-- Zeitfenster (deutsche Zeit): 1 = 12–15, 2 = 16–19, 3 = 20–23 Uhr, sonst NULL.
-- Muss zu WINDOWS in web/config.js und SLOTS in mac/clips.py passen.
create or replace function public.berlin_slot(ts timestamptz)
returns smallint language sql stable as $$
  select case
    when h >= 12 and h < 15 then 1
    when h >= 16 and h < 19 then 2
    when h >= 20 and h < 23 then 3
  end::smallint
  from (select extract(hour from ts at time zone 'Europe/Berlin')::int as h) x
$$;

create or replace function public.current_account_id()
returns uuid language sql stable security definer set search_path = public as $$
  select account_id from public.sessions where user_id = auth.uid()
$$;

create or replace function public.is_room_member(p_room uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.room_members
    where room_id = p_room and account_id = public.current_account_id()
  )
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.accounts where id = public.current_account_id()), false)
$$;

-- Code normalisieren: "ab-1234" / "AB 1234" / "ab1234" → "AB1234"
create or replace function public.norm_code(p text)
returns text language sql immutable as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

-- Persönlicher Zugangs-Code im Format XX-0000 (ohne verwechselbare I/O)
create or replace function public.gen_access_code()
returns text language plpgsql volatile set search_path = public, extensions as $$
declare
  b bytea := gen_random_bytes(6);
  letters text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
begin
  return substr(letters, get_byte(b, 0) % 24 + 1, 1)
      || substr(letters, get_byte(b, 1) % 24 + 1, 1)
      || '-'
      || lpad(((get_byte(b, 2) * 65536 + get_byte(b, 3) * 256 + get_byte(b, 4)) % 10000)::text, 4, '0');
end $$;

create or replace function public.hash_code(p_code text)
returns text language sql volatile set search_path = public, extensions as $$
  select crypt(public.norm_code(p_code), gen_salt('bf', 10))
$$;

-- ---------------------------------------------------------------------
-- Login / Logout / eigener Account
-- ---------------------------------------------------------------------
create or replace function public.login(p_name text, p_code text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.accounts;
begin
  if auth.uid() is null then
    raise exception 'Keine Sitzung.';
  end if;

  select * into a from public.accounts where lower(name) = lower(btrim(coalesce(p_name, '')));
  if a.id is null then
    return jsonb_build_object('error', 'Name oder Code stimmt nicht.');
  end if;
  if a.login_fails >= 10 then
    return jsonb_build_object('error', 'Account gesperrt. Hol dir beim Admin einen neuen Code.');
  end if;
  if crypt(public.norm_code(p_code), a.code_hash) <> a.code_hash then
    update public.accounts set login_fails = login_fails + 1 where id = a.id;
    return jsonb_build_object('error', 'Name oder Code stimmt nicht.');
  end if;

  update public.accounts set login_fails = 0 where id = a.id;
  insert into public.sessions (user_id, account_id) values (auth.uid(), a.id)
  on conflict (user_id) do update set account_id = excluded.account_id, created_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.logout()
returns void language sql security definer set search_path = public as $$
  delete from public.sessions where user_id = auth.uid()
$$;

create or replace function public.me()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', a.id, 'name', a.name, 'color', a.color,
    'is_admin', a.is_admin, 'tutorial_seen', a.tutorial_seen,
    'rooms', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) order by r.created_at)
      from public.room_members rm join public.rooms r on r.id = rm.room_id
      where rm.account_id = a.id
    ), '[]'::jsonb)
  )
  from public.accounts a
  where a.id = public.current_account_id()
$$;

create or replace function public.set_tutorial_seen()
returns void language sql security definer set search_path = public as $$
  update public.accounts set tutorial_seen = true where id = public.current_account_id()
$$;

-- ---------------------------------------------------------------------
-- Raum: heutiger Stand (wer hat in welchem Fenster schon einen Clip)
-- ---------------------------------------------------------------------
create or replace function public.room_today(p_room uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_day date := (now() at time zone 'Europe/Berlin')::date;
begin
  if not public.is_room_member(p_room) then
    raise exception 'Kein Zugriff auf diesen Raum.';
  end if;
  return jsonb_build_object(
    'day', v_day,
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

-- ---------------------------------------------------------------------
-- Upload: Ziel holen → Datei hochladen → eintragen
-- Pfad: <room_id>/<tag>/<fenster>/<account_id>.<endung>
-- ---------------------------------------------------------------------
create or replace function public.clip_target(p_room uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_acc  uuid := public.current_account_id();
  v_slot smallint := public.berlin_slot(now());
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

create or replace function public.register_clip(p_path text, p_mime text)
returns void
language plpgsql security definer set search_path = public as $$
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
       (v_day = (now() at time zone 'Europe/Berlin')::date and v_slot = public.berlin_slot(now()))
    or (v_day = (t at time zone 'Europe/Berlin')::date and v_slot = public.berlin_slot(t)),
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

-- ---------------------------------------------------------------------
-- Admin (nur is_admin = true)
-- ---------------------------------------------------------------------
create or replace function public.admin_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Nur für Admins.'; end if;
  return jsonb_build_object(
    'rooms', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'name', r.name,
        'members', (select count(*) from public.room_members rm where rm.room_id = r.id)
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

create or replace function public.admin_create_room(p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.is_admin() then raise exception 'Nur für Admins.'; end if;
  insert into public.rooms (name) values (btrim(p_name)) returning id into v_id;
  -- Der Admin ist automatisch in jedem neuen Raum
  insert into public.room_members (room_id, account_id) values (v_id, public.current_account_id());
  return v_id;
exception when unique_violation then
  raise exception 'Einen Raum mit diesem Namen gibt es schon.';
end $$;

create or replace function public.admin_set_account_rooms(p_account uuid, p_room_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Nur für Admins.'; end if;
  delete from public.room_members
   where account_id = p_account and not (room_id = any (coalesce(p_room_ids, '{}')));
  insert into public.room_members (room_id, account_id)
  select r, p_account from unnest(coalesce(p_room_ids, '{}')) r
  on conflict do nothing;
end $$;

create or replace function public.admin_create_account(p_name text, p_color text, p_room_ids uuid[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_code text := public.gen_access_code();
  v_id   uuid;
begin
  if not public.is_admin() then raise exception 'Nur für Admins.'; end if;
  insert into public.accounts (name, color, code_hash)
  values (btrim(p_name), coalesce(p_color, '#FFD60A'), public.hash_code(v_code))
  returning id into v_id;
  perform public.admin_set_account_rooms(v_id, p_room_ids);
  return jsonb_build_object('id', v_id, 'name', btrim(p_name), 'code', v_code);
exception when unique_violation then
  raise exception 'Einen Account mit diesem Namen gibt es schon.';
end $$;

-- Neuer Code: alter Code und alle Sitzungen des Accounts werden sofort ungültig
create or replace function public.admin_reset_code(p_account uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_code text := public.gen_access_code();
  v_name text;
begin
  if not public.is_admin() then raise exception 'Nur für Admins.'; end if;
  update public.accounts set code_hash = public.hash_code(v_code), login_fails = 0
   where id = p_account returning name into v_name;
  if v_name is null then raise exception 'Account nicht gefunden.'; end if;
  delete from public.sessions where account_id = p_account and user_id <> auth.uid();
  return jsonb_build_object('id', p_account, 'name', v_name, 'code', v_code);
end $$;

-- ---------------------------------------------------------------------
-- Nur für das Mac-Skript (Service-Role-Key): Start-Accounts anlegen
-- ---------------------------------------------------------------------
create or replace function public.seed_account(p_name text, p_color text, p_code text, p_is_admin boolean, p_room text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_room uuid; v_acc uuid;
begin
  insert into public.rooms (name) values (btrim(p_room)) on conflict (name) do nothing;
  select id into v_room from public.rooms where name = btrim(p_room);
  insert into public.accounts (name, color, code_hash, is_admin)
  values (btrim(p_name), p_color, public.hash_code(p_code), p_is_admin)
  returning id into v_acc;
  insert into public.room_members (room_id, account_id) values (v_room, v_acc);
  return v_acc;
end $$;

-- ---------------------------------------------------------------------
-- Rechte
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon;

grant execute on function
  public.login(text, text), public.logout(), public.me(), public.set_tutorial_seen(),
  public.room_today(uuid), public.clip_target(uuid), public.register_clip(text, text),
  public.admin_overview(), public.admin_create_room(text), public.admin_set_account_rooms(uuid, uuid[]),
  public.admin_create_account(text, text, uuid[]), public.admin_reset_code(uuid),
  public.current_account_id(), public.is_room_member(uuid), public.is_admin(),
  public.berlin_slot(timestamptz), public.norm_code(text)
to authenticated;

revoke execute on function public.seed_account(text, text, text, boolean, text) from authenticated;
grant  execute on function public.seed_account(text, text, text, boolean, text) to service_role;

alter table public.accounts     enable row level security;
alter table public.rooms        enable row level security;
alter table public.room_members enable row level security;
alter table public.sessions     enable row level security;
alter table public.clips        enable row level security;
alter table public.daily_films  enable row level security;
alter table public.year_films   enable row level security;

revoke all on public.accounts, public.rooms, public.room_members, public.sessions,
              public.clips, public.daily_films, public.year_films from anon, authenticated;

-- Direkt lesbar sind nur die fertigen Filme des eigenen Raums (alles andere läuft über die Funktionen oben)
grant select on public.daily_films, public.year_films to authenticated;
create policy "eigene Räume" on public.daily_films for select to authenticated using (public.is_room_member(room_id));
create policy "eigene Räume" on public.year_films  for select to authenticated using (public.is_room_member(room_id));

-- Speicher: Clip nur in eigenen Raum, nur unter eigener ID, nur einmal pro Fenster, kein Überschreiben
create or replace function public.can_upload_clip(p_name text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  v_acc uuid := public.current_account_id();
  parts text[] := string_to_array(p_name, '/');
begin
  if v_acc is null or array_length(parts, 1) <> 4 then return false; end if;
  if split_part(parts[4], '.', 1) <> v_acc::text then return false; end if;
  if not exists (select 1 from public.room_members where room_id::text = parts[1] and account_id = v_acc) then
    return false;
  end if;
  return not exists (
    select 1 from public.clips c
    where c.room_id::text = parts[1] and c.account_id = v_acc
      and c.day::text = parts[2] and c.slot::text = parts[3]
  );
end $$;
grant execute on function public.can_upload_clip(text) to authenticated;

create or replace function public.can_view_film(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.room_members
    where room_id::text = split_part(p_name, '/', 1) and account_id = public.current_account_id()
  )
$$;
grant execute on function public.can_view_film(text) to authenticated;

create policy "clips: einmal pro Fenster hochladen" on storage.objects for insert to authenticated
with check (bucket_id = 'clips' and public.can_upload_clip(name));

create policy "films: eigene Räume ansehen" on storage.objects for select to authenticated
using (bucket_id = 'films' and public.can_view_film(name));

commit;
