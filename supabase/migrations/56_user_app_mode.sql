-- The platform users list shows whether each account uses OpenJury as an
-- installed app or in a browser. Clients say which with every activity ping;
-- only the latest time of each is kept, so one person can have both.
begin;

alter table public.user_activity
  add column last_app_at timestamptz,
  add column last_browser_at timestamptz;

-- The default keeps clients from before this migration working: their pings
-- record activity without a mode.
drop function public.record_my_activity();
create function public.record_my_activity(p_app boolean default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  seen timestamptz := clock_timestamp();
begin
  if not exists (select 1 from auth.users where id = auth.uid()) then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  insert into public.user_activity as activity (user_id, last_active_at, last_app_at, last_browser_at)
  values (auth.uid(), seen, case when p_app then seen end, case when not p_app then seen end)
  on conflict (user_id) do update set
    last_active_at = excluded.last_active_at,
    last_app_at = coalesce(excluded.last_app_at, activity.last_app_at),
    last_browser_at = coalesce(excluded.last_browser_at, activity.last_browser_at);
end;
$$;

revoke all on function public.record_my_activity(boolean) from public, anon, authenticated, service_role;
grant execute on function public.record_my_activity(boolean) to authenticated;

drop function public.get_platform_users(integer);
create function public.get_platform_users(p_offset integer default 0)
returns table (
  id uuid, email text, display_name text, created_at timestamptz,
  last_active_at timestamptz, groups jsonb, username text,
  last_sign_in_at timestamptz, last_seen_at timestamptz,
  last_app_at timestamptz, last_browser_at timestamptz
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
    activity.last_active_at,
    activity.last_app_at,
    activity.last_browser_at
  from auth.users account
  left join public.user_activity activity on activity.user_id = account.id
  left join public.account_usernames username on username.user_id = account.id
  order by account.created_at, account.id limit 100 offset p_offset;
end;
$$;

revoke all on function public.get_platform_users(integer) from public, anon, authenticated, service_role;
grant execute on function public.get_platform_users(integer) to authenticated;

commit;
