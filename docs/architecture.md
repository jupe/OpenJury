# Project architecture

[Project overview](../README.md) · [Local development](development.md) · [Database](database.md) · [Security](security.md)

## Project structure

Paths are relative to the repository root.

```text
app/
  layout.tsx                    Root document and shared layout
  globals.css                   Tailwind import and base styles
  page.tsx                      / — landing and magic-link sign-in; signed in, Home
  competitions/page.tsx         /competitions — every competition across your groups
  dashboard/page.tsx            /dashboard — list and create groups
  group/[id]/page.tsx            /group/[id] — authorized group details
  invite/[token]/page.tsx       /invite/[token] — join a group from an invite link
  competition/[id]/page.tsx      /competition/[id] — submissions and voting
  competition/[id]/admin/page.tsx
                                /competition/[id]/admin — review and publishing
components/
  Layout.tsx                    Shared header and page container
  ConnectionStatus.tsx          Header connection dot and offline banner
  MobileNavigation.tsx          Phone tab bar and desktop header section links
  CompetitionCard.tsx           Competition card shared by Home, Competitions and groups
  Card.tsx                      Content section
  Button.tsx                    Styled native button
  AuthBoundary.tsx              Browser session gate, sign-in, and sign-out
  Groups.tsx                    Authorized group queries and creation form
  EntryWorkspace.tsx            Member submission, blind media, admin review
  Membership.tsx                Invites, group members, platform admin, competition roles
lib/
  navigation.ts                 Main sections and which paths belong to each
  supabase.ts                   Lazy Supabase client
  connection.ts                 Whether the backend answers, for ConnectionStatus
supabase/
  migrations/01_initial_schema.sql
  migrations/02_group_access.sql
  migrations/03_competition_setup.sql
  migrations/04_secure_submissions.sql
  migrations/05_transactional_lifecycle.sql
  tests/group_access.sql        Rollback-only database access assertions
.env.example                    Public client configuration template
```

The landing, dashboard, group, competition, and admin routes render public shells
with client-side session gates. Authenticated clients fetch membership-authorized
groups directly from Supabase, or create a group through an atomic database RPC.
No private server-rendered data is exposed. Without configuration, each route
shows fictional, read-only sample content with links across the demo views; no
groups, submissions, or votes are queried or saved.

## What's new

`lib/whats-new.json` is the curated, bilingual source for `/whats-new`. It is
part of the tested app image, not a list of commits or GitHub releases. Entries
have stable IDs, dates, English and Finnish titles/bodies, and an explicit
`notify` flag. Most entries should be read in the app without a push.
The account menu links to the page, and a dot on the menu button and the link
shows unread entries. Signed-out visitors get the link in the header. Opening the
page marks its entries read on this browser/device; read state is not synced
between accounts or devices and works in memory if browser storage is blocked.
The page is public and also available in the demo. Content must therefore never
include private information or security exploit details.

The secret-authenticated `POST /api/announcements/publish` endpoint accepts no
content from the request: only the manifest bundled in the running image can be
published. It requires the existing `WEB_PUSH_DISPATCH_SECRET` as a bearer token
and service-role backend configuration; hosted Supabase must first receive
migration `50_app_announcements.sql`. **Automatic production publication is not
yet wired into the deployment workflow.** Call this endpoint only in production
after smoke tests succeed, never in staging or previews.
The first publication of each ID records it transactionally and, only when
`notify` is true, queues pushes for devices subscribed at that moment.
Redeployments, rollbacks, text edits, and later changes to `notify` do not
requeue that ID. New subscribers receive no historic pushes.

The existing minute-based push dispatcher drains this durable outbox after
competition and membership notifications, using the same delivery budget,
leases, backoff, refreshed-subscription checks and expired-endpoint pruning.
Push text uses the device's language and opens `/whats-new`. Stable notification
tags collapse provider retries; delivery is at-least-once, so a crash after
provider acceptance can repeat a push. If publication fails, retry the endpoint
safely; delivery retries do not require another deployment.

## Connection status

The header shows a dot on every page: green when the backend answers, amber
while connecting or reconnecting, red when it cannot be reached, and grey with
"Demo" when the app runs on the in-browser demo database. `lib/connection.ts`
decides from traffic the app sends anyway: the Supabase client's `fetch` and
realtime heartbeats report each outcome. Any response, including an error
status, counts as connected; a network failure, a gateway error (502/503/504)
or a heartbeat timeout counts against it. Two failures in a row, or the
browser reporting no network, mean offline. While not connected, the monitor
probes `<SUPABASE_URL>/auth/v1/health` after 5, 10, 30 and then every 60
seconds, only while the page is visible; nothing is polled while connected.
A page with no backend traffic within 3 seconds settles its state with one probe.

When offline, a banner under the header says changes will not be saved and
offers "Try now"; for a lost server it waits 3 seconds so blips stay quiet,
and for a lost network it appears at once. When the server answers again, a
short "Connected again" message is announced and pages using
`useRealtimeUpdates` reload their data. `/api/health` is unchanged: it reports
only that the Next.js server answers.

## Navigation

The app has three main sections, defined once in `lib/navigation.ts`:

| Section | Path | Shows |
| --- | --- | --- |
| Home | `/` | Personal totals and up to three competitions waiting for you |
| Competitions | `/competitions`, `/competition/*` | Every competition in your groups: waiting for you, open now, being prepared (group admins only), and results from the last 14 days, with older ones behind **Show history** |
| Groups | `/dashboard`, `/group/*` | Your groups, invitations, and each group's page |

Phones show the sections as a bottom tab bar, plus a fourth **Profile** tab.
Wider screens show them as links in the header and reach Profile through the
account menu. The account menu also holds What's new and an About dialog with a
link to the project on GitHub; signed-out visitors get both in the header, where
the account menu would be. A page highlights
the section its path belongs to, so a
competition opened from a group page still highlights Competitions; its
breadcrumb (Groups › group › competition) leads back to the group. New
competitions are created from their group's page.

Group admins see the group page as three tabs: **Competitions** (first, and the
default), **Members**, and **Settings**. `?tab=members` and `?tab=settings` open
the others. A badge on Members counts join requests waiting for an answer.
Members see the competitions without tabs.

## Roles

| Role | Who | Can |
| --- | --- | --- |
| Platform admin | Emails in the deployment's `PLATFORM_ADMIN_EMAILS` | See every group on the dashboard and become an admin of any of them (**Manage as admin**), after which they have all group admin rights |
| Group admin | The group's creator, and members other admins promote | Rename or remove the group, invite and remove members, promote or demote admins (a group always keeps at least one), and create and run competitions |
| Member | Anyone who joined through an invite link or an email invite, or whom a platform admin added | See the group's competitions and choose a role in each |
| Participant | A member who joined a competition as participant | Submit and edit their own entry; vote on other entries only if enabled for the competition |
| Audience | A member who joined a competition as audience | Vote on anonymous entries; never submit |

Platform admins can switch to **View as member** in the Platform
administration menu to see the app as members do: platform and group admin
tools disappear at once, and **Back to admin view** in the same menu restores
them. It changes only what the interface offers; see
[security](security.md).

Members choose participant or audience on the competition page and can switch
until voting starts, except that submitting an entry makes the choice final.
Newcomers may still join the audience during voting. Email invitations send a
notification through the app server's configured SMTP server, then wait
until someone signs in with that confirmed address. Failed delivery is reported
and pending invitations can be resent. Demo invitations send no email. The
database enforces every rule; the UI only hides what a role cannot use.

Competition and admin routes require an authenticated session for real private
content. Members can submit and edit entries while the submission phase is open;
voting shows an anonymous projection. Admin submission review is authorized by
the database. When Supabase is not configured, `/dashboard`, `/group/demo`,
`/competition/demo`, and `/competition/demo/admin` show linked, read-only demo
views with fictional data. Demo interactions are disabled and never reach
Supabase.

Group admins can expand **Invite people** in the group page's Members tab to create invite
links and show a QR code for each link. Scanning opens the same `/invite/[token]`
sign-in and joining flow as the copied link. QR codes are generated locally in
the browser; invite tokens are not sent to an external QR service. Revoking a
link also invalidates its QR code for people who have not joined yet. Links
expire after seven days, and **Share link** opens the phone's share sheet (or
WhatsApp on desktop) to post one in a group chat.

When creating a link, admins can set a join limit and choose whether new
members join right away or after an admin approves them. Each link shows how
often it has been used ("3 of 10 used"). Waiting requests appear in the Members
card with approve and decline buttons; requesters see "waiting for approval" on
the invite page and on their dashboard, where they can withdraw the request.
Each member shows which link they joined through, also after it is revoked.

Someone without an account who opens an invite link can create one right on the
invite page with their name, a username, and a password; no email is needed.
They are signed in and land in the group. Later they sign in with **Sign in with
username**, change their password in Profile, and a platform admin can set a new
one from the Users page if they forget it. The usual email and social sign-in
stay available below the form for people who already have an account.

People who already have an account are never added to a group silently. An
email invitation to their address shows up on the dashboard under
**Invitations**, naming who sent it, with **Accept** and **Decline**; someone
who signs up by following the invitation email still joins straight away. A
new invitation, or a platform admin adding them directly, also sends a push
notification to devices where they turned notifications on.
