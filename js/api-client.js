/**
 * Typed wrapper around InstaFlow's serverless API.
 * Every request carries the Supabase access token; the server never trusts
 * anything else from the browser.
 */

import { ensureFreshSession, signOutLocal } from './supabase.js';

export class ApiError extends Error {
  constructor(message, { status = 500, code = 'API_ERROR', details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.fields = details?.fields || null;
  }
}

async function request(path, { method = 'GET', body, timeoutMs = 25_000, allowAnonymous = false } = {}) {
  const session = await ensureFreshSession();
  if (!session && !allowAnonymous) {
    throw new ApiError('Please sign in again to continue.', { status: 401, code: 'UNAUTHORIZED' });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new ApiError('The request timed out. Please try again.', { status: 504, code: 'TIMEOUT' });
    }
    throw new ApiError('Network error. Check your connection and try again.', { status: 0, code: 'NETWORK' });
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (response.status === 401) {
    await signOutLocal();
    if (!allowAnonymous) {
      window.location.replace(`/login.html?next=${encodeURIComponent(window.location.pathname)}`);
    }
    throw new ApiError('Your session expired. Please sign in again.', { status: 401, code: 'UNAUTHORIZED' });
  }

  if (!response.ok || !payload?.ok) {
    throw new ApiError(payload?.error?.message || `Request failed (${response.status}).`, {
      status: response.status,
      code: payload?.error?.code || 'API_ERROR',
      details: payload?.error?.details || null,
    });
  }

  return payload.data;
}

export const api = {
  /* Instagram connection */
  connectInstagram: () => request('/api/auth/instagram-connect', { method: 'POST', body: {} }),
  disconnectInstagram: () => request('/api/auth/disconnect', { method: 'POST', body: {} }),
  getAccount: () => request('/api/instagram/get-account'),

  /* Instagram data */
  getMedia: ({ limit = 24, after } = {}) =>
    request(`/api/instagram/get-media?limit=${limit}${after ? `&after=${encodeURIComponent(after)}` : ''}`),
  getComments: (mediaId, { limit = 50, after } = {}) =>
    request(
      `/api/instagram/get-comments?media_id=${encodeURIComponent(mediaId)}&limit=${limit}${
        after ? `&after=${encodeURIComponent(after)}` : ''
      }`
    ),
  createPrivateReply: (commentId, text) =>
    request('/api/instagram/create-private-reply', { method: 'POST', body: { comment_id: commentId, text } }),
  subscribeWebhooks: () => request('/api/instagram/subscribe-webhooks', { method: 'POST', body: {} }),
  getWebhookSubscription: () => request('/api/instagram/subscribe-webhooks'),

  sendMessage: (conversationId, text) =>
    request('/api/instagram/send-message', {
      method: 'POST',
      body: { conversation_id: conversationId, text },
    }),

  /* Automations */
  listAutomations: (params = {}) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
    }
    const query = search.toString();
    return request(`/api/automations/list${query ? `?${query}` : ''}`);
  },
  createAutomation: (payload) => request('/api/automations/create', { method: 'POST', body: payload }),
  updateAutomation: (payload) => request('/api/automations/update', { method: 'POST', body: payload }),
  deleteAutomation: (id) => request('/api/automations/delete', { method: 'POST', body: { id } }),
  toggleAutomation: (id, isActive) =>
    request('/api/automations/toggle', {
      method: 'POST',
      body: { id, ...(typeof isActive === 'boolean' ? { is_active: isActive } : {}) },
    }),

  /* Analytics */
  analyticsOverview: (range = '30d') => request(`/api/analytics/overview?range=${encodeURIComponent(range)}`),
};

export { request };
