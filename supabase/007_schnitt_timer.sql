-- =====================================================================
-- Clips – Update 007: Pünktlicher Schnitt um 23:10 Uhr
-- GitHubs eigener Zeitplan startet oft Stunden zu spät. Supabase stößt den
-- GitHub-Lauf deshalb selbst an (pg_cron + pg_net). Der GitHub-Token liegt
-- verschlüsselt im Supabase Vault unter dem Namen 'github_dispatch_token'
-- (Fine-grained Token, nur dieses Repo, nur "Actions: Read and write").
-- Ohne Token tut der Timer nichts. Gefahrlos wiederholbar.
-- =====================================================================
create extension if not exists pg_net;
create extension if not exists pg_cron;

create or replace function public.trigger_cut()
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_token text;
begin
  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'github_dispatch_token' limit 1;
  if v_token is null then return null; end if;
  return net.http_post(
    url     := 'https://api.github.com/repos/MadAimbot/clip-app/actions/workflows/schnitt.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'clips-timer',
      'Content-Type', 'application/json'),
    body    := '{"ref":"main"}'::jsonb);
end $$;
revoke execute on function public.trigger_cut() from public, anon, authenticated;

-- pg_cron rechnet in UTC: 21:10 UTC = 23:10 Sommerzeit, 22:10 UTC = 23:10 Winterzeit.
-- Der jeweils "falsche" Lauf findet einfach nichts zu schneiden.
select cron.unschedule(jobname) from cron.job where jobname in ('schnitt-sommer', 'schnitt-winter');
select cron.schedule('schnitt-sommer', '10 21 * * *', 'select public.trigger_cut()');
select cron.schedule('schnitt-winter', '10 22 * * *', 'select public.trigger_cut()');
