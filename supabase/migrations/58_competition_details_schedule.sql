-- A competition's details and its schedule are saved together.
--
-- The settings tab edits both in one form, so save_competition_details_and_schedule
-- saves them in one transaction. The schedule now includes the results
-- publication time: a time set in the draft could otherwise not be removed
-- until review, and meanwhile blocked removing the voting deadline.
--
-- A submission deadline can also be removed, but not moved, after submissions
-- have closed.
begin;

-- Called directly when only the schedule changed, so that untouched details
-- cannot overwrite another admin's change. The expected values are what the
-- admin's form opened with; see migration 54.
create function public.set_competition_schedule(
  p_competition_id uuid,
  p_submission_deadline timestamptz,
  p_voting_deadline timestamptz,
  p_results_publish_at timestamptz,
  p_expected_submission_deadline timestamptz,
  p_expected_voting_deadline timestamptz,
  p_expected_results_publish_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  target public.competitions%rowtype;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select competition.* into target
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;

  if not found or not exists (
    select 1 from public.group_members as membership
    where membership.group_id = target.group_id
      and membership.user_id = actor
      and membership.role = 'admin'
  ) then
    raise exception 'Competition administrator access required'
      using errcode = '42501';
  end if;

  -- A draft's schedule is saved with the rest of the draft.
  if target.status not in ('submission', 'voting', 'review_pending') then
    raise exception 'Deadlines can only be changed while the competition is running'
      using errcode = '55000';
  end if;

  if target.submission_deadline is distinct from p_expected_submission_deadline
     or target.voting_deadline is distinct from p_expected_voting_deadline
     or target.results_publish_at is distinct from p_expected_results_publish_at then
    raise exception 'The deadlines were changed meanwhile. Reload and try again.'
      using errcode = '40001';
  end if;

  if p_submission_deadline is not null
     and p_submission_deadline is distinct from target.submission_deadline
     and target.status <> 'submission' then
    raise exception 'The submission deadline can only be changed while submissions are open'
      using errcode = '55000';
  end if;

  -- An unchanged time may lie in the past; a new one may not.
  if (p_submission_deadline is distinct from target.submission_deadline
        and p_submission_deadline <= clock_timestamp())
     or (p_voting_deadline is distinct from target.voting_deadline
        and p_voting_deadline <= clock_timestamp()) then
    raise exception 'Deadlines must be in the future' using errcode = '22023';
  end if;
  if p_results_publish_at is distinct from target.results_publish_at
     and p_results_publish_at <= clock_timestamp() then
    raise exception 'Scheduled publication time must be in the future'
      using errcode = '22023';
  end if;

  if p_submission_deadline is not null
     and p_voting_deadline is not null
     and p_voting_deadline <= p_submission_deadline then
    raise exception 'Voting deadline must be after the submission deadline'
      using errcode = '22023';
  end if;

  -- Results scheduled for publication must not come out before voting closes
  -- and the admin has reviewed them.
  if p_results_publish_at is not null
     and target.status in ('submission', 'voting')
     and (p_voting_deadline is distinct from target.voting_deadline
       or p_results_publish_at is distinct from target.results_publish_at)
     and (p_voting_deadline is null or p_voting_deadline >= p_results_publish_at) then
    raise exception 'Voting must close before the scheduled results publication'
      using errcode = '22023';
  end if;

  -- Every competition update is broadcast to members, so skip a no-op one.
  update public.competitions
    set submission_deadline = p_submission_deadline,
        voting_deadline = p_voting_deadline,
        results_publish_at = p_results_publish_at
    where id = p_competition_id
      and (submission_deadline is distinct from p_submission_deadline
        or voting_deadline is distinct from p_voting_deadline
        or results_publish_at is distinct from p_results_publish_at);
end;
$$;

revoke all on function public.set_competition_schedule(uuid, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.set_competition_schedule(uuid, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)
  to authenticated;

-- Kept for pages opened before this release: the publication time stays as it is.
create or replace function public.set_competition_deadlines(
  p_competition_id uuid,
  p_submission_deadline timestamptz,
  p_voting_deadline timestamptz,
  p_expected_submission_deadline timestamptz,
  p_expected_voting_deadline timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  publish_at timestamptz;
begin
  select competition.results_publish_at into publish_at
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;

  perform public.set_competition_schedule(
    p_competition_id, p_submission_deadline, p_voting_deadline, publish_at,
    p_expected_submission_deadline, p_expected_voting_deadline, publish_at
  );
end;
$$;

create function public.save_competition_details_and_schedule(
  p_competition_id uuid,
  p_name text,
  p_description text,
  p_rules text,
  p_max_submission_images integer,
  -- Null keeps the saved theme.
  p_topic text,
  p_submission_deadline timestamptz,
  p_voting_deadline timestamptz,
  p_results_publish_at timestamptz,
  p_expected_submission_deadline timestamptz,
  p_expected_voting_deadline timestamptz,
  p_expected_results_publish_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.set_competition_schedule(
    p_competition_id, p_submission_deadline, p_voting_deadline, p_results_publish_at,
    p_expected_submission_deadline, p_expected_voting_deadline, p_expected_results_publish_at
  );
  return public.save_competition_details(
    p_competition_id, p_name, p_description, p_rules, p_max_submission_images, p_topic
  );
end;
$$;

revoke all on function public.save_competition_details_and_schedule(uuid, text, text, text, integer, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.save_competition_details_and_schedule(uuid, text, text, text, integer, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)
  to authenticated;

commit;
