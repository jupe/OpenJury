-- Run with psql as the database owner after applying all migrations.
-- Fixtures and RPC-created data are rolled back.
begin;

-- Migration 47 wraps the submission and ballot RPCs in a draft-visibility
-- check; the wrapped functions take the competition row locks.
do $$
declare
  submission_function text;
  submission_unguarded_function text;
  photo_submission_function text;
  transition_function text;
  ballot_function text;
  ballot_unguarded_function text;
  deadline_function text;
begin
  select lower(pg_get_functiondef('public.save_submission(uuid,uuid,text,text[])'::regprocedure))
    into submission_function;
  select lower(pg_get_functiondef('public.save_submission_unguarded(uuid,uuid,text,text[])'::regprocedure))
    into submission_unguarded_function;
  select lower(pg_get_functiondef('public.save_photo_submission_base(uuid,uuid,text,text[])'::regprocedure))
    into photo_submission_function;
  select lower(pg_get_functiondef('public.transition_competition(uuid,text)'::regprocedure))
    into transition_function;
  select lower(pg_get_functiondef('public.save_ballot(uuid,bigint,jsonb)'::regprocedure))
    into ballot_function;
  select lower(pg_get_functiondef('public.save_ballot_unguarded(uuid,bigint,jsonb)'::regprocedure))
    into ballot_unguarded_function;
  select lower(pg_get_functiondef('public.process_remote_competition_deadlines()'::regprocedure))
    into deadline_function;

  if position('public.save_submission_unguarded(' in submission_function) = 0
     or position('public.save_photo_submission_base(' in submission_unguarded_function) = 0
     or position('for update' in photo_submission_function) = 0
     or position('for update' in transition_function) = 0
     or position('public.save_ballot_unguarded(' in ballot_function) = 0
     or position('for update' in ballot_unguarded_function) = 0
     or position('skip locked' in deadline_function) = 0 then
    raise exception 'Submissions, transitions, ballots, and deadline workers must serialize on competition rows';
  end if;
end;
$$;

insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000031'),
  ('00000000-0000-0000-0000-000000000032'),
  ('00000000-0000-0000-0000-000000000033'),
  ('00000000-0000-0000-0000-000000000034');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000031', true);

do $$
begin
  perform public.create_group('Transactional lifecycle tenant');
end;
$$;

reset role;
insert into public.group_members (group_id, user_id, role)
select id, '00000000-0000-0000-0000-000000000032', 'member'
from public.groups where name = 'Transactional lifecycle tenant';
insert into public.group_members (group_id, user_id, role)
select id, '00000000-0000-0000-0000-000000000034', 'member'
from public.groups where name = 'Transactional lifecycle tenant';
-- Members both submit and vote, so participants may vote (migration 17).
insert into public.competitions (
  id, group_id, name, event_type, submission_deadline, voting_deadline,
  allow_participant_voting
)
select
  '00000000-0000-0000-0000-000000000041',
  id,
  'Remote lifecycle',
  'remote',
  clock_timestamp() + interval '1 hour',
  clock_timestamp() + interval '2 hours',
  true
from public.groups where name = 'Transactional lifecycle tenant';
insert into public.competitions (id, group_id, name, event_type)
select
  '00000000-0000-0000-0000-000000000042',
  id,
  'Live lifecycle',
  'live'
from public.groups where name = 'Transactional lifecycle tenant';
insert into public.categories (competition_id, name, max_score)
select id, 'Taste', 5 from public.competitions
where id in (
  '00000000-0000-0000-0000-000000000041',
  '00000000-0000-0000-0000-000000000042'
);
insert into public.categories (competition_id, name, max_score)
values ('00000000-0000-0000-0000-000000000041', 'Presentation', 3);
-- An entry in the live competition, so opening voting numbers it and
-- reopening submissions has a number to clear.
insert into public.entries (competition_id, creator_id, title)
values ('00000000-0000-0000-0000-000000000042', '00000000-0000-0000-0000-000000000032', 'Live entry');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000031', true);
do $$
begin
  if public.transition_competition(
    '00000000-0000-0000-0000-000000000041', 'submission'
  ) <> 'submission' then
    raise exception 'Admin could not open submissions';
  end if;
  if public.transition_competition(
    '00000000-0000-0000-0000-000000000042', 'submission'
  ) <> 'submission' then
    raise exception 'Admin could not open live submissions';
  end if;

  if public.transition_competition(
    '00000000-0000-0000-0000-000000000042', 'voting'
  ) <> 'voting' then
    raise exception 'Admin could not open live voting';
  end if;
  if public.transition_competition(
    '00000000-0000-0000-0000-000000000042', 'review_pending'
  ) <> 'review_pending' then
    raise exception 'Admin could not start live review';
  end if;
  begin
    perform public.transition_competition(
      '00000000-0000-0000-0000-000000000042', 'results_published'
    );
    raise exception 'Competition completed without publishing results';
  exception when object_not_in_prerequisite_state then null;
  end;

  begin
    perform public.transition_competition(
      '00000000-0000-0000-0000-000000000042', 'draft'
    );
    raise exception 'Invalid backward transition was accepted';
  exception when object_not_in_prerequisite_state then null;
  end;

  if public.transition_competition(
    '00000000-0000-0000-0000-000000000042', 'voting'
  ) <> 'voting' then
    raise exception 'Admin could not reopen voting';
  end if;
  if public.transition_competition(
    '00000000-0000-0000-0000-000000000042', 'submission'
  ) <> 'submission' then
    raise exception 'Admin could not reopen submissions before voting';
  end if;
end;
$$;

-- Entries are private to the owner (migration 04), so check them as the owner.
reset role;
do $$
begin
  if exists (
    select 1 from public.entries
    where competition_id = '00000000-0000-0000-0000-000000000042'
      and random_number is not null
  ) then
    raise exception 'Reopening submissions retained blind entry numbers';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000031', true);
do $$
begin
  if public.transition_competition(
    '00000000-0000-0000-0000-000000000042', 'draft'
  ) <> 'draft' then
    raise exception 'Admin could not return an unnotified competition to draft';
  end if;

  begin
    perform public.transition_competition(
      '00000000-0000-0000-0000-000000000041', null
    );
    raise exception 'A null target status was accepted';
  exception when object_not_in_prerequisite_state then null;
  end;
end;
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000032', true);
do $$
begin
  begin
    perform public.transition_competition(
      '00000000-0000-0000-0000-000000000041', 'voting'
    );
    raise exception 'A regular member transitioned a competition';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.process_remote_competition_deadlines();
    raise exception 'An authenticated member processed remote deadlines';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Only participants submit entries (migration 12).
select public.join_competition('00000000-0000-0000-0000-000000000041', 'participant');
select public.save_submission(
  '00000000-0000-0000-0000-000000000041', null, 'First entry', '{}'
);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000034', true);
select public.join_competition('00000000-0000-0000-0000-000000000041', 'participant');
select public.save_submission(
  '00000000-0000-0000-0000-000000000041', null, 'Second entry', '{}'
);

reset role;
update public.competitions
set submission_deadline = clock_timestamp() - interval '1 second'
where id = '00000000-0000-0000-0000-000000000041';
do $$
declare
  processed_count integer;
begin
  processed_count := public.process_remote_competition_deadlines();
  if processed_count <> 1 then
    raise exception 'Remote submission deadline did not transition exactly once';
  end if;
  processed_count := public.process_remote_competition_deadlines();
  if processed_count <> 0 then
    raise exception 'Remote submission deadline processing was not idempotent';
  end if;
end;
$$;

create temporary table lifecycle_entry_number_snapshot as
select id, creator_id, random_number
from public.entries
where competition_id = '00000000-0000-0000-0000-000000000041';
grant select on lifecycle_entry_number_snapshot to authenticated;

do $$
begin
  if (select count(*) from lifecycle_entry_number_snapshot) <> 2
     or (select count(distinct random_number) from lifecycle_entry_number_snapshot) <> 2
     or exists (
       select 1 from lifecycle_entry_number_snapshot
       where random_number is null or random_number < 1
     ) then
    raise exception 'Voting did not assign unique positive entry numbers';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000032', true);
do $$
declare
  entry_number bigint;
begin
  select voting_entry.entry_number into entry_number
  from public.get_blind_voting_entries(
    '00000000-0000-0000-0000-000000000041'
  ) as voting_entry
  limit 1;

  -- The single-score vote API skipped the voting-role check, so members
  -- may no longer call it (migrations 12 and 17); ballots replace it.
  begin
    perform public.cast_vote(
      '00000000-0000-0000-0000-000000000041',
      entry_number,
      (select category.id from public.categories as category
        where category.competition_id = '00000000-0000-0000-0000-000000000041'
          and category.name = 'Taste'),
      3
    );
    raise exception 'A member called the obsolete single-score vote API';
  exception when insufficient_privilege then null;
  end;

  perform public.save_ballot(
    '00000000-0000-0000-0000-000000000041',
    entry_number,
    jsonb_build_array(jsonb_build_object(
      'category_id',
      (select category.id from public.categories as category
        where category.competition_id = '00000000-0000-0000-0000-000000000041'
          and category.name = 'Taste'),
      'score',
      4
    ), jsonb_build_object(
      'category_id',
      (select category.id from public.categories as category
        where category.competition_id = '00000000-0000-0000-0000-000000000041'
          and category.name = 'Presentation'),
      'score',
      2
    ))
  );
  perform public.save_ballot(
    '00000000-0000-0000-0000-000000000041',
    entry_number,
    jsonb_build_array(jsonb_build_object(
      'category_id',
      (select category.id from public.categories as category
        where category.competition_id = '00000000-0000-0000-0000-000000000041'
          and category.name = 'Taste'),
      'score',
      3
    ), jsonb_build_object(
      'category_id',
      (select category.id from public.categories as category
        where category.competition_id = '00000000-0000-0000-0000-000000000041'
          and category.name = 'Presentation'),
      'score',
      3
    ))
  );
  perform public.save_ballot(
    '00000000-0000-0000-0000-000000000041',
    entry_number,
    jsonb_build_array(jsonb_build_object(
      'category_id',
      (select category.id from public.categories as category
        where category.competition_id = '00000000-0000-0000-0000-000000000041'
          and category.name = 'Taste'),
      'score',
      2
    ), jsonb_build_object(
      'category_id',
      (select category.id from public.categories as category
        where category.competition_id = '00000000-0000-0000-0000-000000000041'
          and category.name = 'Presentation'),
      'score',
      3
    ))
  );

  begin
    perform public.save_ballot(
      '00000000-0000-0000-0000-000000000041',
      entry_number,
      jsonb_build_array(jsonb_build_object(
        'category_id',
        (select category.id from public.categories as category
          where category.competition_id = '00000000-0000-0000-0000-000000000041'
            and category.name = 'Taste'),
        'score',
        3
      ))
    );
    raise exception 'An incomplete category ballot was accepted';
  exception when invalid_parameter_value then null;
  end;

  begin
    perform public.save_ballot(
      '00000000-0000-0000-0000-000000000041',
      entry_number,
      jsonb_build_array(jsonb_build_object(
        'category_id',
        (select category.id from public.categories as category
          where category.competition_id = '00000000-0000-0000-0000-000000000041'
            and category.name = 'Taste'),
        'score',
        6
      ), jsonb_build_object(
        'category_id',
        (select category.id from public.categories as category
          where category.competition_id = '00000000-0000-0000-0000-000000000041'
            and category.name = 'Presentation'),
        'score',
        2
      ))
    );
    raise exception 'A ballot score above the category maximum was accepted';
  exception when invalid_parameter_value then null;
  end;

  begin
    perform public.save_ballot(
      '00000000-0000-0000-0000-000000000041',
      entry_number,
      jsonb_build_array(jsonb_build_object(
        'category_id',
        (select category.id from public.categories as category
          where category.competition_id = '00000000-0000-0000-0000-000000000042'),
        'score',
        3
      ), jsonb_build_object(
        'category_id',
        (select category.id from public.categories as category
          where category.competition_id = '00000000-0000-0000-0000-000000000041'
            and category.name = 'Presentation'),
        'score',
        2
      ))
    );
    raise exception 'A ballot category from another competition was accepted';
  exception when invalid_parameter_value then null;
  end;

  if (select count(*) from public.get_my_ballot(
    '00000000-0000-0000-0000-000000000041'
  )) <> 2 then
    raise exception 'A member could not read only their own saved ballot';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000034', true);
do $$
declare
  own_entry_number bigint;
  target_category_id uuid;
begin
  select random_number into own_entry_number
  from lifecycle_entry_number_snapshot
  where creator_id = auth.uid();
  select id into target_category_id
  from public.categories
  where competition_id = '00000000-0000-0000-0000-000000000041';

  if (select count(*) from public.get_blind_voting_entries(
    '00000000-0000-0000-0000-000000000041'
  )) <> 1 then
    raise exception 'A member was shown their own entry card';
  end if;
  if (select count(*) from public.get_my_ballot(
    '00000000-0000-0000-0000-000000000041'
  )) <> 0 then
    raise exception 'A member could read another member ballot';
  end if;

  begin
    perform public.save_ballot(
      '00000000-0000-0000-0000-000000000041',
      own_entry_number,
      jsonb_build_array(jsonb_build_object(
        'category_id', target_category_id, 'score', 3
      ))
    );
    raise exception 'Self-voting through save_ballot was allowed';
  exception when invalid_parameter_value then null;
  end;
end;
$$;

reset role;
do $$
begin
  if (select count(*) from public.votes) <> 2
     or not exists (
       select 1 from public.votes as vote
       join public.categories as category on category.id = vote.category_id
       where category.name = 'Taste' and vote.score = 2
     )
     or not exists (
       select 1 from public.votes as vote
       join public.categories as category on category.id = vote.category_id
       where category.name = 'Presentation' and vote.score = 3
     )
     or exists (
       select 1
       from public.entries as entry
       join lifecycle_entry_number_snapshot as snapshot on snapshot.id = entry.id
       where entry.random_number is distinct from snapshot.random_number
     ) then
    raise exception 'Vote updates or stable entry numbering failed';
  end if;
  if public.process_remote_competition_deadlines() <> 0 then
    raise exception 'An unexpired voting deadline was processed';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000031', true);
do $$
begin
  begin
    perform public.transition_competition(
      '00000000-0000-0000-0000-000000000041', 'submission'
    );
    raise exception 'Submissions reopened after votes had been cast';
  exception when object_not_in_prerequisite_state then null;
  end;
  if (select status from public.competitions
      where id = '00000000-0000-0000-0000-000000000041') <> 'voting' then
    raise exception 'A rejected submission reopening changed competition status';
  end if;
end;
$$;
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000033', true);
do $$
begin
  begin
    perform public.get_my_ballot('00000000-0000-0000-0000-000000000041');
    raise exception 'A non-member read a ballot';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
update public.competitions
set voting_deadline = clock_timestamp() - interval '1 second'
where id = '00000000-0000-0000-0000-000000000041';
do $$
declare
  processed_count integer;
begin
  processed_count := public.process_remote_competition_deadlines();
  if processed_count <> 1 then
    raise exception 'Remote voting deadline did not transition exactly once';
  end if;
  processed_count := public.process_remote_competition_deadlines();
  if processed_count <> 0
     or (select status from public.competitions
         where id = '00000000-0000-0000-0000-000000000041') <> 'review_pending' then
    raise exception 'Remote voting deadline processing was not idempotent';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000032', true);
do $$
begin
  begin
    perform public.save_ballot(
      '00000000-0000-0000-0000-000000000041',
      1,
      jsonb_build_array(jsonb_build_object(
        'category_id',
        (select category.id from public.categories as category
          where category.competition_id = '00000000-0000-0000-0000-000000000041'
            and category.name = 'Taste'),
        'score',
        3
      ), jsonb_build_object(
        'category_id',
        (select category.id from public.categories as category
          where category.competition_id = '00000000-0000-0000-0000-000000000041'
            and category.name = 'Presentation'),
        'score',
        2
      ))
    );
    raise exception 'A ballot after the deadline was accepted';
  exception when object_not_in_prerequisite_state then null;
  end;
end;
$$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000031', true);
do $$
declare
  unvoted_entry_id uuid;
begin
  select id into unvoted_entry_id
  from lifecycle_entry_number_snapshot
  where creator_id = '00000000-0000-0000-0000-000000000032';
  perform public.disqualify_competition_entry(
    '00000000-0000-0000-0000-000000000041',
    unvoted_entry_id,
    'No complete ballots'
  );
  if public.publish_competition_results(
    '00000000-0000-0000-0000-000000000041'
  ) <> 1 then
    raise exception 'Admin could not atomically publish reviewed results';
  end if;
  if (select status from public.competitions
      where id = '00000000-0000-0000-0000-000000000041') <> 'results_published' then
    raise exception 'Publication did not complete the competition';
  end if;

  begin
    insert into public.votes (entry_id, voter_id, category_id, score)
    values (
      '00000000-0000-0000-0000-000000000099',
      auth.uid(),
      '00000000-0000-0000-0000-000000000099',
      1
    );
    raise exception 'Direct vote writes were allowed';
  exception when insufficient_privilege then null;
  end;
end;
$$;

rollback;
