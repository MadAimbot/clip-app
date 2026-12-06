-- =====================================================================
-- Clips – Update 004: Härtung nach dem Supabase-Sicherheits-Check
-- Bereits per Supabase-Connector angewendet (Migration "004_haertung").
-- Gefahrlos wiederholbar. Ändert nichts am Verhalten der App.
-- =====================================================================

-- Fester Suchpfad für Hilfsfunktionen (Schutz gegen untergeschobene Objekte)
alter function public.berlin_day(timestamptz) set search_path = public;
alter function public.berlin_slot(timestamptz) set search_path = public;
alter function public.norm_code(text) set search_path = public;

-- Speicher-Prüffunktionen nur für Sitzungen (auch anonyme Geräte-Sitzungen
-- laufen als "authenticated"), nicht für Aufrufe ganz ohne Sitzung
revoke execute on function public.can_upload_clip(text) from anon, public;
revoke execute on function public.can_view_film(text) from anon, public;
