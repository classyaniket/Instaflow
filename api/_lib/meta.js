/**
 * Official Instagram Platform client: Instagram Login and Unified Login.
 *
 * Instagram Login: graph.instagram.com, instagram.com/oauth/authorize.
 * Unified Login: graph.facebook.com, facebook.com/dialog/oauth with config_id.
 * Version: META_GRAPH_API_VERSION (single source of truth, default 27.0)
 *
 * No scraping, no private endpoints, no simulated responses: every function
 * returns what Meta actually returned, or throws MetaApiError.
 */

import { createHash, createHmac } from 'node:crypto';
import { getEnv } from './env.js';

const REQUEST_TIMEOUT_MS = 12_000;

export class MetaApiError extends Error {
  constructor(message, { status = 502, metaCode, subCode, type, traceId, userMessage, hasMetaUserTitle, hasMetaUserMessage } = {}) {
    super(message);
    this.name = 'MetaApiError';
    this.status = status;
    this.code = 'META_API_ERROR';
    this.metaCode = metaCode;
    this.subCode = subCode;
    this.type = type;
    this.traceId = traceId;
    this.hasMetaUserTitle = hasMetaUserTitle;
    this.hasMetaUserMessage = hasMetaUserMessage;
    this.userMessage = userMessage || 'Instagram rejected the request.';
  }

  get isAuthError() {
    return this.metaCode === 190 || this.metaCode === 102;
  }

  get isPermissionError() {
    return [10, 200, 2000].includes(this.metaCode);
  }

  get isRateLimit() {
    return [4, 17, 32, 613, 80004].includes(this.metaCode) || this.status === 429;
  }
}

/** Builds a versioned Graph URL, e.g. https://graph.instagram.com/v27.0/me */
export function graphUrl(path, query = {}, mode = 'instagram') {
  const env = getEnv();
  const cleanPath = String(path).replace(/^\/+/, '');
  const host = mode === 'unified' ? 'graph.facebook.com' : 'graph.instagram.com';
  const url = new URL(`https://${host}/${env.meta.graphVersionLabel}/${cleanPath}`);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

function translateError(status, payload) {
  const error = payload?.error || {};
  const metaCode = Number(error.code ?? payload?.code ?? 0) || undefined;
  const subCode = Number(error.error_subcode ?? 0) || undefined;
  const rawMessage = error.message || payload?.error_message || 'Instagram API request failed.';

  let userMessage = 'Instagram rejected the request.';
  if (status === 401) userMessage = 'The Instagram access token is invalid. Reconnect the account.';
  if (metaCode === 190) userMessage = 'The Instagram session has expired. Reconnect the account.';
  else if ([10, 200].includes(metaCode)) {
    userMessage = 'This action requires an Instagram permission your connection does not have yet.';
  } else if ([4, 17, 32, 613, 80004].includes(metaCode) || status === 429) {
    userMessage = 'Instagram rate limit reached. Try again in a few minutes.';
  } else if (metaCode === 100) userMessage = `Instagram rejected a parameter: ${rawMessage}`;
  else if (metaCode === 9) userMessage = 'Instagram declined the request (policy restriction).';
  else if (status >= 500) userMessage = 'Instagram is temporarily unavailable. Please retry.';

  return new MetaApiError(rawMessage, {
    status,
    metaCode,
    subCode,
    type: error.type || payload?.error_type,
    traceId: error.fbtrace_id,
    // Provider text may echo credentials or codes; retain only its presence.
    hasMetaUserTitle: typeof error.error_user_title === 'string' && error.error_user_title.trim().length > 0,
    hasMetaUserMessage: typeof error.error_user_msg === 'string' && error.error_user_msg.trim().length > 0,
    userMessage,
  });
}

async function request(url, { method = 'GET', accessToken, body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url, {
      method,
      redirect: 'error',
      headers: {
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        Accept: 'application/json',
      },
      body: body ? new URLSearchParams(body).toString() : undefined,
      signal: controller.signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new MetaApiError('Instagram API timed out.', {
        status: 504,
        userMessage: 'Instagram did not respond in time. Please try again.',
      });
    }
    throw new MetaApiError(`Network error calling Instagram: ${error.message}`, {
      status: 502,
      userMessage: 'Could not reach Instagram. Please try again.',
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error_message: text.slice(0, 300) };
    }
  }

  if (!response.ok || payload?.error) {
    throw translateError(response.status, payload || {});
  }
  return payload ?? {};
}

/** GET a versioned Graph resource with the stored Instagram user token. */
function withAppSecretProof(query, accessToken, mode) {
  if (mode !== 'unified' || !accessToken) return query;
  return { ...query, appsecret_proof: createHmac('sha256', getEnv().meta.appSecret).update(accessToken).digest('hex') };
}

export async function graphGet(path, { accessToken, query, mode = 'instagram' } = {}) {
  return request(graphUrl(path, withAppSecretProof(query, accessToken, mode), mode), { accessToken });
}

/** POST a versioned Graph resource with form-encoded parameters. */
export async function graphPost(path, { accessToken, body, mode = 'instagram' } = {}) {
  return request(graphUrl(path, withAppSecretProof({}, accessToken, mode), mode), { method: 'POST', accessToken, body });
}

/** Bind a state to the exact app, flow configuration, version and callback URI. */
export function oauthConfigBinding() {
  const meta = getEnv().meta;
  return createHash('sha256').update(JSON.stringify([
    meta.loginMode, meta.appId, meta.loginConfigId, meta.redirectUri, meta.graphVersionLabel,
  ])).digest('base64url');
}

export function buildAuthorizeUrl(state) {
  const env = getEnv();
  const unified = env.meta.loginMode === 'unified';
  const url = new URL(unified ? `https://www.facebook.com/${env.meta.graphVersionLabel}/dialog/oauth` : env.meta.oauthAuthorizeUrl);
  url.searchParams.set('client_id', env.meta.appId);
  url.searchParams.set('redirect_uri', env.meta.redirectUri);
  url.searchParams.set('response_type', 'code');
  if (unified) {
    url.searchParams.set('config_id', env.meta.loginConfigId);
    url.searchParams.set('override_default_response_type', 'true');
  } else {
    url.searchParams.set('scope', env.scopes.join(','));
  }
  url.searchParams.set('state', state);
  return url.toString();
}

/** Unified Login issues a business integration system-user token, not an Instagram token. */
export async function exchangeUnifiedCode(code) {
  const env = getEnv();
  const url = graphUrl('oauth/access_token', {
    client_id: env.meta.appId,
    client_secret: env.meta.appSecret,
    redirect_uri: env.meta.redirectUri,
    code,
  }, 'unified');
  const payload = await request(url);
  if (!payload.access_token) throw new MetaApiError('Meta did not return an access token.');
  return payload.access_token;
}

/** Verify the actual grant, token type, app and expiry instead of assuming scopes or 60 days. */
export async function inspectUnifiedToken(accessToken) {
  const env = getEnv();
  const payload = await request(graphUrl('debug_token', { input_token: accessToken }, 'unified'), {
    accessToken: `${env.meta.appId}|${env.meta.appSecret}`,
  });
  const data = payload.data;
  if (!data?.is_valid || String(data.app_id) !== env.meta.appId || data.type !== 'SYSTEM_USER' ||
      !Number.isFinite(data.expires_at) || data.expires_at < 0 ||
      (data.expires_at > 0 && data.expires_at * 1000 <= Date.now()) || !Array.isArray(data.scopes)) {
    throw new MetaApiError('Meta did not return a valid system-user token for this app.', { status: 502 });
  }
  return { expiresAt: data.expires_at ? new Date(data.expires_at * 1000).toISOString() : null, permissions: data.scopes };
}

/** Discover shared Instagram assets. Never assume /me is the Instagram account. */
export async function discoverUnifiedAccount(accessToken) {
  const ids = new Set();
  let after;
  const seen = new Set();
  do {
    const page = await graphGet('me/assigned_instagram_accounts', {
      accessToken, mode: 'unified', query: { fields: 'id', limit: 100, after },
    });
    if (!Array.isArray(page.data)) throw new MetaApiError('Meta did not return an Instagram account list.');
    for (const item of page.data) if (item.id && /^\d+$/.test(String(item.id))) ids.add(String(item.id));
    if (ids.size > 1) {
      const error = new MetaApiError('Share exactly one Instagram account with InstaFlow.', { status: 400 });
      error.code = 'MULTIPLE_INSTAGRAM_ACCOUNTS';
      throw error;
    }
    after = page.paging?.next ? page.paging?.cursors?.after : null;
    if (page.paging?.next && (!after || seen.has(after))) throw new MetaApiError('Could not finish Instagram account discovery.');
    if (after) seen.add(after);
  } while (after);
  if (!ids.size) {
    const error = new MetaApiError('No Instagram account was shared. Select one in the Meta login dialog.', { status: 400 });
    error.code = 'NO_INSTAGRAM_ACCOUNT';
    throw error;
  }
  return [...ids][0];
}

/**
 * Exchanges the OAuth code for a short-lived (1 hour) Instagram user token.
 *
 * Note on hosts: the token endpoints below (api.instagram.com/oauth/access_token,
 * graph.instagram.com/access_token, graph.instagram.com/refresh_access_token) are
 * unversioned in Meta's documentation, unlike the resource endpoints which are
 * always requested through the configured META_GRAPH_API_VERSION.
 */
export async function exchangeCodeForToken(code) {
  const env = getEnv();
  const response = await fetch(env.meta.oauthTokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: env.meta.appId,
      client_secret: env.meta.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: env.meta.redirectUri,
      code,
    }).toString(),
  });
  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new MetaApiError('Instagram returned a non-JSON token response.', { status: 502 });
  }
  if (!response.ok || payload.error_type || !payload.access_token) {
    throw translateError(response.status, payload);
  }
  return {
    accessToken: payload.access_token,
    userId: String(payload.user_id || ''),
    permissions: Array.isArray(payload.permissions)
      ? payload.permissions
      : typeof payload.permissions === 'string'
        ? payload.permissions.split(',').filter(Boolean)
        : [],
  };
}

/** Exchanges a short-lived token for a 60-day long-lived token. */
export async function exchangeForLongLivedToken(shortLivedToken) {
  const env = getEnv();
  const url = new URL('https://graph.instagram.com/access_token');
  url.searchParams.set('grant_type', 'ig_exchange_token');
  url.searchParams.set('client_secret', env.meta.appSecret);
  url.searchParams.set('access_token', shortLivedToken);
  const payload = await request(url);
  if (!payload.access_token) {
    throw new MetaApiError('Instagram did not return a long-lived token.', { status: 502 });
  }
  return { accessToken: payload.access_token, expiresIn: Number(payload.expires_in) || 60 * 24 * 60 * 60 };
}

/** Refreshes a long-lived token (only valid when it is 24h+ old and not expired). */
export async function refreshLongLivedToken(token) {
  const url = new URL('https://graph.instagram.com/refresh_access_token');
  url.searchParams.set('grant_type', 'ig_refresh_token');
  url.searchParams.set('access_token', token);
  const payload = await request(url);
  if (!payload.access_token) {
    throw new MetaApiError('Instagram did not return a refreshed token.', { status: 502 });
  }
  return { accessToken: payload.access_token, expiresIn: Number(payload.expires_in) || 60 * 24 * 60 * 60 };
}

export async function getProfile(accessToken, { mode = 'instagram', igUserId } = {}) {
  if (mode === 'unified' && !igUserId) throw new MetaApiError('Instagram account ID is required.');
  const payload = await graphGet(mode === 'unified' ? encodeURIComponent(igUserId) : 'me', {
    accessToken, mode,
    query: {
      fields: mode === 'unified'
        ? 'id,username,name,profile_picture_url,followers_count,media_count'
        : 'user_id,username,name,account_type,profile_picture_url,followers_count,media_count',
    },
  });
  return {
    igUserId: String(payload.user_id || payload.id || ''),
    username: payload.username || '',
    name: payload.name || '',
    accountType: payload.account_type || '',
    profilePictureUrl: payload.profile_picture_url || '',
    followersCount: Number(payload.followers_count) || 0,
    mediaCount: Number(payload.media_count) || 0,
  };
}

export async function getMedia(accessToken, { limit = 25, after, mode = 'instagram', igUserId } = {}) {
  if (mode === 'unified' && !igUserId) throw new MetaApiError('Instagram account ID is required.');
  const payload = await graphGet(mode === 'unified' ? `${encodeURIComponent(igUserId)}/media` : 'me/media', {
    accessToken, mode,
    query: {
      fields:
        'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,comments_count,like_count',
      limit,
      after,
    },
  });
  const items = Array.isArray(payload.data) ? payload.data : [];
  return {
    items: items.map((item) => ({
      id: String(item.id),
      caption: item.caption || '',
      mediaType: item.media_type || '',
      mediaProductType: item.media_product_type || '',
      mediaUrl: item.media_url || '',
      thumbnailUrl: item.thumbnail_url || '',
      permalink: item.permalink || '',
      timestamp: item.timestamp || '',
      commentsCount: Number(item.comments_count) || 0,
      likeCount: Number(item.like_count) || 0,
    })),
    nextCursor: payload.paging?.cursors?.after || null,
    hasMore: Boolean(payload.paging?.next),
  };
}

export async function getComments(accessToken, mediaId, { limit = 50, after, mode = 'instagram' } = {}) {
  const payload = await graphGet(`${encodeURIComponent(mediaId)}/comments`, {
    accessToken, mode,
    query: {
      fields: 'id,text,username,timestamp,like_count,replies{id,text,username,timestamp}',
      limit,
      after,
    },
  });
  const items = Array.isArray(payload.data) ? payload.data : [];
  return {
    items: items.map((comment) => ({
      id: String(comment.id),
      text: comment.text || '',
      username: comment.username || '',
      timestamp: comment.timestamp || '',
      likeCount: Number(comment.like_count) || 0,
      replies: Array.isArray(comment.replies?.data) ? comment.replies.data : [],
    })),
    nextCursor: payload.paging?.cursors?.after || null,
    hasMore: Boolean(payload.paging?.next),
  };
}

/**
 * Sends one private reply to a comment.
 * Meta rules: exactly one private reply per comment, within 7 days of the
 * comment, and the comment must be on the connected account's own media.
 */
export async function sendPrivateReply(accessToken, igUserId, commentId, text, mode = 'instagram') {
  const payload = await graphPost(`${encodeURIComponent(igUserId)}/messages`, {
    accessToken, mode,
    body: {
      recipient: JSON.stringify({ comment_id: commentId }),
      message: JSON.stringify({ text }),
    },
  });
  return { messageId: payload.message_id || '', recipientId: payload.recipient_id || '' };
}

/** Sends a direct message in an existing Instagram conversation. */
export async function sendDirectMessage(accessToken, igUserId, recipientIgsid, text, mode = 'instagram') {
  const payload = await graphPost(`${encodeURIComponent(igUserId)}/messages`, {
    accessToken, mode,
    body: {
      recipient: JSON.stringify({ id: recipientIgsid }),
      message: JSON.stringify({ text }),
    },
  });
  return { messageId: payload.message_id || '', recipientId: payload.recipient_id || '' };
}

export async function getConversations(accessToken, igUserId, { limit = 25, after, mode = 'instagram' } = {}) {
  const payload = await graphGet(`${encodeURIComponent(igUserId)}/conversations`, {
    accessToken, mode,
    query: {
      platform: 'instagram',
      fields:
        'id,updated_time,participants{id,username,name,profile_pic},messages.limit(1){id,message,from,to,created_time}',
      limit,
      after,
    },
  });
  return {
    items: Array.isArray(payload.data) ? payload.data : [],
    nextCursor: payload.paging?.cursors?.after || null,
    hasMore: Boolean(payload.paging?.next),
  };
}

export async function getConversationMessages(accessToken, conversationId, { limit = 25, after, mode = 'instagram' } = {}) {
  const payload = await graphGet(`${encodeURIComponent(conversationId)}/messages`, {
    accessToken, mode,
    query: { fields: 'id,message,from,to,created_time', limit, after },
  });
  return {
    items: Array.isArray(payload.data) ? payload.data : [],
    nextCursor: payload.paging?.cursors?.after || null,
    hasMore: Boolean(payload.paging?.next),
  };
}

/* --------------------------- Webhook subscriptions ----------------------- */

/**
 * Fields this app needs from Instagram webhooks.
 * `comments` drives automations; `messages` populates the inbox.
 */
export const WEBHOOK_FIELDS = Object.freeze(['comments', 'messages']);

/**
 * Enables webhook notifications for one connected Instagram professional account.
 *
 * Meta's "Set up Instagram Webhooks" guide requires this per-account
 * subscription in addition to the app-level callback + field configuration:
 *
 *   POST https://graph.instagram.com/v27.0/<IG_ID>/subscribed_apps
 *        ?subscribed_fields=comments,messages&access_token=<user token>
 *
 * Returns the fields Meta confirmed. Throws MetaApiError when Meta declines.
 */
export async function enableWebhookSubscriptions(accessToken, igUserId, fields = WEBHOOK_FIELDS, mode = 'instagram') {
  const cleanId = String(igUserId || '').trim();
  if (!cleanId) {
    throw new MetaApiError('Cannot subscribe webhooks without an Instagram account id.', {
      status: 400,
      userMessage: 'The Instagram account id is missing.',
    });
  }

  const payload = await graphPost(`${encodeURIComponent(cleanId)}/subscribed_apps`, {
    accessToken, mode,
    body: { subscribed_fields: fields.join(',') },
  });

  if (payload.success !== true) {
    throw new MetaApiError('Instagram did not confirm the webhook subscription.', {
      status: 502,
      userMessage: 'Instagram did not confirm webhook notifications for this account.',
    });
  }

  return { subscribed: true, fields };
}

/** Reads the account's current webhook subscription (for diagnostics/settings). */
export async function getWebhookSubscriptions(accessToken, igUserId, mode = 'instagram') {
  const payload = await graphGet(`${encodeURIComponent(igUserId)}/subscribed_apps`, { accessToken, mode });
  const entries = Array.isArray(payload.data) ? payload.data : [];
  const fields = new Set();
  for (const entry of entries) {
    const values = Array.isArray(entry?.subscribed_fields)
      ? entry.subscribed_fields
      : String(entry?.subscribed_fields || '').split(',');
    for (const value of values) {
      const field = String(value || '').trim();
      if (field) fields.add(field);
    }
  }
  return { subscribed: entries.length > 0, fields: [...fields] };
}
