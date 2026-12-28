// ── Model tag helper ─────────────────────────────────────────────────────────
const _FALLBACK_SOURCE_LABELS = {
  agent_default: 'not using the room model — using agent default',
  harness_default: 'not using the room model — using harness default',
  cli_default: 'not using the room model — using CLI default',
};

function buildModelTag(aiModel, modelSource) {
  const tag = document.createElement('div');
  tag.className = 'h-msg-model';
  tag.appendChild(document.createTextNode(aiModel));
  const tooltip = modelSource && _FALLBACK_SOURCE_LABELS[modelSource];
  if (tooltip) {
    const icon = document.createElement('span');
    icon.className = 'h-msg-model-fallback';
    icon.textContent = '↪';
    icon.title = tooltip;
    tag.appendChild(icon);
  }
  return tag;
}

// ── Day separator ───────────────────────────────────────────────────────────
let _lastDayKey = null;

function resetDaySeparator() { _lastDayKey = null; }

function dayLabel(date) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (d.getTime() === today.getTime()) return 'Today';
  if (d.getTime() === yesterday.getTime()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

function makeDaySeparator(dateStr) {
  const el = document.createElement('div');
  el.className = 'h-day-separator';
  el.setAttribute('data-day', dateStr);
  const label = document.createElement('span');
  label.className = 'h-day-separator-label';
  label.textContent = dateStr;
  el.appendChild(label);
  return el;
}

function maybeInsertDaySep(inner, ts) {
  const d = new Date(ts);
  const key = d.toLocaleDateString();
  if (key === _lastDayKey) return;
  _lastDayKey = key;
  inner.appendChild(makeDaySeparator(dayLabel(d)));
}

// ── Feed position ───────────────────────────────────────────────────────────
// A reply row is created at turn start, so its id sits before the agent's own
// progress messages. On completion the server may move its feed_pos past them;
// the row follows, moving forward only, so separators and status lines stay put.
function setRowFeedPos(row, feedPos) {
  if (row && feedPos != null && Number.isFinite(Number(feedPos))) row.dataset.feedPos = String(feedPos);
}

function rowFeedPos(el) {
  if (el.dataset?.feedPos) return Number(el.dataset.feedPos);
  const m = /^(?:msg|broadcast)-(\d+)$/.exec(el.id || '');
  return m ? Number(m[1]) : null;
}

function placeRowByFeedPos(row, feedPos) {
  const pos = Number(feedPos);
  if (!row || feedPos == null || !Number.isFinite(pos)) return false;
  row.dataset.feedPos = String(pos);
  let anchor = null;
  for (let el = row.nextElementSibling; el; el = el.nextElementSibling) {
    const p = rowFeedPos(el);
    if (p != null && p <= pos) anchor = el;
  }
  if (!anchor) return false;
  anchor.after(row);
  return true;
}

// ── Result chip (Phase 4) ────────────────────────────────────────────────────
// Quiet metadata line under an agent bubble: how the run ended + token/duration
// cost. `raw` is the JSON string stored in messages.result_meta (or null).
// Returns a DOM node, or null when there is nothing to show.
const _RESULT_EXIT = {
  completed:      { glyph: '✓', label: 'completed' },
  stopped:        { glyph: '⏹', label: 'stopped' },
  timeout:        { glyph: '⚠', label: 'timeout' },
  error:          { glyph: '⚠', label: 'error' },
  max_iterations: { glyph: '⏸', label: 'max iterations' },
  interrupted:    { glyph: '⏹', label: 'interrupted' },
  failed:         { glyph: '⚠', label: 'failed' },
};
const FAILURE_STATES = new Set(['timeout', 'error', 'max_iterations', 'failed', 'interrupted']);
function _fmtTokens(n) {
  if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k';
  return String(n);
}
function _fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60), r = s % 60;
  return r ? m + 'm ' + r + 's' : m + 'm';
}
function buildResultChip(raw) {
  if (!raw) return null;
  let meta = raw;
  if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch { return null; } }
  if (!meta || typeof meta !== 'object' || !meta.exit_reason) return null;
  const e = _RESULT_EXIT[meta.exit_reason] || { glyph: '•', label: String(meta.exit_reason) };
  const parts = [e.glyph + ' ' + e.label];
  const tok = meta.tokens;
  if (tok && (tok.input || tok.output)) parts.push(_fmtTokens((tok.input || 0) + (tok.output || 0)) + ' tok');
  if (meta.duration_ms) parts.push(_fmtDuration(meta.duration_ms));
  const chip = document.createElement('div');
  chip.className = 'h-msg-result' + (FAILURE_STATES.has(meta.exit_reason) ? ' warn' : '');
  chip.textContent = parts.join(' · ');
  return chip;
}

// Expandable harness failure detail (result_meta.error_detail, already redacted by agent + server).
// Shown only for failed runs; every value goes through textContent.
function buildRunErrorDetail(raw) {
  if (!raw) return null;
  let meta = raw;
  if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch { return null; } }
  if (!meta || typeof meta !== 'object' || !FAILURE_STATES.has(meta.exit_reason)) return null;
  const d = meta.error_detail;
  if (!d || typeof d !== 'object') return null;
  const facts = [];
  if (typeof d.harness === 'string' && d.harness) facts.push(['Harness', d.harness]);
  if (Number.isInteger(d.exit_code)) facts.push(['Exit code', String(d.exit_code)]);
  if (typeof d.signal === 'string' && d.signal) facts.push(['Signal', d.signal]);
  const tail = typeof d.stderr_tail === 'string' ? d.stderr_tail.replace(/\s+$/, '') : '';
  if (!facts.length && !tail) return null;

  const box = document.createElement('details');
  box.className = 'h-run-error';
  const summary = document.createElement('summary');
  summary.textContent = 'Error details';
  box.appendChild(summary);
  if (facts.length) {
    const dl = document.createElement('dl');
    dl.className = 'h-run-error-facts';
    for (const [k, v] of facts) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      const pair = document.createElement('div');
      pair.append(dt, dd);
      dl.appendChild(pair);
    }
    box.appendChild(dl);
  }
  if (tail) {
    const pre = document.createElement('pre');
    pre.className = 'h-run-error-log';
    const code = document.createElement('code');
    code.textContent = tail;
    pre.appendChild(code);
    box.appendChild(pre);
  }
  return box;
}

// ── Reply quote ──────────────────────────────────────────────────────────────
// The one renderer for m.reply_msg: feed fallback, thread panel and live run bubbles.
// skill_refs: [{id, name, version}] (or its JSON text, as stored) resolved by the server when the run was routed.
function buildSkillRefChips(raw) {
  let refs = raw;
  if (typeof raw === 'string') { try { refs = JSON.parse(raw); } catch { return null; } }
  if (!Array.isArray(refs)) return null;
  const valid = refs.filter(r => r && Number.isInteger(r.id) && r.id > 0 && typeof r.name === 'string');
  if (!valid.length) return null;
  const wrap = document.createElement('div');
  wrap.className = 'h-skill-refs';
  valid.slice(0, 3).forEach(r => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'h-skill-ref';
    const label = document.createElement('span');
    label.className = 'h-skill-ref-label';
    label.textContent = 'used';
    const name = document.createElement('span');
    name.className = 'h-skill-ref-name';
    name.textContent = `/${r.name}${Number.isInteger(r.version) ? ` v${r.version}` : ''}`;
    chip.append(label, name);
    chip.title = `Open /${r.name} in Skills`;
    chip.addEventListener('click', e => { e.stopPropagation(); skillsOpenById(r.id); });
    wrap.appendChild(chip);
  });
  return wrap;
}

function buildReplyQuote(m) {
  const quote = document.createElement('div');
  quote.className = 'h-reply-quote';
  const name = document.createElement('div');
  name.className = 'h-reply-quote-name';
  name.style.color = m.reply_msg.avatar_color || 'var(--h-ink)';
  name.textContent = m.reply_msg.actor_name || '';
  const text = document.createElement('div');
  text.className = 'h-reply-quote-text';
  for (const a of getAttachments(m.reply_msg)) {
    const file = document.createElement('div');
    file.className = 'h-reply-quote-file';
    file.textContent = a.name || (a.type === 'image' ? 'Image' : 'File');
    text.appendChild(file);
  }
  text.appendChild(document.createTextNode((m.reply_msg.content || '').substring(0, 150)));
  quote.append(name, text);
  quote.onclick = () => { const el = document.getElementById('msg-' + m.reply_to); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.style.transition = 'background 0.3s'; el.style.background = 'color-mix(in srgb, #d39749 15%, transparent)'; setTimeout(() => { el.style.background = ''; }, 2000); } };
  return quote;
}

// ── Append message ─────────────────────────────────────────────────────────
function appendMessage(m, container) {
  const inner = container || document.getElementById('messages-inner');
  if (!inner) return;
  if (m.id && document.getElementById('msg-' + m.id)) return;

  if (m.state === 'system_event') {
    const el = document.createElement('div');
    const isError = /offline|オフライン|오프라인|离线|gagal|error|tidak bisa|tidak ditemukan/i.test(m.content || '');
    el.className = 'h-system-event' + (isError ? ' error' : '');
    el.id = 'msg-' + m.id;
    el.textContent = m.content;
    inner.appendChild(el);
    return;
  }

  // Pesan yang masih streaming/requesting → tampilkan thinking bubble
  if (m.state === 'streaming' || m.state === 'requesting') {
    showThinking(m.id, m.actor_name, m.avatar_color, m.avatar_symbol, m.avatar_url, m.sub_agent_label, undefined, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_role, m.sub_agent_id, m.actor_id);
    return;
  }

  const isHuman = m.actor_type === 'human';

  const row = document.createElement('div');
  row.className = 'h-msg-row ' + (isHuman ? 'human' : 'ai');
  row.id = 'msg-' + m.id;
  setRowFeedPos(row, m.feed_pos);

  // Seal
  const sealWrap = document.createElement('div');
  sealWrap.className = 'h-msg-seal-wrap';
  if (m.actor_type === 'ai' && m.automation?.provider) {
    sealWrap.appendChild(makeAgentViaConnAvatarEl(m, 40));
  } else if (m.automation?.provider) {
    sealWrap.appendChild(makeAutomationAvatarEl(m.automation.provider, 40));
  } else {
    sealWrap.appendChild(makeAvatarEl(m.actor_name, m.avatar_color, m.avatar_url, 40, m.sub_agent_label, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_id, m.actor_id));
  }
  row.appendChild(sealWrap);

  if (m.automation) row.classList.add('h-automation-row');

  // Body
  const body = document.createElement('div');
  body.className = 'h-msg-body';

  // Meta: name + time
  const meta = document.createElement('div');
  meta.className = 'h-msg-meta';

  const nameEl = document.createElement('span');
  nameEl.className = 'h-msg-name';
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
    if (m.sub_agent_label) {
      const subEl = document.createElement('span');
      subEl.className = 'h-msg-sub';
      subEl.textContent = '(' + m.actor_name + ')';
      tagActorName(subEl, m.actor_id, true);
      meta.appendChild(subEl);
    }
  } else if (m.automation) {
    meta.appendChild(makeAutomationTagEl(m));
  } else if (m.sub_agent_label) {
    const subEl = document.createElement('span');
    subEl.className = 'h-msg-sub';
    subEl.textContent = '(' + m.actor_name + ')';
    tagActorName(subEl, m.actor_id, true);
    meta.appendChild(subEl);
  }

  if (m.created_at) {
    const timeEl = document.createElement('span');
    timeEl.className = 'h-msg-time';
    const ts = m.created_at.endsWith('Z') ? m.created_at : m.created_at.replace(' ', 'T') + 'Z';
    const dateObj = new Date(ts);
    timeEl.textContent = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    timeEl.title = dateObj.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    meta.appendChild(timeEl);
    maybeInsertDaySep(inner, ts);
  }

  body.appendChild(meta);
  const roleEl = makeSubAgentRoleEl(m.sub_agent_label, m.sub_agent_role);
  if (roleEl) body.appendChild(roleEl);

  // Bubble
  const bubble = document.createElement('div');
  bubble.className = 'h-bubble';
  applyBubbleColor(bubble, m.avatar_color, m.sub_agent_label);

  if (m.reply_msg) bubble.appendChild(buildReplyQuote(m));

  renderAttachments(bubble, m);

  if (m.content) {
    const textDiv = document.createElement('div');
    textDiv.innerHTML = highlightMentions(renderMarkdown(m.content));
    bubble.appendChild(textDiv);
  }

  const skillChips = buildSkillRefChips(m.skill_refs);
  if (skillChips) bubble.appendChild(skillChips);

  if (m.ai_model) {
    bubble.appendChild(buildModelTag(m.ai_model, m.model_source));
  }

  const resultChip = buildResultChip(m.result_meta);
  if (resultChip) bubble.appendChild(resultChip);
  const errorDetail = buildRunErrorDetail(m.result_meta);
  if (errorDetail) bubble.appendChild(errorDetail);
  const authAction = typeof buildClaudeAuthAction === 'function' ? buildClaudeAuthAction(m.result_meta, m.room_id) : null;
  if (authAction) bubble.appendChild(authAction);

  const actions = document.createElement('div');
  actions.className = 'h-msg-actions';
  actions.innerHTML =
    `<button class="h-msg-action-btn" data-action="copy" title="Copy"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>` +
    `<button class="h-msg-action-btn" data-action="delete" title="Delete"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>`;
  actions.querySelector('[data-action="copy"]').onclick = async function() {
    if (await copyToClipboard(m.content || '')) showCopyFeedback(this);
  };
  actions.querySelector('[data-action="delete"]').onclick = () => deleteMessage(m.id);
  addMessageLinkAction(actions, m.id, m.thread_id || null, m.room_id);

  body.appendChild(bubble);
  body.style.position = 'relative';
  body.appendChild(actions);
  row.appendChild(body);
  inner.appendChild(row);
  addCopyButtons(bubble);
  linkifyFilePaths(bubble);
  externalLinksNewTab(bubble);
}


// ── Day floater — single sticky pill driven by scroll (Slack-style) ────────
let _dayScrollHandler = null;

function initDayFloater() {
  const container = document.getElementById('messages');
  const inner = document.getElementById('messages-inner');
  if (!container || !inner) return;
  let floater = document.getElementById('h-day-floater');
  if (!floater) {
    floater = document.createElement('div');
    floater.id = 'h-day-floater';
    floater.className = 'h-day-floater';
    const lbl = document.createElement('span');
    lbl.className = 'h-day-floater-label';
    floater.appendChild(lbl);
    floater.style.visibility = 'hidden';
  }
  // Keep floater as first child of inner so position:sticky works within scroll container
  if (inner.firstChild !== floater) inner.prepend(floater);
  if (_dayScrollHandler) container.removeEventListener('scroll', _dayScrollHandler);
  _dayScrollHandler = () => updateDayFloater();
  container.addEventListener('scroll', _dayScrollHandler, { passive: true });
  updateDayFloater();
}

function updateDayFloater() {
  const container = document.getElementById('messages');
  const inner = document.getElementById('messages-inner');
  const floater = document.getElementById('h-day-floater');
  if (!container || !inner || !floater) return;
  const lbl = floater.querySelector('.h-day-floater-label');
  const containerTop = container.getBoundingClientRect().top;
  const seps = inner.querySelectorAll('.h-day-separator');
  let currentDay = null;
  let anySepVisibleAtTop = false;
  for (const sep of seps) {
    const r = sep.getBoundingClientRect();
    if (r.top < containerTop + 8) {
      currentDay = sep.getAttribute('data-day');
      // If the inline separator itself is right at the top edge, hide floater to avoid double pill
      if (r.bottom > containerTop) anySepVisibleAtTop = true;
    } else {
      break;
    }
  }
  if (currentDay && !anySepVisibleAtTop) {
    lbl.textContent = currentDay;
    floater.style.visibility = 'visible';
  } else {
    floater.style.visibility = 'hidden';
  }
}
