/**
 * Inbox: conversations reported by the official messaging API.
 * Sending is only offered inside Meta's 24-hour messaging window.
 */

import {
  getConversations,
  getConversation,
  getMessages,
  sendMessage,
  markConversationRead,
} from '../instagram.js';
import { getConnectedAccount } from '../state.js';
import { esc, icon, truncate, relativeTime, formatTime, formatDate, debounce } from '../utilities.js';
import { skeletonRows, setButtonLoading } from '../components/loading.js';
import { toastError, toastSuccess } from '../components/toast.js';
import { renderEmpty } from '../components/empty-state.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;

function conversationItem(conversation, activeId) {
  const unread = Number(conversation.unread_count || 0);
  return `<a class="conversation-item ${conversation.id === activeId ? 'is-active' : ''}"
      href="/inbox/${esc(conversation.id)}">
    <span class="avatar">${
      conversation.profile_pic_url
        ? `<img src="${esc(conversation.profile_pic_url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : esc((conversation.participant_username || 'IG').slice(0, 2).toUpperCase())
    }</span>
    <span class="conversation-meta">
      <span class="conversation-top">
        <span class="conversation-name">${esc(conversation.participant_username ? `@${conversation.participant_username}` : 'Instagram user')}</span>
        <span class="conversation-time">${esc(relativeTime(conversation.last_message_at))}</span>
      </span>
      <span class="conversation-preview">${esc(truncate(conversation.last_message_preview || 'No messages yet', 60))}</span>
    </span>
    ${unread ? `<span class="unread-pill">${unread > 9 ? '9+' : unread}</span>` : ''}
  </a>`;
}

export default async function renderInbox({ root, params }) {
  const account = getConnectedAccount();
  let conversations = [];
  let selectedId = params?.id || null;

  root.innerHTML = `<div class="page">
    <div class="page-header">
      <div>
        <h1 class="page-title">Inbox</h1>
        <p class="page-description">Messages Instagram makes available to your app. Replies are only possible within 24 hours of the customer's last message.</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary" type="button" data-refresh>${icon('refresh', { size: 16 })} Refresh</button>
      </div>
    </div>
    <div id="inbox-alert"></div>
    <div class="inbox-layout">
      <div class="conversation-pane">
        <div class="conversation-search">
          <label class="sr-only" for="conversation-search" style="position:absolute;left:-9999px">Search conversations</label>
          <input class="input" id="conversation-search" type="search" placeholder="Search conversations…" autocomplete="off">
        </div>
        <div class="conversation-list" id="conversation-list">${skeletonRows(3)}</div>
      </div>
      <div class="thread-pane" id="thread-pane">
        <div class="thread-empty"><div class="empty-state"><div class="empty-state-icon">${icon('inbox', { size: 20 })}</div>
          <h3>Select a conversation</h3><p>Pick a conversation to read the message history.</p></div></div>
      </div>
    </div>
  </div>`;

  const listHost = root.querySelector('#conversation-list');
  const threadHost = root.querySelector('#thread-pane');
  const alertHost = root.querySelector('#inbox-alert');

  if (!account) {
    alertHost.innerHTML = `<div class="alert alert-warning"><span>${icon('alert', { size: 18 })}</span>
      <div><div class="alert-title">Instagram is not connected</div>
      <div>Connect an account with the messaging permission to see conversations.</div></div></div>`;
  }

  async function loadConversations(search = '') {
    listHost.innerHTML = skeletonRows(3);
    try {
      conversations = await getConversations({ search, limit: 30 });
      if (!conversations.length) {
        renderEmpty(listHost, {
          iconName: 'inbox',
          title: search ? 'No matching conversations' : 'No conversations yet',
          description: search
            ? 'Try a different search term.'
            : 'Messages appear here after Instagram delivers a messaging webhook to InstaFlow.',
        });
        return;
      }
      listHost.innerHTML = conversations.map((item) => conversationItem(item, selectedId)).join('');
    } catch (error) {
      listHost.innerHTML = `<div class="card-body text-sm" style="color:var(--color-danger)">${esc(error.message)}</div>`;
    }
  }

  async function openThread(id) {
    selectedId = id;
    listHost.querySelectorAll('.conversation-item').forEach((node) => {
      node.classList.toggle('is-active', node.getAttribute('href') === `/inbox/${id}`);
    });
    threadHost.innerHTML = `<div class="thread-body">${skeletonRows(2)}</div>`;

    try {
      const conversation = await getConversation(id);
      if (!conversation) {
        threadHost.innerHTML = `<div class="thread-empty"><div class="empty-state"><h3>Conversation not found</h3></div></div>`;
        return;
      }
      const messages = await getMessages(id);
      await markConversationRead(id);

      const lastInbound = [...messages].reverse().find((message) => message.direction === 'inbound');
      const withinWindow = lastInbound ? Date.now() - Date.parse(lastInbound.sent_at) < WINDOW_MS : false;

      threadHost.innerHTML = `
        <div class="thread-header">
          <span class="avatar">${
            conversation.profile_pic_url
              ? `<img src="${esc(conversation.profile_pic_url)}" alt="" referrerpolicy="no-referrer">`
              : esc((conversation.participant_username || 'IG').slice(0, 2).toUpperCase())
          }</span>
          <div style="min-width:0">
            <div class="text-sm font-semibold truncate">${esc(
              conversation.participant_username ? `@${conversation.participant_username}` : conversation.participant_igsid
            )}</div>
            <div class="text-xs text-muted">${esc(
              conversation.last_message_at ? `Last message ${relativeTime(conversation.last_message_at)}` : 'No messages'
            )}</div>
          </div>
        </div>
        <div class="thread-body" id="thread-body">
          ${
            messages.length
              ? messages
                  .map((message) => {
                    const day = formatDate(message.sent_at);
                    return `<span class="bubble-day">${esc(day)}</span>
                      <div class="bubble bubble-${message.direction === 'outbound' ? 'outbound' : 'inbound'}">
                        ${esc(message.text || '[attachment]')}
                        <span class="bubble-time">${esc(formatTime(message.sent_at))}${
                          message.is_private_reply ? ' · private reply' : ''
                        }</span>
                      </div>`;
                  })
                  .join('')
              : `<div class="thread-empty"><p class="text-sm text-muted">No message content stored for this conversation.</p></div>`
          }
        </div>
        <div class="composer">
          ${
            withinWindow
              ? `<div class="composer-row">
                  <label class="sr-only" for="message-text" style="position:absolute;left:-9999px">Message</label>
                  <textarea class="textarea" id="message-text" maxlength="900" placeholder="Write a reply…"></textarea>
                  <button class="btn btn-primary" type="button" data-send>Send</button>
                </div>
                <div class="composer-note">The 24-hour window is open — replies are allowed.</div>`
              : `<div class="composer-note">Instagram's 24-hour messaging window is closed for this conversation, so a reply is not permitted right now.</div>`
          }
        </div>`;

      const sendButton = threadHost.querySelector('[data-send]');
      if (sendButton) {
        const textarea = threadHost.querySelector('#message-text');
        const doSend = async () => {
          const text = textarea.value.trim();
          if (!text) {
            toastError('Write a message first.');
            return;
          }
          setButtonLoading(sendButton, true);
          try {
            await sendMessage(id, text);
            toastSuccess('Message sent.');
            await openThread(id);
            loadConversations(root.querySelector('#conversation-search').value);
          } catch (error) {
            toastError(error.message);
            setButtonLoading(sendButton, false);
          }
        };
        sendButton.addEventListener('click', doSend);
        textarea.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            doSend();
          }
        });
        textarea.focus();
      }

      const body = threadHost.querySelector('#thread-body');
      if (body) body.scrollTop = body.scrollHeight;
    } catch (error) {
      threadHost.innerHTML = `<div class="thread-empty"><div class="empty-state">
        <div class="empty-state-icon">${icon('alert', { size: 20 })}</div>
        <h3>Could not open conversation</h3><p>${esc(error.message)}</p></div></div>`;
    }
  }

  root.querySelector('#conversation-search').addEventListener(
    'input',
    debounce((event) => loadConversations(event.target.value.trim()), 320)
  );

  root.querySelector('[data-refresh]').addEventListener('click', () => {
    loadConversations(root.querySelector('#conversation-search').value);
    if (selectedId) openThread(selectedId);
  });

  listHost.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="/inbox/"]');
    if (!link) return;
    event.preventDefault();
    const id = link.getAttribute('href').split('/').pop();
    // Update the URL without a full re-render so the thread can animate in place.
    window.history.pushState({}, '', `/inbox/${id}`);
    document.title = 'Inbox · InstaFlow';
    openThread(id);
  });

  await loadConversations();
  if (selectedId) await openThread(selectedId);

}
