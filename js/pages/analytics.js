/**
 * Analytics: InstaFlow-recorded activity only, clearly labelled as such.
 *
 * The page asks for one thing: `GET /api/analytics/overview?range=…`. Every
 * number it shows comes back from that endpoint, which aggregates rows the
 * caller owns — nothing is estimated or invented in the browser.
 *
 * A failed load must stay recoverable: the range switch keeps working after an
 * error (or an empty result), and the error panel offers a retry with the real
 * reason instead of a dead end.
 */

import { getAnalytics } from '../instagram.js';
import { esc, icon, formatNumber, dayLabel, formatDate } from '../utilities.js';
import { skeletonCards } from '../components/loading.js';
import { renderEmpty } from '../components/empty-state.js';

const RANGES = { '7d': '7 days', '30d': '30 days', '90d': '90 days', all: 'All time' };

function deltaBadge(current, previous) {
  if (previous === null || previous === undefined) return '';
  if (previous === 0 && current === 0) return '<span class="metric-delta flat">no change</span>';
  if (previous === 0) return '<span class="metric-delta up">new activity</span>';
  const change = Math.round(((current - previous) / previous) * 100);
  if (change === 0) return '<span class="metric-delta flat">no change</span>';
  return `<span class="metric-delta ${change > 0 ? 'up' : 'down'}">${change > 0 ? '+' : ''}${change}% vs previous</span>`;
}

function stat(label, value, { tone = '', iconName = 'chart', extra = '' } = {}) {
  return `<div class="card stat-card">
    <div class="row-between">
      <span class="stat-icon ${tone}">${icon(iconName, { size: 18 })}</span>
      ${extra}
    </div>
    <div class="metric-value">${formatNumber(value)}</div>
    <div class="text-xs text-muted">${esc(label)}</div>
  </div>`;
}

function chart(series) {
  if (!series.length) return '';
  const max = Math.max(...series.map((point) => point.sent + point.failed), 1);
  return `<div class="bar-chart" role="img" aria-label="Successful and failed private replies over time">
    ${series
      .map((point) => {
        const total = point.sent + point.failed;
        const height = Math.max((total / max) * 100, total ? 4 : 1);
        return `<div class="bar-group" title="${esc(dayLabel(point.date))}: ${point.sent} sent, ${point.failed} failed">
          <div class="bar-stack" style="height:${height}%">
            <div class="bar bar-failed" style="height:${total ? (point.failed / total) * 100 : 0}%"></div>
            <div class="bar bar-sent" style="height:${total ? (point.sent / total) * 100 : 0}%"></div>
          </div>
          <span class="bar-label">${esc(dayLabel(point.date))}</span>
        </div>`;
      })
      .join('')}
  </div>`;
}

function rangeSwitch(active) {
  return `<div class="range-switch" role="group" aria-label="Date range">
    ${Object.entries(RANGES)
      .map(([key, label]) => `<button type="button" data-range="${key}" aria-pressed="${key === active}">${esc(label)}</button>`)
      .join('')}
  </div>`;
}

export default async function renderAnalytics({ root }) {
  let range = '30d';
  let loading = false;

  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Analytics</h1>
        <p class="page-description">Activity recorded by InstaFlow. These are automation metrics, not Instagram's own account analytics.</p>
      </div>
      <div id="analytics-ranges">${rangeSwitch(range)}</div>
    </div>
    <div id="analytics-host" aria-live="polite">${skeletonCards(4, 116)}</div>
  </div>`;

  const host = root.querySelector('#analytics-host');
  const rangeHost = root.querySelector('#analytics-ranges');

  function paintRange() {
    // The switch lives in the page header, outside the host that each load
    // replaces. Paint it from state so it is never out of step with the data.
    rangeHost.innerHTML = rangeSwitch(range);
    rangeHost.querySelectorAll('[data-range]').forEach((button) => {
      button.disabled = loading;
    });
  }

  async function load() {
    if (loading) return;
    loading = true;
    paintRange();
    host.setAttribute('aria-busy', 'true');
    host.innerHTML = skeletonCards(4, 116);

    try {
      const data = await getAnalytics(range);
      const { totals, previous, series, perAutomation } = data;

      if (totals.commentsProcessed === 0 && totals.totalAutomations === 0) {
        renderEmpty(host, {
          iconName: 'chart',
          title: 'No data for this period',
          description:
            'Once a comment matches an active automation, its real outcome appears here. InstaFlow never displays estimated numbers.',
          actionLabel: 'Create an automation',
          actionHref: '/automations/new',
        });
        return;
      }

      host.innerHTML = `<div class="stack-lg">
        <div class="grid grid-4">
          ${stat('Comments processed', totals.commentsProcessed, { iconName: 'message' })}
          ${stat('Private replies sent', totals.repliesSent, {
            iconName: 'check',
            tone: 'success',
            extra: deltaBadge(totals.repliesSent, previous?.repliesSent),
          })}
          ${stat('Failed replies', totals.failed, {
            iconName: 'alert',
            tone: 'danger',
            extra: deltaBadge(totals.failed, previous?.failed),
          })}
          ${stat('Active automations', totals.activeAutomations, {
            iconName: 'zap',
            tone: 'warning',
            extra: `<span class="text-xs text-muted">${formatNumber(totals.totalAutomations)} total</span>`,
          })}
        </div>

        <div class="card chart-card">
          <div class="chart-header">
            <div>
              <h2 class="card-title">Replies over time</h2>
              <p class="text-xs text-muted">${esc(RANGES[range] || range)}${
                data.since ? ` · since ${esc(formatDate(data.since))}` : ''
              }</p>
            </div>
            <div class="chart-legend">
              <span><span class="legend-dot" style="background:var(--color-primary)"></span>Sent</span>
              <span><span class="legend-dot" style="background:var(--color-danger)"></span>Failed</span>
            </div>
          </div>
          ${
            series.length
              ? chart(series)
              : `<div class="empty-state" style="padding:var(--space-8)"><p class="text-sm">No daily activity in this period.</p></div>`
          }
          ${data.truncated ? '<p class="helper-text" style="margin-top:var(--space-3)">Showing the most recent 2,000 records.</p>' : ''}
        </div>

        <div class="card">
          <div class="card-header"><h2 class="card-title">Per-automation performance</h2></div>
          ${
            perAutomation.length
              ? `<div class="table-wrap"><table class="table perf-table">
                  <thead><tr><th>Automation</th><th>Sent</th><th>Failed</th><th style="width:34%">Success rate</th></tr></thead>
                  <tbody>${perAutomation
                    .map((entry) => {
                      const rate = entry.total ? Math.round((entry.sent / entry.total) * 100) : 0;
                      return `<tr>
                        <td><a class="link" href="/automations/${esc(entry.automationId)}" data-link>${esc(entry.name)}</a>
                          ${entry.isActive ? '<span class="badge badge-success" style="margin-left:6px">Active</span>' : ''}</td>
                        <td>${formatNumber(entry.sent)}</td>
                        <td>${formatNumber(entry.failed)}</td>
                        <td><div class="row"><div class="perf-bar" style="flex:1"><span style="width:${rate}%"></span></div>
                          <span class="text-xs text-muted">${rate}%</span></div></td>
                      </tr>`;
                    })
                    .join('')}</tbody></table></div>`
              : `<div class="card-body text-sm text-muted">No per-automation activity recorded in this period.</div>`
          }
        </div>

        <p class="helper-text">${esc(data.disclaimer)}</p>
      </div>`;
    } catch (error) {
      const code = error?.code && error.code !== 'API_ERROR' ? ` (${esc(error.code)})` : '';
      host.innerHTML = `<div class="alert alert-danger" role="alert">
        <div>
          <div class="alert-title">Could not load analytics</div>
          <div>${esc(error?.message || 'The request did not complete.')}${code}</div>
          <div class="text-xs" style="margin-top:var(--space-2)">
            Your data is untouched — this only affects the numbers on this page.
          </div>
        </div>
        <button class="btn btn-secondary btn-sm" type="button" data-retry style="margin-left:auto;flex-shrink:0">${icon('refresh', { size: 15 })} Try again</button>
      </div>`;
    } finally {
      loading = false;
      host.removeAttribute('aria-busy');
      paintRange();
    }
  }

  // One delegated listener on the page root: the range switch stays in the
  // header (it is not re-rendered with the data host) and the retry button
  // appears only after a failure, so nothing has to be re-wired per render.
  const onClick = (event) => {
    const rangeButton = event.target.closest('[data-range]');
    if (rangeButton && root.contains(rangeButton)) {
      const next = rangeButton.dataset.range;
      if (!next || next === range) return;
      range = next;
      paintRange();
      load();
      return;
    }
    if (event.target.closest('[data-retry]')) load();
  };
  root.addEventListener('click', onClick);

  await load();

  return () => root.removeEventListener('click', onClick);
}
