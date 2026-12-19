begin;

-- Group admins may invite any address, registered or not. A registered owner
-- joins when they next open the app and claim their invitations; an address
-- that already belongs to a member is refused, since admins see members anyway.
create or replace function public.invite_group_member_by_email(p_group_id uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(p_email));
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
end;
$$;

-- Platform administrators add an existing account to any group directly.
create function public.platform_admin_add_group_member(p_group_id uuid, p_user_id uuid, p_role text default 'member')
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
end;
$$;

revoke all on function public.platform_admin_add_group_member(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.platform_admin_add_group_member(uuid, uuid, text) to authenticated;

commit;
