-- =============================================================================
-- InstaFlow — DEVELOPMENT seed (optional)
--
-- This file contains NO real secrets and NO personal data.
-- It never invents Instagram data: media ids and tokens must come from a real
-- connected account, so the seed only creates a couple of draft automations for
-- one existing auth user.
--
-- SAFETY:
--   * Do not run against production.
--   * Replace dev@example.com with the email of a user you created locally.
--   * If that user does not exist, the script inserts nothing.
-- =============================================================================

do $$
declare
  target_user uuid;
  target_account uuid;
begin
  select id into target_user from auth.users where lower(email) = lower('dev@example.com') limit 1;

  if target_user is null then
    raise notice 'Seed skipped: no auth user dev@example.com. Create a user first.';
    return;
  end if;

  select id into target_account
  from public.instagram_accounts
  where user_id = target_user and status = 'connected'
  limit 1;

  if target_account is null then
    raise notice 'Seed skipped: connect an Instagram account for this user first.';
    return;
  end if;

  -- Draft automations only. Replace the media_id with an id returned by
  -- GET /api/instagram/get-media for your own connected account.
  insert into public.automations (
    user_id, instagram_account_id, media_id, name, keywords, matching_rule, reply_text, resource_url, is_active
  )
  values
    (target_user, target_account, '00000000000000000', 'Demo: comment to DM (draft)', array['link'], 'any',
     'Thanks for commenting! Here is the link you asked for.', 'https://example.com', false),
    (target_user, target_account, '00000000000000000', 'Demo: exact keyword (draft)', array['PRICE'], 'exact',
     'Sending you our price list now.', null, false)
  on conflict do nothing;

  raise notice 'Seed complete: 2 draft automations created (inactive, placeholder media id).';
end;
$$;

-- Reminder: drafts created here are inactive and use a placeholder media id.
-- Delete them once you build real automations:
--   delete from public.automations where name like 'Demo:%';
