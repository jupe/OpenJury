-- Deadlines stay editable once a competition is running.
--
-- Before this migration only a draft's deadlines could change. When the
-- deadline worker had closed submissions, reopening them left the expired
-- submission deadline in place, so the next process_remote_competition_deadlines
-- run moved the competition straight back to voting.
--
-- transition_competition now clears expired deadlines when submissions are
-- reopened, in the same transaction, so the worker cannot undo the change. The
-- admin then sets new ones with set_competition_deadlines, which works while
-- submissions are open, during voting and in review (so that reopening voting
-- after its deadline is possible once the deadline has been moved).
begin;

create or replace function public.transition_competition(
  p_competition_id uuid,
  p_target_status text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  target_group_id uuid;
  current_status text;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select competition.group_id, competition.status
    into target_group_id, current_status
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;

  if not found or not exists (
    select 1 from public.group_members as membership
    where membership.group_id = target_group_id
      and membership.user_id = actor
      and membership.role = 'admin'
  ) then
    raise exception 'Competition administrator access required'
      using errcode = '42501';
  end if;

  if p_target_status is null or not (
    (current_status = 'draft' and p_target_status = 'submission')
    or (current_status = 'submission' and p_target_status = 'voting')
    or (current_status = 'voting' and p_target_status = 'review_pending')
    or (current_status = 'submission' and p_target_status = 'draft')
    or (current_status = 'voting' and p_target_status = 'submission')
    or (current_status = 'review_pending' and p_target_status = 'voting')
    or (current_status = 'results_published' and p_target_status = 'review_pending')
  ) then
    raise exception 'Invalid competition status transition'
      using errcode = '55000';
  end if;

  if current_status = 'submission' and p_target_status = 'draft'
     and exists (
       select 1 from public.competition_start_email_outbox as email
       where email.competition_id = p_competition_id
     ) then
    raise exception 'Competition cannot return to draft after start notifications were queued'
      using errcode = '55000';
  end if;

  if current_status = 'voting' and p_target_status = 'submission' then
    if exists (
      select 1
      from public.votes as vote
      join public.entries as entry on entry.id = vote.entry_id
      where entry.competition_id = p_competition_id
    ) then
      raise exception 'Competition cannot reopen submissions after voting has started'
        using errcode = '55000';
    end if;
    update public.entries
      set random_number = null
      where competition_id = p_competition_id;
    -- An expired deadline would close the reopened phase again at once.
    update public.competitions
      set submission_deadline = case
            when submission_deadline <= clock_timestamp() then null
            else submission_deadline end,
          voting_deadline = case
            when voting_deadline <= clock_timestamp() then null
            else voting_deadline end
      where id = p_competition_id
        and (submission_deadline <= clock_timestamp()
          or voting_deadline <= clock_timestamp());
  end if;

  if current_status = 'review_pending' and p_target_status = 'voting' then
    if exists (
      select 1 from public.competitions as competition
      where competition.id = p_competition_id
        and competition.voting_deadline is not null
        and competition.voting_deadline <= clock_timestamp()
    ) then
      raise exception 'Competition cannot reopen voting after the voting deadline'
        using errcode = '55000';
    end if;
    update public.competitions
      set results_publish_at = null
      where id = p_competition_id;
  end if;

  if current_status = 'results_published' and p_target_status = 'review_pending' then
    delete from public.published_competition_results
      where competition_id = p_competition_id;
    delete from public.published_competition_category_results
      where competition_id = p_competition_id;
    update public.competitions
      set results_publish_at = null
      where id = p_competition_id;
  end if;

  if p_target_status = 'voting' then
    perform public.assign_competition_entry_numbers(p_competition_id);
  end if;

  update public.competitions
    set status = p_target_status
    where id = p_competition_id;

  return p_target_status;
end;
$$;

-- The expected values are the deadlines the admin's form opened with: a save
-- based on deadlines another admin has changed since is refused, so it cannot
-- silently undo that change.
create function public.set_competition_deadlines(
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
     or target.voting_deadline is distinct from p_expected_voting_deadline then
    raise exception 'The deadlines were changed meanwhile. Reload and try again.'
      using errcode = '40001';
  end if;

  if p_submission_deadline is distinct from target.submission_deadline
     and target.status <> 'submission' then
    raise exception 'The submission deadline can only be changed while submissions are open'
      using errcode = '55000';
  end if;

  -- An unchanged deadline may lie in the past; a new one may not.
  if (p_submission_deadline is distinct from target.submission_deadline
        and p_submission_deadline <= clock_timestamp())
     or (p_voting_deadline is distinct from target.voting_deadline
        and p_voting_deadline <= clock_timestamp()) then
    raise exception 'Deadlines must be in the future' using errcode = '22023';
  end if;

  if p_submission_deadline is not null
     and p_voting_deadline is not null
     and p_voting_deadline <= p_submission_deadline then
    raise exception 'Voting deadline must be after the submission deadline'
      using errcode = '22023';
  end if;

  -- Results scheduled for publication must not come out before voting closes
  -- and the admin has reviewed them.
  if target.results_publish_at is not null
     and target.status in ('submission', 'voting')
     and p_voting_deadline is distinct from target.voting_deadline
     and (p_voting_deadline is null or p_voting_deadline >= target.results_publish_at) then
    raise exception 'Voting must close before the scheduled results publication'
      using errcode = '22023';
  end if;

  -- Every competition update is broadcast to members, so skip a no-op one.
  update public.competitions
    set submission_deadline = p_submission_deadline,
        voting_deadline = p_voting_deadline
    where id = p_competition_id
      and (submission_deadline is distinct from p_submission_deadline
        or voting_deadline is distinct from p_voting_deadline);
end;
$$;

revoke all on function public.set_competition_deadlines(uuid, timestamptz, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.set_competition_deadlines(uuid, timestamptz, timestamptz, timestamptz, timestamptz)
  to authenticated;

commit;
