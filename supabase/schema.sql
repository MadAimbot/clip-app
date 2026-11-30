-- =====================================================================
-- Clips – Datenbank-Setup für Supabase
-- ⚠️ NUR EINMAL komplett im Supabase SQL Editor ausführen (ist bereits erledigt).
--    Ein zweites Mal bricht mit "relation ... already exists" ab – das ist harmlos.
-- Einladungscode später nachschauen (neues Query-Fenster):
--    select invite_code from groups;
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Tabellen
-- ---------------------------------------------------------------------

create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  invite_code text not null unique,
  created_at  timestamptz not null default now()
);

create table public.members (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid unique references auth.users(id) on delete set null,
  name       text not null check (char_length(name) between 1 and 30),
  pin_hash   text not null,
  pin_fails  int  not null default 0,
  created_at timestamptz not null default now()
);
create unique index members_group_name on public.members (group_id, lower(name));

create table public.clips (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid not null references public.groups(id) on delete cascade,
  member_id    uuid not null references public.members(id) on delete cascade,
  day          date not null,
  slot         smallint not null check (slot between 1 and 3),
  storage_path text not null,
  mime         text,
  created_at   timestamptz not null default now(),
  unique (member_id, day, slot)
);
create index clips_group_day on public.clips (group_id, day);

create table public.daily_films (
  group_id     uuid not null references public.groups(id) on delete cascade,
  day          date not null,
  storage_path text not null,
  duration_s   numeric,
  created_at   timestamptz not null default now(),
  primary key (group_id, day)
);

-- ---------------------------------------------------------------------
-- Hilfsfunktionen
-- ---------------------------------------------------------------------

-- Zeitfenster (deutsche Zeit): 1 = 13–16, 2 = 16–19, 3 = 19–22 Uhr, sonst NULL
create or replace function public.berlin_slot(ts timestamptz)
returns smallint language sql stable as $$
  select case
    when h >= 13 and h < 16 then 1
    when h >= 16 and h < 19 then 2
    when h >= 19 and h < 22 then 3
  end::smallint
  from (select extract(hour from ts at time zone 'Europe/Berlin')::int as h) x
$$;

create or replace function public.berlin_day(ts timestamptz)
returns date language sql stable as $$
  select (ts at time zone 'Europe/Berlin')::date
$$;

create or replace function public.my_group_id()
returns uuid language sql stable security definer set search_path = public as $$
  select group_id from public.members where user_id = auth.uid()
$$;

create or replace function public.my_member_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.members where user_id = auth.uid()
$$;

-- ---------------------------------------------------------------------
-- Beitreten: Einladungscode + Name + 4-stellige PIN
-- Gibt es den Namen schon, ist das ein Wieder-Anmelden (neues Handy o. Ä.)
-- und die PIN muss stimmen. Nach 5 Fehlversuchen ist der Name gesperrt.
-- ---------------------------------------------------------------------
create or replace function public.join_group(p_code text, p_name text, p_pin text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  g public.groups;
  m public.members;
  v_name text := btrim(coalesce(p_name, ''));
begin
  if auth.uid() is null then
    raise exception 'Nicht angemeldet.';
  end if;

  -- Schon Mitglied? Dann einfach zurückgeben.
  select * into m from public.members where user_id = auth.uid();
  if m.id is not null then
    return jsonb_build_object('member', jsonb_build_object('id', m.id, 'group_id', m.group_id, 'name', m.name));
  end if;

  select * into g from public.groups where invite_code = upper(btrim(coalesce(p_code, '')));
  if g.id is null then
    return jsonb_build_object('error', 'Einladungscode ungültig.');
  end if;
  if v_name = '' or char_length(v_name) > 30 then
    return jsonb_build_object('error', 'Bitte gib einen Namen mit 1–30 Zeichen ein.');
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('error', 'Die PIN muss aus genau 4 Ziffern bestehen.');
  end if;

  select * into m from public.members x where x.group_id = g.id and lower(x.name) = lower(v_name);

  if m.id is not null then
    -- Wieder-Anmelden
    if m.pin_fails >= 5 then
      return jsonb_build_object('error', 'Zu viele falsche PINs. Der Admin muss dich wieder freischalten.');
    end if;
    if crypt(p_pin, m.pin_hash) <> m.pin_hash then
      update public.members set pin_fails = pin_fails + 1 where id = m.id;
      return jsonb_build_object('error', 'Den Namen gibt es schon – und die PIN stimmt nicht.');
    end if;
    update public.members set user_id = auth.uid(), pin_fails = 0 where id = m.id returning * into m;
  else
    -- Neu beitreten
    if (select count(*) from public.members x where x.group_id = g.id) >= 10 then
      return jsonb_build_object('error', 'Die Gruppe ist voll.');
    end if;
    insert into public.members (group_id, user_id, name, pin_hash)
    values (g.id, auth.uid(), v_name, crypt(p_pin, gen_salt('bf')))
    returning * into m;
  end if;

  return jsonb_build_object('member', jsonb_build_object('id', m.id, 'group_id', m.group_id, 'name', m.name));
end $$;

-- ---------------------------------------------------------------------
-- Wohin soll der Clip gerade hochgeladen werden?
-- ---------------------------------------------------------------------
create or replace function public.clip_target()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  m public.members;
  s smallint := public.berlin_slot(now());
begin
  select * into m from public.members where user_id = auth.uid();
  if m.id is null then
    raise exception 'Du bist in keiner Gruppe.';
  end if;
  if s is null then
    raise exception 'Gerade läuft kein Zeitfenster.';
  end if;
  return jsonb_build_object(
    'group_id', m.group_id, 'member_id', m.id,
    'day', public.berlin_day(now()), 'slot', s
  );
end $$;

-- ---------------------------------------------------------------------
-- Clip nach dem Hochladen eintragen.
-- Pfad: <group_id>/<tag>/<fenster>/<member_id>.<endung>
-- 5 Minuten Kulanz, falls der Upload kurz nach Fensterende fertig wird.
-- ---------------------------------------------------------------------
create or replace function public.register_clip(p_path text, p_mime text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  m public.members;
  v_day date;
  v_slot smallint;
begin
  select * into m from public.members where user_id = auth.uid();
  if m.id is null then
    raise exception 'Du bist in keiner Gruppe.';
  end if;

  if split_part(p_path, '/', 1) <> m.group_id::text
     or split_part(split_part(p_path, '/', 4), '.', 1) <> m.id::text then
    raise exception 'Ungültiger Pfad.';
  end if;

  v_day  := split_part(p_path, '/', 2)::date;
  v_slot := split_part(p_path, '/', 3)::smallint;

  if not coalesce(
       (v_day = public.berlin_day(now()) and v_slot = public.berlin_slot(now()))
    or (v_day = public.berlin_day(now() - interval '5 minutes')
        and v_slot = public.berlin_slot(now() - interval '5 minutes')),
    false) then
    raise exception 'Das Zeitfenster ist schon vorbei.';
  end if;

  if not exists (select 1 from storage.objects where bucket_id = 'clips' and name = p_path) then
    raise exception 'Datei nicht gefunden.';
  end if;

  insert into public.clips (group_id, member_id, day, slot, storage_path, mime)
  values (m.group_id, m.id, v_day, v_slot, p_path, p_mime)
  on conflict (member_id, day, slot)
  do update set storage_path = excluded.storage_path, mime = excluded.mime, created_at = now();
end $$;

-- Funktionen nur für angemeldete Nutzer
revoke execute on function public.join_group(text, text, text) from public, anon;
revoke execute on function public.clip_target() from public, anon;
revoke execute on function public.register_clip(text, text) from public, anon;
grant  execute on function public.join_group(text, text, text) to authenticated;
grant  execute on function public.clip_target() to authenticated;
grant  execute on function public.register_clip(text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Zugriffsregeln (Row Level Security)
-- Jeder sieht nur die eigene Gruppe. Schreiben geht nur über die Funktionen oben.
-- ---------------------------------------------------------------------
alter table public.groups      enable row level security;
alter table public.members     enable row level security;
alter table public.clips       enable row level security;
alter table public.daily_films enable row level security;

revoke all on public.groups, public.members, public.clips, public.daily_films from anon, authenticated;
grant select on public.groups, public.clips, public.daily_films to authenticated;
-- PIN-Hash bleibt unsichtbar
grant select (id, group_id, user_id, name, created_at) on public.members to authenticated;

create policy "eigene Gruppe" on public.groups      for select to authenticated using (id = public.my_group_id());
create policy "eigene Gruppe" on public.members     for select to authenticated using (group_id = public.my_group_id());
create policy "eigene Gruppe" on public.clips       for select to authenticated using (group_id = public.my_group_id());
create policy "eigene Gruppe" on public.daily_films for select to authenticated using (group_id = public.my_group_id());

-- ---------------------------------------------------------------------
-- Speicher: "clips" (Einzelclips, max. 10 MB) und "films" (Tagesfilme)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('clips', 'clips', false, 10485760,  array['video/mp4', 'video/webm', 'video/quicktime']),
  ('films', 'films', false, 104857600, array['video/mp4'])
on conflict (id) do nothing;

create policy "clips: eigenen Clip hochladen" on storage.objects for insert to authenticated
with check (
  bucket_id = 'clips'
  and (storage.foldername(name))[1] = public.my_group_id()::text
  and split_part(storage.filename(name), '.', 1) = public.my_member_id()::text
);

create policy "clips: eigenen Clip ersetzen" on storage.objects for update to authenticated
using (
  bucket_id = 'clips'
  and (storage.foldername(name))[1] = public.my_group_id()::text
  and split_part(storage.filename(name), '.', 1) = public.my_member_id()::text
)
with check (
  bucket_id = 'clips'
  and (storage.foldername(name))[1] = public.my_group_id()::text
  and split_part(storage.filename(name), '.', 1) = public.my_member_id()::text
);

create policy "clips: Gruppe darf ansehen" on storage.objects for select to authenticated
using (bucket_id = 'clips' and (storage.foldername(name))[1] = public.my_group_id()::text);

create policy "films: Gruppe darf ansehen" on storage.objects for select to authenticated
using (bucket_id = 'films' and (storage.foldername(name))[1] = public.my_group_id()::text);

-- ---------------------------------------------------------------------
-- Eure Gruppe anlegen und Einladungscode anzeigen
-- ---------------------------------------------------------------------
insert into public.groups (name, invite_code)
values ('Clips', upper(encode(extensions.gen_random_bytes(3), 'hex')));

select name, invite_code as einladungscode from public.groups;
