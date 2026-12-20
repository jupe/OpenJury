begin;

-- Someone who joins a group while one of its competitions is running is
-- invited by push to take part. One notification per join: a platform admin's
-- addition already sends `added`, which then names the open competition
-- itself; every other way in queues `competitions_open`.

-- Competitions of a group that this person can still join (join_competition's
-- rules), soonest deadline first.
create function public.joinable_competitions(p_user_id uuid, p_group_id uuid)
returns table (id uuid, name text, status text)
language sql
stable
security definer
set search_path = ''
as $$
  select competition.id, competition.name, competition.status
  from public.competitions as competition
  where competition.group_id = p_group_id
    and competition.status in ('submission', 'voting')
    and coalesce(case competition.status when 'submission' then competition.submission_deadline
      else competition.voting_deadline end, 'infinity') > clock_timestamp()
    and not exists (
      select 1 from public.competition_participants as participant
      where participant.competition_id = competition.id and participant.user_id = p_user_id)
  order by case competition.status when 'submission' then competition.submission_deadline
      else competition.voting_deadline end nulls last, competition.name, competition.id;
$$;

alter table public.membership_push_outbox drop constraint membership_push_outbox_kind_check;
alter table public.membership_push_outbox add constraint membership_push_outbox_kind_check
  check (kind in ('added', 'invited', 'competitions_open'));

-- A direct addition says so itself, and names any open competition in the
-- same notification, so it replaces a pending competitions_open push.
create or replace function public.queue_membership_push(p_user_id uuid, p_group_id uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_kind = 'added' then
    delete from public.membership_push_outbox as outbox
      using public.web_push_subscriptions as subscription
      where subscription.id = outbox.subscription_id and subscription.user_id = p_user_id
        and outbox.group_id = p_group_id and outbox.kind = 'competitions_open' and outbox.finished_at is null;
  end if;
  insert into public.membership_push_outbox (subscription_id, group_id, kind)
  select subscription.id, p_group_id, p_kind
  from public.web_push_subscriptions as subscription
  where subscription.user_id = p_user_id;
end;
$$;

-- Every way into a group: invite links, accepted or claimed invitations,
-- approved requests, invited registration, and direct additions. Delivery
-- waits a few minutes: someone joining in the app usually picks a role right
-- away, and the push is then retired as no longer true.
create function public.queue_newcomer_competition_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Adding yourself as an admin is a platform admin taking a group over to
  -- manage it, not someone joining to take part.
  if not (new.role = 'admin' and new.user_id = auth.uid())
     and exists (select 1 from public.joinable_competitions(new.user_id, new.group_id)) then
    insert into public.membership_push_outbox (subscription_id, group_id, kind, next_attempt_at)
    select subscription.id, new.group_id, 'competitions_open', clock_timestamp() + interval '5 minutes'
    from public.web_push_subscriptions as subscription
    where subscription.user_id = new.user_id;
  end if;
  return null;
end;
$$;

create trigger group_members_queue_newcomer_competition_push
after insert on public.group_members
for each row execute function public.queue_newcomer_competition_push();

-- Same as migration 40, plus: competitions_open is true while the person is a
-- member with a competition there they can still join.
create or replace function public.membership_push_relevant(p_outbox_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.membership_push_outbox as outbox
    join public.web_push_subscriptions as subscription on subscription.id = outbox.subscription_id
    join auth.users as account on account.id = subscription.user_id
    where outbox.id = p_outbox_id and case outbox.kind
      when 'added' then exists (
        select 1 from public.group_members as membership
        where membership.group_id = outbox.group_id and membership.user_id = subscription.user_id)
      when 'competitions_open' then exists (
        select 1 from public.group_members as membership
        where membership.group_id = outbox.group_id and membership.user_id = subscription.user_id)
        and exists (select 1 from public.joinable_competitions(subscription.user_id, outbox.group_id))
      else account.email_confirmed_at is not null and exists (
        select 1 from public.group_email_invites as invite
        where invite.group_id = outbox.group_id and invite.email = lower(account.email))
        and not exists (
          select 1 from public.group_members as membership
          where membership.group_id = outbox.group_id and membership.user_id = subscription.user_id)
      end
  );
$$;

-- Same as migration 40, plus what the person can still join, as of now:
-- how many competitions, and the soonest one's id, name and phase.
drop function public.claim_membership_push();
create function public.claim_membership_push()
returns table(id uuid, claim_token uuid, kind text, locale text, subscription jsonb, group_id uuid, group_name text,
  open_count integer, competition_id uuid, competition_name text, competition_status text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.membership_push_outbox as outbox
    set finished_at = clock_timestamp(), claim_token = null, claimed_until = null
    where outbox.finished_at is null and not public.membership_push_relevant(outbox.id);
  return query
    with candidate as (
      select outbox.id from public.membership_push_outbox as outbox
      where outbox.finished_at is null
        and outbox.next_attempt_at <= clock_timestamp()
        and (outbox.claimed_until is null or outbox.claimed_until < clock_timestamp())
      order by outbox.created_at, outbox.id limit 1 for update of outbox skip locked
    ), claimed as (
      update public.membership_push_outbox as outbox
        set claim_token = gen_random_uuid(), claimed_until = clock_timestamp() + interval '2 minutes',
          attempts = least(outbox.attempts + 1, 100),
          claimed_revision = subscription.revision
        from candidate, public.web_push_subscriptions as subscription
        where outbox.id = candidate.id and subscription.id = outbox.subscription_id
        returning outbox.*
    )
    select claimed.id, claimed.claim_token, claimed.kind, subscription.locale,
      jsonb_build_object('endpoint', subscription.endpoint, 'keys',
        jsonb_build_object('p256dh', subscription.p256dh, 'auth', subscription.auth)),
      target_group.id, target_group.name,
      coalesce(open.total, 0), open.first_id, open.first_name, open.first_status
    from claimed
    join public.web_push_subscriptions as subscription on subscription.id = claimed.subscription_id
    join public.groups as target_group on target_group.id = claimed.group_id
    left join lateral (
      select count(*)::integer as total,
        (array_agg(joinable.id order by joinable.position))[1] as first_id,
        (array_agg(joinable.name order by joinable.position))[1] as first_name,
        (array_agg(joinable.status order by joinable.position))[1] as first_status
      from public.joinable_competitions(subscription.user_id, claimed.group_id)
        with ordinality as joinable(id, name, status, position)
      where claimed.kind <> 'invited'
    ) as open on true;
end;
$$;

revoke all on function public.joinable_competitions(uuid, uuid), public.queue_newcomer_competition_push(),
  public.claim_membership_push()
  from public, anon, authenticated, service_role;
grant execute on function public.claim_membership_push() to service_role;

commit;
