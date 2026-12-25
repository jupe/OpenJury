# Deployment and operations

[Project overview](../README.md) · [CI/CD](ci-cd.md) · [Automation](automation.md) · [Proxmox VM setup](proxmox.md) · [Security](security.md)

Run commands from the repository root; file paths below are relative to that
root unless explicitly stated otherwise.

## Docker and runtime configuration

```sh
docker build -t openjury:local .
docker run --rm -p 3000:3000 openjury:local
```

The image runs as non-root and includes `/api/health`. `.env` files and build
credentials are excluded from the Docker context. Configure **runtime**
`SUPABASE_URL` and `SUPABASE_ANON_KEY` when starting a persistent deployment.
Only public client values and authentication feature flags are served by `/runtime-config.js`, with caching
disabled. Never expose a service-role key in public configuration. This allows staging and production
to use different Supabase projects without rebuilding the image. The original
`NEXT_PUBLIC_*` variables remain available for local development.

The frontend uses browser sessions and group data in Supabase. **Each dev
preview gets its own disposable Supabase backend** (`deploy/compose.supabase.yml`:
Postgres, Auth, PostgREST, Realtime, and Storage) with secrets generated per
deployment. The PR's own `supabase/migrations` are applied to it, and its API is
served on the preview host under `/auth/v1`, `/rest/v1`, `/realtime/v1`, and
`/storage/v1`. Every revision starts empty, and closing the PR deletes the
database and storage volumes. It needs about 0.5 GB RAM per preview. Magic-link
emails go to the dev VM's shared Mailpit (`http://mail.<DEV_BASE_DOMAIN>`).
Disposable previews seed a password account by default so admins can sign in
without opening email: `admin@openjury.test` / `openjury-preview`. Set
`PREVIEW_ADMIN_EMAIL` or the `PREVIEW_ADMIN_PASSWORD` secret to override those
defaults. These shared default credentials are only for disposable previews;
staging and production never enable password sign-in or seed this account. Never
point dev at staging or production. Persistent Supabase projects, backups, and
schema migrations are managed separately; this frontend deployment does not
reset or migrate them, unless an environment opts into the
[self-hosted stack](proxmox.md#quick-start-lan-staging-and-production-vms).
Preserve deny-by-default access for competition data.

### Optional Google, Facebook, and GitHub login

Social login is disabled by default. Set any combination of
`AUTH_GOOGLE_ENABLED=true`, `AUTH_FACEBOOK_ENABLED=true`, and
`AUTH_GITHUB_ENABLED=true` at runtime. Only the literal `true` enables a provider.
Leaving all three unset or `false` preserves email-only sign-in. The same image
can enable different providers in different deployments without rebuilding.

For **hosted Supabase**, enable each selected provider in Authentication →
Providers and enter its client ID and secret there. Enable **manual identity
linking** in the project's Auth settings. Disable unused providers in Supabase
too: frontend flags control the UI, not access to Supabase's public Auth API.

For **self-hosted Supabase**, `deploy/compose.supabase.yml` uses the same flags
to enable the Auth providers and enables authenticated manual linking. Set
`AUTH_GOOGLE_CLIENT_ID` / `AUTH_GOOGLE_SECRET`,
`AUTH_FACEBOOK_CLIENT_ID` / `AUTH_FACEBOOK_SECRET`, and/or
`AUTH_GITHUB_CLIENT_ID` / `AUTH_GITHUB_SECRET` for enabled providers. Credentials
go only to the Auth container, never the frontend container or runtime script.
For automated staging/production deployments, use GitHub Environment **variables**
for the flags/client IDs and **secrets** for the three `AUTH_*_SECRET` values.
When running Compose directly, provide these values in its environment or a
private env file; Next.js `.env.local` is not automatically read by Compose.
Do not configure real OAuth credentials in untrusted PR previews.

Create a Google OAuth web client, a Meta/Facebook Login app, and/or a GitHub
OAuth App. Register the **Supabase Auth callback**, not the frontend page, as
the provider's authorized redirect URI: `https://<project>.supabase.co/auth/v1/callback`
for hosted Supabase, or `https://<app-host>/auth/v1/callback` for this self-hosted
stack. Configure the app's trusted domain/origin in each provider console as
required, and grant email access (including GitHub's private email permission).
Facebook apps need the appropriate live mode/access for users beyond app testers.
Keep email required; do not enable anonymous/email-optional provider accounts.

In Supabase Auth, set Site URL to the app origin and allow the exact frontend
redirects `https://<app-host>/dashboard` and `https://<app-host>/profile` (also
their localhost equivalents when developing). The first is for login, the second
for linking. Self-hosted Compose configures both automatically.

**One account across providers:** Supabase automatically links identities with
the same verified email to the existing Auth user. OpenJury keeps using that
user's UUID for groups, entries, and votes; it does not create a separate social
account table or match accounts using browser-supplied metadata.
Keep email autoconfirm disabled and these providers in Supabase's default
account-linking domain. If provider emails differ, sign in to the **existing**
OpenJury account first, then use **Profile → Linked sign-in services → Link**
before signing out. This proves control of both identities and attaches the new
service to the same user even with a different email.
No system can safely infer that unrelated email addresses belong to one person;
independent first sign-ins with different emails can still create separate
accounts. An identity already attached to another user must fail linking, not
silently merge their private data. Existing duplicate accounts are not merged.

After configuring a deployment, verify with real provider test accounts:
1. Sign in by email, note the Auth user UUID, then log out and sign in with each
   enabled provider sharing that verified email. Confirm the UUID, memberships,
   and submissions remain unchanged and only one Auth user exists.
2. While signed in, link a provider with a different email from Profile. Confirm
   the UUID is unchanged and later sign-in with that provider returns the same user.
3. Confirm cancellation and already-linked-to-another-user errors are displayed,
   and disabled providers reject direct Auth API login as well as disappearing
   from the UI. Browser regression tests mock Auth; they cannot validate provider
   credentials or Supabase's server-side linking policy.

## Supplemental Vercel hosting

Vercel is an optional additional frontend host; it does not replace the existing
Docker image promotion or self-hosted deployment workflows.

Import this repository into Vercel with the Next.js preset. Use the repository
root and the existing `npm run build` command. Ensure the Vercel build/runtime
supports the Node.js and npm versions required by `package.json`; if it does
not, retain Docker hosting until supported rather than silently changing the
project's toolchain.

Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` for each trusted Vercel environment.
These are public client values delivered through the uncached
`/runtime-config.js` endpoint; keep any optional service-role key server-only. Apply database
migrations separately and configure Supabase Auth Site URL and exact
`https://<host>/dashboard` redirect allowlist entries for each trusted domain.
See [local development](development.md#2-configure-supabase).

Keep untrusted previews unconfigured, or give each an isolated disposable
Supabase backend. Do not share production data or production Auth redirect
permissions with PR previews. Vercel deployments build independently and do
not inherit Docker's tested-image promotion guarantee; protect production
deployment with the repository's CI checks and Vercel deployment controls.

## Prepare self-hosted infrastructure

### App email over SMTP

The app server sends group invitations and optional competition-start notices
over SMTP, using the same `SMTP_*` settings as Supabase Auth's sign-in links, so
one mail account serves both. Set `SMTP_HOST`, `SMTP_PORT` (default `587`, which
requires STARTTLS; `465` uses implicit TLS), `SMTP_USER` and `SMTP_PASS` (both or
neither), `SMTP_ADMIN_EMAIL` (the bare sender address), and optionally
`SMTP_SENDER_NAME` (default `OpenJury`). For Gmail, use `smtp.gmail.com`, port
`587`, the Google account as `SMTP_USER` and sender, and an
[app password](https://support.google.com/accounts/answer/185833) as `SMTP_PASS`.
Gmail also limits how many messages an account may send per day. Store these only
in trusted runtime environments, never `NEXT_PUBLIC_*`, browser config, or image
build args, and never configure real delivery in untrusted/disposable previews.

Self-hosted Supabase fetches `public/auth-email.html` from the app's Site URL for
magic links, signup confirmation, and Auth invitations. These links require an
explicit **Continue to OpenJury** action before verification; Gmail previews do
not consume them. Keep the app reachable from the Auth container so GoTrue can
load the template. Hosted Supabase projects must update their email templates
manually as described in [local development](development.md#2-configure-supabase).
Existing emails cannot be retroactively protected; send a new sign-in link.

### Group invitation emails

Invitations need the SMTP settings above, `APP_URL` (the trusted public HTTPS
origin), and the Supabase public URL/key. No new database migration is required.
Set the server-only `SUPABASE_SERVICE_ROLE_KEY` to include a real sign-in link in
the invitation itself; self-hosted stacks already supply this key.

`POST /api/groups/<id>/invite` verifies the session bearer token and uses the
user-scoped `invite_group_member_by_email` RPC to enforce group-admin access before
sending a private plain-text invitation. Only after authorization, the server
generates a Supabase magic link and includes its token hash in the `/dashboard`
URL fragment. The recipient opens the invitation and selects **Continue to
OpenJury** to sign in and join, without typing an email or requesting a second
email. This explicit action keeps email previews from consuming the token.
Without a service-role key, the link pre-fills the invited recipient's email in
the usual sign-in form instead. Email addresses also use a URL fragment, which
is removed after pre-filling and is not sent in HTTP requests or referrers.
An expired direct link offers the pre-filled form to request a fresh sign-in email.
Missing email configuration fails before saving an invitation. If delivery fails
after saving, the UI reports that failure, preserves the pending invitation, and
offers **Resend invite**. Existing pending invitations can also be resent.
Addresses with a confirmed OpenJury account cannot receive email invitations;
use an invite link for those people instead. An address that requested a
sign-in link but never confirmed it can still be invited by email. The members screen confirms when
the SMTP server accepts an invitation email.
Success means the SMTP server accepted the email, not guaranteed inbox delivery.
Demo mode continues to save fictional invitations without sending email.

### Optional competition-start emails

Apply migration `21_competition_start_notifications.sql` and configure the trusted
app server with the SMTP settings, `SUPABASE_SERVICE_ROLE_KEY`, and `APP_URL` (the
public HTTPS origin, without a path or query; HTTP localhost is allowed for
development). Supabase public URL/key configuration is also required. Self-hosted
deployments pass their generated service key automatically.

The browser explicitly opts in with a bodyless
`POST /api/competitions/<id>/start` using its session bearer token. Missing or
invalid configuration fails before the transition. Auth is verified with the
public Supabase client; the user-scoped RPC enforces group-admin access.
Default-skip continues to call `transition_competition(id, 'submission')` directly
and needs no email configuration. `start_competition(id)` also defaults to no email.

Opt-in atomically starts the competition and privately snapshots each existing
member with a nonempty, verified Auth email (`email_confirmed_at` is set,
including admins). Unverified addresses are excluded. Later members are never
added by retries. Names and addresses are snapshotted; the first claim freezes
the sender, subject, plain-text body, and trusted `/competition/<id>` link.
Addresses and delivery credentials never appear in API responses or Realtime.

After a successful start the response is always HTTP 200 with
`{started:true,notificationsSent:boolean}`. `notificationsSent` means every
queued email was accepted by the SMTP server, not delivered to an inbox. Failures,
active claims, or recipients remaining after the 25-second/50-email request budget
yield `false`; the same starting administrator
can explicitly retry this endpoint while still an admin, even after the competition
advances. Skipped starts cannot be converted into notifications. If no members
have email, the first response succeeds without sending; there is no outbox to retry.
After navigation or an ambiguous lost response, the authenticated admin can query
`get_my_pending_competition_start_emails(id)` to restore the retry control. This
RPC reveals only a boolean for the caller's original pending queue, never addresses;
other admins get false, and members/outsiders are denied.

Service-only RPCs claim one recipient for two minutes and acknowledge only the
matching claim token. Crashed requests leave a lease that expires; retry after two
minutes. Claims stop 23 hours after the first attempt. There is no background
worker: an admin retry is required, and large groups may require several requests.
One SMTP connection is reused per request, and messages are paced 600 ms apart to
stay within typical provider sending limits. The 25-second budget includes
authentication, database calls, SMTP delivery, and pacing, so a request typically
processes fewer than 45 recipients, not the 50-row hard ceiling. SMTP has no
idempotency key: if the server accepted a message but the reply was lost, a retry
of that recipient can deliver a duplicate. Do not clear attempts blindly.
Provider outages, invalid addresses, sending limits, server execution time limits,
and removed admin access may leave notifications pending indefinitely. Deleting
the starting Auth user clears the retry-owner reference without blocking account
deletion; remaining recipients cannot be retried through the admin endpoint.

### Optional iOS and Android web push

Apply `31_web_push.sql` and `32_android_web_push.sql` (also discovered automatically by the demo migration
loader). Generate a stable VAPID pair with `npx web-push generate-vapid-keys` and
provide `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, `WEB_PUSH_SUBJECT` (a
`mailto:` or HTTPS contact URI), Supabase public URL/anon key, and the server-only
`SUPABASE_SERVICE_ROLE_KEY`. Set `WEB_PUSH_DISPATCH_SECRET` to at least 32 random
characters (for example, generate with `openssl rand -hex 32`).
Never expose the dispatcher secret, private key or service key to the
browser. Rotating VAPID keys requires browsers to resubscribe.

This uses standard Web Push for iOS/iPadOS 16.4+ installed Home Screen web apps
and Android Chrome (including installed apps),
with permission requested from a user gesture and a visible notification for
every delivered push. Only HTTPS Apple push endpoints and the exact
`fcm.googleapis.com` host with `/fcm/send/` or `/wp/` subscription paths are
accepted; arbitrary URLs remain blocked. Android uses the same VAPID keys and
dispatcher, with no Firebase project or extra credentials required.
The welcome page includes installation steps for Safari on iPhone/iPad and
Chrome on Android. After installation, open the app, sign in, and enable
notifications in Profile. Android can also opt in from a supported browser tab.
Serve the installed app over HTTPS; do not cache push API requests in a service
worker. This backend does not change email delivery.

API contracts (all responses have `Cache-Control: no-store`):

- `GET /api/push/subscriptions`: `{publicKey:string}`; HTTP 503 when the VAPID
  public/private pair, subject, or backend/service-role configuration is absent
  or invalid. No authentication or
  private values are returned.
- Bearer-authenticated `POST /api/push/subscriptions`: JSON
  `{subscription:{endpoint,keys:{p256dh,auth}},locale:"en"|"fi"}`. Returns
  `{subscribed:true}`. Requires delivery configuration and stores only the
  caller's subscription, capped at five.
- Bearer-authenticated `DELETE /api/push/subscriptions`: JSON
  `{endpoint}` or `{subscription:{endpoint}}` (the POST body also works); returns
  `{subscribed:false}`, even when the caller has no matching endpoint.
  Disabling requires only public backend authentication configuration, not
  VAPID or service-role credentials.
- Bodyless bearer-authenticated `POST /api/competitions/<uuid>/push`: current
  group admins only. Returns `{notificationsSent:boolean}` after authorization.
  `true` means no eligible queue items remain, not proof of device display.
- Bodyless `POST /api/push/dispatch`, authenticated with the server-only
  `WEB_PUSH_DISPATCH_SECRET` as bearer token: runs due remote phase transitions
  and scheduled publications, then drains eligible queues across up to ten
  competitions, the membership queue ("you were added to" / "you were
  invited to" a group, and newcomers' "a competition is open: take part") and
  the news for group admins (migration `57_group_admin_push.sql`; it needs this
  dispatcher, as no request in the app sends it) using a shared 50-item/25-second budget. Then it sends waiting reminder emails
  in the time left, and last removes the private files of deleted competitions
  (migration `60_deleted_competition_media.sql`; failures are logged and retried on the next run). It runs with only SMTP or only VAPID configured. Returns
  `{notificationsSent:boolean}`; invalid secrets return 401 and absent/invalid
  configuration returns 503. Never pass this secret through a browser.

- Bearer-authenticated `GET /api/competitions/<uuid>/remind` and
  `POST /api/competitions/<uuid>/remind`: see
  [Competition reminders](#competition-reminders).

Subscription failures use 400 for invalid JSON/endpoint/keys/locale, 401 for
missing or invalid sessions, 403 for denied access, 409 for an endpoint owned by
another user, 429 for the per-user cap, 503 for unavailable configuration, and
502 for upstream failures. Delivery uses 400 for invalid IDs, 401 for sessions,
403 for non-admins, 503 for configuration, and 502 for authorization outages.
Once authorized, delivery/claim/ack failures return HTTP 200 with
`{notificationsSent:false}` so the frontend can offer an explicit retry.

A database status-change trigger atomically snapshots subscribed current group
members on entry to submission, voting, or results_published, independently of emails.
Every actual transition (including reopening) has its own event and stable tag.
Every status change retires unfinished notifications from previous phase
occurrences, including active leases; claims recheck the current phase before
delivery. Withdrawing results or closing voting therefore cancels pending
announcements, rather than delivering stale availability messages.
Payloads include the competition name followed by a short localized phase message,
for example `Summer Photo Contest: Submissions are now open.` Names are kept as
entered, with whitespace normalized and long names shortened to 80 characters.
The name is read by the service-only claim RPC; membership is still checked before
delivery. Competition names may therefore appear on subscribed devices' lock screens;
entries, participant identities, and other private details are never included.
Payloads contain `{title:"OpenJury",body:<competition name and localized phase message>,
url:"/competition/<uuid>",tag:<stable event tag>}`. Unsubscriptions cascade away
queued work; membership is checked both at claim and immediately before sending.
A revocation racing with a provider request cannot recall an accepted push.

Requests drain at most 50 items within a 25-second budget. Service-only RPCs
provide two-minute leases and matching-token acknowledgements. Failed sends
remain durable and retry after exponential backoff (30 seconds up to one hour);
crashes become retryable after lease expiry. HTTP 404/410 deletes expired
subscriptions, but never a concurrently refreshed subscription. Malformed
RPC-registered subscriptions are also pruned before any network request. Other provider
failures are preserved, not exposed or silently discarded. Large groups or
outages are retried automatically by the configured dispatcher.
Claims check the subscription revision immediately before sending. Refreshing
keys before delivery or acknowledgment preserves the event for a retry with the
current encryption keys, even if an old-key provider request was accepted.
Call the drain endpoint after each successful phase transition, and offer retry
when false. On admin reload, authenticated
`get_my_pending_competition_push(p_competition_id)` returns whether eligible
unfinished notifications remain, including leased or backed-off items; only
current group admins can query it. No subscription details are returned.
Provider acceptance followed by a lost acknowledgement may cause
duplicate delivery; stable notification tags reduce visible duplication.

The Docker deployment includes a non-listening `push-dispatch` service using the
same immutable app image. Once `WEB_PUSH_DISPATCH_SECRET` is configured, it calls
the internal web endpoint approximately every minute (after the previous call
finishes). With no secret it is inert. GitHub environment variables
`WEB_PUSH_PUBLIC_KEY`/`WEB_PUSH_SUBJECT` and secrets
`WEB_PUSH_PRIVATE_KEY`/`WEB_PUSH_DISPATCH_SECRET` are forwarded to deployment.
The sidecar receives only the dispatcher secret, not Supabase/VAPID credentials.
For other hosting, schedule an HTTPS POST to `/api/push/dispatch` every minute
with the secret bearer header using a trusted scheduler; prevent headers from
entering logs. Do not use a GET-only scheduler or expose credentials in URLs.
There is no existing `process_due_competitions` RPC: the actual service-only
processors are `process_remote_competition_deadlines` and
`process_scheduled_competition_publications`. The dispatcher invokes both before
delivery; their transactions queue notifications via the status trigger.
Monitor incomplete/unavailable dispatcher messages. Provider outages and active
leases are retained for later intervals; `notificationsSent` does not guarantee
device display.

### Competition reminders

Apply migration `55_competition_reminders.sql`. While submissions or voting are
open, a group admin can remind the members who still have something to do, from
the competition's admin page. Someone with a push subscription gets a push;
others get an email if their address is confirmed. Username accounts without
either cannot be reached, and the admin sees how many there are.

Pushes need the VAPID settings above; emails need the SMTP settings and
`APP_URL`, like [competition-start emails](#optional-competition-start-emails).
With only one configured, everyone is reached through that channel where
possible. With neither, the endpoints return 503. Both need
`SUPABASE_SERVICE_ROLE_KEY`.

- `GET` returns `{phase,push_count,email_count,unreachable_count,next_allowed_at,pending}`.
  `phase` is null when nothing can be reminded of, for example after the deadline.
- `POST {"phase":"submission"|"voting"}` sends a reminder and returns
  `{queued:true,notificationsSent:boolean}`. It returns 429 within 24 hours of
  the competition's previous reminder, whichever admin sent it, and 409 if the
  phase has changed or nobody can be reached.
- `POST {"retry":true}` delivers what is still queued without a new reminder.

Each recipient is checked again just before sending. Emails are paced 600 ms
apart, so one request sends about 40; the dispatcher sends the rest within
minutes. Without `WEB_PUSH_DISPATCH_SECRET` the admin sends them with **Send
waiting reminders**. Failed deliveries back off and stop after a day; an address
the mail server refuses permanently is dropped at once. If the server accepted a
message but its reply was lost, a retry can deliver it twice.

### Troubleshooting email delivery

Each deploy prints whether every app email setting reached the container
(`App email setting SMTP_HOST: set`), by name only. The app logs JSON lines for
each group invitation; follow them with:

```sh
docker logs -f openjury-production-web-1 2>&1 | grep '"scope":"group-invite"'
```

Lines with the same `requestId` belong to one invitation. `not-configured` names
missing or invalid settings; `invite-rejected` carries the database error code;
`smtp-rejected` includes the SMTP server's reply code and message (for example
`535` for rejected credentials, or a daily sending limit); `email-accepted`
includes the SMTP host and message ID. Logs identify recipients by domain only and
never contain passwords, session tokens, or full addresses. Sign-in links are sent
by Supabase Auth instead; check `docker logs openjury-production-auth-1` for those.

For Proxmox VE, use the provisioning and guest playbooks described in
[Proxmox VM setup](proxmox.md).

CD is **off by default**: unset flags skip self-hosted jobs rather than queueing
them while runners are absent. Image publication from main stays enabled.

Provision separate Linux x64 Docker hosts/runners with these custom labels:

| Environment | Runner label | Compose project |
| --- | --- | --- |
| Dev previews | `openjury-dev` | `openjury-pr-<number>` |
| Staging | `openjury-staging` | `openjury-staging` |
| Production | `openjury-production` | `openjury-production` |

Each also needs the standard `self-hosted`, `linux`, `x64` labels, a current
GitHub Actions runner supporting Node 24 actions, Git, Bash, curl, and Docker Engine
with Compose v2 supporting `up --wait`. Use one deployment host per label:
jobs with that label must reach the **same Docker daemon**, including cleanup.
Never register multiple unrelated Docker hosts under one environment's label.

On each host, provision:

- A Traefik HTTPS reverse proxy with Docker discovery, a `websecure` entrypoint,
  and a certificate resolver (default `letsencrypt`). Set
  `exposedByDefault=false`; do not expose its dashboard publicly.
- An external Docker network named `openjury-proxy` (or override
  `PROXY_NETWORK`), with Traefik attached. The app has no published host ports
  and no Docker socket/host mounts; the deployment runner needs Docker access.
- DNS and valid TLS for staging/production and wildcard dev hostnames such as
  `*.dev.example.com`. Configure DNS-01/wildcard certificates or an appropriate
  certificate strategy to avoid per-PR ACME rate limits.
- Public HTTPS reachability from GitHub-hosted runners for smoke tests, and
  outbound access to GitHub artifacts/GHCR from deployment hosts.

**Treat every PR image as arbitrary, untrusted code, including fork PRs.**
Use a dedicated, disposable dev security boundary with no production/staging
network access, credentials, cloud metadata access, or shared Docker daemon.
Restrict egress and isolate previews from sensitive services. Container
hardening is defense in depth, not a VM security boundary. Never run this dev
runner on a persistent trusted machine. Restrict **all deployment runner groups**
to the trusted deployment workflow paths on `refs/heads/main` (or the exact
approved preview workflow commit described below); labels alone are
not an access control. Otherwise a PR can change its own workflow to request a
production runner without using these deployment gates. If your GitHub plan or
repository cannot enforce that restriction, do not attach trusted self-hosted
runners to the PR repository: use a policy-enforced deployment controller or
separate trusted deployment repository first. For public repositories, assess
GitHub's self-hosted-runner risks and use isolated disposable dev VMs/hosts.
GitHub's fork-workflow approval is separate from dev deployment approval.

The PR's `CI` workflow calls `.github/workflows/preview.yml` at the immutable
commit `50d123dcc5a2600c27fa91a540be7501ed46e252` as a reusable workflow; it has
no separate `workflow_run` trigger. Pin only commits on `main`: GitHub cannot
resolve a commit whose branch was deleted, which fails every CI run with a
workflow file error. Keep the dev runner
group restricted to
`jupe/OpenJury/.github/workflows/preview.yml@50d123dcc5a2600c27fa91a540be7501ed46e252`,
not the PR-controlled caller. Keep staging/production runner policies restricted
to their trusted workflows on `main`. Preview orchestration always checks out
trusted `main` scripts, never PR
scripts, and pulls the tested image by digest from
`ghcr.io/jupe/openjury-preview` using the artifact from the same CI run.
Fork PRs build and test but do not deploy: their read-only token cannot create
deployment records and dev secrets are unavailable. To preview reviewed fork
changes, a maintainer must put them on a same-repository branch.
Dev should contain **no secrets**. Protect the `dev` environment with required
maintainer reviewers and prevent self-review before enabling preview CD.
Do not approve images from unreviewed/untrusted contributors. Fully automatic
previews require infrastructure capable of safely containing hostile workloads.

## Configure GitHub environments and flags

Create the `dev`, `staging`, and `production` environments **before** enabling CD.
Restrict staging/production deployment branches to `main`; require production
reviewers if desired. Permit PR merge refs (`refs/pull/<number>/merge`) in `dev`;
the reusable workflow retains the caller's event ref. `dev` supplies approval,
variables, and secrets with `deployment: false`; do not configure custom
deployment protection rules, which are incompatible with this setting.
The preview job appears in the PR's CI checks. It records each preview against
the existing `dev` environment for the PR head commit, with the URL
`https://pr-<number>.<DEV_BASE_DOMAIN>` in the PR deployment and workflow summary.
The deployment description identifies its PR; cleanup deactivates only that PR's
records, so previews do not deactivate each other or create per-PR environments.
The `dev` environment supplies approval, variables, and secrets as configured.

| Scope | Variable/secret | Value |
| --- | --- | --- |
| Repository variable | `PREVIEW_CD_ENABLED` | `true` to deploy PR previews |
| Repository variable | `CD_ENABLED` | `true` to deploy staging then production |
| `dev` variable | `DEV_BASE_DOMAIN` | e.g. `dev.example.com`, without a scheme |
| `dev` variable | `PREVIEW_ADMIN_EMAIL` | Seeded preview account; defaults to `admin@openjury.test` |
| `dev` secret | `PREVIEW_ADMIN_PASSWORD` | Seeded preview password; defaults to `openjury-preview` |
| `dev` variable | `APP_SCHEME` | Optional; `http` only for a [LAN-only dev VM](proxmox.md#quick-start-lan-only-dev-vm), defaults to `https` |
| `staging` / `production` variable | `APP_HOST` | Environment hostname, without a scheme |
| Each environment variable | `PROXY_NETWORK` | Optional; defaults to `openjury-proxy` |
| Each environment variable | `TLS_RESOLVER` | Optional; defaults to `letsencrypt` |
| `staging` / `production` variable | `SUPABASE_URL` | That environment's public Supabase URL (hosted Supabase only) |
| `staging` / `production` secret | `SUPABASE_ANON_KEY` | That environment's **public anon** key only (hosted Supabase only) |
| `staging` / `production` variable | `PLATFORM_ADMIN_EMAILS` | Self-hosted Supabase only: comma-separated emails of [platform admins](architecture.md#roles), synced on every deploy (removing one revokes it). Previews default to the seeded preview account |
| `staging` / `production` variable | `SUPABASE_SELF_HOSTED` | `true` to run a persistent Supabase stack on the host instead ([LAN VMs](proxmox.md#quick-start-lan-staging-and-production-vms)) |
| `staging` / `production` variable | `TLS_TERMINATION` | `upstream` when your own proxy terminates HTTPS in front of the host; defaults to `traefik` |
| `staging` / `production` variables | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_ADMIN_EMAIL`, `SMTP_SENDER_NAME` | Mail server for app-sent email (invitations, competition-start notices) and, on self-hosted Supabase, sign-in links; unset leaves app email disabled and sends sign-in links to the host's Mailpit |
| `staging` / `production` secret | `SMTP_PASS` | SMTP password, e.g. a Google app password |
| `staging` / `production` variable | `APP_URL` | Optional; public HTTPS origin used in email links, defaults to `https://<APP_HOST>` |
| `staging` / `production` secret | `SUPABASE_SERVICE_ROLE_KEY` | Hosted Supabase only, for direct sign-in invitation links and competition-start emails; self-hosted stacks supply their own |

Allow Actions to publish/read this repository's GHCR package. The workflows use
short-lived `GITHUB_TOKEN` credentials; no PAT is required. If the package already
exists, grant this repository Actions access in its package settings.

Enable the flags independently after infrastructure and environment protections
are ready. Push a new PR revision/main commit (or rerun its CI) to start delivery.
The pinned reusable preview workflow must exist at its referenced commit; the
Release `workflow_run` workflow must exist on the default branch (`main`).
Do not approve an old
deployment after its three-day image artifact expires; rerun CI instead.

### Migrating from the separate PR preview workflow

GitHub resolves reusable workflows before evaluating job conditions; disabling
`PREVIEW_CD_ENABLED` cannot fix a call to a workflow without `workflow_call`.
The immutable pin avoids that bootstrap failure without loading orchestration
from the PR's current revision. Review and allow the exact pinned workflow in
the dev runner policy before enabling preview CD. Until this change is merged,
disable preview CD to avoid also triggering the legacy `workflow_run` preview
on `main`. After merging, update open PR branches from `main`, re-enable the flag,
and rerun CI on a reviewed same-repository PR to verify approval, the preview
check, and the deployment URL on its head commit.

When changing preview orchestration later, update the caller's pin and the dev
runner allowlist to an existing reviewed commit with `workflow_call`; changes
to the working copy alone do not change the pinned workflow. Do not use a local
PR-controlled reusable workflow or a moving PR branch as a shortcut.

## Cleanup, failures, and recovery

- Each successful PR revision destroys its previous container and project
  volumes before starting the tested image. There are no persistent dev mounts.
  Failed, stale, or closed-during-deployment previews are also removed.
  CI runs with preview CD enabled are not interrupted by newer PR commits;
  newer checks run independently of older preview approvals, and outdated heads
  are skipped after approval. Replacing a preview marks its previous deployment
  records inactive, even if the replacement fails. Each PR's deployment statuses
  are independent, so a successful preview does not deactivate another PR's URL.
- PR closure (merged **or unmerged**) triggers trusted cleanup without a dev
  approval. Deployment and cleanup share a per-PR lock; other PRs are independent.
  Reopening a PR triggers CI and a fresh preview.
  Cleanup also marks that PR's deployment records inactive.
- If a runner is offline or an event was missed, run **PR preview cleanup → Run workflow**
  on `main`, supplying `pr_number`, to destroy that preview. This cleanup-only
  dispatch also works when `PREVIEW_CD_ENABLED` is disabled. Clean up existing
  previews before disabling the flag; disabling it is not a mass teardown.
- Failed smoke reports are attached to the Release run when artifact storage is
  available; report upload failures do not block promotion, but smoke test
  failures still do. Production is untouched
  if staging fails. A production smoke failure marks the release failed but
  does not automatically revert traffic; there is no blue/green or zero-downtime
  guarantee with this single-container Compose setup.
- To roll back, take a previously successful digest from a Release summary,
  authenticate the relevant host to GHCR, set the same environment variables
  and `COMPOSE_PROJECT_NAME`, then run `bash deploy/stack.sh deploy` with `IMAGE`
  set to that digest. Run `PLAYWRIGHT_BASE_URL=https://<host> npm run test:smoke`
  afterward. Do not reset persistent data or rebuild an old source tree.
- Monitor host disk use and retain enough prior GHCR digests for rollback.
  [Automatic GHCR retention](ci-cd.md#automatic-ghcr-retention) preserves promoted
  releases and attestations, but expires old unpromoted CI images after seven days
  while retaining the five newest CI versions.
  If a tested image has been deleted, rerun all CI jobs on current `main` rather
  than rebuilding in Release or deploying an untested image. Artifact quota
  exhaustion no longer blocks main image publication or deployment smoke jobs.
  Cleanup removes the preview's old image when it is not shared; it never runs
  a global Docker prune or deletes the shared proxy/network.
