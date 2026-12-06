# Installation

InstaFlow is a static PWA plus Vercel serverless functions. There is **no build
step** and there are **no runtime npm dependencies**, so installation is short.

## Prerequisites

| Tool | Version | Why |
| --- | --- | --- |
| Node.js | 20 or newer | runs `vercel dev`, tests and keygen |
| npm | 10+ | scripts |
| Git | any recent | source control |
| Vercel CLI | optional | local serverless development (`npm i -g vercel`) |
| Supabase project | free tier is enough to start | auth + database |
| Meta developer app | free | Instagram API access |

You also need an **Instagram professional account** (Business or Creator) that you
own or manage. Personal accounts are not supported by the official API.

## 1. Clone and install

```bash
git clone https://github.com/<owner>/Instaflow.git
cd Instaflow
npm install          # installs nothing (no dependencies) but validates the manifest
```

## 2. Run the tests

```bash
npm test             # 77 tests (matching, validation, crypto, env, webhook endpoint + subscription, auth)
npm run check        # static verification: required files, imports, secrets, env hygiene
```

Both must pass before you deploy.

## 3. Configure the database

Follow `docs/supabase-setup.md`:

1. create the Supabase project,
2. run `database/schema.sql`,
3. run `database/policies.sql`,
4. run `database/indexes.sql`,
5. run every file in `database/migrations/` (oldest first) — on an existing
   project `20261206_data_api_grants.sql` is what prevents
   `permission denied for table …` from the serverless functions,
6. configure Auth URL settings,
7. copy the three Supabase values.

## 4. Create the Meta app

Follow `docs/instagram-setup.md`:

1. create the Meta app and configure **Unified Login** (or use an existing Instagram Login app),
2. set the Graph API version (`META_GRAPH_API_VERSION=27.0`),
3. add the OAuth redirect URI,
4. configure the webhook and verify token,
5. note the App ID and App secret.

## 5. Generate the encryption key

```bash
npm run keygen
# equivalent:
# node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# openssl rand -base64 32
```

Store the output **only** in `ENCRYPTION_KEY` (local `.env` and Vercel). Never
commit it. See `docs/environment-variables.md` for the full variable contract.

## 6. Create `.env`

```bash
cp .env.example .env
```

Fill every variable. Local values usually look like:

```env
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=<publishable (anon) key>
SUPABASE_SECRET_KEY=<secret (service_role) key>
META_APP_ID=<numeric app id>
META_LOGIN_CONFIG_ID=<Facebook Login for Business configuration ID for Unified Login>
META_APP_SECRET=<app secret>
META_GRAPH_API_VERSION=27.0
META_REDIRECT_URI=http://localhost:3000/api/auth/instagram-callback
META_WEBHOOK_VERIFY_TOKEN=<openssl rand -hex 32>
APP_BASE_URL=http://localhost:3000
APP_ENV=development
ENCRYPTION_KEY=<npm run keygen output>
```

`.env` is in `.gitignore`. `.env.example` must stay free of real values.

## 7. Run locally

```bash
npm run dev              # scripts/dev-server.js → http://localhost:3000
# or, with the Vercel CLI linked to a project:
npm run dev:vercel
```

`scripts/dev-server.js` serves the static files **and** mounts the real `/api/*`
handlers on `http://localhost:3000`, loading `.env` automatically. Nothing is
mocked — requests go to your real Supabase project and, once connected, to Meta.
A plain static server (`python -m http.server`) is not enough; the API routes
would 404.

Add `http://localhost:3000/api/auth/instagram-callback` to the Meta app's valid
OAuth redirect URIs while developing, and set `META_REDIRECT_URI` to the same value.

> Instagram webhooks require a public HTTPS URL. To test the comment-to-DM flow
> locally, expose the dev server with a tunnel (for example `ngrok http 3000`) and
> temporarily point the Meta webhook at the tunnel URL, or test on a Vercel preview
> deployment.

## 8. First run checklist

Open `http://localhost:3000`:

- [ ] Setup screen is **not** shown (configuration valid).
- [ ] `/signup.html` creates an account (confirm the email if Supabase requires it).
- [ ] `/login.html` signs in and lands on `/home`.
- [ ] **Settings → Connect Instagram** redirects to Meta (Facebook Login for Business for Unified Login, or instagram.com for existing Instagram Login).
- [ ] After authorizing, Settings shows the account and the token expiry.
- [ ] **Reels** lists media from the connected account.
- [ ] Create an automation with keyword `link`, activate it.
- [ ] Comment `link` on that media from another account.
- [ ] Home → Recent activity shows `sent`, and Automation detail shows the log entry.

If a step fails, see `docs/troubleshooting.md`.

## 9. Deploy

See `docs/deployment.md` for the exact Vercel sequence, environment variables and
post-deploy checks.

## Project layout

```text
api/            6 serverless functions (Node ESM): config, auth/[action],
                automations/[action], instagram/[action], analytics/overview,
                webhooks/instagram + _lib shared modules and handlers
assets/         icons, logo, images
css/            16 stylesheets (tokens, layout, components, pages, themes)
database/       schema.sql, policies.sql, indexes.sql, seed.sql, migrations/
docs/           installation, environment, Instagram, Supabase, deployment, troubleshooting
js/             browser ES modules: core, components, pages
scripts/        icon generator, project verification, function audit, dev server
tests/          node:test suites
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | local static + `/api` server (`scripts/dev-server.js`) |
| `npm run dev:vercel` | `vercel dev` when you have the CLI and a linked project |
| `npm test` | unit tests |
| `npm run check` | static project verification |
| `npm run functions` | lists the deployed Vercel functions and enforces the 12-function Hobby limit |
| `npm run keygen` | prints a new base64 32-byte `ENCRYPTION_KEY` |
| `python3 scripts/generate-icons.py` | regenerates PNG icons |
