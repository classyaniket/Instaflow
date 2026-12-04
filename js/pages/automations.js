/** Automations list: filter, search, toggle, delete — all wired to real endpoints. */

import { api } from '../api-client.js';
import { ruleLabel } from '../instagram.js';
import { esc, icon, formatNumber, relativeTime, safeImageUrl, debounce } from '../utilities.js';
import { skeletonRows, setButtonLoading } from '../components/loading.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { renderEmpty } from '../components/empty-state.js';
import { navigate } from '../router.js';

function row(automation) {
  const thumb = safeImageUrl(automation.media_thumbnail_url);
  const active = automation.is_active;
  return `<div class="automation-row" data-row="${esc(automation.id)}">
    ${
      thumb
        ? `<img class="automation-thumb" src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : `<span class="automation-thumb" style="display:grid;place-items:center;color:var(--color-muted)">${icon('film', { size: 18 })}</span>`
    }
    <div style="min-width:0">
      <div class="automation-name">
        <a href="/automations/${esc(automation.id)}" data-link>${esc(automation.name)}</a>
        ${active ? '<span class="badge badge-success badge-dot">Active</span>' : '<span class="badge">Paused</span>'}
      </div>
      <div class="automation-keywords">
        ${(automation.keywords || [])
          .slice(0, 5)
          .map((keyword) => `<span class="chip">${esc(keyword)}</span>`)
          .join('')}
        ${(automation.keywords || []).length > 5 ? `<span class="chip">+${automation.keywords.length - 5}</span>` : ''}
      </div>
      <div class="automation-sub">
        ${esc(ruleLabel(automation.matching_rule))} · ${formatNumber(automation.times_triggered)} triggered
        ${automation.last_triggered_at ? ` · last ${esc(relativeTime(automation.last_triggered_at))}` : ''}
        ${automation.last_error ? ` · <span style="color:var(--color-danger)">${esc(automation.last_error)}</span>` : ''}
      </div>
    </div>
    <div class="automation-controls">
      <label class="switch" title="${active ? 'Pause automation' : 'Activate automation'}">
        <input type="checkbox" data-toggle="${esc(automation.id)}" ${active ? 'checked' : ''}
          aria-label="${active ? 'Pause' : 'Activate'} ${esc(automation.name)}">
        <span class="switch-track"></span>
      </label>
      <a class="btn btn-ghost btn-sm" href="/automations/${esc(automation.id)}/edit" data-link>Edit</a>
      <button class="btn btn-ghost btn-sm" type="button" data-delete="${esc(automation.id)}"
        aria-label="Delete ${esc(automation.name)}" style="color:var(--color-danger)">${icon('trash', { size: 16 })}</button>
    </div>
  </div>`;
}

export default async function renderAutomations({ root }) {
  let status = 'all';
  let query = '';
  let offset = 0;
  let items = [];

  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Automations</h1>
        <p class="page-description">Comment keyword → private reply. Meta allows one private reply per comment, within 7 days.</p>
      </div>
      <div class="page-actions">
        <a class="btn btn-primary" href="/automations/new" data-link>${icon('plus', { size: 16 })} New automation</a>
      </div>
    </div>

    <div class="card">
      <div class="card-header" style="gap:var(--space-4);flex-wrap:wrap">
        <div class="tabs" style="border:0" role="tablist" aria-label="Filter automations">
          ${['all', 'active', 'inactive']
            .map(
              (value) =>
                `<button class="tab" role="tab" data-status="${value}" aria-selected="${value === status}">${
                  value === 'all' ? 'All' : value === 'active' ? 'Active' : 'Paused'
                }</button>`
            )
            .join('')}
        </div>
        <div style="margin-left:auto;min-width:200px">
          <label class="sr-only" for="automation-search" style="position:absolute;left:-9999px">Search automations</label>
          <input class="input" id="automation-search" type="search" placeholder="Search by name…" autocomplete="off">
        </div>
      </div>
      <div id="automation-list">${skeletonRows(4)}</div>
    </div>
    <div id="automation-more" class="row" style="justify-content:center"></div>
  </div>`;

  const listHost = root.querySelector('#automation-list');
  const moreHost = root.querySelector('#automation-more');

  async function load({ append = false } = {}) {
    if (!append) {
      offset = 0;
      listHost.innerHTML = skeletonRows(4);
    }
    try {
      const result = await api.listAutomations({ status, q: query, limit: 20, offset });
      items = append ? [...items, ...result.automations] : result.automations;
      offset = items.length;

      if (!items.length) {
        renderEmpty(listHost, {
          iconName: 'zap',
          title: query || status !== 'all' ? 'No matching automations' : 'No automations yet',
          description:
            query || status !== 'all'
              ? 'Try a different filter or search term.'
              : 'Create your first automation to reply privately when someone comments a keyword on your reel.',
          actionLabel: 'Create automation',
          actionHref: '/automations/new',
        });
        moreHost.innerHTML = '';
        return;
      }

      const rows = append ? result.automations : items;
      if (append) listHost.insertAdjacentHTML('beforeend', rows.map(row).join(''));
      else listHost.innerHTML = `<div>${rows.map(row).join('')}</div>`;

      moreHost.innerHTML = result.page.hasMore
        ? '<button class="btn btn-secondary btn-sm" type="button" data-more>Load more</button>'
        : '';
      moreHost.querySelector('[data-more]')?.addEventListener('click', () => load({ append: true }));

      bindRowActions();
    } catch (error) {
      listHost.innerHTML = `<div class="card-body"><div class="alert alert-danger"><div>
        <div class="alert-title">Could not load automations</div><div>${esc(error.message)}</div></div></div></div>`;
    }
  }

  function bindRowActions() {
    listHost.querySelectorAll('[data-toggle]').forEach((input) => {
      input.addEventListener('change', async () => {
        const id = input.dataset.toggle;
        input.disabled = true;
        try {
          const result = await api.toggleAutomation(id, input.checked);
          toastSuccess(input.checked ? 'Automation activated.' : 'Automation paused.');
          const card = input.closest('[data-row]');
          const badge = card.querySelector('.automation-name .badge');
          if (badge) {
            badge.className = `badge ${result.isActive ? 'badge-success badge-dot' : ''}`;
            badge.textContent = result.isActive ? 'Active' : 'Paused';
          }
        } catch (error) {
          input.checked = !input.checked;
          toastError(error.message);
          if (error.code === 'INSTAGRAM_NOT_CONNECTED' || error.code === 'INSTAGRAM_RECONNECT_REQUIRED') {
            navigate('/settings');
          }
        } finally {
          input.disabled = false;
        }
      });
    });

    listHost.querySelectorAll('[data-delete]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = button.dataset.delete;
        const confirmed = await confirmDialog({
          title: 'Delete this automation?',
          message: 'Its execution history will be removed too. This cannot be undone.',
          confirmText: 'Delete automation',
        });
        if (!confirmed) return;
        setButtonLoading(button, true);
        try {
          await api.deleteAutomation(id);
          toastSuccess('Automation deleted.');
          await load();
        } catch (error) {
          toastError(error.message);
        } finally {
          setButtonLoading(button, false);
        }
      });
    });
  }

  root.querySelectorAll('[data-status]').forEach((tab) => {
    tab.addEventListener('click', () => {
      status = tab.dataset.status;
      root.querySelectorAll('[data-status]').forEach((node) => {
        node.setAttribute('aria-selected', String(node === tab));
      });
      load();
    });
  });

  const onSearch = debounce((value) => {
    query = value.trim();
    load();
  }, 320);
  root.querySelector('#automation-search').addEventListener('input', (event) => onSearch(event.target.value));

  await load();
}
