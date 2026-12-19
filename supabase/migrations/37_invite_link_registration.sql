begin;

-- Invite links are shared in chats, so they stop working after seven days.
-- Links that predate expiry get a full week from this migration.
alter table public.group_invites add column expires_at timestamptz;
update public.group_invites set expires_at = now() + interval '7 days' where expires_at is null;
alter table public.group_invites
  alter column expires_at set default now() + interval '7 days',
  alter column expires_at set not null;

create or replace function public.get_group_invite(p_token text)
returns table (group_id uuid, group_name text, is_member boolean)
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
    select target_group.id, target_group.name, exists (
      select 1 from public.group_members as membership
      where membership.group_id = target_group.id and membership.user_id = auth.uid()
    )
    from public.group_invites as invite
    join public.groups as target_group on target_group.id = invite.group_id
    where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now();
end;
$$;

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
  select invite.group_id into target_group_id
    from public.group_invites as invite
    where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now();
  if not found then
    raise exception 'This invite link is invalid or has been revoked' using errcode = '22023';
  end if;
  insert into public.group_members (group_id, user_id, role)
  values (target_group_id, auth.uid(), 'member')
  on conflict (group_id, user_id) do nothing;
  return target_group_id;
end;
$$;

drop function public.get_group_invite_links(uuid);
create function public.get_group_invite_links(p_group_id uuid)
returns table (id uuid, token text, created_at timestamptz, expires_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  return query
    select invite.id, invite.token, invite.created_at, invite.expires_at
    from public.group_invites as invite
    where invite.group_id = p_group_id and invite.revoked_at is null and invite.expires_at > now()
    order by invite.created_at;
end;
$$;

-- Holding the secret token authorizes seeing the group's name, also before
-- signing in, so the invite page can offer to create an account.
create function public.get_invite_preview(p_token text)
returns table (group_name text, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select target_group.name, invite.expires_at
  from public.group_invites as invite
  join public.groups as target_group on target_group.id = invite.group_id
  where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now();
$$;

-- Username accounts sign in at <username>@<this domain>. The domain is reserved
-- (RFC 2606) and receives no mail. Keep in step with lib/usernames.ts.
create function public.username_email_domain()
returns text
language sql
immutable
set search_path = ''
as $$ select 'users.openjury.invalid'::text $$;

create function public.is_username_account_email(p_email text)
returns boolean
language sql
immutable
set search_path = ''
as $$ select lower(btrim(p_email)) like '%@' || public.username_email_domain() $$;

-- Usernames of accounts created from invite links. Each is also the local part
-- of the account's reserved sign-in address, which Auth keeps unique too.
create table public.account_usernames (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique
    check (username ~ '^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$' and username !~ '[._-]{2}'),
  created_at timestamptz not null default now()
);
alter table public.account_usernames enable row level security;
revoke all on public.account_usernames from public, anon, authenticated, service_role;

-- Called by the server, with the service role, right after it creates the
-- account: records the username and joins the group in one transaction, so a
-- failure lets the server delete the new account and leave nothing behind.
create function public.register_invited_account(p_token text, p_user_id uuid, p_username text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_group_id uuid;
  normalized_username text := lower(btrim(p_username));
begin
  select invite.group_id into target_group_id
    from public.group_invites as invite
    where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now()
    for share;
  if not found then
    raise exception 'This invite link is invalid or has expired' using errcode = '22023';
  end if;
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
  insert into public.group_members (group_id, user_id, role)
  values (target_group_id, p_user_id, 'member')
  on conflict (group_id, user_id) do nothing;
  return target_group_id;
end;
$$;

-- Reserved sign-in addresses receive no mail: skip them in start notifications.
create function public.skip_username_account_email()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_username_account_email(new.email) then
    return null;
  end if;
  return new;
end;
$$;

create trigger competition_start_email_outbox_skip_username_accounts
before insert on public.competition_start_email_outbox
for each row execute function public.skip_username_account_email();

revoke all on function public.get_group_invite_links(uuid), public.get_invite_preview(text),
  public.register_invited_account(text, uuid, text), public.skip_username_account_email()
  from public, anon, authenticated, service_role;
grant execute on function public.get_group_invite_links(uuid) to authenticated;
grant execute on function public.username_email_domain(), public.is_username_account_email(text)
  to anon, authenticated, service_role;
grant execute on function public.get_invite_preview(text) to anon, authenticated, service_role;
grant execute on function public.register_invited_account(text, uuid, text) to service_role;

commit;
