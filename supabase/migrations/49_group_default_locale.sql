begin;

-- The language a group's pages and emails use for people who have not chosen
-- their own. Finnish unless a group admin picks English.
alter table public.groups
  add column default_locale text not null default 'fi'
  check (default_locale in ('en', 'fi'));

create function public.set_group_default_locale(p_group_id uuid, p_locale text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform 1
    from public.groups as target_group
    where target_group.id = p_group_id
    for update;

  if not found or not exists (
    select 1 from public.group_members as membership
    where membership.group_id = p_group_id
      and membership.user_id = actor
      and membership.role = 'admin'
  ) then
    raise exception 'Group administrator access required'
      using errcode = '42501';
  end if;

  if p_locale is null or p_locale not in ('en', 'fi') then
    raise exception 'Group language must be en or fi'
      using errcode = '22023';
  end if;

  update public.groups as target_group
    set default_locale = p_locale
    where target_group.id = p_group_id;
end;
$$;

revoke all on function public.set_group_default_locale(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.set_group_default_locale(uuid, text) to authenticated;

-- The invite page shows the group's language to visitors who have not chosen one.
drop function public.get_invite_preview(text);
create function public.get_invite_preview(p_token text)
returns table (group_name text, expires_at timestamptz, requires_approval boolean, default_locale text)
language sql
stable
security definer
set search_path = ''
as $$
  select target_group.name, invite.expires_at, invite.requires_approval, target_group.default_locale
  from public.group_invites as invite
  join public.groups as target_group on target_group.id = invite.group_id
  where invite.token = p_token and invite.revoked_at is null and invite.expires_at > now()
    and (invite.max_uses is null or invite.use_count < invite.max_uses);
$$;

drop function public.get_group_invite(text);
create function public.get_group_invite(p_token text)
returns table (group_id uuid, group_name text, is_member boolean, is_pending boolean, requires_approval boolean,
  default_locale text)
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
      invite.requires_approval,
      target_group.default_locale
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

revoke all on function public.get_invite_preview(text), public.get_group_invite(text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_invite_preview(text) to anon, authenticated, service_role;
grant execute on function public.get_group_invite(text) to authenticated;

-- Competition start emails are written in the group's language. The payload is
-- still frozen at the first claim, so a retry sends the same message.
create or replace function public.claim_competition_start_email(
  p_competition_id uuid, p_from text, p_origin text
)
returns table (id uuid, claim_token uuid, payload jsonb)
language plpgsql security definer set search_path = ''
as $$
begin
  return query
  with candidate as (
    select email.id from public.competition_start_email_outbox email
    where email.competition_id = p_competition_id and email.sent_at is null
      and (email.claimed_until is null or email.claimed_until < clock_timestamp())
      -- Resend retains idempotency keys for 24 hours. Fail closed before expiry.
      and (email.first_attempt_at is null
        or email.first_attempt_at > clock_timestamp() - interval '23 hours')
    order by email.id limit 1 for update skip locked
  ), group_language as (
    select coalesce((
      select community.default_locale from public.competitions competition
      join public.groups community on community.id = competition.group_id
      where competition.id = p_competition_id
    ), 'fi') as locale
  )
  update public.competition_start_email_outbox email
    set claim_token = gen_random_uuid(),
        claimed_until = clock_timestamp() + interval '2 minutes',
        first_attempt_at = coalesce(email.first_attempt_at, clock_timestamp()),
        payload = coalesce(email.payload, jsonb_build_object(
          'from', p_from,
          'to', jsonb_build_array(email.email),
          'subject', case when group_language.locale = 'en' then 'Competition started: ' else 'Kilpailu alkoi: ' end
            || regexp_replace(email.competition_name, E'[\\r\\n]+', ' ', 'g'),
          'text', case when group_language.locale = 'en'
            then 'The competition "' || email.competition_name || '" in "' || email.group_name
              || E'" has started. Submissions are now open.\n\n'
            else 'Kilpailu "' || email.competition_name || '" ryhmässä "' || email.group_name
              || E'" on alkanut. Osallistuminen on nyt avoinna.\n\n'
            end
            || p_origin || '/competition/' || email.competition_id::text
        ))
    from candidate, group_language where email.id = candidate.id
    returning email.id, email.claim_token, email.payload;
end;
$$;

commit;
