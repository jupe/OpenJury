begin;

-- Group admins control shared invite links: an optional join limit, an
-- optional approval step, and a record of which link each member joined by.
--
-- Semantics:
-- - A use is counted when someone becomes a new member through the link,
--   directly or when an admin approves their request. Existing members and
--   pending requests do not count.
-- - A link stops admitting people once use_count reaches max_uses. A link that
--   requires approval also stops taking new requests then; requests already
--   waiting stay, and admins may still approve them, since approval is an
--   explicit decision that the limit is there to replace.
-- - Revoking or expiring a link keeps the record of who joined through it and
--   keeps waiting requests, so admins can still review and decline them.
alter table public.group_invites
  add column max_uses integer check (max_uses is null or max_uses between 1 and 10000),
  add column use_count integer not null default 0 check (use_count >= 0),
  add column requires_approval boolean not null default false;

alter table public.group_members
  add column joined_via_invite_id uuid references public.group_invites(id) on delete set null;

create table public.group_join_requests (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  invite_id uuid references public.group_invites(id) on delete set null,
  requested_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_join_requests_user_id_idx on public.group_join_requests (user_id);
alter table public.group_join_requests enable row level security;
revoke all on public.group_join_requests from public, anon, authenticated, service_role;

-- Becoming a member by any path settles a waiting request.
create function public.settle_group_join_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.group_join_requests where group_id = new.group_id and user_id = new.user_id;
  return new;
end;
$$;

create trigger group_members_settle_join_request
after insert on public.group_members
for each row execute function public.settle_group_join_request();

-- Admits or queues p_user_id through the link. Locks the link row so
-- concurrent joins cannot pass the limit. Returns 'joined', 'pending', or
-- 'member' (already a member: nothing changes and no use is counted).
create function public.use_group_invite_for(p_token text, p_user_id uuid)
returns table (group_id uuid, status text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  link public.group_invites;
begin
  select * into link from public.group_invites as invite
    where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now()
    for update;
  if not found then
    raise exception 'This invite link is invalid or has been revoked' using errcode = '22023';
  end if;
  if exists (select 1 from public.group_members as membership
      where membership.group_id = link.group_id and membership.user_id = p_user_id) then
    return query select link.group_id, 'member'::text;
    return;
  end if;
  if link.requires_approval and exists (select 1 from public.group_join_requests as request
      where request.group_id = link.group_id and request.user_id = p_user_id) then
    return query select link.group_id, 'pending'::text;
    return;
  end if;
  if link.max_uses is not null and link.use_count >= link.max_uses then
    raise exception 'This invite link has reached its join limit' using errcode = '22023';
  end if;
  if link.requires_approval then
    insert into public.group_join_requests (group_id, user_id, invite_id)
    values (link.group_id, p_user_id, link.id);
    return query select link.group_id, 'pending'::text;
    return;
  end if;
  insert into public.group_members (group_id, user_id, role, joined_via_invite_id)
  values (link.group_id, p_user_id, 'member', link.id);
  update public.group_invites set use_count = use_count + 1 where id = link.id;
  return query select link.group_id, 'joined'::text;
end;
$$;

create function public.use_group_invite(p_token text)
returns table (group_id uuid, status text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return query select result.group_id, result.status from public.use_group_invite_for(p_token, auth.uid()) as result;
end;
$$;

-- Kept for older clients: joins or queues, and returns the group.
create or replace function public.accept_group_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_group_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select result.group_id into target_group_id from public.use_group_invite_for(p_token, auth.uid()) as result;
  return target_group_id;
end;
$$;

-- A link is shown to the signed-in visitor while it admits people, and also
-- when they are already a member or waiting, so the page can say so.
drop function public.get_group_invite(text);
create function public.get_group_invite(p_token text)
returns table (group_id uuid, group_name text, is_member boolean, is_pending boolean, requires_approval boolean)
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
    select target_group.id, target_group.name,
      exists (select 1 from public.group_members as membership
        where membership.group_id = target_group.id and membership.user_id = auth.uid()),
      exists (select 1 from public.group_join_requests as request
        where request.group_id = target_group.id and request.user_id = auth.uid()),
      invite.requires_approval
    from public.group_invites as invite
    join public.groups as target_group on target_group.id = invite.group_id
    where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now()
      and (invite.max_uses is null or invite.use_count < invite.max_uses
        or exists (select 1 from public.group_members as membership
          where membership.group_id = target_group.id and membership.user_id = auth.uid())
        or exists (select 1 from public.group_join_requests as request
          where request.group_id = target_group.id and request.user_id = auth.uid()));
end;
$$;

drop function public.get_invite_preview(text);
create function public.get_invite_preview(p_token text)
returns table (group_name text, expires_at timestamptz, requires_approval boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select target_group.name, invite.expires_at, invite.requires_approval
  from public.group_invites as invite
  join public.groups as target_group on target_group.id = invite.group_id
  where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now()
    and (invite.max_uses is null or invite.use_count < invite.max_uses);
$$;

-- New accounts join, or wait for approval, exactly like signed-in visitors.
drop function public.register_invited_account(text, uuid, text);
create function public.register_invited_account(p_token text, p_user_id uuid, p_username text)
returns table (group_id uuid, status text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_username text := lower(btrim(p_username));
begin
  if not exists (
    select 1 from auth.users as account
    where account.id = p_user_id and lower(account.email) = normalized_username || '@' || public.username_email_domain()
  ) then
    raise exception 'Account not found' using errcode = '22023';
  end if;
  begin
    insert into public.account_usernames (user_id, username) values (p_user_id, normalized_username);
  exception when unique_violation then
    raise exception 'This username is already taken.' using errcode = 'P0001';
  end;
  begin
    return query select result.group_id, result.status from public.use_group_invite_for(p_token, p_user_id) as result;
  exception when sqlstate '22023' then
    raise exception 'This invite link is invalid or has expired' using errcode = '22023';
  end;
end;
$$;

drop function public.create_group_invite(uuid);
create function public.create_group_invite(
  p_group_id uuid, p_max_uses integer default null, p_requires_approval boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_token text;
begin
  perform public.require_group_admin(p_group_id);
  if p_max_uses is not null and (p_max_uses < 1 or p_max_uses > 10000) then
    raise exception 'Choose a join limit from 1 to 10000' using errcode = '22023';
  end if;
  insert into public.group_invites (group_id, created_by, max_uses, requires_approval)
  values (p_group_id, auth.uid(), p_max_uses, coalesce(p_requires_approval, false))
  returning token into new_token;
  return new_token;
end;
$$;

drop function public.get_group_invite_links(uuid);
create function public.get_group_invite_links(p_group_id uuid)
returns table (
  id uuid, token text, created_at timestamptz, expires_at timestamptz,
  max_uses integer, use_count integer, requires_approval boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  return query
    select invite.id, invite.token, invite.created_at, invite.expires_at,
      invite.max_uses, invite.use_count, invite.requires_approval
    from public.group_invites as invite
    where invite.group_id = p_group_id and invite.revoked_at is null and invite.expires_at > now()
    order by invite.created_at;
end;
$$;

-- Members now say which link they joined by, kept after the link is revoked.
drop function public.get_group_members(uuid);
create function public.get_group_members(p_group_id uuid)
returns table (
  user_id uuid, email text, role text, display_name text,
  joined_via_invite_id uuid, joined_via_invite_created_at timestamptz, joined_via_invite_revoked boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  return query
    select membership.user_id, account.email::text, membership.role,
           coalesce(
             nullif(btrim(account.raw_user_meta_data ->> 'display_name'), ''),
             nullif(btrim(account.raw_user_meta_data ->> 'full_name'), ''),
             nullif(btrim(account.raw_user_meta_data ->> 'name'), '')
           ),
           invite.id, invite.created_at,
           invite.revoked_at is not null or invite.expires_at <= now()
    from public.group_members as membership
    join auth.users as account on account.id = membership.user_id
    left join public.group_invites as invite on invite.id = membership.joined_via_invite_id
    where membership.group_id = p_group_id
    order by membership.role, lower(account.email);
end;
$$;

create function public.get_group_join_requests(p_group_id uuid)
returns table (user_id uuid, email text, display_name text, requested_at timestamptz, invite_created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  return query
    select request.user_id, account.email::text,
           coalesce(
             nullif(btrim(account.raw_user_meta_data ->> 'display_name'), ''),
             nullif(btrim(account.raw_user_meta_data ->> 'full_name'), ''),
             nullif(btrim(account.raw_user_meta_data ->> 'name'), '')
           ),
           request.requested_at, invite.created_at
    from public.group_join_requests as request
    join auth.users as account on account.id = request.user_id
    left join public.group_invites as invite on invite.id = request.invite_id
    where request.group_id = p_group_id
    order by request.requested_at, request.user_id;
end;
$$;

create function public.approve_group_join_request(p_group_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  request public.group_join_requests;
begin
  perform public.require_group_admin(p_group_id);
  select * into request from public.group_join_requests
    where group_id = p_group_id and user_id = p_user_id for update;
  if not found then
    raise exception 'This join request is no longer waiting' using errcode = '22023';
  end if;
  insert into public.group_members (group_id, user_id, role, joined_via_invite_id)
  values (p_group_id, p_user_id, 'member', request.invite_id)
  on conflict (group_id, user_id) do nothing;
  if found and request.invite_id is not null then
    update public.group_invites set use_count = use_count + 1 where id = request.invite_id;
  end if;
  delete from public.group_join_requests where group_id = p_group_id and user_id = p_user_id;
end;
$$;

create function public.decline_group_join_request(p_group_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  delete from public.group_join_requests where group_id = p_group_id and user_id = p_user_id;
end;
$$;

-- The requester's own waiting requests, for the dashboard; they may withdraw one.
create function public.get_my_group_join_requests()
returns table (group_id uuid, group_name text, requested_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select request.group_id, target_group.name, request.requested_at
  from public.group_join_requests as request
  join public.groups as target_group on target_group.id = request.group_id
  where request.user_id = auth.uid()
  order by request.requested_at;
$$;

create function public.withdraw_group_join_request(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  delete from public.group_join_requests where group_id = p_group_id and user_id = auth.uid();
end;
$$;

revoke all on function
  public.settle_group_join_request(), public.use_group_invite_for(text, uuid), public.use_group_invite(text),
  public.get_group_invite(text), public.get_invite_preview(text), public.register_invited_account(text, uuid, text),
  public.create_group_invite(uuid, integer, boolean), public.get_group_invite_links(uuid), public.get_group_members(uuid),
  public.get_group_join_requests(uuid), public.approve_group_join_request(uuid, uuid),
  public.decline_group_join_request(uuid, uuid), public.get_my_group_join_requests(),
  public.withdraw_group_join_request(uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.use_group_invite(text), public.get_group_invite(text), public.create_group_invite(uuid, integer, boolean),
  public.get_group_invite_links(uuid), public.get_group_members(uuid), public.get_group_join_requests(uuid),
  public.approve_group_join_request(uuid, uuid), public.decline_group_join_request(uuid, uuid),
  public.get_my_group_join_requests(), public.withdraw_group_join_request(uuid)
  to authenticated;
grant execute on function public.get_invite_preview(text) to anon, authenticated, service_role;
grant execute on function public.register_invited_account(text, uuid, text) to service_role;

commit;
