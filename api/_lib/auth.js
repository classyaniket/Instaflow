/**
 * Server-side authentication and authorization.
 *
 * The browser never supplies a user id we trust: every request resolves the
 * caller from their Supabase access token, and every row access is scoped to
 * that verified id.
 */

import { ApiError, unauthorized, forbidden, notFound } from './http.js';
import { getUserFromToken, selectOne, update } from './supabase.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { refreshLongLivedToken } from './meta.js';

const REFRESH_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000; // refresh a week before expiry

function bearerToken(req) {
  const header = req.headers?.authorization || req.headers?.Authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export async function getAuthUser(req) {
  const token = bearerToken(req);
  if (!token) return null;
  return getUserFromToken(token);
}

export async function requireUser(req) {
  const user = await getAuthUser(req);
  if (!user) throw unauthorized();
  return user;
}

export const ACCOUNT_PUBLIC_COLUMNS = [
  'id',
  'ig_user_id',
  'api_mode',
  'username',
  'account_type',
  'profile_picture_url',
  'followers_count',
  'media_count',
  'status',
  'webhook_subscribed',
  'webhook_subscribed_at',
  'webhook_last_error',
  'scopes',
  'token_expires_at',
  'last_refreshed_at',
  'connected_at',
  'last_error',
].join(',');

/** Loads an Instagram account row that belongs to the user (never another user's). */
export async function getInstagramAccount(userId, { withToken = false } = {}) {
  const params = {
    user_id: `eq.${userId}`,
    status: 'eq.connected',
    select: withToken ? `id,user_id,ig_user_id,username,access_token_encrypted,token_expires_at,status,api_mode` : ACCOUNT_PUBLIC_COLUMNS,
    order: 'connected_at.desc',
  };
  const account = await selectOne('instagram_accounts', params);
  if (!account) return null;
  if (withToken) {
    if (!account.access_token_encrypted) {
      throw new ApiError(409, 'INSTAGRAM_RECONNECT_REQUIRED', 'This Instagram account needs to be reconnected.');
    }
    account.accessToken = decryptSecret(account.access_token_encrypted);
    delete account.access_token_encrypted;
  }
  return account;
}

/**
 * Loads the account and guarantees a usable, fresh token.
 * Expired tokens demand a reconnect; tokens expiring within 7 days are
 * refreshed in place with Meta's official refresh endpoint.
 */
export async function requireInstagramAccount(userId) {
  const account = await getInstagramAccount(userId, { withToken: true });
  if (!account) {
    const expired = await selectOne('instagram_accounts', {
      user_id: `eq.${userId}`,
      status: 'eq.expired',
      select: 'username,last_error',
      order: 'connected_at.desc',
    });
    if (expired) {
      throw new ApiError(
        409,
        'INSTAGRAM_RECONNECT_REQUIRED',
        `The Instagram session${expired.username ? ` for @${expired.username}` : ''} expired. Reconnect the account to continue.`,
        { action: 'connect_instagram' }
      );
    }
    throw new ApiError(409, 'INSTAGRAM_NOT_CONNECTED', 'Connect an Instagram professional account first.', {
      action: 'connect_instagram',
    });
  }

  const expiresAt = account.token_expires_at ? Date.parse(account.token_expires_at) : 0;
  if (expiresAt && expiresAt < Date.now()) {
    await markExpired(account.id, userId, 'The Instagram access token expired.');
    throw new ApiError(409, 'INSTAGRAM_RECONNECT_REQUIRED', 'Your Instagram session expired. Reconnect your account.', {
      action: 'connect_instagram',
    });
  }

  if (account.api_mode !== 'unified' && expiresAt && expiresAt - Date.now() < REFRESH_THRESHOLD_MS) {
    try {
      const refreshed = await refreshLongLivedToken(account.accessToken);
      const newExpiry = new Date(Date.now() + refreshed.expiresIn * 1000).toISOString();
      await update(
        'instagram_accounts',
        { id: `eq.${account.id}`, user_id: `eq.${userId}` },
        {
          access_token_encrypted: encryptSecret(refreshed.accessToken),
          token_expires_at: newExpiry,
          last_refreshed_at: new Date().toISOString(),
          last_error: null,
        }
      );
      account.accessToken = refreshed.accessToken;
      account.token_expires_at = newExpiry;
    } catch (error) {
      if (error.isAuthError) {
        await markExpired(account.id, userId, 'Instagram rejected the stored token.');
        throw new ApiError(409, 'INSTAGRAM_RECONNECT_REQUIRED', 'Your Instagram session expired. Reconnect your account.', {
          action: 'connect_instagram',
        });
      }
      // Non-fatal: keep using the current (still valid) token.
      console.warn('[auth] token refresh failed:', error.name, error.message);
    }
  }

  return account;
}

async function markExpired(accountId, userId, reason) {
  try {
    await update(
      'instagram_accounts',
      { id: `eq.${accountId}`, user_id: `eq.${userId}` },
      { status: 'expired', last_error: reason }
    );
  } catch (error) {
    console.warn('[auth] could not mark account expired:', error.message);
  }
}

/** Confirms a row belongs to the user before it is read or mutated. */
export function assertOwnership(row, userId, resourceName = 'resource') {
  if (!row) throw notFound(`That ${resourceName} does not exist.`);
  if (row.user_id !== userId) throw forbidden();
  return row;
}
