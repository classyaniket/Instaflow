# Supabase setup

Supabase provides authentication and PostgreSQL. InstaFlow uses the REST API over
`fetch` — no SDK is bundled.

## 1. Create the project

1. <https://supabase.com/dashboard> → **New project**.
2. Choose a region close to your Vercel region.
3. Save the database password somewhere safe (InstaFlow does not need it; the REST
   API uses keys).
4. Wait for provisioning.

## 2. Collect keys

**Project Settings → Data API / API Keys**:

| Value | Variable | Exposure |
| --- | --- | --- |
| Project URL | `SUPABASE_URL` | public |
| publishable key (`sb_publishable_…`, or the legacy `anon` JWT) | `SUPABASE_PUBLISHABLE_KEY` | public (RLS protects the data) |
| secret key (`sb_secret_…`, or the legacy `service_role` JWT) | `SUPABASE_SECRET_KEY` | **server only** |

Copy the secret key only into server-side environment variables. It bypasses
Row Level Security, which is exactly why it must never reach the browser.

> The variables were renamed from `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`
> to match the dashboard. The old names are no longer read.

## 3. Run the SQL — in this order

Supabase Dashboard → **SQL Editor** → **New query** → paste → **Run**.

1. **`database/schema.sql`** — extensions, tables, constraints, `updated_at`
   triggers, new-user profile trigger, RLS *enablement*.
2. **`database/policies.sql`** — RLS policies and column-level grants. The encrypted
   token column is revoked from `authenticated`.
3. **`database/indexes.sql`** — query indexes plus the partial unique index that
   enforces one private reply per comment.
4. **`database/seed.sql`** — **development only**, and only after you have a user and
   a connected account. It inserts two inactive draft automations with placeholder
   media ids. Never run it against production.

Each script is idempotent (`if not exists`, `drop policy if exists`), so re-running
after an update is safe.

### What gets created

| Table | Purpose | Browser access |
| --- | --- | --- |
| `profiles` | name, theme, notification/automation preferences | read + update own |
| `instagram_accounts` | connection, **encrypted** token, webhook-subscription state | read own safe columns only |
| `automations` | keyword → private reply rules | read own |
| `automation_logs` | execution history | read own |
| `conversations` | conversation list from webhooks | read own, update unread count |
| `messages` | message history | read own |
| `notifications` | in-app events | read, mark read, delete own |
| `webhook_events` | delivery bookkeeping | **no access** (service role only) |

## 4. Verify Row Level Security

In the SQL editor:

```sql
select relname, relrowsecurity, relforcerowsecurity
from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r'
order by relname;
```

Every row should show `true` for both RLS flags.

Confirm the token column is not readable by browser clients:

```sql
select grantee, privilege_type, column_name
from information_schema.column_privileges
where table_name = 'instagram_accounts'
order by grantee, column_name;
```

`authenticated` must **not** appear for `access_token_encrypted`.

A negative test from the browser console (signed in) should fail:

```js
// Must return a permission error, never a token
await fetch(`${SUPABASE_URL}/rest/v1/instagram_accounts?select=access_token_encrypted`, {
  headers: { apikey: ANON_KEY, Authorization: `Bearer ${SESSION_ACCESS_TOKEN}` },
});
```

## 5. Auth settings

**Authentication → URL Configuration**:

- **Site URL:** `https://<your-deployment>` (e.g. `https://instaflow.vercel.app`).
- **Redirect URLs:** add
  - `https://<your-deployment>/**`
  - `http://localhost:3000/**` (development)

**Authentication → Providers → Email**:

- Enable Email.
- Decide whether **Confirm email** is on. If it is on, new users must confirm before
  signing in (the UI says so). If you turn it off for local development, remember to
  turn it back on for production.
- The password reset link lands on `/reset-password.html`; that page consumes the
  recovery token from the URL fragment and lets the user set a new password.

**Authentication → Rate limits** — keep the defaults; the app also rate-limits its
own endpoints.

## 6. Profile rows

`database/schema.sql` installs `on_auth_user_created`, which inserts a `profiles` row
for every new `auth.users` row. If you migrated an existing project with users
before running the schema, backfill once:

```sql
insert into public.profiles (id, email, full_name)
select id, email, coalesce(raw_user_meta_data->>'full_name', '')
from auth.users
on conflict (id) do nothing;
```

## 7. Security notes

- The secret key (`SUPABASE_SECRET_KEY`) bypasses RLS. It is used only in
  `api/_lib/supabase.js`, and every query there is scoped by a verified user id
  or a verified webhook association.
- Never add an RLS policy for `webhook_events`; it is intentionally inaccessible.
- Column-level grants (`grant select (...)` / `revoke all`) are what keep the
  encrypted token out of browser reach — do not replace them with table-wide grants.
- Enable **Point-in-time recovery** and database backups on paid plans for
  production use.
- Rotating the secret key requires updating Vercel and redeploying.
- A secret key placed in `SUPABASE_PUBLISHABLE_KEY` (or a publishable key in
  `SUPABASE_SECRET_KEY`) is refused at startup, so a swap can never hand the
  secret to the browser.

## 8. Local Supabase (optional)

If you prefer local development:

```bash
supabase start
supabase db execute --file database/schema.sql
supabase db execute --file database/policies.sql
supabase db execute --file database/indexes.sql
```

Then point `SUPABASE_URL` / keys at the local instance (usually
`http://127.0.0.1:54321`). Note that local URLs are not accepted by the config
validator for `SUPABASE_URL` (it expects a `*.supabase.co`/`*.supabase.in` host);
use a hosted project for anything beyond pure SQL testing.
