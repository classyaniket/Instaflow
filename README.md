# InstaFlow

A mobile-first Instagram automation PWA. When someone comments a keyword you chose,
InstaFlow sends **one** private reply through Meta's official Instagram Platform API —
no scraping, no unofficial endpoints, no Instagram passwords.

![status](https://img.shields.io/badge/Instagram_Graph_API-v27.0-635BFF)
![stack](https://img.shields.io/badge/stack-vanilla_ESM_%2B_Vercel_%2B_Supabase-16A36A)

## Product overview

| | |
| --- | --- |
| **Problem** | Creators lose sales when people comment "link" and never get a reply. |
| **Solution** | Keyword → private reply automations, created in a few taps, with real execution history. |
| **Login model** | Unified Login (`graph.facebook.com`) or existing Instagram Login (`graph.instagram.com`); no Facebook Page required. |
| **Data model** | Supabase Auth + PostgreSQL with Row Level Security. |
| **Hosting** | Vercel static site + Node serverless functions. |

InstaFlow is an independent product, not affiliated with Meta or Instagram.

## Features

- **Home dashboard** — connection status, comments processed, private replies sent,
  failures, active automations, recent activity, notifications, setup checklist.
  New accounts see real zeros, never invented numbers.
- **Reels** — media from the connected account, with per-media automation state and
  a comments viewer that can send a manual private reply.
- **Automation builder** — name, media picker, keyword chips, four matching rules,
  private reply text, optional https resource link, live preview, draft or activate.
- **Automation detail** — reply preview, keywords, media, stats and real execution
  history (sent / failed / skipped with Meta's error).
- **Comment → private reply workflow** — signed webhook, event deduplication,
  Graph re-verification of the comment, 7-day window check, one reply per comment.
- **Inbox** — conversations and messages Instagram exposes, with the 24-hour
  messaging window enforced and explained.
- **Analytics** — replies sent, failures, per-automation performance, time series,
  date ranges, clearly labelled as InstaFlow-recorded activity.
- **Notifications** — persisted server-side (reply outcomes, token expiry,
  permission problems), mark read / mark all / delete.
- **Search** — debounced search over automations, conversations, activity and media.
- **Settings** — profile, email change, password reset, theme (light/dark/system),
  Instagram connection, notification preferences, automation defaults, JSON export.
- **Auth** — Supabase signup, login, logout, password reset, session restore.
- **PWA** — manifest, generated icons, service worker caching only static assets,
  offline fallback, update prompt.
- **Security** — AES-256-GCM token encryption with HKDF sub-keys, HMAC webhook
  verification, signed OAuth state, RLS on every user table, column-level grants,
  constant-time comparisons, rate limiting, safe error envelopes.

## Technology stack

- HTML5, CSS3 (custom properties, light/dark/system), vanilla JavaScript ES modules
- Node.js serverless functions on Vercel (`/api`)
- Supabase Auth + PostgreSQL + Row Level Security
- Official Instagram Platform API (Unified Login or Instagram Login) — **pinned to Graph API v27.0**
- No runtime npm dependencies, no build step, no framework

## Required files and structure

```text
.
├── index.html                  app shell (dashboard)
├── login.html                  sign in
├── signup.html                 create account
├── reset-password.html         request + complete a password reset
├── privacy.html                privacy policy
├── terms.html                  terms of service
├── manifest.json               PWA manifest
├── service-worker.js           static-only cache + offline fallback
├── offline.html                offline screen
├── vercel.json                 rewrites, headers, function limits
├── package.json                scripts (no dependencies)
├── .gitignore                  ignores .env and secret files
├── .env.example                placeholders only
├── assets/
│   ├── icons/                  favicon.svg, 192/512/maskable/apple PNG
│   ├── images/                 social + placeholder images
│   └── logo/                   horizontal logo
├── css/                        16 stylesheets (tokens → components → pages → themes)
├── js/
│   ├── app.js config.js router.js state.js auth.js supabase.js
│   ├── api-client.js instagram.js notifications.js theme.js utilities.js
│   ├── components/             sidebar, navbar, modal, toast, dropdown, loading, empty-state
│   └── pages/                  home, reels, automations, automation-editor, inbox,
│                               analytics, profile, notifications, search, settings
├── api/                        6 serverless functions (Hobby limit is 12)
│   ├── config.js               public runtime configuration
│   ├── auth/[action].js        instagram-connect, instagram-callback, disconnect
│   ├── instagram/[action].js   get-account, get-media, get-comments,
│   │                           create-private-reply, send-message,
│   │                           subscribe-webhooks (per-account subscription)
│   ├── webhooks/instagram.js   Meta verification + signed delivery
│   ├── automations/[action].js create, update, delete, toggle, list
│   ├── analytics/overview.js
│   └── _lib/                   env, http, crypto, supabase, meta, auth, router,
│                               validation, keywords, rate-limit, notifications,
│                               webhook-processor + handlers/<group>/<action>
├── database/                   schema.sql, policies.sql, indexes.sql, seed.sql,
│                               migrations/
├── docs/                       installation, environment-variables, instagram-setup,
│                               supabase-setup, deployment, troubleshooting
├── scripts/                    verify-project.js, count-functions.js, dev-server.js,
│                               generate-icons.py
└── tests/                      keyword, validation, crypto, env, webhook endpoint,
                                webhook subscription, auth, API router, API endpoint,
                                OAuth callback route, database access, page-load
                                and function-count suites
```

Everything listed in the original specification is present, plus `offline.html`,
`api/config.js`, `api/_lib/*`, `scripts/*` and `tests/*`, which are documented below.

### Additional files and why

| File | Reason |
| --- | --- |
| `api/_lib/*` | Shared server modules (env validation, crypto, Meta client, Supabase REST, auth, rate limit, webhook processor, action router). Vercel ignores paths with a `_`-prefixed segment, so nothing here is deployed as a function or exposed as an endpoint. |
| `api/_lib/handlers/<group>/<action>.js` | The endpoint handlers themselves. Each group is served by one dynamic function file, `api/<group>/[action].js`, so the project deploys 6 functions instead of 17 while every URL stays the same. |
| `api/config.js` | Public runtime config so secrets are never inlined into static JS and no build step is needed. |
| `offline.html` | Service-worker offline fallback required by the PWA requirement. |
| `database/migrations/20261206_data_api_grants.sql` | Grants the Data API privileges Supabase no longer grants automatically (server-side `service_role` access, browser `profiles` access). Required on a project created after 2026-10-30; idempotent everywhere. |
| `scripts/verify-project.js` | Automated verification of required files, imports, secrets, env hygiene, rewrite destinations and the Vercel function budget. |
| `scripts/count-functions.js` | Lists the functions Vercel will deploy and fails if the Hobby limit of 12 is exceeded (`npm run functions`). |
| `scripts/dev-server.js` | Local static + `/api` server so `npm run dev` works without the Vercel CLI. It executes the real handlers — nothing is mocked. |
| `scripts/generate-icons.py` | Reproducible PNG icon generation (no design tooling needed). |
| `tests/page-loads.test.js` | Regression coverage for the four data-loading pages (Home metrics, Automations, Analytics, Instagram account) and the OAuth callback route: request shapes, per-user isolation, range validation and the missing-GRANT failure that produced `Could not load analytics`. |
| `tests/*` | The required test coverage (matching, validation, crypto, webhook, auth) plus routing, endpoint, OAuth callback route, database access, page-load and function-count suites. |

## Local setup

```bash
git clone https://github.com/<owner>/Instaflow.git
cd Instaflow
npm install          # no dependencies; validates package.json
cp .env.example .env # then fill in values
npm run dev          # http://localhost:3000 (static + /api via scripts/dev-server.js)
npm run dev:vercel   # optional: vercel dev, if you have the CLI and a linked project
npm test             # 176 tests
npm run check        # static verification
npm run functions    # Vercel function audit (must stay at 12 or fewer)
```

Full walkthrough: [`docs/installation.md`](docs/installation.md).

## Environment variables

One `META_GRAPH_API_VERSION`, one `ENCRYPTION_KEY`, no duplicates, no aliases.
Set `META_GRAPH_API_VERSION=27.0`.

Supabase keys use the current names: `SUPABASE_PUBLISHABLE_KEY` (browser-safe,
RLS-protected) and `SUPABASE_SECRET_KEY` (server only). The retired
The retired `SUPABASE_ANON_KEY` → `SUPABASE_PUBLISHABLE_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` → `SUPABASE_SECRET_KEY` names are not read — rename them
if the setup screen reports them.

| Variable | Secret | Notes |
| --- | --- | --- |
| `SUPABASE_URL` | no | project URL |
| `SUPABASE_PUBLISHABLE_KEY` | no | publishable (`anon`) key, RLS-protected, sent to the browser |
| `SUPABASE_SECRET_KEY` | **yes** | secret (`service_role`) key, server only |
| `META_APP_ID` | no | Meta app ID for Unified Login (Instagram App ID for existing Instagram Login) |
| `META_LOGIN_CONFIG_ID` | no | Facebook Login for Business configuration ID; required for Unified Login |
| `META_APP_SECRET` | **yes** | OAuth + webhook HMAC |
| `META_GRAPH_API_VERSION` | no | `27.0` |
| `META_REDIRECT_URI` | no | must match Meta exactly |
| `META_WEBHOOK_VERIFY_TOKEN` | **yes** | `openssl rand -hex 32` |
| `APP_BASE_URL` | no | HTTPS origin |
| `APP_ENV` | no | `production` / `preview` / `development` |
| `ENCRYPTION_KEY` | **yes** | base64 of 32 bytes |
| `RATE_LIMIT_MAX_REQUESTS` | no | default 60 |
| `RATE_LIMIT_WINDOW_SECONDS` | no | default 60 |

The Graph API version is validated at boot: `27.0` and `v27.0` are accepted and
normalised, retired versions (< `21.0`) are rejected, and every Instagram request
inherits the configured value.

**Meta variables are required by the server setup check.**
`META_APP_ID`, `META_APP_SECRET` and `META_REDIRECT_URI` are required for
"Connect Instagram"; set `META_LOGIN_CONFIG_ID` as well for Unified Login. `META_WEBHOOK_VERIFY_TOKEN` is additionally required for
comment webhooks. Until they are set, the app shows a safe setup screen — no
secret is rendered, and every privileged endpoint returns `503 SETUP_REQUIRED`
instead of half-working. `META_GRAPH_API_VERSION` defaults to `27.0`.

The app also refuses to run if `SUPABASE_SECRET_KEY` contains a publishable key, or
if a secret key is pasted into `SUPABASE_PUBLISHABLE_KEY` (which would ship it to
the browser).

Complete reference (formats, generation, setup order, Vercel location, redeploy
rules): [`docs/environment-variables.md`](docs/environment-variables.md).

### Generate the encryption key

```bash
npm run keygen
# node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# openssl rand -base64 32
```

Put the output in `ENCRYPTION_KEY` **server-side only**:

Vercel → Project → **Settings → Environment Variables** → **Add New** →
Name `ENCRYPTION_KEY`, value = the 44-character base64 string → select
Production (and Preview) → **Save** → **Deployments → Redeploy**.

Never commit it. `.env` and secret files are git-ignored; `.env.example` has an
empty placeholder.

## Instagram requirements

- Instagram **Business or Creator** account (personal accounts are unsupported).
- Meta app with **Instagram API with Unified Login** and a Facebook Login for Business configuration, or an existing Instagram Login app. See [Instagram setup](docs/instagram-setup.md).
- OAuth redirect URI `https://<deployment>/api/auth/instagram-callback`.
- Webhook URL `https://<deployment>/api/webhooks/instagram`, fields `comments` + `messages`.
- Per-account subscription happens automatically on connect; the status is shown in
  Settings (**Webhook delivery**) and stored in `instagram_accounts.webhook_subscribed`.
- Access levels: Standard Access for your own accounts; **Advanced Access + App
  Review + business verification** to serve other people's accounts. `comments`
  webhooks require Advanced Access.

Details: [`docs/instagram-setup.md`](docs/instagram-setup.md).

## GitHub workflow

```bash
git checkout -b feature/instaflow
git add .
git commit -m "feat: InstaFlow Instagram automation PWA"
git push -u origin feature/instaflow
gh pr create --fill
```

Merge after review; every push to `main` triggers a Vercel production deployment.

## Vercel deployment

1. Import the repository (framework preset **Other**, no build command).
2. Add the environment variables.
3. Deploy, copy the URL.
4. Set `APP_BASE_URL` and `META_REDIRECT_URI` to that URL, redeploy.
5. Add the redirect URI in the Meta dashboard.
6. Configure the webhook URL + verify token in Meta, subscribe to `comments` and `messages`.
7. Run the 14 post-deploy checks in [`docs/deployment.md`](docs/deployment.md).

### Serverless function budget

Vercel creates one function per file in `api/` (files under a `_`-prefixed path
are skipped) and the Hobby plan allows **12 functions per deployment**. InstaFlow
deploys **6**:

| Function file | Public URLs |
| --- | --- |
| `api/config.js` | `/api/config` |
| `api/auth/[action].js` | `/api/auth/instagram-connect`, `/api/auth/instagram-callback`, `/api/auth/disconnect` |
| `api/automations/[action].js` | `/api/automations/list`, `/create`, `/update`, `/delete`, `/toggle` |
| `api/instagram/[action].js` | `/api/instagram/get-account`, `/get-media`, `/get-comments`, `/create-private-reply`, `/send-message`, `/subscribe-webhooks` |
| `api/analytics/overview.js` | `/api/analytics/overview` |
| `api/webhooks/instagram.js` | `/api/webhooks/instagram` |

Each `[action].js` file is a single function that dispatches the path segment to
the matching handler in `api/_lib/handlers/<group>/` through an allow-list
(`api/_lib/router.js`). No URL changed, so `META_REDIRECT_URI`, the Meta webhook
URL and the browser client keep working as they are.

`/api/auth/instagram-callback` is the redirect URI registered with Meta, and the
handler answers every outcome with a redirect to `/settings`. That page is a
`vercel.json` rewrite, so its destination has to exist in the build output:
with `cleanUrls: true` a destination that keeps `.html` (`/index.html`) matches
nothing and the browser lands on Vercel's 404 page. Rewrites therefore target
`/` (the clean URL of `index.html`), `/privacy` and `/terms`.
`npm run check` fails on a `.html` or `/index` destination.

When you add an endpoint, put the handler in `api/_lib/handlers/<group>/`, add it
to that group's `[action].js`, and run `npm run functions` (also part of
`npm test` and `npm run check`) to confirm the total is still 12 or fewer.

## PWA installation

- Android/Chrome: menu → **Install app** (or the in-app install prompt after visiting twice).
- iOS/Safari: Share → **Add to Home Screen** (uses `apple-touch-icon.png`).
- The service worker caches only the static shell; API responses, sessions and
  tokens are never cached.

## Known limitations (by design, and by Meta)

| Limitation | Reality |
| --- | --- |
| Follower verification | **Not possible** with the official API. InstaFlow does not fake it. A follow prompt may be included in reply text but is never verified. |
| Private reply window | 7 days after the comment, and only one private reply per comment. |
| DM window | Standard replies only within 24 hours of the customer's last message. |
| Personal accounts | Not supported by the Instagram Platform API. |
| Comment webhooks | Require Advanced Access and public media. |
| Token revocation | Disconnect deletes the stored token. Revoke Unified Login in Meta Business Settings → Connected apps, or Instagram Login in Instagram settings. |
| Dormant tokens | Instagram Login tokens auto-refresh on API traffic and can lapse after 60 days; Unified system-user tokens are not refreshed and require reconnection if expired or revoked. |
| Rate limits | Meta limits are account/tier dependent; failures are surfaced, not hidden. |
| Mobile WebView support | PWA install requires a real browser on HTTPS. |

## Documentation

- [Installation](docs/installation.md)
- [Environment variables](docs/environment-variables.md)
- [Instagram / Meta setup](docs/instagram-setup.md)
- [Supabase setup](docs/supabase-setup.md)
- [Deployment](docs/deployment.md)
- [Troubleshooting](docs/troubleshooting.md)

## Testing

```bash
npm test        # 176 tests: keyword matching, validation, crypto, env, webhook endpoint + subscription, auth, API routing, every endpoint, OAuth callback route, database access, page loads, function count
npm run check   # required files, JS syntax, imports, HTML refs, env hygiene, secret scan, Vercel function budget
npm run functions # lists the deployed functions and enforces the 12-function Hobby limit
```

Tests cover pure logic, security primitives, routing and every endpoint against an
in-memory Supabase/Instagram stand-in; they do not call Meta or Supabase, so a
green run does not mean the live integration is approved. Use the post-deploy
checklist for that.

## License

Proprietary — all rights reserved unless the repository states otherwise.
