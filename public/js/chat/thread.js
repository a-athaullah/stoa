// ── Thread panel ────────────────────────────────────────────────────────────
let activeThreadId = null;          // root message ID of open thread (null = closed)
let threadLoadingOlder = false;
let threadNoMoreOlder = false;
let threadOldestMsgId = null;

const threadContextState = {};      // actor_id → context data (thread-scoped)
const threadProcessingMessages = new Set();

function setThreadProcessing(messageId) {
  threadProcessingMessages.add(messageId);
  document.querySelector('.h-thread-composer-box')?.classList.add('ai-processing');
  const stopAction = document.getElementById('thread-stop-action');
  if (stopAction) stopAction.classList.add('visible');
}

function clearThreadProcessing(messageId) {
  if (messageId) threadProcessingMessages.delete(messageId);
  else threadProcessingMessages.clear();
  if (threadProcessingMessages.size === 0) {
    document.querySelector('.h-thread-composer-box')?.classList.remove('ai-processing');
    const stopAction = document.getElementById('thread-stop-action');
    if (stopAction) stopAction.classList.remove('visible');
  }
}

function _getThreadPanel() { return document.getElementById('thread-panel'); }
function _getThreadBody()  { return document.getElementById('thread-body'); }

function isThreadOpen() { return activeThreadId !== null; }

// ── Open thread ─────────────────────────────────────────────────────────────
async function openThread(rootId, highlightMsgId, opts = {}) {
  if (activeThreadId === rootId && !highlightMsgId) return;

  Object.keys(threadContextState).forEach(k => delete threadContextState[k]);
  updateThreadContextBar();

  activeThreadId = rootId;

  threadProcessingMessages.clear();
  document.querySelector('.h-thread-composer-box')?.classList.remove('ai-processing');
  const stopAction = document.getElementById('thread-stop-action');
  if (stopAction) stopAction.classList.remove('visible');

  routeWrite(currentRoomId, rootId, opts.history || 'push', highlightMsgId);

  // Highlight active root in feed
  document.querySelectorAll('.h-feed-root').forEach(el => {
    el.classList.toggle('h-feed-root-active', el.dataset.rootId == rootId);
  });

  let panel = _getThreadPanel();
  if (!panel) {
    _createThreadPanel();
    panel = _getThreadPanel();
  }

  panel.classList.add('open');
  document.getElementById('chat-inner')?.classList.add('has-thread');
  document.body.classList.add('thread-open');

  clearThreadReply();
  _updateRoomHeaderThread(rootId);
  await _loadThread(rootId);
  if (highlightMsgId && highlightMsgId !== rootId && !(await _highlightThreadMsg(highlightMsgId))) {
    showToast('Message not found in this thread', { error: true });
  }
  restoreThreadDraft(currentRoomId, rootId);
  document.getElementById('thread-msg-input')?.focus();
}

async function _highlightThreadMsg(msgId) {
  const find = () => _getThreadBody()?.querySelector('#msg-' + msgId);
  let el = find();
  for (let i = 0; i < 20 && !el && !threadNoMoreOlder && threadOldestMsgId && msgId < threadOldestMsgId; i++) {
    threadLoadingOlder = false;
    await _loadOlderThreadMessages();
    el = find();
  }
  if (!el) return false;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('h-thread-msg-highlight');
  setTimeout(() => el.classList.remove('h-thread-msg-highlight'), 2000);
  return true;
}

function closeThread(opts = {}) {
  if (!activeThreadId) return;
  saveThreadDraft(currentRoomId, activeThreadId);
  activeThreadId = null;

  routeWrite(currentRoomId, null, opts.history || 'push');

  document.querySelectorAll('.h-feed-root').forEach(el => el.classList.remove('h-feed-root-active'));

  const panel = _getThreadPanel();
  if (panel) panel.classList.remove('open');
  document.getElementById('chat-inner')?.classList.remove('has-thread');
  document.body.classList.remove('thread-open');

  _updateRoomHeaderThread(null);

  threadProcessingMessages.clear();

  // Clear thread context state
  Object.keys(threadContextState).forEach(k => delete threadContextState[k]);
  updateThreadContextBar();

  clearThreadAttachments();
  clearThreadReply();
}

// ── Create panel DOM ─────────────────────────────────────────────────────────
function _createThreadPanel() {
  const chatBodyRow = document.getElementById('chat-body-row');
  if (!chatBodyRow) return;

  // Resize handle (left edge drag)
  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'h-thread-resize-handle';

  const panel = document.createElement('div');
  panel.id = 'thread-panel';
  panel.className = 'h-thread-panel';
  panel.prepend(resizeHandle);

  // Resize logic
  let _resizing = false;
  resizeHandle.addEventListener('mousedown', e => {
    e.preventDefault();
    _resizing = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = ev => {
      if (!_resizing) return;
      const rect = chatBodyRow.getBoundingClientRect();
      const w = rect.right - ev.clientX;
      const clamped = Math.max(320, Math.min(w, rect.width * 0.7));
      panel.style.width = clamped + 'px';
      panel.style.flex = '0 0 ' + clamped + 'px';
    };
    const onUp = () => {
      _resizing = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      try { localStorage.setItem('stoa-thread-width', panel.style.width); } catch {}
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
  const savedWidth = localStorage.getItem('stoa-thread-width');
  if (savedWidth) { panel.style.width = savedWidth; panel.style.flex = '0 0 ' + savedWidth; }

  // Header
  const header = document.createElement('div');
  header.id = 'thread-header';
  header.className = 'h-thread-header';

  const backBtn = document.createElement('button');
  backBtn.id = 'thread-back-btn';
  backBtn.className = 'h-thread-back-btn h-thread-ctrl-btn';
  backBtn.dataset.tooltip = 'Back to room';
  backBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';
  backBtn.onclick = () => closeThread();
  header.appendChild(backBtn);

  const title = document.createElement('div');
  title.id = 'thread-header-title';
  title.className = 'h-thread-header-title';
  header.appendChild(title);

  const controls = document.createElement('div');
  controls.className = 'h-thread-controls';

  const completeBtn = document.createElement('button');
  completeBtn.type = 'button';
  completeBtn.id = 'thread-complete-btn';
  completeBtn.className = 'h-thread-complete-btn';
  completeBtn.hidden = true;
  completeBtn.setAttribute('aria-pressed', 'false');
  completeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle class="h-thread-complete-ring" cx="8" cy="8" r="6.25"/><polyline class="h-thread-complete-tick" points="5.3 8.2 7.1 10 10.7 6.2"/></svg>';
  const completeLabel = document.createElement('span');
  completeLabel.textContent = 'Complete';
  completeBtn.appendChild(completeLabel);
  completeBtn.onclick = () => toggleThreadComplete();
  controls.appendChild(completeBtn);

  const compactBtn = document.createElement('button');
  compactBtn.id = 'thread-compact-btn';
  compactBtn.className = 'h-thread-ctrl-btn';
  compactBtn.dataset.tooltip = 'Compact this thread';
  compactBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
  compactBtn.onclick = () => compactThread();
  controls.appendChild(compactBtn);


  header.appendChild(controls);
  panel.appendChild(header);

  // Compact bar (thread-scoped)
  const compactBar = document.createElement('div');
  compactBar.id = 'thread-compact-bar';
  compactBar.className = 'h-compact-bar';
  panel.appendChild(compactBar);

  // Context bar (thread-scoped)
  const contextBar = document.createElement('div');
  contextBar.id = 'thread-context-bar';
  contextBar.className = 'h-context-bar';
  panel.appendChild(contextBar);

  // Scroll wrapper (position: relative so float buttons can anchor inside)
  const scrollWrapper = document.createElement('div');
  scrollWrapper.className = 'h-thread-scroll-wrapper';

  // Scroll container + inner
  const scroll = document.createElement('div');
  scroll.id = 'thread-scroll';
  scroll.className = 'h-thread-scroll';

  const body = document.createElement('div');
  body.id = 'thread-body';
  body.className = 'h-thread-body';

  // Root message section (inside scroll — scrolls with replies)
  const rootSection = document.createElement('div');
  rootSection.id = 'thread-root-section';
  rootSection.className = 'h-thread-root-section';
  body.appendChild(rootSection);

  scroll.appendChild(body);
  scrollWrapper.appendChild(scroll);

  // Floating scroll buttons
  const scrollBtns = document.createElement('div');
  scrollBtns.className = 'h-thread-scroll-btns';

  const goTopBtn = document.createElement('button');
  goTopBtn.className = 'h-thread-scroll-btn';
  goTopBtn.id = 'thread-go-top';
  goTopBtn.title = 'Go to top';
  goTopBtn.setAttribute('aria-label', 'Scroll to top');
  goTopBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>';
  goTopBtn.onclick = () => scroll.scrollTo({ top: 0, behavior: 'smooth' });

  const goBottomBtn = document.createElement('button');
  goBottomBtn.className = 'h-thread-scroll-btn';
  goBottomBtn.id = 'thread-go-bottom';
  goBottomBtn.title = 'Go to bottom';
  goBottomBtn.setAttribute('aria-label', 'Scroll to bottom');
  goBottomBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
  goBottomBtn.onclick = () => scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' });

  scrollBtns.append(goTopBtn, goBottomBtn);
  scrollWrapper.appendChild(scrollBtns);
  panel.appendChild(scrollWrapper);

  // Load older on scroll to top
  scroll.addEventListener('scroll', () => {
    if (scroll.scrollTop < 120) _loadOlderThreadMessages();
    _syncThreadScrollBtns(scroll);
  });

  // Footer: dedicated thread composer (same features as room composer)
  const footer = document.createElement('div');
  footer.id = 'thread-footer';
  footer.className = 'h-thread-footer';

  // Reply bar (quote-reply)
  const replyBar = document.createElement('div');
  replyBar.id = 'thread-reply-bar';
  replyBar.className = 'h-reply-bar';
  const replyBarContent = document.createElement('div');
  replyBarContent.className = 'reply-bar-content';
  const replyBarName = document.createElement('div');
  replyBarName.className = 'reply-bar-name';
  replyBarName.id = 'thread-reply-bar-name';
  const replyBarText = document.createElement('div');
  replyBarText.className = 'reply-bar-text';
  replyBarText.id = 'thread-reply-bar-text';
  replyBarContent.append(replyBarName, replyBarText);
  const replyBarClose = document.createElement('button');
  replyBarClose.id = 'thread-reply-bar-close';
  replyBarClose.title = 'Cancel reply';
  replyBarClose.textContent = '×';
  replyBarClose.onclick = clearThreadReply;
  replyBar.append(replyBarContent, replyBarClose);
  footer.appendChild(replyBar);

  // Emoji picker (thread-scoped, reuses EMOJIS/EMOJI_KW from emoji.js)
  const threadEmojiPicker = document.createElement('div');
  threadEmojiPicker.id = 'thread-emoji-picker';
  threadEmojiPicker.className = 'h-emoji-picker';
  const threadEmojiSearch = document.createElement('input');
  threadEmojiSearch.type = 'text';
  threadEmojiSearch.name = 'thread-emoji-search';
  threadEmojiSearch.placeholder = 'Search emoji...';
  threadEmojiSearch.autocomplete = 'off';
  const threadEmojiGrid = document.createElement('div');
  threadEmojiGrid.className = 'h-emoji-grid';
  threadEmojiPicker.append(threadEmojiSearch, threadEmojiGrid);
  footer.appendChild(threadEmojiPicker);

  let threadEmojiOpen = false;
  let threadSavedRange = null;
  function _threadRenderEmojis(list) {
    threadEmojiGrid.innerHTML = '';
    const target = document.getElementById('thread-msg-input');
    (list || EMOJIS).forEach(em => {
      const b = document.createElement('button');
      b.className = 'h-emoji-btn';
      b.textContent = em;
      b.type = 'button';
      b.onclick = () => {
        target.focus();
        if (threadSavedRange) {
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(threadSavedRange);
        }
        document.execCommand('insertText', false, em);
        threadSavedRange = null;
        _closeThreadEmoji();
      };
      threadEmojiGrid.appendChild(b);
    });
  }
  function _openThreadEmoji() {
    const target = document.getElementById('thread-msg-input');
    const sel = window.getSelection();
    if (sel.rangeCount > 0 && target.contains(sel.anchorNode)) {
      threadSavedRange = sel.getRangeAt(0).cloneRange();
    } else {
      threadSavedRange = null;
    }
    threadEmojiPicker.classList.add('open');
    threadEmojiSearch.value = '';
    _threadRenderEmojis(EMOJIS);
    threadEmojiOpen = true;
    setTimeout(() => threadEmojiSearch.focus(), 50);
  }
  function _closeThreadEmoji() {
    threadEmojiPicker.classList.remove('open');
    threadEmojiOpen = false;
  }
  threadEmojiSearch.addEventListener('input', () => {
    const q = threadEmojiSearch.value.trim().toLowerCase();
    const filtered = q ? EMOJIS.filter(em => (EMOJI_KW[em] || '').includes(q)) : EMOJIS;
    _threadRenderEmojis(filtered);
  });
  threadEmojiSearch.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); threadEmojiGrid.querySelector('.h-emoji-btn')?.click(); }
  });
  document.addEventListener('click', e => {
    if (threadEmojiOpen && !threadEmojiPicker.contains(e.target) && e.target.id !== 'thread-emoji-btn') _closeThreadEmoji();
  });

  // Composer box
  const composerBox = document.createElement('div');
  composerBox.className = 'h-composer-box h-thread-composer-box';
  composerBox.style.position = 'relative';

  // Attach preview
  const attachPreview = document.createElement('div');
  attachPreview.id = 'thread-attach-preview';
  composerBox.appendChild(attachPreview);

  const threadMentionPopup = document.createElement('div');
  threadMentionPopup.id = 'thread-mention-popup';
  threadMentionPopup.className = 'h-mention-popup';
  threadMentionPopup.style.display = 'none';
  composerBox.appendChild(threadMentionPopup);

  const threadSkillPopup = document.createElement('div');
  threadSkillPopup.id = 'thread-skill-popup';
  threadSkillPopup.className = 'h-skill-popup';
  threadSkillPopup.style.display = 'none';
  composerBox.appendChild(threadSkillPopup);

  // Format bar — identical to room composer
  const fmtBar = document.createElement('div');
  fmtBar.className = 'h-fmt-bar';
  const fmtBtns = [
    { fmt: 'bold',       title: 'Bold (Ctrl+B)',       icon: '<path d="M6 4h7a5 5 0 0 1 3.5 8.6A5.5 5.5 0 0 1 14 22H6V4zm3 3v4h4a2 2 0 1 0 0-4H9zm0 7v5h5a2.5 2.5 0 1 0 0-5H9z"/>', fill: true },
    { fmt: 'italic',     title: 'Italic (Ctrl+I)',     icon: '<path d="M10 4h8v3h-2.8l-4.4 10H14v3H6v-3h2.8l4.4-10H10V4z"/>', fill: true },
    { fmt: 'strike',     title: 'Strikethrough',       icon: '<path d="M3 12h18v2H3v-2zm5-6h8v3h-3V7h-2v2H8V6zm0 9h8v3H8v-3z"/>', fill: true },
    { sep: true },
    { fmt: 'code',       title: 'Code',                icon: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>', fill: false },
    { fmt: 'codeblock',  title: 'Code block',          icon: '<rect x="3" y="3" width="18" height="18" rx="2"/><polyline points="8 10 4 14 8 18" transform="scale(.7) translate(5,3)"/><polyline points="16 10 20 14 16 18" transform="scale(.7) translate(5,3)"/>', fill: false },
    { sep: true },
    { fmt: 'ol',         title: 'Ordered list',        icon: '<line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><text x="3" y="8" fill="currentColor" stroke="none" font-size="7" font-weight="600" font-family="system-ui">1</text><text x="3" y="14" fill="currentColor" stroke="none" font-size="7" font-weight="600" font-family="system-ui">2</text><text x="3" y="20" fill="currentColor" stroke="none" font-size="7" font-weight="600" font-family="system-ui">3</text>', fill: false },
    { fmt: 'ul',         title: 'Bulleted list',       icon: '<line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1.5" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.5" fill="currentColor" stroke="none"/>', fill: false },
    { fmt: 'blockquote', title: 'Blockquote',          icon: '<line x1="3" y1="4" x2="3" y2="20"/><line x1="8" y1="7" x2="20" y2="7"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="17" x2="16" y2="17"/>', fill: false, strokeWidth: '2.5' },
    { sep: true },
    { fmt: 'link',       title: 'Link (Ctrl+K)',       icon: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.5-1.5"/>', fill: false },
    { model: true },
  ];
  fmtBtns.forEach(item => {
    if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'h-fmt-sep';
      fmtBar.appendChild(sep);
      return;
    }
    if (item.model) {
      const modelWrap = document.createElement('span');
      modelWrap.id = 'thread-model-selector-wrap';
      modelWrap.title = 'Switch AI model';
      modelWrap.style.cssText = 'display:flex;align-items:center;gap:3px;font-size:11px;cursor:pointer;margin-left:auto;padding:1px 4px;border-radius:4px;transition:background 0.15s';
      const modelLabel = document.createElement('span');
      modelLabel.id = 'thread-model-label';
      modelLabel.style.cssText = 'opacity:0.6;transition:opacity 0.15s;white-space:nowrap';
      const syncLabel = () => {
        const t = document.getElementById('model-dropdown-text')?.textContent?.trim();
        if (t && t !== 'Select model') { modelLabel.textContent = t; modelLabel.title = t; }
      };
      syncLabel();
      const dropdownText = document.getElementById('model-dropdown-text');
      if (dropdownText) new MutationObserver(syncLabel).observe(dropdownText, { childList: true, subtree: true, characterData: true });
      modelWrap.style.position = 'relative';
      modelWrap.addEventListener('mouseenter', () => { modelLabel.style.opacity = '1'; modelWrap.style.background = 'var(--h-hover)'; });
      modelWrap.addEventListener('mouseleave', () => { modelLabel.style.opacity = '0.6'; modelWrap.style.background = ''; });
      let closePopup = null;
      modelWrap.addEventListener('click', e => {
        e.stopPropagation();
        if (e.target.closest('#thread-model-popup')) return;
        if (closePopup) { closePopup(); return; }
        if (typeof getAvailableModels !== 'function') return;
        const popup = document.createElement('div');
        popup.id = 'thread-model-popup';
        popup.className = 'h-model-dropdown-list open';
        popup.style.cssText = 'z-index:300;bottom:calc(100% + 4px);min-width:180px;max-height:min(260px, 45dvh)';
        const models = getAvailableModels();
        const hasMulti = models.some(m => m.platform !== 'anthropic');
        const makeOpt = m => {
          const div = document.createElement('div');
          div.className = 'h-model-option';
          div.dataset.value = m.value;
          div.textContent = m.label;
          const cur = document.getElementById('model-dropdown-text')?.textContent?.trim();
          if (m.label === cur) div.classList.add('selected');
          div.addEventListener('click', () => {
            if (typeof selectModelOption === 'function') selectModelOption(m.value, m.platform_id);
            closePopup();
          });
          return div;
        };
        if (hasMulti) {
          const seen = new Set();
          for (const m of models) {
            if (seen.has(m.platform)) continue;
            seen.add(m.platform);
            const hdr = document.createElement('div');
            hdr.className = 'h-model-optgroup';
            hdr.textContent = m.platform === 'anthropic' ? 'Anthropic' : m.platform;
            popup.appendChild(hdr);
            models.filter(x => x.platform === m.platform).sort((a, b) => a.label.localeCompare(b.label)).forEach(pm => popup.appendChild(makeOpt(pm)));
          }
        } else {
          models.forEach(m => popup.appendChild(makeOpt(m)));
        }
        modelWrap.appendChild(popup);
        const onDocClick = ev => { if (!modelWrap.contains(ev.target)) closePopup(); };
        closePopup = () => { popup.remove(); document.removeEventListener('click', onDocClick); closePopup = null; };
        document.addEventListener('click', onDocClick);
      });
      modelWrap.appendChild(modelLabel);
      fmtBar.appendChild(modelWrap);
      return;
    }
    const btn = document.createElement('button');
    btn.className = 'h-fmt-btn';
    btn.dataset.fmt = item.fmt;
    btn.title = item.title;
    const sw = item.strokeWidth || '2.2';
    btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" ${item.fill ? 'fill="currentColor"' : `fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"`}>${item.icon}</svg>`;
    btn.addEventListener('mousedown', e => {
      e.preventDefault();
      applyThreadFormat(item.fmt);
    });
    fmtBar.appendChild(btn);
  });
  composerBox.appendChild(fmtBar);

  // Input area
  const composerTop = document.createElement('div');
  composerTop.className = 'h-composer-top';
  const inputEl = document.createElement('div');
  inputEl.id = 'thread-msg-input';
  inputEl.contentEditable = 'true';
  inputEl.setAttribute('role', 'textbox');
  inputEl.setAttribute('aria-multiline', 'true');
  inputEl.dataset.placeholder = 'Reply in thread…';
  composerTop.appendChild(inputEl);
  composerBox.appendChild(composerTop);

  // Actions row — same as room composer
  const actionsRow = document.createElement('div');
  actionsRow.className = 'h-composer-actions';

  // Emoji button
  const threadEmojiBtn = document.createElement('button');
  threadEmojiBtn.className = 'h-icon-btn';
  threadEmojiBtn.id = 'thread-emoji-btn';
  threadEmojiBtn.title = 'Emoji';
  threadEmojiBtn.setAttribute('aria-label', 'Emoji');
  threadEmojiBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9.5" x2="9.01" y2="9.5"/><line x1="15" y1="9.5" x2="15.01" y2="9.5"/></svg>';
  threadEmojiBtn.addEventListener('click', e => {
    e.stopPropagation();
    threadEmojiOpen ? _closeThreadEmoji() : _openThreadEmoji();
  });
  actionsRow.appendChild(threadEmojiBtn);

  // Attach button
  const attachWrap = document.createElement('span');
  attachWrap.style.position = 'relative';
  const threadAttachBtn = document.createElement('button');
  threadAttachBtn.className = 'h-icon-btn';
  threadAttachBtn.title = 'Attach file';
  threadAttachBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 11.5l-8.5 8.5a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8"/></svg>';
  const threadAttachMenu = document.createElement('div');
  threadAttachMenu.className = 'attach-menu';
  const threadAttachPhoto = document.createElement('button');
  threadAttachPhoto.className = 'attach-menu-item';
  threadAttachPhoto.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg> Photo / Image';
  const threadAttachFile = document.createElement('button');
  threadAttachFile.className = 'attach-menu-item';
  threadAttachFile.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg> File';
  threadAttachMenu.append(threadAttachPhoto, threadAttachFile);
  attachWrap.append(threadAttachBtn, threadAttachMenu);

  threadAttachBtn.addEventListener('click', e => { e.stopPropagation(); threadAttachMenu.classList.toggle('visible'); });
  document.addEventListener('click', () => threadAttachMenu.classList.remove('visible'));

  function _threadHandleFileUpload(file, isImage) {
    if (typeof uploadWithProgress !== 'function') return;
    uploadWithProgress(file).then(({ url, name }) => {
      addThreadAttachment(url, name || file.name, isImage ? 'image' : 'file');
    }).catch(err => {
      if (typeof showUploadError === 'function') showUploadError(err.message || 'Upload failed');
    });
  }

  threadAttachPhoto.addEventListener('click', () => {
    threadAttachMenu.classList.remove('visible');
    const fi = document.createElement('input');
    fi.type = 'file'; fi.accept = 'image/*'; fi.multiple = true;
    fi.onchange = () => { for (const f of fi.files) _threadHandleFileUpload(f, true); };
    fi.click();
  });
  threadAttachFile.addEventListener('click', () => {
    threadAttachMenu.classList.remove('visible');
    const fi = document.createElement('input');
    fi.type = 'file'; fi.multiple = true;
    fi.onchange = () => { for (const f of fi.files) _threadHandleFileUpload(f, false); };
    fi.click();
  });

  actionsRow.appendChild(attachWrap);

  // Voice language button
  const threadVoiceLangBtn = document.createElement('button');
  threadVoiceLangBtn.className = 'h-icon-btn';
  threadVoiceLangBtn.id = 'thread-voice-lang-btn';
  threadVoiceLangBtn.title = 'Voice language';
  threadVoiceLangBtn.style.cssText = 'font-family:var(--h-serif);font-size:11px;font-weight:700;padding:0 3px;min-width:22px;letter-spacing:0.5px';
  threadVoiceLangBtn.textContent = 'ID';
  actionsRow.appendChild(threadVoiceLangBtn);

  // Voice button
  const threadVoiceBtn = document.createElement('button');
  threadVoiceBtn.className = 'h-icon-btn';
  threadVoiceBtn.id = 'thread-voice-btn';
  threadVoiceBtn.title = 'Speech to text';
  threadVoiceBtn.setAttribute('aria-label', 'Speech to text');
  threadVoiceBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>';
  actionsRow.appendChild(threadVoiceBtn);

  actionsRow.appendChild(document.createElement('span')).style.flex = '1';

  // Stop button (thread-level)
  const threadStopAction = document.createElement('button');
  threadStopAction.id = 'thread-stop-action';
  threadStopAction.title = 'Stop generation (Esc)';
  threadStopAction.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg> stop';
  threadStopAction.onclick = () => stopThreadGeneration();
  actionsRow.appendChild(threadStopAction);

  // Enter-to-send toggle (syncs with room toggle)
  const threadEnterToggle = document.createElement('label');
  threadEnterToggle.id = 'thread-enter-send-toggle';
  threadEnterToggle.title = 'Toggle Enter to send';
  const _etHiddenCb = document.createElement('input');
  _etHiddenCb.type = 'checkbox'; _etHiddenCb.setAttribute('aria-hidden', 'true'); _etHiddenCb.tabIndex = -1;
  _etHiddenCb.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none';
  threadEnterToggle.appendChild(_etHiddenCb);
  const etLabel = document.createElement('span');
  etLabel.className = 'enter-send-label';
  etLabel.textContent = 'enter to send';
  const etSwitch = document.createElement('span');
  etSwitch.className = 'enter-send-switch';
  const etKnob = document.createElement('span');
  etKnob.className = 'enter-send-knob';
  etSwitch.appendChild(etKnob);
  threadEnterToggle.append(etLabel, etSwitch);
  const _enterSendInit = localStorage.getItem('stoa-enter-send');
  const _enterSendOn = _enterSendInit !== null ? _enterSendInit === 'true' : true;
  if (_enterSendOn) threadEnterToggle.classList.add('active');
  threadEnterToggle.addEventListener('click', e => {
    e.preventDefault();
    const isNowActive = !threadEnterToggle.classList.contains('active');
    threadEnterToggle.classList.toggle('active', isNowActive);
    document.getElementById('enter-send-toggle')?.classList.toggle('active', isNowActive);
    localStorage.setItem('stoa-enter-send', isNowActive);
  });
  actionsRow.appendChild(threadEnterToggle);

  // Send button
  const sendBtn = document.createElement('button');
  sendBtn.id = 'thread-send-btn';
  sendBtn.className = 'h-send-btn';
  sendBtn.title = 'Send (Enter)';
  sendBtn.setAttribute('aria-label', 'Send');
  sendBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path d="M1.5 2.1c0-.46.5-.75.9-.53l15.7 7.7a.6.6 0 0 1 0 1.06l-15.7 7.7c-.4.23-.9-.06-.9-.53V11.5L11 10 1.5 8.5V2.1z"/></svg>';
  sendBtn.onclick = sendThreadMessage;
  actionsRow.appendChild(sendBtn);
  composerBox.appendChild(actionsRow);
  footer.appendChild(composerBox);
  panel.appendChild(footer);

  // Init thread speech-to-text
  _initThreadSpeech(threadVoiceBtn, threadVoiceLangBtn);

  // Keyboard handling for thread input
  inputEl.addEventListener('keydown', e => {
    if (isImeComposing(e)) return;
    if (skillInputId === 'thread-msg-input' && isSkillPopupOpen()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        skillPopupNavigate(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && skillPopupIdx >= 0)) {
        e.preventDefault();
        applyActiveSkill();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideSkillPopup();
        return;
      }
    }
    if (mentionInputId === 'thread-msg-input' && isMentionPopupOpen()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        mentionPopupNavigate(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && mentionPopupIdx >= 0)) {
        e.preventDefault();
        applyActiveMention();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideMentionPopup();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const sel = window.getSelection();
      const li = sel?.anchorNode?.closest?.('li') || sel?.anchorNode?.parentElement?.closest?.('li');
      if (li) {
        if (li.textContent === '' || li.textContent === '​') {
          e.preventDefault();
          const list = li.closest('ul, ol');
          li.remove();
          if (list && list.children.length === 0) list.remove();
          document.execCommand('insertParagraph', false, null);
          document.execCommand('outdent', false, null);
        }
        return;
      }
    }
    if (e.key === 'Enter') {
      const enterSend = document.getElementById('thread-enter-send-toggle')?.classList.contains('active') ?? true;
      if (!e.shiftKey && enterSend) { e.preventDefault(); sendThreadMessage(); }
    }
    if (e.key === 'Escape') {
      if (threadProcessingMessages.size > 0) stopThreadGeneration();
      else closeThread();
    }
  });

  inputEl.addEventListener('input', () => {
    clearSkillHints(inputEl);
    const skillQuery = skillQueryAtCaret(inputEl);
    const query = skillQuery === null ? mentionQueryAtCaret(inputEl) : null;
    if (skillQuery !== null) showSkillPopup(skillQuery, 'thread-msg-input');
    else if (skillInputId === 'thread-msg-input') hideSkillPopup();
    if (query !== null) showMentionPopup(query, 'thread-msg-input');
    else if (mentionInputId === 'thread-msg-input') hideMentionPopup();
  });

  // Markdown shortcuts in thread input (matches room composer behavior)
  let threadMdProcessing = false;
  inputEl.addEventListener('input', () => {
    if (threadMdProcessing) return;
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node) return;
    const tNode = node.nodeType === 3 ? node : null;
    if (!tNode) return;
    if (tNode.parentElement && tNode.parentElement.closest('pre')) return;
    const text = tNode.textContent;
    const cursor = sel.anchorOffset;
    const before = text.substring(0, cursor);

    if (before.endsWith('```')) {
      threadMdProcessing = true;
      const start = cursor - 3;
      const range = document.createRange();
      range.setStart(tNode, start);
      range.setEnd(tNode, cursor);
      range.deleteContents();
      const pre = document.createElement('pre');
      pre.innerHTML = '<br>';
      if (tNode.textContent === '') {
        tNode.parentElement.replaceChild(pre, tNode);
      } else {
        range.insertNode(pre);
      }
      const r2 = document.createRange();
      r2.setStart(pre, 0);
      r2.collapse(true);
      sel.removeAllRanges(); sel.addRange(r2);
      threadMdProcessing = false;
      return;
    }

    const codeMatch = before.match(/(?<!`)`([^`]+?)`$/);
    if (codeMatch) {
      threadMdProcessing = true;
      const start = cursor - codeMatch[0].length;
      const content = codeMatch[1];
      const range = document.createRange();
      range.setStart(tNode, start);
      range.setEnd(tNode, cursor);
      range.deleteContents();
      const code = document.createElement('code');
      code.textContent = content;
      range.insertNode(code);
      const r2 = document.createRange();
      r2.setStartAfter(code);
      r2.collapse(true);
      sel.removeAllRanges(); sel.addRange(r2);
      document.execCommand('insertText', false, '​');
      threadMdProcessing = false;
      return;
    }

    const patterns = [
      { re: /\*([^\*]+?)\*$/, tag: 'strong' },
      { re: /(?:^|(?<=\s))_([^_]+?)_$/, tag: 'em' },
      { re: /~(?!\/)([^~]+?)~$/, tag: 's' },
    ];
    for (const p of patterns) {
      const m = before.match(p.re);
      if (m) {
        threadMdProcessing = true;
        const start = cursor - m[0].length;
        const content = m[1];
        const range = document.createRange();
        range.setStart(tNode, start);
        range.setEnd(tNode, cursor);
        range.deleteContents();
        const el = document.createElement(p.tag);
        el.textContent = content;
        range.insertNode(el);
        const r2 = document.createRange();
        r2.setStartAfter(el);
        r2.collapse(true);
        sel.removeAllRanges(); sel.addRange(r2);
        document.execCommand('insertText', false, '​');
        threadMdProcessing = false;
        return;
      }
    }
  });

  // Paste: image upload + URL linkification
  let _tPasteInFlight = false;
  function _tInsertPasteText(text) {
    const urlRe = /^https?:\/\/\S+$/;
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    if (urlRe.test(text.trim())) {
      const range = sel.getRangeAt(0);
      const selectedText = sel.toString();
      const a = document.createElement('a');
      a.href = text.trim();
      if (selectedText) { a.textContent = selectedText; range.deleteContents(); }
      else { a.textContent = text.trim(); }
      range.insertNode(a);
      range.setStartAfter(a);
      range.collapse(true);
      sel.removeAllRanges(); sel.addRange(range);
    } else {
      const r = sel.getRangeAt(0);
      r.deleteContents();
      r.insertNode(document.createTextNode(text));
      r.collapse(false);
      sel.removeAllRanges(); sel.addRange(r);
    }
  }

  inputEl.addEventListener('beforeinput', e => {
    if (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromPasteAsQuotation') {
      e.preventDefault();
      if (!_tPasteInFlight) {
        _tPasteInFlight = true;
        const text = e.dataTransfer?.getData('text/plain') ?? '';
        _tInsertPasteText(text);
        requestAnimationFrame(() => { _tPasteInFlight = false; });
      }
    }
  });

  inputEl.addEventListener('paste', async e => {
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find(i => i.type.startsWith('image/'));
    if (img) {
      e.preventDefault();
      const file = img.getAsFile();
      if (typeof uploadWithProgress === 'function') {
        try { const { url, name } = await uploadWithProgress(file); addThreadAttachment(url, name || file.name, 'image'); } catch (err) { if (typeof showUploadError === 'function') showUploadError(err.message || 'Upload failed'); }
      }
      return;
    }
    e.preventDefault();
    if (!_tPasteInFlight) {
      _tPasteInFlight = true;
      const text = e.clipboardData.getData('text/plain');
      _tInsertPasteText(text);
      requestAnimationFrame(() => { _tPasteInFlight = false; });
    }
  });

  // Drag-drop file in thread panel
  panel.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  panel.addEventListener('drop', e => {
    e.preventDefault();
    const files = [...(e.dataTransfer.files || [])];
    files.forEach(f => _threadHandleFileUpload(f, f.type.startsWith('image/')));
  });

  chatBodyRow.appendChild(panel);

  // Mobile: swipe right to close
  let _swipeStartX = 0;
  panel.addEventListener('touchstart', e => { _swipeStartX = e.touches[0].clientX; }, { passive: true });
  panel.addEventListener('touchend', e => {
    const dx = e.changedTouches[0].clientX - _swipeStartX;
    if (dx > 80) closeThread();
  }, { passive: true });
}

// ── Flat thread message renderer ─────────────────────────────────────────────
// Renders without bubble background — matches Slack-style thread panel design.
// Keeps .h-bubble and .h-msg-body present for stream.js/finalizeMessage compat.
function appendThreadMessage(m, container) {
  if (!container) return;
  if (m.id && document.getElementById('msg-' + m.id)) return;

  if (m.state === 'streaming' || m.state === 'requesting') {
    setRunReply(m.id, m);
    showThinking(m.id, m.actor_name, m.avatar_color, m.avatar_symbol, m.avatar_url, m.sub_agent_label, container, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_role, m.sub_agent_id, m.actor_id);
    renderSavedTrail(document.getElementById('msg-' + m.id)?.querySelector('.h-msg-body'), m);
    setThreadProcessing(m.id);
    return;
  }

  const row = document.createElement('div');
  row.className = 'h-thread-msg-row';
  row.id = 'msg-' + m.id;
  setRowFeedPos(row, m.feed_pos);
  if (m.state === 'error') row.dataset.runInterrupted = '1';

  const seal = document.createElement('div');
  seal.className = 'h-msg-seal-wrap';
  if (m.actor_type === 'ai' && m.automation?.provider) {
    seal.appendChild(makeAgentViaConnAvatarEl(m, 28));
  } else if (m.automation?.provider) {
    seal.appendChild(makeAutomationAvatarEl(m.automation.provider, 28));
  } else {
    seal.appendChild(makeAvatarEl(m.actor_name, m.avatar_color, m.avatar_url, 28, m.sub_agent_label, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_id, m.actor_id));
  }
  row.appendChild(seal);

  if (m.automation) row.classList.add('h-automation-row');

  const body = document.createElement('div');
  body.className = 'h-msg-body';
  body.style.position = 'relative';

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
    timeEl.textContent = new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.appendChild(timeEl);
  }
  body.appendChild(meta);
  const roleEl = makeSubAgentRoleEl(m.sub_agent_label, m.sub_agent_role);
  if (roleEl) body.appendChild(roleEl);

  const bubble = document.createElement('div');
  bubble.className = 'h-bubble';

  if (m.reply_msg) bubble.appendChild(buildReplyQuote(m));

  if (typeof renderAttachments === 'function') renderAttachments(bubble, m);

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
    `<button class="h-msg-action-btn" data-action="reply" title="Reply"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg></button>` +
    `<button class="h-msg-action-btn" data-action="delete" title="Delete"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>`;
  actions.querySelector('[data-action="copy"]').onclick = async function() {
    if (await copyToClipboard(m.content || '')) showCopyFeedback(this);
  };
  actions.querySelector('[data-action="reply"]').onclick = () => startThreadReply(m.id, m.actor_name, m.avatar_color, m.content);
  actions.querySelector('[data-action="delete"]').onclick = () => deleteMessage(m.id);
  addMessageLinkAction(actions, m.id, m.thread_id || activeThreadId, m.room_id);

  body.appendChild(bubble);
  renderSavedTrail(body, m);
  body.style.position = 'relative';
  body.appendChild(actions);
  row.appendChild(body);
  container.appendChild(row);

  if (typeof addCopyButtons === 'function') addCopyButtons(bubble);
  if (typeof linkifyFilePaths === 'function') linkifyFilePaths(bubble);
  if (typeof externalLinksNewTab === 'function') externalLinksNewTab(bubble);
}

// ── Load thread messages ─────────────────────────────────────────────────────
async function _loadThread(rootId) {
  const body = _getThreadBody();
  if (!body) return;

  body.innerHTML = '';
  threadLoadingOlder = false;
  threadNoMoreOlder = false;
  threadOldestMsgId = null;

  // Update header with root message snippet
  _updateThreadHeader(rootId);
  const completeBtn = document.getElementById('thread-complete-btn');
  if (completeBtn) completeBtn.hidden = true;

  try {
    const resp = await fjson(`/api/rooms/${currentRoomId}/threads/${rootId}`);
    if (activeThreadId !== rootId) return; // navigated away

    // New contract: {root, messages} — root = root msg, messages = replies only
    // Legacy fallback: array of all messages
    const root = resp && !Array.isArray(resp) ? resp.root : null;
    const msgs = resp && !Array.isArray(resp) ? (resp.messages || []) : (Array.isArray(resp) ? resp.filter(m => m.id !== rootId) : []);

    if (resp && resp.is_compacting && Array.isArray(resp.compacting_participants)) {
      showThreadCompactBar(resp.compacting_participants);
    }

    const rootSection = document.getElementById('thread-root-section');
    if (rootSection) rootSection.innerHTML = '';
    body.innerHTML = '';

    if (root && rootSection) {
      _renderThreadRoot(root, rootSection);
    } else if (root) {
      _renderThreadRoot(root, body);
    }

    const divider = document.createElement('div');
    divider.className = 'h-thread-divider';
    divider.textContent = msgs.length === 0 ? 'No replies yet' : msgs.length + (msgs.length === 1 ? ' reply' : ' replies');
    if (rootSection) rootSection.appendChild(divider); else body.appendChild(divider);

    const savedDay = _lastDayKey;
    _lastDayKey = null;
    msgs.forEach(m => appendThreadMessage(m, body));
    _lastDayKey = savedDay;

    setThreadCompleted(rootId, !!root?.completed);
    if (msgs.length > 0) threadOldestMsgId = msgs[0].id;
    threadNoMoreOlder = msgs.length < 100;
    if (typeof mcpApprovalsSync === 'function') mcpApprovalsSync();

    _scrollThreadToBottom(true);
  } catch (e) {
    console.error('[thread] load failed', e);
  }
}

function _renderThreadRoot(m, container) {
  const row = document.createElement('div');
  row.className = 'h-thread-root-row';
  row.id = 'thread-root-msg-' + m.id;

  const seal = document.createElement('div');
  seal.className = 'h-msg-seal-wrap';
  if (m.actor_type === 'ai' && m.automation?.provider) {
    seal.appendChild(makeAgentViaConnAvatarEl(m, 28));
  } else if (m.automation?.provider) {
    seal.appendChild(makeAutomationAvatarEl(m.automation.provider, 28));
  } else {
    seal.appendChild(makeAvatarEl(m.actor_name, m.avatar_color, m.avatar_url, 28, m.sub_agent_label, m.sub_agent_avatar_color, m.sub_agent_avatar_symbol, m.sub_agent_avatar_url, m.sub_agent_id, m.actor_id));
  }
  row.appendChild(seal);

  if (m.automation) row.classList.add('h-automation-row');

  const body = document.createElement('div');
  body.className = 'h-msg-body';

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
  } else if (m.automation) {
    meta.appendChild(makeAutomationTagEl(m));
  }
  if (m.created_at) {
    const timeEl = document.createElement('span');
    timeEl.className = 'h-msg-time';
    const ts = m.created_at.endsWith('Z') ? m.created_at : m.created_at.replace(' ', 'T') + 'Z';
    timeEl.textContent = new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.appendChild(timeEl);
  }
  body.appendChild(meta);
  const roleEl = makeSubAgentRoleEl(m.sub_agent_label, m.sub_agent_role);
  if (roleEl) body.appendChild(roleEl);

  const bubble = document.createElement('div');
  bubble.className = 'h-bubble';
  if (typeof renderAttachments === 'function') renderAttachments(bubble, m);
  if (m.content) {
    const textDiv = document.createElement('div');
    textDiv.innerHTML = highlightMentions(renderMarkdown(m.content));
    bubble.appendChild(textDiv);
  }

  const skillChips = buildSkillRefChips(m.skill_refs);
  if (skillChips) bubble.appendChild(skillChips);

  const actions = document.createElement('div');
  actions.className = 'h-msg-actions';
  actions.innerHTML =
    `<button class="h-msg-action-btn" data-action="copy" title="Copy"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>` +
    `<button class="h-msg-action-btn" data-action="delete" title="Delete"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>`;
  actions.querySelector('[data-action="copy"]').onclick = async function() {
    if (await copyToClipboard(m.content || '')) showCopyFeedback(this);
  };
  actions.querySelector('[data-action="delete"]').onclick = () => deleteMessage(m.id);
  addMessageLinkAction(actions, m.id, m.id, m.room_id);

  body.appendChild(bubble);
  // A root still running streams its steps into the feed row, not this copy.
  if (m.state !== 'streaming' && m.state !== 'requesting') renderSavedTrail(body, m);
  body.style.position = 'relative';
  body.appendChild(actions);
  row.appendChild(body);
  container.appendChild(row);

  if (typeof addCopyButtons === 'function') addCopyButtons(bubble);
  if (typeof linkifyFilePaths === 'function') linkifyFilePaths(bubble);
  if (typeof externalLinksNewTab === 'function') externalLinksNewTab(bubble);
}

async function _loadOlderThreadMessages() {
  if (threadLoadingOlder || threadNoMoreOlder || !threadOldestMsgId || !activeThreadId) return;
  threadLoadingOlder = true;

  const scroll = document.getElementById('thread-scroll');
  const body = _getThreadBody();
  if (!scroll || !body) { threadLoadingOlder = false; return; }

  const spinner = document.createElement('div');
  spinner.style.cssText = 'text-align:center;padding:12px;color:var(--h-ink-mute);font-size:13px';
  spinner.textContent = 'loading…';
  body.prepend(spinner);

  try {
    const resp = await fjson(`/api/rooms/${currentRoomId}/threads/${activeThreadId}?before=${threadOldestMsgId}&limit=50`);
    const msgs = resp && !Array.isArray(resp) ? (resp.messages || []) : (Array.isArray(resp) ? resp : []);
    spinner.remove();
    if (!msgs.length) { threadNoMoreOlder = true; threadLoadingOlder = false; return; }

    const savedDay = _lastDayKey;
    _lastDayKey = null;
    const frag = document.createDocumentFragment();
    msgs.forEach(m => { if (!document.getElementById('msg-' + m.id)) appendThreadMessage(m, frag); });
    _lastDayKey = savedDay;

    const prevHeight = body.scrollHeight;
    const prevTop = scroll.scrollTop;
    body.prepend(frag);
    scroll.scrollTop = prevTop + (body.scrollHeight - prevHeight);

    threadOldestMsgId = msgs[0].id;
    if (msgs.length < 50) threadNoMoreOlder = true;
  } catch {
    spinner.remove();
    showToast('Failed to load older messages', { error: true });
  }
  threadLoadingOlder = false;
}

function _scrollThreadToBottom(force) {
  const scroll = document.getElementById('thread-scroll');
  if (!scroll) return;
  if (force || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120) {
    scroll.scrollTop = scroll.scrollHeight;
  }
  _syncThreadScrollBtns(scroll);
}

function _syncThreadScrollBtns(scroll) {
  const topBtn = document.getElementById('thread-go-top');
  const botBtn = document.getElementById('thread-go-bottom');
  if (!topBtn || !botBtn) return;
  const atTop = scroll.scrollTop <= 50;
  const atBottom = scroll.scrollTop >= scroll.scrollHeight - scroll.clientHeight - 50;
  topBtn.classList.toggle('visible', !atTop);
  botBtn.classList.toggle('visible', !atBottom);
}

// ── Thread header ─────────────────────────────────────────────────────────────
function _updateThreadHeader(rootId) {
  const titleEl = document.getElementById('thread-header-title');
  if (!titleEl) return;
  const rootRow = document.getElementById('msg-' + rootId);
  const snippet = rootRow?.querySelector('.h-bubble')?.textContent?.slice(0, 80)
    || rootRow?.querySelector('.h-msg-name')?.textContent
    || 'Thread';
  titleEl.textContent = snippet;
  titleEl.title = snippet;
}

// ── Mark complete ────────────────────────────────────────────────────────────
// Toggle (aria-pressed) with a constant label so the accessible name never flips; the tooltip
// carries the action. Hidden until the thread has a reply: the server only completes threads with replies.
function syncThreadCompleteBtn(rootId, completed) {
  const btn = document.getElementById('thread-complete-btn');
  if (!btn || rootId !== activeThreadId) return;
  btn.hidden = !((threadSummaries[rootId]?.count || 0) > 0 || _getThreadBody()?.querySelector('[id^="msg-"]'));
  btn.setAttribute('aria-pressed', String(completed));
  btn.dataset.tooltip = completed ? 'Reopen thread' : 'Mark thread complete';
}

async function toggleThreadComplete() {
  const btn = document.getElementById('thread-complete-btn');
  const rootId = activeThreadId;
  const roomId = currentRoomId;
  if (!btn || !rootId || btn.disabled) return;
  const completed = btn.getAttribute('aria-pressed') !== 'true';
  btn.disabled = true;
  try {
    const res = await fetch(`/api/rooms/${roomId}/threads/${rootId}/complete`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ completed }) });
    const j = await res.json().catch(() => ({}));
    if (res.ok && roomId === currentRoomId) setThreadCompleted(rootId, !!j.completed);
    else if (!res.ok) showToast(j.error || 'Failed to update thread', { error: true });
  } catch {
    showToast('Failed to update thread', { error: true });
  }
  btn.disabled = false;
}

// ── Stop / compact thread ────────────────────────────────────────────────────
function stopThreadGeneration() {
  if (!activeThreadId || !ws || ws.readyState !== WebSocket.OPEN) return;
  // Find streaming messages in thread body
  const body = _getThreadBody();
  if (!body) return;
  body.querySelectorAll('.h-msg-row, .h-thread-msg-row').forEach(row => {
    const msgId = row.id.replace('msg-', '');
    if (threadProcessingMessages.has(parseInt(msgId, 10)) || threadProcessingMessages.has(msgId)) {
      ws.send(JSON.stringify({ type: 'stop_generation', room_id: currentRoomId, message_id: parseInt(msgId, 10) }));
    }
  });
}

function compactThread() {
  if (!activeThreadId || !ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'compact_session', room_id: currentRoomId, thread_id: activeThreadId }));
}

// ── Thread attachment state ───────────────────────────────────────────────────
let threadPendingAttachments = [];

function addThreadAttachment(url, name, type) {
  threadPendingAttachments.push({ url, name, type });
  _renderThreadAttachPreview();
}

function removeThreadAttachment(idx) {
  threadPendingAttachments.splice(idx, 1);
  _renderThreadAttachPreview();
}

function clearThreadAttachments() {
  threadPendingAttachments = [];
  _renderThreadAttachPreview();
}

function _renderThreadAttachPreview() {
  const el = document.getElementById('thread-attach-preview');
  if (!el) return;
  if (!threadPendingAttachments.length) { el.classList.remove('visible'); el.innerHTML = ''; return; }
  el.classList.add('visible');
  el.innerHTML = threadPendingAttachments.map((a, i) => {
    if (a.type === 'image') return `<div class="attach-thumb"><img src="${a.url}" alt="${escHtml(a.name)}"><button class="attach-thumb-x" data-idx="${i}">&times;</button></div>`;
    return `<div class="attach-thumb-file"><span>${escHtml(a.name)}</span><button class="attach-thumb-x" data-idx="${i}">&times;</button></div>`;
  }).join('');
  el.querySelectorAll('.attach-thumb-x').forEach(btn => {
    btn.onclick = () => removeThreadAttachment(parseInt(btn.dataset.idx));
  });
}

// ── Thread reply ──────────────────────────────────────────────────────────────
let threadPendingReplyTo = null;

function startThreadReply(msgId, actorName, avatarColor, content) {
  threadPendingReplyTo = msgId;
  const nameEl = document.getElementById('thread-reply-bar-name');
  const textEl = document.getElementById('thread-reply-bar-text');
  const bar = document.getElementById('thread-reply-bar');
  if (nameEl) { nameEl.textContent = actorName; nameEl.style.color = avatarColor || 'var(--h-ink)'; }
  if (textEl) textEl.textContent = (content || '').substring(0, 150);
  if (bar) bar.classList.add('visible');
  document.getElementById('thread-msg-input')?.focus();
}

function clearThreadReply() {
  threadPendingReplyTo = null;
  document.getElementById('thread-reply-bar')?.classList.remove('visible');
}

// ── Thread-specific format apply ─────────────────────────────────────────────
function applyThreadFormat(fmt) {
  const inputEl = document.getElementById('thread-msg-input');
  if (!inputEl) return;
  inputEl.focus();
  if (fmt === 'bold')   { document.execCommand('bold',          false, null); return; }
  if (fmt === 'italic') { document.execCommand('italic',        false, null); return; }
  if (fmt === 'strike') { document.execCommand('strikeThrough', false, null); return; }
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const text = sel.toString();
  if (fmt === 'code') {
    let node = sel.anchorNode;
    while (node && node !== inputEl) {
      if (node.nodeName === 'CODE' && !node.closest('pre')) {
        const parent = node.parentElement;
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        parent.removeChild(node);
        return;
      }
      node = node.parentElement;
    }
    const el = Object.assign(document.createElement('code'), { textContent: text || '​' });
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(el);
    range.setStartAfter(el);
    range.collapse(true);
    sel.removeAllRanges(); sel.addRange(range);
    return;
  }
  if (fmt === 'codeblock') {
    let node = sel.anchorNode;
    while (node && node !== inputEl) {
      if (node.nodeName === 'PRE') {
        const div = document.createElement('div');
        div.innerHTML = node.textContent || '<br>';
        node.parentElement.replaceChild(div, node);
        const r = document.createRange();
        r.selectNodeContents(div);
        r.collapse(false);
        sel.removeAllRanges(); sel.addRange(r);
        return;
      }
      node = node.parentElement;
    }
    const el = Object.assign(document.createElement('pre'), { textContent: text || '​' });
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(el);
    range.setStartAfter(el);
    range.collapse(true);
    sel.removeAllRanges(); sel.addRange(range);
    return;
  }
  if (fmt === 'ol' || fmt === 'ul') {
    document.execCommand(fmt === 'ol' ? 'insertOrderedList' : 'insertUnorderedList', false, null);
    return;
  }
  if (fmt === 'blockquote') {
    let node = sel.anchorNode;
    while (node && node !== inputEl) {
      if (node.nodeName === 'BLOCKQUOTE') {
        const div = document.createElement('div');
        while (node.firstChild) div.appendChild(node.firstChild);
        node.parentElement.replaceChild(div, node);
        return;
      }
      node = node.parentElement;
    }
    const el = document.createElement('blockquote');
    el.textContent = text || '​';
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(el);
    range.setStartAfter(el);
    range.collapse(true);
    sel.removeAllRanges(); sel.addRange(range);
    return;
  }
  if (fmt === 'link') {
    const url = text?.match(/^https?:\/\//) ? text : prompt('Enter URL:');
    if (!url) return;
    const label = text || url;
    const a = Object.assign(document.createElement('a'), { href: url, textContent: label });
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(a);
    range.setStartAfter(a);
    range.collapse(true);
    sel.removeAllRanges(); sel.addRange(range);
    return;
  }
}

// ── Thread speech-to-text ────────────────────────────────────────────────────
function _initThreadSpeech(voiceBtn, langBtn) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    voiceBtn.title = 'Speech not supported';
    langBtn.style.display = 'none';
    return;
  }

  const langs = [
    { code: 'en-US', label: 'EN', send: /send\s*(it\s*)?now/i, stop: /stop\s*listening/i },
    { code: 'id-ID', label: 'ID', send: /kirim(kan)?\s*(sekarang|dulu)/i, stop: /matikan\s*mic/i },
    { code: 'ja-JP', label: 'JA', send: /送信(して)?/i, stop: /マイク(を)?止め/i },
    { code: 'ko-KR', label: 'KO', send: /지금\s*보내/i, stop: /마이크\s*끄/i },
    { code: 'zh-CN', label: 'ZH', send: /现在发送/i, stop: /关闭麦克风/i },
  ];
  let langIdx = parseInt(localStorage.getItem('stoa-voice-lang') || '0', 10);
  if (langIdx >= langs.length) langIdx = 0;
  langBtn.textContent = langs[langIdx].label;

  langBtn.addEventListener('click', () => {
    langIdx = (langIdx + 1) % langs.length;
    localStorage.setItem('stoa-voice-lang', langIdx);
    langBtn.textContent = langs[langIdx].label;
    if (recognition) { _stopThreadRec(); _startThreadRec(); }
  });

  let recognition = null;
  let recording = false;

  function _startThreadRec() {
    const lang = langs[langIdx];
    recognition = new SpeechRecognition();
    recognition.lang = lang.code;
    recognition.continuous = true;
    recognition.interimResults = true;
    const input = document.getElementById('thread-msg-input');
    let baseText = (input.textContent || '').replace(/​/g, '').trim();
    if (baseText) baseText += ' ';
    let finalResults = [];

    recognition.onresult = event => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalResults[i] = t;
        else interim += t;
      }
      const full = (baseText + finalResults.filter(Boolean).join('') + interim).trim();
      if (lang.stop.test(full)) { input.textContent = ''; _stopThreadRec(); return; }
      if (lang.send.test(full)) {
        const clean = full.replace(lang.send, '').trim();
        input.textContent = clean;
        _stopThreadRec();
        if (clean) sendThreadMessage();
        return;
      }
      input.textContent = full;
    };
    recognition.onend = () => { if (recording) { try { recognition.start(); } catch {} } };
    recognition.onerror = () => { _stopThreadRec(); };
    try { recognition.start(); recording = true; voiceBtn.classList.add('recording'); } catch { recording = false; }
  }

  function _stopThreadRec() {
    recording = false;
    voiceBtn.classList.remove('recording');
    try { recognition?.stop(); } catch {}
    recognition = null;
  }

  voiceBtn.addEventListener('click', () => {
    recording ? _stopThreadRec() : _startThreadRec();
  });
}

// ── Draft per (room, thread) ─────────────────────────────────────────────────
function saveThreadDraft(roomId, threadId) {
  if (!roomId || !threadId) return;
  const inputEl = document.getElementById('thread-msg-input');
  if (!inputEl) return;
  const html = inputEl.innerHTML.trim();
  const key = 'stoa-thread-draft-' + roomId + '-' + threadId;
  if (html && html !== '<br>') {
    try { localStorage.setItem(key, html); } catch {}
  } else {
    try { localStorage.removeItem(key); } catch {}
  }
}

function restoreThreadDraft(roomId, threadId) {
  const inputEl = document.getElementById('thread-msg-input');
  if (!inputEl) return;
  const key = 'stoa-thread-draft-' + roomId + '-' + threadId;
  const draft = localStorage.getItem(key);
  inputEl.innerHTML = draft || '';
  if (draft) {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(inputEl);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

// ── Thread send ───────────────────────────────────────────────────────────────
function sendThreadMessage() {
  if (!activeThreadId || !ws || ws.readyState !== WebSocket.OPEN) return;
  if (threadProcessingMessages.size > 0) return;
  const inputEl = document.getElementById('thread-msg-input');
  if (!inputEl) return;
  const content = (typeof htmlToMarkdown === 'function' ? htmlToMarkdown(inputEl) : inputEl.textContent)
    .replace(/​/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!content && !threadPendingAttachments.length) return;

  const attachments = threadPendingAttachments.length ? [...threadPendingAttachments] : undefined;
  const replyTo = threadPendingReplyTo;

  ws.send(JSON.stringify({
    type: 'send_message',
    room_id: currentRoomId,
    content,
    attachments,
    reply_to: replyTo,
    thread_id: activeThreadId,
    event_id: generateUUID(),
  }));
  inputEl.innerHTML = '';
  clearThreadAttachments();
  clearThreadReply();
  try { localStorage.removeItem('stoa-thread-draft-' + currentRoomId + '-' + activeThreadId); } catch {}
}

// ── Context bar (thread-scoped) ───────────────────────────────────────────────
function updateThreadContextBar() {
  const bar = document.getElementById('thread-context-bar');
  if (!bar) return;

  let maxPct = 0;
  let maxEntry = null;
  for (const e of Object.values(threadContextState)) {
    const pct = e.context_limit > 0 ? e.context_tokens_used / e.context_limit : 0;
    if (pct > maxPct) { maxPct = pct; maxEntry = e; }
  }

  if (maxPct < 0.01 || !maxEntry) {
    bar.classList.remove('visible');
    bar.innerHTML = '';
    return;
  }

  bar.classList.add('visible');
  bar.innerHTML = '';
  const fill = document.createElement('div');
  fill.className = 'h-context-fill';
  fill.style.width = Math.min(100, maxPct * 100).toFixed(1) + '%';
  fill.style.background = contextBarColor(maxPct);
  bar.appendChild(fill);
  const label = document.createElement('span');
  label.className = 'h-context-label';
  label.textContent = Math.round(maxPct * 100) + '% context';
  bar.appendChild(label);
}

// ── Compact bar (thread-scoped) ───────────────────────────────────────────────
let threadCompactingParticipants = [];

function showThreadCompactBar(participants) {
  threadCompactingParticipants = participants || [];
  const bar = document.getElementById('thread-compact-bar');
  if (!bar) return;
  bar.innerHTML = '';
  threadCompactingParticipants.forEach(p => {
    const fill = document.createElement('div');
    fill.className = 'h-compact-fill';
    fill.dataset.participantId = p.participant_id;
    bar.appendChild(fill);
  });
  bar.classList.add('visible');
}

function updateThreadCompactBar(completedIds) {
  const bar = document.getElementById('thread-compact-bar');
  if (!bar) return;
  (completedIds || []).forEach(pid => {
    const fill = bar.querySelector(`[data-participant-id="${pid}"]`);
    if (fill) fill.classList.add('completed');
  });
}

function hideThreadCompactBar() {
  threadCompactingParticipants = [];
  const bar = document.getElementById('thread-compact-bar');
  if (bar) { bar.classList.remove('visible'); bar.innerHTML = ''; }
}

// ── Room header breadcrumb ────────────────────────────────────────────────────
function _updateRoomHeaderThread(rootId) {
  const existing = document.getElementById('chat-thread-breadcrumb');
  if (existing) existing.remove();
}

// ── Reset on room change ──────────────────────────────────────────────────────
function clearThreadPanel() {
  if (activeThreadId) {
    saveThreadDraft(currentRoomId, activeThreadId);
    activeThreadId = null;
  }
  clearThreadAttachments();
  clearThreadReply();
  const panel = _getThreadPanel();
  if (panel) {
    panel.classList.remove('open');
    const body = _getThreadBody();
    if (body) body.innerHTML = '';
  }
  document.getElementById('chat-inner')?.classList.remove('has-thread');
  document.querySelectorAll('.h-feed-root').forEach(el => el.classList.remove('h-feed-root-active'));
  _updateRoomHeaderThread(null);
  Object.keys(threadContextState).forEach(k => delete threadContextState[k]);
  threadLoadingOlder = false;
  threadNoMoreOlder = false;
  threadOldestMsgId = null;
}
