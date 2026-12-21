begin;

create table public.app_announcements (
  id text primary key,
  notify boolean not null,
  title_en text not null,
  title_fi text not null,
  published_at timestamptz not null default now(),
  check (id ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*$'),
  check (length(title_en) between 1 and 120 and length(title_fi) between 1 and 120)
);

create table public.announcement_push_outbox (
  id uuid primary key default gen_random_uuid(),
  announcement_id text not null references public.app_announcements(id),
  subscription_id uuid not null references public.web_push_subscriptions(id) on delete cascade,
  claim_token uuid,
  claimed_until timestamptz,
  claimed_revision uuid,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (announcement_id, subscription_id)
);
create index announcement_push_pending_idx on public.announcement_push_outbox(next_attempt_at)
  where finished_at is null;
alter table public.app_announcements enable row level security;
alter table public.announcement_push_outbox enable row level security;
revoke all on public.app_announcements, public.announcement_push_outbox from public, anon, authenticated, service_role;

-- Inserting the stable ID and snapshotting subscribers is one transaction.
-- Repeated deployments, text edits and rollbacks never requeue a published ID.
create function public.publish_app_announcement(p_id text, p_notify boolean, p_title_en text, p_title_fi text)
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.app_announcements(id, notify, title_en, title_fi)
    values (p_id, p_notify, p_title_en, p_title_fi)
    on conflict (id) do nothing;
  if not found then return false; end if;
  if p_notify then
    insert into public.announcement_push_outbox(announcement_id, subscription_id)
      select p_id, subscription.id from public.web_push_subscriptions as subscription;
  end if;
  return true;
end;
$$;

create function public.claim_announcement_push()
returns table(id uuid, claim_token uuid, announcement_id text, title text, locale text, subscription jsonb)
language plpgsql security definer set search_path = ''
as $$
begin
  return query
    with candidate as (
      select outbox.id from public.announcement_push_outbox as outbox
      where outbox.finished_at is null and outbox.next_attempt_at <= clock_timestamp()
        and (outbox.claimed_until is null or outbox.claimed_until < clock_timestamp())
      order by outbox.next_attempt_at, outbox.id limit 1 for update of outbox skip locked
    ), claimed as (
      update public.announcement_push_outbox as outbox
      set claim_token = gen_random_uuid(), claimed_until = clock_timestamp() + interval '2 minutes',
        attempts = least(outbox.attempts + 1, 100), claimed_revision = subscription.revision
      from candidate, public.web_push_subscriptions as subscription
      where outbox.id = candidate.id and subscription.id = outbox.subscription_id
      returning outbox.*
    )
    select claimed.id, claimed.claim_token, announcement.id,
      case when subscription.locale = 'fi' then announcement.title_fi else announcement.title_en end,
      subscription.locale,
      jsonb_build_object('endpoint', subscription.endpoint, 'keys',
        jsonb_build_object('p256dh', subscription.p256dh, 'auth', subscription.auth))
    from claimed join public.app_announcements as announcement on announcement.id = claimed.announcement_id
    join public.web_push_subscriptions as subscription on subscription.id = claimed.subscription_id;
end;
$$;

create function public.announcement_push_claim_active(p_id uuid, p_claim_token uuid)
returns boolean language sql security definer set search_path = ''
as $$
  select exists (
    select 1 from public.announcement_push_outbox as outbox
    join public.web_push_subscriptions as subscription on subscription.id = outbox.subscription_id
    where outbox.id = p_id and outbox.claim_token = p_claim_token and outbox.finished_at is null
      and subscription.revision = outbox.claimed_revision and outbox.claimed_until > clock_timestamp()
  );
$$;

create function public.finish_announcement_push(p_id uuid, p_claim_token uuid, p_outcome text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare target public.announcement_push_outbox;
begin
  if p_outcome is null or p_outcome not in ('sent', 'expired', 'retry', 'skipped') then
    raise exception 'Invalid outcome' using errcode = '22023';
  end if;
  select * into target from public.announcement_push_outbox
    where id = p_id and claim_token = p_claim_token and finished_at is null
      and claimed_until > clock_timestamp() for update;
  if not found then return false; end if;
  if p_outcome in ('sent', 'skipped') and exists (
    select 1 from public.web_push_subscriptions as subscription
    where subscription.id = target.subscription_id and subscription.revision <> target.claimed_revision
  ) then p_outcome := 'retry'; end if;
  if p_outcome = 'expired' then
    -- A stale provider rejection must not delete a refreshed subscription.
    delete from public.web_push_subscriptions
      where id = target.subscription_id and revision = target.claimed_revision;
    if found then return true; end if;
    p_outcome := 'retry';
  end if;
  update public.announcement_push_outbox
    set finished_at = case when p_outcome in ('sent', 'skipped') then clock_timestamp() else null end,
      next_attempt_at = clock_timestamp() + make_interval(secs => least(3600, (30 * power(2, least(target.attempts - 1, 7)))::integer)),
      claimed_until = null, claim_token = null, claimed_revision = null
    where id = target.id;
  return true;
end;
$$;

create function public.all_announcement_push_sent()
returns boolean language sql security definer set search_path = ''
as $$
  select not exists (select 1 from public.announcement_push_outbox where finished_at is null);
$$;

revoke all on function public.publish_app_announcement(text, boolean, text, text),
  public.claim_announcement_push(), public.announcement_push_claim_active(uuid, uuid),
  public.finish_announcement_push(uuid, uuid, text), public.all_announcement_push_sent()
  from public, anon, authenticated;
grant execute on function public.publish_app_announcement(text, boolean, text, text),
  public.claim_announcement_push(), public.announcement_push_claim_active(uuid, uuid),
  public.finish_announcement_push(uuid, uuid, text), public.all_announcement_push_sent()
  to service_role;

commit;
