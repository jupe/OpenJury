begin;

-- Pushes that keep a group's admins up to date: a new member or join request,
-- a new entry, a completed ballot, and the competition status changes the
-- automatic phase pushes (migrations 31 and 55) do not announce. They carry
-- only totals, never who did something. Nobody is told about their own action.

-- Notifications are on unless an admin turns them off for a group. Kept apart
-- from group_members, whose changes are broadcast to the whole group.
create table public.group_admin_push_opt_outs (
  group_id uuid not null,
  user_id uuid not null,
  primary key (group_id, user_id),
  foreign key (group_id, user_id) references public.group_members(group_id, user_id) on delete cascade
);
alter table public.group_admin_push_opt_outs enable row level security;
revoke all on public.group_admin_push_opt_outs from public, anon, authenticated, service_role;

-- One lasting row per device, subject and kind. event_count is what has
-- happened since the last delivery, so a burst becomes one notification and
-- nothing is pending at zero.
create table public.group_admin_push_queue (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.web_push_subscriptions(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  competition_id uuid references public.competitions(id) on delete cascade,
  subject_id uuid not null generated always as (coalesce(competition_id, group_id)) stored,
  kind text not null check (kind in ('member', 'join_request', 'entry', 'vote',
    'voting_closed', 'results_withdrawn', 'returned_to_draft')),
  event_count integer not null default 1 check (event_count >= 0),
  -- The part of event_count that the current lease delivers.
  claimed_count integer not null default 0,
  claim_token uuid,
  claimed_until timestamptz,
  claimed_revision uuid,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null,
  check ((competition_id is null) = (kind in ('member', 'join_request'))),
  unique (subscription_id, kind, subject_id)
);
create index group_admin_push_pending_idx on public.group_admin_push_queue(next_attempt_at, id)
  where event_count > 0;
create index group_admin_push_group_idx on public.group_admin_push_queue(group_id);
create index group_admin_push_competition_idx on public.group_admin_push_queue(competition_id)
  where competition_id is not null;
alter table public.group_admin_push_queue enable row level security;
revoke all on public.group_admin_push_queue from public, anon, authenticated, service_role;

create function public.get_my_group_admin_push(p_group_id uuid)
returns boolean language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  return not exists (
    select 1 from public.group_admin_push_opt_outs as opt_out
    where opt_out.group_id = p_group_id and opt_out.user_id = auth.uid());
end;
$$;

create function public.set_my_group_admin_push(p_group_id uuid, p_enabled boolean)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  if p_enabled is null then
    raise exception 'Choose whether to receive notifications' using errcode = '22023';
  end if;
  if p_enabled then
    delete from public.group_admin_push_opt_outs as opt_out
      where opt_out.group_id = p_group_id and opt_out.user_id = auth.uid();
  else
    insert into public.group_admin_push_opt_outs (group_id, user_id)
      values (p_group_id, auth.uid()) on conflict do nothing;
  end if;
end;
$$;

-- Queues one event for every device of the group's admins, except the person
-- who acts and p_subject_id, the person it is about.
create function public.queue_group_admin_push(
  p_group_id uuid, p_competition_id uuid, p_kind text, p_delay interval, p_subject_id uuid default null
)
returns void language sql security definer set search_path = ''
as $$
  insert into public.group_admin_push_queue as queue
    (subscription_id, group_id, competition_id, kind, next_attempt_at)
  select subscription.id, p_group_id, p_competition_id, p_kind, clock_timestamp() + p_delay
  from public.group_members as membership
  join public.web_push_subscriptions as subscription on subscription.user_id = membership.user_id
  where membership.group_id = p_group_id and membership.role = 'admin'
    and membership.user_id is distinct from auth.uid()
    and membership.user_id is distinct from p_subject_id
    and not exists (
      select 1 from public.group_admin_push_opt_outs as opt_out
      where opt_out.group_id = p_group_id and opt_out.user_id = membership.user_id)
  -- Always the same order, so concurrent events cannot deadlock.
  order by subscription.id
  on conflict (subscription_id, kind, subject_id) do update
    set event_count = queue.event_count + 1,
      attempts = case when queue.event_count = 0 then 0 else queue.attempts end,
      next_attempt_at = case when queue.event_count = 0 then excluded.next_attempt_at
        else queue.next_attempt_at end;
$$;

create function public.queue_group_admin_member_push()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform public.queue_group_admin_push(new.group_id, null, 'member', interval '2 minutes', new.user_id);
  return null;
end;
$$;
create trigger group_members_queue_admin_push after insert on public.group_members
  for each row execute function public.queue_group_admin_member_push();

create function public.queue_group_admin_join_request_push()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform public.queue_group_admin_push(new.group_id, null, 'join_request', interval '0', new.user_id);
  return null;
end;
$$;
create trigger group_join_requests_queue_admin_push after insert on public.group_join_requests
  for each row execute function public.queue_group_admin_join_request_push();

-- An entry is inserted once, by its first save; edits update it.
create function public.queue_group_admin_entry_push()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform public.queue_group_admin_push(competition.group_id, competition.id, 'entry',
      interval '2 minutes', new.creator_id)
    from public.competitions as competition where competition.id = new.competition_id;
  return null;
end;
$$;
create trigger entries_queue_admin_push after insert on public.entries
  for each row execute function public.queue_group_admin_entry_push();

-- Scores are saved entry by entry, so a vote counts once the voter has scored
-- every entry in every category, as in competition_participation_counts. The
-- transition table holds only inserted scores: changing a score, an upsert
-- that updates, never notifies.
create function public.queue_group_admin_vote_push()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform public.queue_group_admin_push(competition.group_id, competition.id, 'vote',
      interval '2 minutes', ballot.voter_id)
    from (
      select distinct entry.competition_id, vote.voter_id
      from inserted_votes as vote join public.entries as entry on entry.id = vote.entry_id
    ) as ballot
    join public.competitions as competition on competition.id = ballot.competition_id
    where not exists (
      select 1 from public.entries as entry
      cross join public.categories as category
      where entry.competition_id = competition.id and not entry.is_disqualified
        and entry.creator_id <> ballot.voter_id and category.competition_id = competition.id
        and not exists (
          select 1 from public.votes as vote
          where vote.entry_id = entry.id and vote.voter_id = ballot.voter_id
            and vote.category_id = category.id));
  return null;
end;
$$;
create trigger votes_queue_admin_push after insert on public.votes
  referencing new table as inserted_votes
  for each statement execute function public.queue_group_admin_vote_push();

-- Opening submissions, opening voting and publishing results already notify
-- every member, admins included.
create function public.queue_group_admin_status_push()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  change text := case
    when new.status = 'review_pending' and old.status = 'voting' then 'voting_closed'
    when new.status = 'review_pending' and old.status = 'results_published' then 'results_withdrawn'
    when new.status = 'draft' and old.status <> 'draft' then 'returned_to_draft'
  end;
begin
  if new.status is distinct from old.status then
    -- Earlier news of the competition is void, even while being delivered:
    -- returning to a status must not revive it.
    update public.group_admin_push_queue as queue
      set event_count = 0, claimed_count = 0, claim_token = null, claimed_until = null
      where queue.competition_id = new.id and queue.event_count > 0;
  end if;
  if change is not null then
    perform public.queue_group_admin_push(new.group_id, new.id, change, interval '0');
  end if;
  return null;
end;
$$;
create trigger competitions_queue_admin_push after update of status on public.competitions
  for each row execute function public.queue_group_admin_status_push();

-- Whether a queued notification is still wanted and true: the recipient is an
-- admin who has not opted out, and the group or competition is still where the
-- notification says. Late entries and votes give way to the phase change.
create function public.group_admin_push_relevant(p_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.group_admin_push_queue as queue
    join public.web_push_subscriptions as subscription on subscription.id = queue.subscription_id
    join public.group_members as membership on membership.group_id = queue.group_id
      and membership.user_id = subscription.user_id and membership.role = 'admin'
    left join public.competitions as competition on competition.id = queue.competition_id
    where queue.id = p_id
      and not exists (
        select 1 from public.group_admin_push_opt_outs as opt_out
        where opt_out.group_id = queue.group_id and opt_out.user_id = subscription.user_id)
      and case queue.kind
        when 'member' then true
        when 'join_request' then exists (
          select 1 from public.group_join_requests as request where request.group_id = queue.group_id)
        when 'entry' then competition.status = 'submission'
        when 'vote' then competition.status = 'voting'
        when 'returned_to_draft' then competition.status = 'draft'
        else competition.status = 'review_pending'
      end
  );
$$;

-- The next notification due, with totals as of now: members or waiting
-- requests of the group; entries of participants; complete ballots of
-- eligible voters.
create function public.claim_group_admin_push()
returns table(id uuid, claim_token uuid, kind text, locale text, subscription jsonb,
  group_id uuid, group_name text, competition_id uuid, competition_name text,
  event_count integer, done_count integer, total_count integer)
language plpgsql security definer set search_path = ''
as $$
declare candidate uuid;
begin
  loop
    select queue.id into candidate from public.group_admin_push_queue as queue
      where queue.event_count > 0 and queue.next_attempt_at <= clock_timestamp()
        and (queue.claimed_until is null or queue.claimed_until < clock_timestamp())
      order by queue.next_attempt_at, queue.id limit 1 for update of queue skip locked;
    exit when not found;
    if not public.group_admin_push_relevant(candidate) then
      update public.group_admin_push_queue as queue
        set event_count = 0, claimed_count = 0, claim_token = null, claimed_until = null
        where queue.id = candidate;
      continue;
    end if;
    return query
      with claimed as (
        update public.group_admin_push_queue as queue
          set claim_token = gen_random_uuid(), claimed_until = clock_timestamp() + interval '2 minutes',
            claimed_count = queue.event_count, attempts = least(queue.attempts + 1, 100),
            claimed_revision = subscription.revision
          from public.web_push_subscriptions as subscription
          where queue.id = candidate and subscription.id = queue.subscription_id
          returning queue.*
      )
      select claimed.id, claimed.claim_token, claimed.kind, subscription.locale,
        jsonb_build_object('endpoint', subscription.endpoint, 'keys',
          jsonb_build_object('p256dh', subscription.p256dh, 'auth', subscription.auth)),
        community.id, community.name, competition.id, competition.name, claimed.claimed_count,
        case when claimed.kind = 'entry' then counts.submitted_count
          when claimed.kind in ('vote', 'voting_closed') then counts.complete_ballot_count end,
        case claimed.kind
          when 'member' then (select count(*)::integer from public.group_members as membership
            where membership.group_id = claimed.group_id)
          when 'join_request' then (select count(*)::integer from public.group_join_requests as request
            where request.group_id = claimed.group_id)
          when 'entry' then counts.participant_count
          when 'vote' then counts.eligible_voter_count
          when 'voting_closed' then counts.eligible_voter_count
        end
      from claimed
      join public.web_push_subscriptions as subscription on subscription.id = claimed.subscription_id
      join public.groups as community on community.id = claimed.group_id
      left join public.competitions as competition on competition.id = claimed.competition_id
      left join lateral public.competition_participation_counts(claimed.competition_id) as counts
        on claimed.competition_id is not null;
    return;
  end loop;
end;
$$;

create function public.group_admin_push_claim_active(p_id uuid, p_claim_token uuid)
returns boolean language sql security definer set search_path = ''
as $$
  select exists (
    select 1 from public.group_admin_push_queue as queue
    join public.web_push_subscriptions as subscription on subscription.id = queue.subscription_id
    where queue.id = p_id and queue.claim_token = p_claim_token
      and subscription.revision = queue.claimed_revision
      and queue.claimed_until > clock_timestamp()
  ) and public.group_admin_push_relevant(p_id);
$$;

create function public.finish_group_admin_push(p_id uuid, p_claim_token uuid, p_outcome text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare target public.group_admin_push_queue;
begin
  if p_outcome is null or p_outcome not in ('sent', 'expired', 'retry', 'skipped') then
    raise exception 'Invalid outcome' using errcode = '22023';
  end if;
  select * into target from public.group_admin_push_queue as queue
    where queue.id = p_id and queue.claim_token = p_claim_token
      and queue.claimed_until > clock_timestamp() for update;
  if not found then return false; end if;
  if p_outcome in ('sent', 'skipped') and exists (
    select 1 from public.web_push_subscriptions as subscription
    where subscription.id = target.subscription_id and subscription.revision <> target.claimed_revision
  ) and public.group_admin_push_relevant(target.id) then
    -- A stale key snapshot is never final.
    p_outcome := 'retry';
  end if;
  if p_outcome = 'expired' then
    -- A stale 410 must never delete a concurrently refreshed subscription.
    delete from public.web_push_subscriptions as subscription
      where subscription.id = target.subscription_id and subscription.revision = target.claimed_revision;
    if found then return true; end if;
    p_outcome := 'retry';
  end if;
  -- What happened during the delivery stays queued for the next notification.
  update public.group_admin_push_queue as queue
    set event_count = case when p_outcome = 'retry' then queue.event_count
        else queue.event_count - queue.claimed_count end,
      attempts = case when p_outcome = 'retry' then queue.attempts else 0 end,
      next_attempt_at = clock_timestamp() + case when p_outcome = 'retry'
        then make_interval(secs => least(3600, (30 * power(2, least(target.attempts - 1, 7)))::integer))
        when target.kind in ('member', 'entry', 'vote') then interval '2 minutes'
        else interval '0' end,
      claimed_count = 0, claimed_until = null, claim_token = null, claimed_revision = null
    where queue.id = target.id;
  return true;
end;
$$;

-- Nothing is due or failing; news still being collected does not count.
create function public.all_group_admin_push_sent()
returns boolean language sql security definer set search_path = ''
as $$
  select not exists (
    select 1 from public.group_admin_push_queue as queue
    where queue.event_count > 0 and (queue.attempts > 0 or queue.next_attempt_at <= clock_timestamp())
      and public.group_admin_push_relevant(queue.id)
  );
$$;

revoke all on function public.get_my_group_admin_push(uuid), public.set_my_group_admin_push(uuid, boolean),
  public.queue_group_admin_push(uuid, uuid, text, interval, uuid),
  public.queue_group_admin_member_push(), public.queue_group_admin_join_request_push(),
  public.queue_group_admin_entry_push(), public.queue_group_admin_vote_push(),
  public.queue_group_admin_status_push(), public.group_admin_push_relevant(uuid),
  public.claim_group_admin_push(), public.group_admin_push_claim_active(uuid, uuid),
  public.finish_group_admin_push(uuid, uuid, text), public.all_group_admin_push_sent()
  from public, anon, authenticated, service_role;
grant execute on function public.get_my_group_admin_push(uuid), public.set_my_group_admin_push(uuid, boolean)
  to authenticated;
grant execute on function public.claim_group_admin_push(), public.group_admin_push_claim_active(uuid, uuid),
  public.finish_group_admin_push(uuid, uuid, text), public.all_group_admin_push_sent() to service_role;

commit;
