/**
 * Global search across the user's own data.
 * Debounced, RLS-scoped and never calls Instagram unless media search is used.
 */

import { api } from '../api-client.js';
import { db } from '../supabase.js';
import { currentUser } from '../auth.js';
import { esc, icon, debounce, truncate, relativeTime } from '../utilities.js';
import { skeletonRows } from '../components/loading.js';
import { toastError } from '../components/toast.js';
import { renderEmpty } from '../components/empty-state.js';

const MIN_QUERY = 2;

function resultRow({ href, title, subtitle, meta, badge = '' }) {
  return `<a class="conversation-item" href="${esc(href)}" data-link style="text-decoration:none">
    <span class="conversation-meta">
      <span class="conversation-top">
        <span class="conversation-name">${esc(title)}</span>
        ${badge}
        <span class="conversation-time">${esc(meta || '')}</span>
      </span>
      <span class="conversation-preview">${esc(truncate(subtitle || '', 110))}</span>
    </span>
  </a>`;
}

function section(title, bodyHtml, count) {
  return `<div class="card">
    <div class="card-header"><h2 class="card-title">${esc(title)}</h2><span class="badge">${count}</span></div>
    ${bodyHtml}
  </div>`;
}

export default async function renderSearch({ root }) {
  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Search</h1>
        <p class="page-description">Search your automations, conversations, activity and media.</p>
      </div>
    </div>
    <div class="card card-pad">
      <label class="field-label" for="search-input">Search term</label>
      <div class="row" style="margin-top:var(--space-2)">
        <input class="input" id="search-input" type="search" placeholder="e.g. link, price, @username"
          autocomplete="off" aria-describedby="search-hint">
        <button class="btn btn-secondary" type="button" data-search-media>${icon('film', { size: 15 })} Search media</button>
      </div>
      <p class="helper-text" id="search-hint">Automations and conversations search instantly. Media search asks Instagram.</p>
    </div>
    <div id="search-results"></div>
  </div>`;

  const input = root.querySelector('#search-input');
  const results = root.querySelector('#search-results');
  const user = currentUser();

  async function search(term) {
    if (term.length < MIN_QUERY) {
      results.innerHTML = `<div class="card"><div class="empty-state">
        <div class="empty-state-icon">${icon('search', { size: 20 })}</div>
        <h3>Start typing to search</h3>
        <p>Enter at least ${MIN_QUERY} characters. Results come only from your own data.</p></div></div>`;
      return;
    }

    results.innerHTML = skeletonRows(2);
    const safeTerm = term.replace(/[%,()]/g, ' ').trim();

    try {
      const [automations, conversations, activity] = await Promise.all([
        api.listAutomations({ q: safeTerm, limit: 8 }).catch(() => ({ automations: [] })),
        db
          .select('conversations', {
            user_id: `eq.${user.id}`,
            participant_username: `ilike.*${safeTerm}*`,
            select: 'id,participant_username,last_message_preview,last_message_at',
            order: 'last_message_at.desc',
            limit: 8,
          })
          .catch(() => []),
        db
          .select('automation_logs', {
            user_id: `eq.${user.id}`,
            or: `(comment_text.ilike.*${safeTerm}*,commenter_username.ilike.*${safeTerm}*)`,
            select: 'id,automation_id,comment_text,commenter_username,status,created_at',
            order: 'created_at.desc',
            limit: 8,
          })
          .catch(() => []),
      ]);

      const blocks = [];

      blocks.push(
        section(
          'Automations',
          automations.automations?.length
            ? `<div>${automations.automations
                .map((item) =>
                  resultRow({
                    href: `/automations/${item.id}`,
                    title: item.name,
                    subtitle: `Keywords: ${(item.keywords || []).join(', ')}`,
                    meta: item.is_active ? 'Active' : 'Paused',
                    badge: item.is_active ? '<span class="badge badge-success">Active</span>' : '',
                  })
                )
                .join('')}</div>`
            : `<div class="card-body text-sm text-muted">No automations matched.</div>`,
          automations.automations?.length || 0
        )
      );

      blocks.push(
        section(
          'Conversations',
          conversations.length
            ? `<div>${conversations
                .map((item) =>
                  resultRow({
                    href: `/inbox/${item.id}`,
                    title: item.participant_username ? `@${item.participant_username}` : 'Instagram user',
                    subtitle: item.last_message_preview || '',
                    meta: relativeTime(item.last_message_at),
                  })
                )
                .join('')}</div>`
            : `<div class="card-body text-sm text-muted">No conversations matched.</div>`,
          conversations.length
        )
      );

      blocks.push(
        section(
          'Activity',
          activity.length
            ? `<div>${activity
                .map((item) =>
                  resultRow({
                    href: item.automation_id ? `/automations/${item.automation_id}` : '/home',
                    title: item.commenter_username ? `@${item.commenter_username}` : 'Commenter',
                    subtitle: item.comment_text || '',
                    meta: `${item.status} · ${relativeTime(item.created_at)}`,
                  })
                )
                .join('')}</div>`
            : `<div class="card-body text-sm text-muted">No activity matched.</div>`,
          activity.length
        )
      );

      results.innerHTML = `<div class="stack-lg">${blocks.join('')}</div>`;
    } catch (error) {
      toastError(error.message);
      results.innerHTML = `<div class="alert alert-danger"><div>${esc(error.message)}</div></div>`;
    }
  }

  input.addEventListener(
    'input',
    debounce((event) => search(event.target.value.trim()), 320)
  );

  root.querySelector('[data-search-media]').addEventListener('click', async (event) => {
    const term = input.value.trim();
    if (term.length < MIN_QUERY) {
      renderEmpty(results, {
        iconName: 'search',
        title: 'Type a search term',
        description: 'Media search needs at least two characters.',
      });
      return;
    }
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const media = await api.getMedia({ limit: 50 });
      const matches = media.media.filter(
        (item) =>
          (item.caption || '').toLowerCase().includes(term.toLowerCase()) ||
          item.mediaProductType?.toLowerCase().includes(term.toLowerCase())
      );
      results.innerHTML = `<div class="stack-lg">${section(
        'Media',
        matches.length
          ? `<div>${matches
              .map((item) =>
                resultRow({
                  href: `/automations/new?media_id=${encodeURIComponent(item.id)}`,
                  title: truncate(item.caption || 'Untitled media', 60),
                  subtitle: `${item.mediaProductType || item.mediaType} · ${item.commentsCount} comments`,
                  meta: item.timestamp ? relativeTime(item.timestamp) : '',
                })
              )
              .join('')}</div>`
          : `<div class="card-body text-sm text-muted">No media matched in the ${media.media.length} most recent items.</div>`,
        matches.length
      )}</div>`;
    } catch (error) {
      toastError(error.message);
    } finally {
      button.disabled = false;
    }
  });

  if (input) search(input.value.trim());
}
