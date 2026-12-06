# Deployment (Vercel)

InstaFlow is a static site with serverless functions — no build step, no
dependencies. Deployment is a git import plus environment variables.

## 1. Push the repository

Work happens on a branch; merge to `main` when you are ready.

```bash
git checkout -b feature/instaflow
git add .
git commit -m "feat: InstaFlow Instagram automation PWA"
git push -u origin feature/instaflow
```

## 2. Import into Vercel

1. <https://vercel.com/new> → **Import Git Repository** → select the repo.
2. Framework preset: **Other**.
3. Root directory: repository root.
4. Build command: leave **empty**.
5. Output directory: leave **empty**.
6. Install command: leave **empty** (there are no dependencies).

Vercel serves the HTML/CSS/JS as static files from the root and deploys each file
under `api/` as a Node.js function (`package.json` declares `"type": "module"`).
Paths with a `_`-prefixed segment (`api/_lib/**`) are skipped, so they are shared
code, not functions.

### Serverless function budget (Hobby plan: 12)

The Hobby plan rejects a deployment with more than 12 functions
(`exceeded_serverless_functions_per_deployment`). InstaFlow deploys **6**:

| Function file | Public URLs |
| --- | --- |
| `api/config.js` | `/api/config` |
| `api/auth/[action].js` | `/api/auth/instagram-connect`, `/api/auth/instagram-callback`, `/api/auth/disconnect` |
| `api/automations/[action].js` | `/api/automations/list`, `/create`, `/update`, `/delete`, `/toggle` |
| `api/instagram/[action].js` | `/api/instagram/get-account`, `/get-media`, `/get-comments`, `/create-private-reply`, `/send-message`, `/subscribe-webhooks` |
| `api/analytics/overview.js` | `/api/analytics/overview` |
| `api/webhooks/instagram.js` | `/api/webhooks/instagram` |

The three `[action].js` files are Vercel dynamic routes: one function per group,
dispatching the path segment to a handler in `api/_lib/handlers/<group>/` through
the allow-list in `api/_lib/router.js`. Every URL is unchanged, so
`META_REDIRECT_URI`, the Meta webhook URL and the browser client need no edits,
and `vercel.json` needs no API rewrites — its `functions` pattern (`api/**/*.js`)
already matches all six files.

### Rewrites must not keep the `.html` extension (`cleanUrls`)

`vercel.json` sets `cleanUrls: true`, so the build output contains no `.html`
files: `privacy.html` is served at `/privacy`, `terms.html` at `/terms` and
`index.html` at `/`. A rewrite whose destination keeps the extension
(`/index.html`, `/privacy.html`) matches nothing, and the request falls through
to Vercel's 404 page. `/index` is not a valid destination either: `cleanUrls`
redirects it to `/` before the filesystem is consulted, which would drop the
page path from the address bar.

| Rewrite | Destination | Why |
| --- | --- | --- |
| `/settings`, `/home`, `/reels`, `/automations`, `/automations/new`, `/automations/:id`, `/automations/:id/edit`, `/inbox`, `/inbox/:id`, `/analytics`, `/profile`, `/notifications`, `/search` | `/` | the app shell (`index.html`); the address bar keeps the page path |
| `/privacy-policy` | `/privacy` | `privacy.html` |
| `/terms-of-service` | `/terms` | `terms.html` |

This is what made the Instagram connection look broken in production: the OAuth
callback worked and redirected to `/settings?instagram=…`, and `/settings`
answered Vercel's `NOT_FOUND`. `npm run check` fails on any `.html` or
`/index` destination while `cleanUrls` is on.

Verify the budget before every deploy:

```bash
npm run functions   # lists the functions and fails above 12
```

`npm test` and `npm run check` enforce the same limit.

## 3. Add environment variables

**Project → Settings → Environment Variables** — add every variable from
`docs/environment-variables.md`. Minimum set:

```text
SUPABASE_URL
SUPABASE_PUBLISHABLE_KEY
SUPABASE_SECRET_KEY
META_APP_ID
META_APP_SECRET
META_LOGIN_CONFIG_ID=<Facebook Login for Business configuration ID for Unified Login>
META_GRAPH_API_VERSION=27.0
META_REDIRECT_URI=https://<deployment>/api/auth/instagram-callback
META_WEBHOOK_VERIFY_TOKEN
APP_BASE_URL=https://<deployment>
APP_ENV=production
ENCRYPTION_KEY
```

Before deploying, apply every file in `database/migrations/` in the Supabase SQL Editor, oldest first:

| Migration | Why |
| --- | --- |
| `20261205_instagram_api_mode.sql` | Unified Login column. Follow [Instagram setup](instagram-setup.md#unified-login-for-new-meta-apps). Leave `META_LOGIN_CONFIG_ID` empty only for existing Instagram Login apps. |
| `20261206_data_api_grants.sql` | Grants `service_role` the Data API privileges Supabase no longer grants automatically, and restores the browser's access to its own `profiles` row. Without it every API call fails with `permission denied for table …` / `Could not count records.`. Idempotent; verifies itself. |

Both are additive; neither changes an environment variable.

Checklist:

- [ ] Supabase keys use the current names: `SUPABASE_PUBLISHABLE_KEY` + `SUPABASE_SECRET_KEY` (not the retired `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` names).
- [ ] No key prefixed with `NEXT_PUBLIC_` or `VITE_` (this is not a bundler project; such a prefix would not be read anyway).
- [ ] `ENCRYPTION_KEY` is 44 characters, ends with `=`, and was generated locally.
- [ ] `META_GRAPH_API_VERSION` is `27.0` (or your chosen, supported version).
- [ ] The same variables are set for Production **and** Preview if you test on preview URLs.
- [ ] Nothing is committed to `.env` in git.

CLI alternative:

```bash
vercel link
vercel env add ENCRYPTION_KEY production
vercel env add META_APP_SECRET production
# …
vercel --prod
```

## 4. Deploy

**Deploy**. Note the production URL, for example `https://instaflow.vercel.app`.
Then update:

1. `APP_BASE_URL` → that URL (no trailing slash), redeploy.
2. `META_REDIRECT_URI` → `https://instaflow.vercel.app/api/auth/instagram-callback`, redeploy.
3. Supabase **Authentication → URL Configuration** → Site URL + redirect URLs.
4. Meta App Dashboard → OAuth redirect URI → the same callback URL.

## 5. Configure webhooks

Meta app → Instagram → Webhooks:

- Callback URL: `https://instaflow.vercel.app/api/webhooks/instagram`
- Verify token: your `META_WEBHOOK_VERIFY_TOKEN`
- Fields: `comments`, `messages`
- Click **Verify and save** (expect a green check).

If verification fails, the endpoint returns 403 — compare the token byte-for-byte
and confirm the deployment is **Live**, not a password-protected preview.

The callback URL must be exactly `https://<production-domain>/api/webhooks/instagram`
— HTTPS, no trailing slash, no query string. InstaFlow also subscribes each
account individually right after OAuth (`POST /<IG_ID>/subscribed_apps`); confirm
**Settings → Webhook delivery: Enabled** before sending a test comment.

## 6. Post-deploy verification

Run these in order and confirm each result:

| # | Check | Pass criteria |
| --- | --- | --- |
| 0 | Vercel → Deployments → **Functions** | exactly 6 functions: `api/config`, `api/auth/[action]`, `api/automations/[action]`, `api/instagram/[action]`, `api/analytics/overview`, `api/webhooks/instagram` |
| 0a | `GET /settings` | the app shell (HTTP 200). A Vercel `NOT_FOUND` page means the rewrite destination still ends in `.html` |
| 0b | `GET /api/auth/instagram-callback` (no query) | `302` to `/settings?instagram=error&reason=bad_request`, then the app shell. Follow the redirect: if the *final* page is Vercel's `NOT_FOUND`, the callback ran and `/settings` is the broken part |
| 0c | `GET /privacy-policy`, `GET /terms-of-service` | the legal pages, not a 404 |
| 1 | `GET /api/config` | `{ ok: true, data: { configured: true, graphApiVersionLabel: "v27.0" } }` |
| 2 | Open `/home` while signed out | redirected to `/login.html?next=…` |
| 3 | Sign up + sign in | lands on `/home`, no console errors |
| 4 | Settings → Connect Instagram | real redirect to Meta; after approval `?instagram=connected` |
| 5 | `GET /api/instagram/get-account` with your token | `connected: true`, username present, **no token field** |
| 6 | Reels page | real media, no fake placeholder items |
| 7 | Create + activate an automation | saved and visible with an Active badge |
| 8 | Comment the keyword from another account | webhook row in `webhook_events`, log status `sent`, notification appears |
| 9 | Repeat the same comment delivery | status `duplicate`; no second DM |
| 10 | Inbox | conversations only for real messages; composer disabled outside 24h |
| 10b | Analytics page, each range (7d / 30d / 90d / all) | real numbers or the "No data for this period" empty state — never `Could not load analytics`. A failure here is the missing `service_role` GRANT: check for a `[db] … public.automation_logs` line in the function log and run `database/migrations/20261206_data_api_grants.sql` |
| 10c | Home → Performance cards | the same numbers as Analytics for the selected range, plus the automation total |
| 11 | `GET /api/webhooks/instagram` without the right token | 403 |
| 12 | POST with a bad `X-Hub-Signature-256` | 401 |
| 12b | Settings → Webhook delivery | badge **Enabled**; `GET /api/instagram/subscribe-webhooks` returns `complete: true` |
| 12c | Meta dashboard → Webhooks → **Test** (`comments`) | 200 response, row in `webhook_events`, status `ignored` or `sent` (never a 401/500) |
| 13 | Lighthouse → Installability | installable PWA, icons resolve |
| 14 | DevTools → Application → Service Workers | active; Cache Storage contains **only** static assets |

## 7. Changing environment variables later

Environment variables are snapshotted per deployment. After any change:

1. **Deployments → ⋯ → Redeploy** (keep the same source, clear the build cache if in doubt).
2. Re-run the checks that depend on the changed variable.

`ENCRYPTION_KEY` changes require every user to reconnect Instagram. `META_REDIRECT_URI`
changes must be mirrored in the Meta dashboard. `META_WEBHOOK_VERIFY_TOKEN` changes
must be mirrored in the webhook settings.

## 8. Headers and caching

`vercel.json` already sets:

- `Cache-Control: no-store` for `/api/*` (no user data or tokens in any cache),
- `must-revalidate` for `service-worker.js`,
- `nosniff`, a referrer policy, frame options and a restrictive permissions policy,
- one-hour caching for static assets with revalidation.

## 9. Custom domain

1. Vercel → **Settings → Domains** → add the domain and configure DNS.
2. Update `APP_BASE_URL`, `META_REDIRECT_URI`, the Meta redirect URI and the Supabase
   Site URL. Redeploy and re-verify.
3. Browsers only install the PWA and allow service workers on HTTPS.

## 10. What a deployment does **not** do

- It does not grant Instagram permissions. Advanced Access is an App Review outcome.
- It does not make the Meta app Live.
- It does not verify that webhooks reach you. Do step 5 and send a test comment.
- It does not create Supabase tables. Run the SQL first.

## 11. Rollback

Vercel keeps every deployment: **Deployments → select a previous one → Promote**.
Database migrations are additive and idempotent; if you must roll back schema
changes, restore from a Supabase backup.
