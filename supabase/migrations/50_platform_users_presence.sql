-- The platform users list shows who is online and when each account last
-- signed in, so get_platform_users returns those apart from last_active_at
-- (the later of the two). Clients record activity every minute while a page
-- is visible (record_my_activity), so a recent last_seen_at means online.
begin;

drop function public.get_platform_users(integer);
create function public.get_platform_users(p_offset integer default 0)
returns table (
  id uuid, email text, display_name text, created_at timestamptz,
  last_active_at timestamptz, groups jsonb, username text,
  last_sign_in_at timestamptz, last_seen_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Platform administrator access required' using errcode = '42501';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'Invalid offset' using errcode = '22023';
  end if;
  return query select account.id, account.email::text,
    coalesce(nullif(btrim(account.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(account.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(account.raw_user_meta_data ->> 'name'), '')),
    account.created_at,
    greatest(activity.last_active_at, account.last_sign_in_at),
    coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'role', m.role)
      order by lower(g.name), g.id)
      from public.group_members m join public.groups g on g.id = m.group_id
      where m.user_id = account.id), '[]'::jsonb),
    username.username,
    account.last_sign_in_at,
    activity.last_active_at
  from auth.users account
  left join public.user_activity activity on activity.user_id = account.id
  left join public.account_usernames username on username.user_id = account.id
  order by account.created_at, account.id limit 100 offset p_offset;
end;
$$;

revoke all on function public.get_platform_users(integer) from public, anon, authenticated, service_role;
grant execute on function public.get_platform_users(integer) to authenticated;

commit;
