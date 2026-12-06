-- =====================================================================
-- Clips – Update 005: Schnitt auf GitHub, Archiv auf dem Mac
-- "Geschnitten" (GitHub, jeden Abend) und "archiviert" (Mac, wann immer
-- er wach ist) werden getrennt erfasst. Gefahrlos wiederholbar.
-- =====================================================================

-- Clips: wann sie in einem Tagesfilm gelandet sind
alter table public.clips add column if not exists cut_at timestamptz;
update public.clips set cut_at = archived_at where archived_at is not null and cut_at is null;
create index if not exists clips_uncut on public.clips (room_id, day) where cut_at is null;

-- Tagesfilme: Kapitel-Daten fürs Archiv/Jahresfilm + wann der Mac sie abgeholt hat
alter table public.daily_films add column if not exists meta jsonb;
alter table public.daily_films add column if not exists archived_at timestamptz;
update public.daily_films set archived_at = created_at where archived_at is null;
