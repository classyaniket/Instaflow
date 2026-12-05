/**
 * Minimal in-memory stand-in for the two services the API talks to:
 *   - Supabase PostgREST + Auth (tables used by the API handlers)
 *   - Instagram Graph API (profile, media, comments, messages, subscriptions)
 *
 * This is test infrastructure only. It enforces the same uniqueness rules the
 * real schema enforces (webhook_events.event_key, the partial unique index for
 * one private reply per comment, messages.ig_message_id) so duplicate handling
 * can be proven rather than assumed.
 */

import { randomUUID } from 'node:crypto';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function conflict(message) {
  return jsonResponse({ code: '23505', message }, 409);
}

/** -1 / 0 / 1, or NaN when the row value is null (PostgREST: null never matches). */
function compare(actual, operand) {
  if (actual === null || actual === undefined) return Number.NaN;
  if (typeof actual === 'number') return actual - Number(operand);
  const left = String(actual);
  const right = String(operand);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** PostgREST `ilike.*foo*` -> case-insensitive contains. */
function ilike(actual, operand) {
  if (actual === null || actual === undefined) return false;
  const pattern = String(operand)
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${pattern}$`, 'i').test(String(actual));
}

function matchesFilters(row, searchParams) {
  const ignored = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);
  for (const [key, value] of searchParams.entries()) {
    if (ignored.has(key)) continue;
    const [operator, ...rest] = value.split('.');
    const operand = rest.join('.');
    const actual = row[key];

    if (operator === 'eq') {
      if (String(actual) !== operand) return false;
    } else if (operator === 'neq') {
      if (String(actual) === operand) return false;
    } else if (operator === 'in') {
      const list = operand.replace(/^\(/, '').replace(/\)$/, '').split(',');
      if (!list.includes(String(actual))) return false;
    } else if (operator === 'is') {
      if (operand === 'null' && actual != null) return false;
      if (operand === 'true' && actual !== true) return false;
      if (operand === 'false' && actual !== false) return false;
    } else if (operator === 'gte') {
      if (!(compare(actual, operand) >= 0)) return false;
    } else if (operator === 'lt') {
      if (!(compare(actual, operand) < 0)) return false;
    } else if (operator === 'ilike') {
      if (!ilike(actual, operand)) return false;
    }
    // Any other operator is not used by the API handlers.
  }
  return true;
}

/** Applies `order=<column>.<asc|desc>` (single column, nulls last). */
function applyOrder(rows, order) {
  if (!order) return rows;
  const [column, direction = 'asc'] = String(order).split('.');
  const factor = direction === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const left = compare(a[column], b[column]);
    if (Number.isNaN(left)) return 1;
    const right = compare(b[column], a[column]);
    if (Number.isNaN(right)) return -1;
    return (left < 0 ? -1 : left > 0 ? 1 : 0) * factor;
  });
}

export function createFakeBackend({
  accounts = [],
  automations = [],
  tables = {},
  comments = {},
  media = {},
  token = 'fixture-token',
  profile = {},
  subscribe = 'ok',
  users = { 'valid-access-token': { id: 'user-1', email: 'creator@example.com', user_metadata: {} } },
} = {}) {
  const db = {
    webhook_events: [...(tables.webhook_events || [])],
    automation_logs: [...(tables.automation_logs || [])],
    notifications: [...(tables.notifications || [])],
    messages: [...(tables.messages || [])],
    conversations: [...(tables.conversations || [])],
    instagram_accounts: accounts.map((account) => ({ ...account })),
    automations: automations.map((automation) => ({ ...automation })),
  };

  const calls = { graphSend: [], graphGet: [], subscribed: [], oauth: [], fetch: [] };
  const outboundMessages = [];

  function findTable(name) {
    if (!db[name]) db[name] = [];
    return db[name];
  }

  /** Supabase Auth: resolves an access token to a user (what requireUser uses). */
  function handleAuthUser(init) {
    const authorization = init.headers?.Authorization || init.headers?.authorization || '';
    const accessToken = String(authorization).replace(/^Bearer\s+/i, '');
    const user = users[accessToken];
    if (!user) return jsonResponse({ message: 'Invalid access token' }, 401);
    return jsonResponse(user);
  }

  function handleSupabase(method, url, rawBody) {
    const parts = url.pathname.split('/').filter(Boolean);
    const table = parts[2];
    const rows = findTable(table);
    const params = url.searchParams;

    if (method === 'GET' || method === 'HEAD') {
      const filtered = applyOrder(
        rows.filter((row) => matchesFilters(row, params)),
        params.get('order')
      );
      const limit = Number(params.get('limit') || 0);
      const offset = Number(params.get('offset') || 0);
      const result = limit > 0 ? filtered.slice(offset, offset + limit) : filtered.slice(offset);
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'Content-Range': `0-0/${filtered.length}` },
        });
      }
      return jsonResponse(result);
    }

    if (method === 'POST') {
      const payload = JSON.parse(rawBody || '[]');
      const incoming = Array.isArray(payload) ? payload : [payload];
      const inserted = [];

      for (const raw of incoming) {
        const row = { id: raw.id || randomUUID(), created_at: raw.created_at || new Date().toISOString(), ...raw };

        if (table === 'webhook_events') {
          if (db.webhook_events.some((event) => event.event_key === row.event_key)) {
            return conflict('duplicate key value violates unique constraint "webhook_events_event_key_key"');
          }
        }
        if (table === 'automation_logs') {
          const clashing = db.automation_logs.some(
            (log) =>
              ['sending', 'sent'].includes(log.status) &&
              ['sending', 'sent'].includes(row.status) &&
              log.instagram_account_id === row.instagram_account_id &&
              log.comment_id === row.comment_id
          );
          if (clashing) {
            return conflict('duplicate key value violates unique constraint "automation_logs_one_successful_reply_per_comment"');
          }
        }
        if (table === 'messages') {
          if (db.messages.some((message) => message.ig_message_id === row.ig_message_id)) {
            return conflict('duplicate key value violates unique constraint "messages_ig_message_id_key"');
          }
        }
        if (table === 'conversations') {
          if (
            db.conversations.some(
              (conversation) =>
                conversation.instagram_account_id === row.instagram_account_id &&
                conversation.participant_igsid === row.participant_igsid
            )
          ) {
            return conflict('duplicate key value violates unique constraint "conversations_account_participant_key"');
          }
        }
        rows.push(row);
        inserted.push(row);
      }
      return jsonResponse(inserted, 201);
    }

    if (method === 'PATCH') {
      const payload = JSON.parse(rawBody || '{}');
      const updated = [];
      for (const row of rows) {
        if (!matchesFilters(row, params)) continue;
        Object.assign(row, payload);
        updated.push(row);
      }
      return jsonResponse(updated);
    }

    if (method === 'DELETE') {
      const removed = [];
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        if (!matchesFilters(rows[index], params)) continue;
        removed.push(rows[index]);
        rows.splice(index, 1);
      }
      return jsonResponse(removed.reverse());
    }

    return jsonResponse({ message: `Unsupported method ${method}` }, 405);
  }

  function handleGraph(method, url, init) {
    const host = url.hostname;
    if (host !== 'graph.instagram.com') return jsonResponse({ error: { message: `Unexpected host ${host}` } }, 400);

    // Unversioned OAuth endpoints.
    if (url.pathname === '/access_token' && method === 'GET') {
      calls.oauth.push({ url: url.toString() });
      return jsonResponse({ access_token: 'long-lived-token', token_type: 'bearer', expires_in: 5_184_000 });
    }

    const segments = url.pathname.split('/').filter(Boolean); // v27.0, <id>, [edge]
    const version = segments[0];
    if (method === 'GET') calls.graphGet.push({ id: segments[1], url: url.toString() });
    const id = segments[1];
    const edge = segments[2];

    if (version !== 'v27.0') {
      return jsonResponse({ error: { message: `Unexpected API version ${version}`, code: 100 } }, 400);
    }

    if (method === 'GET' && !edge) {
      if (id === 'me') {
        return jsonResponse({
          user_id: '17841400000000001',
          username: 'demo_creator',
          account_type: 'MEDIA_CREATOR',
          followers_count: 1200,
          media_count: 12,
          ...profile,
        });
      }
      // Media verification (automations create/update) before comment lookup.
      const mediaItem = media[id];
      if (mediaItem) return jsonResponse(mediaItem);
      const comment = comments[id];
      if (!comment) {
        return jsonResponse(
          { error: { message: 'Unsupported get request. Object does not exist.', type: 'GraphMethodException', code: 100 } },
          400
        );
      }
      return jsonResponse(comment);
    }

    if (method === 'GET' && edge === 'media') {
      return jsonResponse({
        data: Object.values(media),
        paging: { cursors: { after: 'cursor-media-2' } },
      });
    }

    if (method === 'GET' && edge === 'comments') {
      const items = Object.values(comments)
        .filter((comment) => String(comment.media?.id) === String(id))
        .map((comment) => ({
          id: comment.id,
          text: comment.text || '',
          username: comment.username || '',
          timestamp: comment.timestamp || '',
          like_count: comment.like_count || 0,
          replies: { data: comment.replies?.data || [] },
        }));
      return jsonResponse({ data: items, paging: { cursors: { after: 'cursor-comments-2' } } });
    }

    if (method === 'POST' && edge === 'messages') {
      const body = new URLSearchParams(String(init.body || ''));
      const recipient = JSON.parse(body.get('recipient') || '{}');
      const message = JSON.parse(body.get('message') || '{}');
      calls.graphSend.push({ id, recipient, message, authorization: init.headers.Authorization });
      outboundMessages.push({ recipient, message, id });
      return jsonResponse({ message_id: `mid_${outboundMessages.length}`, recipient_id: recipient.comment_id ? 'igsid_1' : recipient.id });
    }

    if (method === 'POST' && edge === 'subscribed_apps') {
      calls.subscribed.push({ id, body: String(init.body || ''), authorization: init.headers.Authorization });
      if (subscribe === 'fail') {
        return jsonResponse({ success: false }, 200);
      }
      if (subscribe === 'reject') {
        return jsonResponse({ error: { message: 'Invalid OAuth access token.', code: 190 } }, 400);
      }
      return jsonResponse({ success: true });
    }

    if (method === 'GET' && edge === 'subscribed_apps') {
      return jsonResponse({ data: [{ subscribed_fields: ['comments', 'messages'] }] });
    }

    return jsonResponse({ error: { message: 'Unsupported Graph path', code: 100 } }, 400);
  }

  globalThis.fetch = async (input, init = {}) => {
    const url =
      input instanceof URL
        ? new URL(input.toString())
        : new URL(typeof input === 'string' ? input : input.url);
    const method = String(init.method || 'GET').toUpperCase();
    calls.fetch.push({ url: url.toString(), method });

    const rawBody = init.body === undefined || init.body === null ? '' : String(init.body);

    if (url.hostname.endsWith('.supabase.co')) {
      // Record and require the credentials, exactly as PostgREST does: a request
      // without an API key is rejected. This catches a key that was renamed,
      // mistyped or left undefined in the client — a fake backend that ignores
      // headers would hide that until production.
      const headers = init.headers || {};
      const call = calls.fetch[calls.fetch.length - 1];
      call.apikey = headers.apikey || '';
      call.authorization = headers.Authorization || headers.authorization || '';
      if (!call.apikey) {
        return jsonResponse({ message: 'No API key found in request', code: 'PGRST301' }, 401);
      }
      if (url.pathname === '/auth/v1/user') return handleAuthUser(init);
      return handleSupabase(method, url, rawBody);
    }

    if (url.hostname === 'api.instagram.com' && url.pathname === '/oauth/access_token') {
      calls.oauth.push({ url: url.toString(), body: rawBody });
      return jsonResponse({
        access_token: 'short-lived-token',
        user_id: '17841400000000001',
        permissions: 'instagram_business_basic,instagram_business_manage_comments,instagram_business_manage_messages',
      });
    }

    return handleGraph(method, url, init);
  };

  return { db, calls, outboundMessages, token };
}
