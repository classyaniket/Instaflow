# Troubleshooting

Every error below is one the code actually produces. Where the message differs,
trust the message in the UI/response — `code` is always included.

## Setup and configuration

### The app shows "InstaFlow is not configured yet"

`/api/config` returned `configured: false`. The screen lists the missing variable
names, grouped by capability (Supabase / security / Instagram), plus any variable
that is present but invalid. Add or fix them in Vercel and **redeploy**
(see `docs/environment-variables.md`).

### The screen offers to rename the Supabase keys

The old names are retired and are **not read** by any code path:
`SUPABASE_ANON_KEY` → `SUPABASE_PUBLISHABLE_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` → `SUPABASE_SECRET_KEY`. Rename them in Vercel, then
redeploy. The
setup screen shows the exact `old → new` mapping, and `GET /api/config` returns it
in `setupLegacy`.

### API returns `503 SETUP_REQUIRED`

A required variable is missing or malformed. The `details.missing` /
`details.invalid` arrays name them. Common causes:

- `ENCRYPTION_KEY` is not base64 of 32 bytes (must be 44 chars ending `=`).
- `SUPABASE_URL` has a trailing slash or a path (`/rest/v1`).
- `SUPABASE_SECRET_KEY` is the publishable key instead of the secret key.
- `SUPABASE_PUBLISHABLE_KEY` holds a secret key (it would be sent to the browser, so
  the deployment is refused).
- `META_GRAPH_API_VERSION` is `27` instead of `27.0` (rejected on purpose).

### "ENCRYPTION_KEY must be the base64 encoding of exactly 32 bytes"

Regenerate and paste the **single line** of output:

```bash
npm run keygen
# or
openssl rand -base64 32
```

Do not wrap it in quotes in the Vercel UI, and do not add whitespace or comments.

## Instagram connection

### Meta shows "URL Blocked" / redirect URI mismatch

`META_REDIRECT_URI` must match the Meta dashboard entry byte-for-byte:
scheme, host, path, trailing slash. Fix both sides, redeploy if the variable changed.

### "The sign-in attempt expired or did not start here" (`INVALID_STATE`)

The callback requires the query state to exactly match the signed, short-lived
`HttpOnly; SameSite=Lax` cookie. `SameSite=Lax` permits Meta's top-level GET
callback; the cookie is host-only, `Path=/`, and `Secure` when the configured
callback URI is HTTPS. The app starts OAuth with a same-origin POST and then
navigates the top-level page to Meta. Meta returns to the absolute
`META_REDIRECT_URI`; therefore, the hostname used to open the app must match the
hostname in `META_REDIRECT_URI` for the browser to send this host-only cookie.
`APP_BASE_URL` only controls the post-callback redirect and does not affect this
check.

New callback logs for this stage contain only boolean context fields (never
cookie/state values, hostnames, tokens, secrets, or user data):

- `stateCookiePresent` / `stateCookieMatches`: whether the cookie arrived and
  exactly matched the query state.
- `signedStateValid`: whether the state signature and ten-minute expiry passed.
- `startHostMatchesCallbackHost` / `callbackHostMatchesConfigured`: whether the
  connect/callback request host matched the configured callback hostname.
- `startRequestWasSecure` / `callbackRequestWasSecure`: the externally observed
  request scheme, when the platform supplied it.

Interpretation: a false host-match flag confirms an origin mismatch; use the
same canonical hostname for the app and `META_REDIRECT_URI` rather than widening
the cookie's domain. If the hosts and HTTPS flags match but the cookie is absent,
check Android Chrome's cookie storage/blocked-cookie reason and whether the flow
exceeded ten minutes. If the cookie is present but does not match, check for
multiple concurrent connect attempts replacing the single state cookie. Do not
copy cookie or OAuth-state values into logs or support messages.

### `ACCOUNT_ALREADY_LINKED`

One Instagram account can belong to only one InstaFlow user. Disconnect it from the
original account first. The check is enforced by a unique constraint.

### `token_exchange_failed` (`unified_code_exchange`, `META_API_ERROR`)

When Meta rejects an OAuth callback Graph API request, the server logs only safe,
validated fields under `[oauth] callback failure:` (never App Secret, tokens,
authorization codes, cookies, OAuth state, or raw error messages):

- `stage`, `errorCode`, `mode`, `status`: callback stage, fixed code (`META_API_ERROR`),
  login mode (`unified` or `instagram`), and HTTP status.
- `metaCode` / `metaSubCode`: positive integers from Meta's `error.code` and
  `error.error_subcode`, when present.
- `metaErrorType`: validated Meta error/exception class name from `error.type`
  (or `error_type` on `api.instagram.com`), when present (for example `OAuthException`).
- `metaTraceId`: validated opaque Meta `fbtrace_id` for Meta support lookups, when present.
- `metaUserTitlePresent` / `metaUserMessagePresent`: true if Meta provided a nonempty
  user-facing title or message. Their text is deliberately not logged because it may
  contain sensitive values.

Meta code 1 is a generic unknown error, not evidence by itself of invalid credentials.
The business-system-user example in Meta documentation omits `redirect_uri`, while
InstaFlow includes the same URI used in its browser redirect authorization request.
The example does not establish that omitting it is correct for this redirect flow.
Do not retry an authorization code or change the exchange contract based on code 1
alone; ask Meta support to investigate the trace, and confirm the login configuration
and token type in the dashboard.

If `stage` is `unified_code_exchange` with HTTP `400` and `metaCode: 1`, verify
that `META_APP_ID` and `META_APP_SECRET` in Vercel are the **Meta** app's ID and
secret from **App Settings → Basic** (not the Instagram App Secret, not the Client
Token, and not wrapped in quotes), since the login dialog does not check
`META_APP_SECRET`. Also confirm in the Meta App Dashboard that the `META_LOGIN_CONFIG_ID`
configuration is valid, labeled **Instagram Login Compatible**, and configured for a
**System-user access token (`SYSTEM_USER`)**. Do not paste secrets, tokens, codes, or
cookies into logs or support requests — quote only `metaCode`, `metaSubCode`,
`metaErrorType`, and `metaTraceId`.

### "Your Instagram session expired. Reconnect your account." (`INSTAGRAM_RECONNECT_REQUIRED`)

The token expired or Meta rejected it. Instagram Login uses 60-day tokens; Unified Login system-user tokens may have no scheduled expiry but can still be revoked. Click
**Reconnect** in Settings. Tokens refresh automatically only when API traffic
occurs within the last 7 days of validity, so a dormant account can expire.

### "This action requires an Instagram permission your connection does not have yet."

A permission was declined during authorization, or the app lacks Advanced Access.
Check Settings → Permissions, reconnect and accept all scopes. Serving accounts you
do not own requires App Review.

## Data loading

### Reels is empty but the account has posts

- The API returns only media for the authorized account. Confirm the connected
  username in Settings.
- Private accounts receive no comment webhooks; only professional accounts work.
- Check the error banner — Instagram errors are surfaced verbatim
  (e.g. rate limit `#4`, or `#100` parameter messages).

### Analytics shows `Could not load analytics` / Home shows `Could not load metrics`

Both pages read the same endpoint, so they fail together. Trace it in this order:

| Step | What to check |
| --- | --- |
| 1. Browser | `js/pages/analytics.js` calls `getAnalytics(range)` → `js/api-client.js` → **one** request: `GET /api/analytics/overview?range=7d\|30d\|90d\|all`. Home (`js/pages/home.js`) adds `GET /api/automations/list?limit=1`. |
| 2. Status | `401` → the session expired; the client redirects to the login page. `429` → rate limit (60 analytics requests per user per minute). `400` → the range is not one of the four supported values. `500` → the database refused a query; read the function log (step 3). |
| 3. Function log | `api/analytics/overview.js` first resolves the caller with `requireUser()` (Supabase Auth), then runs 10 PostgREST queries — `select` + 5 exact counts on `automation_logs`, 2 counts on `automations`, the automation names, and one `instagram_accounts` row — all filtered by the id from the access token. A log line starting with `[db] ` names the table and the fix. |
| 4. Database | `[db] … permission denied for table …` (SQLSTATE `42501`) means `service_role` has no GRANT — see the next section. Any other `[db]` line is the real PostgREST message. |

A `200` with zeros is not an error: it means nothing was recorded in that
window (and the page renders the empty state when there are no automations
either). Analytics only ever shows rows this app recorded for the signed-in
user; it never estimates and never reads another account's rows.

If the page reports `Could not load analytics` with a retry button, retrying is
safe — the request is read-only. If it keeps failing, the `[db]` log line is the
answer.

### Webhook never fires

1. Meta app must be **Live** (Development mode only delivers to accounts with a role).
2. Callback URL must be exactly `https://<production-domain>/api/webhooks/instagram`
   (HTTPS, no trailing slash, no query string).
3. Verify token must equal `META_WEBHOOK_VERIFY_TOKEN`.
4. Fields `comments` (and `messages`) must be subscribed **and** the account itself
   must be subscribed. Open **Settings → Webhook delivery**:
   - **Pending** means `POST /<IG_ID>/subscribed_apps` failed. The stored reason is
     shown under the badge; click **Enable webhook delivery** to retry.
   - **Enabled** but still no events → the app-level webhook or app mode is at fault.
     `GET /api/instagram/subscribe-webhooks` shows what Meta actually has on file.
5. `comments` webhooks require **Advanced Access**.
6. The user's media must be public; private accounts are excluded.
7. Confirm delivery attempts in the Meta dashboard and rows in `webhook_events`.

### Webhook verified (green check) but `webhook_events` stays empty

This is the classic missing per-account subscription: Meta stores the app-level
callback, returns `success` for the *Test* button, then delivers nothing for the
user's account. Connect (or reconnect) Instagram and confirm the Settings badge,
then use the dashboard **Test** button for the `comments` field. A test delivery
must produce a `webhook_events` row even when no automation matches
(status `ignored`).

### Webhook returns 401 `INVALID_SIGNATURE`

`META_APP_SECRET` is wrong or belongs to a different app. Meta signs the **raw**
body; the handler verifies the exact bytes it received (never a re-serialized
body), so a mismatch means the secret itself is wrong. Update the variable and
redeploy, then retry from the dashboard **Test** button.

### The same comment triggered two DMs

It should not: `webhook_events.event_key` is unique, and a partial unique index on
`automation_logs (instagram_account_id, comment_id)` blocks a second reply. If you
see this, the index is missing — re-run `database/indexes.sql`.

### Comment matched but no private reply was sent

Check the log status and error:

| Status | Meaning |
| --- | --- |
| `ignored` + no keyword match | the comment text did not satisfy the matching rule |
| `ignored` + no automation | automation is paused or belongs to another media |
| `skipped` + window expired | comment is older than 7 days |
| `failed` | Meta rejected the send; `error_message` holds its reason |

Common Meta rejections: recipient not eligible for DMs, messaging restrictions on
the account, rate limiting, or a token that needs reconnecting.

### Inbox composer says the 24-hour window is closed

By design. Instagram allows a business to reply within 24 hours of the customer's
last message. Longer windows need the human-agent tag and additional approval,
which this project intentionally does not implement.

## Authentication

### "Invalid login credentials"

Wrong password, or the account was created in another Supabase project. Passwords
are managed by Supabase Auth; use the password reset flow.

### "Email not confirmed"

Supabase is configured to require email confirmation. Open the link in the email,
or turn off *Confirm email* in Supabase for local development only.

### Password reset link does nothing

The link must land on `/reset-password.html`. Check Supabase →
Authentication → URL Configuration → Redirect URLs include
`https://<deployment>/reset-password.html` (and `http://localhost:3000/**` locally).

### Signed out unexpectedly

Access tokens last one hour and refresh automatically. A 401 during a refresh
clears the session and redirects to login. If it happens constantly, confirm the
publishable key matches the project.

## Security-related behaviour

### `instagram_accounts` returns a permission error for `access_token_encrypted`

That is correct: the column is revoked from `authenticated` on purpose. Only
serverless functions with `SUPABASE_SECRET_KEY` can read it.

### Service worker caching user data?

It does not cache `/api/` or cross-origin responses, and only static assets are in
`STATIC_CACHE`. Verify in DevTools → Application → Cache Storage. To wipe:
DevTools → Application → Clear site data, or post `CLEAR_CACHES` to the worker.

## Deployment

### Connecting Instagram ends on Vercel's 404 page (NOT_FOUND)

The OAuth callback **works**: it is served by `api/auth/[action].js` and answers
every outcome with a redirect to `/settings?instagram=…`. The 404 is usually the
page it redirects to. Check in this order:

1. `GET /settings`. A Vercel `NOT_FOUND` page here means the rewrite in
   `vercel.json` still points at a file that is not in the build output — see the
   next section. This was the production cause.
2. `GET /api/auth/instagram-callback` with **no query string**, without following
   redirects. Expected: `302` to `/settings?instagram=error&reason=bad_request`.
   - `302` → the function ran; the problem is after the redirect.
   - JSON `{"ok":false,"error":{"code":"NOT_FOUND","message":"Unknown auth
     endpoint."}}` → the function ran but did not recognise the action. The URL
     must be exactly the registered one: `/api/auth/instagram-callback`, no
     `.js`, no trailing slash (both forms are redirected with a 308).
   - Vercel's HTML 404 page → no function ran. Vercel → Deployments →
     **Functions** must list `api/auth/[action]`; redeploy the current `main`.
3. `GET /api/auth/unknown-action-probe` must return the router's JSON 404. That
   proves the dynamic `auth` route is deployed even when step 2 is inconclusive.

### `/settings`, `/home`, `/privacy-policy` … show Vercel's 404 page

The SPA and legal aliases are `rewrites` in `vercel.json`. With
`"cleanUrls": true` the build output contains no `.html` files, so a destination
that keeps the extension (`/index.html`, `/privacy.html`) matches nothing and the
request falls through to the 404 page. Vercel's rule: with `cleanUrls` enabled,
do not include the file extension in the source or destination of a rewrite.

Use `/` for the app shell (`/index` and `/index.html` are redirected to `/`
before the filesystem is consulted, so they would drop the page path from the
address bar), `/privacy` and `/terms`. `npm run check` rejects a rewrite
destination that ends in `.html` or is `/index` while `cleanUrls` is on.

### `DatabaseError: permission denied for table <name>` / `Could not count records.`

The functions authenticate to Supabase with `SUPABASE_SECRET_KEY`, which is the
`service_role` key. That role bypasses Row Level Security but **not** a missing
GRANT, and since 2026-10-30 Supabase no longer grants Data API privileges on new
`public` tables to `anon`, `authenticated` or `service_role`. `database/schema.sql`
creates the tables and `database/policies.sql` only revoked from `anon` and
`authenticated`, so `service_role` had nothing and PostgREST answered 42501
before any policy was evaluated. `count()` sends a HEAD request and used to hide
the reason behind a fixed "Could not count records."; it now reports the real
failure and logs one line naming the table:

```text
[db] HEAD on public.automations was refused (HTTP 403): ... service_role needs the privilege on public.automations; run database/migrations/20261206_data_api_grants.sql.
```

Fix: run `database/migrations/20261206_data_api_grants.sql` in the Supabase SQL
Editor (idempotent; it verifies the result and rolls back if anything is still
missing). The same migration restores the browser's `authenticated` access to
its own `profiles` row, which the same Supabase change removed. It does not grant
`anon` anything, keeps RLS enabled and forced, and never makes
`instagram_accounts.access_token_encrypted` readable by a browser client.

This is the failure behind `Could not load analytics` on the Analytics page and
`Could not load metrics` on Home: `automation_logs` is the first table those
pages count, and its count was the first query to be refused. One migration
fixes every endpoint at once; no code change and no policy change is needed.

### "No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan"

Vercel turns every file under `api/` into its own function, except paths with a
`_`-prefixed segment (`api/_lib/**`), and the Hobby plan allows 12 per deployment.
The build succeeds and the failure appears at **Deploying outputs**.

Check the count locally:

```bash
npm run functions
```

InstaFlow deploys 6 functions: `api/config.js`, `api/auth/[action].js`,
`api/automations/[action].js`, `api/instagram/[action].js`,
`api/analytics/overview.js` and `api/webhooks/instagram.js`. Each `[action].js`
file is one dynamic route that dispatches to the handlers in
`api/_lib/handlers/<group>/`, so a new endpoint must be added there (and wired
into that group's `[action].js`) rather than as a new file under `api/`. Do not
upgrade to Pro to work around the limit; keep the total at 12 or fewer.

### `/api/<group>/<unknown>` returns 404 `NOT_FOUND`

Expected. The group routers only run allow-listed actions
(`api/_lib/router.js`); anything else is refused before a handler is loaded. The
response is JSON (`{"ok":false,"error":{"code":"NOT_FOUND",…}}`); Vercel's HTML
404 page for the same path means the function itself is not deployed.

## Local development

### `vercel dev` returns 404 for `/api/...`

Use `vercel dev`, not a static file server. The API lives in serverless functions.

### Webhooks cannot reach `localhost`

Instagram requires public HTTPS. Use a tunnel (`ngrok http 3000`) and update the
Meta webhook URL temporarily, or test on a preview deployment.

### `npm test` fails with "Cannot find module tests/"

Use the repo script (`npm test`), which expands to `node --test tests/*.test.js`
on Node 20+.

## Checking health quickly

```bash
curl -s https://<deployment>/api/config | jq
curl -s -o /dev/null -w "%{http_code}\n" https://<deployment>/api/instagram/get-account   # 401 without auth
curl -s "https://<deployment>/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1"  # 403
```

Logs: Vercel → Deployments → Functions → your function. Server logs never include
tokens, secrets or request bodies — only error names and safe messages.
