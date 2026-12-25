# Security boundary and next steps

[Project overview](../README.md) · [Database](database.md) · [Deployment isolation](deployment.md#prepare-self-hosted-infrastructure)

**Row Level Security is enabled on all six tables.** After migration
`02_group_access.sql`, authenticated users can read only their own membership
rows and the groups those memberships grant access to. Anonymous clients have
no group access. Group creation uses the `create_group` RPC, which creates the
group and its initial admin membership in one transaction. Its security-definer
function has an empty search path, explicitly checks `auth.uid()`, and is
executable only by authenticated clients. Direct group and membership writes
are revoked; users cannot join arbitrary groups or promote themselves. Migration
`09_group_management.sql` adds admin-only rename and removal RPCs; removal
cascades through group-owned data, but groups with disqualification audit records
cannot be removed so those records remain intact.

Account erasure (migration 35) is an explicit exception to audit retention:
owners and platform administrators may remove records made by or about that
account. The bearer-authenticated `/api/account` endpoint authorizes through
caller-scoped RPCs before using server-only credentials to remove submission
files via Storage. Uploads are blocked once deletion is prepared, and final
database erasure fails while private files remain. Unauthorized callers cannot
list target media, delete another account, or read platform-wide identities and
activity. Shared groups survive erasure; platform admins can recover groups left
without an admin. See [account management](database.md#account-management).

Platform administration has its own header menu, visible only after
`is_platform_admin()` succeeds. Its group and user lists live separately at
`/platform/groups` and `/platform/users`, not on the personal groups dashboard.
Both views deny access before mounting or requesting their lists when the check
fails, including direct navigation. Group administrators do not gain platform
access. The existing platform RPCs enforce authorization in PostgreSQL; the
browser menu and route gates do not replace those checks.

**View as member** (`lib/view-mode.ts`) is a display preference for platform
admins, chosen from the same menu and kept in `localStorage` until switched
back. While it is on, the interface hides platform and group admin tools and
the admin pages show what members see. It is not a security boundary: the
account keeps every permission on the server, the setting has no effect for
accounts that `is_platform_admin()` does not confirm, and anything done in
member view, such as joining a competition, submitting, or voting, really
happens under that account.

Migration `03_competition_setup.sql` grants authenticated group members read
access to their competitions and categories. Competition creation and draft
updates are restricted to group admins through a security-definer RPC; direct
table writes remain revoked. The RPC validates deadline ordering and 1–5
category maxima, and locks the competition row before allowing a draft edit.
Migration `15_competition_details.sql` adds optional description/rules to atomic
draft saves and the metadata-only `save_competition_details` RPC for every phase.
Both are authenticated-only security-definer functions with empty search paths
and current group-admin checks. Metadata edits lock the competition and update
only name, description, and rules; they cannot alter categories, deadlines, or
status. Names are trimmed to 1–100 characters; optional details are trimmed,
blank-to-null, and limited to 10,000 characters each, also enforced by table checks.
Migration `04_secure_submissions.sql` keeps direct entry and vote table access
revoked. Authenticated members create or edit only their own entry through an
RPC that locks the competition row and enforces submission phase and deadline.
Separate RPC projections expose identity and title only to group admins; the
blind-voting projection contains only anonymous entry numbers and opaque media
keys. Migration `25_prevent_self_voting.sql` rejects vote inserts or updates
where the voter created the entry. Entry and vote tables are excluded from the
Realtime publication.
Migration `05_transactional_lifecycle.sql` adds admin-only, row-locked adjacent
phase transitions and persistent shuffled entry numbers. Its vote RPC uses the
same competition lock as submissions and transitions, checks membership,
category ownership, phase, deadline, and score limits, and permits members to
update their own existing vote. Remote deadlines are processed by a
security-definer function executable by `service_role` only; invoke it from a
trusted scheduled process. Its status checks and row locks make repeated or
concurrent processing safe.
Migration `28_reopen_competition_phases.sql` keeps those admin and row-lock
requirements for backward transitions. It blocks reopening submissions after
votes exist and invalidates published snapshots before returning a competition
to review.
Migration `21_competition_start_notifications.sql` adds opt-in
`start_competition(id, notify default false)` without changing the existing
two-argument transition RPC. It checks current admin membership and locks the
competition before atomically opening submissions and snapshotting recipients
whose Auth email is verified.
The email outbox has RLS enabled, no client/table grants, no broadcasts, and
unique competition/user rows. Only service-role claim/acknowledgement RPCs expose
addresses to the trusted server. Retrying requires the same starting admin and
an existing outbox; it never snapshots new members. The bearer-authenticated
`get_my_pending_competition_start_emails(id)` RPC exposes only a boolean to
current admins, true only for the original starter's unsent rows. Members and
outsiders are denied; other admins see false.
The bearer-authenticated start endpoint validates server configuration before
starting, returns no email
addresses, and uses plain-text SMTP messages linked to a configured trusted
origin rather than request headers. Keep the service-role key and SMTP
credentials server-only; see [delivery recovery limitations](deployment.md#optional-competition-start-emails).
Migration `06_secure_ballots.sql` exposes complete category ballots only through
a row-locked RPC and an own-ballot-only projection. PostgreSQL rejects self-votes,
checks every category and score, excludes each voter's own entry from the blind
projection, and permits revisions only before the voting deadline. Members have
no RPC to read other ballots or preliminary results.
Migration `17_participant_voting.sql` allows participants to use the blind
projection and save ballots only when the competition's default-disabled
`allow_participant_voting` setting is enabled. Only group admins can change it,
through the row-locked draft-save RPC before submissions open. Membership,
deadline, full-ballot validation, and self-vote protections remain enforced.
Migration `26_own_entry_voting_gallery.sql` separately permits an entry's owner
to read only that entry's linked media during open voting; it does not make the
entry visible to other voters or expose any scoring controls.
Migration `19_group_overview.sql` adds a security-definer `get_my_groups()`
projection limited to the caller's memberships. It returns counts and the
caller's own role only; member identities remain admin-only through
`get_group_members`.
Migration `23_my_overview.sql` adds a security-definer `get_my_overview()` that
returns aggregate counts about the caller's own groups, entries, ballots, and
published placements only; it reveals no other user's results, ballots, or identity.
`get_my_competition_actions()` returns only competition IDs and the caller's own
next step; it never exposes entries, scores, or other members.
Migration `20_member_display_names.sql` adds metadata names to that same
admin-only projection without granting any account writes. The account-menu
form uses Supabase Auth's authenticated `updateUser` API, which updates only
the token owner's metadata, never another member's account. Group admins
cannot define names for others through OpenJury. Names are untrusted display
text, never authorization data; they do not appear in blind-voting projections.
Migration `07_admin_review_and_publication.sql` makes preliminary results and
disqualification available only to group admins during review. The disqualification
RPC records a reason/admin/timestamp event and does not delete the entry or its
votes. Direct reads of audit and published snapshot tables are
revoked. A row-locked publication RPC validates complete ballots and the minimum
vote count, snapshots rankings, and marks results `results_published` atomically. The
published-results RPC reveals entry titles and internal creator IDs only to group members
after completion; the lifecycle RPC cannot bypass publication.
Migration `10_competition_attendees.sql` adds an admin-only attendee RPC with an
empty security-definer search path and authenticated-only execution. It checks
`auth.uid()` against current admin membership, includes all current group members
and only this competition's historical creators/voters, and excludes audit-only
departed admins. It returns names, current/former roles, and submission/voting
participation flags, never scores or ballot contents. Trimmed metadata names
fall back to email in this admin projection, then to `Participant`, never to
UUIDs. Published-results RPCs use the same name priority and fall back to a
trimmed email before `Participant`, so group members can identify creators
without profile names.
Migration `30_admin_participation_progress.sql` adds an authenticated,
admin-authorized projection of joined/submitted and complete-ballot totals only.
It does not return individual ballot completion, voter identities, entries, or
scores, and counts only currently joined, eligible voters who have entries and
categories to score.
Migration `42_group_competition_progress.sql` shows the same five totals to every
group member, per competition, through `get_group_competition_progress()`, which
refuses non-members. Members could already see how many entries and voters there
are once results are published; now they also see joined, submitted and
complete-ballot totals while a competition runs. No identities are returned, so
who has or has not submitted or voted stays visible to admins only.
Migration `43_my_competition_progress.sql` returns the same totals for all of the
caller's groups at once, and only for groups the caller belongs to.
Migration `11_review_enhancements.sql` adds admin-only category review projections,
disqualification dispositions, audited reinstatement, and an admin-editable
publication schedule. Content removal clears the entry's title and media references,
then authorizes the admin to delete those private Storage objects during review;
the entry, votes, and audit remain for accountability. Scheduled publication is
service-role-only and uses the same locked atomic publication function as manual
publication. Category and overall snapshots remain inaccessible until publication.
Direct profile, entry, vote, audit, and result-table access is not granted.
The browser session gates protect the UI experience, not the database: all
private reads and writes must remain authorized by PostgreSQL. Pages are public
shells and do not render private data on the server.

Migration `08_realtime_notifications.sql` sends private, payload-minimal
notifications on group and per-user topics. Realtime message reads are
authorized against current group membership; a per-user membership notification
lets a revoked member refetch and lose access without exposing membership
details. Triggers notify after changes to user-visible data, but broadcast only
a fixed version marker. Entries, votes, audit events, and result rows are not
added to the Realtime publication. Clients refetch their existing RLS/RPC
projections on notifications, reconnection, network recovery, tab visibility,
and local deadlines; token refresh/sign-out remains managed by Supabase Auth.

Membership pushes (migrations 40 and 44) go only to the devices of the person
concerned. A newcomer's push names the group and at most one competition the
newcomer can already see as a member; it never includes entries, other members,
or progress. `joinable_competitions()` and the queueing trigger are callable by no
client role, and the queue itself is readable only through the service-role
claim RPC. Notification links are limited by the service worker to in-app paths
(`/competition/<uuid>`, `/group/<uuid>`, `/competitions`, `/dashboard`).

Reminders (migration 55) show the admin only how many people they reach by push,
by email, or not at all, never who or at which address. The email address is read
when the service-role claim runs, and is not logged.

Group admin pushes (migration 57) name only the group or competition and carry
totals the admin already sees in the app, never a person, an entry or a score.
The admin role and the opt-out are checked again just before each delivery. The
queue is readable by no client role, and admins can change only their own setting.

A trusted scheduled service must invoke
`process_scheduled_competition_publications()` periodically using the service-role
credential; never expose that credential to the browser.

Remaining security work:

1. Implement invitations and authorized membership management, including admin
   authorization. An initial admin role alone does not grant competition access.

The `competition-submissions` Storage bucket is private, limits uploads to
JPEG/PNG/WebP/HEIC/HEIF images up to 10 MiB, and uses random UUID filenames
without user identifiers or original filenames. Storage policies bind each
object to its entry owner and competition phase. The UI downloads protected
objects through the authenticated Storage client into temporary in-memory Blob
URLs; it does not create public or signed media URLs. Removed media and failed
uploads are deleted through Storage, and failed cleanup can be retried.
The files of a deleted competition or group are removed by the scheduled
dispatcher; only the service role can list them (migration 60).
Migration `22_submission_upload_preflight.sql` authorizes upload preflight by
entry ownership, competition phase/deadline, random filename, and upload quota,
without requiring completed object metadata. Storage's bucket limits still
enforce file size and MIME types; `save_submission` still validates the actual
stored size, MIME/extension match, and ownership before attaching any media.
Participants can remove already-submitted images while submissions are open:
remove the image and save the submission to persist the removal and delete the
unreferenced Storage object. Referenced images cannot be deleted directly.
The picture of a vote-only competition (migration 59) can be written only by the
group's admins and only while the competition is a draft. Members can read it
once voting opens.

Run `supabase/tests/group_access.sql`,
`supabase/tests/group_management.sql`,
`supabase/tests/group_email_invites.sql`,
`supabase/tests/competition_setup.sql`,
`supabase/tests/secure_submissions.sql`,
`supabase/tests/submission_upload_preflight.sql`,
`supabase/tests/transactional_lifecycle.sql`,
`supabase/tests/admin_review_and_publication.sql`,
`supabase/tests/competition_attendees.sql`,
`supabase/tests/participant_voting.sql`, and
`supabase/tests/realtime_notifications.sql` as the database owner on a
disposable Supabase database after applying all migrations. The assertions cover tenant
isolation, admin-only draft setup, deadline and score constraints, frozen
criteria after submission opens, submission ownership and deadline enforcement,
media validation, separate admin/blind projections, and continued denial of
direct entry and vote access, lifecycle authorization, vote limits, stable entry
numbers, ballot revisions and self-vote protection, and idempotent deadline
processing. The lifecycle test also guards the shared row locks and skip-locked
deadline worker used to serialize concurrent operations. The realtime test covers private topic membership, tenant isolation,
revocation, message-forgery denial, safe payloads, and publication exclusions.
The admin review/publication test covers role-gated preliminary
results, disqualification audit retention, ballot aggregation/ties/minimums, and
post-publication identity access. The attendee test covers inactive/current and
historical participants, role/label fallbacks, email-free published labels,
anonymous/member/other-tenant denial, membership revocation, and denied direct
sensitive-table access. Fixtures roll back.

Operational safeguards are covered alongside the procedures they protect:
[public client configuration](development.md#2-configure-supabase),
[merge protection](ci-cd.md#enable-merge-protection-first),
[automation permissions](automation.md), [deployment isolation](deployment.md),
and [Proxmox trust boundaries](proxmox.md#prerequisites-and-trust-boundaries).
