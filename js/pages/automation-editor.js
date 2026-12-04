/**
 * Automation editor (create + edit) and the automation detail view with real
 * execution history.
 */

import { api } from '../api-client.js';
import { getProfile } from '../auth.js';
import {
  MATCHING_RULES,
  ruleLabel,
  getAutomation,
  getAutomationLogs,
  getMedia,
} from '../instagram.js';
import { navigate } from '../router.js';
import {
  esc,
  icon,
  formatDate,
  relativeTime,
  safeImageUrl,
  truncate,
  parseQuery,
  debounce,
} from '../utilities.js';
import { setButtonLoading, skeletonRows } from '../components/loading.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { renderEmpty } from '../components/empty-state.js';

const MAX_KEYWORDS = 12;

/* ------------------------------- Editor ---------------------------------- */

export default async function renderAutomationEditor({ root, params, query }) {
  const isEdit = Boolean(params?.id);
  const preselectedMedia = query?.media_id || parseQuery().media_id || '';

  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">${isEdit ? 'Edit automation' : 'New automation'}</h1>
        <p class="page-description">Choose a reel, set the comment keywords, and write the private reply.</p>
      </div>
      <div class="page-actions">
        <a class="btn btn-ghost" href="/automations" data-link>Cancel</a>
      </div>
    </div>
    <div id="editor-host">${skeletonRows(3)}</div>
  </div>`;

  const host = root.querySelector('#editor-host');

  let automation = null;
  if (isEdit) {
    try {
      automation = await getAutomation(params.id);
      if (!automation) {
        host.innerHTML = `<div class="card"><div class="empty-state"><h3>Automation not found</h3>
          <p>It may have been deleted.</p><a class="btn btn-secondary btn-sm" href="/automations" data-link>Back to automations</a></div></div>`;
        return;
      }
    } catch (error) {
      host.innerHTML = `<div class="alert alert-danger"><div><div class="alert-title">Could not load automation</div>
        <div>${esc(error.message)}</div></div></div>`;
      return;
    }
  }

  const defaults = getProfile()?.automation_prefs || {};
  const defaultRule = MATCHING_RULES.some((rule) => rule.value === defaults.default_matching_rule)
    ? defaults.default_matching_rule
    : 'any';

  const state = {
    name: automation?.name || '',
    mediaId: automation?.media_id || preselectedMedia,
    keywords: Array.isArray(automation?.keywords) ? [...automation.keywords] : [],
    matchingRule: automation?.matching_rule || defaultRule,
    replyText: automation?.reply_text || '',
    resourceUrl: automation?.resource_url || defaults.default_resource_url || '',
    isActive: Boolean(automation?.is_active),
  };

  host.innerHTML = `<form class="editor-layout" novalidate>
    <div class="stack-lg">
      <section class="card">
        <div class="editor-section">
          <div class="field">
            <label class="field-label" for="automation-name">Automation name</label>
            <input class="input" id="automation-name" name="name" maxlength="80" required
              placeholder="e.g. Reel #12 — link request" value="${esc(state.name)}" autocomplete="off">
            <div class="field-error" data-error="name" hidden></div>
          </div>

          <div class="field">
            <span class="field-label">Instagram media</span>
            <p class="field-hint">Only media from your connected account can be automated.</p>
            <div class="row">
              <button class="btn btn-secondary btn-sm" type="button" data-load-media>${icon('film', { size: 15 })} Load my media</button>
              <span class="text-xs text-muted" data-media-label>${state.mediaId ? `Selected: ${esc(state.mediaId)}` : 'No media selected'}</span>
            </div>
            <div class="media-picker" data-media-picker hidden></div>
            <div class="field-error" data-error="media_id" hidden></div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="editor-section">
          <div class="field">
            <label class="field-label" for="keyword-input">Comment keywords</label>
            <p class="field-hint">Press Enter or comma to add. Up to ${MAX_KEYWORDS} keywords.</p>
            <div class="keyword-input-wrap" data-keyword-wrap>
              <input class="keyword-input" id="keyword-input" type="text" placeholder="link, price, guide" autocomplete="off"
                maxlength="60" aria-describedby="keyword-help">
            </div>
            <div class="field-error" data-error="keywords" hidden></div>
          </div>

          <fieldset class="field">
            <legend>Matching rule</legend>
            <div class="stack">
              ${MATCHING_RULES.map(
                (rule) => `<label class="radio-card ${state.matchingRule === rule.value ? 'is-selected' : ''}" data-rule-card="${rule.value}">
                  <input type="radio" name="matching_rule" value="${rule.value}" ${
                    state.matchingRule === rule.value ? 'checked' : ''
                  }>
                  <span>
                    <span class="radio-card-title">${esc(rule.title)}</span>
                    <span class="radio-card-hint" style="display:block">${esc(rule.hint)}</span>
                  </span>
                </label>`
              ).join('')}
            </div>
          </fieldset>
        </div>
      </section>

      <section class="card">
        <div class="editor-section">
          <div class="field">
            <label class="field-label" for="reply-text">Private reply text</label>
            <textarea class="textarea" id="reply-text" maxlength="900" required
              placeholder="Thanks for commenting! Here is the link you asked for.">${esc(state.replyText)}</textarea>
            <div class="row-between">
              <span class="field-hint">Instagram limits private replies to 1000 characters.</span>
              <span class="field-hint" data-counter>0/900</span>
            </div>
            <div class="field-error" data-error="reply_text" hidden></div>
          </div>

          <div class="field">
            <label class="field-label" for="resource-url">Resource link <span class="text-muted">(optional)</span></label>
            <input class="input" id="resource-url" type="url" inputmode="url" placeholder="https://example.com/guide"
              value="${esc(state.resourceUrl)}">
            <p class="field-hint">Must be a full https:// link. It is appended to the private reply.</p>
            <div class="field-error" data-error="resource_url" hidden></div>
          </div>
        </div>
      </section>
    </div>

    <aside class="stack-lg editor-sticky">
      <div class="card">
        <div class="card-header"><h2 class="card-title">Preview</h2></div>
        <div class="card-body stack">
          <div class="preview-bubble" data-preview>Write a reply to preview it.</div>
          <div class="row-between">
            <span class="text-xs text-muted">Status</span>
            <span class="badge" data-status-badge>${state.isActive ? 'Active' : 'Draft'}</span>
          </div>
          <label class="checkbox-row text-sm">
            <input type="checkbox" data-active-toggle ${state.isActive ? 'checked' : ''}>
            <span>Activate immediately<br><span class="text-xs text-muted">Requires keywords and reply text.</span></span>
          </label>
        </div>
        <div class="card-footer stack">
          <button class="btn btn-primary btn-block" type="submit" data-save>
            ${isEdit ? 'Save changes' : 'Create automation'}
          </button>
          <button class="btn btn-secondary btn-block" type="button" data-save-draft>Save as draft</button>
          <p class="helper-text">Instagram approval is never guaranteed. Check execution history after activation.</p>
        </div>
      </div>
    </aside>
  </form>`;

  const form = host.querySelector('form');
  const nameInput = form.querySelector('#automation-name');
  const keywordInput = form.querySelector('#keyword-input');
  const keywordWrap = form.querySelector('[data-keyword-wrap]');
  const replyText = form.querySelector('#reply-text');
  const resourceInput = form.querySelector('#resource-url');
  const preview = form.querySelector('[data-preview]');
  const counter = form.querySelector('[data-counter]');
  const statusBadge = form.querySelector('[data-status-badge]');
  const activeToggle = form.querySelector('[data-active-toggle]');
  const mediaLabel = form.querySelector('[data-media-label]');
  const mediaPicker = form.querySelector('[data-media-picker]');

  const FIELD_INPUT_IDS = { name: 'automation-name', reply_text: 'reply-text', resource_url: 'resource-url' };

  function showError(field, message) {
    const node = form.querySelector(`[data-error="${field}"]`);
    if (!node) return;
    if (message) {
      node.textContent = message;
      node.hidden = false;
      const inputId = FIELD_INPUT_IDS[field];
      if (inputId) form.querySelector(`#${inputId}`)?.setAttribute('aria-invalid', 'true');
    } else {
      node.hidden = true;
      node.textContent = '';
    }
  }

  function clearErrors() {
    form.querySelectorAll('[data-error]').forEach((node) => {
      node.hidden = true;
      node.textContent = '';
    });
    form.querySelectorAll('[aria-invalid]').forEach((node) => node.removeAttribute('aria-invalid'));
  }

  function renderKeywords() {
    keywordWrap.querySelectorAll('.chip').forEach((chip) => chip.remove());
    state.keywords.forEach((keyword, index) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.innerHTML = `<span>${esc(keyword)}</span><button type="button" aria-label="Remove ${esc(keyword)}">&times;</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        state.keywords.splice(index, 1);
        renderKeywords();
        updatePreview();
      });
      keywordWrap.insertBefore(chip, keywordInput);
    });
  }

  function addKeyword(raw) {
    const value = raw.replace(/\s+/g, ' ').trim();
    if (!value) return;
    if (value.length > 60) {
      toastError('Keywords must be 60 characters or fewer.');
      return;
    }
    if (state.keywords.length >= MAX_KEYWORDS) {
      toastError(`Use at most ${MAX_KEYWORDS} keywords.`);
      return;
    }
    if (state.keywords.some((keyword) => keyword.toLowerCase() === value.toLowerCase())) return;
    state.keywords.push(value);
    renderKeywords();
    updatePreview();
  }

  function updatePreview() {
    const text = replyText.value.trim();
    const url = resourceInput.value.trim();
    if (!text && !url) {
      preview.textContent = 'Write a reply to preview it.';
    } else {
      preview.innerHTML = `${esc(text)}${
        url ? `<a class="preview-url" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>` : ''
      }`;
    }
    counter.textContent = `${replyText.value.length}/900`;
    statusBadge.textContent = activeToggle.checked ? 'Active' : 'Draft';
    statusBadge.className = `badge ${activeToggle.checked ? 'badge-success badge-dot' : ''}`;
  }

  keywordInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addKeyword(keywordInput.value);
      keywordInput.value = '';
    } else if (event.key === 'Backspace' && !keywordInput.value && state.keywords.length) {
      state.keywords.pop();
      renderKeywords();
      updatePreview();
    }
  });
  keywordInput.addEventListener('blur', () => {
    if (keywordInput.value.trim()) {
      addKeyword(keywordInput.value);
      keywordInput.value = '';
    }
  });

  form.querySelectorAll('input[name="matching_rule"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      state.matchingRule = radio.value;
      form.querySelectorAll('[data-rule-card]').forEach((card) => {
        card.classList.toggle('is-selected', card.dataset.ruleCard === radio.value);
      });
    });
  });

  replyText.addEventListener('input', updatePreview);
  resourceInput.addEventListener('input', updatePreview);
  activeToggle.addEventListener('change', updatePreview);

  const onLoadMedia = debounce(async () => {
    mediaPicker.hidden = false;
    mediaPicker.innerHTML = '<div class="skeleton" style="height:90px;border-radius:12px"></div>'.repeat(4);
    try {
      const result = await getMedia({ limit: 24 });
      if (!result.media.length) {
        mediaPicker.innerHTML = `<p class="text-sm text-muted">Instagram returned no media for this account.</p>`;
        return;
      }
      mediaPicker.innerHTML = result.media
        .map((item) => {
          const src = safeImageUrl(item.thumbnailUrl || item.mediaUrl);
          return `<button class="media-option ${item.id === state.mediaId ? 'is-selected' : ''}" type="button"
            data-media="${esc(item.id)}" title="${esc(truncate(item.caption || item.id, 80))}">
            ${src ? `<img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="media-placeholder" style="font-size:10px">No preview</span>`}
          </button>`;
        })
        .join('');

      mediaPicker.querySelectorAll('[data-media]').forEach((option) => {
        option.addEventListener('click', () => {
          state.mediaId = option.dataset.media;
          mediaPicker.querySelectorAll('[data-media]').forEach((node) => node.classList.remove('is-selected'));
          option.classList.add('is-selected');
          mediaLabel.textContent = `Selected: ${state.mediaId}`;
          showError('media_id', null);
        });
      });
    } catch (error) {
      mediaPicker.innerHTML = `<p class="text-sm" style="color:var(--color-danger)">${esc(error.message)}</p>`;
    }
  }, 50);

  form.querySelector('[data-load-media]').addEventListener('click', () => onLoadMedia());

  async function submit({ asDraft }) {
    clearErrors();
    const name = nameInput.value.trim();
    const reply = replyText.value.trim();
    const url = resourceInput.value.trim();

    if (!name) return showError('name', 'Give this automation a name.');
    if (!state.mediaId) return showError('media_id', 'Choose an Instagram media item.');
    if (!state.keywords.length) return showError('keywords', 'Add at least one keyword.');
    if (!asDraft && !reply) return showError('reply_text', 'Write the private reply text.');
    if (url && !/^https:\/\/[^\s]+$/i.test(url)) return showError('resource_url', 'Use a full https:// URL.');

    const payload = {
      name,
      media_id: state.mediaId,
      keywords: state.keywords,
      matching_rule: state.matchingRule,
      reply_text: reply,
      resource_url: url || null,
      is_active: !asDraft && activeToggle.checked,
    };

    const saveButton = form.querySelector('[data-save]');
    const draftButton = form.querySelector('[data-save-draft]');
    const button = asDraft ? draftButton : saveButton;
    setButtonLoading(button, true);
    saveButton.disabled = true;
    draftButton.disabled = true;

    try {
      if (isEdit) {
        await api.updateAutomation({ ...payload, id: params.id });
        toastSuccess('Automation saved.');
        navigate(`/automations/${params.id}`);
      } else {
        const result = await api.createAutomation(payload);
        toastSuccess(payload.is_active ? 'Automation created and activated.' : 'Automation saved.');
        navigate(`/automations/${result.automation.id}`);
      }
    } catch (error) {
      if (error.fields) {
        Object.entries(error.fields).forEach(([field, message]) => showError(field, message));
      }
      toastError(error.message);
    } finally {
      setButtonLoading(button, false);
      saveButton.disabled = false;
      draftButton.disabled = false;
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit({ asDraft: false });
  });
  form.querySelector('[data-save-draft]').addEventListener('click', () => submit({ asDraft: true }));

  renderKeywords();
  updatePreview();
  if (state.mediaId) mediaLabel.textContent = `Selected: ${state.mediaId}`;
}

/* ------------------------------- Detail ---------------------------------- */

export async function renderAutomationDetail({ root, params }) {
  root.innerHTML = `<div class="page" id="detail-page">
    <div class="row-between">
      <div class="skeleton skeleton-line" style="width:220px;height:22px"></div>
    </div>
    ${skeletonRows(3)}
  </div>`;

  const page = root.querySelector('#detail-page');
  let automation;
  try {
    automation = await getAutomation(params.id);
  } catch (error) {
    page.innerHTML = `<div class="alert alert-danger"><div><div class="alert-title">Could not load automation</div>
      <div>${esc(error.message)}</div></div></div>`;
    return;
  }

  if (!automation) {
    renderEmpty(page, {
      iconName: 'zap',
      title: 'Automation not found',
      description: 'It may have been deleted.',
      actionLabel: 'Back to automations',
      actionHref: '/automations',
    });
    return;
  }

  page.innerHTML = `<div class="page-header">
      <div>
        <div class="row" style="gap:var(--space-2)">
          <a class="text-sm text-muted" href="/automations" data-link>Automations</a>
          ${icon('chevron', { size: 14 })}
          <span class="text-sm">${esc(automation.name)}</span>
        </div>
        <h1 class="page-title" style="margin-top:var(--space-2)">${esc(automation.name)}</h1>
        <p class="page-description">${esc(ruleLabel(automation.matching_rule))} · ${automation.keywords.length} keywords</p>
      </div>
      <div class="page-actions">
        <label class="switch" title="${automation.is_active ? 'Pause' : 'Activate'}">
          <input type="checkbox" data-detail-toggle ${automation.is_active ? 'checked' : ''}
            aria-label="Toggle automation">
          <span class="switch-track"></span>
        </label>
        <a class="btn btn-secondary" href="/automations/${esc(automation.id)}/edit" data-link>${icon('edit', { size: 15 })} Edit</a>
        <button class="btn btn-danger-soft" type="button" data-detail-delete>${icon('trash', { size: 15 })} Delete</button>
      </div>
    </div>

    <div class="two-column">
      <div class="stack-lg">
        <div class="card">
          <div class="card-header"><h2 class="card-title">Private reply</h2>
            <span class="badge ${automation.is_active ? 'badge-success badge-dot' : ''}">${automation.is_active ? 'Active' : 'Paused'}</span>
          </div>
          <div class="card-body stack">
            <div class="preview-bubble">${esc(automation.reply_text)}${
              automation.resource_url
                ? `<a class="preview-url" href="${esc(automation.resource_url)}" target="_blank" rel="noopener noreferrer">${esc(automation.resource_url)}</a>`
                : ''
            }</div>
            <div>
              <div class="text-xs text-muted" style="margin-bottom:6px">Keywords</div>
              <div class="automation-keywords">${automation.keywords
                .map((keyword) => `<span class="chip">${esc(keyword)}</span>`)
                .join('')}</div>
            </div>
            ${
              automation.last_error
                ? `<div class="alert alert-danger"><div><div class="alert-title">Last error</div>
                   <div>${esc(automation.last_error)}</div></div></div>`
                : ''
            }
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">Execution history</h2>
            <button class="btn btn-ghost btn-sm" type="button" data-refresh-history>${icon('refresh', { size: 15 })} Refresh</button></div>
          <div id="history-host">${skeletonRows(3)}</div>
        </div>
      </div>

      <div class="stack-lg">
        <div class="card card-pad stack">
          <div class="eyebrow">Media</div>
          ${
            automation.media_thumbnail_url
              ? `<img class="media-thumb" src="${esc(safeImageUrl(automation.media_thumbnail_url))}" alt=""
                  loading="lazy" referrerpolicy="no-referrer" style="border-radius:var(--radius-md)">`
              : `<div class="media-placeholder">${icon('film', { size: 20 })}<span>Preview unavailable</span></div>`
          }
          <p class="text-xs text-muted text-mono">${esc(automation.media_id)}</p>
          ${
            automation.media_permalink
              ? `<a class="btn btn-secondary btn-sm" href="${esc(automation.media_permalink)}" target="_blank" rel="noopener noreferrer">
                  ${icon('external', { size: 14 })} Open on Instagram</a>`
              : ''
          }
        </div>

        <div class="card card-pad stack">
          <div class="eyebrow">Stats</div>
          <div class="row-between"><span class="text-sm text-muted">Triggered</span>
            <span class="text-sm font-semibold">${automation.times_triggered}</span></div>
          <div class="row-between"><span class="text-sm text-muted">Last triggered</span>
            <span class="text-sm">${automation.last_triggered_at ? esc(relativeTime(automation.last_triggered_at)) : 'Never'}</span></div>
          <div class="row-between"><span class="text-sm text-muted">Created</span>
            <span class="text-sm">${esc(formatDate(automation.created_at))}</span></div>
          <div class="row-between"><span class="text-sm text-muted">Updated</span>
            <span class="text-sm">${esc(relativeTime(automation.updated_at))}</span></div>
        </div>
      </div>
    </div>`;

  const historyHost = page.querySelector('#history-host');

  async function loadHistory() {
    historyHost.innerHTML = skeletonRows(2);
    try {
      const logs = await getAutomationLogs(automation.id, { limit: 20 });
      if (!logs.length) {
        renderEmpty(historyHost, {
          iconName: 'clock',
          title: 'No executions yet',
          description: 'Matching comments will appear here with their real delivery status.',
        });
        return;
      }
      historyHost.innerHTML = `<div class="card-body" style="padding:0 var(--space-5)"><div class="history-list">${logs
        .map(
          (log) => `<div class="history-item">
          <span class="badge ${
            log.status === 'sent' ? 'badge-success' : log.status === 'failed' ? 'badge-danger' : ''
          }">${esc(log.status)}</span>
          <div style="flex:1;min-width:0">
            <div class="history-comment">${esc(truncate(log.comment_text || '—', 120))}</div>
            <div class="text-xs text-muted">${log.commenter_username ? `@${esc(log.commenter_username)} · ` : ''}${esc(
              relativeTime(log.created_at)
            )}${log.error_message ? ` · ${esc(log.error_message)}` : ''}</div>
          </div>
        </div>`
        )
        .join('')}</div></div>`;
    } catch (error) {
      historyHost.innerHTML = `<div class="card-body text-sm" style="color:var(--color-danger)">${esc(error.message)}</div>`;
    }
  }

  page.querySelector('[data-refresh-history]').addEventListener('click', loadHistory);

  page.querySelector('[data-detail-toggle]').addEventListener('change', async (event) => {
    const input = event.target;
    input.disabled = true;
    try {
      const result = await api.toggleAutomation(automation.id, input.checked);
      automation.is_active = result.isActive;
      const badge = page.querySelector('.card-header .badge');
      badge.className = `badge ${result.isActive ? 'badge-success badge-dot' : ''}`;
      badge.textContent = result.isActive ? 'Active' : 'Paused';
      toastSuccess(result.isActive ? 'Automation activated.' : 'Automation paused.');
    } catch (error) {
      input.checked = !input.checked;
      toastError(error.message);
    } finally {
      input.disabled = false;
    }
  });

  page.querySelector('[data-detail-delete]').addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Delete this automation?',
      message: 'Its execution history is removed with it. This cannot be undone.',
      confirmText: 'Delete automation',
    });
    if (!confirmed) return;
    try {
      await api.deleteAutomation(automation.id);
      toastSuccess('Automation deleted.');
      navigate('/automations');
    } catch (error) {
      toastError(error.message);
    }
  });

  await loadHistory();
}
