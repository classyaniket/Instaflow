# Environment variables

InstaFlow reads **exactly these** variables. There are no aliases, duplicates or
"public" twins of a secret. The Graph API version and the encryption key each
exist **once** and are consumed from a single module (`api/_lib/env.js`).

- Secrets are **server-side only**. They are read inside Vercel Functions and are
  never bundled into browser JavaScript.
- The browser receives only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (plus the
  public Graph API version string) at runtime from `/api/config`.
- The Supabase keys use the current project-wide names:
  **`SUPABASE_PUBLISHABLE_KEY`** and **`SUPABASE_SECRET_KEY`**. The retired
  `SUPABASE_ANON_KEY` → `SUPABASE_PUBLISHABLE_KEY` and
  `SUPABASE_SERVICE_ROLE_KEY` → `SUPABASE_SECRET_KEY` names are **not read**; if they
  are still set, `/api/config` reports the rename and the setup screen shows
  `<retired> → <current>`. Rename them in Vercel and redeploy.
- `.env.example` contains placeholder values only and is safe to commit. `.env`
  is git-ignored and must never be committed.

> Reference version pin: **Graph API v27.0** (released 4 November 2026), the
> latest version at the time of writing. Meta publishes a new version roughly
> every quarter; always confirm against the
> [Graph API changelog](https://developers.facebook.com/docs/graph-api/changelog)
> before changing `META_GRAPH_API_VERSION`.

---

## Quick reference

| Variable | Required | Secret? | Format | Vercel environment |
| --- | --- | --- | --- | --- |
| `SUPABASE_URL` | yes | no (public) | `https://<ref>.supabase.co` | All |
| `SUPABASE_PUBLISHABLE_KEY` | yes | no (public, RLS-protected) | `sb_publishable_…` or legacy `anon` JWT | All |
| `SUPABASE_SECRET_KEY` | yes | **yes** | `sb_secret_…` or legacy `service_role` JWT | All |
| `META_APP_ID` | yes | no (public) | numeric string | All |
| `META_APP_SECRET` | yes | **yes** | app secret from Meta | All |
| `META_LOGIN_CONFIG_ID` | yes for Unified Login | no | numeric configuration ID | All |
| `META_GRAPH_API_VERSION` | yes | no | `MAJOR.MINOR`, e.g. `27.0` | All |
| `META_REDIRECT_URI` | yes | no | absolute HTTPS URL | All |
| `META_WEBHOOK_VERIFY_TOKEN` | yes | **yes** | random string, ≥ 16 chars | All |
| `APP_BASE_URL` | yes | no | HTTPS origin, no trailing slash | All |
| `APP_ENV` | yes | no | `development` \| `preview` \| `production` | All |
| `ENCRYPTION_KEY` | yes | **yes** | base64 of 32 bytes (44 chars, ends `=`) | All |
| `RATE_LIMIT_MAX_REQUESTS` | optional | no | integer, default `60` | All |
| `RATE_LIMIT_WINDOW_SECONDS` | optional | no | integer, default `60` | All |

---

## 1. `SUPABASE_URL`

- **Purpose:** base URL for Supabase Auth and PostgREST calls (server and browser).
- **Where to get it:** Supabase Dashboard → your project → **Project Settings → Data API → Project URL**.
- **Format:** `https://abcdefghijklmnop.supabase.co` (no trailing slash, no `/rest/v1`).
- **Visibility:** public — it appears in browser requests.
- **Required:** yes. The app returns a `SETUP_REQUIRED` error and shows a setup screen when it is missing.

## 2. `SUPABASE_PUBLISHABLE_KEY`

- **Purpose:** browser-safe key used by the client for `auth/v1` and RLS-protected `rest/v1` reads, and server-side to verify user access tokens (`GET /auth/v1/user`).
- **Where to get it:** Supabase Dashboard → **Project Settings → API Keys** → **publishable** key (older projects label the same slot `anon`).
- **Visibility:** public by design — it is delivered to the browser by `/api/config`, and Row Level Security (see `database/policies.sql`) is what protects data.
- **Format:** `sb_publishable_…`, or a legacy `anon` JWT on projects created before Supabase's key rename.
- **Required:** yes.
- **Guardrail:** if a secret key (`sb_secret_…` or a `service_role` JWT) is pasted here,
  the deployment is reported as **not configured** rather than shipping it to the
  browser. The fix is in `api/_lib/env.js` → `inspectConfig()`.

## 3. `SUPABASE_SECRET_KEY`

- **Purpose:** server-only key used by serverless functions for privileged work: storing encrypted tokens, webhook processing, automation writes. It bypasses RLS, so every query is scoped to a verified user id or a verified webhook association.
- **Where to get it:** Supabase Dashboard → **Project Settings → API Keys** → **secret** key (older projects: `service_role`, reveal it).
- **Visibility:** **secret**. Never expose it to the browser, never prefix it with `NEXT_PUBLIC_`/`VITE_`, never commit it. It appears in no API response — `/api/config` returns `SUPABASE_PUBLISHABLE_KEY` only.
- **Format:** `sb_secret_…`, or a legacy `service_role` JWT.
- **Required:** yes.
- **Guardrail:** a publishable key in this slot, or the same value in both slots, is
  rejected with `SETUP_REQUIRED` instead of failing later with confusing 401/403s
  from Supabase.

> Rotating this key immediately invalidates existing serverless deployments until
> you update the variable and redeploy.

## Meta variables: what is mandatory, for what

Nothing in the Meta block is optional in a finished deployment, but the
deployment is **safe to run — and safe to show a setup screen — before any of it
is configured**. Adding Meta variables later does not require a data migration.

| Variable | Needed for | Behaviour while unset |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | **Everything**: sign-up, sign-in, session restore, all API endpoints | The setup screen is shown; the app cannot start |
| `ENCRYPTION_KEY` | Server start (it is validated together with the rest). Used to encrypt Instagram tokens and sign the OAuth state | The setup screen is shown |
| `META_APP_ID` | "Connect Instagram" (OAuth `client_id`) | Sign-in works; connect is unavailable and the screen says so |
| `META_LOGIN_CONFIG_ID` | Unified Login configuration | Unset selects the existing Instagram Login flow; Unified-only apps will fail |
| `META_APP_SECRET` | OAuth code exchange **and** `X-Hub-Signature-256` webhook verification | Sign-in works; connect and webhooks are unavailable |
| `META_REDIRECT_URI` | OAuth callback; must match the Meta dashboard byte-for-byte | Sign-in works; connect is unavailable |
| `META_WEBHOOK_VERIFY_TOKEN` | Meta's webhook `/api/webhooks/instagram` verification handshake (≥ 16 chars, constant-time compared) | Sign-in works; Instagram cannot verify or deliver webhooks |
| `META_GRAPH_API_VERSION` | Every Graph request; defaults to `27.0` if unset | Works with the default; pin it explicitly |

The server setup check requires the three Supabase variables, `ENCRYPTION_KEY`,
and the four Meta credentials/URLs listed above. For Unified Login also set
`META_LOGIN_CONFIG_ID`; it selects the flow, so it cannot be inferred automatically.

There is deliberately **no** separate webhook app-secret variable: `META_APP_SECRET`
does both jobs. There is also no "public" twin of any Meta variable —
`META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` and `ENCRYPTION_KEY` never leave the
server, and `META_APP_ID` and, for Unified Login, `META_LOGIN_CONFIG_ID` appear in the
authorize URL the server builds; neither is a secret.

### Can the app show a setup screen until Meta is configured?

Yes, and it does. The flow is:

1. `GET /api/config` runs the same validation as the API (`api/_lib/env.js` →
   `inspectConfig()`), so the screen and the runtime can never disagree.
2. If anything required is missing or invalid, `configured: false` plus the
   variable **names** (never values) is returned, and every privileged endpoint
   refuses with **503 `SETUP_REQUIRED`** instead of half-working.
3. The browser shows the setup card (`js/app.js` → `renderSetupScreen()`), grouped
   by Supabase / security / Instagram, lists any retired names that should be
   renamed, and lists variables that are present but rejected.

This is a safe state: no secret is ever rendered, no endpoint pretends to work,
and the screen only exposes names that are already visible in the Vercel
dashboard to whoever operates the deployment.

## Unified Login configuration ID

`META_LOGIN_CONFIG_ID` is the numeric Facebook Login for Business configuration ID
from **Configurations** in the same Meta app as `META_APP_ID`. Set it for Unified
Login. Leaving it empty selects the original Instagram Login flow for existing
integrations; a Unified-only app will fail with "Invalid platform app" if it is
missing. It is not a secret, but no value should be guessed. See
[Instagram setup](instagram-setup.md#unified-login-for-new-meta-apps) for assets,
permissions, schema migration and exact redirect URI requirements.

## 4. `META_APP_ID`

- **Purpose:** identifies the Meta app in the OAuth authorization URL.
- **Where to get it:** Meta App Dashboard → **App settings → Basic → App ID**.
- **Visibility:** public.
- **Required:** yes.

## 5. `META_APP_SECRET`

- **Purpose:** two jobs, one value — (a) server-side OAuth code exchange, (b) verifying
  `X-Hub-Signature-256` HMAC on every webhook delivery.
- **Where to get it:** Meta App Dashboard → **App settings → Basic → App secret** (click *Show*).
- **Visibility:** **secret**. There is deliberately **no** separate
  `META_WEBHOOK_APP_SECRET`; duplicating it would create two sources of truth.
- **Required:** yes.

## 6. `META_GRAPH_API_VERSION` ← version pin

- **Purpose:** the Graph API version used by *every* Instagram request. It is read
  once in `api/_lib/env.js`, normalised, validated, and exposed as
  `env.meta.graphVersionLabel` (`v27.0`). `api/_lib/meta.js` builds every URL from it:
  `https://graph.instagram.com/v27.0/me`.
- **Value to use:** **`27.0`** — the latest version supported by the Instagram API
  endpoints this project calls (released 4 November 2026).
- **Format:** `MAJOR.MINOR`. A leading `v` (`v27.0`) is accepted and normalised.
  Anything else (`27`, `latest`, `v26`) is rejected at startup.
- **Guardrails:** versions below **21.0** are rejected because Meta has retired
  them (`v20.0` was removed on 24 September 2026). Missing values fall back to `27.0`.
- **Visibility:** public — the version appears in request URLs.
- **Required:** yes in practice; the default keeps the app working, but pin it
  explicitly so an upgrade is a deliberate act.
- **Upgrading:** change the value, redeploy, then check Reels, comments, a manual
  private reply and webhooks. Meta keeps each version for at least two years;
  read the changelog's *Available Until* dates rather than calculating them.

## 7. `META_REDIRECT_URI`

- **Purpose:** OAuth callback. Must match the Meta App Dashboard **OAuth Redirect URI**
  byte-for-byte, otherwise Instagram rejects the authorization with a redirect-URI error.
- **Format:**
  - Local: `http://localhost:3000/api/auth/instagram-callback`
  - Production: `https://<your-project>.vercel.app/api/auth/instagram-callback`
  - Custom domain: `https://<your-domain>/api/auth/instagram-callback`
- **Visibility:** public.
- **Required:** yes.

## 8. `META_WEBHOOK_VERIFY_TOKEN`

- **Purpose:** shared secret for Meta's webhook verification handshake
  (`hub.mode=subscribe`). You invent it and paste the same string into the Meta
  webhook **Verify token** field.
- **Generate:**
  ```bash
  openssl rand -hex 32
  ```
- **Format:** at least 16 characters; 64 hex characters recommended. Comparison is constant-time.
- **Visibility:** secret (it is not an API secret, but treat it as one).
- **Required:** yes — webhook verification fails with 403 without it.
- **Where it is used:** the `GET` handshake at
  `https://<production-domain>/api/webhooks/instagram` only. Meta compares the
  echoed `hub.challenge`; the token itself is never returned or logged.
- **Not sufficient on its own:** after OAuth, InstaFlow also subscribes the account
  (`POST /v27.0/<IG_ID>/subscribed_apps` with the Instagram token) and records the
  outcome in `instagram_accounts.webhook_subscribed`. Settings shows this state.

## 9. `APP_BASE_URL`

- **Purpose:** canonical origin used to build post-OAuth redirects and absolute URLs.
- **Format:** `https://instaflow.example.com` — no trailing slash, no path.
- **Visibility:** public.
- **Required:** yes (falls back to `https://$VERCEL_URL` on Vercel if unset, which is a
  preview hostname; set it explicitly in production).

## 10. `APP_ENV`

- **Purpose:** labels the deployment (`development`, `preview`, `production`) for logs
  and UI hints. Does not grant privileges.
- **Required:** yes (defaults to `NODE_ENV`).

## 11. `ENCRYPTION_KEY` ← token encryption

- **Purpose:** master key for **AES-256-GCM** encryption of Instagram access tokens at
  rest (`api/_lib/crypto.js`). It also seeds the HKDF sub-keys used to sign OAuth
  state. Without it, no token can be encrypted or decrypted and the API refuses to
  store a connection.
- **Format:** **base64 of exactly 32 random bytes** → 44 characters ending in `=`
  (e.g. `kQ3…9w==`). Anything else is rejected with a setup error.
- **Generate (pick one):**
  ```bash
  # Node (same runtime as Vercel Functions)
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

  # OpenSSL
  openssl rand -base64 32

  # npm script included in this repo
  npm run keygen
  ```
- **Where to put it:** copy the single line of output into Vercel (see below).
  Never commit it, never paste it into an issue, never put it in browser code.
- **Visibility:** **secret**.
- **Required:** yes.
- **Rotation warning:** changing this value makes every stored token unreadable.
  Users must reconnect their Instagram account. Planned rotation requires
  re-encrypting tokens with the old key first (a deliberate maintenance operation,
  not something the app does automatically).
- **Loss warning:** if the key is lost, the same is true — tokens must be re-created
  by reconnecting. Automations and history are unaffected.

## 12. `RATE_LIMIT_MAX_REQUESTS` / `RATE_LIMIT_WINDOW_SECONDS`

- **Purpose:** per-instance sliding-window limits used by `api/_lib/rate-limit.js`
  (defaults **60 requests / 60 seconds**). Sensitive endpoints apply their own
  stricter limits regardless of these values.
- **Required:** optional. The defaults are safe; set them only to tighten or loosen.
- **Caveat:** serverless instances are isolated, so this is a first line of defence,
  not a global quota.

---

## Where each variable goes in Vercel

1. Open **Vercel → your project → Settings → Environment Variables**.
2. Choose **Add New**.
3. Enter the **exact** name (copy from the table above — the code matches it case-sensitively).
4. Paste the value.
5. Select environments: **Production**, **Preview**, **Development** (at minimum Production).
6. Click **Save**.
7. **Deployments → ⋯ → Redeploy** (environment changes only take effect on a new deployment).

Vercel CLI equivalent:

```bash
vercel env add ENCRYPTION_KEY production
# paste the generated base64 key when prompted, then:
vercel --prod
```

Repeat for each variable, or import a `.env` file once with
`vercel env pull` / the dashboard's bulk editor. `.env` stays local and ignored.

### Does changing a variable require a redeploy?

| Change | Redeploy needed? |
| --- | --- |
| Any variable added, edited or removed | **Yes** — functions read `process.env` at invocation from the deployment's snapshot |
| Same value re-saved | Yes, to be safe |
| `META_REDIRECT_URI` changed | Yes, **and** update the Meta App Dashboard redirect URI |
| `META_GRAPH_API_VERSION` changed | Yes, then re-test media, comments, private replies |
| `META_WEBHOOK_VERIFY_TOKEN` changed | Yes, **and** update the Meta webhook Verify token |
| `ENCRYPTION_KEY` changed | Yes — and every connected account must reconnect |

---

## Setup order (follow it exactly)

1. **Supabase project** → copy `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`.
2. **Run the SQL** in `database/` in order: `schema.sql`, `policies.sql`, `indexes.sql`
   (optionally `seed.sql` in development only).
3. **Meta app** → set up Unified Login and Facebook Login for Business; copy `META_APP_ID`, `META_APP_SECRET` and `META_LOGIN_CONFIG_ID`. Existing Instagram Login apps can leave the configuration ID empty; see [Instagram setup](instagram-setup.md).
4. **Choose the Graph API version** → set `META_GRAPH_API_VERSION=27.0`
   (see `docs/instagram-setup.md`).
5. **Pick the webhook verify token** → `openssl rand -hex 32` → `META_WEBHOOK_VERIFY_TOKEN`.
6. **Generate the encryption key** → `npm run keygen` → `ENCRYPTION_KEY`.
7. **Set `APP_BASE_URL`** and `APP_ENV`.
8. **Deploy to Vercel** (so the URL exists), then set `META_REDIRECT_URI` to
   `https://<deployment>/api/auth/instagram-callback` and redeploy.
9. **Register** that redirect URI in the Meta App Dashboard and add the webhook
   callback `https://<deployment>/api/webhooks/instagram` with the verify token
   and the `comments` + `messages` fields. Per-account subscription happens
   automatically on connect; check **Settings → Webhook delivery**.
10. **Test**: sign in → connect Instagram → create and activate an automation →
    comment the keyword from another account → confirm the result in
    Home/Activity.

Order matters: the redirect URI cannot be registered before the deployment exists,
and the webhook handshake fails without `META_WEBHOOK_VERIFY_TOKEN`.

---

## Local development

```bash
cp .env.example .env       # then fill in real values locally
npm run dev                # scripts/dev-server.js: static + /api on :3000
# or: npm run dev:vercel
```

`.env` is ignored by git and loaded automatically by the dev server. Use a
**separate** `ENCRYPTION_KEY` for local work — never copy the production key onto
a shared or public machine (and never the reverse into a preview environment you
do not control).

---

## Validation behaviour

`getEnv()` is called by every privileged endpoint. If something is missing or
malformed it throws `ConfigError` (`code: SETUP_REQUIRED`) and the endpoint returns
HTTP **503** with the missing variable names — no secret values, no stack trace.
`/api/config` reports the same status so the UI can show a setup screen instead of
pretending to work.

Both paths use one function (`inspectConfig()`), so `configured: true` in
`/api/config` and a working `getEnv()` are the same verdict. The status payload
contains only names:

```json
{
  "configured": false,
  "setupMissing": ["SUPABASE_PUBLISHABLE_KEY", "META_APP_ID"],
  "setupInvalid": [],
  "setupLegacy": [{ "from": "SUPABASE_ANON_KEY", "to": "SUPABASE_PUBLISHABLE_KEY" }],
  "setupGroups": [{ "id": "supabase", "label": "Supabase (auth + database)", "missing": ["SUPABASE_PUBLISHABLE_KEY"] }]
}
```
