begin;

-- An admin can remind the members who still have something to do in an open
-- phase. Each reminder is an event beside the automatic phase events: people
-- with a push subscription get a push, others an email.
alter table public.competition_push_events
  add column kind text not null default 'phase' check (kind in ('phase', 'reminder')),
  -- The admin who sent it, who is never reminded.
  add column reminder_actor_id uuid references auth.users(id) on delete set null,
  -- Whether the server could send email, so a dead device may fall back to it.
  add column reminder_email boolean not null default false,
  -- Published results are never reminded of, so their events keep dating the publication.
  add constraint competition_push_events_reminder_phase
    check (kind = 'phase' or phase in ('submission', 'voting'));
create index competition_push_events_reminder_actor_idx
  on public.competition_push_events(reminder_actor_id) where reminder_actor_id is not null;

-- Holds no addresses: the current one is read when the email is claimed.
create table public.competition_reminder_email_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.competition_push_events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  claim_token uuid,
  claimed_until timestamptz,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  unique (event_id, user_id)
);
create index competition_reminder_email_pending_idx
  on public.competition_reminder_email_outbox(next_attempt_at, id) where finished_at is null;
create index competition_reminder_email_user_idx on public.competition_reminder_email_outbox(user_id);
alter table public.competition_reminder_email_outbox enable row level security;
revoke all on public.competition_reminder_email_outbox from public, anon, authenticated, service_role;

-- The address a reminder may go to, or null: confirmed, and not the reserved
-- sign-in address of a username account.
create function public.reminder_email_address(p_user_id uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select account.email::text from auth.users account
  where account.id = p_user_id and btrim(coalesce(account.email, '')) <> ''
    and account.email_confirmed_at is not null
    and not public.is_username_account_email(account.email::text);
$$;

-- Members with something left to do in the open phase; one of them when
-- p_user_id is given. Submissions: members without a role, and participants
-- without an entry. Voting: members who may vote, or may still join the
-- audience, and have not scored every entry in every category.
create function public.competition_reminder_recipients(
  p_competition_id uuid, p_actor_id uuid, p_user_id uuid default null
)
returns table (user_id uuid) language sql stable security definer set search_path = ''
as $$
  select member.user_id
  from public.competitions competition
  join public.group_members member on member.group_id = competition.group_id
  left join public.competition_participants participant
    on participant.competition_id = competition.id and participant.user_id = member.user_id
  where competition.id = p_competition_id
    and (p_user_id is null or member.user_id = p_user_id)
    and member.user_id is distinct from p_actor_id
    and case competition.status
      when 'submission' then
        (competition.submission_deadline is null or competition.submission_deadline > clock_timestamp())
        and (participant.role is null or (participant.role = 'participant' and not exists (
          select 1 from public.entries entry
          where entry.competition_id = competition.id and entry.creator_id = member.user_id
        )))
      when 'voting' then
        (competition.voting_deadline is null or competition.voting_deadline > clock_timestamp())
        and (participant.role is null or participant.role = 'audience' or competition.allow_participant_voting)
        and exists (
          select 1 from public.entries entry
          cross join public.categories category
          where entry.competition_id = competition.id and not entry.is_disqualified
            and entry.creator_id <> member.user_id and category.competition_id = competition.id
            and not exists (
              select 1 from public.votes vote
              where vote.entry_id = entry.id and vote.voter_id = member.user_id
                and vote.category_id = category.id
            )
        )
      else false
    end;
$$;

-- How each recipient is reached: 'push', else 'email', else 'none'.
create function public.competition_reminder_channels(
  p_competition_id uuid, p_actor_id uuid, p_push boolean, p_email boolean
)
returns table (user_id uuid, channel text) language sql stable security definer set search_path = ''
as $$
  select recipient.user_id, case
    when p_push and exists (
      select 1 from public.web_push_subscriptions subscription where subscription.user_id = recipient.user_id
    ) then 'push'
    when p_email and public.reminder_email_address(recipient.user_id) is not null then 'email'
    else 'none'
  end
  from public.competition_reminder_recipients(p_competition_id, p_actor_id) recipient;
$$;

-- p_push and p_email tell which channels the server is configured for.
create function public.get_competition_reminder_status(p_competition_id uuid, p_push boolean, p_email boolean)
returns table (
  phase text, push_count integer, email_count integer, unreachable_count integer,
  next_allowed_at timestamptz, pending boolean
)
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.authorize_competition_push(p_competition_id);
  return query
    select
      -- Null outside the phases, and after the deadline, that can be reminded of.
      case when (competition.status = 'submission'
          and (competition.submission_deadline is null or competition.submission_deadline > clock_timestamp()))
        or (competition.status = 'voting'
          and (competition.voting_deadline is null or competition.voting_deadline > clock_timestamp()))
        then competition.status end,
      counts.push, counts.email, counts.unreachable,
      -- One reminder per competition a day, whichever admin sends it.
      (select max(event.created_at) + interval '24 hours' from public.competition_push_events event
        where event.competition_id = competition.id and event.kind = 'reminder'
          and event.created_at > clock_timestamp() - interval '24 hours'),
      exists (
        select 1 from public.competition_push_events event
        where event.competition_id = competition.id and event.kind = 'reminder' and (
          exists (select 1 from public.competition_push_outbox outbox
            where outbox.event_id = event.id and outbox.finished_at is null)
          or exists (select 1 from public.competition_reminder_email_outbox outbox
            where outbox.event_id = event.id and outbox.finished_at is null))
      )
    from public.competitions competition
    cross join lateral (
      select (count(*) filter (where recipient.channel = 'push'))::integer push,
        (count(*) filter (where recipient.channel = 'email'))::integer email,
        (count(*) filter (where recipient.channel = 'none'))::integer unreachable
      from public.competition_reminder_channels(competition.id, auth.uid(), p_push, p_email) recipient
    ) counts
    where competition.id = p_competition_id;
end;
$$;

-- p_phase is the phase the admin saw, so nobody is reminded of another one.
create function public.queue_competition_reminder(
  p_competition_id uuid, p_phase text, p_push boolean, p_email boolean
)
returns table (
  phase text, push_count integer, email_count integer, unreachable_count integer,
  next_allowed_at timestamptz, pending boolean
)
language plpgsql security definer set search_path = ''
as $$
declare
  status record;
  reminder uuid;
begin
  perform public.authorize_competition_push(p_competition_id);
  -- Admins sending at once take turns, and the phase cannot change meanwhile.
  perform 1 from public.competitions competition where competition.id = p_competition_id for update;
  select * into status from public.get_competition_reminder_status(p_competition_id, p_push, p_email);
  if status.phase is null or status.phase is distinct from p_phase then
    raise exception 'Competition phase or deadline does not support this reminder' using errcode = '55000';
  end if;
  if status.next_allowed_at is not null then
    raise exception 'Competition reminder already sent today' using errcode = '54000';
  end if;
  if status.push_count + status.email_count = 0 then
    raise exception 'No reachable reminder recipients' using errcode = '22023';
  end if;

  -- Yesterday's undelivered reminders give way to this one.
  update public.competition_push_outbox outbox
    set finished_at = clock_timestamp(), claim_token = null, claimed_until = null
    from public.competition_push_events event
    where event.id = outbox.event_id and event.competition_id = p_competition_id
      and event.kind = 'reminder' and outbox.finished_at is null;
  update public.competition_reminder_email_outbox outbox
    set finished_at = clock_timestamp(), claim_token = null, claimed_until = null
    from public.competition_push_events event
    where event.id = outbox.event_id and event.competition_id = p_competition_id
      and outbox.finished_at is null;

  insert into public.competition_push_events(competition_id, phase, kind, reminder_actor_id, reminder_email)
    values (p_competition_id, status.phase, 'reminder', auth.uid(), p_email)
    returning id into reminder;
  with recipient as materialized (
    select * from public.competition_reminder_channels(p_competition_id, auth.uid(), p_push, p_email)
  ), pushes as (
    insert into public.competition_push_outbox(event_id, subscription_id)
      select reminder, subscription.id from recipient
      join public.web_push_subscriptions subscription on subscription.user_id = recipient.user_id
      where recipient.channel = 'push'
  )
  insert into public.competition_reminder_email_outbox(event_id, user_id)
    select reminder, recipient.user_id from recipient where recipient.channel = 'email';

  return query select * from public.get_competition_reminder_status(p_competition_id, p_push, p_email);
end;
$$;

-- A phase change also retires reminder emails, so reopening the phase later
-- does not send them.
create or replace function public.queue_competition_push()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare event uuid;
begin
  if new.status is distinct from old.status then
    -- Retire even leased work before opening a new occurrence of a phase.
    update public.competition_push_outbox outbox
      set finished_at = clock_timestamp(), claim_token = null, claimed_until = null
      from public.competition_push_events event
      where outbox.event_id = event.id and event.competition_id = new.id
        and outbox.finished_at is null;
    update public.competition_reminder_email_outbox outbox
      set finished_at = clock_timestamp(), claim_token = null, claimed_until = null
      from public.competition_push_events event
      where outbox.event_id = event.id and event.competition_id = new.id
        and outbox.finished_at is null;
  end if;
  if new.status is distinct from old.status and new.status in ('submission', 'voting', 'results_published') then
    insert into public.competition_push_events(competition_id, phase)
      values (new.id, new.status)
      returning id into event;
    insert into public.competition_push_outbox(event_id, subscription_id)
      select event, subscription.id from public.web_push_subscriptions subscription
      join public.group_members member on member.user_id = subscription.user_id
      where member.group_id = new.group_id;
  end if;
  return new;
end;
$$;

-- Also returns the kind of event. A reminder is dropped once its recipient has
-- done their part; only the candidate is checked, so a drain stays linear.
drop function public.claim_competition_push(uuid);
create function public.claim_competition_push(p_competition_id uuid)
returns table(id uuid, claim_token uuid, event_id uuid, phase text, locale text,
  subscription jsonb, competition_name text, kind text)
language plpgsql security definer set search_path = ''
as $$
declare candidate record;
begin
  -- Revoked memberships must not hold a queue pending or reveal addresses.
  update public.competition_push_outbox outbox set finished_at = clock_timestamp(),
    claim_token = null, claimed_until = null
    from public.competition_push_events event, public.competitions competition,
      public.web_push_subscriptions subscription
    where outbox.event_id = event.id and event.competition_id = competition.id
      and competition.id = p_competition_id and subscription.id = outbox.subscription_id
      and outbox.finished_at is null and (competition.status <> event.phase or not exists (
        select 1 from public.group_members member
        where member.group_id = competition.group_id and member.user_id = subscription.user_id
      ));
  loop
    select outbox.id, event.kind, event.reminder_actor_id, subscription.user_id into candidate
      from public.competition_push_outbox outbox
      join public.competition_push_events event on event.id = outbox.event_id
      join public.competitions competition on competition.id = event.competition_id
      join public.web_push_subscriptions subscription on subscription.id = outbox.subscription_id
      where event.competition_id = p_competition_id and competition.status = event.phase
        and outbox.finished_at is null
        and outbox.next_attempt_at <= clock_timestamp()
        and (outbox.claimed_until is null or outbox.claimed_until < clock_timestamp())
      order by event.created_at, outbox.id limit 1 for update of outbox skip locked;
    exit when not found;
    if candidate.kind = 'reminder' and not exists (
      select 1 from public.competition_reminder_recipients(
        p_competition_id, candidate.reminder_actor_id, candidate.user_id)
    ) then
      update public.competition_push_outbox outbox
        set finished_at = clock_timestamp(), claim_token = null, claimed_until = null
        where outbox.id = candidate.id;
      continue;
    end if;
    return query
      with claimed as (
        update public.competition_push_outbox outbox
          set claim_token = gen_random_uuid(), claimed_until = clock_timestamp() + interval '2 minutes',
            attempts = least(outbox.attempts + 1, 100),
            claimed_revision = subscription.revision
          from public.web_push_subscriptions subscription
          where outbox.id = candidate.id and subscription.id = outbox.subscription_id
          returning outbox.*
      )
      select claimed.id, claimed.claim_token, event.id, event.phase, subscription.locale,
        jsonb_build_object('endpoint', subscription.endpoint, 'keys',
          jsonb_build_object('p256dh', subscription.p256dh, 'auth', subscription.auth)),
        competition.name, event.kind
      from claimed join public.competition_push_events event on event.id = claimed.event_id
        join public.web_push_subscriptions subscription on subscription.id = claimed.subscription_id
        join public.competitions competition on competition.id = event.competition_id;
    return;
  end loop;
end;
$$;

create or replace function public.competition_push_claim_active(p_id uuid, p_claim_token uuid)
returns boolean language sql security definer set search_path = ''
as $$
  select exists (
    select 1 from public.competition_push_outbox outbox
    join public.competition_push_events event on event.id = outbox.event_id
    join public.competitions competition on competition.id = event.competition_id
    join public.web_push_subscriptions subscription on subscription.id = outbox.subscription_id
    join public.group_members member on member.group_id = competition.group_id and member.user_id = subscription.user_id
    where outbox.id = p_id and outbox.claim_token = p_claim_token and outbox.finished_at is null
      and competition.status = event.phase
      and subscription.revision = outbox.claimed_revision
      and outbox.claimed_until > clock_timestamp()
      and (event.kind <> 'reminder' or exists (
        select 1 from public.competition_reminder_recipients(
          competition.id, event.reminder_actor_id, subscription.user_id)))
  );
$$;

-- Unchanged but for the email that replaces a reminder to a dead device.
create or replace function public.finish_competition_push(p_id uuid, p_claim_token uuid, p_outcome text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  target public.competition_push_outbox;
  owner_id uuid;
begin
  if p_outcome is null or p_outcome not in ('sent', 'expired', 'retry', 'skipped') then
    raise exception 'Invalid outcome' using errcode = '22023';
  end if;
  select * into target from public.competition_push_outbox
    where id = p_id and claim_token = p_claim_token and finished_at is null
      and claimed_until > clock_timestamp() for update;
  if not found then return false; end if;
  if p_outcome in ('sent', 'skipped') and exists (
    select 1 from public.web_push_subscriptions subscription
    join public.competition_push_events event on event.id = target.event_id
    join public.competitions competition on competition.id = event.competition_id
    join public.group_members member on member.group_id = competition.group_id and member.user_id = subscription.user_id
    where subscription.id = target.subscription_id
      and subscription.revision <> target.claimed_revision and competition.status = event.phase
  ) then
    -- Neither a stale pre-send snapshot nor an accepted old-key payload is final.
    p_outcome := 'retry';
  end if;
  if p_outcome = 'expired' then
    -- A stale 410 must never delete a concurrently refreshed subscription.
    delete from public.web_push_subscriptions
      where id = target.subscription_id and revision = target.claimed_revision
      returning user_id into owner_id;
    if found then
      -- The last device of someone being reminded is gone: email them instead.
      insert into public.competition_reminder_email_outbox(event_id, user_id)
        select event.id, owner_id from public.competition_push_events event
        where event.id = target.event_id and event.kind = 'reminder' and event.reminder_email
          and public.reminder_email_address(owner_id) is not null
          and not exists (
            select 1 from public.competition_push_outbox other
            join public.web_push_subscriptions subscription on subscription.id = other.subscription_id
            where other.event_id = event.id and subscription.user_id = owner_id
          )
        on conflict (event_id, user_id) do nothing;
      return true;
    end if;
    p_outcome := 'retry';
  end if;
  update public.competition_push_outbox
    set finished_at = case when p_outcome in ('sent', 'skipped') then clock_timestamp() else null end,
      next_attempt_at = clock_timestamp() + make_interval(secs => least(3600, (30 * power(2, least(target.attempts - 1, 7)))::integer)),
      claimed_until = null, claim_token = null, claimed_revision = null
    where id = target.id;
  return true;
end;
$$;

-- The next reminder email due, of one competition or (null) of any. Recipients
-- who have done their part, left, or lost their address are dropped here, just
-- before sending, and so are reminders older than a day.
create function public.claim_competition_reminder_email(p_competition_id uuid default null)
returns table (id uuid, claim_token uuid, email text, competition_id uuid, competition_name text,
  group_name text, locale text, phase text)
language plpgsql security definer set search_path = ''
as $$
declare candidate record;
begin
  loop
    select outbox.id, outbox.user_id, event.competition_id, event.phase, event.reminder_actor_id, event.created_at
      into candidate
      from public.competition_reminder_email_outbox outbox
      join public.competition_push_events event on event.id = outbox.event_id
      where outbox.finished_at is null and outbox.next_attempt_at <= clock_timestamp()
        and (outbox.claimed_until is null or outbox.claimed_until < clock_timestamp())
        and (p_competition_id is null or event.competition_id = p_competition_id)
      order by outbox.next_attempt_at, outbox.id limit 1 for update of outbox skip locked;
    exit when not found;
    if candidate.created_at < clock_timestamp() - interval '24 hours'
      or public.reminder_email_address(candidate.user_id) is null
      or not exists (
        select 1 from public.competition_reminder_recipients(
          candidate.competition_id, candidate.reminder_actor_id, candidate.user_id)
      ) then
      update public.competition_reminder_email_outbox outbox
        set finished_at = clock_timestamp(), claim_token = null, claimed_until = null
        where outbox.id = candidate.id;
      continue;
    end if;
    return query
      with claimed as (
        update public.competition_reminder_email_outbox outbox
          set claim_token = gen_random_uuid(), claimed_until = clock_timestamp() + interval '2 minutes',
            attempts = least(outbox.attempts + 1, 100)
          where outbox.id = candidate.id
          returning outbox.*
      )
      select claimed.id, claimed.claim_token, public.reminder_email_address(claimed.user_id),
        competition.id, competition.name, community.name, community.default_locale, candidate.phase::text
      from claimed
      join public.competitions competition on competition.id = candidate.competition_id
      join public.groups community on community.id = competition.group_id;
    return;
  end loop;
end;
$$;

-- 'failed' gives up on an address the mail server refuses for good.
create function public.finish_competition_reminder_email(p_id uuid, p_claim_token uuid, p_outcome text)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  if p_outcome is null or p_outcome not in ('sent', 'failed', 'retry') then
    raise exception 'Invalid outcome' using errcode = '22023';
  end if;
  update public.competition_reminder_email_outbox outbox
    set finished_at = case when p_outcome <> 'retry' then clock_timestamp() end,
      next_attempt_at = clock_timestamp() + make_interval(secs => least(3600, (30 * power(2, least(outbox.attempts - 1, 7)))::integer)),
      claimed_until = null, claim_token = null
    where outbox.id = p_id and outbox.claim_token = p_claim_token and outbox.finished_at is null;
  return found;
end;
$$;

create function public.competition_reminder_emails_sent(p_competition_id uuid default null)
returns boolean language sql security definer set search_path = ''
as $$
  select not exists (
    select 1 from public.competition_reminder_email_outbox outbox
    join public.competition_push_events event on event.id = outbox.event_id
    where outbox.finished_at is null
      and (p_competition_id is null or event.competition_id = p_competition_id)
  );
$$;

revoke all on function public.reminder_email_address(uuid),
  public.competition_reminder_recipients(uuid, uuid, uuid),
  public.competition_reminder_channels(uuid, uuid, boolean, boolean),
  public.get_competition_reminder_status(uuid, boolean, boolean),
  public.queue_competition_reminder(uuid, text, boolean, boolean),
  public.claim_competition_push(uuid),
  public.claim_competition_reminder_email(uuid),
  public.finish_competition_reminder_email(uuid, uuid, text),
  public.competition_reminder_emails_sent(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_competition_reminder_status(uuid, boolean, boolean),
  public.queue_competition_reminder(uuid, text, boolean, boolean) to authenticated;
grant execute on function public.claim_competition_push(uuid),
  public.claim_competition_reminder_email(uuid),
  public.finish_competition_reminder_email(uuid, uuid, text),
  public.competition_reminder_emails_sent(uuid) to service_role;

commit;
