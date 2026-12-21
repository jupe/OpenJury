begin;

-- Drafts belong to the group's admins until submissions open: members read
-- only competitions that have left the draft status, and every member-facing
-- projection that lists or counts competitions follows the same rule.
-- Platform administrators read groups through get_platform_groups(), which is
-- unchanged and still counts drafts for them.

drop policy "Group members read competitions" on public.competitions;
create policy "Group members read competitions"
on public.competitions for select to authenticated
using (
  exists (
    select 1 from public.group_members
    where group_members.group_id = competitions.group_id
      and group_members.user_id = (select auth.uid())
      and (competitions.status <> 'draft' or group_members.role = 'admin')
  )
);

drop policy "Group members read categories" on public.categories;
create policy "Group members read categories"
on public.categories for select to authenticated
using (
  exists (
    select 1
    from public.competitions
    join public.group_members
      on group_members.group_id = competitions.group_id
    where competitions.id = categories.competition_id
      and group_members.user_id = (select auth.uid())
      and (competitions.status <> 'draft' or group_members.role = 'admin')
  )
);

-- Group counts: drafts count only for the group's admins, who also get the
-- number of drafts separately so a "view as member" display can leave them out.
drop function public.get_my_groups();
create function public.get_my_groups()
returns table (
  id uuid,
  name text,
  my_role text,
  member_count integer,
  admin_count integer,
  competition_count integer,
  active_competition_count integer,
  draft_competition_count integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select target_group.id, target_group.name, mine.role,
    (select count(*)::integer from public.group_members as membership
      where membership.group_id = target_group.id),
    (select count(*)::integer from public.group_members as membership
      where membership.group_id = target_group.id and membership.role = 'admin'),
    (select count(*)::integer from public.competitions as competition
      where competition.group_id = target_group.id
        and (competition.status <> 'draft' or mine.role = 'admin')),
    (select count(*)::integer from public.competitions as competition
      where competition.group_id = target_group.id
        and competition.status in ('submission', 'voting')),
    (select count(*)::integer from public.competitions as competition
      where competition.group_id = target_group.id
        and competition.status = 'draft' and mine.role = 'admin')
  from public.group_members as mine
  join public.groups as target_group on target_group.id = mine.group_id
  where mine.user_id = (select auth.uid())
  order by lower(target_group.name), target_group.id;
$$;

revoke all on function public.get_my_groups() from public, anon, authenticated, service_role;
grant execute on function public.get_my_groups() to authenticated;

create or replace function public.get_group_competition_progress(p_group_id uuid)
returns table (
  competition_id uuid,
  joined_count integer,
  participant_count integer,
  submitted_count integer,
  complete_ballot_count integer,
  eligible_voter_count integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_role text;
begin
  select membership.role into caller_role
    from public.group_members as membership
    where membership.group_id = p_group_id and membership.user_id = auth.uid();
  if auth.uid() is null or caller_role is null then
    raise exception 'Group membership required' using errcode = '42501';
  end if;

  return query
    select competition.id, counts.joined_count, counts.participant_count, counts.submitted_count,
      counts.complete_ballot_count, counts.eligible_voter_count
    from public.competitions as competition
    cross join lateral public.competition_participation_counts(competition.id) as counts
    where competition.group_id = p_group_id
      and (competition.status <> 'draft' or caller_role = 'admin');
end;
$$;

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
          where event.competition_id = competition.id and event.phase = 'results_published'),
        competition.voting_deadline, competition.submission_deadline
      ) end
    from public.competitions as competition
    join public.group_members as membership
      on membership.group_id = competition.group_id and membership.user_id = auth.uid()
    cross join lateral public.competition_participation_counts(competition.id) as counts
    where competition.status <> 'draft' or membership.role = 'admin';
end;
$$;

-- Members could join a draft early when they could see it. Now a draft is
-- not found for them, as it is everywhere else; admins may still join one.
create or replace function public.join_competition(p_competition_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  target_group_id uuid;
  target_status text;
  existing_role text;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('participant', 'audience') then
    raise exception 'Role must be participant or audience' using errcode = '22023';
  end if;

  select competition.group_id, competition.status
    into target_group_id, target_status
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;
  if not found or not exists (
    select 1 from public.group_members as membership
    where membership.group_id = target_group_id and membership.user_id = actor
      and (target_status <> 'draft' or membership.role = 'admin')
  ) then
    raise exception 'Competition not found or access denied' using errcode = '42501';
  end if;

  select participant.role into existing_role
    from public.competition_participants as participant
    where participant.competition_id = p_competition_id and participant.user_id = actor;
  if existing_role = p_role then
    return;
  end if;

  if existing_role is null then
    if target_status not in ('draft', 'submission')
       and not (p_role = 'audience' and target_status = 'voting') then
      raise exception 'This competition is no longer accepting %', p_role || 's'
        using errcode = '55000';
    end if;
  elsif target_status not in ('draft', 'submission') then
    raise exception 'Roles cannot change after voting starts' using errcode = '55000';
  elsif exists (
    select 1 from public.entries as entry
    where entry.competition_id = p_competition_id and entry.creator_id = actor
  ) then
    raise exception 'You already submitted an entry, so you stay a participant'
      using errcode = '55000';
  end if;

  insert into public.competition_participants (competition_id, user_id, role)
  values (p_competition_id, actor, p_role)
  on conflict (competition_id, user_id) do update set role = excluded.role, joined_at = now();
end;
$$;

-- A member's own role row names its competition, so it follows the
-- competition's visibility: rows of members who joined a draft before this
-- migration, or whose competition went back to draft, stay hidden meanwhile.
drop policy "Members read their own competition roles" on public.competition_participants;
create policy "Members read their own competition roles"
on public.competition_participants for select to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.competitions
    where competitions.id = competition_participants.competition_id
  )
);

-- Member RPCs that take a competition ID answer a draft as they answer an
-- unknown ID, before any data or feature-specific error. Everything else
-- (non-members, other phases) is left to the guarded function.
create function public.require_visible_competition(p_competition_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.competitions as competition
    where competition.id = p_competition_id
      and competition.status = 'draft'
      and not exists (
        select 1 from public.group_members as membership
        where membership.group_id = competition.group_id
          and membership.user_id = auth.uid()
          and membership.role = 'admin'
      )
  ) then
    raise exception 'Competition not found or access denied' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.require_visible_competition(uuid)
  from public, anon, authenticated, service_role;

alter function public.get_my_submission(uuid) rename to get_my_submission_unguarded;
revoke all on function public.get_my_submission_unguarded(uuid)
  from public, anon, authenticated, service_role;
create function public.get_my_submission(p_competition_id uuid)
returns table (id uuid, title text, media_keys text[], submission_text text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_visible_competition(p_competition_id);
  return query select * from public.get_my_submission_unguarded(p_competition_id);
end;
$$;
revoke all on function public.get_my_submission(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_my_submission(uuid) to authenticated;

alter function public.get_my_ballot(uuid) rename to get_my_ballot_unguarded;
revoke all on function public.get_my_ballot_unguarded(uuid)
  from public, anon, authenticated, service_role;
create function public.get_my_ballot(p_competition_id uuid)
returns table (entry_number bigint, category_id uuid, score integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_visible_competition(p_competition_id);
  return query select * from public.get_my_ballot_unguarded(p_competition_id);
end;
$$;
revoke all on function public.get_my_ballot(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_my_ballot(uuid) to authenticated;

alter function public.save_submission(uuid, uuid, text, text[]) rename to save_submission_unguarded;
revoke all on function public.save_submission_unguarded(uuid, uuid, text, text[])
  from public, anon, authenticated, service_role;
create function public.save_submission(
  p_competition_id uuid,
  p_entry_id uuid,
  p_title text,
  p_media_keys text[]
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_visible_competition(p_competition_id);
  return public.save_submission_unguarded(p_competition_id, p_entry_id, p_title, p_media_keys);
end;
$$;
revoke all on function public.save_submission(uuid, uuid, text, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.save_submission(uuid, uuid, text, text[]) to authenticated;

alter function public.save_text_submission(uuid, uuid, text, text) rename to save_text_submission_unguarded;
revoke all on function public.save_text_submission_unguarded(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
create function public.save_text_submission(
  p_competition_id uuid,
  p_entry_id uuid,
  p_title text,
  p_submission_text text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_visible_competition(p_competition_id);
  return public.save_text_submission_unguarded(p_competition_id, p_entry_id, p_title, p_submission_text);
end;
$$;
revoke all on function public.save_text_submission(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_text_submission(uuid, uuid, text, text) to authenticated;

alter function public.save_ballot(uuid, bigint, jsonb) rename to save_ballot_unguarded;
revoke all on function public.save_ballot_unguarded(uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
create function public.save_ballot(
  p_competition_id uuid,
  p_entry_number bigint,
  p_scores jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_visible_competition(p_competition_id);
  perform public.save_ballot_unguarded(p_competition_id, p_entry_number, p_scores);
end;
$$;
revoke all on function public.save_ballot(uuid, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_ballot(uuid, bigint, jsonb) to authenticated;

commit;
