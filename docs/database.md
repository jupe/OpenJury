# Database model and lifecycle

[Project overview](../README.md) · [Schema setup](development.md#3-apply-the-schema) · [Security](security.md)

## Database model

Supabase Auth manages users in `auth.users`; application display names come from
the `display_name`, `full_name`, or `name` fields in user metadata.

| Table | Purpose |
| --- | --- |
| `groups` | Tenant name, creator, and creation time |
| `group_members` | Group/user membership with `admin` or `member` role |
| `competitions` | Group event, optional description/rules, live/remote type, status, submission/voting deadlines, optional results publication time, and submission format: photo, text, or vote-only |
| `categories` | Competition grading criteria with maximum scores from 1 to 5 |
| `entries` | Submission creator, title, private media keys or submitted text, anonymous number, and disqualification flag |
| `votes` | Entry/category/user score, unique per entry, voter, and category |

UUID primary keys, foreign keys, allowed-value checks, and cascading deletion of
group-owned data are defined in the migration. Votes accept scores from 1–5.
Anonymous entry numbers are nullable until voting starts and unique within a
competition; the blind projection numbers eligible entries without exposing
their database IDs, creators, or titles. Category-specific score limits and
ensuring an entry and category belong to the same competition must be enforced
by the voting RPC. Category maxima cannot exceed the existing fixed 1–5 vote
scale.

## Competition lifecycle

The lifecycle is:

```text
draft → submission → voting → review_pending → results_published
```

Authenticated group admins advance competitions one phase at a time through
`transition_competition`. The RPC locks the competition row and assigns each
entry a shuffled, persistent number when voting starts. Remote competitions
advance from submission to voting and from voting to review_pending when their
respective deadlines pass; live competitions use admin transitions. A trusted
scheduled caller or service-role process should invoke
`process_remote_competition_deadlines()` periodically. It locks eligible remote
competitions, skips rows already being processed, and is safe to call repeatedly.
The move from review to `results_published` is only available through atomic result
publication.

Admins can also return a competition to its immediately preceding phase through
the same RPC. Reopening voting is allowed only before its deadline; reopening
submissions after voting requires that no ballots exist. Returning to draft is
blocked if start-notification emails were queued. Returning from published results
to review removes both published result snapshots, cancels any schedule, and makes
member-facing results unavailable until the admin publishes again.

Migration `21_competition_start_notifications.sql` adds
`start_competition(id, notify default false)`. Opt-in locks the draft competition,
invokes the existing transition to submission, and atomically snapshots current
members with verified Auth email addresses into the RLS-private
`competition_start_email_outbox`, unique per competition/user. Default-skip still
uses the unchanged `transition_competition(id, 'submission')` and creates no mail.
Only the original starter, while still an admin, can retry an existing outbox;
retries never add later members. Service-role-only claim and acknowledgement
RPCs lease recipients and record delivery, while the authenticated start API
returns only start/delivery status.
`get_my_pending_competition_start_emails(id)` lets the starting admin restore
pending retries after navigation or a lost response. It returns only a boolean,
is false for other admins or an empty/completed queue, and denies non-admins.
See [email configuration and bounded delivery
recovery](deployment.md#optional-competition-start-emails).

Members submit or revise complete category ballots through `save_ballot`. It
locks the same competition row as submissions and transitions, verifies the
member, voting phase, deadline, anonymous entry, every category, and each category
score limit, then inserts or updates that member's votes atomically. Voters may
not score their own entries; their own entries are omitted from the blind voting
projection. Revisions are allowed until the voting deadline, and the unique
entry/voter/category constraint protects against duplicate votes. `get_my_ballot`
returns only the caller's own scores; there is no member-facing ballot or
preliminary-results projection. Direct entry and vote table access remains
revoked. Migration `25_prevent_self_voting.sql` also rejects self-votes at the
database level for vote inserts and updates. Migration
`26_own_entry_voting_gallery.sql` lets an owner view their own linked media while
voting is open; the ballot UI displays it separately without score controls.

Migration `17_participant_voting.sql` adds `allow_participant_voting`, disabled
by default. Group admins can enable **Allow participants to vote** when creating
or editing a draft competition. The setting is fixed once submissions open.
When enabled, participants may score other entries and revise their ballots until
voting closes; self-voting remains prohibited and their own entry stays hidden
from the blind ballot. Audience voting is unchanged. PostgreSQL enforces this
eligibility, not just the interface.

Migration `25_submission_photo_limit.sql` adds an admin-configurable photo cap
per entry, from 1 to 20 images (default 5). Admins can set it in the draft form
or competition details; submission saves and Storage upload preflight enforce
the configured limit, and a cap cannot be lowered below an existing entry's
image count.

Migration `27_text_submissions.sql` lets admins choose photo or text submissions
when creating or editing a draft. Photo remains the default. Text entries are
limited to 10,000 characters and are stored on the entry; owner, admin, eligible
blind-voting, and published-result RPCs expose them only in their authorized
phases. Text competitions reject photo saves and Storage uploads.

Migration `28_reopen_competition_phases.sql` allows group admins to return a
competition to its previous lifecycle phase under the same row lock and
authorization checks as forward transitions.

Migration `19_group_overview.sql` adds `get_my_groups()`, which returns each of
the caller's groups with their role, member and admin counts, and the number of
competitions in total and currently open for entries or voting. It exposes only
aggregate counts, never other members' identities, so members can see how big
their group is while direct membership reads stay limited to their own row.

Migration `23_my_overview.sql` adds `get_my_overview()` for the signed-in home
page. It returns only the caller's own totals: groups, competitions open for
entries or voting in those groups, entries submitted, distinct entries voted on,
and published wins (rank 1) and podium finishes (rank 3 or better), excluding
disqualified entries. Published results and ballots stay unreadable directly.
`get_my_competition_actions()` lists the caller's open competitions that need
them: `join` without a role, `submit` as a participant without an entry before
the deadline, and `vote` while eligible under the blind-voting rules with another
eligible entry still unscored by the caller.

## Admin review and publication

After voting closes, group admins can access preliminary rankings and
disqualification controls only while a competition is in `review_pending`.
Disqualification requires a 1–500 character reason, records the acting admin
and timestamp. Admins can exclude an entry from results, retain it at the bottom
with a disqualification label, or remove its title and content while retaining
the entry, votes, and moderation audit. Removed media is deleted from private
Storage, and removed submitted text is cleared.
An admin can reinstate a disqualified entry during review unless its content was
removed; reinstatement is also recorded in the audit. Preliminary overall and
category rankings recalculate after moderation.

A ballot counts for an entry only when it contains a score for every category.
Partial single-score votes and entries without complete ballots do not affect
preliminary scores. Each category's complete-ballot scores are averaged as
absolute points, then the category averages are averaged with equal weight.
Entries are ranked by this score in descending order; exact ties share a rank
using standard competition ranking after scores are rounded to four decimal
places (for example, 1, 1, 3). Before publication, each eligible entry must
have at least one complete ballot. Admins may disqualify an entry that does not
meet that minimum; publication otherwise fails without changing competition
status or writing a partial snapshot.

`publish_competition_results` locks the competition, validates the minimum
ballot rule, stores the final rankings, and marks the competition `results_published` in
one transaction. Only then can group members read final results, which include
entry titles, internal creator IDs, and `creator_name` labels. Names use the first
nonblank trimmed metadata `display_name`, `full_name`, or `name`, then a trimmed
email, and finally `Participant`; UUIDs are never used as fallback labels. The
same labels appear on category results. These results are available only to
authenticated group members.
Users set or clear their own `display_name` through the account menu and
Supabase Auth's `updateUser` API. Migration `20_member_display_names.sql` adds
the same metadata-name priority to the admin-only `get_group_members` list,
which retains email for administration and as a fallback when no name is given.
Preliminary rankings and disqualification audit
data remain admin-only; direct access to result and audit tables is revoked.
Disqualification audit rows prevent deletion of the associated entries.

Admins can configure `results_publish_at` while a competition is a draft, or set,
replace, or clear it while review is pending. Times must be in the future. A draft
schedule is retained until review; manual publishing remains available and publishes
immediately. A trusted service-role scheduler must invoke
`process_scheduled_competition_publications()` periodically; it publishes due
competitions atomically and clients use private Realtime change notifications to
refetch the published projections. If a device misses a notification, it refetches
on reconnect and when the page becomes visible.

Category scores use the same complete ballots and category-max normalization as
overall scores. Ties share category rank. Category rankings are snapshotted with
the overall results and exposed to members only after publication.

## Roles and invitations

Migration `12_roles_and_invites.sql` adds the [roles](architecture.md#roles):

- `platform_admins` holds the deployment's `PLATFORM_ADMIN_EMAILS`, replaced on
  every self-hosted deploy. `is_platform_admin()` matches the signed-in user's
  confirmed email. Platform admins list every group with `get_platform_groups()`
  including the creator's metadata name and email, creation time, member/admin
  counts, and competition totals by lifecycle state (migration 31). Creator
  identity is not exposed to ordinary members by this RPC.
  and become a group admin with `platform_admin_join_group()`; all other admin
  checks are unchanged.
- `group_invites` holds revocable link tokens that expire seven days after
  creation (`expires_at`, migration 37); `accept_group_invite(token)` joins as a
  member. `group_email_invites` holds addresses that `claim_group_invites()`
  turns into memberships once that confirmed address signs in. Registered
  accounts can be invited by email too (migration 36); only addresses of
  current members are rejected. Repeating an invitation for a pending address
  is allowed so its email can be resent.
- Invite links have optional controls (migration 39). `create_group_invite(group,
  max_uses, requires_approval)` sets a join limit (1–10000, none by default) and
  whether new members need approval; the one-argument call still works.
  `use_group_invite(token)` joins (`joined`), queues a request (`pending`), or
  reports an existing membership (`member`); `accept_group_invite(token)` is
  kept for older clients and follows the same rules. Joining locks the link
  row, so concurrent joins cannot pass the limit. A use is counted only when
  someone becomes a new member, directly or when an admin approves them;
  members and waiting requests do not count. A full link stops admitting
  people and taking requests, but waiting requests stay and admins may still
  approve them. New username accounts registered through an approval link wait
  the same way. `group_join_requests` holds waiting requests: admins list them
  with `get_group_join_requests()` and decide with
  `approve_group_join_request()` / `decline_group_join_request()`; requesters
  see theirs with `get_my_group_join_requests()` and may
  `withdraw_group_join_request()`. Becoming a member any other way settles a
  request. `group_members.joined_via_invite_id` records the link each member
  joined through, shown by `get_group_members()` and kept after the link is
  revoked or expires, so a leaked link can be identified.
- Registered people are not added silently (migration 40). `claim_group_invites()`
  only claims an invitation that already existed when the account confirmed its
  address (`created_at <= email_confirmed_at`): the person signed up by
  following it. Any other invitation waits on the dashboard:
  `get_my_group_invitations()` lists them with the inviter's name, and
  `accept_my_group_invitation(group_id)` / `decline_my_group_invitation(group_id)`
  answer them. A trigger broadcasts `membership_changed` on the owner's
  `user:` channel when one appears or goes away.
- Membership pushes (migration 40): a new invitation to a registered account
  and a platform admin's direct addition queue one `membership_push_outbox` row
  per device of that person (`invited` / `added`). The dispatcher delivers them
  with the same lease, revision, backoff, and 404/410 pruning rules as
  competition pushes, via the service-only `claim_membership_push()`,
  `membership_push_claim_active()`, `finish_membership_push()`, and
  `all_membership_push_sent()`. Work that is no longer true (invitation
  answered or withdrawn, membership removed) is retired instead of delivered.
  Resending an invitation email does not notify again.
- Newcomer pushes (migration 44): a trigger on `group_members` queues a
  `competitions_open` push per device when someone joins a group in which a
  competition is still joinable for them (`joinable_competitions()`: entries
  or voting open, phase deadline not passed, not yet taking part). Every way in
  is covered: links, approved requests, accepted or claimed invitations, and
  invited registration; a platform admin taking a group over to manage it is
  not invited. Delivery waits five minutes, so a person who picks a
  role in the app right away is not pinged; the push is retired once nothing is
  left to join or the person leaves the group. A platform admin's direct
  addition sends only `added`, which replaces the pending push and names the
  open competition itself. `claim_membership_push()` now also returns what is
  still joinable at delivery time (count and the soonest competition's id,
  name, and phase), so the text is never stale.
- Platform admins add an existing account to any group directly, as member or
  admin, with `platform_admin_add_group_member()` (migration 36), without
  joining the group themselves. A pending email invitation for that address is
  fulfilled at the same time.
- Invite links can also create accounts (migration 37). `get_invite_preview(token)`
  shows the group's name to anyone holding the token, also before sign-in. The
  server route `/api/invite/[token]/register` creates a confirmed Auth account
  with the service role for a username, then calls the service-role-only
  `register_invited_account()`, which records the username in
  `account_usernames` (unique, lowercase) and joins the group; on failure the
  route deletes the new account. Username accounts sign in with a password at
  the reserved address `<username>@users.openjury.invalid`, which receives no
  mail, can never match a real address, platform admin, or email invitation,
  and is skipped by competition start emails. Platform admins can set a new
  password for these accounts through `/api/account/password`.
- Group admins list members with `get_group_members()`, change roles with
  `set_group_member_role()`, and remove members with `remove_group_member()`.
  Membership-management RPCs keep at least one admin; account deletion is an
  exception so a sole administrator can still erase their account.
- `competition_participants` records each member's `participant` or `audience`
  role, set through `join_competition()`. `save_submission` requires
  participant; `save_ballot` and `get_blind_voting_entries` require audience.
  The legacy `cast_vote` RPC is no longer executable. Existing entry creators
  and voters were backfilled as participants and audience.

None of these tables are directly writable; members read only their own
competition role rows.

## Account management

Migration `35_account_management.sql` adds a platform-admin-only
`get_platform_users(p_offset default 0)` projection, returning 100 accounts per
page with email, metadata name, creation time, last activity and group names/roles.
Last activity is the later of Auth's last sign-in time and a best-effort
`record_my_activity()` heartbeat from a visible signed-in application. It is not
an audit log; accounts without either timestamp show no recorded activity.
The activity table has RLS and no direct client access.

`DELETE /api/account` validates the bearer session and accepts a target `userId`.
Only that user or a configured platform administrator can prepare or delete the
account. `prepare_account_deletion` marks deletion as pending and blocks further
submission uploads, then returns only the target's owned or entry-linked media.
The server removes files through Supabase's Storage API using the server-only
`SUPABASE_SERVICE_ROLE_KEY`; database deletion refuses to proceed while any
target media remains. Failed cleanup can be retried, but uploads stay blocked.

`delete_account` removes Auth data, entries (including published result snapshots),
votes, disqualification records made by or about the account, memberships,
competition roles, invitations sent by or addressed to the account, queued email,
push subscriptions/deliveries, activity and the platform-admin email entry.
Shared groups and competitions remain, with a null group creator where needed.
A group may lose its sole admin; a platform admin can recover it via the existing
`platform_admin_join_group` action. Other entrants' previously published scores
remain snapshots rather than being automatically republished after votes are erased.
External delivered emails, backups and third-party sign-in accounts are outside
this live-service deletion operation. Deployment configuration can re-add an
admin email on a later deploy; remove it from `PLATFORM_ADMIN_EMAILS` for permanent
revocation. Demo account deletion is disabled because demo personas are fixtures.

## Admin competition attendees

Migration `10_competition_attendees.sql` adds the admin-only
`get_admin_competition_attendees(p_competition_id uuid)` RPC for every competition
phase. It includes all current group members, even those with no activity, plus
historical creators and voters from that competition only. Departed participants
have role `former member`; current roles are `admin` or `member`. Audit-only
former admins and participants from other competitions are not included.

Each row contains `user_id` as an internal key, `display_name`, `role`,
`has_submission`, and `has_voted`. Participation flags include disqualified
submissions and any recorded vote, including partial ballots, without exposing
scores or ballot contents. Labels use trimmed metadata `display_name`, then
`full_name`, then `name`, then email, and finally `Participant`; UUIDs are never
used as fallback labels. The admin attendee projection and published creator
labels can both fall back to email; publication keeps its membership checks,
rankings, and ordering unchanged.

Migration `30_admin_participation_progress.sql` adds the admin-only
`get_admin_competition_participation_progress(p_competition_id uuid)` projection.
It reports aggregate join and submission counts plus the number of eligible voters
who have completed every category for every entry they can vote on. It returns no
voter identities, entry references, or ballot scores; ineligible voters and
participants without an entry to score are excluded from the voting denominator.

Migration `42_group_competition_progress.sql` moves that counting into the
internal `competition_participation_counts(p_competition_id)`, callable by no
client role, which the admin projection now uses unchanged. It adds
`get_group_competition_progress(p_group_id uuid)` for any member of the group:
one row of the same five totals per competition in the group, which the group
page's competition cards summarize for the current phase.

Migration `43_my_competition_progress.sql` adds `get_my_competition_progress()`
for the Competitions page, which lists every group at once: the same totals for
every competition in every group the caller belongs to, plus `finished_at`, when
published results came out (the latest `published_at`; if no entry was ranked,
the latest `results_published` event in `competition_push_events`, because
publication clears `results_publish_at`; then the last deadline), so recent
results can be kept apart from older history.

## Implemented group access

Apply `02_group_access.sql` after the initial migration, then
`03_competition_setup.sql`. The latter grants authenticated group members read
access to their competitions and categories; an admin-only RPC creates or edits
draft competitions and replaces their scoring categories atomically. Competition
and category names are trimmed and limited to 100 characters, category names are
unique within a competition, and voting deadlines must follow submission
deadlines when both are set. Category maxima are constrained to 1–5. Draft
updates lock the competition row and are rejected after it leaves the draft
status, so lifecycle transitions must use the same row lock.

Migration `15_competition_details.sql` adds nullable `description` and `rules`,
each limited to 10,000 characters. Both save RPCs trim these fields and store blank
values as null. `save_draft_competition` accepts trailing optional `p_description`
and `p_rules` arguments (default null), saving details and categories atomically;
existing seven-argument calls remain valid and clear those optional fields.
`save_competition_details(p_competition_id, p_name, p_description, p_rules)` lets
current group admins change only the name and those details in any phase under
the same row lock. Categories, event type, deadlines, and lifecycle state are
unchanged. Names remain trimmed and limited to 1–100 characters.

Migration `28_draft_publication_schedule.sql` adds an optional
`p_results_publish_at` argument to `save_draft_competition`. Draft administrators
can set or clear the publication time; non-null times must be in the future. The
schedule is honored after the competition enters review, when the scheduler can
publish completed results.

Migration `45_competition_topics.sql` adds `topic` to competitions: one of
`photography`, `baking`, `music`, `code`, `crafts` or `other` (the default),
enforced by `competitions_topic_check`. It only picks the illustrated banner on
competition cards and pages; no access rule depends on it, and members read it
with the rest of the row. `save_draft_competition` gains a trailing optional
`p_topic`: unknown topics are refused, and null keeps the saved topic. Like the
other setup fields it can only change while the competition is a draft. The
previous thirteen-argument save is kept as `save_draft_competition_scheduled`,
callable by no client role.

Migration `46_seasonal_competition_themes.sql` adds five seasonal themes to the
topic list: `spring`, `summer`, `autumn`, `winter` and `christmas`. The list now
lives in `is_competition_topic(text)`, which the column check and both save
functions use. Because the theme is presentation only, `save_competition_details`
gains a trailing optional `p_topic`, so admins can change the theme after the
competition opens, together with its name, description and rules; null keeps
the saved theme. The previous five-argument details save is kept as
`save_competition_details_photo_limit`, callable by no client role.

Migration `47_hide_draft_competitions.sql` keeps drafts with the group's admins
until submissions open. The competition and category read policies now let
members read only competitions that have left `draft`; group admins still read
all of them. The member-facing projections follow the same rule:
`get_my_groups()` counts drafts in `competition_count` only for admins and adds
`draft_competition_count` (always 0 for members) so an admin's "view as member"
display can leave them out; `get_group_competition_progress` and
`get_my_competition_progress` return draft rows only to admins; and
`join_competition` treats a draft as not found for members, while admins may
still join one. Returning a competition to draft hides it from members again,
and so does the own-role policy on `competition_participants`, which now also
requires the referenced competition to be readable. The member RPCs that take a
competition ID (`get_my_submission`, `get_my_ballot`, `save_submission`,
`save_text_submission` and `save_ballot`) first call the internal
`require_visible_competition`, so a member gets "Competition not found or access
denied" for a draft before any data or feature-specific error; their previous
bodies are kept as `*_unguarded`, callable by no client role. Blind voting,
published results and the storage media checks already refuse drafts with the
same answer as any closed phase.
`get_platform_groups()` is unchanged, so platform administrators still see
every status. Realtime broadcasts carry no row data, only a "something changed"
signal on the group topic, so members refetch and row-level security leaves the
draft out.

Migration `48_my_competition_results.sql` adds `get_my_competition_results()`:
for each published competition in the caller's groups, the best rank of the
caller's own non-disqualified entries. It returns no entry count, because a
deleted account removes its result rows without renumbering the rest. Cards
use it for "You placed 2nd". Disqualified entries and groups the caller has
left return nothing; anonymous callers are refused.

Migration `49_group_default_locale.sql` adds `groups.default_locale` (`'fi'`
by default, `'en'` or `'fi'` only), the group's language for people who have
not chosen their own. Members read it with the group row, which the group page
already loads. The admin-only, row-locked `set_group_default_locale(group, locale)`
changes it like `rename_group` changes the name; members get "Group
administrator access required" and other values "Group language must be en or
fi". `get_invite_preview` and `get_group_invite` gain a trailing
`default_locale` column, so the invite page and its link preview use the
group's language. `claim_competition_start_email` writes competition start
emails in that language; the payload is still frozen at the first claim. Invite
emails read the column in `/api/groups/[groupId]/invite`. In the app a saved
language choice always wins over the group's language (`lib/i18n.tsx`).

Migration `50_platform_users_presence.sql` adds two trailing columns to
`get_platform_users`: `last_sign_in_at` (from `auth.users`) and `last_seen_at`
(the latest `record_my_activity`, which clients call every minute while a page
is visible). `last_active_at` stays the later of the two. The platform users
list shows an account as online when `last_seen_at` is under three minutes old.

Migration `51_platform_groups_locale.sql` adds a trailing `default_locale`
column to `get_platform_groups()`, so the platform groups list can show each
group's language in its details. The other columns, the platform admin check
and the grants are unchanged.

Migration `52_published_ballot_counts_admin_only.sql` keeps the signature of
`get_published_competition_results` but returns `vote_count` only to the
group's admins. Members get null: an entry's ballot count reveals how many
members voted, which only admins may see.

Migration `53_announcement_push_outbox_indexes.sql` adds two indexes to the
announcement push outbox of migration 50, which keeps finished deliveries.
`announcement_push_outbox_subscription_idx` on `subscription_id` serves the
cascade when a push subscription is deleted (expired-endpoint pruning,
`delete_my_push_subscription`), so it no longer scans the delivery history.
`announcement_push_pending_idx` is rebuilt as `(next_attempt_at, id) where
finished_at is null`, the sort key of `claim_announcement_push`: a broadcast
gives every recipient the same `next_attempt_at`, and each claim now reads the
first due row in order instead of sorting the ties. Only indexes change.

Migration `54_running_competition_schedule.sql` keeps deadlines editable once a
competition is running. `transition_competition` clears expired submission and
voting deadlines when an admin reopens submissions, in the same transaction, so
`process_remote_competition_deadlines` no longer moves the competition straight
back to voting. The new admin-only, row-locked `set_competition_deadlines` RPC
changes the deadlines while submissions are open, during voting and in review;
the submission deadline only while submissions are open. A changed deadline
must lie in the future (an unchanged one may have passed), voting must close
after submissions, and while results are scheduled for publication voting must
close before that time. The caller passes the deadlines its form opened with;
if another admin has changed them since, the save is refused. Moving the voting deadline in review lets an admin
reopen voting after its original deadline.

Migration `55_competition_reminders.sql` adds [admin reminders](deployment.md#competition-reminders).
A reminder is a `competition_push_events` row with `kind = 'reminder'`, so its
pushes use the competition push outbox; emails wait in
`competition_reminder_email_outbox`, which stores no addresses.
`competition_reminder_recipients()` decides who still has something to do:

- During submissions: members without a role, and participants without an entry.
- During voting: members without a role, who may still join the audience, and
  voters who have not scored every entry in every category.

The admin who sends it is never included. The claim functions check the same rule again
before each delivery. A phase change retires undelivered reminders, and when the
last device of a recipient turns out to be gone, the reminder becomes an email.
Admins call only `get_competition_reminder_status()` and
`queue_competition_reminder()`; claiming and finishing are service-only.

Migration `56_user_app_mode.sql` records how each account uses OpenJury.
`record_my_activity(p_app default null)` takes whether the page runs as an
installed app (standalone display mode) and stores the latest time of each mode
in `user_activity`; no device details are stored. `get_platform_users` returns
them as trailing `last_app_at` and `last_browser_at` columns. The platform users
list shows an account as using the app until its latest browser use is 30 days
newer than its latest app use (`lib/usage-mode.ts`); its details show both
times. Both are null until the account is next active. Clients fall back to the
call without a mode while the migration is not applied yet.

Migration `57_group_admin_push.sql` adds pushes that keep a group's admins up to
date. Triggers queue them in `group_admin_push_queue`:

| Kind | Queued when | Collected for |
| --- | --- | --- |
| `member` | someone becomes a member, any way in | 2 minutes |
| `join_request` | an approval link is used | sent at once |
| `entry` | an entry is saved for the first time | 2 minutes |
| `vote` | a new score completes a voter's ballot | 2 minutes |
| `voting_closed` | voting moves to review | sent at once |
| `results_withdrawn` | published results go back to review | sent at once |
| `returned_to_draft` | a competition goes back to draft | sent at once |

Opening submissions, opening voting and publishing results already notify every
member through the competition outbox. Edits never notify, and neither the person
who acts nor the person an event is about is told of it.

The queue keeps one row per device, kind and group or competition. `event_count`
counts what has happened since the last delivery, so a burst becomes one
notification, and events during a delivery wait for the next. The service-only
`claim_group_admin_push()` returns totals as of the claim, from
`competition_participation_counts()`. It drops news that is no longer true or
wanted: the recipient is no longer an admin or has opted out, the last join
request was answered, or the competition has left the phase. Every status change
also retires the competition's earlier news, including active leases. Leases, backoff and
404/410 pruning work as for competition pushes.

Admins opt out per group with `set_my_group_admin_push(group, enabled)`, stored in
`group_admin_push_opt_outs`; `get_my_group_admin_push(group)` reads it. The default
is on. The table is separate because changes to `group_members` are broadcast to
the whole group.

Migration `58_competition_details_schedule.sql` adds the admin-only
`save_competition_details_and_schedule` RPC, which saves a running competition's
details, deadlines and results publication time in one transaction. The rules of
migration 54 apply, with two additions: the publication time can be set or
removed while submissions or voting are open, and the submission deadline can
be removed (not moved) after submissions close. The caller passes all three
times its form opened with. `set_competition_deadlines` stays for pages opened
before the release and leaves the publication time alone. Both use
`set_competition_schedule`, which the form calls directly when only the times
changed, so untouched details cannot overwrite another admin's change. A
publication time needs a voting deadline before it while submissions or voting
are open.

Migration `59_vote_only_competitions.sql` adds a third submission format,
`vote_only`: an admin supplies one picture and 2 to 50 options, nobody submits,
and every group member votes.

- An option is an entry whose `creator_id` is null, numbered in the order the
  admin listed them. Results rank entries, so options reuse the existing results
  and publication. `save_vote_only_draft` writes the draft and its options;
  `set_competition_vote_image` attaches the picture (`competitions.vote_image_key`)
  and returns the key it replaced, for the client to delete.
- The competition goes from draft straight to voting, which needs a picture. It
  can return to draft only until someone votes, and not once opening emails were
  queued, as in the other formats. Publishing needs at least one vote.
- `get_vote_options` returns the options and the caller's own choices;
  `save_favourites` replaces the caller's vote with their favourites, best first:
  three, or one fewer than there are options when there are fewer than four.
  Voting adds the member to the audience, so no role is chosen first.
- A first choice is worth 3 points, a second 2 and a third 1. The published score
  is the option's share of all points, in percent; ties share a rank. How many
  picked each option stays admin-only; as in other formats, members see how many have voted.
- The picture is stored under `<competition>/vote-image/`. It belongs to the
  competition, so it survives the deletion of the account that uploaded it.

Migration `09_group_management.sql` adds `rename_group` and `delete_group` RPCs.
Only group admins may rename or remove a group, and names are trimmed and limited
to 1–100 characters. Removing a group deletes its group-owned data, but is
blocked when disqualification audit records exist so the audit trail is retained.

Migration `16_competition_deletion.sql` adds the admin-only,
row-locked `delete_competition` RPC. Competition deletion cascades to its
database-owned data and is blocked when disqualification audit records exist.
Group admins can remove a competition from its group's competition list; the
existing group settings also let admins remove an entire group.

Migration `60_deleted_competition_media.sql` adds the service-role-only
`get_deleted_competition_media`, which lists private files whose competition no
longer exists, whether it was removed alone or with its group. The scheduled
dispatcher (`POST /api/push/dispatch`) removes them through the Storage API,
normally within a minute or two, and retries failures on its next run. The first
runs also remove files left by earlier deletions. Without the dispatcher the
files stay in Storage, private and unreadable to users.

Migration `04_secure_submissions.sql` allows authenticated participants to create
and edit one submission per competition. Photo entries use `save_submission`;
text entries use `save_text_submission` with a 10,000-character limit. Both lock
the competition before validating its submission phase and deadline; direct entry
and vote reads/writes remain revoked. `get_my_submission`,
`get_admin_submissions`, and `get_blind_voting_entries` return distinct owner,
admin, and blind-voting projections. Private images are stored in the
`competition-submissions` bucket under random UUID filenames; uploads are
limited to JPEG/PNG/WebP/HEIC/HEIF and 10 MiB, and Storage authorization checks
ownership and phase. Clients download via authenticated requests rather than
public or signed URLs, and media removal is followed by Storage cleanup.

Migration `05_transactional_lifecycle.sql` adds admin-only lifecycle transitions,
voting, stable entry numbering, and service-role-only remote deadline processing.
Migration `06_secure_ballots.sql` adds atomic category ballots and a private
own-ballot projection, excludes the voter's own entry, and applies the same
self-voting prohibition to the single-score `cast_vote` RPC. Migration
`07_admin_review_and_publication.sql` adds admin-only preliminary results,
reasoned disqualification with audit retention, and atomic publication.
`11_review_enhancements.sql` adds category winner snapshots, reversible and
configurable moderation, the editable publication schedule, and a service-role
scheduled publisher. Migration `25_prevent_self_voting.sql` independently
enforces the self-voting prohibition on vote inserts and updates.

The `02_group_access.sql` migration grants authenticated
users membership-scoped group reads and reads of their own membership rows,
without recursive policies. The `create_group(group_name)` RPC validates and
trims a 1–100 character name, takes the creator from `auth.uid()`, and returns
the new UUID after atomically creating the group and its admin membership.
Direct client writes to groups and memberships are not allowed. Group email
invites and membership management use admin-authorized RPCs; competition
attendees are visible only through the admin RPC. Entry and vote access remain
deny-by-default.

On a disposable Supabase database with all migrations applied, run:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/group_access.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/group_management.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/group_email_invites.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/group_overview.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/my_overview.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/competition_deletion.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/competition_setup.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/secure_submissions.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/text_submissions.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/transactional_lifecycle.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/competition_start_notifications.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/admin_review_and_publication.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/competition_attendees.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/realtime_notifications.sql
```

CI runs every file in `supabase/tests/` against the migrated PGlite database
(`tests/unit/sql-scripts-database.spec.ts`); locally,
`npx playwright test -c playwright.unit.config.ts sql-scripts` does the same.

Use an owner connection (not an API client). The test creates fixed-ID users
and test data inside a transaction and rolls everything back; do not run it
against a production database. The competition setup test covers optional detail
creation/clearing, length limits, authorization/revocation, and metadata-only
edits across every phase without changing scoring or lifecycle fields.
The text-submission test covers format selection, participant saves, owner/admin
and anonymous-voting projections, photo-upload rejection, and content removal.
The lifecycle test covers role authorization,
legal transitions, ballot creation and revision, self-voting and membership
denial, stable numbering, and idempotent remote deadline processing. The
start-notification test covers opt-in recipient snapshots, both default-skip
paths, admin-only retries and pending-status recovery, private outbox permissions, immutable payloads,
exclusive claims, token-guarded acknowledgements, and expired provider retention.
The mocked-upstream route tests live in `tests/competition-start-api.spec.ts` and
use the existing Playwright runner without requiring real Supabase/SMTP credentials.
The
review/publication test covers admin-only access, complete-ballot aggregation,
category winners, ties, minimum votes, schedule replacement/cancellation, moderation
outcomes and reinstatement, retained audit data, and atomic publication.
The attendee test covers admin-only authorization, tenant isolation, inactive and
departed participants, name fallbacks, email-free published labels, aggregate
completion counts, revoked membership, and continued denial of direct sensitive-table
access.
The realtime test verifies per-group and per-user channel authorization,
membership revocation, rejection of forged broadcasts, and that sensitive row
data remains excluded from Realtime.
