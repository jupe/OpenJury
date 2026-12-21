-- Run with psql as the database owner after applying all migrations.
-- All fixtures are rolled back.
begin;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000501', 'admin@example.com', now()),
  ('00000000-0000-0000-0000-000000000502', 'registered@example.com', now() - interval '1 day'),
  ('00000000-0000-0000-0000-000000000503', 'unconfirmed@example.com', null);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000501', true);
select public.create_group('Invitation tests');

do $$
declare
  test_group_id uuid;
begin
  select id into test_group_id from public.groups
    where created_by = auth.uid();

  perform public.invite_group_member_by_email(test_group_id, ' Pending@Example.com ');
  perform public.invite_group_member_by_email(test_group_id, 'pending@example.com');
  if (select count(*) from public.get_group_email_invites(test_group_id)
      where email = 'pending@example.com') <> 1 then
    raise exception 'A pending invitation could not be resent idempotently';
  end if;

  -- Registered accounts are invited like anyone else and join on their next visit.
  perform public.invite_group_member_by_email(test_group_id, 'REGISTERED@example.com');
  if (select count(*) from public.get_group_email_invites(test_group_id)
      where email = 'registered@example.com') <> 1 then
    raise exception 'A registered account could not be invited by email';
  end if;

  -- Current members are not invited again.
  begin
    perform public.invite_group_member_by_email(test_group_id, 'ADMIN@example.com');
    raise exception 'A current member was invited by email';
  exception when raise_exception then
    if sqlerrm <> 'This person is already a member of this group.' then
      raise;
    end if;
  end;

  -- Requesting a sign-in link creates an unconfirmed account; it stays invitable,
  -- including after its pending invitation was cancelled.
  perform public.invite_group_member_by_email(test_group_id, 'Unconfirmed@example.com');
  perform public.revoke_group_email_invite(test_group_id, 'unconfirmed@example.com');
  perform public.invite_group_member_by_email(test_group_id, 'unconfirmed@example.com');
  if (select count(*) from public.get_group_email_invites(test_group_id)
      where email = 'unconfirmed@example.com') <> 1 then
    raise exception 'An unconfirmed account could not be invited by email';
  end if;
end;
$$;

-- The invitation becomes a membership once that address is confirmed.
reset role;
update auth.users set email_confirmed_at = now()
  where id = '00000000-0000-0000-0000-000000000503';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000503', true);
do $$
begin
  if public.claim_group_invites() <> 1 then
    raise exception 'A confirmed address did not claim its email invitation';
  end if;
end;
$$;

-- An address confirmed before it was invited is not added silently: the owner
-- sees the invitation and accepts or declines it.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000502', true);
do $$
declare
  invited_group uuid;
begin
  if public.claim_group_invites() <> 0 then
    raise exception 'A registered account was added without accepting';
  end if;
  select group_id into invited_group from public.get_my_group_invitations();
  if invited_group is null then
    raise exception 'A registered account did not see its invitation';
  end if;
  if public.accept_my_group_invitation(invited_group) <> invited_group then
    raise exception 'A registered account could not accept its invitation';
  end if;
  if exists (select 1 from public.get_my_group_invitations()) then
    raise exception 'An accepted invitation was still pending';
  end if;
end;
$$;

rollback;
