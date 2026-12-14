begin;

-- Event and single-game sends share the existing organization-wide mail limit.
alter table public.shot_tracker_report_emails
  alter column event_id drop not null,
  add column game_id uuid references public.games(id) on delete cascade,
  add constraint report_email_one_scope check (num_nonnulls(event_id, game_id) = 1),
  add constraint game_report_delivery_unique unique (organization_id, game_id, delivery_key);

create function public.game_report_email_delivery(p_actor uuid, p_org uuid, p_game uuid, p_key text, p_lease uuid, p_result text default null)
returns text language plpgsql security definer set search_path='' as $$
declare
  previous public.shot_tracker_report_emails;
  used integer;
begin
  perform public.assert_curlcoach_actor(p_actor,p_org,p_game);
  if p_key is null or p_key !~ '^[a-f0-9]{64}$' or p_lease is null then
    raise exception 'invalid delivery' using errcode='22023';
  end if;
  if p_result is not null then
    if p_result not in ('accepted','unknown','failed') then raise exception 'invalid result' using errcode='22023'; end if;
    update public.shot_tracker_report_emails set status=p_result, updated_at=now()
      where organization_id=p_org and game_id=p_game and actor_user_id=p_actor and delivery_key=p_key
        and lease=p_lease and status='sending';
    if found then return p_result; end if;
    return 'unknown';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('report-email:'||p_org::text,0));
  select * into previous from public.shot_tracker_report_emails
    where organization_id=p_org and game_id=p_game and delivery_key=p_key;
  if found and previous.status <> 'failed' then
    if previous.status='accepted' then return 'already_sent'; end if;
    if previous.status='sending' and previous.updated_at < now()-interval '5 minutes' then return 'unknown'; end if;
    return previous.status;
  end if;
  select coalesce(sum(attempts),0) into used from public.shot_tracker_report_emails
    where organization_id=p_org and updated_at>now()-interval '1 hour';
  if used>=30 then return 'limit'; end if;
  insert into public.shot_tracker_report_emails as deliveries(organization_id,actor_user_id,game_id,delivery_key,status,lease)
    values(p_org,p_actor,p_game,p_key,'sending',p_lease)
    on conflict on constraint game_report_delivery_unique do update set
      actor_user_id=excluded.actor_user_id, status='sending', lease=excluded.lease,
      attempts=deliveries.attempts+1, updated_at=now();
  return 'claimed';
end $$;
revoke all on function public.game_report_email_delivery(uuid,uuid,uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.game_report_email_delivery(uuid,uuid,uuid,text,uuid,text) to service_role;
notify pgrst, 'reload schema';
commit;
