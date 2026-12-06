-- Apply before deploying Unified Login support. Existing accounts stay on
-- Instagram Login; new Unified Login accounts use Facebook Graph.
alter table public.instagram_accounts
  add column if not exists api_mode text not null default 'instagram'
  check (api_mode in ('instagram', 'unified'));
