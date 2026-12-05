-- =============================================================================
-- InstaFlow — Row Level Security
-- Principle: the browser can read its own data and perform a small, explicit
-- set of preference writes. Everything privileged goes through serverless
-- functions that use the service-role key after verifying the caller.
-- Run after schema.sql.
-- =============================================================================

alter table public.profiles            enable row level security;
alter table public.instagram_accounts  enable row level security;
alter table public.automations         enable row level security;
alter table public.automation_logs     enable row level security;
alter table public.conversations       enable row level security;
alter table public.messages            enable row level security;
alter table public.notifications       enable row level security;
alter table public.webhook_events      enable row level security;

-- Force RLS for table owners too (defence in depth).
alter table public.profiles            force row level security;
alter table public.instagram_accounts  force row level security;
alter table public.automations         force row level security;
alter table public.automation_logs     force row level security;
alter table public.conversations       force row level security;
alter table public.messages            force row level security;
alter table public.notifications       force row level security;
alter table public.webhook_events      force row level security;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own" on public.profiles
  for select to authenticated
  using (auth.uid() = id);

drop policy if exists "profiles: insert own" on public.profiles;
create policy "profiles: insert own" on public.profiles
  for insert to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own" on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- ---------------------------------------------------------------------------
-- instagram_accounts
-- The token column is additionally protected by column-level privileges below,
-- so the browser can never select it even with a crafted query.
-- Writes happen exclusively server-side.
-- ---------------------------------------------------------------------------
drop policy if exists "instagram_accounts: read own" on public.instagram_accounts;
create policy "instagram_accounts: read own" on public.instagram_accounts
  for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.instagram_accounts from anon, authenticated;
grant select (
  id,
  user_id,
  ig_user_id,
  username,
  account_type,
  profile_picture_url,
  followers_count,
  media_count,
  token_expires_at,
  scopes,
  status,
  last_error,
  last_refreshed_at,
  webhook_subscribed,
  webhook_subscribed_at,
  connected_at,
  disconnected_at,
  created_at,
  updated_at
) on public.instagram_accounts to authenticated;

-- ---------------------------------------------------------------------------
-- automations — read in the browser, mutate through /api/automations/*
-- ---------------------------------------------------------------------------
drop policy if exists "automations: read own" on public.automations;
create policy "automations: read own" on public.automations
  for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.automations from anon, authenticated;
grant select on public.automations to authenticated;

-- ---------------------------------------------------------------------------
-- automation_logs — read-only execution history
-- ---------------------------------------------------------------------------
drop policy if exists "automation_logs: read own" on public.automation_logs;
create policy "automation_logs: read own" on public.automation_logs
  for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.automation_logs from anon, authenticated;
grant select on public.automation_logs to authenticated;

-- ---------------------------------------------------------------------------
-- conversations — read own; only the unread counter may be updated client-side
-- ---------------------------------------------------------------------------
drop policy if exists "conversations: read own" on public.conversations;
create policy "conversations: read own" on public.conversations
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "conversations: update own read state" on public.conversations;
create policy "conversations: update own read state" on public.conversations
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on public.conversations from anon, authenticated;
grant select on public.conversations to authenticated;
grant update (unread_count, updated_at) on public.conversations to authenticated;

-- ---------------------------------------------------------------------------
-- messages — read-only
-- ---------------------------------------------------------------------------
drop policy if exists "messages: read own" on public.messages;
create policy "messages: read own" on public.messages
  for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.messages from anon, authenticated;
grant select on public.messages to authenticated;

-- ---------------------------------------------------------------------------
-- notifications — read, mark read, delete (all owned)
-- ---------------------------------------------------------------------------
drop policy if exists "notifications: read own" on public.notifications;
create policy "notifications: read own" on public.notifications
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "notifications: update own" on public.notifications;
create policy "notifications: update own" on public.notifications
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "notifications: delete own" on public.notifications;
create policy "notifications: delete own" on public.notifications
  for delete to authenticated
  using (auth.uid() = user_id);

revoke all on public.notifications from anon, authenticated;
grant select, delete on public.notifications to authenticated;
grant update (is_read, read_at) on public.notifications to authenticated;

-- ---------------------------------------------------------------------------
-- webhook_events — no end-user policies at all: service role only.
-- ---------------------------------------------------------------------------
revoke all on public.webhook_events from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Explicitly keep anon away from every private table.
-- ---------------------------------------------------------------------------
revoke all on public.profiles from anon;

comment on table public.webhook_events is
  'Server-only webhook bookkeeping. RLS enabled with no authenticated policies.';
