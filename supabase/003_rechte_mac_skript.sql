-- =====================================================================
-- Clips – Update 003: Rechte für das Mac-Skript (Secret-/Service-Role-Key)
-- Neuere Supabase-Projekte vergeben Tabellenrechte nicht mehr automatisch.
-- Einmal im SQL Editor ausführen (gefahrlos wiederholbar).
-- =====================================================================
grant usage on schema public to service_role;

grant select, insert, update, delete on
  public.accounts, public.rooms, public.room_members, public.sessions,
  public.clips, public.daily_films, public.year_films
to service_role;

grant execute on function public.seed_account(text, text, text, boolean, text) to service_role;
