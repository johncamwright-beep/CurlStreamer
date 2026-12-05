begin;

alter table public.shot_tracker_standalone_reviews
  add column flag_details jsonb,
  add constraint standalone_flag_details_check check (
    flag_details is null or (
      jsonb_typeof(flag_details) = 'object'
      and flag_details ? 'kind' and flag_details->'kind' in ('"miss"'::jsonb, '"highlight"'::jsonb)
      and (flag_details - array['kind','hasVideo','positiveFeedback']) = '{}'::jsonb
      and (not flag_details ? 'hasVideo' or jsonb_typeof(flag_details->'hasVideo') = 'boolean')
      and (not flag_details ? 'positiveFeedback' or (
        flag_details->>'kind' = 'highlight' and jsonb_typeof(flag_details->'positiveFeedback') = 'array'
        and flag_details->'positiveFeedback' <@ '["individual_good_adjustment","individual_good_delivery_fix","team_great_communication","team_good_line_call","team_good_sweep","team_good_weight_judgement"]'::jsonb
      ))
    )
  );

create function public.save_standalone_review(
  p_actor uuid, p_org uuid, p_game uuid, p_request uuid,
  p_audience text, p_player text, p_name text, p_note text, p_selected timestamptz,
  p_end integer, p_shot integer, p_flag jsonb
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_curlcoach_actor(p_actor, p_org, p_game);
  if exists(select 1 from public.games where id = p_game and deleted_at is not null) then
    raise exception 'game unavailable' using errcode = '42501';
  end if;
  insert into public.shot_tracker_standalone_reviews (
    request_id, organization_id, actor_user_id, game_id, audience,
    player_id, player_name, note, selected_at, end_number, shot_number, flag_details
  ) values (
    p_request, p_org, p_actor, p_game, p_audience,
    p_player, p_name, p_note, p_selected, p_end, p_shot, p_flag
  ) on conflict (request_id) do nothing;

  if not exists (
    select 1 from public.shot_tracker_standalone_reviews
    where request_id = p_request and organization_id = p_org and actor_user_id = p_actor
      and game_id = p_game and audience = p_audience
      and player_id is not distinct from p_player and player_name is not distinct from p_name
      and flag_details is not distinct from p_flag
      and note = p_note and selected_at = p_selected
      and end_number is not distinct from p_end and shot_number is not distinct from p_shot
  ) then
    raise exception 'request conflict' using errcode = '40001';
  end if;
end;
$$;

create or replace function public.save_standalone_review(
  p_actor uuid, p_org uuid, p_game uuid, p_request uuid,
  p_audience text, p_player text, p_name text, p_note text, p_selected timestamptz,
  p_end integer, p_shot integer
) returns void language sql security definer set search_path = '' as $$
  select public.save_standalone_review(p_actor, p_org, p_game, p_request,
    p_audience, p_player, p_name, p_note, p_selected, p_end, p_shot, null::jsonb);
$$;

revoke all on function public.save_standalone_review(uuid, uuid, uuid, uuid, text, text, text, text, timestamptz, integer, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_standalone_review(uuid, uuid, uuid, uuid, text, text, text, text, timestamptz, integer, integer, jsonb)
  to service_role;

notify pgrst, 'reload schema';

commit;
