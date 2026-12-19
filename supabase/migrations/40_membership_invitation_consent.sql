begin;

-- Registered people are no longer added to groups silently.
--
-- Rule: an email invitation is claimed automatically only if it already existed
-- when the account first proved it owns the address (email_confirmed_at): that
-- person signed up by following the invitation, or signed up while it was
-- waiting. An invitation sent to an address that was confirmed earlier waits
-- for the owner to accept or decline it on the dashboard.

create or replace function public.claim_group_invites()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed integer;
  confirmed_email text := public.my_confirmed_email();
  confirmed_at timestamptz;
begin
  if auth.uid() is null or confirmed_email is null then
    return 0;
  end if;
  select account.email_confirmed_at into confirmed_at from auth.users as account where account.id = auth.uid();
  with claimed_invites as (
    delete from public.group_email_invites as invite
    where invite.email = confirmed_email and invite.created_at <= confirmed_at
    returning invite.group_id
  )
  insert into public.group_members (group_id, user_id, role)
  select claimed_invites.group_id, auth.uid(), 'member' from claimed_invites
  on conflict (group_id, user_id) do nothing;
  get diagnostics claimed = row_count;
  return claimed;
end;
$$;

create function public.get_my_group_invitations()
returns table (group_id uuid, group_name text, invited_by_name text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  confirmed_email text := public.my_confirmed_email();
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return query
    select target_group.id, target_group.name,
      coalesce(nullif(btrim(inviter.raw_user_meta_data ->> 'display_name'), ''),
        nullif(btrim(inviter.raw_user_meta_data ->> 'full_name'), ''),
        nullif(btrim(inviter.raw_user_meta_data ->> 'name'), ''),
        inviter.email::text),
      invite.created_at
    from public.group_email_invites as invite
    join public.groups as target_group on target_group.id = invite.group_id
    left join auth.users as inviter on inviter.id = invite.invited_by
    where confirmed_email is not null and invite.email = confirmed_email
      and not exists (
        select 1 from public.group_members as membership
        where membership.group_id = invite.group_id and membership.user_id = auth.uid()
      )
    order by invite.created_at, target_group.id;
end;
$$;

create function public.accept_my_group_invitation(p_group_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  confirmed_email text := public.my_confirmed_email();
begin
  if auth.uid() is null or confirmed_email is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  delete from public.group_email_invites
    where group_id = p_group_id and email = confirmed_email;
  if not found then
    raise exception 'This invitation is no longer available.' using errcode = '22023';
  end if;
  insert into public.group_members (group_id, user_id, role)
  values (p_group_id, auth.uid(), 'member')
  on conflict (group_id, user_id) do nothing;
  return p_group_id;
end;
$$;

create function public.decline_my_group_invitation(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  confirmed_email text := public.my_confirmed_email();
begin
  if auth.uid() is null or confirmed_email is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  delete from public.group_email_invites
    where group_id = p_group_id and email = confirmed_email;
end;
$$;

-- The invited person's dashboard refreshes when an invitation for them appears
-- or goes away; group channels are already notified by migration 12.
create function public.broadcast_email_invite_to_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_id uuid;
begin
  select account.id into owner_id from auth.users as account
    where lower(account.email) = coalesce(new.email, old.email) and account.email_confirmed_at is not null
    limit 1;
  if owner_id is not null then
    perform realtime.send(jsonb_build_object('version', 1), 'membership_changed', 'user:' || owner_id::text, true);
  end if;
  return null;
end;
$$;

create trigger group_email_invites_broadcast_owner
after insert or delete on public.group_email_invites
for each row execute function public.broadcast_email_invite_to_owner();

-- Push notifications about memberships, delivered by the same dispatcher and
-- lease/backoff rules as competition pushes (migration 31).
create table public.membership_push_outbox (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.web_push_subscriptions(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  kind text not null check (kind in ('added', 'invited')),
  created_at timestamptz not null default now(),
  claim_token uuid,
  claimed_until timestamptz,
  claimed_revision uuid,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz
);
create index membership_push_outbox_pending_idx on public.membership_push_outbox(next_attempt_at)
  where finished_at is null;
alter table public.membership_push_outbox enable row level security;
revoke all on public.membership_push_outbox from public, anon, authenticated, service_role;

create function public.queue_membership_push(p_user_id uuid, p_group_id uuid, p_kind text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.membership_push_outbox (subscription_id, group_id, kind)
  select subscription.id, p_group_id, p_kind
  from public.web_push_subscriptions as subscription
  where subscription.user_id = p_user_id;
$$;

-- Whether a queued notification is still true: still a member, or the
-- invitation is still waiting for that subscriber.
create function public.membership_push_relevant(p_outbox_id uuid)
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
      else account.email_confirmed_at is not null and exists (
        select 1 from public.group_email_invites as invite
        where invite.group_id = outbox.group_id and invite.email = lower(account.email))
        and not exists (
          select 1 from public.group_members as membership
          where membership.group_id = outbox.group_id and membership.user_id = subscription.user_id)
      end
  );
$$;

create function public.claim_membership_push()
returns table(id uuid, claim_token uuid, kind text, locale text, subscription jsonb, group_id uuid, group_name text)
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
      target_group.id, target_group.name
    from claimed
    join public.web_push_subscriptions as subscription on subscription.id = claimed.subscription_id
    join public.groups as target_group on target_group.id = claimed.group_id;
end;
$$;

create function public.membership_push_claim_active(p_id uuid, p_claim_token uuid)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.membership_push_outbox as outbox
    join public.web_push_subscriptions as subscription on subscription.id = outbox.subscription_id
    where outbox.id = p_id and outbox.claim_token = p_claim_token and outbox.finished_at is null
      and subscription.revision = outbox.claimed_revision
      and outbox.claimed_until > clock_timestamp()
  ) and public.membership_push_relevant(p_id);
$$;

create function public.finish_membership_push(p_id uuid, p_claim_token uuid, p_outcome text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare target public.membership_push_outbox;
begin
  if p_outcome is null or p_outcome not in ('sent', 'expired', 'retry', 'skipped') then
    raise exception 'Invalid outcome' using errcode = '22023';
  end if;
  select * into target from public.membership_push_outbox
    where id = p_id and claim_token = p_claim_token and finished_at is null
      and claimed_until > clock_timestamp() for update;
  if not found then return false; end if;
  if p_outcome in ('sent', 'skipped') and exists (
    select 1 from public.web_push_subscriptions as subscription
    where subscription.id = target.subscription_id and subscription.revision <> target.claimed_revision
  ) and public.membership_push_relevant(target.id) then
    -- A stale key snapshot is never final.
    p_outcome := 'retry';
  end if;
  if p_outcome = 'expired' then
    -- A stale 410 must never delete a concurrently refreshed subscription.
    delete from public.web_push_subscriptions
      where id = target.subscription_id and revision = target.claimed_revision;
    if found then return true; end if;
    p_outcome := 'retry';
  end if;
  update public.membership_push_outbox
    set finished_at = case when p_outcome in ('sent', 'skipped') then clock_timestamp() else null end,
      next_attempt_at = clock_timestamp() + make_interval(secs => least(3600, (30 * power(2, least(target.attempts - 1, 7)))::integer)),
      claimed_until = null, claim_token = null, claimed_revision = null
    where id = target.id;
  return true;
end;
$$;

create function public.all_membership_push_sent()
returns boolean
language sql
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from public.membership_push_outbox as outbox
    where outbox.finished_at is null and public.membership_push_relevant(outbox.id)
  );
$$;

-- Same as migration 36, plus a push to the registered owner of a new invitation.
create or replace function public.invite_group_member_by_email(p_group_id uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(p_email));
  owner_id uuid;
begin
  perform public.require_group_admin(p_group_id);
  if normalized_email is null
     or normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+$'
     or char_length(normalized_email) > 320 then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.group_members as membership
    join auth.users as account on account.id = membership.user_id
    where membership.group_id = p_group_id
      and lower(account.email) = normalized_email
  ) then
    raise exception 'This person is already a member of this group.' using errcode = 'P0001';
  end if;
  insert into public.group_email_invites (group_id, email, invited_by)
  values (p_group_id, normalized_email, auth.uid())
  on conflict (group_id, email) do nothing;
  -- Only a new invitation notifies; resending the email does not.
  if found then
    select account.id into owner_id from auth.users as account
      where lower(account.email) = normalized_email and account.email_confirmed_at is not null
      limit 1;
    if owner_id is not null then
      perform public.queue_membership_push(owner_id, p_group_id, 'invited');
    end if;
  end if;
end;
$$;

-- Same as migration 36, plus a push to the person who was added.
create or replace function public.platform_admin_add_group_member(p_group_id uuid, p_user_id uuid, p_role text default 'member')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_email text;
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('admin', 'member') then
    raise exception 'Invalid role' using errcode = '22023';
  end if;
  if not exists (select 1 from public.groups where id = p_group_id) then
    raise exception 'Group not found' using errcode = '22023';
  end if;
  select lower(account.email) into target_email from auth.users as account
    where account.id = p_user_id
      and not exists (select 1 from public.account_deletion_requests where user_id = p_user_id);
  if not found then
    raise exception 'Account not found' using errcode = '22023';
  end if;
  if exists (select 1 from public.group_members where group_id = p_group_id and user_id = p_user_id) then
    raise exception 'This person is already a member of this group.' using errcode = 'P0001';
  end if;
  insert into public.group_members (group_id, user_id, role) values (p_group_id, p_user_id, p_role);
  -- A pending invitation for the same address is fulfilled now.
  delete from public.group_email_invites where group_id = p_group_id and email = target_email;
  if p_user_id is distinct from auth.uid() then
    perform public.queue_membership_push(p_user_id, p_group_id, 'added');
  end if;
end;
$$;

revoke all on function public.get_my_group_invitations(), public.accept_my_group_invitation(uuid),
  public.decline_my_group_invitation(uuid), public.broadcast_email_invite_to_owner(),
  public.queue_membership_push(uuid, uuid, text), public.membership_push_relevant(uuid),
  public.claim_membership_push(), public.membership_push_claim_active(uuid, uuid),
  public.finish_membership_push(uuid, uuid, text), public.all_membership_push_sent()
  from public, anon, authenticated, service_role;
grant execute on function public.get_my_group_invitations(), public.accept_my_group_invitation(uuid),
  public.decline_my_group_invitation(uuid) to authenticated;
grant execute on function public.claim_membership_push(), public.membership_push_claim_active(uuid, uuid),
  public.finish_membership_push(uuid, uuid, text), public.all_membership_push_sent() to service_role;

commit;
