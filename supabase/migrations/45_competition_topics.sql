begin;

-- A competition's topic chooses the illustrated banner shown on its card and
-- page. It is presentation only: no access rule depends on it.
alter table public.competitions
  add column topic text not null default 'other'
    constraint competitions_topic_check
    check (topic in ('photography', 'baking', 'music', 'code', 'crafts', 'other'));

-- Draft saves gain the topic. The previous save keeps every other check and
-- is no longer callable on its own.
alter function public.save_draft_competition(
  uuid, uuid, text, text, timestamptz, timestamptz, jsonb, text, text,
  boolean, integer, text, timestamptz
) rename to save_draft_competition_scheduled;
revoke all on function public.save_draft_competition_scheduled(
  uuid, uuid, text, text, timestamptz, timestamptz, jsonb, text, text,
  boolean, integer, text, timestamptz
) from public, anon, authenticated, service_role;

create function public.save_draft_competition(
  p_competition_id uuid,
  p_group_id uuid,
  p_name text,
  p_event_type text,
  p_submission_deadline timestamptz,
  p_voting_deadline timestamptz,
  p_categories jsonb,
  p_description text default null,
  p_rules text default null,
  p_allow_participant_voting boolean default null,
  p_max_submission_images integer default null,
  p_submission_type text default 'photo',
  p_results_publish_at timestamptz default null,
  -- Null keeps the saved topic ('other' for a new competition).
  p_topic text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved_competition_id uuid;
begin
  if p_topic is not null
     and p_topic not in ('photography', 'baking', 'music', 'code', 'crafts', 'other') then
    raise exception 'Unknown competition topic' using errcode = '22023';
  end if;

  saved_competition_id := public.save_draft_competition_scheduled(
    p_competition_id,
    p_group_id,
    p_name,
    p_event_type,
    p_submission_deadline,
    p_voting_deadline,
    p_categories,
    p_description,
    p_rules,
    p_allow_participant_voting,
    p_max_submission_images,
    p_submission_type,
    p_results_publish_at
  );

  if p_topic is not null then
    update public.competitions
      set topic = p_topic
      where id = saved_competition_id;
  end if;

  return saved_competition_id;
end;
$$;

revoke all on function public.save_draft_competition(
  uuid, uuid, text, text, timestamptz, timestamptz, jsonb, text, text,
  boolean, integer, text, timestamptz, text
) from public, anon, authenticated, service_role;
grant execute on function public.save_draft_competition(
  uuid, uuid, text, text, timestamptz, timestamptz, jsonb, text, text,
  boolean, integer, text, timestamptz, text
) to authenticated;

commit;
