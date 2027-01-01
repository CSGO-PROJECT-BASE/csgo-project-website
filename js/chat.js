// The chat page: asks for new messages every few seconds, sends yours and
// marks them as read.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  const POLL_MS = 4000;
  // Matches js/friends.js's/js/home.js's own definition of "online".
  const ONLINE_WINDOW_SECONDS = 5 * 60;
  const avatarImg = CSUtil.avatarImgMarkup;

  function isOnline(lastSeenAt) {
    return Boolean(lastSeenAt) && (Date.now() / 1000 - lastSeenAt) < ONLINE_WINDOW_SECONDS;
  }

  function fmtTime(epochSeconds) {
    if (!epochSeconds) return '';
    return new Date(epochSeconds * 1000).toLocaleTimeString(document.documentElement.lang ? document.documentElement.lang + '-u-nu-latn' : undefined, { hour: 'numeric', minute: '2-digit' });
  }
  function fmtThreadTime(epochSeconds) {
    if (!epochSeconds) return '';
    const d = new Date(epochSeconds * 1000);
    const isToday = d.toDateString() === new Date().toDateString();
    return isToday ? fmtTime(epochSeconds) : d.toLocaleDateString(document.documentElement.lang ? document.documentElement.lang + '-u-nu-latn' : undefined, { month: 'short', day: 'numeric' });
  }

  async function api(path, options) {
    const res = await fetch(path, { credentials: 'same-origin', ...options });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed with status ${res.status}`);
    return body;
  }

  document.addEventListener('DOMContentLoaded', function () {
    let currentUserSteamId = null;
    let activeSteamId = null;
    let conversations = [];
    // Ids of messages already painted into #chatMessages for the active
    // thread, so poll() can append only genuinely new ones instead of
    // re-rendering (and re-scrolling, and re-announcing to screen readers)
    // the whole conversation every 4s. Reset on every full renderMessages().
    let renderedMessageIds = new Set();

    const threadList = document.getElementById('chatThreadList');
    const noFriendsState = document.getElementById('chatNoFriendsState');
    const conversationsError = document.getElementById('chatConversationsError');
    const conversationsRetryBtn = document.getElementById('chatConversationsRetry');
    const roomHeader = document.getElementById('chatRoomHeader');
    const roomAvatar = document.getElementById('chatRoomAvatar');
    const roomName = document.getElementById('chatRoomName');
    const messagesEl = document.getElementById('chatMessages');
    const selectState = document.getElementById('chatSelectState');
    const connectionNotice = document.getElementById('chatConnectionNotice');
    const form = document.getElementById('chatForm');
    const input = document.getElementById('chatInput');
    const sendBtn = form ? form.querySelector('.chat-send-btn') : null;
    const muteBtn = document.getElementById('chatMuteBtn');

    function syncMuteBtn() {
      if (!muteBtn || !window.CSNotifySound) return;
      const isMuted = window.CSNotifySound.isMuted();
      muteBtn.classList.toggle('is-muted', isMuted);
      muteBtn.setAttribute('aria-pressed', String(isMuted));
      const muteLabel = isMuted ? W('chat.js.unmute', 'Unmute notification sound') : W('chat.js.mute', 'Mute notification sound');
      muteBtn.setAttribute('data-tooltip', muteLabel);
      muteBtn.setAttribute('aria-label', muteLabel);
    }
    if (muteBtn) {
      syncMuteBtn();
      muteBtn.addEventListener('click', function () {
        if (window.CSNotifySound) window.CSNotifySound.setMuted(!window.CSNotifySound.isMuted());
        syncMuteBtn();
      });
    }

    // Last lastSentAt this tab has already chimed (or decided not to chime)
    // for, per conversation - lets the poll below tell "a new message
    // arrived in a thread I'm not looking at" apart from "this is the same
    // last message as before" without needing a real message id (listing
    // conversations only ever returns each thread's single latest message,
    // not the full list appendNewMessages dedupes against). The active
    // thread is deliberately excluded wherever this is read - its own
    // messages already chime via appendNewMessages below, precisely
    // deduped by messageId; counting them again here would double up.
    const lastSeenSentAt = new Map();
    let conversationsLoadedOnce = false;

    function chimeForBackgroundMessages(list) {
      list.forEach(function (c) {
        const previous = lastSeenSentAt.get(c.steamId);
        lastSeenSentAt.set(c.steamId, c.lastSentAt || 0);
        if (!conversationsLoadedOnce) return; // Don't chime for messages that were already there before this tab opened.
        if (c.steamId === activeSteamId) return; // Already handled by appendNewMessages.
        if (c.lastMessageWasMine) return;
        if (!c.lastSentAt || (previous != null && c.lastSentAt <= previous)) return;
        if (window.CSNotifySound) window.CSNotifySound.playMessageReceived();
      });
      conversationsLoadedOnce = true;
    }

    function setConversationsError(hasError) {
      if (conversationsError) conversationsError.hidden = !hasError;
    }
    function setConnectionNotice(hasTrouble) {
      if (connectionNotice) connectionNotice.hidden = !hasTrouble;
    }
    if (conversationsRetryBtn) {
      conversationsRetryBtn.addEventListener('click', function () { loadConversations(); });
    }

    // Signature of the last thing actually painted into #chatThreadList -
    // loadConversations() calls renderThreadList() on every 4s poll
    // regardless of whether anything changed, and a full innerHTML rebuild
    // re-triggers every row's .reveal fade-in (js/reveal.js) each time,
    // which made the whole sidebar visibly re-animate on a timer even when
    // nothing new happened. Skipping the rebuild when this hasn't changed
    // fixes that without needing per-row diffing like appendNewMessages()
    // does for the message list - the thread list is small enough that
    // recomputing this on every render call is negligible. Includes
    // activeSteamId (not just the data) so switching threads - which
    // doesn't touch `conversations` at all - still updates the is-active
    // highlight.
    let lastThreadListSignature = null;
    function renderThreadList() {
      if (!threadList) return;
      if (!conversations.length) {
        threadList.innerHTML = '';
        if (noFriendsState) noFriendsState.hidden = false;
        lastThreadListSignature = '[]';
        return;
      }
      if (noFriendsState) noFriendsState.hidden = true;

      const signature = JSON.stringify([
        activeSteamId,
        conversations.map(function (c) {
          return [c.steamId, c.personaName, c.avatarUrl, c.lastMessage, c.lastMessageWasMine, c.lastSentAt, c.unread, isOnline(c.lastSeenAt)];
        })
      ]);
      if (signature === lastThreadListSignature) return;
      lastThreadListSignature = signature;

      threadList.innerHTML = conversations.map(function (c) {

        const name = CSUtil.escapeHtml(c.personaName || c.steamId);
        const preview = CSUtil.escapeHtml(
          c.lastMessage ? (c.lastMessageWasMine ? W('chat.js.you', 'You: ') : '') + c.lastMessage : W('chat.js.noMessages', 'No messages yet')
        );
        return `
          <button
            class="chat-thread reveal${c.steamId === activeSteamId ? ' is-active' : ''}"
            type="button" role="option"
            aria-selected="${c.steamId === activeSteamId ? 'true' : 'false'}"
            data-steam-id="${c.steamId}"
          >
            <span class="avatar avatar--md thread-avatar">${avatarImg(c.avatarUrl, c.personaName)}${isOnline(c.lastSeenAt) ? '<span class="thread-avatar-dot" aria-hidden="true"></span>' : ''}</span>
            <span class="thread-info">
              <span class="thread-name-row">
                <strong class="thread-name">${name}</strong>
                <span class="thread-time">${fmtThreadTime(c.lastSentAt)}</span>
              </span>
              <span class="thread-preview-row">
                <span class="thread-subtitle">${preview}</span>
                ${c.unread ? `<span class="badge badge--danger chat-unread-badge">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}
              </span>
            </span>
          </button>
        `;
      }).join('');

      threadList.querySelectorAll('.chat-thread').forEach(function (btn) {
        btn.addEventListener('click', function () { openThread(btn.dataset.steamId); });
      });

      if (window.CSReveal) window.CSReveal.init(threadList);
    }

    async function loadConversations() {
      try {
        const { conversations: list } = await api('/api/chat/conversations');
        conversations = list;
        renderThreadList();
        setConversationsError(false);
        // Keep the Chat nav badge live while this page's own poll is
        // running, instead of only reflecting whatever it was at page load.
        const totalUnread = list.reduce(function (sum, c) { return sum + (c.unread || 0); }, 0);
        if (window.CSUtil) window.CSUtil.setChatBadge(totalUnread);
        // A new message in a thread that ISN'T the one currently open -
        // appendNewMessages already chimes for the active thread precisely
        // (deduped by messageId), so this only needs to cover the rest.
        chimeForBackgroundMessages(list);
      } catch (e) {
        console.error('Error loading conversations:', e);
        CSUtil.showToast(W('chat.js.convosFailed', 'Could not load conversations - please refresh.'), 'error');
        // The toast fades after a few seconds - this stays up (with a way
        // to retry) until a load actually succeeds.
        setConversationsError(true);
      }
    }

    function bubbleRowHtml(m) {
      const mine = m.senderSteamId === currentUserSteamId;
      return `
        <div class="message-row reveal ${mine ? 'outgoing' : 'incoming'}">
          <div class="chat-bubble ${mine ? 'chat-bubble--mine' : 'chat-bubble--theirs'}">
            ${CSUtil.escapeHtml(m.body)}
            <span class="chat-bubble-time">${fmtTime(m.sentAt)}</span>
          </div>
        </div>
      `;
    }

    // Full (re)render of the message list - used when a thread is first
    // opened (or reloaded after an error). Resets the seen-message tracking
    // used by appendNewMessages() below.
    function renderMessages(messages) {
      if (!messagesEl) return;
      renderedMessageIds = new Set(messages.map(function (m) { return m.messageId; }));
      if (!messages.length) {
        messagesEl.innerHTML = '<p class="empty-state"><span class="empty-state-title">' + W('chat.js.noMessages', 'No messages yet') + '</span><span class="empty-state-body">' + W('chat.js.sayHi', 'Say hi!') + '</span></p>';
        return;
      }
      messagesEl.innerHTML = messages.map(bubbleRowHtml).join('');
      messagesEl.scrollTop = messagesEl.scrollHeight;
      if (window.CSReveal) window.CSReveal.init(messagesEl);
    }

    function renderMessagesError() {
      if (!messagesEl) return;
      renderedMessageIds = new Set();
      messagesEl.innerHTML = `
        <div class="empty-state empty-state--error">
          <span class="empty-state-title">${W('chat.js.messagesFailed', 'Couldn\'t load messages')}</span>
          <span class="empty-state-body">${W('chat.js.messagesFailedBody', 'Something went wrong loading this conversation.')}</span>
          <button class="btn btn--secondary btn--sm" type="button" data-action="retry-thread">${W('chat.js.retry', 'Retry')}</button>
        </div>
      `;
    }

    // Appends only messages not already rendered (by messageId), instead of
    // the old approach of re-rendering the whole list on every 4s poll -
    // that reset scroll position out from under anyone reading back through
    // history, and re-announced the entire conversation on the aria-live
    // region each cycle instead of just what's new. Only auto-scrolls if
    // the reader was already near the bottom, so scrolling up to read
    // history is left alone.
    function appendNewMessages(messages) {
      if (!messagesEl) return;
      if (messagesEl.querySelector('.empty-state')) {
        // Nothing usable is rendered yet (empty thread, or a prior load
        // error) - if there's now something to show, do a full render.
        if (messages.length) renderMessages(messages);
        return;
      }
      const fresh = messages.filter(function (m) { return !renderedMessageIds.has(m.messageId); });
      if (!fresh.length) return;
      const wasNearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
      fresh.forEach(function (m) { renderedMessageIds.add(m.messageId); });
      messagesEl.insertAdjacentHTML('beforeend', fresh.map(bubbleRowHtml).join(''));
      if (wasNearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
      if (window.CSReveal) window.CSReveal.init(messagesEl);
      // Only chime for messages someone else actually just sent - not our
      // own message bouncing back through the next poll.
      const fromSomeoneElse = fresh.some(function (m) { return m.senderSteamId !== currentUserSteamId; });
      if (fromSomeoneElse && window.CSNotifySound) window.CSNotifySound.playMessageReceived();
    }

    // A message this tab just sent - always scroll to reveal it, same as
    // opening a thread does, since the sender obviously wants to see it go.
    function appendLocalMessage(message) {
      if (!messagesEl) return;
      renderedMessageIds.add(message.messageId);
      messagesEl.insertAdjacentHTML('beforeend', bubbleRowHtml(message));
      messagesEl.scrollTop = messagesEl.scrollHeight;
      if (window.CSReveal) window.CSReveal.init(messagesEl);
    }

    if (messagesEl) {
      messagesEl.addEventListener('click', function (e) {
        if (e.target.closest('[data-action="retry-thread"]') && activeSteamId) openThread(activeSteamId);
      });
    }

    // On a phone the list and the conversation take turns filling the page
    // (css/chat.css). This goes from the conversation back to the list.
    const chatContent = document.querySelector('.chat-content');
    const backBtn = document.getElementById('chatBackBtn');
    // Unsent text belongs to one conversation. Without this, words typed for
    // one player were still in the box when another player was opened.
    const drafts = new Map();
    function switchDraft(toSteamId) {
      if (!input) return;
      if (activeSteamId) drafts.set(activeSteamId, input.value);
      input.value = (toSteamId && drafts.get(toSteamId)) || '';
    }
    function closeThread() {
      const leaving = activeSteamId;
      switchDraft(null);
      activeSteamId = null;
      if (chatContent) chatContent.classList.remove('is-room-open');
      renderThreadList();
      if (roomHeader) roomHeader.hidden = true;
      if (form) form.hidden = true;
      const row = threadList && threadList.querySelector('[data-steam-id="' + leaving + '"]');
      if (row) row.focus();
    }
    if (backBtn) backBtn.addEventListener('click', closeThread);

    async function openThread(steamId) {
      switchDraft(steamId);
      activeSteamId = steamId;
      if (chatContent) chatContent.classList.add('is-room-open');
      renderThreadList();

      const convo = conversations.find(function (c) { return c.steamId === steamId; });
      if (roomHeader) roomHeader.hidden = false;
      if (roomAvatar) {
        roomAvatar.innerHTML = avatarImg(convo && convo.avatarUrl, convo && convo.personaName) +
          (isOnline(convo && convo.lastSeenAt) ? '<span class="thread-avatar-dot" aria-hidden="true"></span>' : '');
      }
      if (roomName) roomName.textContent = (convo && convo.personaName) || steamId;
      if (selectState) selectState.hidden = true;
      if (form) form.hidden = false;

      try {
        const { messages } = await api(`/api/chat/${steamId}/messages`);
        // The user may have switched to a different thread (or none) while
        // this request was in flight - only apply it if it's still current,
        // otherwise a slow response for a thread the user already left
        // would overwrite whatever thread is actually open now.
        if (steamId !== activeSteamId) return;
        renderMessages(messages);
        await api(`/api/chat/${steamId}/read`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        loadConversations();
      } catch (e) {
        console.error('Error loading messages:', e);
        CSUtil.showToast(W('chat.js.threadFailed', 'Could not load this conversation - please try again.'), 'error');
        // Unlike the toast, this stays up (with a retry action) until the
        // user either switches threads or a reload succeeds.
        if (steamId === activeSteamId) renderMessagesError();
      }
    }

    function setSending(isSending) {
      if (input) input.disabled = isSending;
      if (sendBtn) {
        sendBtn.disabled = isSending;
        sendBtn.textContent = isSending ? W('chat.js.sending', 'Sending…') : W('chat.js.send', 'Send');
      }
      if (form) form.classList.toggle('is-sending', isSending);
    }

    if (form && input) {
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        const body = input.value.trim();
        // The player may open another conversation before the answer is back.
        const to = activeSteamId;
        if (!body || !to) return;
        input.value = '';
        setSending(true);
        try {
          const { message } = await api(`/api/chat/${to}/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ body })
          });
          if (to !== activeSteamId) {
            // Its own conversation shows it when it is opened again.
          } else if (messagesEl && messagesEl.querySelector('.empty-state')) {
            renderMessages([message]);
          } else if (messagesEl) {
            appendLocalMessage(message);
          }
          loadConversations();
        } catch (e2) {
          console.error('Error sending message:', e2);
          CSUtil.showToast(W('chat.js.sendFailed', 'Message failed to send - try again.'), 'error');
          if (to === activeSteamId) input.value = body;
          else drafts.set(to, body);
        } finally {
          setSending(false);
          if (to === activeSteamId) input.focus();
        }
      });
    }

    (async function init() {
      try {
        if (window.CSAuth && window.CSAuth.getCurrentUser) {
          const me = await window.CSAuth.getCurrentUser();
          currentUserSteamId = me ? me.steamId : null;
        }
      } catch (e) {
        console.error('Error loading current user for chat:', e);
      }
      await loadConversations();

      let pollTimer = null;
      function poll() {
        loadConversations();
        if (activeSteamId) {
          const polledSteamId = activeSteamId;
          api(`/api/chat/${polledSteamId}/messages`)
            .then(function (res) {
              // Same staleness guard as openThread() - the active thread
              // may have changed by the time this poll resolves.
              if (polledSteamId === activeSteamId) appendNewMessages(res.messages);
              setConnectionNotice(false);
            })
            .catch(function (e) {
              console.error('Error polling messages:', e);
              // Previously silent (console only) - a sustained outage gave
              // no on-page sign anything was wrong. Keep it low-key: a
              // small note near the composer, not a blocking error.
              setConnectionNotice(true);
            });
        }
      }
      function startPolling(catchUpNow) {
        if (pollTimer) return;
        if (catchUpNow) poll();
        pollTimer = setInterval(poll, POLL_MS);
      }
      function stopPolling() {
        clearInterval(pollTimer);
        pollTimer = null;
      }

      // A chat tab left open in the background has no reason to keep
      // hitting the API every 4s - pause while hidden, catch up immediately
      // when it becomes visible again.
      if (document.visibilityState === 'visible') startPolling(false);
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') startPolling(true);
        else stopPolling();
      });
    })();
  });
})();
