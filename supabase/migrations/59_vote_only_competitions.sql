-- Vote-only competitions: the creator adds one picture and a list of options,
-- nobody submits anything, and every group member picks a ranked top three.
--
-- An option is an entry without a creator, so rankings, results and counts
-- work on the same rows as in other competitions. One hidden category holds
-- the points: 3 for the favourite, 2 for the second and 1 for the third.
begin;

alter table public.competitions
  drop constraint competitions_submission_type_check,
  add constraint competitions_submission_type_check
    check (submission_type in ('photo', 'text', 'vote_only')),
  add column vote_image_key text,
  add constraint competitions_vote_image_check
    check (vote_image_key is null or submission_type = 'vote_only'),
  add constraint competitions_vote_only_check
    check (submission_type <> 'vote_only' or status <> 'submission');

alter table public.entries alter column creator_id drop not null;
-- An option is the admin's own: it is ranked as voted, never disqualified.
alter table public.entries add constraint entries_options_not_disqualified
  check (creator_id is not null or not is_disqualified);

-- An option nobody picked is still published, last.
alter table public.published_competition_results
  drop constraint published_competition_results_vote_count_check,
  add constraint published_competition_results_vote_count_check
    check (vote_count >= 0 and (is_disqualified or vote_count > 0 or score = 0));

-- Changing a draft's format drops what only the old format uses.
create function public.change_submission_type()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.submission_type = 'vote_only' then
    new.vote_image_key := null;
    delete from public.entries where competition_id = new.id and creator_id is null;
  elsif new.submission_type = 'vote_only' and exists (
    select 1 from public.entries where competition_id = new.id
  ) then
    raise exception 'A competition with entries cannot become vote-only' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger competitions_change_submission_type
  before update of submission_type on public.competitions
  for each row when (old.submission_type is distinct from new.submission_type)
  execute function public.change_submission_type();

-- Saves a vote-only draft with its options, in the order given. The picture
-- is uploaded once the draft exists; see set_competition_vote_image.
create function public.save_vote_only_draft(
  p_competition_id uuid,
  p_group_id uuid,
  p_name text,
  p_event_type text,
  p_voting_deadline timestamptz,
  p_options text[],
  p_description text default null,
  p_rules text default null,
  p_results_publish_at timestamptz default null,
  p_topic text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved_competition_id uuid;
  image_key text;
begin
  if p_options is null or cardinality(p_options) not between 2 and 50 then
    raise exception 'Add 2 to 50 options' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(p_options) as option(title)
    where option.title is null or char_length(btrim(option.title)) not between 1 and 100
  ) then
    raise exception 'Option names must contain 1 to 100 characters' using errcode = '22023';
  end if;
  if (select count(distinct lower(btrim(option.title))) from unnest(p_options) as option(title))
     <> cardinality(p_options) then
    raise exception 'Option names must be unique' using errcode = '22023';
  end if;

  -- Locked, so a picture added meanwhile is not lost. Saving the shared part
  -- as another format clears the options and the picture; both are put back.
  select competition.vote_image_key into image_key
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;
  saved_competition_id := public.save_draft_competition(
    p_competition_id => p_competition_id,
    p_group_id => p_group_id,
    p_name => p_name,
    p_event_type => p_event_type,
    p_submission_deadline => null,
    p_voting_deadline => p_voting_deadline,
    p_categories => '[{"name": "Favourites", "max_score": 3}]'::jsonb,
    p_description => p_description,
    p_rules => p_rules,
    p_allow_participant_voting => false,
    p_submission_type => 'photo',
    p_results_publish_at => p_results_publish_at,
    p_topic => p_topic
  );
  update public.competitions
    set submission_type = 'vote_only', vote_image_key = image_key
    where id = saved_competition_id;
  -- Whoever chose to submit entries before the format changed votes now.
  update public.competition_participants
    set role = 'audience'
    where competition_id = saved_competition_id and role = 'participant';
  insert into public.entries (competition_id, creator_id, title, random_number)
    select saved_competition_id, null, btrim(option.title), option.position
    from unnest(p_options) with ordinality as option(title, position);
  return saved_competition_id;
end;
$$;

-- Pictures live at <competition id>/vote-image/<uuid>.<extension>, beside the
-- entries' <competition id>/<entry id>/ folders in the same private bucket.
create function public.can_upload_vote_image(p_name text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select cardinality(storage.foldername(p_name)) = 2
    and (storage.foldername(p_name))[2] = 'vote-image'
    and storage.filename(p_name) ~
      '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp|heic|heif)$'
    and exists (
      select 1 from public.competitions as competition
      where competition.id::text = (storage.foldername(p_name))[1]
        and competition.submission_type = 'vote_only'
        and competition.status = 'draft'
        and public.is_group_admin(competition.group_id)
        -- Failed saves may leave pictures behind, but not without limit.
        and (
          select count(*) from storage.objects as object
          where object.bucket_id = 'competition-submissions'
            and object.name like competition.id::text || '/vote-image/%'
            and object.name is distinct from competition.vote_image_key
        ) < 5
    );
$$;

create function public.can_read_vote_image(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (storage.foldername(p_name))[2] = 'vote-image'
    and exists (
      select 1 from public.competitions as competition
      join public.group_members as membership
        on membership.group_id = competition.group_id and membership.user_id = auth.uid()
      where competition.id::text = (storage.foldername(p_name))[1]
        and (membership.role = 'admin'
          or (competition.status <> 'draft' and competition.vote_image_key = p_name))
    );
$$;

-- Only pictures no longer in use.
create function public.can_delete_vote_image(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (storage.foldername(p_name))[2] = 'vote-image'
    and exists (
      select 1 from public.competitions as competition
      where competition.id::text = (storage.foldername(p_name))[1]
        and competition.vote_image_key is distinct from p_name
        and public.is_group_admin(competition.group_id)
    );
$$;

create policy "Vote image upload"
on storage.objects for insert to authenticated
with check (bucket_id = 'competition-submissions' and public.can_upload_vote_image(name));
create policy "Vote image read"
on storage.objects for select to authenticated
using (bucket_id = 'competition-submissions' and public.can_read_vote_image(name));
create policy "Vote image cleanup"
on storage.objects for delete to authenticated
using (bucket_id = 'competition-submissions' and public.can_delete_vote_image(name));

-- Attaches an uploaded picture and returns the one it replaces, for cleanup.
create function public.set_competition_vote_image(p_competition_id uuid, p_image_key text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.competitions%rowtype;
  uploader text;
begin
  -- Account deletion lists the uploader's unused pictures and then removes
  -- them, so one of those must not be put to use in between.
  select coalesce(object.owner_id, object.owner::text) into uploader
    from storage.objects as object
    where object.bucket_id = 'competition-submissions' and object.name = p_image_key;
  perform pg_advisory_xact_lock(hashtextextended(uploader, 35));
  select competition.* into target
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;
  if auth.uid() is null or not found or not public.is_group_admin(target.group_id) then
    raise exception 'Competition administrator access required' using errcode = '42501';
  end if;
  if target.status <> 'draft' or target.submission_type <> 'vote_only' then
    raise exception 'The picture can only be changed in a vote-only draft' using errcode = '55000';
  end if;
  if p_image_key is null or (storage.foldername(p_image_key))[1] is distinct from p_competition_id::text
     or (storage.foldername(p_image_key))[2] is distinct from 'vote-image'
     or not exists (
       select 1 from storage.objects as object
       where object.bucket_id = 'competition-submissions' and object.name = p_image_key
     ) or exists (
       select 1 from public.account_deletion_requests as request where request.user_id::text = uploader
     ) then
    raise exception 'The picture has not been uploaded' using errcode = '22023';
  end if;
  update public.competitions set vote_image_key = p_image_key where id = p_competition_id;
  return nullif(target.vote_image_key, p_image_key);
end;
$$;

-- The options in the creator's order, with the caller's own choice: 1 for
-- the favourite, then 2 and 3. Admins also read them outside voting.
create function public.get_vote_options(p_competition_id uuid)
returns table (entry_number bigint, title text, choice integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.competitions as competition
    join public.group_members as membership
      on membership.group_id = competition.group_id and membership.user_id = auth.uid()
    where competition.id = p_competition_id
      and competition.submission_type = 'vote_only'
      and (membership.role = 'admin' or (competition.status = 'voting'
        and (competition.voting_deadline is null or clock_timestamp() < competition.voting_deadline)))
  ) then
    raise exception 'Voting is not open' using errcode = '42501';
  end if;
  return query
    select entry.random_number::bigint, entry.title, 4 - vote.score
    from public.entries as entry
    left join public.votes as vote on vote.entry_id = entry.id and vote.voter_id = auth.uid()
    where entry.competition_id = p_competition_id
    order by entry.random_number;
end;
$$;

-- Saves the caller's favourites, best first: three of them, or one fewer than
-- there are options. Voting needs no role; the voter joins the audience.
create function public.save_favourites(p_competition_id uuid, p_entry_numbers bigint[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  target public.competitions%rowtype;
  hidden_category_id uuid;
  expected integer;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  perform public.require_visible_competition(p_competition_id);
  select competition.* into target
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;
  if not found or not exists (
    select 1 from public.group_members as membership
    where membership.group_id = target.group_id and membership.user_id = actor
  ) then
    raise exception 'Competition not found or access denied' using errcode = '42501';
  end if;
  if target.submission_type <> 'vote_only' or target.status <> 'voting'
     or (target.voting_deadline is not null and clock_timestamp() >= target.voting_deadline) then
    raise exception 'Voting is not open' using errcode = '55000';
  end if;

  select least(3, count(*) - 1) into expected
    from public.entries as entry where entry.competition_id = p_competition_id;
  if (
    select count(distinct entry.id) from public.entries as entry
    where entry.competition_id = p_competition_id and entry.random_number = any(p_entry_numbers)
  ) is distinct from expected or cardinality(p_entry_numbers) is distinct from expected then
    raise exception 'Choose % different options', expected using errcode = '22023';
  end if;

  insert into public.competition_participants (competition_id, user_id, role)
    values (p_competition_id, actor, 'audience')
    on conflict (competition_id, user_id) do nothing;

  select category.id into hidden_category_id
    from public.categories as category where category.competition_id = p_competition_id;
  -- New choices go in before old ones come out: that is how
  -- queue_group_admin_vote_push tells a changed vote from a first one.
  insert into public.votes as vote (entry_id, voter_id, category_id, score)
    select entry.id, actor, hidden_category_id, 4 - choice.position
    from unnest(p_entry_numbers) with ordinality as choice(entry_number, position)
    join public.entries as entry
      on entry.competition_id = p_competition_id and entry.random_number = choice.entry_number
    on conflict (entry_id, voter_id, category_id) do update
      set score = excluded.score where vote.score <> excluded.score;
  delete from public.votes as vote
    using public.entries as entry
    where entry.id = vote.entry_id and entry.competition_id = p_competition_id
      and vote.voter_id = actor and entry.random_number <> all(p_entry_numbers);
end;
$$;

-- Options by points. The score is an option's share of all points, in
-- percent, which reads the same however many voted. vote_count is how many
-- picked the option, which only admins see.
create function public.rank_vote_options(p_competition_id uuid)
returns table (entry_id uuid, entry_number integer, title text, rank integer, score numeric, vote_count integer)
language sql
stable
security definer
set search_path = ''
as $$
  with points as (
    select entry.id, entry.random_number, entry.title,
      coalesce(sum(vote.score), 0) as total, count(vote.id)::integer as voters
    from public.entries as entry
    left join public.votes as vote on vote.entry_id = entry.id
    where entry.competition_id = p_competition_id
    group by entry.id
  )
  select points.id, points.random_number, points.title,
    (rank() over (order by points.total desc))::integer,
    coalesce(100.0 * points.total / nullif(sum(points.total) over (), 0), 0)::numeric(8, 4),
    points.voters
  from points;
$$;

create or replace function public.assign_competition_entry_numbers(p_competition_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  -- Options keep the order the competition's creator gave them.
  if exists (
    select 1 from public.competitions as competition
    where competition.id = p_competition_id and competition.submission_type = 'vote_only'
  ) then
    return;
  end if;

  update public.entries
    set random_number = null
    where competition_id = p_competition_id;

  with shuffled_entries as (
    select entry.id,
           row_number() over (order by gen_random_uuid())::integer as entry_number
    from public.entries as entry
    where entry.competition_id = p_competition_id
  )
  update public.entries as entry
    set random_number = shuffled_entries.entry_number
    from shuffled_entries
    where entry.id = shuffled_entries.id;
end;
$$;

-- Vote-only competitions go straight from draft to voting and back.
alter function public.transition_competition(uuid, text) rename to transition_entry_competition;
revoke all on function public.transition_entry_competition(uuid, text)
  from public, anon, authenticated, service_role;

create function public.transition_competition(p_competition_id uuid, p_target_status text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.competitions%rowtype;
begin
  select competition.* into target
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;
  if target.submission_type is distinct from 'vote_only'
     or not public.is_group_admin(target.group_id)
     or (p_target_status is distinct from 'submission'
       and not (target.status = 'draft' and p_target_status = 'voting')
       and not (target.status = 'voting' and p_target_status = 'draft')) then
    return public.transition_entry_competition(p_competition_id, p_target_status);
  end if;

  if p_target_status = 'submission' then
    raise exception 'Invalid competition status transition' using errcode = '55000';
  elsif p_target_status = 'voting' then
    if target.vote_image_key is null then
      raise exception 'Add a picture before opening voting' using errcode = '55000';
    end if;
  else
    if exists (
      select 1 from public.competition_start_email_outbox as email
      where email.competition_id = p_competition_id
    ) then
      raise exception 'Competition cannot return to draft after start notifications were queued'
        using errcode = '55000';
    end if;
    if exists (
      select 1 from public.votes as vote
      join public.entries as entry on entry.id = vote.entry_id
      where entry.competition_id = p_competition_id
    ) then
      raise exception 'Competition cannot return to draft after someone has voted'
        using errcode = '55000';
    end if;
  end if;

  update public.competitions set status = p_target_status where id = p_competition_id;
  return p_target_status;
end;
$$;

create or replace function public.start_competition(p_competition_id uuid, p_notify boolean default false)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  target public.competitions;
  opened text;
begin
  select * into target from public.competitions
    where id = p_competition_id for update;
  if actor is null or not found or not exists (
    select 1 from public.group_members
    where group_id = target.group_id and user_id = actor and role = 'admin'
  ) then
    raise exception 'Competition administrator access required' using errcode = '42501';
  end if;

  if target.status <> 'draft' then
    if p_notify is true and exists (
      select 1 from public.competition_start_email_outbox
      where competition_id = target.id and started_by = actor
    ) then
      return target.status;
    end if;
    raise exception 'Competition already started without notifications or by another administrator'
      using errcode = '55000';
  end if;

  opened := case when target.submission_type = 'vote_only' then 'voting' else 'submission' end;
  perform public.transition_competition(target.id, opened);
  if p_notify is true then
    insert into public.competition_start_email_outbox
      (competition_id, user_id, started_by, email, competition_name, group_name)
    select target.id, membership.user_id, actor, account.email, target.name, community.name
    from public.group_members membership
    join auth.users account on account.id = membership.user_id
    join public.groups community on community.id = membership.group_id
    where membership.group_id = target.group_id
      and account.email is not null and btrim(account.email) <> ''
      and account.email_confirmed_at is not null;
  end if;
  return opened;
end;
$$;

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
    ), 'fi') as locale,
    exists (
      select 1 from public.competitions competition
      where competition.id = p_competition_id and competition.submission_type = 'vote_only'
    ) as vote_only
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
              || '" has started. ' || case when group_language.vote_only then 'Voting is' else 'Submissions are' end || E' now open.\n\n'
            else 'Kilpailu "' || email.competition_name || '" ryhmässä "' || email.group_name
              || '" on alkanut. ' || case when group_language.vote_only then 'Äänestys' else 'Osallistuminen' end || E' on nyt avoinna.\n\n'
            end
            || p_origin || '/competition/' || email.competition_id::text
        ))
    from candidate, group_language where email.id = candidate.id
    returning email.id, email.claim_token, email.payload;
end;
$$;

create or replace function public.join_competition(p_competition_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  target_group_id uuid;
  target_status text;
  target_submission_type text;
  existing_role text;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('participant', 'audience') then
    raise exception 'Role must be participant or audience' using errcode = '22023';
  end if;

  select competition.group_id, competition.status, competition.submission_type
    into target_group_id, target_status, target_submission_type
    from public.competitions as competition
    where competition.id = p_competition_id
    for update;
  if not found or not exists (
    select 1 from public.group_members as membership
    where membership.group_id = target_group_id and membership.user_id = actor
      and (target_status <> 'draft' or membership.role = 'admin')
  ) then
    raise exception 'Competition not found or access denied' using errcode = '42501';
  end if;

  if target_submission_type = 'vote_only' and p_role <> 'audience' then
    raise exception 'Everyone votes in this competition' using errcode = '55000';
  end if;

  select participant.role into existing_role
    from public.competition_participants as participant
    where participant.competition_id = p_competition_id and participant.user_id = actor;
  if existing_role = p_role then
    return;
  end if;

  if existing_role is null then
    if target_status not in ('draft', 'submission')
       and not (p_role = 'audience' and target_status = 'voting') then
      raise exception 'This competition is no longer accepting %', p_role || 's'
        using errcode = '55000';
    end if;
  elsif target_status not in ('draft', 'submission') then
    raise exception 'Roles cannot change after voting starts' using errcode = '55000';
  elsif exists (
    select 1 from public.entries as entry
    where entry.competition_id = p_competition_id and entry.creator_id = actor
  ) then
    raise exception 'You already submitted an entry, so you stay a participant'
      using errcode = '55000';
  end if;

  insert into public.competition_participants (competition_id, user_id, role)
  values (p_competition_id, actor, p_role)
  on conflict (competition_id, user_id) do update set role = excluded.role, joined_at = now();
end;
$$;

create or replace function public.save_ballot(
  p_competition_id uuid,
  p_entry_number bigint,
  p_scores jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_visible_competition(p_competition_id);
  -- Scoring options one by one would get around the limit of three favourites.
  if exists (
    select 1 from public.competitions as competition
    where competition.id = p_competition_id and competition.submission_type = 'vote_only'
  ) then
    raise exception 'Choose your favourites instead' using errcode = '55000';
  end if;
  perform public.save_ballot_unguarded(p_competition_id, p_entry_number, p_scores);
end;
$$;

-- In a vote-only competition every group member is a voter, with or without a
-- role, and has voted once their favourites are saved.
create or replace function public.competition_participation_counts(p_competition_id uuid)
returns table (
  joined_count integer,
  participant_count integer,
  submitted_count integer,
  complete_ballot_count integer,
  eligible_voter_count integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with target_competition as (
    select competition.id, competition.group_id, competition.allow_participant_voting,
      competition.submission_type
    from public.competitions as competition
    where competition.id = p_competition_id
  ),
  joined_participants as (
    select participant.user_id, participant.role, competition.allow_participant_voting
    from public.competition_participants as participant
    join target_competition as competition
      on competition.id = participant.competition_id
    join public.group_members as membership
      on membership.group_id = competition.group_id
     and membership.user_id = participant.user_id
    where participant.competition_id = p_competition_id
  ),
  eligible_voters as (
    select participant.user_id
    from joined_participants as participant
    where (
      participant.role = 'audience'
      or (participant.role = 'participant' and participant.allow_participant_voting)
    )
      and exists (
        select 1
        from public.entries as entry
        where entry.competition_id = p_competition_id
          and not entry.is_disqualified
          and entry.creator_id <> participant.user_id
      )
      and exists (
        select 1
        from public.categories as category
        where category.competition_id = p_competition_id
      )
    union
    select membership.user_id
    from public.group_members as membership
    join target_competition as competition on competition.group_id = membership.group_id
    where competition.submission_type = 'vote_only'
  ),
  complete_voters as (
    select voter.user_id
    from eligible_voters as voter
    cross join target_competition as competition
    where case when competition.submission_type = 'vote_only' then exists (
      select 1
      from public.votes as vote
      join public.entries as entry on entry.id = vote.entry_id
      where entry.competition_id = p_competition_id and vote.voter_id = voter.user_id
    ) else not exists (
      select 1
      from public.entries as entry
      cross join public.categories as category
      where entry.competition_id = p_competition_id
        and not entry.is_disqualified
        and entry.creator_id <> voter.user_id
        and category.competition_id = p_competition_id
        and not exists (
          select 1
          from public.votes as vote
          where vote.entry_id = entry.id
            and vote.voter_id = voter.user_id
            and vote.category_id = category.id
        )
    ) end
  )
  select
    (select count(*)::integer from joined_participants),
    (select count(*)::integer from joined_participants
      where role = 'participant'),
    (select count(*)::integer from joined_participants as participant
      where participant.role = 'participant'
        and exists (
          select 1
          from public.entries as entry
          where entry.competition_id = p_competition_id
            and entry.creator_id = participant.user_id
        )),
    (select count(*)::integer from complete_voters),
    (select count(*)::integer from eligible_voters);
$$;

create or replace function public.get_my_competition_actions()
returns table (competition_id uuid, action text)
language sql
stable
security definer
set search_path = ''
as $$
  select competition.id,
    case
      when participant.role is null and competition.submission_type <> 'vote_only' then 'join'
      when competition.status = 'submission' then 'submit'
      else 'vote'
    end
  from public.competitions as competition
  join public.group_members as membership
    on membership.group_id = competition.group_id
   and membership.user_id = (select auth.uid())
  left join public.competition_participants as participant
    on participant.competition_id = competition.id
   and participant.user_id = (select auth.uid())
  where (
    competition.status = 'submission'
    and (participant.role is null or (
      participant.role = 'participant'
      and (competition.submission_deadline is null or clock_timestamp() < competition.submission_deadline)
      and not exists (
        select 1 from public.entries as entry
        where entry.competition_id = competition.id and entry.creator_id = (select auth.uid())
      )
    ))
  ) or (
    competition.status = 'voting'
    and (competition.voting_deadline is null or clock_timestamp() < competition.voting_deadline)
    and case when competition.submission_type = 'vote_only' then not exists (
      select 1 from public.votes as vote
      join public.entries as entry on entry.id = vote.entry_id
      where entry.competition_id = competition.id and vote.voter_id = (select auth.uid())
    ) else (participant.role is null or (
      (participant.role = 'audience'
        or (participant.role = 'participant' and competition.allow_participant_voting))
      and exists (
        select 1 from public.entries as entry
        where entry.competition_id = competition.id
          and entry.creator_id <> (select auth.uid())
          and not entry.is_disqualified
          and not exists (
            select 1 from public.votes as vote
            where vote.entry_id = entry.id and vote.voter_id = (select auth.uid())
          )
      )
    )) end
  );
$$;

create or replace function public.competition_reminder_recipients(
  p_competition_id uuid, p_actor_id uuid, p_user_id uuid default null
)
returns table (user_id uuid) language sql stable security definer set search_path = ''
as $$
  select member.user_id
  from public.competitions competition
  join public.group_members member on member.group_id = competition.group_id
  left join public.competition_participants participant
    on participant.competition_id = competition.id and participant.user_id = member.user_id
  where competition.id = p_competition_id
    and (p_user_id is null or member.user_id = p_user_id)
    and member.user_id is distinct from p_actor_id
    and case competition.status
      when 'submission' then
        (competition.submission_deadline is null or competition.submission_deadline > clock_timestamp())
        and (participant.role is null or (participant.role = 'participant' and not exists (
          select 1 from public.entries entry
          where entry.competition_id = competition.id and entry.creator_id = member.user_id
        )))
      when 'voting' then
        (competition.voting_deadline is null or competition.voting_deadline > clock_timestamp())
        and case when competition.submission_type = 'vote_only' then not exists (
          select 1 from public.votes vote
          join public.entries entry on entry.id = vote.entry_id
          where entry.competition_id = competition.id and vote.voter_id = member.user_id
        ) else (participant.role is null or participant.role = 'audience' or competition.allow_participant_voting)
        and exists (
          select 1 from public.entries entry
          cross join public.categories category
          where entry.competition_id = competition.id and not entry.is_disqualified
            and entry.creator_id <> member.user_id and category.competition_id = competition.id
            and not exists (
              select 1 from public.votes vote
              where vote.entry_id = entry.id and vote.voter_id = member.user_id
                and vote.category_id = category.id
            )
        ) end
      else false
    end;
$$;

-- A vote-only voter's first vote inserts everything they have; a changed one
-- still has the old choices beside the new.
create or replace function public.queue_group_admin_vote_push()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform public.queue_group_admin_push(competition.group_id, competition.id, 'vote',
      interval '2 minutes', ballot.voter_id)
    from (
      select distinct entry.competition_id, vote.voter_id
      from inserted_votes as vote join public.entries as entry on entry.id = vote.entry_id
    ) as ballot
    join public.competitions as competition on competition.id = ballot.competition_id
    where case when competition.submission_type = 'vote_only' then not exists (
      select 1 from public.votes as vote
      join public.entries as entry on entry.id = vote.entry_id
      where entry.competition_id = competition.id and vote.voter_id = ballot.voter_id
        and not exists (select 1 from inserted_votes as inserted where inserted.id = vote.id)
    ) else not exists (
      select 1 from public.entries as entry
      cross join public.categories as category
      where entry.competition_id = competition.id and not entry.is_disqualified
        and entry.creator_id <> ballot.voter_id and category.competition_id = competition.id
        and not exists (
          select 1 from public.votes as vote
          where vote.entry_id = entry.id and vote.voter_id = ballot.voter_id
            and vote.category_id = category.id)) end;
  return null;
end;
$$;

-- Options are the admin's own setup, not news.
drop trigger entries_queue_admin_push on public.entries;
create trigger entries_queue_admin_push after insert on public.entries
  for each row when (new.creator_id is not null)
  execute function public.queue_group_admin_entry_push();

create or replace function public.get_admin_review_results(p_competition_id uuid)
returns table (
  entry_id uuid,
  creator_id uuid,
  title text,
  is_disqualified boolean,
  rank integer,
  score numeric,
  vote_count integer,
  disqualification_reason text,
  disqualified_by uuid,
  disqualified_at timestamptz,
  disqualification_display text,
  content_removed boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null or not exists (
    select 1
    from public.competitions as competition
    join public.group_members as membership
      on membership.group_id = competition.group_id
    where competition.id = p_competition_id
      and membership.user_id = actor
      and membership.role = 'admin'
      and competition.status = 'review_pending'
  ) then
    raise exception 'Competition administrator review access required'
      using errcode = '42501';
  end if;

  if exists (
    select 1 from public.competitions as competition
    where competition.id = p_competition_id and competition.submission_type = 'vote_only'
  ) then
    return query
      select ranked.entry_id, null::uuid, ranked.title, false, ranked.rank, ranked.score,
        ranked.vote_count, null::text, null::uuid, null::timestamptz, 'exclude'::text, false
      from public.rank_vote_options(p_competition_id) as ranked
      order by ranked.rank, ranked.entry_number;
    return;
  end if;

  return query
    with category_count as (
      select count(*)::integer as total
      from public.categories as category
      where category.competition_id = p_competition_id
    ),
    complete_ballots as (
      select vote.entry_id, vote.voter_id
      from public.votes as vote
      join public.entries as entry on entry.id = vote.entry_id
      join public.categories as category on category.id = vote.category_id
      where entry.competition_id = p_competition_id
        and not entry.is_disqualified
        and category.competition_id = p_competition_id
      group by vote.entry_id, vote.voter_id
      having count(distinct vote.category_id) = (select total from category_count)
    ),
    category_scores as (
      select vote.entry_id, vote.category_id,
             avg(vote.score::numeric) as score
      from public.votes as vote
      join complete_ballots as ballot
        on ballot.entry_id = vote.entry_id and ballot.voter_id = vote.voter_id
      join public.categories as category
        on category.id = vote.category_id
       and category.competition_id = p_competition_id
      group by vote.entry_id, vote.category_id
    ),
    aggregates as (
      select category_score.entry_id,
             avg(category_score.score)::numeric(8, 4) as score,
             count(distinct ballot.voter_id)::integer as vote_count
      from category_scores as category_score
      join complete_ballots as ballot using (entry_id)
      group by category_score.entry_id
    ),
    ranked as (
      select aggregate.entry_id,
             rank() over (order by aggregate.score desc)::integer as entry_rank,
             aggregate.score,
             aggregate.vote_count
      from aggregates as aggregate
    )
    select entry.id,
           entry.creator_id,
           case when entry.content_removed then 'Content removed' else entry.title end,
           entry.is_disqualified,
           case
             when not entry.is_disqualified then ranked.entry_rank
             when entry.disqualification_display = 'bottom' then
               (select coalesce(max(eligible.entry_rank), 0) from ranked as eligible)
               + (
                 select count(*)::integer
                 from public.entries as earlier
                 where earlier.competition_id = entry.competition_id
                   and earlier.is_disqualified
                   and earlier.disqualification_display = 'bottom'
                   and earlier.id <= entry.id
               )
             else null
           end,
           case when entry.is_disqualified then null else ranked.score end,
           case when entry.is_disqualified then 0 else coalesce(ranked.vote_count, 0) end,
           latest_event.reason,
           latest_event.actor_id,
           latest_event.created_at,
           entry.disqualification_display,
           entry.content_removed
    from public.entries as entry
    left join ranked on ranked.entry_id = entry.id
    left join lateral (
      select event.reason, event.actor_id, event.created_at
      from public.entry_disqualification_events as event
      where event.entry_id = entry.id
      order by event.created_at desc, event.id desc
      limit 1
    ) as latest_event on true
    where entry.competition_id = p_competition_id
    order by
      case
        when not entry.is_disqualified then 0
        when entry.disqualification_display = 'bottom' then 1
        else 2
      end,
      ranked.entry_rank nulls last,
      entry.id;
end;
$$;

create or replace function public.publish_competition_results(p_competition_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  eligible_count integer;
  missing_ballots integer;
  published_count integer;
begin
  if actor is null and auth.role() is distinct from 'service_role' then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform 1
  from public.competitions as competition
  where competition.id = p_competition_id
    and competition.status = 'review_pending'
    and (
      auth.role() = 'service_role'
      or exists (
        select 1 from public.group_members as membership
        where membership.group_id = competition.group_id
          and membership.user_id = actor
          and membership.role = 'admin'
      )
    )
  for update;
  if not found then
    raise exception 'Competition administrator review access required'
      using errcode = '42501';
  end if;

  if exists (
    select 1 from public.competitions as competition
    where competition.id = p_competition_id and competition.submission_type = 'vote_only'
  ) then
    if not exists (
      select 1 from public.votes as vote
      join public.entries as entry on entry.id = vote.entry_id
      where entry.competition_id = p_competition_id
    ) then
      raise exception 'At least one vote is required before publishing' using errcode = '55000';
    end if;
    delete from public.published_competition_results
      where competition_id = p_competition_id;
    insert into public.published_competition_results (
      competition_id, entry_id, rank, score, vote_count, title
    )
    select p_competition_id, ranked.entry_id, ranked.rank, ranked.score, ranked.vote_count, ranked.title
    from public.rank_vote_options(p_competition_id) as ranked;
    get diagnostics published_count = row_count;
    update public.competitions
      set status = 'results_published', results_publish_at = null
      where id = p_competition_id;
    return published_count;
  end if;

  if not exists (
    select 1 from public.categories as category
    where category.competition_id = p_competition_id
  ) then
    raise exception 'At least one scoring category is required'
      using errcode = '55000';
  end if;

  with complete_ballots as (
    select vote.entry_id, vote.voter_id
    from public.votes as vote
    join public.entries as entry on entry.id = vote.entry_id
    join public.categories as category on category.id = vote.category_id
    where entry.competition_id = p_competition_id
      and not entry.is_disqualified
      and category.competition_id = p_competition_id
    group by vote.entry_id, vote.voter_id
    having count(distinct vote.category_id) = (
      select count(*) from public.categories as category
      where category.competition_id = p_competition_id
    )
  ),
  ballot_counts as (
    select ballot.entry_id, count(*)::integer as total
    from complete_ballots as ballot
    group by ballot.entry_id
  )
  select count(*)::integer,
         count(*) filter (where coalesce(ballot_counts.total, 0) < 1)::integer
    into eligible_count, missing_ballots
    from public.entries as entry
    left join ballot_counts on ballot_counts.entry_id = entry.id
    where entry.competition_id = p_competition_id
      and not entry.is_disqualified;

  if eligible_count = 0 then
    raise exception 'At least one eligible entry is required'
      using errcode = '55000';
  end if;
  if missing_ballots > 0 then
    raise exception 'Every published entry must have at least one complete ballot'
      using errcode = '55000';
  end if;

  delete from public.published_competition_results
  where competition_id = p_competition_id;
  delete from public.published_competition_category_results
  where competition_id = p_competition_id;

  with complete_ballots as (
    select vote.entry_id, vote.voter_id
    from public.votes as vote
    join public.entries as entry on entry.id = vote.entry_id
    join public.categories as category on category.id = vote.category_id
    where entry.competition_id = p_competition_id
      and not entry.is_disqualified
      and category.competition_id = p_competition_id
    group by vote.entry_id, vote.voter_id
    having count(distinct vote.category_id) = (
      select count(*) from public.categories as category
      where category.competition_id = p_competition_id
    )
  ),
  category_scores as (
    select vote.entry_id, vote.category_id,
           avg(vote.score::numeric) as score
    from public.votes as vote
    join complete_ballots as ballot
      on ballot.entry_id = vote.entry_id and ballot.voter_id = vote.voter_id
    join public.categories as category
      on category.id = vote.category_id
     and category.competition_id = p_competition_id
    group by vote.entry_id, vote.category_id
  ),
  category_ranked as (
    select category_score.category_id,
           category_score.entry_id,
           rank() over (
             partition by category_score.category_id
             order by category_score.score::numeric(8, 4) desc
           )::integer as entry_rank,
           category_score.score::numeric(8, 4) as score
    from category_scores as category_score
  )
  insert into public.published_competition_category_results (
    competition_id, category_id, entry_id, rank, score
  )
  select p_competition_id, category_ranked.category_id,
         category_ranked.entry_id, category_ranked.entry_rank, category_ranked.score
  from category_ranked;

  with complete_ballots as (
    select vote.entry_id, vote.voter_id
    from public.votes as vote
    join public.entries as entry on entry.id = vote.entry_id
    join public.categories as category on category.id = vote.category_id
    where entry.competition_id = p_competition_id
      and not entry.is_disqualified
      and category.competition_id = p_competition_id
    group by vote.entry_id, vote.voter_id
    having count(distinct vote.category_id) = (
      select count(*) from public.categories as category
      where category.competition_id = p_competition_id
    )
  ),
  category_scores as (
    select vote.entry_id, vote.category_id,
           avg(vote.score::numeric) as score
    from public.votes as vote
    join complete_ballots as ballot
      on ballot.entry_id = vote.entry_id and ballot.voter_id = vote.voter_id
    join public.categories as category
      on category.id = vote.category_id
     and category.competition_id = p_competition_id
    group by vote.entry_id, vote.category_id
  ),
  aggregates as (
    select category_score.entry_id,
           avg(category_score.score)::numeric(8, 4) as score,
           count(distinct ballot.voter_id)::integer as vote_count
    from category_scores as category_score
    join complete_ballots as ballot using (entry_id)
    group by category_score.entry_id
  ),
  eligible_ranked as (
    select aggregate.entry_id,
           rank() over (order by aggregate.score desc)::integer as entry_rank,
           aggregate.score,
           aggregate.vote_count
    from aggregates as aggregate
  ),
  ranked_entries as (
    select entry.id as entry_id,
           eligible_ranked.entry_rank as entry_rank,
           eligible_ranked.score,
           eligible_ranked.vote_count,
           false as is_disqualified,
           entry.title,
           entry.creator_id
    from eligible_ranked
    join public.entries as entry on entry.id = eligible_ranked.entry_id
    union all
    select entry.id,
           (select coalesce(max(entry_rank), 0) from eligible_ranked)
             + row_number() over (order by entry.id)::integer,
           null::numeric,
           0,
           true,
           case when entry.content_removed then 'Content removed' else entry.title end,
           entry.creator_id
    from public.entries as entry
    where entry.competition_id = p_competition_id
      and entry.is_disqualified
      and entry.disqualification_display = 'bottom'
  )
  insert into public.published_competition_results (
    competition_id, entry_id, rank, score, vote_count, title, creator_id, is_disqualified
  )
  select p_competition_id, ranked_entries.entry_id, ranked_entries.entry_rank,
         ranked_entries.score, ranked_entries.vote_count, ranked_entries.title,
         ranked_entries.creator_id, ranked_entries.is_disqualified
  from ranked_entries;

  get diagnostics published_count = row_count;
  update public.competitions
    set status = 'results_published', results_publish_at = null
    where id = p_competition_id;
  return published_count;
end;
$$;

create or replace function public.get_account_deletion_media(p_user_id uuid)
returns table (name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (select 1 from auth.users where id = auth.uid())
    or (p_user_id is distinct from auth.uid() and not public.is_platform_admin()) then
    raise exception 'Account deletion access required' using errcode = '42501';
  end if;
  return query select object.name from storage.objects object
    where object.bucket_id = 'competition-submissions' and (
      object.owner_id = p_user_id::text or object.owner = p_user_id
      or exists (select 1 from public.entries entry where entry.creator_id = p_user_id
        and (storage.foldername(object.name))[1] = entry.competition_id::text
        and (storage.foldername(object.name))[2] = entry.id::text))
      -- A competition's picture belongs to the competition, not to who uploaded it.
      and not exists (
        select 1 from public.competitions competition where competition.vote_image_key = object.name)
    order by object.name limit 1000;
end;
$$;

revoke all on function public.change_submission_type(),
  public.save_vote_only_draft(uuid, uuid, text, text, timestamptz, text[], text, text, timestamptz, text),
  public.can_upload_vote_image(text), public.can_read_vote_image(text), public.can_delete_vote_image(text),
  public.set_competition_vote_image(uuid, text), public.get_vote_options(uuid),
  public.save_favourites(uuid, bigint[]), public.rank_vote_options(uuid),
  public.transition_competition(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.save_vote_only_draft(uuid, uuid, text, text, timestamptz, text[], text, text, timestamptz, text),
  public.can_upload_vote_image(text), public.can_read_vote_image(text), public.can_delete_vote_image(text),
  public.set_competition_vote_image(uuid, text), public.get_vote_options(uuid),
  public.save_favourites(uuid, bigint[]), public.transition_competition(uuid, text) to authenticated;

commit;
