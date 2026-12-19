begin;

-- account_usernames is the source of truth for username sign-in: the server
-- resolves a username to the account's current Auth email, so a username
-- account keeps signing in after it adds a real address.
create function public.get_username_sign_in_email(p_username text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select account.email::text
  from public.account_usernames as username
  join auth.users as account on account.id = username.user_id
  where username.username = lower(btrim(p_username));
$$;

create function public.get_account_username(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select username.username from public.account_usernames as username where username.user_id = p_user_id;
$$;

-- Supabase Auth's secure email change also confirms at the old address, which
-- a username account's reserved address can never receive. The app verifies
-- the new address with its own emailed code instead, then the server sets it.
create table public.account_email_verifications (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null
    check (email = lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  code_hash text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null default now() + interval '15 minutes'
);
alter table public.account_email_verifications enable row level security;
revoke all on public.account_email_verifications from public, anon, authenticated, service_role;

create function public.start_account_email_verification(p_user_id uuid, p_email text, p_code_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(btrim(p_email));
begin
  if not exists (select 1 from public.account_usernames where user_id = p_user_id) then
    raise exception 'Only username accounts add an email here' using errcode = '42501';
  end if;
  if normalized_email is null or char_length(normalized_email) > 320
     or normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
     or public.is_username_account_email(normalized_email) then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;
  if exists (select 1 from auth.users where lower(email) = normalized_email and id <> p_user_id) then
    raise exception 'This email address is already used by another account.' using errcode = 'P0001';
  end if;
  insert into public.account_email_verifications (user_id, email, code_hash)
  values (p_user_id, normalized_email, p_code_hash)
  on conflict (user_id) do update set email = excluded.email, code_hash = excluded.code_hash,
    attempts = 0, expires_at = now() + interval '15 minutes';
end;
$$;

-- Reports {"status": "ok", "email": ...}, "wrong", or "expired" rather than
-- raising, so a wrong guess is counted: five wrong codes or fifteen minutes end it.
create function public.confirm_account_email_verification(p_user_id uuid, p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  pending public.account_email_verifications;
begin
  select * into pending from public.account_email_verifications where user_id = p_user_id for update;
  if not found or pending.expires_at <= now() or pending.attempts >= 5 then
    delete from public.account_email_verifications where user_id = p_user_id;
    return jsonb_build_object('status', 'expired');
  end if;
  if pending.code_hash <> p_code_hash then
    update public.account_email_verifications set attempts = attempts + 1 where user_id = p_user_id;
    return jsonb_build_object('status', 'wrong');
  end if;
  delete from public.account_email_verifications where user_id = p_user_id;
  return jsonb_build_object('status', 'ok', 'email', pending.email);
end;
$$;

-- Platform admins see which accounts are username accounts, also after they add an email.
drop function public.get_platform_users(integer);
create function public.get_platform_users(p_offset integer default 0)
returns table (
  id uuid, email text, display_name text, created_at timestamptz,
  last_active_at timestamptz, groups jsonb, username text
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
    username.username
  from auth.users account
  left join public.user_activity activity on activity.user_id = account.id
  left join public.account_usernames username on username.user_id = account.id
  order by account.created_at, account.id limit 100 offset p_offset;
end;
$$;

revoke all on function public.get_username_sign_in_email(text), public.get_account_username(uuid),
  public.start_account_email_verification(uuid, text, text),
  public.confirm_account_email_verification(uuid, text), public.get_platform_users(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.get_username_sign_in_email(text), public.get_account_username(uuid),
  public.start_account_email_verification(uuid, text, text),
  public.confirm_account_email_verification(uuid, text) to service_role;
grant execute on function public.get_platform_users(integer) to authenticated;

commit;
