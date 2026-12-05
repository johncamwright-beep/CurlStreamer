begin;
-- Additive JSON config keeps existing games and caller signatures unchanged.
alter table public.games add constraint games_playoff_config_check check (
  (config->>'playoffRound' is null or config->>'playoffRound' in ('Quarterfinal','Semifinal','Final','Tiebreaker'))
  and (not (config ? 'playoffConfirmed') or jsonb_typeof(config->'playoffConfirmed') = 'boolean')
  and (config->>'playoffRound' is null or event_id is not null)
  and (config->>'playoffRound' is null or coalesce(config->>'playoffConfirmed','false') = 'true' or
    (opponent_id is null and coalesce(config->>'youtubeEnabled','false') <> 'true' and coalesce(config->>'sharedYoutubeWatchUrl','') = ''))
);

create function public.guard_conditional_playoff_activity()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_config jsonb;
begin
  select config into v_config from public.games where id=new.game_id for share;
  if v_config->>'playoffRound' is not null and coalesce(v_config->>'playoffConfirmed','false') <> 'true' then
    raise exception 'Confirm playoff qualification before scoring or broadcasting.' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_conditional_playoff_activity() from public,anon,authenticated,service_role;
create trigger conditional_playoff_scoring before insert on public.score_events for each row execute function public.guard_conditional_playoff_activity();
create trigger conditional_playoff_broadcast before insert on public.broadcast_sessions for each row execute function public.guard_conditional_playoff_activity();
create trigger conditional_playoff_charting before insert on public.curlcoach_sessions for each row execute function public.guard_conditional_playoff_activity();
create trigger conditional_playoff_completion before insert on public.game_completion_history for each row execute function public.guard_conditional_playoff_activity();

create function public.guard_conditional_playoff_conversion()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.config->>'playoffRound' is not null and coalesce(new.config->>'playoffConfirmed','false') <> 'true' and (
    exists(select 1 from public.score_events where game_id=new.id) or
    exists(select 1 from public.broadcast_sessions where game_id=new.id) or
    exists(select 1 from public.curlcoach_sessions where game_id=new.id) or
    exists(select 1 from public.game_completions where game_id=new.id) or
    new.youtube_scheduled_broadcast_id is not null
  ) then
    raise exception 'A game with scoring or broadcast history cannot become an If Qualified slot.' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_conditional_playoff_conversion() from public,anon,authenticated,service_role;
create trigger conditional_playoff_conversion before update of config on public.games for each row execute function public.guard_conditional_playoff_conversion();

create or replace function public.read_public_team_games(p_org uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(item order by stamp desc),'[]'::jsonb) from (
 select coalesce(c.completed_at,g.scheduled_start,g.created_at) stamp, jsonb_build_object(
 'id',g.id,'event_id',e.id,'event',e.name,'home',g.config->>'homeName','away',g.config->>'awayName',
 'playoffRound',g.config->>'playoffRound','playoffConfirmed',g.config->'playoffConfirmed',
 'opponent_slug',op.slug,'opponent_logo',op.logo_url,
 'number',g.game_number,'scheduled',g.scheduled_start,'timezone',coalesce(g.schedule_timezone,e.timezone),'completed',c.completed_at,
 'result',public.current_game_completion_result(c.game_id)->'totals',
 'youtube',case when g.config->>'youtubeVisibility'='public' then
   case
     when c.game_id is null and g.youtube_scheduled_status='ready' then coalesce((
       select s.watch_url from public.broadcast_sessions s
       where s.game_id=g.id and s.organization_id=g.organization_id and s.provider='youtube'
         and s.transport='local-obs' and s.status in ('prepared','live','stopping','stopped')
         and exists (
           select 1 from public.m4_broadcast_cycle_history h
           join public.m4_provider_retirements r on r.retirement_id=h.retirement_id
             and r.game_id=h.game_id and r.organization_id=h.organization_id
           where h.game_id=g.id and h.organization_id=g.organization_id
             and r.youtube_broadcast_id=g.youtube_scheduled_broadcast_id
         )
     ),g.youtube_scheduled_watch_url)
     when c.game_id is not null and (
       (g.youtube_scheduled_status='ready' and c.youtube_watch_url=g.youtube_scheduled_watch_url)
       or exists (
         select 1 from public.broadcast_sessions s
         where s.game_id=g.id and s.organization_id=g.organization_id and s.provider='youtube'
           and s.started_at is not null and s.watch_url=c.youtube_watch_url
       )
     ) then c.youtube_watch_url
   end
 end) item
 from public.games g left join public.game_completions c on c.game_id=g.id
 left join public.events e on e.id=g.event_id and e.organization_id=g.organization_id
 left join public.opponents o on o.id=g.opponent_id and o.organization_id=g.organization_id
 left join public.team_public_profiles op on op.organization_id=o.linked_organization_id and op.settings->>'published'='true'
 join public.team_public_profiles p on p.organization_id=g.organization_id
 where g.organization_id=p_org and g.deleted_at is null and p.settings->>'published'='true'
 and ((c.game_id is not null and p.settings->>'results'='true') or
 (c.game_id is null and g.scheduled_start>=now()-interval '1 day' and p.settings->>'upcoming'='true'))
 order by coalesce(c.completed_at,g.scheduled_start,g.created_at) desc limit 100) rows;
$$;


notify pgrst, 'reload schema';
commit;
