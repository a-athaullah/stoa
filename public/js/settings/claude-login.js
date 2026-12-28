// Claude sign-in for one (machine, profile). One dialog serves Accounts & limits, the "Sign in again"
// button on a failed run, and the target picker after /reauth or /logout in a room with several logins.
// The login itself runs on the agent machine; the server relays state as claude_login_update.
const CL_URL_HOSTS = new Set(['claude.com', 'claude.ai', 'platform.claude.com']);
const CL_ACTIVE = new Set(['starting', 'url', 'verifying']);
const CL_STATE_TEXT = {
  starting: 'Starting sign-in on the machine…',
  url: 'Open the sign-in page, approve access, then paste the code it shows.',
  verifying: 'Checking the code…',
  done: 'Signed in. Agents using this profile pick up the new login on their next turn.',
  failed: 'Sign-in failed.',
  cancelled: 'Sign-in cancelled.',
  timeout: 'Sign-in timed out after 5 minutes.',
  unknown: 'The sign-in ended while Stoa was disconnected. Check the account in Accounts & limits, or try again.',
};
const CL_CODE_MAX = 512;
const CL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const clState = {
  logins: new Map(),
  dlg: null,
  view: null,
  openId: null,
  target: null,
  seq: 0,
};

function clEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

function clSafeUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !CL_URL_HOSTS.has(u.hostname)) return null;
    return u.href;
  } catch { return null; }
}

function clProfileText(profile, hostname) {
  return `Profile “${profile || 'default'}”` + (hostname ? ` on ${hostname}` : '');
}

function clNormalize(raw) {
  const l = raw && typeof raw === 'object' ? (raw.login && typeof raw.login === 'object' ? raw.login : raw) : null;
  if (!l || (typeof l.id !== 'string' && !Number.isInteger(l.id))) return null;
  return {
    id: String(l.id),
    machine_id: typeof l.machine_id === 'string' ? l.machine_id : '',
    hostname: typeof l.hostname === 'string' ? l.hostname : '',
    profile: typeof l.profile === 'string' && l.profile ? l.profile : 'default',
    state: typeof l.state === 'string' ? l.state : 'starting',
    url: clSafeUrl(l.url),
    error: typeof l.error === 'string' ? l.error : '',
    room_id: Number.isInteger(l.room_id) ? l.room_id : null,
  };
}

function clActiveFor(machineId, profile) {
  for (const l of clState.logins.values()) {
    if (l.machine_id === machineId && l.profile === (profile || 'default') && CL_ACTIVE.has(l.state)) return l;
  }
  return null;
}

async function clRequest(method, url, body) {
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  let r;
  try { r = await fetch(url, opts); } catch { return { ok: false, status: 0, error: 'Network error' }; }
  if (r.status === 401 && typeof showLogin === 'function') showLogin();
  let data = null;
  try { data = await r.json(); } catch {}
  if (!r.ok) return { ok: false, status: r.status, error: (data && typeof data.error === 'string' && data.error) || `Request failed (${r.status})`, data };
  return { ok: true, status: r.status, data };
}

function clNotifyAccounts() {
  if (typeof uaHandleUpdated === 'function') uaHandleUpdated();
  if (typeof uaRenderIfVisible === 'function') uaRenderIfVisible();
}

function clStore(login) {
  clState.logins.set(login.id, login);
  if (!CL_ACTIVE.has(login.state)) {
    setTimeout(() => {
      const cur = clState.logins.get(login.id);
      if (cur && !CL_ACTIVE.has(cur.state)) clState.logins.delete(login.id);
    }, 60000);
  }
}

// An HTTP answer is a snapshot that can arrive after a newer WS update for the same login (the sign-in link
// can beat the POST response). States only move forward, so the one further along wins. → the login to show.
const CL_RANK = { starting: 0, url: 1, verifying: 2 };
function clStoreSnapshot(login) {
  const cur = clState.logins.get(login.id);
  if (cur && (CL_RANK[cur.state] ?? 3) > (CL_RANK[login.state] ?? 3)) return cur;
  clStore(login);
  return login;
}

// ── Dialog shell ─────────────────────────────────────────────────────────────
function clDialog() {
  if (clState.dlg) return clState.dlg;
  const dlg = clEl('dialog', 'cl-dialog');
  dlg.setAttribute('aria-labelledby', 'cl-dlg-title');
  // `close` fires as a later task: a dialog reopened in the same tick is still open and keeps its state.
  dlg.addEventListener('close', () => {
    if (dlg.open) return;
    clState.openId = null;
    clState.target = null;
    clState.view = null;
    clState.seq++;
    dlg.replaceChildren();
  });
  document.body.appendChild(dlg);
  clState.dlg = dlg;
  return dlg;
}

function clShow(content) {
  const dlg = clDialog();
  dlg.replaceChildren(content);
  if (!dlg.open) dlg.showModal();
}

function clClose() {
  if (clState.dlg && clState.dlg.open) clState.dlg.close();
}

function clButton(label, cls, onClick) {
  const b = clEl('button', cls, label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

// ── Sign-in view ─────────────────────────────────────────────────────────────
function clBuildLoginView(target) {
  const root = clEl('div', 'cl-dlg');
  const title = clEl('h2', 'cl-dlg-title', 'Sign in to Claude');
  title.id = 'cl-dlg-title';
  const sub = clEl('p', 'cl-dlg-sub', clProfileText(target.profile, target.hostname));
  const status = clEl('p', 'cl-dlg-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const error = clEl('p', 'cl-dlg-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;

  const link = clEl('a', 'cl-dlg-link', 'Open the Claude sign-in page');
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = true;

  const form = clEl('form', 'cl-dlg-form');
  form.hidden = true;
  form.noValidate = true;
  const label = clEl('label', 'cl-dlg-label', 'Code from the sign-in page');
  label.htmlFor = 'cl-dlg-code';
  const row = clEl('div', 'cl-dlg-code-row');
  const input = clEl('input', 'cl-dlg-code');
  input.id = 'cl-dlg-code';
  input.type = 'text';
  input.name = 'claude-code';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = CL_CODE_MAX;
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('data-1p-ignore', '');
  input.setAttribute('data-lpignore', 'true');
  const submit = clEl('button', 'h-btn-primary cl-dlg-submit', 'Continue');
  submit.type = 'submit';
  row.append(input, submit);
  form.append(label, row);

  const roomNote = clEl('p', 'cl-dlg-note', 'The same link is also posted in the room. Paste the code here or in the room, not both.');
  roomNote.hidden = true;

  const actions = clEl('div', 'cl-dlg-actions');
  const cancel = clButton('Cancel sign-in', 'h-btn-secondary', () => clCancel());
  const retry = clButton('Try again', 'h-btn-secondary', () => {
    const t = clState.target;
    if (t) clStartLogin(t);
  });
  const close = clButton('Close', 'h-btn-primary', () => clClose());
  actions.append(cancel, retry, close);

  root.append(title, sub, status, link, form, roomNote, error, actions);
  const view = { kind: 'login', root, sub, status, error, link, form, input, submit, roomNote, cancel, retry, close, sending: false, shownUrlFor: null };

  form.addEventListener('submit', e => {
    e.preventDefault();
    clSubmitCode(view);
  });
  input.addEventListener('input', () => { if (!view.sending) view.error.hidden = true; });
  return view;
}

function clSyncLoginView(view, login, localError) {
  const state = login ? login.state : 'starting';
  view.sub.textContent = clProfileText(login?.profile || clState.target?.profile, login?.hostname || clState.target?.hostname);
  view.status.textContent = CL_STATE_TEXT[state] || state;
  view.status.classList.toggle('is-done', state === 'done');
  const errText = localError || (login && login.error) || (state === 'url' && login && !login.url ? 'The machine sent a sign-in link Stoa does not trust. Cancel and try again.' : '');
  view.error.textContent = errText;
  view.error.hidden = !errText;
  const showUrl = state === 'url' && !!(login && login.url);
  view.link.hidden = !showUrl;
  if (showUrl) view.link.href = login.url;
  else view.link.removeAttribute('href');
  const wasHidden = view.form.hidden;
  view.form.hidden = !(showUrl || state === 'verifying');
  view.roomNote.hidden = !(showUrl && login.room_id);
  const busy = state === 'verifying' || view.sending;
  view.input.disabled = busy;
  view.submit.disabled = busy;
  view.submit.textContent = busy ? 'Checking…' : 'Continue';
  const active = !login || CL_ACTIVE.has(state);
  view.cancel.hidden = !active || !login;
  view.retry.hidden = active || state === 'done';
  view.close.textContent = active ? 'Hide' : 'Close';
  view.close.className = active ? 'h-btn-secondary' : 'h-btn-primary';
  if (wasHidden && !view.form.hidden && showUrl && view.shownUrlFor !== login.id) {
    view.shownUrlFor = login.id;
    view.link.focus();
  }
  if (state === 'done') view.close.focus();
}

async function clStartLogin(target) {
  const t = {
    machine_id: String(target.machine_id || ''),
    profile: target.profile || 'default',
    hostname: target.hostname || '',
    room_id: Number.isInteger(target.room_id) ? target.room_id : null,
  };
  const existing = clActiveFor(t.machine_id, t.profile);
  if (existing) { clOpenLogin(existing.id); return; }
  const seq = ++clState.seq;
  clState.target = t;
  clState.openId = null;
  const view = clBuildLoginView(t);
  clState.view = view;
  clSyncLoginView(view, null);
  clShow(view.root);
  const body = { machine_id: t.machine_id, profile: t.profile };
  if (t.room_id) body.room_id = t.room_id;
  const res = await clRequest('POST', '/api/claude-login', body);
  let login = res.ok ? clNormalize(res.data) : null;
  if (login) { login = clStoreSnapshot(login); if (typeof uaRenderIfVisible === 'function') uaRenderIfVisible(); }
  if (seq !== clState.seq || clState.view !== view) return;
  if (!login) {
    clSyncLoginView(view, { profile: t.profile, hostname: t.hostname, state: 'failed', error: res.ok ? 'Unexpected response from the server.' : res.error });
    return;
  }
  clState.openId = login.id;
  clSyncLoginView(view, login);
}

function clOpenLogin(id) {
  const login = clState.logins.get(String(id));
  if (!login) return;
  clState.seq++;
  clState.target = { machine_id: login.machine_id, profile: login.profile, hostname: login.hostname, room_id: login.room_id };
  clState.openId = login.id;
  const view = clBuildLoginView(clState.target);
  clState.view = view;
  clSyncLoginView(view, login);
  clShow(view.root);
}

async function clSubmitCode(view) {
  const login = clState.logins.get(clState.openId || '');
  if (!login || view.sending) return;
  const code = view.input.value.trim();
  view.input.value = '';
  if (!code) { clSyncLoginView(view, login, 'Paste the code from the sign-in page.'); view.input.focus(); return; }
  if (code.length > CL_CODE_MAX || /[\r\n]/.test(code)) { clSyncLoginView(view, login, 'That does not look like a sign-in code. Copy it again from the sign-in page.'); view.input.focus(); return; }
  view.sending = true;
  clSyncLoginView(view, login);
  const res = await clRequest('POST', `/api/claude-login/${encodeURIComponent(login.id)}/code`, { code });
  view.sending = false;
  if (clState.view !== view) return;
  const cur = clState.logins.get(login.id) || login;
  if (res.ok) {
    if (cur.state === 'url') { cur.state = 'verifying'; cur.error = ''; }
    clSyncLoginView(view, cur);
  } else {
    clSyncLoginView(view, cur, res.error);
    if (!view.input.disabled) view.input.focus();
  }
}

async function clCancel() {
  const id = clState.openId;
  if (!id) return;
  const view = clState.view;
  if (view) view.cancel.disabled = true;
  const res = await clRequest('DELETE', `/api/claude-login/${encodeURIComponent(id)}`);
  if (view) view.cancel.disabled = false;
  const cur = clState.logins.get(id);
  if (res.ok || res.status === 404) {
    if (cur && CL_ACTIVE.has(cur.state)) { cur.state = 'cancelled'; clStore(cur); }
  }
  if (view && clState.view === view) clSyncLoginView(view, cur || null, res.ok || res.status === 404 ? '' : res.error);
  clNotifyAccounts();
}

// ── Sign out ─────────────────────────────────────────────────────────────────
async function clLogout(machineId, profile, roomId) {
  const body = { machine_id: machineId, profile: profile || 'default' };
  if (roomId) body.room_id = roomId;
  const res = await clRequest('POST', '/api/claude-logout', body);
  clNotifyAccounts();
  return res;
}

// ── Picker: several logins in a room ─────────────────────────────────────────
function clTargetText(t) {
  return clProfileText(t.profile, t.hostname);
}

function clOpenPicker(msg) {
  const action = msg.action === 'logout' ? 'logout' : 'reauth';
  const targets = (Array.isArray(msg.targets) ? msg.targets : []).filter(t => t && typeof t.machine_id === 'string' && t.machine_id).slice(0, 20);
  if (!targets.length) return;
  clState.seq++;
  clState.openId = null;
  clState.target = null;
  const root = clEl('div', 'cl-dlg');
  const title = clEl('h2', 'cl-dlg-title', action === 'logout' ? 'Sign out of which Claude login?' : 'Sign in to which Claude login?');
  title.id = 'cl-dlg-title';
  const lead = clEl('p', 'cl-dlg-sub', 'Agents in this room use more than one Claude login. Pick one.');
  const list = clEl('ul', 'cl-pick-list');
  const error = clEl('p', 'cl-dlg-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  targets.forEach(t => {
    const li = clEl('li');
    const b = clEl('button', 'cl-pick');
    b.type = 'button';
    b.appendChild(clEl('span', 'cl-pick-name', clTargetText(t)));
    const labels = (Array.isArray(t.labels) ? t.labels : []).filter(x => typeof x === 'string' && x).slice(0, 12);
    if (labels.length) b.appendChild(clEl('span', 'cl-pick-labels', 'Used by ' + labels.join(', ')));
    b.addEventListener('click', () => {
      const target = { machine_id: t.machine_id, profile: typeof t.profile === 'string' ? t.profile : 'default', hostname: typeof t.hostname === 'string' ? t.hostname : '', room_id: Number.isInteger(msg.room_id) ? msg.room_id : null };
      if (action === 'reauth') clStartLogin(target);
      else clConfirmLogout(target);
    });
    li.appendChild(b);
    list.appendChild(li);
  });
  const actions = clEl('div', 'cl-dlg-actions');
  actions.appendChild(clButton('Cancel', 'h-btn-secondary', () => clClose()));
  root.append(title, lead, list, error, actions);
  clState.view = { kind: 'picker', root };
  clShow(root);
  list.querySelector('button')?.focus();
}

function clConfirmLogout(target) {
  clState.seq++;
  const root = clEl('div', 'cl-dlg');
  const title = clEl('h2', 'cl-dlg-title', 'Sign out of Claude?');
  title.id = 'cl-dlg-title';
  const sub = clEl('p', 'cl-dlg-sub', clTargetText(target));
  const warn = clEl('p', 'cl-dlg-status', 'Agents using this login stop working until you sign in again.');
  const error = clEl('p', 'cl-dlg-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const actions = clEl('div', 'cl-dlg-actions');
  const cancel = clButton('Cancel', 'h-btn-secondary', () => clClose());
  const go = clButton('Sign out', 'h-btn-primary cl-danger', async () => {
    go.disabled = true;
    go.textContent = 'Signing out…';
    const res = await clLogout(target.machine_id, target.profile, target.room_id);
    if (clState.view?.root !== root) return;
    if (res.ok) { clClose(); showToast(`Signed out. ${clTargetText(target)} needs a new sign-in before its agents can run.`); return; }
    go.disabled = false;
    go.textContent = 'Sign out';
    error.textContent = res.error;
    error.hidden = false;
  });
  go.dataset.ghost = 'Signing out…';
  actions.append(cancel, go);
  root.append(title, sub, warn, error, actions);
  clState.view = { kind: 'logout', root };
  clShow(root);
  cancel.focus();
}

// ── WS + resync ──────────────────────────────────────────────────────────────
function clHandleUpdate(msg) {
  const login = clNormalize(msg);
  if (!login) return;
  const known = clState.logins.has(login.id);
  clStore(login);
  if (clState.openId === login.id && clState.view?.kind === 'login') {
    clSyncLoginView(clState.view, login);
  } else if (!known && login.room_id && login.room_id === currentRoomId && CL_ACTIVE.has(login.state)
    && !(clState.dlg && clState.dlg.open) && document.visibilityState === 'visible') {
    clOpenLogin(login.id);
  } else if (clState.view?.kind === 'login' && !clState.openId && clState.target
    && clState.target.machine_id === login.machine_id && clState.target.profile === login.profile && CL_ACTIVE.has(login.state)) {
    clState.openId = login.id;
    clSyncLoginView(clState.view, login);
  }
  if (!CL_ACTIVE.has(login.state)) clNotifyAccounts();
  else if (!known && typeof uaRenderIfVisible === 'function') uaRenderIfVisible();
}

function clHandleChoose(msg) {
  if (!msg || !Number.isInteger(msg.room_id) || msg.room_id !== currentRoomId) return;
  if (clState.dlg && clState.dlg.open && clState.view?.kind === 'login' && clState.openId) return;
  clOpenPicker(msg);
}

async function clResync() {
  // Only logins known before the request can be missing from its answer; one started meanwhile is not over.
  const before = new Set(clState.logins.keys());
  const res = await clRequest('GET', '/api/claude-login');
  if (!res.ok) return;
  const list = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.logins) ? res.data.logins : [];
  const seen = new Set();
  list.forEach(raw => {
    const snap = clNormalize(raw);
    if (!snap) return;
    seen.add(snap.id);
    const l = clStoreSnapshot(snap);
    if (clState.openId === l.id && clState.view?.kind === 'login') clSyncLoginView(clState.view, l);
  });
  for (const [id, l] of clState.logins) {
    if (seen.has(id) || !before.has(id) || !CL_ACTIVE.has(l.state)) continue;
    // The list also carries recent endings, so a missing one (server restarted, long offline) has no known result.
    l.state = 'unknown';
    clStore(l);
    if (clState.openId === id && clState.view?.kind === 'login') clSyncLoginView(clState.view, l);
  }
  if (typeof uaRenderIfVisible === 'function') uaRenderIfVisible();
}

// ── Error bubble: "Sign in again" for result_meta.claude_auth ───────────────
function buildClaudeAuthAction(raw, roomId) {
  if (!raw) return null;
  let meta = raw;
  if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch { return null; } }
  const a = meta && typeof meta === 'object' ? meta.claude_auth : null;
  if (!a || typeof a !== 'object' || typeof a.machine_id !== 'string' || !a.machine_id) return null;
  const profile = typeof a.profile === 'string' && a.profile ? a.profile : 'default';
  if (profile !== 'default' && !CL_NAME_RE.test(profile)) return null;
  const hostname = typeof a.hostname === 'string' ? a.hostname.slice(0, 200) : '';
  const wrap = clEl('div', 'cl-auth-action');
  wrap.appendChild(clEl('span', 'cl-auth-text', clProfileText(profile, hostname) + ' needs a new sign-in.'));
  const b = clButton('Sign in again', 'cl-auth-btn', () => {
    const rid = Number.isInteger(roomId) ? roomId : (Number.isInteger(currentRoomId) ? currentRoomId : null);
    clStartLogin({ machine_id: a.machine_id, profile, hostname, room_id: rid });
  });
  wrap.appendChild(b);
  return wrap;
}
