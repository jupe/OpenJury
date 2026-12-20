begin;

-- Competition topics become themes: the five subject themes stay, and four
-- seasons and Christmas join them. The list lives in one function so the
-- column check and both save functions accept the same names.
create function public.is_competition_topic(p_topic text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_topic in (
    'photography', 'baking', 'music', 'code', 'crafts',
    'spring', 'summer', 'autumn', 'winter', 'christmas',
    'other'
  )
$$;

alter table public.competitions
  drop constraint competitions_topic_check,
  add constraint competitions_topic_check check (public.is_competition_topic(topic));

-- Draft saves: same as migration 45, with the longer list.
create or replace function public.save_draft_competition(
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
  -- Null keeps the saved theme ('other' for a new competition).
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
  if p_topic is not null and not public.is_competition_topic(p_topic) then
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

-- The theme is presentation only, so admins may change it after the
-- competition opens, together with its name, description and rules. The
-- previous details save keeps every check and is no longer callable alone.
alter function public.save_competition_details(uuid, text, text, text, integer)
  rename to save_competition_details_photo_limit;
revoke all on function public.save_competition_details_photo_limit(uuid, text, text, text, integer)
  from public, anon, authenticated, service_role;

create function public.save_competition_details(
  p_competition_id uuid,
  p_name text,
  p_description text,
  p_rules text,
  p_max_submission_images integer default null,
  -- Null keeps the saved theme.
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
  if p_topic is not null and not public.is_competition_topic(p_topic) then
    raise exception 'Unknown competition topic' using errcode = '22023';
  end if;

  saved_competition_id := public.save_competition_details_photo_limit(
    p_competition_id, p_name, p_description, p_rules, p_max_submission_images
  );

  -- Every competition update is broadcast to members, so skip a no-op one.
  if p_topic is not null then
    update public.competitions
      set topic = p_topic
      where id = saved_competition_id
        and topic is distinct from p_topic;
  end if;

  return saved_competition_id;
end;
$$;

revoke all on function public.save_competition_details(uuid, text, text, text, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_competition_details(uuid, text, text, text, integer, text)
  to authenticated;

commit;
