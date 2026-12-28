// ── Settings ────────────────────────────────────────────────────────────────
let settingsOpen = false;
let settingsActors = [];
const sRowStates = new Map(); // id -> {state:'confirm-delete'}
let sAddPanel = { open: false, name: '', os: 'unix', phase: 'idle', baselineIds: new Set(), newActor: null, timer: null };
const agentSubCountCache = new Map(); // actorId -> count
let _settingsRoomsMap = null; // id -> name, populated on first harness change
async function _getRoomName(id) {
  if (!_settingsRoomsMap) {
    try {
      const rs = await fjson('/api/rooms');
      _settingsRoomsMap = new Map(rs.map(r => [r.id, r.name || `#${r.id}`]));
    } catch { _settingsRoomsMap = new Map(); }
  }
  return _settingsRoomsMap.get(id) || `#${id}`;
}

function _buildHarnessOptions(sel, actor) {
  const cur = actor.adapter || 'claude';
  const available = actor.harnesses_available || [];
  const statusMap = new Map((actor.harness_status || []).map(s => [s.id, s]));
  const toShow = available.length ? available : [cur];
  const multi = toShow.length > 1;
  sel.innerHTML = '';
  toShow.forEach(h => {
    const st = statusMap.get(h);
    const notLoggedIn = st?.installed && st.logged_in === false;
    const ver = st?.version ? ` ${st.version}` : '';
    const o = document.createElement('option');
    o.value = h;
    o.textContent = `${HARNESS_LABELS[h] || h}${ver}${notLoggedIn ? ' (not logged in)' : ''}`;
    o.disabled = notLoggedIn;
    if (h === cur) o.selected = true;
    sel.appendChild(o);
  });
  sel.disabled = !multi;
  sel.style.opacity = multi ? '' : '0.6';
  sel.style.cursor = multi ? 'pointer' : 'not-allowed';
}

// Claude profile names on the agent's machine; null = unknown (agent offline or too old to report them).
function _cpNames(actor) {
  if (!Array.isArray(actor?.claude_profiles)) return null;
  return actor.claude_profiles.filter(n => typeof n === 'string' && n && n !== 'default');
}

function _cpLabel(name, names) {
  if (!name || name === 'default') return 'default';
  return names && !names.includes(name) ? `${name} (missing)` : name;
}

// A stored profile that is no longer on the machine stays selected as "<name> (missing)", never silently reset.
function _cpFillSelect(sel, actor, stored, leading) {
  const names = _cpNames(actor);
  sel.replaceChildren();
  leading.forEach(([value, text]) => {
    const o = document.createElement('option'); o.value = value; o.textContent = text; sel.appendChild(o);
  });
  (names || []).forEach(n => {
    const o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o);
  });
  if (stored && ![...sel.options].some(o => o.value === stored)) {
    const o = document.createElement('option'); o.value = stored; o.textContent = _cpLabel(stored, names); sel.appendChild(o);
  }
  sel.value = stored || '';
}

function _cpHintText(actor, base) {
  return _cpNames(actor) ? base : `${base} Profiles on this machine show up once its agent is online and up to date.`;
}

function _cpSyncActor(actorId, patch) {
  const apply = list => { const i = list.findIndex(a => a.id === actorId); if (i >= 0) list[i] = { ...list[i], ...patch }; };
  apply(settingsActors);
  apply(allActors);
}

function _cpInheritText(actor) {
  return `inherit (${_cpLabel(actor.claude_profile, _cpNames(actor))})`;
}

// A sub-agent editor left open keeps its unsaved choice; only the text of its inherit option follows the parent.
function _cpRelabelInherit(root, actor) {
  root?.querySelectorAll('select[name="subagent-claude-profile"] option[value=""]').forEach(o => { o.textContent = _cpInheritText(actor); });
}

function _harnessHint(actor) {
  if (!actor.online) return null;
  const cur = actor.adapter || 'claude';
  const available = actor.harnesses_available || [];
  const st = (actor.harness_status || []).find(s => s.id === cur);
  if (available.length && !available.includes(cur)) return `${HARNESS_LABELS[cur] || cur} not available on this agent`;
  if (st?.installed && st.logged_in === false) return `${HARNESS_LABELS[cur] || cur} is not logged in`;
  return null;
}

function _applyHarnessCheckResult(actor, data, sel, hintEl) {
  const prevAvailable = (actor.harnesses_available || []).slice();
  const prevStatus = actor.harness_status || [];
  actor.harnesses_available = data.harnesses_available || prevAvailable;
  actor.harness_status = data.harness_status || prevStatus;
  const patch = { harnesses_available: actor.harnesses_available, harness_status: actor.harness_status };
  const sIdx = settingsActors.findIndex(a => a.id === actor.id);
  if (sIdx >= 0) settingsActors[sIdx] = { ...settingsActors[sIdx], ...patch };
  const aIdx = allActors.findIndex(a => a.id === actor.id);
  if (aIdx >= 0) Object.assign(allActors[aIdx], patch);
  _buildHarnessOptions(sel, actor);
  const hint = _harnessHint(actor);
  if (hintEl) { hintEl.textContent = hint || ''; hintEl.style.display = hint ? '' : 'none'; }
  const newOnes = actor.harnesses_available.filter(h => !prevAvailable.includes(h));
  const curHarness = actor.adapter || 'claude';
  const curSt = actor.harness_status.find(s => s.id === curHarness);
  const prevSt = prevStatus.find(s => s.id === curHarness);
  const newModels = (curSt?.models || []).filter(m => !(prevSt?.models || []).some(p => p.id === m.id));
  const parts = (data.harness_status || []).filter(s => s.installed).map(s => {
    const lbl = HARNESS_LABELS[s.id] || s.id;
    return s.version ? `${lbl} ${s.version}` : lbl;
  });
  if (newOnes.length) {
    showToast(`New harness detected: ${newOnes.map(h => escHtml(HARNESS_LABELS[h] || h)).join(', ')}`);
  } else if (newModels.length) {
    showToast(`${escHtml(HARNESS_LABELS[curHarness] || curHarness)}: ${newModels.length} new model${newModels.length > 1 ? 's' : ''}`);
  } else {
    showToast(parts.length ? `Harnesses: ${parts.map(p => escHtml(p)).join(', ')}` : 'No harnesses detected');
  }
  _cliSeedFromActor(actor);
  _renderCliRows(actor.id, actor);
  renderAgentSidebar();
  if (typeof refreshModelDropdownForActor === 'function') refreshModelDropdownForActor(actor.id);
}

function _makeCheckHarnessBtn(actor, sel, hintEl) {
  const btn = document.createElement('button');
  btn.className = 's-icon-btn';
  btn.title = actor.online ? 'Check installed harnesses' : 'Offline';
  btn.disabled = !actor.online;
  btn.style.cssText = 'display:inline-flex;align-items:center;gap:4px;padding:3px 7px;font-family:var(--h-sans);font-size:11.5px;height:auto';
  btn.innerHTML = svgRefresh(13) + '<span>Check</span>';
  btn.addEventListener('click', async () => {
    btn.disabled = true; btn.style.opacity = '0.4';
    try {
      const r = await fetch(`/api/actors/${actor.id}/harnesses/check`, { method: 'POST' });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(data.error || 'Failed to check harnesses', { error: true }); return; }
      _applyHarnessCheckResult(actor, data, sel, hintEl);
    } catch { showToast('Failed to check harnesses', { error: true }); }
    finally { btn.disabled = !actor.online; btn.style.opacity = ''; }
  });
  return btn;
}

// actorId -> { state: 'requested'|'restarting' } — fed by agent_restart_status
const sRestartState = new Map();
const S_RESTART_ACTIVE = new Set(['requested', 'restarting']);

function _restartBlockReason(actor) {
  if (!actor.online) return 'Offline';
  if (actor.supervisor !== 'pm2') return 'Not running under PM2 — a restart would stop this agent for good';
  return null;
}

function _syncRestartBtn(btn, actor) {
  const entry = sRestartState.get(actor.id);
  const reason = _restartBlockReason(actor);
  btn.disabled = !!entry || !!reason;
  btn.classList.toggle('is-active', !!entry);
  btn.title = entry ? 'Restarting…' : (reason || 'Restart agent');
  btn.setAttribute('aria-label', entry ? 'Restart agent: restarting…' : 'Restart agent');
}

function _setRestartEntry(actorId, state) {
  const a = allActors.find(x => x.id === actorId);
  if (S_RESTART_ACTIVE.has(state)) {
    sRestartState.set(actorId, { state });
    if (a) a.restart_state = state;
  } else {
    sRestartState.delete(actorId);
    if (a) a.restart_state = null;
  }
}

function _makeRestartBtn(actor, sz) {
  if (!sRestartState.has(actor.id) && S_RESTART_ACTIVE.has(actor.restart_state)) _setRestartEntry(actor.id, actor.restart_state);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 's-icon-btn s-restart-btn';
  btn.dataset.restartActor = actor.id;
  btn.innerHTML = svgPower(sz);
  _syncRestartBtn(btn, actor);

  btn.addEventListener('click', e => {
    e.stopPropagation();
    _showRestartConfirm(actor);
  });
  return btn;
}

function _showRestartConfirm(actor) {
  const el = document.getElementById('app-top-notice');
  if (!el) return;
  const name = actor.name || 'this agent';
  el.className = 'notice-confirm-delete';
  el.style.display = 'flex';
  el.innerHTML = '';
  const msg = document.createElement('span');
  msg.style.flex = '1';
  msg.textContent = `Restart ${name} now? All of ${name}'s running processes will stop immediately.`;
  const btns = document.createElement('div');
  btns.style.cssText = 'display:flex;gap:8px';
  const ok = document.createElement('button');
  ok.className = 'app-notice-btn-danger';
  ok.textContent = 'restart';
  ok.onclick = () => { hideAppNotice(); _requestRestart(actor.id); };
  const cancel = document.createElement('button');
  cancel.className = 'app-notice-btn-cancel';
  cancel.textContent = 'cancel';
  cancel.onclick = hideAppNotice;
  btns.append(ok, cancel);
  el.append(msg, btns);
  ok.focus();
}

async function _requestRestart(actorId) {
  const actor = allActors.find(a => a.id === actorId);
  // State may have moved while the notice was open (WS update, agent went offline).
  if (!actor || sRestartState.has(actorId) || _restartBlockReason(actor)) { _renderRestartUi(actorId, actor); return; }
  document.querySelectorAll(`.s-restart-btn[data-restart-actor="${actorId}"]`).forEach(b => { b.disabled = true; });
  try {
    const r = await fetch(`/api/actors/${actorId}/restart`, { method: 'POST' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401) showLogin();
      showToast(data.message || data.error || 'Failed to request restart', { error: true });
      return;
    }
    // A WS update may land before this response; never overwrite a newer state with 'requested'.
    if (!sRestartState.has(actorId)) _setRestartEntry(actorId, S_RESTART_ACTIVE.has(data.state) ? data.state : 'requested');
  } catch { showToast('Failed to request restart', { error: true }); }
  finally { _renderRestartUi(actorId); }
}

function _renderRestartUi(actorId, actor = allActors.find(a => a.id === actorId)) {
  if (!actor) return;
  document.querySelectorAll(`.s-restart-btn[data-restart-actor="${actorId}"]`).forEach(btn => _syncRestartBtn(btn, actor));
}

function sHandleRestartStatus(msg) {
  const id = Number(msg.actor_id);
  if (!id || (msg.state !== 'done' && !S_RESTART_ACTIVE.has(msg.state))) return;
  _setRestartEntry(id, msg.state);
  if (msg.state === 'done') {
    const a = allActors.find(x => x.id === id);
    showToast(`${a?.name || 'Agent'} is back online`);
  }
  _renderRestartUi(id);
}

// `update` is the raw actor_status payload. Only the agent-connect broadcast carries
// restart_state, read live from the server; the merged allActors copy is never trusted for it.
// That lets a page that missed the 'done' event settle once the agent is back.
function sSyncRestartUi(actor, update = actor) {
  if (!actor) return;
  const had = sRestartState.get(actor.id);
  if (!actor.online && had) had.wentOffline = true;
  else if (actor.online && 'restart_state' in update) {
    if (S_RESTART_ACTIVE.has(update.restart_state)) _setRestartEntry(actor.id, update.restart_state);
    else if (had) {
      _setRestartEntry(actor.id, null);
      if (had.wentOffline || had.state === 'restarting') showToast(`${actor.name || 'Agent'} is back online`);
    }
  }
  _renderRestartUi(actor.id, actor);
}

// `${actorId}:${harness}` -> { state, old_version, new_version, error, request_id } — fed by harness_update_status
const sCliUpdateState = new Map();
const S_CLI_SERVER_STATES = new Set(['waiting_idle', 'running', 'done', 'failed']);
const S_CLI_ACTIVE = new Set(['requested', 'waiting_idle', 'running']);
const sCliOnline = new Map(); // actorId -> online, from actor_status (allActors keeps a stale online flag)

function _cliKey(actorId, harness) { return `${actorId}:${harness}`; }
function _cliIsOnline(actor) { return sCliOnline.has(actor.id) ? sCliOnline.get(actor.id) : !!actor.online; }

function _cliNormalize(u) {
  if (!u || !S_CLI_SERVER_STATES.has(u.state)) return null;
  const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
  return { state: u.state, old_version: str(u.old_version, 100), new_version: str(u.new_version, 100), error: str(u.error, 300), request_id: str(u.request_id, 100) };
}

// harness_status[].update is the server's last known state; a payload without the key says nothing.
function _cliSeedFromActor(actor) {
  for (const st of actor.harness_status || []) {
    if (!st || !('update' in st)) continue;
    const k = _cliKey(actor.id, st.id);
    const u = _cliNormalize(st.update);
    const cur = sCliUpdateState.get(k);
    // Our POST is in flight: only a state for this request (or a live one) may replace it.
    if (cur?.state === 'requested' && !(u && (S_CLI_ACTIVE.has(u.state) || (cur.request_id && u.request_id === cur.request_id)))) continue;
    if (u) sCliUpdateState.set(k, u); else sCliUpdateState.delete(k);
  }
}

function _cliStatusText(u) {
  if (!u) return '';
  if (u.state === 'requested') return 'Starting update…';
  if (u.state === 'waiting_idle') return 'Waiting for idle — updates once current runs finish';
  if (u.state === 'running') return 'Updating…';
  if (u.state === 'done') {
    if (u.old_version && u.old_version === u.new_version) return `Already up to date (${u.new_version})`;
    return u.old_version && u.new_version ? `Updated ${u.old_version} → ${u.new_version}` : 'Updated';
  }
  return `Update failed${u.error ? `: ${u.error}` : ''}`;
}

function _cliBlockReason(actor, u) {
  if (!_cliIsOnline(actor)) return 'Offline';
  if (u && S_CLI_ACTIVE.has(u.state)) return 'Update in progress';
  return null;
}

function _cliBuildRow(actor, harness) {
  const row = document.createElement('div');
  row.className = 's-cli-row';
  row.dataset.cliHarness = harness;
  const name = document.createElement('span');
  name.className = 's-cli-name';
  name.textContent = HARNESS_LABELS[harness] || harness;
  const ver = document.createElement('span');
  ver.className = 's-cli-ver';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 's-icon-btn s-cli-btn';
  btn.innerHTML = svgUpdate(13);
  const lbl = document.createElement('span');
  lbl.textContent = 'Update';
  btn.appendChild(lbl);
  btn.addEventListener('click', () => _requestCliUpdate(actor.id, harness));
  const status = document.createElement('span');
  status.className = 's-cli-status';
  status.setAttribute('role', 'status');
  row.append(name, ver, btn, status);
  return row;
}

function _cliSyncRow(row, actor, st) {
  const u = sCliUpdateState.get(_cliKey(actor.id, st.id)) || null;
  row.querySelector('.s-cli-ver').textContent = st.version || 'version unknown';
  const btn = row.querySelector('.s-cli-btn');
  const reason = _cliBlockReason(actor, u);
  btn.disabled = !!reason;
  btn.title = reason || `Update ${HARNESS_LABELS[st.id] || st.id} on this machine`;
  btn.setAttribute('aria-label', `Update ${HARNESS_LABELS[st.id] || st.id}`);
  const status = row.querySelector('.s-cli-status');
  status.textContent = _cliStatusText(u);
  status.classList.toggle('is-error', u?.state === 'failed');
  status.classList.toggle('is-done', u?.state === 'done');
}

function _cliFillList(list, actor) {
  const installed = (actor.harness_status || []).filter(s => s && s.installed);
  const ids = installed.map(s => s.id).join(',');
  if (list.dataset.cliIds !== ids || !list.childElementCount) {
    list.replaceChildren();
    list.dataset.cliIds = ids;
    if (!installed.length) {
      const empty = document.createElement('span');
      empty.className = 's-cli-empty';
      empty.textContent = _cliIsOnline(actor) ? 'No CLI detected — press Check after installing one' : 'Offline — CLI versions show once the agent connects';
      list.appendChild(empty);
      return;
    }
    for (const st of installed) list.appendChild(_cliBuildRow(actor, st.id));
  }
  for (const st of installed) {
    const row = list.querySelector(`.s-cli-row[data-cli-harness="${CSS.escape(st.id)}"]`);
    if (row) _cliSyncRow(row, actor, st);
  }
}

function _renderCliRows(actorId, actor = allActors.find(a => a.id === actorId)) {
  if (!actor) return;
  document.querySelectorAll(`.s-cli-list[data-cli-actor="${actorId}"]`).forEach(list => _cliFillList(list, actor));
}

function _makeCliList(actor) {
  _cliSeedFromActor(actor);
  const list = document.createElement('div');
  list.className = 's-cli-list';
  list.dataset.cliActor = actor.id;
  _cliFillList(list, actor);
  return list;
}

async function _requestCliUpdate(actorId, harness) {
  const actor = allActors.find(a => a.id === actorId);
  const k = _cliKey(actorId, harness);
  if (!actor || _cliBlockReason(actor, sCliUpdateState.get(k))) { _renderCliRows(actorId); return; }
  sCliUpdateState.set(k, { state: 'requested' });
  _renderCliRows(actorId);
  try {
    const r = await fetch(`/api/agents/${actorId}/harnesses/${encodeURIComponent(harness)}/update`, { method: 'POST' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401) showLogin();
      sCliUpdateState.set(k, { state: 'failed', error: String(data.error || 'Could not start the update').slice(0, 300) });
      return;
    }
    // A WS status for this request can land before the response; only fill the gap.
    if (sCliUpdateState.get(k)?.state === 'requested') sCliUpdateState.set(k, { state: 'requested', request_id: data.request_id || null });
  } catch {
    sCliUpdateState.set(k, { state: 'failed', error: 'Could not reach the server' });
  } finally { _renderCliRows(actorId); }
}

function sHandleHarnessUpdateStatus(msg) {
  const id = Number(msg.actor_id);
  const harness = typeof msg.harness === 'string' ? msg.harness : '';
  const u = _cliNormalize(msg);
  if (!id || !harness || !u) return;
  const k = _cliKey(id, harness);
  const prev = sCliUpdateState.get(k);
  sCliUpdateState.set(k, u);
  const actor = allActors.find(a => a.id === id);
  const st = (actor?.harness_status || []).find(s => s.id === harness);
  if (st) st.update = u;
  if (actor && prev?.state !== u.state) {
    const lbl = HARNESS_LABELS[harness] || harness;
    if (u.state === 'done') showToast(`${actor.name}: ${lbl} ${u.new_version ? `is now ${u.new_version}` : 'updated'}`);
    if (u.state === 'failed') showToast(`${actor.name}: ${lbl} update failed`, { error: true });
  }
  _renderCliRows(id, actor);
}

// Mirrors sSyncRestartUi: `update` is the raw actor_status payload, `actor` the merged view.
function sSyncCliUi(actor, update = actor) {
  if (!actor) return;
  sCliOnline.set(actor.id, !!actor.online);
  if (Array.isArray(update.harness_status)) _cliSeedFromActor({ id: actor.id, harness_status: update.harness_status });
  _renderCliRows(actor.id, actor);
}

function sDetectOS() {
  return /Windows/.test(navigator.userAgent) ? 'ps' : 'unix';
}

function sFormatJoined(ts) {
  if (!ts) return '';
  const diff = (Date.now() - new Date(ts)) / 1000;
  if (diff < 60) return 'just now';
  const d = new Date(ts);
  return d.getDate() + ' ' + d.toLocaleString('default', { month: 'short' });
}

function sIsAutoName(n) { return /^stoa-[0-9a-f]{6}$/i.test(n); }

const STOA_LANGS = { en: 'English', id: 'Bahasa Indonesia', ja: '日本語', ko: '한국어', zh: '中文' };

// SVG helpers
function svgPencil(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5l2 2L5 13l-2.5.5L3 11z"/><path d="M10 4l2 2"/></svg>`; }
function svgX(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`; }
function svgCheck(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>`; }
function svgSpinner(sz=16) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M14 8a6 6 0 1 1-6-6"/></svg>`; }
function svgSpinnerTiny() { return `<svg class="s-spinner" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M14 8a6 6 0 1 1-6-6"/></svg>`; }
function svgUpdate(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v9M5 8l3 3 3-3"/><path d="M3 13h10"/></svg>`; }
function svgRefresh(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.1-3.3"/><path d="M14 2.5v3h-3"/></svg>`; }
function svgPower(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 2v6"/><path d="M4.6 4.4a5 5 0 1 0 6.8 0"/></svg>`; }
function svgRepair(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.2 2.3a3.4 3.4 0 0 0-3.8 4.5L2.6 10.6a1.5 1.5 0 0 0 2.1 2.1l3.8-3.8a3.4 3.4 0 0 0 4.5-3.8l-2 2-1.9-.4-.4-1.9z"/></svg>`; }
function svgCopy(sz=14) { return `<svg width="${sz}" height="${sz}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2H4A1.5 1.5 0 0 0 2.5 3.5V9A1.5 1.5 0 0 0 4 10.5h1"/></svg>`; }

function openSettings(tab) {
  if (typeof openSettingsTab === 'function') {
    openSettingsTab(tab || 'agents');
  } else {
    settingsOpen = true;
    currentRoomId = null;
    if (ws) { ws.onclose = null; ws.close(); ws = null; }
    setConnected(false);
    document.querySelectorAll('.h-room-row').forEach(el => el.classList.remove('active'));
    document.body.classList.add('settings-mode', 'in-chat');
    document.getElementById('empty-state').style.display = 'none';
    document.getElementById('chat-inner').classList.remove('visible');
    document.getElementById('settings-inner').classList.add('visible');
    sLoad();
  }
}

function closeSettingsToSidebar() {
  if (document.body.classList.contains('agents-mode') && window.innerWidth <= 680) {
    document.body.classList.remove('in-chat');
    return;
  }
  if (typeof closeSettingsToNav === 'function') {
    closeSettingsToNav();
  } else {
    document.body.classList.remove('in-chat', 'settings-mode');
  }
}

async function sLoad() {
  let actors, cfg;
  try {
    [actors, cfg] = await Promise.all([fjson('/api/actors'), fjson('/api/settings')]);
  } catch { showToast('Failed to load settings', { error: true }); return; }
  settingsActors = actors;
  sPublicUrl = cfg.public_url || '';
  sPort = cfg.port || 3000;
  if (document.getElementById('agent-list')) renderAgentSidebar();
}

function sMakeConfirmPill(actor) {
  const pill = document.createElement('div');
  pill.className = 's-confirm-pill';
  const lbl = document.createElement('span');
  lbl.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:13px;color:var(--h-red);white-space:nowrap';
  lbl.textContent = `remove ${actor.name}?`;
  const cancelBtn = document.createElement('button');
  cancelBtn.style.cssText = 'background:transparent;border:none;color:var(--h-ink-mute);font-family:var(--h-sans);font-size:12.5px;padding:4px 10px;border-radius:999px;cursor:pointer';
  cancelBtn.textContent = 'cancel';
  cancelBtn.addEventListener('click', () => sCancelDelete(actor.id));
  const removeBtn = document.createElement('button');
  removeBtn.style.cssText = 'background:var(--h-red-fill);border:none;color:var(--h-fill-ink);font-family:var(--h-sans);font-size:12.5px;padding:5px 12px;border-radius:999px;cursor:pointer;letter-spacing:.01em';
  removeBtn.textContent = 'remove';
  removeBtn.addEventListener('click', () => sCommitDelete(actor.id));
  pill.appendChild(lbl); pill.appendChild(cancelBtn); pill.appendChild(removeBtn);
  return pill;
}

const S_INSTALL_SCRIPTS = { unix: 'install.sh', ps: 'install.ps1', cmd: 'install.cmd' };

function sInstallCmd(token, os) {
  const base = sPublicUrl || `http://localhost:${sPort}`;
  const url = `${base}/${S_INSTALL_SCRIPTS[os]}?token=${encodeURIComponent(token)}`;
  return { unix: `curl -fsSL "${url}" | bash`, ps: `irm "${url}" | iex`, cmd: `curl -fsSL "${url}" -o i.cmd && i.cmd && del i.cmd` }[os];
}

async function sMintInstallToken(name, lang) {
  const r = await fetch('/api/agent/install-token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name || undefined, lang: lang || 'en' }),
  });
  if (r.status === 401) { showLogin(); throw new Error('Session expired. Sign in again.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok || typeof data.token !== 'string') throw new Error(data.error || `Failed to generate install command (${r.status})`);
  return data;
}

// Install command slip backed by a single-use, 10-minute token. The token carries name + lang,
// so changing either invalidates the shown command; switching OS reuses the same token.
function sMakeInstallSlip(captionText, getParams, os) {
  const st = { token: null, expiresAt: 0, os, seq: 0, timer: null, stale: '' };
  const wrap = document.createElement('div');
  const caption = document.createElement('div');
  caption.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:12.5px;color:var(--h-ink-faint);margin-bottom:8px;letter-spacing:.02em';
  caption.textContent = captionText;
  const slip = document.createElement('div'); slip.className = 's-cmd-slip';
  const dollar = document.createElement('span'); dollar.className = 's-cmd-dollar'; dollar.textContent = '$';
  const cmdText = document.createElement('span');
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button'; copyBtn.className = 's-cmd-copy'; copyBtn.title = 'Copy'; copyBtn.setAttribute('aria-label', 'Copy install command');
  copyBtn.innerHTML = svgCopy();
  copyBtn.addEventListener('click', async () => {
    if (!st.token) return;
    if (await copyToClipboard(cmdText.textContent)) {
      copyBtn.classList.add('copied'); copyBtn.innerHTML = svgCheck(14);
      setTimeout(() => { copyBtn.classList.remove('copied'); copyBtn.innerHTML = svgCopy(); }, 1000);
    }
  });
  slip.append(dollar, cmdText, copyBtn);

  const foot = document.createElement('div'); foot.className = 's-install-foot';
  const note = document.createElement('span'); note.className = 's-field-hint';
  const genBtn = document.createElement('button'); genBtn.type = 'button'; genBtn.className = 's-install-gen';
  const err = document.createElement('span'); err.className = 's-install-err'; err.setAttribute('role', 'alert');
  foot.append(note, genBtn);
  wrap.append(caption, slip, foot, err);

  function render() {
    const live = st.token && Date.now() < st.expiresAt;
    if (st.token && !live) { st.token = null; st.stale = 'command expired — generate a new one'; }
    slip.classList.toggle('s-cmd-slip-empty', !live);
    copyBtn.style.display = live ? '' : 'none';
    cmdText.textContent = live ? sInstallCmd(st.token, st.os) : 'generate a command to install the agent';
    note.textContent = live ? 'valid for 10 minutes · single use' : st.stale;
    genBtn.textContent = live ? 'regenerate' : 'generate command';
  }

  async function generate() {
    const seq = ++st.seq;
    genBtn.disabled = true; err.textContent = '';
    try {
      const { name, lang } = getParams();
      const data = await sMintInstallToken(name, lang);
      if (seq !== st.seq) return;
      const ttl = Number(data.expires_in) > 0 ? Number(data.expires_in) : 600;
      st.token = data.token; st.expiresAt = Date.now() + ttl * 1000; st.stale = '';
      clearTimeout(st.timer);
      st.timer = setTimeout(render, ttl * 1000);
      render();
    } catch (e) {
      if (seq === st.seq) err.textContent = e.message || 'Failed to generate install command';
    } finally {
      if (seq === st.seq) genBtn.disabled = false;
    }
  }
  genBtn.addEventListener('click', generate);
  render();

  return {
    el: wrap,
    setOs(next) { st.os = next; render(); },
    invalidate() {
      if (!st.token) return;
      st.seq++; st.token = null; clearTimeout(st.timer);
      genBtn.disabled = false;
      st.stale = 'name or language changed — generate a new command';
      render();
    },
  };
}

// ── Sub-agent design primitives (port of subagents.jsx) ──────────────────────
// Ported from the claude.ai/design spec: SET tokens → --h-* CSS vars, JSX → DOM.
const SA_TIERS_META = [
  { id: 'quick',    bars: 1, note: 'short lookups — cheapest model' },
  { id: 'standard', bars: 2, note: 'most work — balanced' },
  { id: 'deep',     bars: 3, note: 'long reasoning — costliest' },
];
function _saMakeDescInput(existing) {
  const inp = document.createElement('textarea');
  inp.name = 'subagent-description';
  inp.maxLength = 500;
  inp.rows = 2;
  inp.placeholder = 'Purpose of this sub-agent — e.g. backend implementation for Stoa';
  inp.value = existing?.description || '';
  inp.style.cssText = 'padding:9px 12px;border-radius:8px;box-sizing:border-box;resize:vertical;background:var(--h-surface);border:1px solid var(--h-hair-soft);font-family:var(--h-sans);font-size:13px;line-height:1.5;color:var(--h-ink);outline:none;width:100%';
  return inp;
}

function _saMakeRoleInput(existing) {
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.name = 'subagent-role';
  inp.maxLength = 40;
  inp.placeholder = 'e.g. Tech Lead';
  inp.value = existing?.role || '';
  inp.style.cssText = 'padding:9px 12px;border-radius:8px;box-sizing:border-box;background:var(--h-surface);border:1px solid var(--h-hair-soft);font-family:var(--h-sans);font-size:13px;color:var(--h-ink);outline:none;width:100%';
  return inp;
}

function _saMakeRoleChip(sa) {
  if (!sa.role) return null;
  const r = document.createElement('span');
  r.style.cssText = 'font-family:var(--h-sans);font-size:12px;color:var(--h-ink-mute);max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
  r.textContent = sa.role;
  r.title = sa.role;
  return r;
}

function _saMakeDescLine(sa) {
  if (!sa.description) return null;
  const d = document.createElement('span');
  d.style.cssText = 'font-family:var(--h-sans);font-size:12px;color:var(--h-ink-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
  d.textContent = sa.description;
  d.title = sa.description;
  return d;
}

function _saAnthropicModels() {
  return getAvailableModels().filter(m => m.platform === 'anthropic');
}
const SA_DANGER = 'var(--h-red)';
const HARNESS_LABELS = { claude: 'Claude CLI', codex: 'Codex CLI' };
const S_RESCAN_TITLE = 'Rescan workdirs & harnesses';

// Label errors route by the server's stable code: the text can quote user-chosen room and agent names.
function saLabelErrorRoute(e, label, actorName) {
  if (e.code === 'label_exists') return { inline: `"${label}" already exists on ${actorName}` };
  if (e.code === 'label_actor_name') return { inline: `"${label}" is an agent name — pick something else` };
  return { toast: e.error || 'failed to save' };
}

function _saAppendModelOpt(sel, m, platformId) {
  const o = document.createElement('option');
  o.value = m.value;
  o.textContent = (m.label || m.value) + (m.listed === false ? MODEL_UNLISTED_SUFFIX : '');
  if (m.listed === false) o.title = MODEL_UNLISTED_HINT;
  if (platformId) o.dataset.platformId = platformId;
  sel.appendChild(o);
  return o;
}

// Enabled AI platforms (Settings → AI platforms) with their usable models, from the /api/ai/models cache.
function _saPlatformGroups() {
  const groups = new Map();
  for (const m of getAvailableModels()) {
    if (!m.platform_id || m.platform_id === 'anthropic') continue;
    if (!groups.has(m.platform_id)) groups.set(m.platform_id, { id: m.platform_id, name: m.platform, models: [] });
    groups.get(m.platform_id).models.push(m);
  }
  return [...groups.values()];
}

function _saPlatformName(platformId) {
  return _saPlatformGroups().find(g => g.id === platformId)?.name || null;
}

// Chip text for a sub-agent's model: a platform pin names the platform so it never reads as a Claude model.
function _saModelChipText(sa) {
  if (!sa.model_platform_id) return sa.model;
  return `${sa.model} · ${_saPlatformName(sa.model_platform_id) || 'platform unavailable'}`;
}

const SA_MODEL_HINT = 'leave on "use tier" unless this worker needs a specific model';

// Names the selected model's platform under the select, where a long model name cannot push it out of view.
function _saModelHintText(modelSel) {
  const o = modelSel.options[modelSel.selectedIndex];
  const platformId = o && o.value ? o.dataset.platformId : null;
  if (!platformId) return SA_MODEL_HINT;
  const name = _saPlatformName(platformId);
  return name ? `runs on AI platform ${name}` : 'platform unavailable — pick another model';
}

function _saSelectedModel(modelSel) {
  const o = modelSel.options[modelSel.selectedIndex];
  if (!o || !o.value) return { model: null, platformId: null };
  return { model: o.value, platformId: o.dataset.platformId || null };
}

function _saPopulateModelSel(modelSel, harness, actor, currentVal, currentPlatformId) {
  modelSel.innerHTML = '';
  const useTierOpt = document.createElement('option');
  useTierOpt.value = ''; useTierOpt.textContent = 'use tier';
  modelSel.appendChild(useTierOpt);
  let selected = useTierOpt;
  const pick = (o, platformId) => { if (currentVal && o.value === currentVal && (currentPlatformId || null) === (platformId || null)) selected = o; };
  if (!harness || harness === 'claude') {
    const anthropicModels = withAgentListed(_saAnthropicModels(), actor, 'claude');
    const platforms = _saPlatformGroups();
    let claudeParent = modelSel;
    if (platforms.length) {
      claudeParent = document.createElement('optgroup');
      claudeParent.label = 'Claude';
      modelSel.appendChild(claudeParent);
    }
    for (const m of anthropicModels) pick(_saAppendModelOpt(claudeParent, m), null);
    if (currentVal && !currentPlatformId && !anthropicModels.some(m => m.value === currentVal)) {
      pick(_saAppendModelOpt(claudeParent, { value: currentVal }), null);
    }
    for (const g of platforms) {
      const og = document.createElement('optgroup');
      og.label = g.name;
      for (const m of g.models) pick(_saAppendModelOpt(og, { ...m, label: `${m.label || m.value} · ${g.name}` }, g.id), g.id);
      modelSel.appendChild(og);
    }
    if (currentVal && currentPlatformId && selected === useTierOpt) {
      const o = _saAppendModelOpt(modelSel, { value: currentVal, label: `${currentVal} · platform unavailable` }, currentPlatformId);
      o.title = 'This platform is disabled, removed, or no longer offers this model — pick another model';
      selected = o;
    }
  } else {
    const models = (_agentHarnessModels(actor?.harness_status, harness) || getModelsForHarness(harness) || []);
    for (const m of models) pick(_saAppendModelOpt(modelSel, m), null);
  }
  selected.selected = true;
}

// Sub-agent seal shade: --sa-sub-* tokens live per scheme in css/base.css.
function saSubShade(color) {
  return `oklch(from ${color} calc(l + var(--sa-sub-dl)) calc(c * var(--sa-sub-cf)) h)`;
}

// Build avatar editor for an existing sub-agent (color, symbol, image upload/remove).
function _saBuildAvatarEditor(sa, saShade, onUpdate) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap';

  const previewColor = sa.avatar_color || saShade;
  const previewSymbol = sa.avatar_symbol || sa.label[0];

  const previewDisc = document.createElement('span');
  const updatePreview = () => {
    const c = colorInp.value || saShade;
    const s = symInp.value.trim() || sa.label[0];
    previewDisc.innerHTML = '';
    if (sa.avatar_url) {
      previewDisc.style.cssText = 'width:28px;height:28px;border-radius:50%;overflow:hidden;display:inline-flex;flex:0 0 auto';
      const img = document.createElement('img');
      img.src = sa.avatar_url;
      img.style.cssText = 'width:28px;height:28px;border-radius:50%;object-fit:cover';
      previewDisc.appendChild(img);
    } else {
      previewDisc.style.cssText = `width:28px;height:28px;border-radius:50%;background:${c};display:inline-flex;align-items:center;justify-content:center;font-family:var(--h-serif);font-size:14px;color:#fff;flex:0 0 auto`;
      previewDisc.textContent = s;
    }
  };

  const colorInp = document.createElement('input');
  colorInp.type = 'color'; colorInp.value = sa.avatar_color || '#888888';
  colorInp.style.cssText = 'width:32px;height:32px;border-radius:6px;border:1px solid var(--h-border);cursor:pointer;padding:2px;flex:0 0 auto';
  colorInp.title = 'avatar color';
  colorInp.oninput = updatePreview;

  const symInp = document.createElement('input');
  symInp.value = sa.avatar_symbol || ''; symInp.placeholder = 'symbol'; symInp.maxLength = 4;
  symInp.style.cssText = 'padding:6px 8px;width:72px;border-radius:6px;border:1px solid var(--h-border);background:var(--h-surface);color:var(--h-ink);font-family:var(--h-sans);font-size:13px;outline:none';
  symInp.oninput = updatePreview;

  const applyBtn = document.createElement('button');
  applyBtn.textContent = 'apply'; applyBtn.style.cssText = 'background:transparent;border:1px solid var(--h-border);border-radius:999px;color:var(--h-ink-mute);font-family:var(--h-sans);font-size:12px;padding:4px 12px;cursor:pointer';
  applyBtn.onclick = async () => {
    const color = colorInp.value || null;
    const symbol = symInp.value.trim().slice(0, 4) || null;
    applyBtn.disabled = true;
    try {
      const r = await fetch(`/api/sub-agents/${sa.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ avatar_color: color, avatar_symbol: symbol }) });
      if (r.ok) { sa.avatar_color = color; sa.avatar_symbol = symbol; showToast('avatar saved'); onUpdate(sa); }
      else { const e = await r.json().catch(() => ({})); showToast(e.error || 'failed to save', { error: true }); }
    } catch { showToast('failed to save', { error: true }); }
    applyBtn.disabled = false;
  };

  const imgInp = document.createElement('input');
  imgInp.type = 'file'; imgInp.accept = 'image/*'; imgInp.style.display = 'none';
  imgInp.onchange = () => {
    const file = imgInp.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { alert('Image must be under 2 MB.'); return; }
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = async () => {
        const maxSize = 256; let w = img.width, h = img.height;
        if (w > maxSize || h > maxSize) { if (w > h) { h = Math.round(h * maxSize / w); w = maxSize; } else { w = Math.round(w * maxSize / h); h = maxSize; } }
        const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL(file.type === 'image/gif' ? 'image/png' : file.type);
        try {
          const res = await fetch(`/api/sub-agents/${sa.id}/avatar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data_url: dataUrl }) });
          if (!res.ok) throw new Error();
          const data = await res.json(); if (data.avatar_url) { sa.avatar_url = data.avatar_url; updatePreview(); onUpdate(sa); removeBtn.style.display = ''; showToast('image uploaded'); }
        } catch { showToast('upload failed', { error: true }); }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  };

  const uploadBtn = document.createElement('button');
  uploadBtn.textContent = 'upload image'; uploadBtn.style.cssText = 'background:transparent;border:1px solid var(--h-border);border-radius:999px;color:var(--h-ink-mute);font-family:var(--h-sans);font-size:12px;padding:4px 12px;cursor:pointer';
  uploadBtn.onclick = () => imgInp.click();

  const removeBtn = document.createElement('button');
  removeBtn.textContent = 'remove image'; removeBtn.style.cssText = 'display:' + (sa.avatar_url ? 'inline-block' : 'none') + ';background:transparent;border:1px solid var(--h-border);border-radius:999px;color:var(--h-red);font-family:var(--h-sans);font-size:12px;padding:4px 12px;cursor:pointer';
  removeBtn.onclick = async () => {
    removeBtn.disabled = true;
    try {
      const r = await fetch(`/api/sub-agents/${sa.id}/avatar`, { method: 'DELETE' });
      if (r.ok) { sa.avatar_url = null; updatePreview(); onUpdate(sa); removeBtn.style.display = 'none'; showToast('image removed'); }
      else showToast('failed to remove', { error: true });
    } catch { showToast('failed to remove', { error: true }); }
    removeBtn.disabled = false;
  };

  updatePreview();
  wrap.append(previewDisc, colorInp, symInp, applyBtn, uploadBtn, removeBtn, imgInp);
  return wrap;
}

// Build memory editor for an existing sub-agent.
function _saBuildMemoryEditor(sa) {
  const SA_MEM_BUDGET = 2200;
  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px';

  const loading = document.createElement('span');
  loading.style.cssText = 'font-size:12.5px;color:var(--h-ink-faint)'; loading.textContent = 'loading…';
  wrap.appendChild(loading);

  (async () => {
    try {
      const r = await fetch(`/api/sub-agents/${sa.id}/memory`);
      wrap.removeChild(loading);
      if (!r.ok) { const err = document.createElement('span'); err.style.cssText = 'font-size:12.5px;color:var(--h-ink-faint)'; err.textContent = 'failed to load'; wrap.appendChild(err); return; }
      const data = await r.json();
      const ta = document.createElement('textarea');
      ta.value = data.content || ''; ta.placeholder = 'Notes this sub-agent can update after tasks…'; ta.maxLength = SA_MEM_BUDGET;
      ta.style.cssText = 'width:100%;box-sizing:border-box;min-height:80px;resize:vertical;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.6;padding:8px 10px;border:1px solid var(--h-border);border-radius:8px;background:var(--h-surface);color:var(--h-ink);outline:none';
      const footer = document.createElement('div'); footer.style.cssText = 'display:flex;align-items:center;justify-content:space-between';
      const counter = document.createElement('span'); counter.style.cssText = 'font-size:11.5px;color:var(--h-ink-faint);font-variant-numeric:tabular-nums';
      const updateCounter = () => { const used = ta.value.length; const pct = used / SA_MEM_BUDGET; counter.textContent = `${used} / ${SA_MEM_BUDGET}`; counter.style.color = pct > .9 ? 'var(--h-red)' : pct > .75 ? 'var(--h-amber)' : 'var(--h-ink-faint)'; };
      updateCounter(); ta.addEventListener('input', updateCounter);
      const saveBtn = document.createElement('button'); saveBtn.textContent = 'save'; saveBtn.style.cssText = 'background:transparent;border:1px solid var(--h-border);border-radius:999px;color:var(--h-ink-mute);font-family:var(--h-sans);font-size:12px;padding:4px 14px;cursor:pointer';
      saveBtn.onclick = async () => {
        saveBtn.disabled = true;
        try {
          const r2 = await fetch(`/api/sub-agents/${sa.id}/memory`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: ta.value }) });
          if (r2.ok) showToast('memory saved'); else { const e = await r2.json().catch(() => ({})); showToast(e.error || 'failed to save', { error: true }); }
        } catch { showToast('failed to save', { error: true }); }
        saveBtn.disabled = false;
      };
      footer.append(counter, saveBtn); wrap.append(ta, footer);
    } catch { wrap.removeChild(loading); const err = document.createElement('span'); err.style.cssText = 'font-size:12.5px;color:var(--h-ink-faint)'; err.textContent = 'failed to load'; wrap.appendChild(err); }
  })();
  return wrap;
}

// Wax-seal mark. `badge` adds the corner notch that marks a sub-agent.
function saMakeSeal({ letter, color, avatarUrl, avatarSymbol, size = 26, badge = false, ink = '#fff' }) {
  const wrap = document.createElement('span');
  wrap.style.cssText = 'position:relative;display:inline-flex;flex:0 0 auto';
  let disc;
  if (avatarUrl) {
    disc = document.createElement('img');
    disc.src = avatarUrl;
    disc.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0;display:block;box-shadow:0 1px 2px rgba(0,0,0,.06)`;
  } else {
    disc = document.createElement('span');
    disc.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;background:${color};color:${ink};` +
      `display:inline-flex;align-items:center;justify-content:center;font-family:var(--h-serif);` +
      `font-size:${size * 0.5}px;font-style:italic;line-height:1;` +
      'box-shadow:inset 0 -1px 0 rgba(0,0,0,.16), 0 1px 2px rgba(0,0,0,.06)';
    disc.textContent = avatarSymbol || letter || '?';
  }
  wrap.appendChild(disc);
  if (badge) {
    const notch = document.createElement('span');
    const b = Math.max(7, size * 0.28);
    notch.style.cssText = `position:absolute;right:-1px;bottom:-1px;width:${b}px;height:${b}px;` +
      `border-radius:50%;background:var(--h-surface);border:1.5px solid ${color};box-sizing:border-box`;
    wrap.appendChild(notch);
  }
  return wrap;
}

// Tier chip — hairline pill with a 1/2/3-bar depth meter.
function saMakeTierChip(tier, dim = false) {
  const t = SA_TIERS_META.find(x => x.id === tier) || SA_TIERS_META[0];
  const chip = document.createElement('span');
  chip.title = t.note;
  chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;' +
    'padding:3px 9px 3px 7px;border-radius:999px;border:1px solid var(--h-hair-soft);' +
    'background:color-mix(in srgb, var(--h-bg) 34%, var(--h-surface));' +
    `font-family:var(--h-sans);font-size:11.5px;letter-spacing:.02em;color:var(--h-ink-${dim ? 'faint' : 'mute'})`;
  const meter = document.createElement('span');
  meter.style.cssText = 'display:inline-flex;align-items:flex-end;gap:1.5px;height:9px';
  for (let i = 0; i < 3; i++) {
    const bar = document.createElement('span');
    const on = i < t.bars;
    bar.style.cssText = `width:2px;height:${3 + i * 3}px;border-radius:1px;` +
      `background:${on ? 'currentColor' : 'var(--h-hairline)'};opacity:${on ? .85 : .5}`;
    meter.appendChild(bar);
  }
  chip.append(meter, document.createTextNode(t.id));
  return chip;
}

// Tier picker — 3 clickable cards. onPick(id) fires; keeps its own selection.
function saMakeTierPicker(current, onPick) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex;gap:8px';
  let selected = current || 'quick';
  const cards = {};
  function paint() {
    for (const t of SA_TIERS_META) {
      const on = t.id === selected;
      const c = cards[t.id];
      c.card.style.border = `1px solid ${on ? 'var(--h-ink)' : 'var(--h-hair-soft)'}`;
      c.card.style.background = on ? 'var(--h-surface-hi)' : 'transparent';
      c.name.style.color = on ? 'var(--h-ink)' : 'var(--h-ink-mute)';
    }
  }
  for (const t of SA_TIERS_META) {
    const card = document.createElement('div');
    card.style.cssText = 'flex:1;padding:9px 12px 10px;border-radius:10px;cursor:pointer;' +
      'display:flex;flex-direction:column;gap:3px';
    const name = document.createElement('span');
    name.style.cssText = 'font-family:var(--h-sans);font-size:13.5px';
    name.textContent = t.id;
    const note = document.createElement('span');
    note.style.cssText = 'font-family:var(--h-sans);font-size:11.5px;color:var(--h-ink-faint)';
    note.textContent = t.note;
    card.append(name, note);
    card.addEventListener('click', () => { selected = t.id; paint(); onPick(t.id); });
    cards[t.id] = { card, name };
    wrap.appendChild(card);
  }
  paint();
  return wrap;
}

// ConnField — lowercase label, control, optional hint underneath.
function saMakeField(labelText, controlEl, hintText) {
  const field = document.createElement('div');
  field.style.cssText = 'display:flex;flex-direction:column;gap:6px;min-width:0';
  const lbl = document.createElement('span');
  lbl.style.cssText = 'font-family:var(--h-sans);font-size:11.5px;color:var(--h-ink-mute);letter-spacing:.04em';
  lbl.textContent = labelText;
  field.append(lbl, controlEl);
  if (hintText) {
    const hint = document.createElement('span');
    hint.className = 's-sa-hint';
    hint.style.cssText = 'font-family:var(--h-sans);font-size:11.5px;color:var(--h-ink-faint);line-height:1.4';
    hint.textContent = hintText;
    field.appendChild(hint);
  }
  return field;
}

function sCancelDelete(id) {
  sRowStates.delete(id);
  if (agentsSelectedId === id) renderAgentDetail(id);
}

async function sCommitDelete(id) {
  const wasSelected = agentsSelectedId === id;
  settingsActors = settingsActors.filter(a => a.id !== id);
  sRowStates.delete(id);
  if (wasSelected) {
    agentsSelectedId = null;
    localStorage.removeItem('stoa-agents-selected');
    showAgentEmptyState();
  }
  renderAgentSidebar();
  let status = 0;
  let body = {};
  try {
    const r = await fetch(`/api/actors/${id}`, { method: 'DELETE' });
    status = r.status;
    if (status === 409) body = await r.json().catch(() => ({}));
  } catch {}
  if (status === 204 || status === 404) {
    const idx = allActors.findIndex(a => a.id === id);
    if (idx >= 0) allActors.splice(idx, 1);
    syncNewRoomBtn();
    return;
  }
  if (status === 409 && body.error && !body.error.includes('chat history')) showToast(body.error, { error: true, duration: 8000 });
  else if (status === 409) showToast('This agent has chat history or usage records, so it can’t be deleted. Its history is kept.', { error: true, duration: 8000 });
  else showToast('Failed to delete agent', { error: true });
  settingsActors = allActors.filter(a => a.type !== 'human' || a.id === humanActor?.id);
  renderAgentSidebar();
  if (wasSelected && settingsActors.some(a => a.id === id)) selectAgent(id);
}

// ── 2-panel agents page ──────────────────────────────────────────────────────
let agentsSelectedId = (() => {
  const v = localStorage.getItem('stoa-agents-selected');
  return v ? parseInt(v) : null;
})();

function renderAgentSidebar() {
  const list = document.getElementById('agent-list');
  const countLabel = document.getElementById('agents-count-label');
  if (!list) return;

  const agents = [...settingsActors.filter(a => a.type !== 'human')].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return b.id - a.id;
  });
  const query = (document.getElementById('agent-search-input')?.value || '').toLowerCase().trim();
  const filtered = query ? agents.filter(a => a.name.toLowerCase().includes(query)) : agents;

  if (countLabel) countLabel.textContent = `${agents.length} agent${agents.length !== 1 ? 's' : ''}`;

  list.innerHTML = '';

  const online = filtered.filter(a => a.online);
  const offline = filtered.filter(a => !a.online);

  function addGroup(label, items) {
    if (!items.length) return;
    const ghdr = document.createElement('div');
    ghdr.className = 'h-room-group-header';
    const gl = document.createElement('span'); gl.className = 'h-room-group-label'; gl.textContent = label;
    ghdr.appendChild(gl);
    list.appendChild(ghdr);
    for (const a of items) list.appendChild(makeAgentSidebarRow(a));
  }

  addGroup('online', online);
  addGroup('offline', offline);

  if (!filtered.length) {
    const em = document.createElement('div');
    em.style.cssText = 'padding:40px 20px;text-align:center;font-family:var(--h-serif);font-style:italic;font-size:14px;color:var(--h-ink-faint)';
    em.textContent = agents.length ? 'no agents match your search' : 'no agents connected';
    list.appendChild(em);
  }

  // Wire search (debounced to avoid N+1 per keystroke)
  const searchInp = document.getElementById('agent-search-input');
  if (searchInp && !searchInp._agentSearchWired) {
    searchInp._agentSearchWired = true;
    let _searchTimer = null;
    searchInp.addEventListener('input', () => {
      clearTimeout(_searchTimer);
      _searchTimer = setTimeout(() => renderAgentSidebar(), 200);
    });
    const clearBtn = document.getElementById('agent-search-clear');
    if (clearBtn) clearBtn.addEventListener('click', () => { searchInp.value = ''; renderAgentSidebar(); searchInp.focus(); });
  }

  if (sAddPanel?.open) return;
  if (agentsSelectedId && settingsActors.find(a => a.id === agentsSelectedId)) {
    renderAgentDetail(agentsSelectedId);
  } else {
    agentsSelectedId = null;
    showAgentEmptyState();
  }
}

function makeAgentSidebarRow(actor) {
  const color = actor.avatar_color || '#888';
  const row = document.createElement('div');
  row.className = 'h-room-row h-agent-row' + (actor.id === agentsSelectedId ? ' active' : '');
  row.dataset.actorId = actor.id;
  row.setAttribute('tabindex', '0');
  row.setAttribute('role', 'button');

  const avWrap = document.createElement('div');
  avWrap.style.flexShrink = '0';
  if (sIsAutoName(actor.name)) {
    const badge = document.createElement('span');
    badge.style.cssText = `width:28px;height:28px;border-radius:50%;border:1.5px dashed ${color};background:color-mix(in srgb,${color} 10%,var(--h-surface));color:${color};font-size:14px;display:inline-flex;align-items:center;justify-content:center;font-family:var(--h-serif);flex-shrink:0`;
    badge.textContent = actor.avatar_symbol || '◇';
    avWrap.appendChild(badge);
  } else {
    avWrap.appendChild(makeAvatar(actor.name, color, actor.avatar_url, 28, actor.id));
  }

  const mid = document.createElement('div');
  mid.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:2px';

  const nameRow = document.createElement('div');
  nameRow.style.cssText = 'display:flex;align-items:center;gap:6px';
  const dot = document.createElement('span');
  dot.id = `s-sidebar-dot-${actor.id}`;
  dot.className = actor.online ? 's-dot-on' : 's-dot-off';
  dot.style.flexShrink = '0';
  const nameSpan = document.createElement('span');
  nameSpan.className = 'h-room-title-text';
  nameSpan.textContent = actor.name;
  const harnessChip = document.createElement('span');
  harnessChip.style.cssText = 'font-family:var(--h-sans);font-size:11px;color:var(--h-ink-faint);padding:2px 6px;border-radius:6px;border:1px solid var(--h-hair-soft);flex-shrink:0';
  harnessChip.textContent = HARNESS_LABELS[actor.adapter] || actor.adapter || 'Claude CLI';
  nameRow.append(dot, nameSpan, harnessChip);

  const sub = document.createElement('div');
  sub.className = 'h-room-preview';
  const cachedCount = agentSubCountCache.get(actor.id);
  const base = actor.adapter || 'agent';
  sub.textContent = cachedCount > 0 ? `${base} · ${cachedCount} sub-agent${cachedCount > 1 ? 's' : ''}` : base;
  if (cachedCount === undefined) {
    fjson(`/api/actors/${actor.id}/sub-agents`).then(subs => {
      const cnt = subs.length;
      agentSubCountCache.set(actor.id, cnt);
      sub.textContent = cnt > 0 ? `${base} · ${cnt} sub-agent${cnt > 1 ? 's' : ''}` : base;
    }).catch(() => { agentSubCountCache.set(actor.id, 0); });
  }

  mid.append(nameRow, sub);

  const statusWord = document.createElement('div');
  statusWord.id = `s-sidebar-word-${actor.id}`;
  statusWord.className = 'h-room-time';
  statusWord.textContent = actor.online ? 'online' : '';

  row.append(avWrap, mid, statusWord);
  row.addEventListener('click', () => selectAgent(actor.id));
  row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectAgent(actor.id); } });

  return row;
}

function selectAgent(id) {
  agentsSelectedId = id;
  localStorage.setItem('stoa-agents-selected', String(id));
  document.querySelectorAll('#agent-list .h-agent-row').forEach(el => {
    el.classList.toggle('active', parseInt(el.dataset.actorId) === id);
  });
  if (window.innerWidth <= 680) document.body.classList.add('in-chat');
  renderAgentDetail(id);
}

function showAgentEmptyState() {
  const empty = document.getElementById('s-agent-empty-state');
  const detail = document.getElementById('s-agent-detail');
  const addPanel = document.getElementById('s-add-panel');
  if (empty) empty.style.display = '';
  if (detail) detail.style.display = 'none';
  if (addPanel && !sAddPanel?.open) addPanel.classList.remove('open');
}

function renderAgentDetail(id) {
  const actor = settingsActors.find(a => a.id === id);
  if (!actor) { showAgentEmptyState(); return; }

  const empty = document.getElementById('s-agent-empty-state');
  const detail = document.getElementById('s-agent-detail');
  const addPanel = document.getElementById('s-add-panel');
  if (empty) empty.style.display = 'none';
  if (addPanel && !sAddPanel?.open) addPanel.classList.remove('open');
  if (detail) detail.style.display = '';

  const headerEl = document.getElementById('s-agent-detail-header');
  if (headerEl) {
    headerEl.innerHTML = '';
    renderAgentDetailHeader(headerEl, actor);
  }

  const bodyEl = document.getElementById('s-agent-detail-body');
  if (!bodyEl) return;
  bodyEl.innerHTML = '';
  bodyEl.appendChild(buildEnvBanner(actor));
  bodyEl.appendChild(buildAgentSettingsCard(actor));
  bodyEl.appendChild(buildAgentSystemPromptSection(actor));
  bodyEl.appendChild(buildSubAgentsSection(actor));
  bodyEl.appendChild(buildAgentWorkdirsCard(actor));
  bodyEl.appendChild(buildAgentMemorySection(actor));
}

function renderAgentDetailHeader(container, actor) {
  const color = actor.avatar_color || '#888';

  const avWrap = document.createElement('div');
  avWrap.style.cssText = 'flex-shrink:0;position:relative;cursor:pointer';
  avWrap.title = 'Change avatar';
  if (sIsAutoName(actor.name)) {
    const badge = document.createElement('span');
    badge.style.cssText = `width:36px;height:36px;border-radius:50%;border:1.5px dashed ${color};background:color-mix(in srgb,${color} 10%,var(--h-surface));color:${color};font-size:18px;display:inline-flex;align-items:center;justify-content:center;font-family:var(--h-serif);flex-shrink:0`;
    badge.textContent = actor.avatar_symbol || '◇';
    avWrap.appendChild(badge);
  } else {
    avWrap.appendChild(makeAvatar(actor.name, color, actor.avatar_url, 36, actor.id));
  }
  const camOverlay = document.createElement('div');
  camOverlay.style.cssText = 'position:absolute;inset:0;border-radius:50%;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .15s;pointer-events:none';
  camOverlay.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="white" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="4" width="14" height="10" rx="2"/><circle cx="8" cy="9" r="2.5"/><path d="M5 4l1.5-2h3L11 4"/></svg>`;
  avWrap.appendChild(camOverlay);
  avWrap.addEventListener('mouseenter', () => camOverlay.style.opacity = '1');
  avWrap.addEventListener('mouseleave', () => camOverlay.style.opacity = '0');
  const avInput = document.createElement('input');
  avInput.type = 'file'; avInput.accept = 'image/*'; avInput.style.display = 'none'; avInput.name = 'actor-avatar-upload';
  avInput.addEventListener('change', () => { if (avInput.files[0]) sResizeAndUploadActorAvatar(actor.id, avInput.files[0], avWrap); });
  avWrap.appendChild(avInput);
  avWrap.addEventListener('click', () => avInput.click());

  const nameStat = document.createElement('div');
  nameStat.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px';

  const nameSpan = document.createElement('span');
  nameSpan.id = `s-detail-name-${actor.id}`;
  nameSpan.style.cssText = 'font-family:var(--h-serif);font-size:18px;color:var(--h-ink);cursor:pointer;display:inline-block';
  nameSpan.textContent = actor.name;
  nameSpan.title = 'Click to rename';
  nameSpan.addEventListener('click', () => {
    const inp = document.createElement('input');
    inp.className = 's-rename-input';
    inp.name = 'agent-rename';
    inp.style.fontSize = '18px';
    inp.value = actor.name;
    nameSpan.replaceWith(inp);
    inp.focus(); inp.select();
    const commit = async () => {
      const newName = inp.value.trim() || actor.name;
      inp.replaceWith(nameSpan);
      nameSpan.textContent = newName;
      if (newName === actor.name) return;
      const prevName = actor.name;
      actor.name = newName;
      try {
        const r = await fetch(`/api/actors/${actor.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newName }) });
        if (!r.ok) throw new Error();
        const ga = allActors.find(a => a.id === actor.id);
        if (ga) { if (actorByName[ga.name]) delete actorByName[ga.name]; ga.name = newName; actorByName[newName] = ga; }
        const sidebarName = document.querySelector(`#agent-list .h-agent-row[data-actor-id="${actor.id}"] .h-room-title-text`);
        if (sidebarName) sidebarName.textContent = newName;
      } catch {
        actor.name = prevName; nameSpan.textContent = prevName;
        showToast('Failed to rename', { error: true });
      }
    };
    inp.addEventListener('blur', () => setTimeout(commit, 150));
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      if (e.key === 'Escape') { inp.replaceWith(nameSpan); }
    });
  });

  const statWrap = document.createElement('div');
  statWrap.style.cssText = 'display:flex;align-items:center;gap:8px';
  const dot = document.createElement('span');
  dot.id = `s-dot-${actor.id}`;
  dot.className = actor.online ? 's-dot-on' : 's-dot-off';
  const word = document.createElement('span');
  word.id = `s-word-${actor.id}`;
  word.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:13px;color:var(--h-ink-faint)';
  word.textContent = actor.online ? 'online' : 'offline';
  statWrap.append(dot, word);

  const subInfo = document.createElement('div');
  subInfo.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:12.5px;color:var(--h-ink-faint)';
  const parts = [`actor #${actor.id}`, actor.adapter || 'agent'];
  if (actor.client_version) parts.push(`v${actor.client_version}`);
  parts.push('joined ' + sFormatJoined(actor.created_at));
  subInfo.textContent = parts.join(' · ');
  fjson(`/api/actors/${actor.id}/workdirs`).then(wds => {
    if (wds.length) subInfo.textContent += ` · ${wds.length} workdir${wds.length > 1 ? 's' : ''}`;
  }).catch(() => {});

  nameStat.append(nameSpan, statWrap, subInfo);

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;align-items:center;gap:4px;flex-shrink:0';

  const refreshBtn = document.createElement('button');
  refreshBtn.className = 's-icon-btn'; refreshBtn.title = actor.online ? S_RESCAN_TITLE : 'Offline';
  refreshBtn.disabled = !actor.online; refreshBtn.innerHTML = svgRefresh(16);
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true; refreshBtn.style.opacity = '0.4';
    try {
      const rr = await fetch(`/api/actors/${actor.id}/rescan`, { method: 'POST' });
      if (!rr.ok) throw new Error();
    } catch { showToast('Failed to rescan', { error: true }); }
    setTimeout(() => { refreshBtn.disabled = !actor.online; refreshBtn.style.opacity = ''; }, 1200);
  });

  const updBtn = document.createElement('button');
  updBtn.className = 's-icon-btn'; updBtn.title = actor.online ? 'Force update agent code' : 'Offline';
  updBtn.disabled = !actor.online; updBtn.innerHTML = svgUpdate(16);
  updBtn.addEventListener('click', async () => {
    updBtn.disabled = true; updBtn.style.opacity = '0.4';
    try { await fetch(`/api/actors/${actor.id}/force-update`, { method: 'POST' }); } catch {}
    setTimeout(() => { updBtn.disabled = !actor.online; updBtn.style.opacity = ''; }, 3000);
  });

  const delBtn = document.createElement('button');
  delBtn.className = 's-icon-btn'; delBtn.title = 'Remove agent'; delBtn.innerHTML = svgX(16);
  delBtn.style.color = 'var(--h-red)';
  delBtn.addEventListener('click', e => {
    e.stopPropagation();
    sRowStates.set(actor.id, { state: 'confirm-delete' });
    const pill = sMakeConfirmPill(actor);
    delBtn.replaceWith(pill);
  });

  actions.append(refreshBtn, updBtn, _makeRestartBtn(actor, 16), makeRepairHeaderBtn(actor, 16), delBtn);
  container.append(avWrap, nameStat, actions);
}

function buildAgentSettingsCard(actor) {
  const cfg = (() => { try { return JSON.parse(actor.adapter_config || '{}'); } catch { return {}; } })();
  let editOs = sDetectOS();
  let invalidateCmd = () => {};

  const card = document.createElement('div');
  card.className = 's-agents-card';

  const hdr = document.createElement('div');
  hdr.className = 's-agents-header';
  const hdrL = document.createElement('div'); hdrL.className = 's-agents-header-left';
  const hdrTitle = document.createElement('span');
  hdrTitle.style.cssText = 'font-family:var(--h-serif);font-size:16px;color:var(--h-ink);letter-spacing:.01em';
  hdrTitle.textContent = 'agent';
  hdrL.appendChild(hdrTitle);
  hdr.appendChild(hdrL);
  card.appendChild(hdr);

  const body = document.createElement('div');
  body.style.cssText = 'padding:18px 20px;display:flex;flex-direction:column;gap:18px';

  const hostRow = document.createElement('div');
  hostRow.className = 's-host-row';
  const hostLbl = document.createElement('span'); hostLbl.className = 's-host-label'; hostLbl.textContent = 'server';
  const hostVal = document.createElement('span'); hostVal.className = 's-host-value'; hostVal.textContent = sPublicUrl || location.origin;
  hostRow.append(hostLbl, hostVal);
  body.appendChild(hostRow);

  const mkFieldLbl = t => { const l = document.createElement('span'); l.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:12.5px;color:var(--h-ink-mute);letter-spacing:.04em'; l.textContent = t; return l; };
  const fieldRow = document.createElement('div'); fieldRow.className = 's-field-group-row';

  const beGrp = document.createElement('div'); beGrp.className = 's-field-group'; beGrp.style.minWidth = 'auto';
  const beSel = document.createElement('select');
  beSel.className = 's-name-input'; beSel.name = 'agent-harness'; beSel.style.cssText = 'width:auto;min-width:130px';
  _buildHarnessOptions(beSel, actor);
  let rebuildDefaultModelSel = null;
  beSel.addEventListener('change', async () => {
    const notice = document.getElementById(`s-harness-notice-${actor.id}`);
    try {
      const r = await fetch(`/api/actors/${actor.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adapter: beSel.value }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        showToast(data.error || 'Failed to change harness', { error: true });
        beSel.value = actor.adapter || 'claude';
        return;
      }
      actor.adapter = beSel.value;
      syncCpVisibility();
      const idx = settingsActors.findIndex(a => a.id === actor.id);
      if (idx >= 0) settingsActors[idx] = { ...settingsActors[idx], adapter: beSel.value };
      if (data.default_model_reset) {
        actor.default_model = null;
        const sIdx2 = settingsActors.findIndex(a => a.id === actor.id);
        if (sIdx2 >= 0) settingsActors[sIdx2] = { ...settingsActors[sIdx2], default_model: null };
        const aIdx2 = allActors.findIndex(a => a.id === actor.id);
        if (aIdx2 >= 0) allActors[aIdx2] = { ...allActors[aIdx2], default_model: null };
      }
      if (data.harness_default_model !== undefined) actor.harness_default_model = data.harness_default_model;
      if (data.effective_default_model !== undefined) actor.effective_default_model = data.effective_default_model;
      if (data.effective_default_source !== undefined) actor.effective_default_source = data.effective_default_source;
      if (typeof rebuildDefaultModelSel === 'function') rebuildDefaultModelSel();
      if (notice) {
        const fmt = m => m || 'default';
        const fallbackLines = [];
        const roomNames = await Promise.all((data.fallback_rooms || []).map(r => _getRoomName(r.room_id)));
        (data.fallback_rooms || []).forEach((r, i) => {
          fallbackLines.push(`${roomNames[i]}: ${fmt(r.old_model)} → ${fmt(r.new_model)}`);
        });
        (data.fallback_sub_agents || []).forEach(s => {
          fallbackLines.push(`sub-agent ${s.label || s.sub_agent_id}: ${fmt(s.old_model)} → ${fmt(s.new_model)}`);
        });
        if (fallbackLines.length) {
          notice.textContent = 'Model reset to default: ' + fallbackLines.join('; ');
          notice.style.display = '';
        } else { notice.style.display = 'none'; }
      }
      const toastParts = [`${actor.name} switched to ${HARNESS_LABELS[beSel.value] || beSel.value}`];
      if (data.fallback_agent_rooms?.length) {
        const firstRoom = data.fallback_agent_rooms[0];
        toastParts.push(`room model kept in ${data.fallback_agent_rooms.length} mixed room${data.fallback_agent_rooms.length > 1 ? 's' : ''} (${actor.name} uses ${firstRoom.agent_model || 'harness default'})`);
      }
      if (data.default_model_reset) {
        toastParts.push(`default model reset (${data.default_model_reset.old_model})`);
      }
      if (!data.fallback_agent_rooms?.length && !data.default_model_reset && !(data.fallback_rooms?.length)) {
        showToast('Harness updated');
      } else {
        showToast(toastParts.join('. '));
      }
    } catch { showToast('Failed to change harness', { error: true }); beSel.value = actor.adapter || 'claude'; }
  });
  const beHint = document.createElement('span');
  beHint.style.cssText = 'font-size:11px;color:var(--h-red);display:none';
  const _initHint = _harnessHint(actor);
  if (_initHint) { beHint.textContent = _initHint; beHint.style.display = ''; }
  const beCheckBtn = _makeCheckHarnessBtn(actor, beSel, beHint);
  const beSelRow = document.createElement('div');
  beSelRow.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap';
  beSelRow.append(beSel, beCheckBtn);
  const beNotice = document.createElement('span');
  beNotice.id = `s-harness-notice-${actor.id}`;
  beNotice.style.cssText = 'font-size:11.5px;color:var(--h-amber);margin-top:2px;display:none';
  beGrp.append(mkFieldLbl('harness'), beSelRow, beHint, beNotice);

  const cpGrp = document.createElement('div'); cpGrp.className = 's-field-group s-cp-group'; cpGrp.style.minWidth = 'auto';
  const cpSel = document.createElement('select');
  cpSel.className = 's-name-input'; cpSel.name = 'agent-claude-profile'; cpSel.style.cssText = 'width:auto;min-width:130px;cursor:pointer';
  cpSel.setAttribute('aria-label', 'Claude profile');
  const cpHint = document.createElement('span'); cpHint.className = 's-field-hint';
  const fillCpSel = () => {
    _cpFillSelect(cpSel, actor, actor.claude_profile || '', [['', 'default']]);
    cpHint.textContent = _cpHintText(actor, 'Changing the profile starts a new session.');
  };
  const syncCpVisibility = () => { cpGrp.style.display = (actor.adapter || 'claude') === 'claude' ? '' : 'none'; };
  fillCpSel();
  syncCpVisibility();
  cpSel.addEventListener('change', async () => {
    const val = cpSel.value || null;
    cpSel.disabled = true;
    try {
      const r = await fetch(`/api/actors/${actor.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claude_profile: val }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(data.error || 'Failed to change Claude profile', { error: true }); fillCpSel(); return; }
      const saved = data.claude_profile !== undefined ? data.claude_profile : val;
      actor.claude_profile = saved;
      _cpSyncActor(actor.id, { claude_profile: saved });
      _cpRelabelInherit(document.getElementById(`s-sa-form-${actor.id}`), actor);
      fillCpSel();
      showToast(`${actor.name} now uses Claude profile ${saved || 'default'}. Its next run starts a new session.`);
    } catch { showToast('Failed to change Claude profile', { error: true }); fillCpSel(); }
    finally { cpSel.disabled = false; }
  });
  cpGrp.append(mkFieldLbl('Claude profile'), cpSel, cpHint);

  const langGrp = document.createElement('div'); langGrp.className = 's-field-group'; langGrp.style.minWidth = 'auto';
  const langSel = document.createElement('select');
  langSel.className = 's-name-input'; langSel.name = 'agent-lang'; langSel.style.cssText = 'width:auto;min-width:130px;cursor:pointer';
  Object.entries(STOA_LANGS).forEach(([code, lbl]) => {
    const o = document.createElement('option'); o.value = code; o.textContent = lbl;
    if (code === (cfg.lang || 'en')) o.selected = true;
    langSel.appendChild(o);
  });
  langSel.addEventListener('change', () => invalidateCmd());
  langGrp.append(mkFieldLbl('language'), langSel);

  const nameGrp = document.createElement('div'); nameGrp.className = 's-field-group';
  const nameInp = document.createElement('input');
  nameInp.className = 's-name-input'; nameInp.type = 'text'; nameInp.name = 'agent-name'; nameInp.value = actor.name;
  nameInp.addEventListener('input', () => invalidateCmd());
  const nameHint = document.createElement('span'); nameHint.className = 's-field-hint'; nameHint.textContent = 'name shown in all rooms';
  nameGrp.append(mkFieldLbl('name'), nameInp, nameHint);

  fieldRow.append(beGrp, cpGrp, langGrp, nameGrp);
  body.appendChild(fieldRow);

  const cliGrp = document.createElement('div'); cliGrp.className = 's-field-group s-cli-group';
  cliGrp.append(mkFieldLbl('CLI versions'), _makeCliList(actor));
  body.appendChild(cliGrp);

  // ── Default model field ──────────────────────────────────────────────────
  const dmGrp = document.createElement('div'); dmGrp.className = 's-field-group'; dmGrp.style.minWidth = 'auto';
  const dmSel = document.createElement('select');
  dmSel.className = 's-name-input'; dmSel.name = 'agent-default-model';
  dmSel.style.cssText = 'width:auto;min-width:190px;cursor:pointer';

  rebuildDefaultModelSel = () => {
    const harness = actor.adapter || 'claude';
    const harnessDefault = actor.harness_default_model;
    dmSel.innerHTML = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = harnessDefault ? `follow harness default — ${harnessDefault}` : 'follow harness default';
    dmSel.appendChild(noneOpt);
    if (!harness || harness === 'claude') {
      const anthropicModels = withAgentListed(_saAnthropicModels(), actor, 'claude');
      for (const m of anthropicModels) _saAppendModelOpt(dmSel, m);
      if (actor.default_model && !anthropicModels.some(m => m.value === actor.default_model)) {
        const o = document.createElement('option'); o.value = actor.default_model; o.textContent = actor.default_model; dmSel.appendChild(o);
      }
    } else {
      const models = (_agentHarnessModels(actor.harness_status, harness) || getModelsForHarness(harness) || []);
      for (const m of models) _saAppendModelOpt(dmSel, m);
    }
    const valid = Array.from(dmSel.options).map(o => o.value);
    dmSel.value = valid.includes(actor.default_model) ? (actor.default_model || '') : '';
  };
  rebuildDefaultModelSel();

  dmSel.addEventListener('change', async () => {
    const val = dmSel.value || null;
    try {
      const r = await fetch(`/api/actors/${actor.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_model: val }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        showToast(data.error || 'Failed to save default model', { error: true });
        rebuildDefaultModelSel();
        return;
      }
      const saved = data.default_model !== undefined ? data.default_model : val;
      if (data.harness_default_model !== undefined) actor.harness_default_model = data.harness_default_model;
      if (data.effective_default_model !== undefined) actor.effective_default_model = data.effective_default_model;
      actor.default_model = saved;
      const sIdx = settingsActors.findIndex(a => a.id === actor.id);
      if (sIdx >= 0) settingsActors[sIdx] = { ...settingsActors[sIdx], default_model: saved };
      const aIdx = allActors.findIndex(a => a.id === actor.id);
      if (aIdx >= 0) allActors[aIdx] = { ...allActors[aIdx], default_model: saved };
      rebuildDefaultModelSel();
      if (typeof _refreshModelResolution === 'function') _refreshModelResolution();
    } catch { showToast('Failed to save default model', { error: true }); rebuildDefaultModelSel(); }
  });

  const dmHint = document.createElement('span'); dmHint.className = 's-field-hint';
  dmHint.textContent = "used when this agent's harness can't run the room model";
  dmGrp.append(mkFieldLbl('default model'), dmSel, dmHint);
  body.appendChild(dmGrp);

  const platGrp = document.createElement('div'); platGrp.className = 's-field-group'; platGrp.style.minWidth = 'auto';
  const osPills = document.createElement('div'); osPills.className = 's-os-pills'; osPills.id = `s-detail-pills-${actor.id}`;
  [['unix','Linux / macOS'],['ps','Windows · PS'],['cmd','Windows · CMD']].forEach(([id,lbl]) => {
    const p = document.createElement('button');
    p.type = 'button'; p.className = 's-os-pill' + (editOs === id ? ' active' : '');
    p.textContent = lbl; p.dataset.os = id;
    p.addEventListener('click', () => {
      editOs = id;
      document.querySelectorAll(`#s-detail-pills-${actor.id} .s-os-pill`).forEach(x => x.classList.toggle('active', x.dataset.os === id));
      installSlip.setOs(id);
    });
    osPills.appendChild(p);
  });
  platGrp.append(mkFieldLbl('platform'), osPills);
  body.appendChild(platGrp);

  const installSlip = sMakeInstallSlip('reinstall on the target machine',
    () => ({ name: nameInp.value.trim() || actor.name, lang: langSel.value }), editOs);
  body.appendChild(installSlip.el);
  invalidateCmd = () => installSlip.invalidate();

  const actionsRow = document.createElement('div');
  actionsRow.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;padding-top:4px';
  const saveBtn = document.createElement('button');
  saveBtn.className = 'h-btn-primary'; saveBtn.style.cssText = 'padding:7px 18px;font-size:13px';
  saveBtn.textContent = 'save';
  saveBtn.addEventListener('click', async () => {
    const newName = nameInp.value.trim();
    if (!newName) { showToast('Name cannot be empty', { error: true }); return; }
    try {
      const r = await fetch(`/api/actors/${actor.id}/config`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName, lang: langSel.value }),
      });
      if (!r.ok) throw new Error();
      const updated = await r.json();
      const idx = settingsActors.findIndex(a => a.id === actor.id);
      if (idx >= 0) settingsActors[idx] = { ...settingsActors[idx], ...updated };
      const allIdx = allActors.findIndex(a => a.id === actor.id);
      if (allIdx >= 0) allActors[allIdx] = { ...allActors[allIdx], ...updated };
      showToast('Saved');
      const sidebarName = document.querySelector(`#agent-list .h-agent-row[data-actor-id="${actor.id}"] .h-room-title-text`);
      if (sidebarName) sidebarName.textContent = newName;
      const detailName = document.getElementById(`s-detail-name-${actor.id}`);
      if (detailName) detailName.textContent = newName;
    } catch { showToast('Failed to save agent settings', { error: true }); }
  });
  actionsRow.appendChild(saveBtn);
  body.appendChild(actionsRow);
  card.appendChild(body);
  return card;
}

function buildSubAgentsSection(actor) {
  const saParentColor = actor.avatar_color || '#4f8f9c';
  const saShade = saSubShade(saParentColor);

  const saSection = document.createElement('section');
  saSection.style.cssText = 'border:1px solid var(--h-hairline);border-radius:12px;background:var(--h-surface);overflow:hidden';

  const saHeader = document.createElement('header');
  saHeader.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 16px;border-bottom:1px solid var(--h-hair-soft);background:color-mix(in srgb, var(--h-bg) 38%, var(--h-surface))';
  const saHeadL = document.createElement('div'); saHeadL.style.cssText = 'display:flex;align-items:baseline;gap:10px;min-width:0';
  const saTitle = document.createElement('span'); saTitle.style.cssText = 'font-family:var(--h-serif);font-size:16px;color:var(--h-ink)'; saTitle.textContent = 'sub-agents';
  const saHint = document.createElement('span'); saHint.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:13px;color:var(--h-ink-faint)'; saHint.textContent = `specialized workers ${actor.name} can spawn`;
  saHeadL.append(saTitle, saHint);
  const saAddBtn = document.createElement('button');
  saAddBtn.className = 's-sa-add-pill';
  saAddBtn.style.cssText = 'display:inline-flex;align-items:center;gap:5px;white-space:nowrap;flex:0 0 auto;font-family:var(--h-sans);font-size:12.5px;line-height:1;padding:6px 13px;border-radius:999px;border:1px solid var(--h-hairline);background:transparent;color:var(--h-ink-mute);cursor:pointer';
  saAddBtn.innerHTML = '<span style="font-size:14px;line-height:1">+</span> add sub-agent';
  saHeader.append(saHeadL, saAddBtn);
  saSection.appendChild(saHeader);

  const saForm = document.createElement('div'); saForm.id = `s-sa-form-${actor.id}`; saForm.style.display = 'none';
  saSection.appendChild(saForm);
  const saList = document.createElement('div'); saList.id = `s-sub-agents-${actor.id}`;
  saSection.appendChild(saList);

  function saShowForm(show) { saForm.style.display = show ? 'flex' : 'none'; saAddBtn.style.display = show ? 'none' : 'inline-flex'; }

  function saMakeFormFields(existing) {
    saForm.style.cssText = 'border-top:1px solid var(--h-hair-soft);background:color-mix(in srgb, var(--h-bg) 30%, var(--h-surface));padding:18px 20px 20px;display:flex;flex-direction:column;gap:16px';
    saForm.innerHTML = '';
    let selectedTier = existing?.tier || 'quick';
    const fh = document.createElement('div'); fh.style.cssText = 'display:flex;align-items:center;gap:12px';
    const fhTitle = document.createElement('span'); fhTitle.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:17px;color:var(--h-ink)'; fhTitle.textContent = existing ? `edit ${existing.label}` : 'define a sub-agent';
    const fhHint = document.createElement('span'); fhHint.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:13px;color:var(--h-ink-faint)'; fhHint.textContent = 'defined once — add it to any room afterwards';
    const fhSpacer = document.createElement('span'); fhSpacer.style.flex = '1';
    const fhClose = document.createElement('button'); fhClose.className = 's-icon-btn'; fhClose.title = 'Close'; fhClose.innerHTML = svgX(15); fhClose.addEventListener('click', () => saShowForm(false));
    fh.append(fhTitle, fhHint, fhSpacer, fhClose);
    const grid = document.createElement('div'); grid.className = 's-sa-form-grid';
    const labelInp = document.createElement('input'); labelInp.name = 'subagent-label'; labelInp.placeholder = 'probe'; labelInp.value = existing?.label || ''; labelInp.style.cssText = 'padding:8px 12px;border-radius:8px;height:36px;box-sizing:border-box;background:color-mix(in srgb, var(--h-bg) 30%, var(--h-surface));border:1px solid var(--h-hair-soft);font-family:ui-monospace,Menlo,monospace;font-size:13px;color:var(--h-ink);outline:none;width:100%';
    const labelField = saMakeField('label', labelInp, 'unique, used for @mention — cannot match an agent name');
    const labelErr = document.createElement('span'); labelErr.style.cssText = 'display:none;align-items:center;gap:6px;font-family:var(--h-sans);font-size:12px;color:' + SA_DANGER; labelField.appendChild(labelErr);
    const modelSel = document.createElement('select'); modelSel.name = 'subagent-model'; modelSel.style.cssText = 'padding:8px 12px;border-radius:8px;height:36px;box-sizing:border-box;background:var(--h-surface);border:1px solid var(--h-hair-soft);font-family:var(--h-sans);font-size:13px;color:var(--h-ink);outline:none;width:100%;cursor:pointer';
    const parentHarness = actor.adapter || 'claude';
    _saPopulateModelSel(modelSel, existing?.harness || parentHarness, actor, existing?.model || '', existing?.model_platform_id || null);
    const modelField = saMakeField('model override', modelSel, SA_MODEL_HINT);
    const modelHint = modelField.querySelector('.s-sa-hint');
    const syncModelHint = () => { modelHint.textContent = _saModelHintText(modelSel); };
    syncModelHint();
    modelSel.addEventListener('change', syncModelHint);
    grid.append(labelField, modelField);
    const tierField = saMakeField('tier', saMakeTierPicker(selectedTier, id => { selectedTier = id; }));
    const spInp = document.createElement('textarea'); spInp.name = 'subagent-system-prompt'; spInp.placeholder = 'You verify claims against the actual source before answering…'; spInp.value = existing?.system_prompt || ''; spInp.style.cssText = 'padding:11px 13px;border-radius:8px;min-height:96px;box-sizing:border-box;resize:vertical;background:var(--h-slip);border:1px solid var(--h-hairline);font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.6;color:var(--h-ink);outline:none;width:100%';
    const spField = saMakeField('system prompt', spInp, 'context injected on every trigger');
    const roleInp = _saMakeRoleInput(existing);
    const roleField = saMakeField('role', roleInp, 'optional — shown under the name in chat');
    const descInp = _saMakeDescInput(existing);
    const descField = saMakeField('description', descInp, 'why this sub-agent exists — shown in lists and to the parent agent');
    // Harness field
    let selectedHarness = existing?.harness || null;
    const harnSel = document.createElement('select'); harnSel.name = 'subagent-harness'; harnSel.style.cssText = 'padding:8px 12px;border-radius:8px;height:36px;box-sizing:border-box;background:var(--h-surface);border:1px solid var(--h-hair-soft);font-family:var(--h-sans);font-size:13px;color:var(--h-ink);outline:none;width:100%;cursor:pointer';
    const inheritOpt = document.createElement('option'); inheritOpt.value = ''; inheritOpt.textContent = `inherit from parent (${HARNESS_LABELS[parentHarness] || parentHarness})`; harnSel.appendChild(inheritOpt);
    const availH = actor.harnesses_available || [parentHarness];
    availH.forEach(h => { const o = document.createElement('option'); o.value = h; o.textContent = HARNESS_LABELS[h] || h; if (h === selectedHarness) o.selected = true; harnSel.appendChild(o); });
    if (!selectedHarness) inheritOpt.selected = true;
    harnSel.addEventListener('change', () => {
      selectedHarness = harnSel.value || null;
      const cur = _saSelectedModel(modelSel);
      _saPopulateModelSel(modelSel, selectedHarness || parentHarness, actor, cur.model || '', cur.platformId);
      syncModelHint();
    });
    const harnField = saMakeField('harness', harnSel, 'override parent harness for this worker');
    const cpSel = document.createElement('select'); cpSel.name = 'subagent-claude-profile'; cpSel.style.cssText = 'padding:8px 12px;border-radius:8px;height:36px;box-sizing:border-box;background:var(--h-surface);border:1px solid var(--h-hair-soft);font-family:var(--h-sans);font-size:13px;color:var(--h-ink);outline:none;width:100%;cursor:pointer';
    cpSel.setAttribute('aria-label', 'Claude profile');
    _cpFillSelect(cpSel, actor, existing?.claude_profile || '', [['', _cpInheritText(actor)], ['default', 'default']]);
    const cpField = saMakeField('Claude profile', cpSel, _cpHintText(actor, 'which Claude login this worker uses — changing it starts a new session.'));
    const cpVisible = () => (selectedHarness || parentHarness) === 'claude';
    const syncCpField = () => { cpField.style.display = cpVisible() ? 'flex' : 'none'; };
    syncCpField();
    harnSel.addEventListener('change', syncCpField);
    const btns = document.createElement('div'); btns.style.cssText = 'display:flex;align-items:center;gap:10px;padding-top:2px';
    const saveF = document.createElement('button'); saveF.style.cssText = 'background:var(--h-ink);color:var(--h-bg);border:none;padding:8px 20px;border-radius:999px;font-family:var(--h-sans);font-size:13px;cursor:pointer'; saveF.textContent = existing ? 'save' : 'create sub-agent';
    const cancelF = document.createElement('button'); cancelF.style.cssText = 'background:transparent;border:1px solid var(--h-hairline);color:var(--h-ink-mute);font-family:var(--h-sans);font-size:13px;padding:7px 16px;border-radius:999px;cursor:pointer'; cancelF.textContent = 'cancel'; cancelF.addEventListener('click', () => saShowForm(false));
    btns.append(saveF, cancelF);
    function clearErr() { labelErr.style.display = 'none'; labelInp.style.border = '1px solid var(--h-hair-soft)'; labelInp.style.boxShadow = 'none'; }
    function showErr(msg) { labelErr.textContent = msg; labelErr.style.display = 'inline-flex'; labelInp.style.border = '1px solid ' + SA_DANGER; labelInp.style.boxShadow = `0 0 0 3px color-mix(in srgb, ${SA_DANGER} 14%, transparent)`; }
    labelInp.addEventListener('input', clearErr);
    saveF.addEventListener('click', async () => {
      const label = labelInp.value.trim();
      if (!label) { showErr('label required'); labelInp.focus(); return; }
      saveF.disabled = true;
      try {
        const picked = _saSelectedModel(modelSel);
        const body = { label, tier: selectedTier, model: picked.model, model_platform_id: picked.platformId, system_prompt: spInp.value.trim() || null, role: roleInp.value.trim() || null, description: descInp.value.trim() || null, harness: selectedHarness };
        if (cpVisible()) body.claude_profile = cpSel.value || null;
        const r = existing
          ? await fetch(`/api/sub-agents/${existing.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
          : await fetch(`/api/actors/${actor.id}/sub-agents`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok) {
          const e = await r.json().catch(() => ({}));
          const route = saLabelErrorRoute(e, label, actor.name);
          if (route.inline) showErr(route.inline);
          else showToast(route.toast, { error: true });
          saveF.disabled = false; return;
        }
        saShowForm(false); saLoadListWithCache();
      } catch { showToast('Failed to save sub-agent', { error: true }); saveF.disabled = false; }
    });
    const appendItems2 = [fh, grid, tierField, roleField, descField, spField, harnField, cpField];
    if (existing) {
      appendItems2.push(saMakeField('avatar', _saBuildAvatarEditor(existing, saShade, upd => { existing.avatar_color = upd.avatar_color; existing.avatar_symbol = upd.avatar_symbol; existing.avatar_url = upd.avatar_url; }), 'color, symbol, or image'));
      appendItems2.push(saMakeField('memory', _saBuildMemoryEditor(existing), 'notes this sub-agent updates after tasks'));
      appendItems2.push(saMakeField('MCP', mcpBuildSubAgentSummary(existing, actor.id), 'room grants can still add or remove access inside a specific room'));
    }
    appendItems2.push(btns);
    saForm.append(...appendItems2);
    setTimeout(() => labelInp.focus(), 0);
    saShowForm(true);
  }

  saAddBtn.addEventListener('click', () => saMakeFormFields(null));

  async function saLoadListWithCache() {
    const r = await fetch(`/api/actors/${actor.id}/sub-agents`).catch(() => null);
    if (!r || !r.ok) return;
    const subs = await r.json();
    agentSubCountCache.set(actor.id, subs.length);
    saList.innerHTML = '';
    saHint.textContent = (subs.length ? `${subs.length} defined · ` : '') + `specialized workers ${actor.name} can spawn`;
    if (!subs.length) {
      const empty = document.createElement('div'); empty.style.cssText = 'padding:26px 22px;display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center';
      const et = document.createElement('span'); et.style.cssText = 'font-family:var(--h-serif);font-size:17px;color:var(--h-ink)'; et.textContent = 'no sub-agents yet';
      const ed = document.createElement('span'); ed.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:14px;color:var(--h-ink-mute);line-height:1.5;max-width:420px'; ed.textContent = `a sub-agent is a smaller worker ${actor.name} can hand a narrow job to — a quick file probe, a careful reviewer. define one here, then add it to any room.`;
      empty.append(et, ed); saList.appendChild(empty); return;
    }
    subs.forEach((sa, i) => {
      const last = i === subs.length - 1;
      const dim = !sa.enabled;
      const row = document.createElement('div');
      row.className = 's-sa-row';
      row.style.cssText = 'display:flex;align-items:center;gap:12px;padding:13px 16px;' + (last ? '' : 'border-bottom:1px solid var(--h-hair-soft);') + `opacity:${dim ? .62 : 1}`;
      row.appendChild(saMakeSeal({ letter: sa.label[0], color: sa.avatar_color || saShade, avatarUrl: sa.avatar_url || null, avatarSymbol: sa.avatar_symbol || null, size: 26, badge: true, ink: 'var(--sa-sub-ink)' }));
      const mid = document.createElement('div'); mid.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:4px';
      const line1 = document.createElement('div'); line1.style.cssText = 'display:flex;align-items:center;gap:9px;flex-wrap:wrap';
      const lbl = document.createElement('span'); lbl.style.cssText = 'font-family:ui-monospace,Menlo,monospace;font-size:14px;color:var(--h-ink)'; lbl.textContent = sa.label;
      line1.append(lbl, saMakeTierChip(sa.tier, dim));
      if (sa.model) { const mp = document.createElement('span'); mp.style.cssText = 'font-family:ui-monospace,Menlo,monospace;font-size:11.5px;color:var(--h-ink-faint);padding:2px 7px;border-radius:6px;background:color-mix(in srgb, var(--h-ink) 7%, var(--h-surface))'; mp.textContent = _saModelChipText(sa); line1.appendChild(mp); }
      if (sa.harness) { const hp = document.createElement('span'); hp.style.cssText = 'font-family:var(--h-sans);font-size:11px;color:var(--h-ink-faint);padding:2px 6px;border-radius:6px;border:1px solid var(--h-hair-soft)'; hp.textContent = HARNESS_LABELS[sa.harness] || sa.harness; line1.appendChild(hp); }
      if (sa.claude_profile && (sa.harness || actor.adapter || 'claude') === 'claude') { const cp = document.createElement('span'); cp.style.cssText = 'font-family:var(--h-sans);font-size:11px;color:var(--h-ink-faint);padding:2px 6px;border-radius:6px;border:1px solid var(--h-hair-soft)'; cp.textContent = 'profile ' + _cpLabel(sa.claude_profile, _cpNames(actor)); cp.title = 'Claude profile'; line1.appendChild(cp); }
      const roleChip = _saMakeRoleChip(sa); if (roleChip) line1.appendChild(roleChip);
      mid.append(line1); const descLine = _saMakeDescLine(sa); if (descLine) mid.appendChild(descLine); row.appendChild(mid);
      const tog = document.createElement('button'); tog.className = 's-notif-toggle' + (sa.enabled ? ' on' : ''); tog.title = sa.enabled ? 'Enabled — click to disable' : 'Disabled — click to enable'; tog.style.flex = '0 0 auto';
      tog.addEventListener('click', async () => { try { const rr = await fetch(`/api/sub-agents/${sa.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !sa.enabled }) }); if (rr.ok) saLoadListWithCache(); } catch { showToast('Failed to update', { error: true }); } });
      row.appendChild(tog);
      const acts = document.createElement('div'); acts.style.cssText = 'display:flex;gap:2px;margin-left:4px';
      const editB = document.createElement('button'); editB.className = 's-icon-btn'; editB.innerHTML = svgPencil(13); editB.title = 'Edit sub-agent'; editB.addEventListener('click', () => saMakeFormFields(sa));
      const delB = document.createElement('button'); delB.className = 's-icon-btn'; delB.innerHTML = svgX(13); delB.title = 'Delete sub-agent'; delB.style.color = SA_DANGER;
      delB.addEventListener('click', async () => { try { const rr = await fetch(`/api/sub-agents/${sa.id}`, { method: 'DELETE' }); if (rr.ok) saLoadListWithCache(); } catch { showToast('Failed to delete', { error: true }); } });
      acts.append(editB, delB); row.appendChild(acts); saList.appendChild(row);
    });
  }

  saLoadListWithCache();
  return saSection;
}

function buildAgentWorkdirsCard(actor) {
  const card = document.createElement('section');
  card.style.cssText = 'border:1px solid var(--h-hairline);border-radius:12px;background:var(--h-surface);overflow:hidden';

  const hdr = document.createElement('header');
  hdr.style.cssText = 'padding:13px 16px;border-bottom:1px solid var(--h-hair-soft);background:color-mix(in srgb, var(--h-bg) 38%, var(--h-surface));display:flex;align-items:baseline;gap:10px';
  const title = document.createElement('span'); title.style.cssText = 'font-family:var(--h-serif);font-size:16px;color:var(--h-ink)'; title.textContent = 'workdirs';
  const hint = document.createElement('span'); hint.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:13px;color:var(--h-ink-faint)'; hint.textContent = 'registered working directories';
  hdr.append(title, hint);
  card.appendChild(hdr);

  const body = document.createElement('div');
  body.style.cssText = 'padding:14px 18px;min-height:48px';
  const loading = document.createElement('span'); loading.style.cssText = 'font-size:12.5px;color:var(--h-ink-faint)'; loading.textContent = 'loading…';
  body.appendChild(loading);

  fjson(`/api/actors/${actor.id}/workdirs`).then(wds => {
    body.innerHTML = '';
    if (!wds.length) {
      const em = document.createElement('span'); em.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:13px;color:var(--h-ink-faint)'; em.textContent = 'no workdirs registered yet';
      body.appendChild(em); return;
    }
    const chips = document.createElement('div'); chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
    wds.forEach(wd => {
      const chip = document.createElement('span');
      chip.style.cssText = 'font-family:ui-monospace,Menlo,monospace;font-size:12.5px;color:var(--h-ink-mute);padding:4px 10px;border-radius:8px;background:var(--h-slip);border:1px solid var(--h-hairline)';
      chip.textContent = wd.path || wd;
      chips.appendChild(chip);
    });
    body.appendChild(chips);
  }).catch(() => { body.innerHTML = ''; const em = document.createElement('span'); em.style.cssText = 'font-size:12.5px;color:var(--h-ink-faint)'; em.textContent = 'failed to load'; body.appendChild(em); });

  card.appendChild(body);
  return card;
}

function buildAgentMemorySection(actor) {
  const memSection = document.createElement('section');
  memSection.style.cssText = 'border:1px solid var(--h-hair-soft);border-radius:12px;overflow:hidden';

  const memHdr = document.createElement('div'); memHdr.style.cssText = 'padding:14px 18px 10px;border-bottom:1px solid var(--h-hair-soft)';
  const memTitle = document.createElement('div'); memTitle.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:15px;color:var(--h-ink)'; memTitle.textContent = 'Memory';
  const memSubtitle = document.createElement('div'); memSubtitle.style.cssText = 'font-size:12px;color:var(--h-ink-faint);margin-top:3px'; memSubtitle.textContent = 'injected into every session this agent starts';
  memHdr.append(memTitle, memSubtitle);
  memSection.appendChild(memHdr);

  const MEM_FILES = [
    { file: 'MEMORY.md', budget: 2200, hint: 'facts about this agent — roles, preferences, recurring instructions' },
    { file: 'USER.md',   budget: 1375, hint: 'context about the user and how to work with them' },
  ];

  function makeMemFileCard(file, budget, hint, initial) {
    const card = document.createElement('div'); card.style.cssText = 'padding:14px 18px;border-bottom:1px solid var(--h-hair-soft)';
    const fileHdr = document.createElement('div'); fileHdr.style.cssText = 'display:flex;align-items:baseline;justify-content:space-between;margin-bottom:6px';
    const fileLbl = document.createElement('span'); fileLbl.style.cssText = 'font-family:ui-monospace,Menlo,monospace;font-size:13px;color:var(--h-ink)'; fileLbl.textContent = file;
    const fileHint = document.createElement('span'); fileHint.style.cssText = 'font-size:11.5px;color:var(--h-ink-faint)'; fileHint.textContent = hint;
    fileHdr.append(fileLbl, fileHint);
    const ta = document.createElement('textarea'); ta.name = 'agent-memory-' + file.replace('.', '-').toLowerCase(); ta.value = initial; ta.placeholder = `Write ${file} content here…`; ta.maxLength = budget; ta.style.cssText = 'width:100%;box-sizing:border-box;min-height:80px;resize:vertical;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.6;padding:8px 10px;border:1px solid var(--h-border);border-radius:8px;background:var(--h-surface);color:var(--h-ink);outline:none';
    const footer = document.createElement('div'); footer.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-top:6px';
    const counter = document.createElement('span'); counter.style.cssText = 'font-size:11.5px;color:var(--h-ink-faint);font-variant-numeric:tabular-nums';
    const updateCounter = () => { const used = ta.value.length; const pct = used / budget; counter.textContent = `${used} / ${budget}`; counter.style.color = pct > .9 ? 'var(--h-red)' : pct > .75 ? 'var(--h-amber)' : 'var(--h-ink-faint)'; };
    updateCounter(); ta.addEventListener('input', updateCounter);
    const saveBtn = document.createElement('button'); saveBtn.style.cssText = 'background:transparent;border:1px solid var(--h-border);border-radius:999px;color:var(--h-ink-mute);font-family:var(--h-sans);font-size:12px;padding:4px 14px;cursor:pointer'; saveBtn.textContent = 'save';
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        const r = await fetch(`/api/actors/${actor.id}/memory/${encodeURIComponent(file)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: ta.value }) });
        if (r.ok) showToast(`${file} saved`);
        else { const e = await r.json().catch(() => ({})); showToast(e.error || 'Failed to save', { error: true }); }
      } catch { showToast('Failed to save', { error: true }); }
      saveBtn.disabled = false;
    };
    footer.append(counter, saveBtn);
    card.append(fileHdr, ta, footer);
    return card;
  }

  const memLoading = document.createElement('div'); memLoading.style.cssText = 'padding:14px 18px;font-size:12.5px;color:var(--h-ink-mute)'; memLoading.textContent = 'loading…';
  memSection.appendChild(memLoading);

  (async () => {
    try {
      const r = await fetch(`/api/actors/${actor.id}/memory`);
      memSection.removeChild(memLoading);
      if (!r.ok) { const err = document.createElement('div'); err.style.cssText = 'padding:14px 18px;font-size:12.5px;color:var(--h-ink-mute)'; err.textContent = 'failed to load memory'; memSection.appendChild(err); return; }
      const data = await r.json();
      const byFile = {}; (data.files || []).forEach(f => { byFile[f.file] = f.content || ''; });
      MEM_FILES.forEach(({ file, budget, hint }) => { memSection.appendChild(makeMemFileCard(file, budget, hint, byFile[file] || '')); });
      const lastCard = memSection.lastElementChild;
      if (lastCard) lastCard.style.borderBottom = 'none';
    } catch { memSection.removeChild(memLoading); const err = document.createElement('div'); err.style.cssText = 'padding:14px 18px;font-size:12.5px;color:var(--h-ink-mute)'; err.textContent = 'failed to load memory'; memSection.appendChild(err); }
  })();

  return memSection;
}

function buildAgentSystemPromptSection(actor) {
  const section = document.createElement('section');
  section.style.cssText = 'border:1px solid var(--h-hair-soft);border-radius:12px;overflow:hidden';

  const hdr = document.createElement('div');
  hdr.style.cssText = 'padding:13px 16px;border-bottom:1px solid var(--h-hair-soft);background:color-mix(in srgb, var(--h-bg) 38%, var(--h-surface));display:flex;align-items:baseline;gap:10px';
  const title = document.createElement('span');
  title.style.cssText = 'font-family:var(--h-serif);font-size:16px;color:var(--h-ink)';
  title.textContent = 'System Prompt';
  const hint = document.createElement('span');
  hint.style.cssText = 'font-family:var(--h-serif);font-style:italic;font-size:13px;color:var(--h-ink-faint)';
  hint.textContent = 'identity and instructions injected into every session';
  hdr.append(title, hint);
  section.appendChild(hdr);

  const body = document.createElement('div');
  body.style.cssText = 'padding:14px 18px';
  const loading = document.createElement('div');
  loading.style.cssText = 'font-size:12.5px;color:var(--h-ink-faint)';
  loading.textContent = 'loading…';
  body.appendChild(loading);
  section.appendChild(body);

  (async () => {
    try {
      const r = await fetch(`/api/actors/${actor.id}/system-prompt`);
      body.removeChild(loading);
      let currentValue = '';
      if (r.ok) { const d = await r.json(); currentValue = d.system_prompt || ''; }

      const ta = document.createElement('textarea');
      ta.name = 'agent-system-prompt';
      ta.value = currentValue;
      ta.placeholder = 'You are a senior backend developer…';
      ta.maxLength = 65536;
      ta.style.cssText = 'width:100%;box-sizing:border-box;min-height:140px;resize:vertical;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.6;padding:10px 12px;border:1px solid var(--h-border);border-radius:8px;background:var(--h-surface);color:var(--h-ink);outline:none';

      const footer = document.createElement('div');
      footer.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-top:8px';
      const counter = document.createElement('span');
      counter.style.cssText = 'font-size:11.5px;color:var(--h-ink-faint);font-variant-numeric:tabular-nums';
      const updateCounter = () => {
        const used = ta.value.length; const pct = used / 65536;
        counter.textContent = `${used} / 65536`;
        counter.style.color = pct > .9 ? 'var(--h-red)' : pct > .75 ? 'var(--h-amber)' : 'var(--h-ink-faint)';
      };
      updateCounter(); ta.addEventListener('input', updateCounter);

      const saveBtn = document.createElement('button');
      saveBtn.style.cssText = 'background:transparent;border:1px solid var(--h-border);border-radius:999px;color:var(--h-ink-mute);font-family:var(--h-sans);font-size:12px;padding:4px 14px;cursor:pointer';
      saveBtn.textContent = 'save';
      saveBtn.onclick = async () => {
        saveBtn.disabled = true;
        try {
          const res = await fetch(`/api/actors/${actor.id}/system-prompt`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ system_prompt: ta.value.trim() || null }),
          });
          if (res.ok) showToast('System prompt saved');
          else { const e = await res.json().catch(() => ({})); showToast(e.error || 'Failed to save', { error: true }); }
        } catch { showToast('Failed to save', { error: true }); }
        saveBtn.disabled = false;
      };

      footer.append(counter, saveBtn);
      body.append(ta, footer);
    } catch {
      body.innerHTML = '';
      const err = document.createElement('div'); err.style.cssText = 'font-size:12.5px;color:var(--h-ink-faint)'; err.textContent = 'failed to load system prompt';
      body.appendChild(err);
    }
  })();

  return section;
}
