# Meta / Instagram setup

This project uses the **Instagram API with Instagram Login** (no Facebook Page
required). All Instagram requests go to `graph.instagram.com`, and every URL is
pinned to `META_GRAPH_API_VERSION` (default **v27.0**).

## 1. Account eligibility

| Requirement | Detail |
| --- | --- |
| Account type | Instagram **Business** or **Creator** (professional) |
| Personal accounts | **Not supported** by the Instagram Platform API |
| Facebook Page | Not required with Instagram Login |
| App mode | Development mode works for accounts with a role on the app; **Live** mode is required to receive webhooks for other users |
| Access level | **Standard Access** works for accounts you own/manage; **Advanced Access** (App Review + business verification) is required to serve other people's accounts |
| Publishing/comments | Must be public media: private accounts receive no comment webhooks |

Instagram's Basic Display API was shut down on 4 December 2024. Nothing in this
project uses it.

## 2. Create the Meta app

1. Go to <https://developers.facebook.com/apps> → **Create app**.
2. Choose **Other** → **Business** type, give it a name, select your business portfolio if prompted.
3. In the app dashboard, **Add product → Instagram → Set up**.
4. On the Instagram product page choose **API setup with Instagram login**
   (this is the `graph.instagram.com` setup; Meta's newer *Unified Login* is a
   different product and requires a business portfolio — this codebase targets
   Instagram Login).
5. Under **App settings → Basic** copy the **App ID** → `META_APP_ID` and
   click **Show** next to the App secret → `META_APP_SECRET`.

## 3. Choose the Graph API version

Set `META_GRAPH_API_VERSION` to **`27.0`** — the latest Graph API version at the
time of writing (released 4 November 2026) and the one this repository is written
and documented against.

How the value is used:

```js
// api/_lib/meta.js
graphUrl('me') // → https://graph.instagram.com/v27.0/me
```

- One variable, one code path. No host, version or endpoint is hardcoded per call.
- Versions below **21.0** are rejected at runtime (`v20.0` was removed on
  24 September 2026); `v21.0` is scheduled for removal on 21 January 2027, so do
  not downgrade to it.
- Check the [Graph API changelog](https://developers.facebook.com/docs/graph-api/changelog)
  and the [Instagram Platform changelog](https://developers.facebook.com/documentation/instagram-platform/changelog)
  before upgrading, then re-test: media list, comments, one private reply, the inbox
  and webhooks.

## 4. Permissions requested

`api/_lib/env.js` requests exactly these scopes:

| Scope | Used for |
| --- | --- |
| `instagram_business_basic` | profile, media list, comments read |
| `instagram_business_manage_comments` | reading comments, private replies triggered by comments |
| `instagram_business_manage_messages` | private replies and direct messages |

Notes:

- These names replaced the old `business_*` scopes in January 2025.
- **Standard Access** limits the app to accounts with a role on it.
- **Advanced Access** needs App Review for each permission plus business
  verification. Plan for this before onboarding customers.
- Webhook subscriptions for `comments` require Advanced Access.
- If a user declines a permission, InstaFlow keeps the connection and raises a
  real "permission missing" notification; comment or message actions then fail
  with Meta's own error rather than a fake success.

## 5. OAuth redirect URI

Add **exactly** this URL in the Meta app → Instagram product → **API setup with
Instagram login → Business login settings → OAuth redirect URIs**:

```
https://<your-deployment>/api/auth/instagram-callback
```

For local development with `vercel dev`:

```
http://localhost:3000/api/auth/instagram-callback
```

`META_REDIRECT_URI` must be byte-for-byte identical. A trailing slash, `http` vs
`https`, or a different subdomain produces Meta's "URL Blocked" error.

Security properties of the flow:

- A signed, 10-minute, single-use `state` value is stored in an `HttpOnly`,
  `SameSite=Lax` cookie and compared against the callback before the code is used.
- The authorization code is exchanged **server-side** with the app secret.
- The short-lived token is immediately exchanged for a 60-day long-lived token.
- The token is encrypted with AES-256-GCM before storage and never returns to the browser.

## 6. Webhooks

1. Deploy first so the HTTPS endpoint exists.
2. Meta app → **Instagram → Webhooks** (or *Configure webhooks*).
3. Callback URL: `https://<your-deployment>/api/webhooks/instagram`.
4. Verify token: the exact value of `META_WEBHOOK_VERIFY_TOKEN`
   (`openssl rand -hex 32`).
5. Click **Verify and save** — the endpoint answers `hub.challenge` only when the
   token matches (constant-time comparison).
6. Subscribe to the **`comments`** field (needed for automations) and **`messages`**
   (needed for the inbox). `live_comments` is accepted by the parser but private
   replies for live comments stop when the broadcast ends.
7. Make sure the app is **Live**; Development mode only delivers to accounts with a role.

### Per-account subscription (required, done automatically)

The app-level callback above only *authorizes* the endpoint. Meta additionally
requires a subscription for **each Instagram account**, otherwise it accepts the
webhook configuration and silently delivers nothing for that account.

InstaFlow performs this call immediately after an account is connected
(`api/_lib/handlers/auth/instagram-callback.js`, served at
`/api/auth/instagram-callback` by `api/auth/[action].js`) and stores the result in
`instagram_accounts.webhook_subscribed`:

```bash
curl -X POST \
  "https://graph.instagram.com/v27.0/<IG_USER_ID>/subscribed_apps?subscribed_fields=comments,messages&access_token=<access-token>"
# => {"success": true}
```

- If Instagram rejects it, the connection is still saved, the reason is stored in
  `webhook_last_error`, and Settings shows **Webhook delivery: Pending** with an
  **Enable webhook delivery** button (`POST /api/instagram/subscribe-webhooks`).
- To audit what Meta has on file: `GET /api/instagram/subscribe-webhooks`
  (returns `subscribed`, `fields`, `complete`).
- After a `META_GRAPH_API_VERSION` change, use the same button to re-subscribe.

How delivery is protected and deduplicated:

- Every POST must carry `X-Hub-Signature-256` = `sha256=` + HMAC-SHA256 of the raw
  body keyed with `META_APP_SECRET`. Anything else is rejected with **401**.
- Each event gets a stable key (`comment:<id>` / `message:<mid>`) written to
  `webhook_events` under a unique constraint, so Meta retries never double-send.
- Before replying, the comment is **re-read from the Graph API**. A forged or
  stale `comment_id` in the payload cannot trigger a message.
- Meta allows **one private reply per comment**, within **7 days**; both rules are
  enforced in code and by a partial unique index.

## 7. Token lifecycle

| Token | Lifetime | How InstaFlow handles it |
| --- | --- | --- |
| Authorization code | 1 hour | exchanged immediately |
| Short-lived user token | 1 hour | exchanged immediately |
| Long-lived user token | 60 days | stored encrypted; refreshed automatically when < 7 days remain |

Refresh happens lazily inside `requireInstagramAccount()` on API calls, using
`GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token`.
If Meta rejects the token, the account is marked `expired`, a notification is
created and endpoints return **409 `INSTAGRAM_RECONNECT_REQUIRED`** (the UI offers
a Reconnect button). There is no cron job, so an account with no traffic will not
refresh on its own — reconnect from the UI if that happens.

## 8. Messaging rules implemented

- **Private replies** may only be sent to a comment on the account's own media,
  one per comment, within 7 days of the comment. Commenter DM eligibility is
  decided by Meta; failures are shown verbatim.
- **Direct messages** in the inbox require the customer's last message to be within
  **24 hours**. The composer is replaced with an explanation when the window is closed.
- No bulk messaging, no unsolicited messages, no human-agent tag (which would
  require additional approval).
- Follower verification is **not implemented and not faked**: there is no official
  endpoint that reports whether a commenter follows you. A follow prompt can be
  included in reply text, but it is never verified or enforced.

## 9. Data deletion / review requirements

For App Review and Meta's data-deletion requirements:

1. Users disconnect in **Settings → Disconnect Instagram** — this deletes the stored
   encrypted token and pauses automations.
2. Users revoke at **Instagram → Settings → Apps and websites → InstaFlow**. Meta does
   not publish a token-revocation endpoint for Instagram Login, so this is the
   authoritative revoke; the app says so in the confirmation dialog.
3. Full account deletion cascades through the database (`on delete cascade` on
   `auth.users`).

## 10. Testing without real customers

- Use your own professional account (Standard Access).
- Add colleagues as **testers** in App roles while in Development mode.
- Comment a keyword from a second account; watch
  **Home → Recent activity** and **Automation → Execution history**.
- Inspect stored deliveries: Supabase → `webhook_events` (server-only table).
