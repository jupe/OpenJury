begin;

-- Pending email invitations say whether the address already has a confirmed
-- account, so admins see "joins on next visit" instead of "waiting to sign in".
-- Admins could already learn this, since such invites were once refused.
drop function public.get_group_email_invites(uuid);
create function public.get_group_email_invites(p_group_id uuid)
returns table (email text, created_at timestamptz, registered boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.require_group_admin(p_group_id);
  return query
    select invite.email, invite.created_at, exists (
      select 1 from auth.users as account
      where lower(account.email) = invite.email and account.email_confirmed_at is not null
    )
    from public.group_email_invites as invite
    where invite.group_id = p_group_id
    order by invite.email;
end;
$$;

-- Platform admins look up one existing account to add to a group: an exact
-- username ("robin" or "@robin") or an exact email address, never partial
-- matches, so the lookup cannot be used to list accounts.
create function public.find_account_for_group(p_group_id uuid, p_query text)
returns table (user_id uuid, display_name text, email text, is_member boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  normalized text := lower(btrim(coalesce(p_query, '')));
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.groups where id = p_group_id) then
    raise exception 'Group not found' using errcode = '22023';
  end if;
  if normalized like '@%' then
    normalized := substr(normalized, 2);
  end if;
  if normalized = '' or char_length(normalized) > 320 then
    return;
  end if;
  return query
    select account.id,
      coalesce(nullif(btrim(account.raw_user_meta_data ->> 'display_name'), ''),
        nullif(btrim(account.raw_user_meta_data ->> 'full_name'), ''),
        nullif(btrim(account.raw_user_meta_data ->> 'name'), '')),
      account.email::text,
      exists (select 1 from public.group_members as membership
        where membership.group_id = p_group_id and membership.user_id = account.id)
    from auth.users as account
    where not exists (select 1 from public.account_deletion_requests as request where request.user_id = account.id)
      and (lower(account.email) = normalized
        or account.id = (select username.user_id from public.account_usernames as username
          where username.username = normalized))
    limit 1;
end;
$$;

revoke all on function public.get_group_email_invites(uuid), public.find_account_for_group(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_group_email_invites(uuid), public.find_account_for_group(uuid, text)
  to authenticated;

commit;
