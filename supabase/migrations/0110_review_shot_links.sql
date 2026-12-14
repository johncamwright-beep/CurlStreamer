begin;
-- Preserve the captured end and team rock for either audience, including flags
-- saved before the charted attempt itself is committed.
alter table public.shot_tracker_standalone_reviews
  drop constraint standalone_review_shot_context_check,
  add constraint standalone_review_shot_context_check check (
    (end_number is null and shot_number is null) or
    (end_number is not null and shot_number is not null and end_number between 1 and 20 and shot_number between 1 and 8)
  );
-- A coach can identify a legacy bookmark's shot without rewriting the bookmark.
create table public.shot_tracker_review_shot_links (
  review_id uuid primary key references public.shot_tracker_standalone_reviews(request_id),
  shot_id uuid not null
);
alter table public.shot_tracker_review_shot_links enable row level security;
revoke all on public.shot_tracker_review_shot_links from public, anon, authenticated, service_role;
grant select on public.shot_tracker_review_shot_links to service_role;
create function public.link_review_to_shot(p_actor uuid,p_org uuid,p_game uuid,p_review uuid,p_shot uuid,p_player text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.assert_curlcoach_actor(p_actor,p_org,p_game);
  if not exists (select 1 from public.shot_tracker_standalone_reviews r
    where r.request_id=p_review and r.actor_user_id=p_actor and r.organization_id=p_org and r.game_id=p_game
    and (r.audience='team' or r.player_id=p_player))
  then raise exception 'Review unavailable' using errcode='42501'; end if;
  insert into public.shot_tracker_review_shot_links(review_id,shot_id) values (p_review,p_shot)
    on conflict(review_id) do update set shot_id=excluded.shot_id;
end;
$$;
revoke all on function public.link_review_to_shot(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.link_review_to_shot(uuid,uuid,uuid,uuid,uuid,text) to service_role;
notify pgrst, 'reload schema';
commit;
