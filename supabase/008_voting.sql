-- =====================================================================
-- Clips – Update 008: Voting für den Jahresfilm
-- Ab 4 Clips am Tag verteilt jeder bis zu 3 Votes (nicht an sich selbst),
-- solange der Tagesfilm online ist. Zwischenstände sieht niemand.
-- =====================================================================
create table if not exists public.votes (
  clip_id    uuid not null references public.clips(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (clip_id, account_id)
);
create index if not exists votes_account_idx on public.votes(account_id);
alter table public.votes enable row level security;
revoke all on public.votes from anon, authenticated;
grant select on public.votes to service_role;

-- Eigene Votes und eigene Clips (für alle Filme, die gerade online sind)
create or replace function public.my_votes(p_room uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_acc uuid := public.current_account_id();
begin
  if v_acc is null or not public.is_room_member(p_room) then raise exception 'Kein Zugriff.'; end if;
  return jsonb_build_object(
    'votes', coalesce((select jsonb_agg(v.clip_id) from public.votes v
       join public.clips c on c.id = v.clip_id
       join public.daily_films f on f.room_id = c.room_id and f.day = c.day
      where v.account_id = v_acc and c.room_id = p_room), '[]'::jsonb),
    'own', coalesce((select jsonb_agg(c.id) from public.clips c
       join public.daily_films f on f.room_id = c.room_id and f.day = c.day
      where c.account_id = v_acc and c.room_id = p_room), '[]'::jsonb));
end $$;

create or replace function public.set_vote(p_clip uuid, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_acc uuid := public.current_account_id();
  c     public.clips%rowtype;
begin
  if v_acc is null then raise exception 'Bitte neu anmelden.'; end if;
  select * into c from public.clips where id = p_clip;
  if c.id is null or not public.is_room_member(c.room_id) then raise exception 'Clip nicht gefunden.'; end if;
  if c.account_id = v_acc then raise exception 'Für dich selbst voten geht nicht.'; end if;
  if not exists (select 1 from public.daily_films where room_id = c.room_id and day = c.day) then
    raise exception 'Das Voting für diesen Tag ist vorbei.';
  end if;
  if not p_on then
    delete from public.votes where clip_id = p_clip and account_id = v_acc;
    return;
  end if;
  if (select count(*) from public.clips where room_id = c.room_id and day = c.day and cut_at is not null) < 4 then
    raise exception 'Voting gibt es erst ab 4 Clips.';
  end if;
  perform pg_advisory_xact_lock(hashtext(v_acc::text || c.room_id::text || c.day::text));
  if (select count(*) from public.votes v join public.clips k on k.id = v.clip_id
       where v.account_id = v_acc and k.room_id = c.room_id and k.day = c.day and v.clip_id <> p_clip) >= 3 then
    raise exception 'Du hast schon 3 Votes vergeben.';
  end if;
  insert into public.votes (clip_id, account_id) values (p_clip, v_acc) on conflict do nothing;
end $$;

revoke execute on function public.my_votes(uuid), public.set_vote(uuid, boolean) from public, anon;
grant execute on function public.my_votes(uuid), public.set_vote(uuid, boolean) to authenticated;
