// ── Thread feed — roots-only renderer ──────────────────────────────────────
// threadSummaries: rootMsgId → {count, last_at, active, completed, participants}
const threadSummaries = {};

// ── Slack-style root row renderer ──────────────────────────────────────────
function appendFeedRootRow(m, inner) {
  if (!inner) inner = document.getElementById('messages-inner');
  if (!inner) return;
  if (m.id && document.getElementById('msg-' + m.id)) return;

  if (m.created_at) {
    const ts = m.created_at.endsWith('Z') ? m.created_at : m.created_at.replace(' ', 'T') + 'Z';
    maybeInsertDaySep(inner, ts);
  }

  const row = document.createElement('div');
  row.className = 't-root-row h-feed-root';
  row.id = 'msg-' + m.id;
  row.dataset.rootId = m.id;
  setRowFeedPos(row, m.feed_pos);
  if (m.state === 'error') row.dataset.runInterrupted = '1';

  // Avatar (36px)
  const avatarWrap = document.createElement('div');
  avatarWrap.className = 't-avatar';
  if (m.actor_type === 'ai' && m.automation?.provider) {
    avatarWrap.appendChild(makeAgentViaConnAvatarEl(m, 36));
  } else if (m.automation?.provider) {
    avatarWrap.appendChild(makeAutomationAvatarEl(m.automation.provider, 36));
  } else {
    avatarWrap.appendChild(makeAvatarEl(m.actor_name, m.avatar_color, m.avatar_url, 36, m.sub_agent_label, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_id, m.actor_id));
  }
  row.appendChild(avatarWrap);

  if (m.automation) row.classList.add('t-automation-row');

  // Right column: name+time, content, reply summary
  const col = document.createElement('div');
  col.className = 't-col';

  const meta = document.createElement('div');
  meta.className = 't-meta';

  const nameEl = document.createElement('span');
  nameEl.className = 't-name';
  if (m.actor_type === 'ai' && m.automation) {
    nameEl.style.color = m.avatar_color;
    nameEl.textContent = m.sub_agent_label || m.actor_name;
  } else if (m.automation) {
    nameEl.textContent = m.automation.name || m.actor_name;
  } else {
    nameEl.style.color = m.avatar_color;
    nameEl.textContent = m.sub_agent_label || m.actor_name;
  }
  if (msgShowsActorName(m)) tagActorName(nameEl, m.actor_id);
  meta.appendChild(nameEl);

  if (m.actor_type === 'ai' && m.automation) {
    meta.appendChild(makeAutomationTagEl(m));
  } else if (m.automation) {
    meta.appendChild(makeAutomationTagEl(m));
  }

  if (m.created_at) {
    const timeEl = document.createElement('span');
    timeEl.className = 't-time';
    const ts = m.created_at.endsWith('Z') ? m.created_at : m.created_at.replace(' ', 'T') + 'Z';
    const dateObj = new Date(ts);
    timeEl.textContent = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    timeEl.title = dateObj.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    meta.appendChild(timeEl);
  }
  col.appendChild(meta);
  const roleEl = makeSubAgentRoleEl(m.sub_agent_label, m.sub_agent_role);
  if (roleEl) col.appendChild(roleEl);

  if (m.content) {
    const content = document.createElement('div');
    content.className = 't-content';
    content.innerHTML = highlightMentions(renderMarkdown(m.content));
    col.appendChild(content);
  }

  const errorDetail = buildRunErrorDetail(m.result_meta);
  if (errorDetail) col.appendChild(errorDetail);
  const authAction = typeof buildClaudeAuthAction === 'function' ? buildClaudeAuthAction(m.result_meta, m.room_id) : null;
  if (authAction) col.appendChild(authAction);

  const skillChips = buildSkillRefChips(m.skill_refs);
  if (skillChips) col.appendChild(skillChips);

  if (typeof renderAttachments === 'function') {
    const attachWrap = document.createElement('div');
    attachWrap.className = 't-attachments';
    renderAttachments(attachWrap, m);
    if (attachWrap.children.length > 0) col.appendChild(attachWrap);
  }

  renderSavedTrail(col, m);

  const actions = document.createElement('div');
  actions.className = 'h-msg-actions';
  actions.innerHTML =
    `<button class="h-msg-action-btn" data-action="copy" title="Copy"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>` +
    `<button class="h-msg-action-btn" data-action="delete" title="Delete"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>`;
  actions.querySelector('[data-action="copy"]').onclick = async function(e) {
    e.stopPropagation();
    if (await copyToClipboard(m.content || '')) showCopyFeedback(this);
  };
  actions.querySelector('[data-action="delete"]').onclick = (e) => { e.stopPropagation(); deleteMessage(m.id); };
  addMessageLinkAction(actions, m.id, null, m.room_id);
  col.style.position = 'relative';
  col.appendChild(actions);

  row.appendChild(col);
  inner.appendChild(row);

  row.addEventListener('click', e => {
    if (e.target.closest('a, button, .h-thread-chip, .h-msg-action-btn, .h-run-error')) return;
    openThread(m.id);
  });

  if (m.thread && m.thread.count > 0) {
    const chip = _buildThreadChip(m.id);
    if (chip) col.appendChild(chip);
  }

  if (typeof addCopyButtons === 'function') addCopyButtons(row);
  if (typeof linkifyFilePaths === 'function') linkifyFilePaths(row);
  if (typeof externalLinksNewTab === 'function') externalLinksNewTab(row);
}

function _relativeTime(isoStr) {
  if (!isoStr) return '';
  const ts = isoStr.endsWith('Z') ? isoStr : isoStr.replace(' ', 'T') + 'Z';
  const diff = (Date.now() - new Date(ts).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
  return Math.floor(diff / 86400) + 'd ago';
}

function _buildThreadChip(rootId) {
  const s = threadSummaries[rootId];
  if (!s || s.count < 1) return null;

  const chip = document.createElement('div');
  chip.className = 'h-thread-chip' + (s.active ? ' active' : '') + (s.completed ? ' is-complete' : '');
  chip.dataset.rootId = rootId;

  if (s.participant_ids?.length || s.sub_agent_participants?.length) {
    const avatars = document.createElement('span');
    avatars.className = 'h-thread-chip-avatars';
    const items = [];
    const saParentIds = new Set((s.sub_agent_participants || []).map(sa => sa.actor_id));
    (s.participant_ids || []).forEach(aid => {
      const actor = allActors.find(a => a.id === aid);
      if (!actor) return;
      if (saParentIds.has(aid)) return; // sub-agent actors added below with label
      items.push({ actor, subLabel: null });
    });
    const roomSubs = roomSubAgentsCache[currentRoomId] || [];
    (s.sub_agent_participants || []).forEach(sa => {
      const actor = allActors.find(a => a.id === sa.actor_id);
      if (!actor) return;
      const sub = roomSubs.find(r => r.label === sa.label && r.parent_actor_id === sa.actor_id);
      items.push({ actor, subLabel: sa.label, sub });
    });
    const show = items.slice(0, 4);
    show.forEach((item, i) => {
      const av = makeAvatarEl(item.actor.name, item.actor.avatar_color, item.actor.avatar_url, 20, item.subLabel, item.sub?.avatar_color, item.sub?.avatar_symbol, item.sub?.avatar_url, item.sub?.id);
      const el = av.nodeType === 1 ? av : av;
      if (el.classList) el.classList.add('h-thread-chip-av');
      else el.className = (el.className || '') + ' h-thread-chip-av';
      el.style.zIndex = show.length - i;
      if (i > 0) el.style.marginLeft = '-6px';
      avatars.appendChild(el);
    });
    chip.appendChild(avatars);
  }

  if (s.active) {
    const pulse = document.createElement('span');
    pulse.className = 'h-thread-pulse';
    chip.appendChild(pulse);
  }

  const count = document.createElement('span');
  count.className = 'h-thread-chip-count';
  count.textContent = s.count + (s.count === 1 ? ' reply' : ' replies');
  chip.appendChild(count);

  if (s.completed) {
    const done = document.createElement('span');
    done.className = 'h-thread-chip-done';
    done.innerHTML = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.4"/><polyline points="5.4 8.2 7.2 10 10.6 6.3"/></svg>';
    done.appendChild(document.createTextNode('complete'));
    chip.appendChild(done);
  }

  if (s.last_at) {
    const when = document.createElement('span');
    when.className = 'h-thread-chip-time';
    when.textContent = _relativeTime(s.last_at);
    chip.appendChild(when);
  }

  chip.addEventListener('click', e => {
    e.stopPropagation();
    openThread(rootId);
  });

  return chip;
}

function updateThreadChip(rootId) {
  const existing = document.querySelector(`.h-thread-chip[data-root-id="${rootId}"]`);
  const s = threadSummaries[rootId];
  if (!s) return;

  const row = document.getElementById('msg-' + rootId);
  if (!row) return;

  if (existing) existing.remove();
  const chip = _buildThreadChip(rootId);
  if (chip) {
    const target = row.querySelector('.t-col') || row.querySelector('.h-msg-body');
    if (target) target.appendChild(chip);
  }
}

// actor_updated: rebuild the chips this actor appears in, from the refreshed allActors. A swapped
// avatar alone would drop the chip's own class and overlap styling.
function refreshThreadChips(actorId) {
  for (const [rootId, s] of Object.entries(threadSummaries)) {
    if (s.participant_ids?.includes(actorId) || s.sub_agent_participants?.some(sa => sa.actor_id === actorId)) updateThreadChip(rootId);
  }
}

// Called on thread_summary WS event. The server derives `completed`; a summary without it keeps the
// last known state (a new reply flips it via noteThreadReply).
function handleThreadSummary(msg) {
  const prev = threadSummaries[msg.root_id];
  const completed = typeof msg.completed === 'boolean' ? msg.completed : !!prev?.completed;
  threadSummaries[msg.root_id] = {
    count: msg.count,
    last_at: msg.last_at,
    active: msg.active,
    completed,
    participant_ids: msg.participant_ids || [],
    sub_agent_participants: msg.sub_agent_participants || [],
  };
  updateThreadChip(msg.root_id);
  if (completed !== !!prev?.completed) _threadCompletionChanged(msg.root_id, completed);
}

// thread_status WS event, PUT response, and the client-side reopen on a new reply.
function setThreadCompleted(rootId, completed) {
  const s = threadSummaries[rootId];
  if (s && s.completed !== completed) {
    s.completed = completed;
    updateThreadChip(rootId);
  }
  _threadCompletionChanged(rootId, completed);
}

// A new message in a thread reopens it (the server derives the same from the newest reply id).
// A system notice (compacted, config, agent offline) is not a reply and keeps the thread complete,
// unless it is escalated to the room feed (broadcast_reason) — same rule as THREAD_COMPLETED in
// lib/room-messages.js.
function threadReplyReopens(m) {
  return !m || m.state !== 'system_event' || !!m.broadcast_reason;
}

function noteThreadReply(rootId, m) {
  if (!threadReplyReopens(m)) return;
  setThreadCompleted(rootId, false);
}

function _threadCompletionChanged(rootId, completed) {
  if (typeof syncThreadCompleteBtn === 'function') syncThreadCompleteBtn(rootId, completed);
}

// After loading feed messages, attach chips from pre-fetched thread data
function attachThreadChips(messages) {
  for (const m of messages) {
    if (!m.thread_id && m.thread) {
      threadSummaries[m.id] = {
        count: m.thread.count || 0,
        last_at: m.thread.last_at,
        active: m.thread.active || false,
        completed: !!m.thread.completed,
        participant_ids: m.thread.participant_ids || [],
        sub_agent_participants: m.thread.sub_agent_participants || [],
      };
      if (m.thread.count > 0) updateThreadChip(m.id);
    }
  }
}

// Make root messages clickable to open thread
function makeFeedMessageClickable(msgId) {
  const row = document.getElementById('msg-' + msgId);
  if (!row) return;
  row.classList.add('h-feed-root');
  row.dataset.rootId = msgId;
  row.addEventListener('click', e => {
    if (e.target.closest('.h-msg-action-btn, .h-thread-chip, a, button, .h-reply-quote')) return;
    openThread(msgId);
  });
}

// ── Broadcast row renderer ──────────────────────────────────────────────────
const _broadcastReasonMap = { automation_match: 'automation match', error: 'error', limit: 'limit' };

// Renders a thread message as a secondary row in the room feed (like Slack's
// "also send to channel"). Same message row, different DOM container.
function appendFeedBroadcastRow(m, inner) {
  if (!inner) inner = document.getElementById('messages-inner');
  if (!inner) return;
  if (document.getElementById('broadcast-' + m.id)) return;

  if (m.created_at) {
    const ts = m.created_at.endsWith('Z') ? m.created_at : m.created_at.replace(' ', 'T') + 'Z';
    maybeInsertDaySep(inner, ts);
  }

  const row = document.createElement('div');
  row.className = 't-root-row t-broadcast-row h-feed-root';
  row.id = 'broadcast-' + m.id;
  row.dataset.broadcastId = m.id;
  row.dataset.rootId = m.thread_id;
  setRowFeedPos(row, m.feed_pos);

  // Broadcast header label
  const header = document.createElement('div');
  header.className = 't-broadcast-header';

  const fromBadge = document.createElement('span');
  fromBadge.className = 't-broadcast-badge t-broadcast-badge--from-thread';
  fromBadge.textContent = 'From thread';
  header.appendChild(fromBadge);

  const preview = document.createElement('span');
  preview.className = 't-broadcast-preview';
  const snippet = (m.thread_root_preview || '').slice(0, 80);
  preview.textContent = '↳ replied in thread' + (snippet ? ': ' + snippet : '');
  header.appendChild(preview);

  const badge = document.createElement('span');
  badge.className = 't-broadcast-badge t-broadcast-badge--' + (m.broadcast_reason || 'error') + ' t-broadcast-reason-badge';
  badge.textContent = _broadcastReasonMap[m.broadcast_reason] || m.broadcast_reason;
  header.appendChild(badge);

  row.appendChild(header);

  // Message body (same layout as appendFeedRootRow)
  const body = document.createElement('div');
  body.className = 't-broadcast-body';

  const avatarWrap = document.createElement('div');
  avatarWrap.className = 't-avatar';
  if (m.actor_type === 'ai' && m.automation?.provider) {
    avatarWrap.appendChild(makeAgentViaConnAvatarEl(m, 36));
  } else if (m.automation?.provider) {
    avatarWrap.appendChild(makeAutomationAvatarEl(m.automation.provider, 36));
  } else {
    avatarWrap.appendChild(makeAvatarEl(m.actor_name, m.avatar_color, m.avatar_url, 36, m.sub_agent_label, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_id, m.actor_id));
  }
  body.appendChild(avatarWrap);

  const col = document.createElement('div');
  col.className = 't-col';

  const meta = document.createElement('div');
  meta.className = 't-meta';

  const nameEl = document.createElement('span');
  nameEl.className = 't-name';
  if (m.actor_type === 'ai' && m.automation) {
    nameEl.style.color = m.avatar_color;
    nameEl.textContent = m.sub_agent_label || m.actor_name;
  } else if (m.automation) {
    nameEl.textContent = m.automation.name || m.actor_name;
  } else {
    nameEl.style.color = m.avatar_color;
    nameEl.textContent = m.sub_agent_label || m.actor_name;
  }
  if (msgShowsActorName(m)) tagActorName(nameEl, m.actor_id);
  meta.appendChild(nameEl);

  if (m.created_at) {
    const timeEl = document.createElement('span');
    timeEl.className = 't-time';
    const ts = m.created_at.endsWith('Z') ? m.created_at : m.created_at.replace(' ', 'T') + 'Z';
    const dateObj = new Date(ts);
    timeEl.textContent = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    timeEl.title = dateObj.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    meta.appendChild(timeEl);
  }
  col.appendChild(meta);
  const roleEl = makeSubAgentRoleEl(m.sub_agent_label, m.sub_agent_role);
  if (roleEl) col.appendChild(roleEl);

  setBroadcastContent(col, m.content);

  body.appendChild(col);
  row.appendChild(body);

  // Mirror of a thread message: copy + link only. Delete belongs in the thread itself.
  const actions = document.createElement('div');
  actions.className = 'h-msg-actions';
  actions.innerHTML =
    `<button class="h-msg-action-btn" data-action="copy" title="Copy"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>`;
  actions.querySelector('[data-action="copy"]').onclick = async function(e) {
    e.stopPropagation();
    if (await copyToClipboard(m.content || '')) showCopyFeedback(this);
  };
  addMessageLinkAction(actions, m.id, m.thread_id, m.room_id);
  row.appendChild(actions);

  inner.appendChild(row);

  row.addEventListener('click', e => {
    if (e.target.closest('a, button')) return;
    openThread(m.thread_id, m.id);
  });

  if (typeof addCopyButtons === 'function') addCopyButtons(row);
  if (typeof linkifyFilePaths === 'function') linkifyFilePaths(row);
  if (typeof externalLinksNewTab === 'function') externalLinksNewTab(row);
}

function setBroadcastContent(col, text) {
  col.querySelector('.t-content')?.remove();
  if (!text) return;
  const content = document.createElement('div');
  content.className = 't-content';
  content.innerHTML = highlightMentions(renderMarkdown(text));
  col.appendChild(content);
}

function upsertFeedBroadcastRow(m) {
  const existing = document.getElementById('broadcast-' + m.id);
  if (!existing) {
    appendFeedBroadcastRow(m);
    scrollToBottom(true);
    return;
  }
  // A run that failed again re-sends its row: refresh the text, it may differ from the first failure.
  const col = existing.querySelector('.t-col');
  if (col) setBroadcastContent(col, m.content);
  // Update reason badge if reason changed
  const badge = existing.querySelector('.t-broadcast-reason-badge');
  if (badge && m.broadcast_reason) {
    badge.className = 't-broadcast-badge t-broadcast-badge--' + m.broadcast_reason + ' t-broadcast-reason-badge';
    badge.textContent = _broadcastReasonMap[m.broadcast_reason] || m.broadcast_reason;
  }
  placeRowByFeedPos(existing, m.feed_pos);
}

// The run recovered and its error/limit echo was cleared server-side; after a
// reload the reply lives only in its thread, so drop the feed copy live too.
function removeFeedBroadcastRow(messageId) {
  document.getElementById('broadcast-' + messageId)?.remove();
}

function clearThreadSummaries() {
  Object.keys(threadSummaries).forEach(k => delete threadSummaries[k]);
}

