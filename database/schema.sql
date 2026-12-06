-- =============================================================================
-- InstaFlow — schema
-- Run order: 1) schema.sql  2) policies.sql  3) indexes.sql  4) seed.sql (dev only)
-- Target: Supabase PostgreSQL 15+
-- =============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Shared updated_at trigger
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- profiles — one row per Supabase auth user
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id                 uuid primary key references auth.users (id) on delete cascade,
  email              text,
  full_name          text check (char_length(full_name) <= 120),
  avatar_url         text check (char_length(avatar_url) <= 600),
  theme              text not null default 'system' check (theme in ('light', 'dark', 'system')),
  notification_prefs jsonb not null default jsonb_build_object(
                       'automation_sent', true,
                       'automation_failed', true,
                       'token_expiry', true,
                       'product_updates', false
                     ),
  automation_prefs   jsonb not null default jsonb_build_object(
                       'default_matching_rule', 'any',
                       'default_resource_url', null
                     ),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.profiles is 'User preferences. Row is created automatically on signup.';

-- ---------------------------------------------------------------------------
-- instagram_accounts — official Instagram professional account connection
-- Access tokens are stored ONLY as AES-256-GCM envelopes produced by the
-- server (api/_lib/crypto.js) and are never readable by the browser.
-- ---------------------------------------------------------------------------
create table if not exists public.instagram_accounts (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null references auth.users (id) on delete cascade,
  ig_user_id             text not null,
  username               text,
  account_type           text,
  profile_picture_url    text,
  followers_count        bigint not null default 0 check (followers_count >= 0),
  media_count            bigint not null default 0 check (media_count >= 0),
  access_token_encrypted text,
  api_mode               text not null default 'instagram' check (api_mode in ('instagram', 'unified')),
  token_expires_at       timestamptz,
  scopes                 text[] not null default '{}',
  status                 text not null default 'connected'
                         check (status in ('connected', 'expired', 'disconnected', 'revoked')),
  last_error             text check (char_length(last_error) <= 500),
  last_refreshed_at      timestamptz,
  webhook_subscribed     boolean not null default false,
  webhook_subscribed_at  timestamptz,
  webhook_last_error     text check (char_length(webhook_last_error) <= 500),
  connected_at           timestamptz not null default now(),
  disconnected_at        timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint instagram_accounts_ig_user_id_key unique (ig_user_id)
);

-- Apply this schema upgrade before deploying code that reads api_mode.
alter table public.instagram_accounts
  add column if not exists api_mode text not null default 'instagram' check (api_mode in ('instagram', 'unified'));

-- Idempotent upgrade for databases created before webhook tracking was added.
alter table public.instagram_accounts
  add column if not exists webhook_subscribed boolean not null default false;
alter table public.instagram_accounts
  add column if not exists webhook_subscribed_at timestamptz;
alter table public.instagram_accounts
  add column if not exists webhook_last_error text;

comment on column public.instagram_accounts.access_token_encrypted is
  'AES-256-GCM envelope "v1.<iv>.<tag>.<ciphertext>" (base64url). Server-only.';
comment on column public.instagram_accounts.webhook_subscribed is
  'True once POST /<ig-id>/subscribed_apps confirmed comment/message delivery for this account.';

-- A user can only have one live connection at a time.
create unique index if not exists instagram_accounts_one_connected_per_user
  on public.instagram_accounts (user_id)
  where status = 'connected';

-- ---------------------------------------------------------------------------
-- automations — comment keyword -> private reply rule
-- ---------------------------------------------------------------------------
create table if not exists public.automations (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id) on delete cascade,
  instagram_account_id uuid not null references public.instagram_accounts (id) on delete cascade,
  media_id            text not null check (media_id ~ '^[0-9]{5,32}$'),
  media_permalink     text,
  media_thumbnail_url text,
  media_type          text,
  name                text not null check (char_length(name) between 1 and 80),
  keywords            text[] not null default '{}',
  matching_rule       text not null default 'any'
                      check (matching_rule in ('exact', 'case_insensitive', 'any', 'all')),
  reply_text          text not null default '',
  resource_url        text check (resource_url is null or resource_url ~ '^https://'),
  is_active           boolean not null default false,
  times_triggered     integer not null default 0 check (times_triggered >= 0),
  last_triggered_at   timestamptz,
  last_error          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint automations_active_requires_content check (
    is_active = false
    or (
      array_length(keywords, 1) >= 1
      and char_length(btrim(reply_text)) > 0
      and char_length(btrim(name)) > 0
    )
  ),
  constraint automations_keyword_count check (coalesce(array_length(keywords, 1), 0) <= 12)
);

-- ---------------------------------------------------------------------------
-- automation_logs — real execution history (also used for deduplication)
-- automation_id is null for manual private replies sent from the UI.
-- ---------------------------------------------------------------------------
create table if not exists public.automation_logs (
  id                       uuid primary key default gen_random_uuid(),
  automation_id            uuid references public.automations (id) on delete cascade,
  user_id                  uuid not null references auth.users (id) on delete cascade,
  instagram_account_id     uuid not null references public.instagram_accounts (id) on delete cascade,
  comment_id               text not null,
  commenter_username       text,
  comment_text             text,
  media_id                 text,
  matched_keywords         text[] not null default '{}',
  status                   text not null default 'sending'
                           check (status in ('sending', 'sent', 'failed', 'skipped')),
  error_message            text check (char_length(error_message) <= 500),
  private_reply_message_id text,
  created_at               timestamptz not null default now(),
  processed_at             timestamptz
);

-- ---------------------------------------------------------------------------
-- conversations + messages — only what the official messaging API exposes
-- ---------------------------------------------------------------------------
create table if not exists public.conversations (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users (id) on delete cascade,
  instagram_account_id uuid not null references public.instagram_accounts (id) on delete cascade,
  ig_conversation_id   text,
  participant_igsid    text not null,
  participant_username text,
  participant_name     text,
  profile_pic_url      text,
  last_message_at      timestamptz,
  last_message_preview text check (char_length(last_message_preview) <= 200),
  unread_count         integer not null default 0 check (unread_count >= 0),
  can_reply            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint conversations_account_participant_key unique (instagram_account_id, participant_igsid)
);

create table if not exists public.messages (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users (id) on delete cascade,
  instagram_account_id uuid not null references public.instagram_accounts (id) on delete cascade,
  conversation_id      uuid references public.conversations (id) on delete cascade,
  ig_message_id        text not null,
  direction            text not null check (direction in ('inbound', 'outbound')),
  sender_igsid         text,
  recipient_igsid      text,
  text                 text check (char_length(text) <= 4000),
  is_private_reply     boolean not null default false,
  sent_at              timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  constraint messages_ig_message_id_key unique (ig_message_id)
);

-- ---------------------------------------------------------------------------
-- notifications — persisted, never fabricated client-side
-- ---------------------------------------------------------------------------
create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  type       text not null,
  title      text not null check (char_length(title) <= 160),
  body       text check (char_length(body) <= 600),
  severity   text not null default 'info' check (severity in ('info', 'success', 'warning', 'error')),
  link       text,
  is_read    boolean not null default false,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- webhook_events — idempotency + diagnostics for Meta deliveries
-- Server-only table (no RLS policies are granted to end users).
-- ---------------------------------------------------------------------------
create table if not exists public.webhook_events (
  id           uuid primary key default gen_random_uuid(),
  event_key    text not null,
  object_type  text,
  field        text,
  ig_user_id   text,
  payload      jsonb,
  status       text not null default 'received'
               check (status in ('received', 'processed', 'ignored', 'duplicate', 'skipped', 'failed')),
  error        text check (char_length(error) <= 500),
  attempts     integer not null default 1,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  constraint webhook_events_event_key_key unique (event_key)
);

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists instagram_accounts_set_updated_at on public.instagram_accounts;
create trigger instagram_accounts_set_updated_at before update on public.instagram_accounts
for each row execute function public.set_updated_at();

drop trigger if exists automations_set_updated_at on public.automations;
create trigger automations_set_updated_at before update on public.automations
for each row execute function public.set_updated_at();

drop trigger if exists conversations_set_updated_at on public.conversations;
create trigger conversations_set_updated_at before update on public.conversations
for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Auto-create a profile row for every new auth user
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();
