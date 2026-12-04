-- =============================================================================
-- InstaFlow — indexes
-- Run after schema.sql (and can be re-run safely).
-- =============================================================================

-- profiles -------------------------------------------------------------------
create index if not exists profiles_email_idx on public.profiles (lower(email));

-- instagram_accounts ---------------------------------------------------------
create index if not exists instagram_accounts_user_idx on public.instagram_accounts (user_id, status);
-- (a partial unique index for "one connected account per user" lives in schema.sql)

-- automations ----------------------------------------------------------------
create index if not exists automations_user_updated_idx
  on public.automations (user_id, updated_at desc);
create index if not exists automations_match_idx
  on public.automations (instagram_account_id, media_id, is_active);
create index if not exists automations_keywords_gin_idx
  on public.automations using gin (keywords);

-- automation_logs ------------------------------------------------------------
create index if not exists automation_logs_user_created_idx
  on public.automation_logs (user_id, created_at desc);
create index if not exists automation_logs_automation_idx
  on public.automation_logs (automation_id, created_at desc);
create index if not exists automation_logs_comment_lookup_idx
  on public.automation_logs (instagram_account_id, comment_id);

-- Meta allows exactly one private reply per comment. Enforce it in the database
-- for anything in flight or successfully sent; failed attempts may be retried.
create unique index if not exists automation_logs_one_successful_reply_per_comment
  on public.automation_logs (instagram_account_id, comment_id)
  where status in ('sending', 'sent');

-- conversations --------------------------------------------------------------
create index if not exists conversations_user_last_message_idx
  on public.conversations (user_id, last_message_at desc nulls last);
create index if not exists conversations_account_idx
  on public.conversations (instagram_account_id, updated_at desc);

-- messages -------------------------------------------------------------------
create index if not exists messages_conversation_sent_idx
  on public.messages (conversation_id, sent_at desc);
create index if not exists messages_user_sent_idx
  on public.messages (user_id, sent_at desc);

-- notifications --------------------------------------------------------------
create index if not exists notifications_user_unread_idx
  on public.notifications (user_id, is_read, created_at desc);

-- webhook_events -------------------------------------------------------------
create index if not exists webhook_events_received_idx
  on public.webhook_events (received_at desc);
create index if not exists webhook_events_status_idx
  on public.webhook_events (status, received_at desc);
create index if not exists webhook_events_ig_user_idx
  on public.webhook_events (ig_user_id, received_at desc);
