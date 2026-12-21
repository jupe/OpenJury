begin;

create or replace function public.get_my_competition_progress()
returns table (
  competition_id uuid,
  joined_count integer,
  participant_count integer,
  submitted_count integer,
  complete_ballot_count integer,
  eligible_voter_count integer,
  finished_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  return query
    select competition.id, counts.joined_count, counts.participant_count, counts.submitted_count,
      counts.complete_ballot_count, counts.eligible_voter_count,
      case when competition.status = 'results_published' then coalesce(
        (select max(result.published_at) from public.published_competition_results as result
          where result.competition_id = competition.id),
        (select max(event.created_at) from public.competition_push_events as event
          where event.competition_id = competition.id and event.phase = 'results_published'
            and event.kind = 'phase'),
        competition.voting_deadline, competition.submission_deadline
      ) end
    from public.competitions as competition
    join public.group_members as membership
      on membership.group_id = competition.group_id and membership.user_id = auth.uid()
    cross join lateral public.competition_participation_counts(competition.id) as counts
    where competition.status <> 'draft' or membership.role = 'admin';
end;
$$;

commit;
