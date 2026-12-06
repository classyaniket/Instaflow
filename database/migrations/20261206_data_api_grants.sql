-- =============================================================================
-- InstaFlow — Data API grants for Supabase's "no automatic exposure" default
--
-- Symptoms this fixes (production, December 2026):
--
--   GET /api/instagram/get-account
--     -> DatabaseError: permission denied for table instagram_accounts
--   GET /api/automations/list, GET /api/analytics/overview
--     -> DatabaseError: Could not count records.
--
-- Cause
-- -----
-- Since 2026-10-30 Supabase no longer grants privileges on newly created tables
-- in the `public` schema to `anon`, `authenticated` or `service_role`
-- (new projects since 2026-05-30, existing projects since 2026-10-30). Tables
-- created before the change keep their grants; tables created after it start
-- with none.
--
-- `database/schema.sql` creates every table and `database/policies.sql` only
-- ever *revoked* from `anon` and `authenticated`. Nothing was ever granted to
-- `service_role`, which is the role behind `SUPABASE_SECRET_KEY` — the key every
-- serverless function uses for database access. PostgREST checks grants before
-- Row Level Security, so the server got 42501 "permission denied for table ..."
-- (and the count helper, which sends a HEAD request, turned that into the
-- generic "Could not count records."). A secret key bypasses RLS; it does not
-- bypass a missing GRANT.
--
-- What this migration does
-- ------------------------
--   * grants `service_role` exactly the tables the functions read and write;
--   * restores the `authenticated` grant on `profiles` that the RLS policies in
--     policies.sql already describe (RLS stays enabled and forced, so every
--     statement is still limited to the caller's own rows);
--   * grants `anon` nothing;
--   * keeps the encrypted token column out of browser reach;
--   * verifies the result and fails loudly if anything is still missing.
--
-- It is additive and idempotent: safe to re-run, and safe on a project whose
-- tables were created before the Supabase change (the grants already exist).
--
-- Run in the Supabase SQL Editor after database/schema.sql and
-- database/policies.sql. No environment variable or secret changes.
-- =============================================================================

begin;

-- The Data API roles must be able to resolve the schema itself.
grant usage on schema public to service_role, authenticated;

-- ---------------------------------------------------------------------------
-- Server side — SUPABASE_SECRET_KEY authenticates as `service_role`
-- ---------------------------------------------------------------------------
-- `service_role` has BYPASSRLS, so these grants are the whole security boundary
-- for it: every query in api/ is scoped by the verified user id (requireUser)
-- or by a verified webhook association (HMAC-checked delivery).
grant select, insert, update, delete on table
  public.instagram_accounts,
  public.automations,
  public.automation_logs,
  public.conversations,
  public.messages,
  public.notifications,
  public.webhook_events
to service_role;

-- The updated_at trigger function runs as the role that writes the row.
grant execute on function public.set_updated_at() to service_role, authenticated;

-- ---------------------------------------------------------------------------
-- Browser — SUPABASE_PUBLISHABLE_KEY + the user's access token = `authenticated`
-- ---------------------------------------------------------------------------
-- Only what database/policies.sql has policies for. Row Level Security is
-- enabled and forced on every table, so `authenticated` still sees and changes
-- nothing but its own rows.
revoke all on table public.profiles from anon, authenticated;
grant select, insert, update on table public.profiles to authenticated;

-- The encrypted Instagram token is server-only: never selectable by a browser
-- client, whatever query it crafts.
revoke select (access_token_encrypted) on table public.instagram_accounts from authenticated;

-- Signed-out visitors get nothing.
revoke all on table
  public.profiles,
  public.instagram_accounts,
  public.automations,
  public.automation_logs,
  public.conversations,
  public.messages,
  public.notifications,
  public.webhook_events
from anon;

-- ---------------------------------------------------------------------------
-- Verification — the transaction aborts if a privilege is still missing
-- ---------------------------------------------------------------------------
do $$
declare
  missing text;
begin
  select string_agg(format('%s (%s)', c.relname, p.privilege), ', ' order by c.relname, p.privilege)
    into missing
  from pg_class c
  cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as p(privilege)
  where c.relnamespace = 'public'::regnamespace
    and c.relkind = 'r'
    and c.relname in (
      'instagram_accounts', 'automations', 'automation_logs',
      'conversations', 'messages', 'notifications', 'webhook_events'
    )
    and not has_table_privilege('service_role', c.oid, p.privilege);

  if missing is not null then
    raise exception 'service_role is still missing table privileges: %', missing;
  end if;

  if has_column_privilege('authenticated', 'public.instagram_accounts', 'access_token_encrypted', 'SELECT') then
    raise exception 'authenticated must not be able to read instagram_accounts.access_token_encrypted';
  end if;

  if has_table_privilege('anon', 'public.instagram_accounts', 'SELECT') then
    raise exception 'anon must not have any privilege on instagram_accounts';
  end if;

  raise notice 'InstaFlow grants verified: service_role can read and write every server table, authenticated cannot read the token column, anon has nothing.';
end;
$$;

commit;
