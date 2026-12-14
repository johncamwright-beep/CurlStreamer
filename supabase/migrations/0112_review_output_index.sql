begin;

alter table public.shot_tracker_standalone_reviews
  drop constraint standalone_flag_details_check,
  add constraint standalone_flag_details_check check (
    flag_details is null or (
      jsonb_typeof(flag_details) = 'object'
      and flag_details ? 'kind' and flag_details->'kind' in ('"miss"'::jsonb, '"highlight"'::jsonb)
      and (flag_details - array['kind','hasVideo','positiveFeedback','output']) = '{}'::jsonb
      and (not flag_details ? 'output' or (
        jsonb_typeof(flag_details->'output') = 'object'
        and flag_details->'output' ?& array['videoId','gaps']
        and ((flag_details->'output') - array['videoId','gaps','stoppedAt']) = '{}'::jsonb
        and jsonb_typeof(flag_details->'output'->'videoId') = 'string'
        and flag_details->'output'->>'videoId' ~ '^[a-zA-Z0-9_-]{11}$'
        and jsonb_typeof(flag_details->'output'->'gaps') = 'array'
        and jsonb_array_length(flag_details->'output'->'gaps') <= 32
        and length((flag_details->'output')::text) <= 2048
        and (not (flag_details->'output') ? 'stoppedAt' or jsonb_typeof(flag_details->'output'->'stoppedAt') = 'number')
      ))
      and (not flag_details ? 'hasVideo' or jsonb_typeof(flag_details->'hasVideo') = 'boolean')
      and (not flag_details ? 'positiveFeedback' or (
        flag_details->>'kind' = 'highlight' and jsonb_typeof(flag_details->'positiveFeedback') = 'array'
        and flag_details->'positiveFeedback' <@ '["individual_good_adjustment","individual_good_delivery_fix","team_great_communication","team_good_line_call","team_good_sweep","team_good_weight_judgement"]'::jsonb
      ))
    )
  );

commit;
