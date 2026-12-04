/** Reels: media from the official API, with per-media automation state. */

import { getMedia, getComments, sendPrivateReply } from '../instagram.js';
import { getConnectedAccount } from '../state.js';
import { esc, icon, formatNumber, formatDate, safeImageUrl, truncate } from '../utilities.js';
import { skeletonCards, setButtonLoading } from '../components/loading.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { openModal } from '../components/modal.js';
import { renderEmpty } from '../components/empty-state.js';

function mediaFigure(item) {
  const src = safeImageUrl(item.thumbnailUrl || item.mediaUrl);
  if (!src) {
    return `<div class="media-placeholder">${icon('image', { size: 22 })}<span>No preview available</span></div>`;
  }
  return `<img class="media-thumb" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer"
    onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'media-placeholder',textContent:'Preview unavailable'}))">`;
}

function mediaCard(item) {
  const badge =
    item.automations.active > 0
      ? `<span class="badge badge-success badge-dot media-count-badge">${item.automations.active} active</span>`
      : item.automations.total > 0
        ? `<span class="badge media-count-badge">${item.automations.total} paused</span>`
        : '';
  return `<article class="media-card">
    <div class="media-figure">
      ${mediaFigure(item)}
      <span class="badge media-type-badge">${esc(item.mediaProductType || item.mediaType || 'MEDIA')}</span>
      ${badge}
    </div>
    <div class="media-body">
      <p class="media-caption">${esc(item.caption ? truncate(item.caption, 110) : 'No caption')}</p>
      <div class="media-meta">
        <span>${icon('message', { size: 13 })} ${formatNumber(item.commentsCount)}</span>
        <span>${formatDate(item.timestamp)}</span>
      </div>
      <div class="media-actions">
        <button class="btn btn-secondary btn-sm" type="button" data-details="${esc(item.id)}">Comments</button>
        <a class="btn btn-ghost btn-sm" href="/automations/new?media_id=${encodeURIComponent(item.id)}" data-link>Automate</a>
      </div>
    </div>
  </article>`;
}

function openCommentsModal(mediaId) {
  const modal = openModal({
    title: 'Comments',
    wide: true,
    body: `<div id="comments-host"><div class="skeleton skeleton-line" style="width:60%"></div>
      <div class="skeleton skeleton-line" style="width:90%"></div></div>`,
    footer: `<a class="btn btn-primary btn-sm" href="/automations/new?media_id=${encodeURIComponent(mediaId)}" data-link>
      ${icon('plus', { size: 15 })} Create automation</a>
      <button class="btn btn-secondary btn-sm" type="button" data-close>Close</button>`,
  });

  const host = modal.element.querySelector('#comments-host');

  async function load() {
    try {
      const { comments } = await getComments(mediaId);
      if (!comments.length) {
        renderEmpty(host, {
          iconName: 'message',
          title: 'No comments yet',
          description: 'Comments appear here as Instagram reports them for this media.',
        });
        return;
      }
      host.innerHTML = `<div class="comment-list">${comments
        .map((comment) => {
          const handling = comment.handling;
          const status = handling
            ? `<span class="badge ${handling.status === 'sent' ? 'badge-success' : handling.status === 'failed' ? 'badge-danger' : ''}">${esc(handling.status)}</span>`
            : '';
          return `<div class="comment-item" data-comment="${esc(comment.id)}">
            <div class="comment-head">
              <span class="avatar" style="width:26px;height:26px;font-size:11px">${esc(
                (comment.username || '?').slice(0, 2).toUpperCase()
              )}</span>
              <span class="comment-author">@${esc(comment.username || 'unknown')}</span>
              <span class="text-xs text-muted">${esc(formatDate(comment.timestamp))}</span>
              ${status}
            </div>
            <div class="comment-text">${esc(comment.text)}</div>
            <div class="comment-foot">
              ${
                handling?.status === 'sent'
                  ? '<span class="text-xs text-muted">Private reply already sent — Meta allows one per comment.</span>'
                  : `<button class="btn btn-secondary btn-sm" type="button" data-reply="${esc(comment.id)}">Send private reply</button>`
              }
            </div>
            <div data-reply-form="${esc(comment.id)}" hidden style="margin-top:var(--space-3)">
              <label class="field-label" for="reply-${esc(comment.id)}">Private reply text</label>
              <textarea class="textarea" id="reply-${esc(comment.id)}" maxlength="900"
                placeholder="Thanks for commenting! Here is the link you asked for."></textarea>
              <div class="row" style="margin-top:var(--space-2);justify-content:flex-end">
                <button class="btn btn-ghost btn-sm" type="button" data-cancel-reply="${esc(comment.id)}">Cancel</button>
                <button class="btn btn-primary btn-sm" type="button" data-send-reply="${esc(comment.id)}">Send reply</button>
              </div>
            </div>
          </div>`;
        })
        .join('')}</div>`;

      host.querySelectorAll('[data-reply]').forEach((button) => {
        button.addEventListener('click', () => {
          const id = button.dataset.reply;
          host.querySelector(`[data-reply-form="${CSS.escape(id)}"]`).hidden = false;
          host.querySelector(`#reply-${CSS.escape(id)}`)?.focus();
        });
      });

      host.querySelectorAll('[data-cancel-reply]').forEach((button) => {
        button.addEventListener('click', () => {
          host.querySelector(`[data-reply-form="${CSS.escape(button.dataset.cancelReply)}"]`).hidden = true;
        });
      });

      host.querySelectorAll('[data-send-reply]').forEach((button) => {
        button.addEventListener('click', async () => {
          const id = button.dataset.sendReply;
          const textarea = host.querySelector(`#reply-${CSS.escape(id)}`);
          const text = textarea.value.trim();
          if (!text) {
            toastError('Write a reply first.');
            textarea.focus();
            return;
          }
          setButtonLoading(button, true);
          try {
            await sendPrivateReply(id, text);
            toastSuccess('Private reply sent.');
            await load();
          } catch (error) {
            toastError(error.message);
          } finally {
            setButtonLoading(button, false);
          }
        });
      });
    } catch (error) {
      host.innerHTML = `<div class="alert alert-danger"><div><div class="alert-title">Could not load comments</div>
        <div>${esc(error.message)}</div></div></div>`;
    }
  }

  load();
}

export default async function renderReels({ root }) {
  const account = getConnectedAccount();

  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Reels &amp; media</h1>
        <p class="page-description">Media from your connected Instagram account. Only items the official API returns are shown.</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary" type="button" data-refresh>${icon('refresh', { size: 16 })} Refresh</button>
        <a class="btn btn-primary" href="/automations/new" data-link>${icon('plus', { size: 16 })} New automation</a>
      </div>
    </div>
    <div id="reels-alert"></div>
    <div id="media-host">${skeletonCards(6, 260)}</div>
    <div id="media-more" class="row" style="justify-content:center"></div>
  </div>`;

  const host = root.querySelector('#media-host');
  const moreHost = root.querySelector('#media-more');
  const alertHost = root.querySelector('#reels-alert');

  if (!account) {
    alertHost.innerHTML = `<div class="alert alert-warning"><span>${icon('alert', { size: 18 })}</span>
      <div><div class="alert-title">Connect Instagram to load media</div>
      <div>Reels are read with your Instagram professional account's permission. Nothing is simulated.</div></div></div>`;
    renderEmpty(host, {
      iconName: 'instagram',
      title: 'No connected account',
      description: 'Connect an Instagram professional account in Settings to browse media.',
      actionLabel: 'Go to settings',
      actionHref: '/settings',
    });
    return;
  }

  let cursor = null;
  let loading = false;

  async function load({ append = false } = {}) {
    if (loading) return;
    loading = true;
    if (!append) host.innerHTML = skeletonCards(6, 260);
    try {
      const result = await getMedia({ limit: 24, after: cursor || undefined });
      cursor = result.nextCursor;

      if (!append) {
        if (!result.media.length) {
          renderEmpty(host, {
            iconName: 'film',
            title: 'No media found',
            description: 'Instagram returned no media for this account. Publish a reel or post, then refresh.',
          });
          moreHost.innerHTML = '';
          return;
        }
        host.innerHTML = `<div class="media-grid">${result.media.map(mediaCard).join('')}</div>`;
      } else {
        host.querySelector('.media-grid')?.insertAdjacentHTML('beforeend', result.media.map(mediaCard).join(''));
      }

      moreHost.innerHTML = result.hasMore
        ? '<button class="btn btn-secondary btn-sm" type="button" data-more>Load more</button>'
        : '';
      moreHost.querySelector('[data-more]')?.addEventListener('click', () => load({ append: true }));

      host.querySelectorAll('[data-details]').forEach((button) => {
        button.addEventListener('click', () => openCommentsModal(button.dataset.details));
      });
    } catch (error) {
      if (!append) {
        host.innerHTML = `<div class="alert alert-danger"><div><div class="alert-title">Instagram error</div>
          <div>${esc(error.message)}</div></div></div>`;
      }
      toastError(error.message);
    } finally {
      loading = false;
    }
  }

  root.querySelector('[data-refresh]').addEventListener('click', () => {
    cursor = null;
    load();
  });

  await load();

  // Refresh action keeps badges accurate after automations change elsewhere.
}
