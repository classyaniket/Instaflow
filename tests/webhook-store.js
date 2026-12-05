/**
 * Minimal in-memory stand-in for the two services the webhook path talks to:
 *   - Supabase PostgREST (tables used by webhook processing)
 *   - Instagram Graph API (comment lookup + private reply + subscriptions)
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
    }
    // Other operators (ilike, gte…) are not used by the webhook path.
  }
  return true;
}

export function createFakeBackend({
  accounts = [],
  automations = [],
  tables = {},
  comments = {},
  token = 'fixture-token',
  profile = {},
  subscribe = 'ok',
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

  function handleSupabase(method, url, rawBody) {
    const parts = url.pathname.split('/').filter(Boolean);
    const table = parts[2];
    const rows = findTable(table);
    const params = url.searchParams;

    if (method === 'GET' || method === 'HEAD') {
      const filtered = rows.filter((row) => matchesFilters(row, params));
      const limit = Number(params.get('limit') || 0);
      const result = limit > 0 ? filtered.slice(0, limit) : filtered;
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
      const comment = comments[id];
      if (!comment) {
        return jsonResponse(
          { error: { message: 'Unsupported get request. Object does not exist.', type: 'GraphMethodException', code: 100 } },
          400
        );
      }
      return jsonResponse(comment);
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

    if (url.hostname.endsWith('.supabase.co')) return handleSupabase(method, url, rawBody);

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
