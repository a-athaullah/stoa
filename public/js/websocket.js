// ── WebSocket ──────────────────────────────────────────────────────────────
let wsReconnectDelay = 3000;
window.currentBusyInputMode = 'interrupt';

function _updateQueuePill(n) {
  const pill = document.getElementById('queue-pill');
  if (!pill) return;
  if (n > 0) {
    pill.textContent = n + (n === 1 ? ' message queued' : ' messages queued');
    pill.classList.add('visible');
  } else {
    pill.classList.remove('visible');
  }
}

function disconnectWS() {
  if (!ws) return;
  ws.onclose = null;
  ws.onmessage = null;
  ws.close();
}

function connectWS(roomId) {
  disconnectWS();
  wsResetForRoom(roomId);
  setConnected(false);
  window.currentBusyInputMode = 'interrupt';
  _updateQueuePill(0);

  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`);

  ws.onopen = () => {
    wsReconnectDelay = 3000;
    ws.send(JSON.stringify({ type: 'join_room', room_id: roomId }));
    if (wsPanelIsOpen()) wsRequestWorkspace();
    setConnected(true);
    tasksOnSocketOpen(roomId);
  };

  ws.onmessage = e => {
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    handleWsMessage(msg, e.data);
  };

  ws.onclose = () => {
    setConnected(false);
    setTimeout(() => { if (currentRoomId === roomId) connectWS(roomId); }, wsReconnectDelay);
    wsReconnectDelay = Math.min(wsReconnectDelay * 1.5, 30000);
  };

  ws.onerror = e => console.warn('[ws] error', e);
}

// Where a run's row lives: the feed, or the thread panel only while that thread is open.
function runRowContainer(threadId) {
  if (!threadId) return document.getElementById('messages-inner');
  return (typeof activeThreadId !== 'undefined' && activeThreadId === threadId) ? document.getElementById('thread-body') : null;
}

// ── Feed cache ─────────────────────────────────────────────────────────────
// The raw history frame of the last FEED_CACHE_MAX rooms opened. Switching back paints the feed
// from it at once; when the fresh frame is byte-identical the feed is kept, otherwise rebuilt.
// Live events of a room arrive only while it is open, so a cached frame is never patched: the
// fresh history frame always wins.
const FEED_CACHE_MAX = 5;
const feedCache = new Map();
let feedPainted = null;
let feedGeneration = 0;

function feedCachePut(roomId, raw) {
  feedCache.delete(roomId);
  feedCache.set(roomId, raw);
  while (feedCache.size > FEED_CACHE_MAX) feedCache.delete(feedCache.keys().next().value);
}

// Paints the cached feed of roomId (no run state: that waits for the live frame). Returns whether it did.
function paintCachedFeed(roomId) {
  const raw = feedCache.get(roomId);
  feedPainted = null;
  if (!raw) return false;
  let msg;
  try { msg = JSON.parse(raw); } catch { feedCache.delete(roomId); return false; }
  feedCachePut(roomId, raw);
  renderHistoryFeed(msg.messages);
  scrollToBottom(true);
  feedPainted = { roomId, raw };
  return true;
}

function renderHistoryFeed(messages) {
  feedGeneration++;
  const inner = document.getElementById('messages-inner');
  inner.innerHTML = '';
  oldestMessageId = null;
  noMoreOlder = false;
  resetDaySeparator();
  clearThreadSummaries();
  clearThreadPanel();
  clearQueuePositions();
  // Root messages in feed; broadcast rows for thread messages with broadcast_reason
  const frag = document.createDocumentFragment();
  messages.forEach(m => {
    if (m.thread_id) {
      if (m.broadcast_reason) appendFeedBroadcastRow(m, frag);
      return;
    }
    appendFeedRootRow(m, frag);
  });
  inner.appendChild(frag);
  attachThreadChips(messages);
  initDayFloater();
  if (messages.length > 0) oldestMessageId = messages[0].id;
  noMoreOlder = messages.length < 100;
  messages.forEach(tasksNoteMessage);
}

function applyHistoryRuns(messages) {
  for (const m of messages) {
    if (m.state === 'streaming' || m.state === 'requesting') {
      setRunReply(m.id, m);
      if (m.thread_id) {
        if (typeof openThread === 'function' && typeof isThreadOpen === 'function' && !isThreadOpen() && !(typeof tasksKeepThreadClosed === 'function' && tasksKeepThreadClosed(m.thread_id))) {
          openThread(m.thread_id, null, { history: 'replace' });
        }
        if (typeof activeThreadId !== 'undefined' && activeThreadId === m.thread_id) {
          const tbody = document.getElementById('thread-body');
          showThinking(m.id, m.actor_name, m.avatar_color, m.avatar_symbol, m.avatar_url, m.sub_agent_label, tbody, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_role, m.sub_agent_id, m.actor_id);
        }
      } else {
        showThinking(m.id, m.actor_name, m.avatar_color, m.avatar_symbol, m.avatar_url, m.sub_agent_label, undefined, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_role, m.sub_agent_id, m.actor_id);
      }
      if (m.thread_id && typeof setThreadProcessing === 'function') setThreadProcessing(m.id);
      else setComposerProcessing(m.id);
    }
  }
  scrollToBottom(true);
  routerOnHistory();
  if (typeof mcpApprovalsLoad === 'function') { mcpApprovalsReset(); mcpApprovalsLoad(currentRoomId); }
}

function handleWsMessage(msg, raw) {
  if (msg.type === 'auth_error') {
    showToast(msg.message || 'Session expired. Please sign in again.', { error: true, duration: 4000 });
    // Reload in place: the login overlay shows on the same URL, so a permalink survives sign-in.
    // If HTTP auth still passes but the WS keeps rejecting, show the overlay instead of reload-looping.
    const last = Number(sessionStorage.getItem('stoa-auth-reload') || 0);
    if (Date.now() - last < 30000) { showLogin(); return; }
    sessionStorage.setItem('stoa-auth-reload', String(Date.now()));
    setTimeout(() => location.reload(), 2000);
    return;
  }
  if (msg.type === 'history') {
    const roomId = currentRoomId;
    if (!(raw && feedPainted && feedPainted.roomId === roomId && feedPainted.raw === raw)) renderHistoryFeed(msg.messages);
    if (raw) { feedCachePut(roomId, raw); feedPainted = { roomId, raw }; }
    applyHistoryRuns(msg.messages);
    return;
  }
  // Any other event can change the feed, so the next history frame is rendered in full.
  feedPainted = null;

  if (msg.type === 'message_new') {
    const m = msg.message;
    if (typeof tasksNoteMessage === 'function') tasksNoteMessage(m);
    const tId = m.thread_id || null;
    if (tId) {
      // Update chip in feed for this thread's root
      if (msg.thread_summary && typeof handleThreadSummary === 'function') handleThreadSummary(msg.thread_summary);
      // Route to open thread panel if it matches
      if (typeof activeThreadId !== 'undefined' && activeThreadId === tId) {
        const body = document.getElementById('thread-body');
        if (typeof appendThreadMessage === 'function') appendThreadMessage(m, body);
        else appendMessage(m, body);
        requestAnimationFrame(() => {
          if (typeof _scrollThreadToBottom === 'function') _scrollThreadToBottom(true);
        });
      }
      if (typeof noteThreadReply === 'function') noteThreadReply(tId, m);
      // Also show in room feed if flagged for broadcast
      if (m.broadcast_reason && typeof appendFeedBroadcastRow === 'function') {
        appendFeedBroadcastRow(m);
        scrollToBottom(true);
      }
    } else {
      if (typeof appendFeedRootRow === 'function') appendFeedRootRow(m);
      else appendMessage(m);
      scrollToBottom(true);
    }
    return;
  }

  if (msg.type === 'message_broadcast') {
    if (typeof upsertFeedBroadcastRow === 'function') upsertFeedBroadcastRow(msg.message);
    // A system notice escalated after it was posted (broadcast_reason set later) now reopens its thread.
    // Runs are not touched here: a run reopened the thread when it was posted (message_new / run state).
    if (msg.message?.thread_id && msg.message.state === 'system_event' && typeof noteThreadReply === 'function') noteThreadReply(msg.message.thread_id, msg.message);
    return;
  }

  if (msg.type === 'message_broadcast_cleared') {
    if (typeof removeFeedBroadcastRow === 'function') removeFeedBroadcastRow(msg.message_id);
    return;
  }

  if (msg.type === 'thread_summary') {
    if (typeof handleThreadSummary === 'function') handleThreadSummary(msg);
    return;
  }

  if (msg.type === 'thread_status') {
    if (msg.room_id === currentRoomId && typeof setThreadCompleted === 'function') setThreadCompleted(msg.thread_id, !!msg.completed);
    return;
  }

  if (msg.type === 'system_event') {
    const dominated = ['requesting', 'idle'];
    if (dominated.includes(msg.status)) return;
    const liveStatus = getLiveStatus();
    // 'off' — skip display entirely (but still allow done-event cleanup below)
    if (liveStatus === 'off' && msg.status) return;
    // Route to thread panel or feed — thread events never leak to room
    const tId = msg.thread_id || null;
    if (tId && (typeof activeThreadId === 'undefined' || activeThreadId !== tId)) return;
    const inner = tId
      ? document.getElementById('thread-body')
      : document.getElementById('messages-inner');
    if (!inner) return;
    const baseName = msg.actor_name || 'Agent';
    const displayName = msg.sub_agent_label ? `${msg.sub_agent_label} (${baseName})` : baseName;
    const actorKey = msg.sub_agent_label ? `${baseName}:${msg.sub_agent_label}` : baseName;
    const last = inner.lastElementChild;
    const isOwnStatus = last?.classList.contains('h-system-event') && last.dataset.actor === actorKey && !last.dataset.done;
    if (!msg.status) {
      const isOwnDone = last?.classList.contains('h-system-event') && last.dataset.actor === actorKey;
      if (isOwnDone) {
        if (liveStatus === 'off') { last.remove(); } else { last.textContent = `${displayName} · selesai`; last.dataset.done = '1'; }
      }
      return;
    }
    // 'verb' — show only the first word of status
    const statusText = liveStatus === 'verb' ? msg.status.split(/\s+/)[0] : msg.status;
    if (isOwnStatus) {
      last.textContent = `${displayName} · ${statusText}`;
      return;
    }
    const el = document.createElement('div');
    el.className = 'h-system-event';
    el.dataset.actor = actorKey;
    el.textContent = `${displayName} · ${statusText}`;
    inner.appendChild(el);
    if (tId) {
      if (typeof _scrollThreadToBottom === 'function') _scrollThreadToBottom();
    } else {
      scrollToBottom();
    }
    return;
  }

  if (msg.type === 'message_queue') {
    if (msg.room_id !== currentRoomId) return;
    setQueuePosition(msg.message_id, msg.position);
    return;
  }

  if (msg.type === 'message_deleted') {
    setQueuePosition(msg.message_id, null);
    const row = document.getElementById('msg-' + msg.message_id);
    if (row) row.remove();
    return;
  }

  if (msg.type === 'message_state') {
    if (msg.thread_summary && typeof handleThreadSummary === 'function') handleThreadSummary(msg.thread_summary);
    if ((msg.state === 'requesting' || msg.state === 'streaming') && msg.actor_name) {
      const tId = msg.thread_id || null;
      // Auto-open thread panel when AI starts responding in a thread — only if no thread is currently open
      if (tId && typeof openThread === 'function' && typeof isThreadOpen === 'function' && !isThreadOpen() && !(typeof tasksKeepThreadClosed === 'function' && tasksKeepThreadClosed(tId))) {
        openThread(tId, null, { history: 'replace' });
      }
      // Thread messages never render in room feed
      if (tId && (typeof activeThreadId === 'undefined' || activeThreadId !== tId)) return;
      const targetContainer = runRowContainer(tId);
      setRunReply(msg.message_id, msg);
      const resumed = msg.state === 'streaming' ? takeInterruptedRun(msg.message_id) : null;
      const last = targetContainer?.lastElementChild;
      if (last?.classList.contains('h-system-event') && last.dataset.actor?.startsWith(msg.actor_name)) last.remove();
      showThinking(msg.message_id, msg.actor_name, msg.avatar_color, msg.avatar_symbol, msg.avatar_url, msg.sub_agent_label, targetContainer, msg.sub_agent_avatar_color, msg.sub_agent_avatar_symbol, msg.sub_agent_avatar_url, msg.sub_agent_role, msg.sub_agent_id, msg.actor_id);
      const revived = document.getElementById('msg-' + msg.message_id);
      if (resumed && revived && resumed.parent === revived.parentNode && resumed.next?.isConnected) resumed.parent.insertBefore(revived, resumed.next);
      if (tId && typeof _scrollThreadToBottom === 'function') _scrollThreadToBottom();
      if (tId && typeof setThreadProcessing === 'function') setThreadProcessing(msg.message_id);
      else setComposerProcessing(msg.message_id);
    }
    if (msg.state === 'error' || (typeof FAILURE_STATES !== 'undefined' && FAILURE_STATES.has(msg.state))) {
      setQueuePosition(msg.message_id, null);
      // A run the server ended (disconnect, timeout, updating…) sends the row's text; a bare error has none.
      if (msg.state === 'error' && typeof msg.content === 'string') showInterruptedRun(msg, runRowContainer(msg.thread_id || null));
      const el = document.getElementById('msg-' + msg.message_id);
      if (el) {
        const bubble = el.querySelector('.h-bubble, .h-thinking-bubble');
        if (bubble) {
          bubble.classList.remove('streaming');
          const isThinking = bubble.classList.contains('h-thinking-bubble');
          const isEmpty = bubble.textContent.trim() === '';
          if (isThinking || isEmpty) el.remove();
        }
        if (el.isConnected) placeRowByFeedPos(el, msg.feed_pos);
      }
      clearComposerProcessing(msg.message_id);
      if (typeof clearThreadProcessing === 'function') clearThreadProcessing(msg.message_id);
    }
    return;
  }

  if (msg.type === 'message_stream_reset') {
    const el = document.getElementById('msg-' + msg.message_id);
    if (el) {
      const bubble = el.querySelector('.h-bubble');
      if (bubble) { bubble.innerHTML = ''; bubble.classList.add('streaming'); }
    }
    return;
  }

  if (msg.type === 'message_token') {
    appendToken(msg.message_id, msg.token);
    // Scroll the right container
    if (msg.thread_id && typeof activeThreadId !== 'undefined' && activeThreadId === msg.thread_id) {
      if (typeof _scrollThreadToBottom === 'function') _scrollThreadToBottom();
    }
    return;
  }

  if (msg.type === 'message_complete') {
    setQueuePosition(msg.message_id, null);
    setRunReply(msg.message_id, msg);
    finalizeMessage(msg.message_id, msg.content, msg.file_url, msg.file_name, msg.attachments, msg.ai_model, msg.result_meta, msg.model_source);
    if (placeRowByFeedPos(document.getElementById('msg-' + msg.message_id), msg.feed_pos) && !msg.thread_id) scrollToBottom();
    clearComposerProcessing(msg.message_id);
    if (typeof clearThreadProcessing === 'function') clearThreadProcessing(msg.message_id);
    if (msg.thread_id && typeof _scrollThreadToBottom === 'function') _scrollThreadToBottom(true);
    // Update thread chip if this was a thread reply
    if (msg.thread_summary && typeof handleThreadSummary === 'function') handleThreadSummary(msg.thread_summary);
    refreshRoomList();
    if (wsPanelIsOpen()) wsRequestWorkspace();
    if (document.visibilityState !== 'visible') {
      const el = document.getElementById('msg-' + msg.message_id);
      const actorName = el?.querySelector('.h-msg-name')?.textContent || 'Agent';
      showDesktopNotif(actorName, msg.content?.slice(0, 120), currentRoomId);
    }
    return;
  }

  if (msg.type === 'message_tool') {
    if (getToolProgress() !== 'off') {
      appendToolStep(msg.message_id, msg.tool);
      wsScheduleRefresh();
    }
    return;
  }

  if (msg.type === 'model_update') {
    handleModelUpdate(msg);
    return;
  }

  if (msg.type === 'mcp_approval' || msg.type === 'mcp_approval_resolved') {
    if (typeof mcpApprovalEvent === 'function') mcpApprovalEvent(msg);
    return;
  }

  if (msg.type === 'claude_login_choose') {
    if (typeof clHandleChoose === 'function') clHandleChoose(msg);
    return;
  }

  if (msg.type === 'participant_updated') {
    if (typeof applyRsbParticipantUpdate === 'function') applyRsbParticipantUpdate(msg);
    return;
  }

  if (msg.type === 'invite_suggestion') {
    showInviteCard(msg);
    return;
  }

  if (msg.type === 'system_notice') {
    const inner = document.getElementById('messages-inner');
    if (!inner) return;
    const notice = document.createElement('div');
    notice.className = 'h-skill-notice';
    notice.textContent = msg.text;
    inner.appendChild(notice);
    scrollToBottom();
    return;
  }

  if (msg.type === 'participant_joined') {
    const actor = allActors.find(a => a.id === msg.actor_id);
    const name = actor ? actor.name : 'Someone';
    const now = new Date();
    const ts = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const inner = document.getElementById('messages-inner');
    if (inner) {
      const notice = document.createElement('div');
      notice.className = 'h-system-event';
      notice.textContent = `${name} invited to this room · ${ts}`;
      inner.appendChild(notice);
      scrollToBottom();
    }
    if (currentRoomId) {
      fjson(`/api/rooms/${currentRoomId}/participants`).then(parts => {
        roomParticipantsCache[currentRoomId] = parts;
        renderRoomDots(currentRoomId, parts);
        const room = { id: currentRoomId, title: document.querySelector('.h-room-name')?.textContent || '' };
        renderChatHeader(room, parts);
      }).catch(e => { console.error('[ws] actor_invited: failed to refresh participants', e); });
    }
    return;
  }

  if (msg.type === 'compact_start') {
    if (msg.room_id !== currentRoomId) return;
    if (msg.thread_id && (typeof activeThreadId === 'undefined' || activeThreadId !== msg.thread_id)) return;
    if (typeof showThreadCompactBar === 'function') showThreadCompactBar(msg.participants);
    return;
  }

  if (msg.type === 'compact_progress') {
    if (msg.room_id !== currentRoomId) return;
    if (msg.thread_id && (typeof activeThreadId === 'undefined' || activeThreadId !== msg.thread_id)) return;
    if (typeof updateThreadCompactBar === 'function') updateThreadCompactBar(msg.completed_participant_ids);
    return;
  }

  if (msg.type === 'compact_done') {
    if (msg.room_id !== currentRoomId) return;
    if (msg.thread_id && (typeof activeThreadId === 'undefined' || activeThreadId !== msg.thread_id)) return;
    if (typeof hideThreadCompactBar === 'function') hideThreadCompactBar();
    return;
  }

  if (msg.type === 'context_update') {
    // Route to thread context bar if update is for the open thread
    const inThread = msg.thread_id && typeof activeThreadId !== 'undefined' && activeThreadId === msg.thread_id;
    if (inThread && typeof threadContextState !== 'undefined' && typeof updateThreadContextBar === 'function') {
      threadContextState[msg.actor_id] = {
        context_tokens_used: msg.context_tokens_used,
        context_limit: msg.context_limit,
        actor_name: msg.actor_name,
        model: msg.model,
      };
      updateThreadContextBar();
    } else if (!msg.thread_id) {
      handleContextUpdate(msg);
    }
    return;
  }

  if (msg.type === 'compact_error') {
    if (msg.room_id !== currentRoomId) return;
    if (typeof hideThreadCompactBar === 'function') hideThreadCompactBar();
    showToast(msg.error || 'Compact failed', { error: true });
    return;
  }

  if (msg.type === 'server_restart') {
    handleServerRestart(msg);
    return;
  }

  if (msg.type === 'server_restarting') {
    handleServerRestarting();
    return;
  }

  if (msg.type === 'file_list') {
    if (msg.error) { console.warn('[ws] file_list error:', msg.error); wsTreeArrived(); return; }
    wsFileTreeData = msg.tree || [];
    wsFileTreeRoot = msg.root || '';
    wsModifiedFiles = new Set(msg.modified || []);
    wsTreeArrived();
    if (wsActiveView === 'files' && wsPanelIsOpen()) wsRenderContent();
    return;
  }

  if (msg.type === 'file_read') {
    if (msg.error) {
      console.warn('[ws] file_read error:', msg.error);
      const f = wsOpenFiles.find(f => f.name === msg.path);
      if (f) { f.error = msg.error; f.loaded = false; }
      if (wsActiveView === 'file' && wsActiveFile === msg.path) wsRenderContent();
      return;
    }
    const panel = document.getElementById('workspace-panel');
    if (!panel.classList.contains('open')) toggleWorkspacePanel();
    if (msg.base64) {
      const ext = wsGetExt(msg.path);
      const mimeMap = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', svg:'image/svg+xml', ico:'image/x-icon', bmp:'image/bmp', pdf:'application/pdf' };
      const existing = wsOpenFiles.find(f => f.name === msg.path);
      if (existing) { existing.base64 = msg.base64; existing.loaded = true; }
      else wsOpenFiles.push({ name: msg.path, content: '', base64: msg.base64, ext, loaded: true });
      wsActiveFile = msg.path;
      wsActiveView = 'file';
      wsRenderTabs();
      wsRenderContent();
    } else {
      wsOpenFile(msg.path, msg.content);
      if (msg.mtime) wsFileMtimes[msg.path] = msg.mtime;
    }
    return;
  }

  if (msg.type === 'git_diff') {
    if (msg.error) { console.warn('[ws] git_diff error:', msg.error); return; }
    wsGitDiffData = msg.files || [];
    wsRenderGitBadge();
    if (wsActiveView === 'git' && wsPanelIsOpen()) wsRenderContent();
    return;
  }

  if (msg.type === 'file_write_result') {
    if (msg.ok) {
      wsEditDirty = false;
      const f = wsOpenFiles.find(f => f.name === wsActiveFile);
      if (f) f.content = wsEditContent;
      if (msg.mtime) wsFileMtimes[msg.path] = msg.mtime;
      const key = 'stoa-draft-' + (currentRoomId || '') + '-' + msg.path;
      try { localStorage.removeItem(key); } catch {}
      wsRenderTabs();
      wsShowToast('File saved', 'success');
    } else if (msg.error === 'conflict') {
      if (msg.current_mtime) wsFileMtimes[msg.path] = msg.current_mtime;
      wsShowDialog('File changed', '<strong>' + wsEscHtml(msg.path?.split('/').pop()) + '</strong> was modified externally while you were editing. Overwrite the disk version with your edits, or reload?',
        [{ label: 'Cancel', cls: 'ghost' },
         { label: 'Overwrite', cls: 'danger', action: () => { delete wsFileMtimes[msg.path]; wsSaveFile(); } },
         { label: 'Reload', cls: 'primary', action: () => { wsEditMode = false; wsEditDirty = false; ws.send(JSON.stringify({ type: 'file_read', path: msg.path })); } }]);
    } else {
      wsShowToast('Save failed — ' + (msg.error || 'unknown error'), 'error');
    }
    wsEditSaving = false;
    wsRenderToolbarActions();
    return;
  }

  if (msg.type === 'file_create_result') {
    if (msg.ok) {
      wsShowToast('Created ' + msg.path, 'success');
      if (ws) ws.send(JSON.stringify({ type: 'file_list' }));
    } else { wsShowToast('Create failed — ' + (msg.error || 'unknown'), 'error'); }
    return;
  }

  if (msg.type === 'file_delete_result') {
    if (msg.ok) {
      wsCloseFile(msg.path);
      wsShowToast('Deleted', 'success');
      if (ws) ws.send(JSON.stringify({ type: 'file_list' }));
    } else { wsShowToast('Delete failed — ' + (msg.error || 'unknown'), 'error'); }
    return;
  }

  if (msg.type === 'file_rename_result') {
    if (msg.ok) {
      const f = wsOpenFiles.find(f => f.name === msg.path);
      if (f) { f.name = msg.new_path; if (wsActiveFile === msg.path) wsActiveFile = msg.new_path; }
      wsRenderTabs();
      wsShowToast('Renamed', 'success');
      if (ws) ws.send(JSON.stringify({ type: 'file_list' }));
    } else { wsShowToast('Rename failed — ' + (msg.error || 'unknown'), 'error'); }
    return;
  }

  if (msg.type === 'room_model_changed') {
    if (typeof handleModelUpdate === 'function') handleModelUpdate(msg);
    if (typeof _setDropdownValue === 'function') {
      // model_config carries platform_id — pass it through so only the correct row is highlighted.
      const platformId = typeof parsePlatformId === 'function' ? parsePlatformId(msg.model_config) : null;
      _setDropdownValue(msg.model, null, platformId);
    }
    if (typeof _refreshModelResolution === 'function') _refreshModelResolution();
    return;
  }

  if (msg.type === 'send_error') {
    console.warn('[send_error]', msg.error, msg.code);
    showToast(msg.error || 'Message failed to send', { error: true, duration: 5000 });
    return;
  }

  if (msg.type === 'display_settings') {
    applyDisplaySettings(msg.room, msg.global);
    return;
  }

  if (msg.type === 'room_setting') {
    if (msg.key === 'busy_input_mode') window.currentBusyInputMode = msg.value || 'interrupt';
    applyRoomDisplaySetting(msg.key, msg.value);
    return;
  }

  if (msg.type === 'room_setting_ack') {
    if (msg.key === 'busy_input_mode') window.currentBusyInputMode = msg.value || 'interrupt';
    applyRoomDisplaySetting(msg.key, msg.value);
    return;
  }

  if (msg.type === 'thread_limit_reached') {
    if (msg.room_id === currentRoomId) {
      showToast(`Thread limit (${msg.max_active_threads}) reached — the agent did not process this message`, { error: true, duration: 5000 });
      const threadId = msg.thread_id;
      if (threadId) {
        const rootRow = document.getElementById('msg-' + threadId);
        if (rootRow && !rootRow.querySelector('.h-thread-limit-notice')) {
          const notice = document.createElement('div');
          notice.className = 'h-thread-limit-notice';
          notice.style.cssText = 'font-size:11.5px;color:var(--h-red);margin-top:4px;padding:2px 6px;background:var(--h-danger-note-bg);border-radius:4px;display:inline-block';
          notice.textContent = `Thread limit (${msg.max_active_threads}) reached`;
          const col = rootRow.querySelector('.t-col') || rootRow;
          col.appendChild(notice);
        }
      }
    }
    return;
  }

  if (msg.type === 'queue_updated') {
    _updateQueuePill(msg.queued || 0);
    return;
  }

  if (msg.type === 'task_upsert' || msg.type === 'task_delete' || msg.type === 'task_event' || msg.type === 'task_settings') {
    tasksHandleWs(msg);
    return;
  }

  if (msg.type === 'room_schedule_changed') {
    onRoomScheduleChanged(msg.room_id);
    return;
  }

  if (msg.type === 'sub_agent_updated') {
    const sa = msg.sub_agent;
    if (!sa) return;
    for (const rid of Object.keys(roomSubAgentsCache)) {
      const list = roomSubAgentsCache[rid];
      const idx = list.findIndex(s => s.id === sa.id);
      if (idx !== -1) list[idx] = { ...list[idx], ...sa };
    }
    refreshSubAgentAvatars(sa);
    return;
  }

  if (msg.type === 'actor_updated') {
    // The server sends it to every human socket, the global one included: that one handles it, unless
    // it is down at the moment.
    if (globalWs?.readyState !== WebSocket.OPEN) handleActorUpdated(msg);
    return;
  }
}

function handleActorUpdated(msg) {
  const a = msg.actor;
  if (!a || !Number.isInteger(a.id)) return;
  applyActorUpdate(actorDisplayFields(a));
}

function actorDisplayFields(a) {
  return {
    id: a.id,
    name: typeof a.name === 'string' && a.name ? a.name : (allActors.find(x => x.id === a.id)?.name || ''),
    avatar_color: typeof a.avatar_color === 'string' ? a.avatar_color : null,
    avatar_symbol: typeof a.avatar_symbol === 'string' ? a.avatar_symbol : null,
    avatar_url: safeAvatarUploadUrl(a.avatar_url),
  };
}

// actor_updated sent while the global socket was down is lost: on (re)connect, re-read /api/actors and
// repaint what changed.
let _actorResyncSeq = 0;
async function resyncActors() {
  const seq = ++_actorResyncSeq;
  let fresh;
  try { fresh = await fjson('/api/actors'); } catch { return; }
  if (seq !== _actorResyncSeq || !Array.isArray(fresh)) return;
  if (typeof sResyncEnvHealth === 'function') sResyncEnvHealth(fresh);
  for (const f of fresh) {
    if (!f || !Number.isInteger(f.id)) continue;
    const known = allActors.find(x => x.id === f.id);
    const next = actorDisplayFields(f);
    if (!known) { allActors.push(f); actorByName[f.name] = f; applyActorUpdate(next); continue; }
    if (['name', 'avatar_color', 'avatar_symbol', 'avatar_url'].some(k => (known[k] ?? null) !== next[k])) applyActorUpdate(next);
  }
}

// Only a same-origin upload path may become an <img src>; anything else falls back to the seal.
function safeAvatarUploadUrl(url) {
  return typeof url === 'string' && /^\/uploads\/[^\s\\]+$/.test(url) && !url.includes('..') ? url : null;
}

// Caches first, then the rendered avatars and name labels: feed, thread, thinking rows, thread chips,
// room header, room-list dots, schedules, skills, Agents settings, and the human seals in the sidebar
// footer, app nav and composer.
function applyActorUpdate(actor) {
  const fields = { name: actor.name, avatar_color: actor.avatar_color, avatar_symbol: actor.avatar_symbol, avatar_url: actor.avatar_url };
  const known = allActors.find(x => x.id === actor.id);
  if (known) {
    if (known.name !== actor.name) {
      if (actorByName[known.name] === known) delete actorByName[known.name];
      actorByName[actor.name] = known;
    }
    Object.assign(known, fields);
  }
  for (const [rid, parts] of Object.entries(roomParticipantsCache)) {
    let hit = false;
    for (const p of parts || []) if (p.actor_id === actor.id) { Object.assign(p, fields); hit = true; }
    if (hit && typeof renderRoomDots === 'function') renderRoomDots(Number(rid), parts);
  }
  for (const subs of Object.values(roomSubAgentsCache)) {
    for (const sa of subs || []) {
      if (sa.parent_actor_id !== actor.id) continue;
      Object.assign(sa, { parent_name: actor.name, parent_avatar_color: actor.avatar_color, parent_avatar_symbol: actor.avatar_symbol, parent_avatar_url: actor.avatar_url });
    }
  }
  refreshActorAvatars(actor);
  refreshActorNames(actor);
  if (typeof refreshThreadChips === 'function') refreshThreadChips(actor.id);
  if (typeof onScheduleActorUpdated === 'function') onScheduleActorUpdated(actor);
  if (humanActor && humanActor.id === actor.id) {
    if (humanActor !== known) Object.assign(humanActor, fields);
    if (typeof renderSidebarFooter === 'function') renderSidebarFooter();
    if (typeof renderComposerSeal === 'function') renderComposerSeal();
  }
  if (typeof reloadRsbAgentsPanel === 'function') reloadRsbAgentsPanel();
}

// ── Server restart (same-port) notification ──────────────────────────────
let _serverRestartPending = false;
function handleServerRestarting() {
  _serverRestartPending = true;
  if (typeof showAppNotice === 'function') showAppNotice('running');
}
function _onGlobalWsReconnectAfterRestart() {
  if (!_serverRestartPending) return;
  _serverRestartPending = false;
  if (typeof showAppNotice === 'function') showAppNotice('done');
  if (typeof sLoadProcessManager === 'function') sLoadProcessManager();
}

// ── Server restart notification ───────────────────────────────────────────
let pendingRestartUrl = null;
function handleServerRestart(msg) {
  const safePort = String(msg.new_port).replace(/\D/g, '');
  pendingRestartUrl = safePort;
  const newOrigin = location.protocol + '//' + location.hostname + ':' + safePort;
  const banner = document.createElement('div');
  banner.className = 'h-restart-banner';
  banner.textContent = `Server berpindah ke port ${safePort}. `;
  const link = document.createElement('a');
  link.href = newOrigin + location.pathname;
  link.textContent = 'Buka di tab baru';
  banner.appendChild(link);
  banner.appendChild(document.createTextNode(' atau tunggu redirect otomatis...'));
  document.body.appendChild(banner);
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  if (globalWs) { globalWs.onclose = null; globalWs.close(); globalWs = null; }
  setTimeout(() => { location.href = newOrigin + location.pathname; }, 4000);
}

