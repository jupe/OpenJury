-- Indexes for the announcement push outbox of migration 50.
--
-- Deleting a push subscription (expired-endpoint pruning,
-- delete_my_push_subscription) cascades to the outbox, which keeps finished
-- deliveries. Without an index that starts with subscription_id, each delete
-- scans the whole delivery history: the unique key starts with announcement_id.
--
-- claim_announcement_push reads unfinished rows in
-- `order by next_attempt_at, id limit 1`. A publication gives every recipient
-- the same next_attempt_at, so the old one-column index left the ties to be
-- sorted on every claim. The new partial index has the full sort key, so a
-- claim reads the first due row in order; it replaces the old index.
begin;

create index announcement_push_outbox_subscription_idx
  on public.announcement_push_outbox(subscription_id);

drop index public.announcement_push_pending_idx;
create index announcement_push_pending_idx
  on public.announcement_push_outbox(next_attempt_at, id)
  where finished_at is null;

commit;
