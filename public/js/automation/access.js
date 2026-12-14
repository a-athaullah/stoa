// ── Agent access per connector (task #55) ─────────────────────────────────────
// Owner grants an agent or a sub-agent read access to a connector (lib/connection-grants.js).
// A sub-agent is granted on its own row: checking its parent never covers it.
// Panels are built with DOM nodes only; autoRender() leaves an empty .auto-access-panel per card
// and autoAccessMountAll() fills it, so a grant change repaints one panel instead of the whole tab.

const autoAccess = {
  open: new Set(),        // connection ids whose panel is expanded
  grants: new Map(),      // connection id -> [{actor_id, actor_name, sub_agent_id, sub_agent_label, granted_at}]
  errors: new Map(),      // connection id -> message from the last failed toggle / load
  pending: new Map(),     // `${connId}:${actorId}:${subId|0}` -> wanted checked state while a request runs
  loadSeq: new Map(),     // connection id -> seq of the latest grants GET
  subs: new Map(),        // actor id -> [{id, label, enabled}]
  subsState: 'idle',      // 'idle' | 'loading' | 'ready' | 'error'
  subsSeq: 0,
};

function autoAccessKey(connId, actorId, subId) {
  return `${connId}:${actorId}:${subId || 0}`;
}

function autoAccessHasPending(connId) {
  for (const k of autoAccess.pending.keys()) if (k.startsWith(`${connId}:`)) return true;
  return false;
}

function autoAccessGranted(connId, actorId, subId) {
  return (autoAccess.grants.get(connId) || []).some(g => g.actor_id === actorId && (g.sub_agent_id || 0) === (subId || 0));
}

async function autoAccessRequest(url, opts) {
  const r = await fetch(url, opts);
  if (r.status === 401) { showLogin(); throw new Error('unauthorized'); }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error((data && typeof data.error === 'string' && data.error) || `${r.status} ${r.statusText}`);
  return data;
}

// Full reload of the tab (first open, WS reconnect, tab visible again): grants of every connector for
// the counts, and the sub-agent lists again since no global event announces a sub-agent change.
function autoAccessReload() {
  autoAccess.subsState = 'idle';
  autoAccess.subs.clear();
  const ids = new Set(autoState.connections.map(c => c.id));
  for (const id of new Set([...autoAccess.grants.keys(), ...autoAccess.open, ...autoAccess.loadSeq.keys()])) {
    if (!ids.has(id)) autoAccessForget(id);
  }
  for (const id of ids) autoAccessLoadGrants(id);
  if (autoAccess.open.size) autoAccessLoadSubs();
}

async function autoAccessLoadGrants(connId) {
  const seq = (autoAccess.loadSeq.get(connId) || 0) + 1;
  autoAccess.loadSeq.set(connId, seq);
  try {
    const grants = await autoAccessRequest(`/api/automations/connections/${connId}/grants`);
    if (autoAccess.loadSeq.get(connId) !== seq || autoAccessHasPending(connId)) return;
    autoAccess.grants.set(connId, Array.isArray(grants) ? grants : []);
    if (autoAccess.errors.get(connId)?.startsWith('Could not load')) autoAccess.errors.delete(connId);
  } catch (e) {
    if (autoAccess.loadSeq.get(connId) !== seq) return;
    autoAccess.errors.set(connId, `Could not load agent access: ${e.message}`);
  }
  autoAccessRefresh(connId);
}

async function autoAccessLoadSubs() {
  if (autoAccess.subsState === 'loading' || autoAccess.subsState === 'ready') return;
  const seq = ++autoAccess.subsSeq;
  autoAccess.subsState = 'loading';
  autoAccessRefreshOpen();
  const agents = allActors.filter(a => a.type === 'ai');
  const results = await Promise.all(agents.map(a =>
    autoAccessRequest(`/api/actors/${a.id}/sub-agents`).then(list => [a.id, list], () => null)));
  if (seq !== autoAccess.subsSeq) return;
  autoAccess.subs.clear();
  for (const r of results) if (r) autoAccess.subs.set(r[0], Array.isArray(r[1]) ? r[1] : []);
  autoAccess.subsState = results.every(Boolean) ? 'ready' : 'error';
  autoAccessRefreshOpen();
}

// Rows: every agent (by name), each followed by its sub-agents (by label). Agents or sub-agents only
// known from a grant (created after allActors loaded, or a list that failed) still get a row, so a
// grant is never invisible and can always be revoked.
function autoAccessRows(connId) {
  const grants = autoAccess.grants.get(connId) || [];
  const agents = new Map();
  for (const a of allActors) if (a.type === 'ai') agents.set(a.id, { id: a.id, name: a.name, subs: new Map() });
  for (const g of grants) if (!agents.has(g.actor_id)) agents.set(g.actor_id, { id: g.actor_id, name: g.actor_name, subs: new Map() });
  for (const [actorId, list] of autoAccess.subs) {
    const agent = agents.get(actorId);
    if (agent) for (const s of list) agent.subs.set(s.id, { id: s.id, label: s.label, enabled: s.enabled !== 0 && s.enabled !== false });
  }
  for (const g of grants) {
    if (g.sub_agent_id && !agents.get(g.actor_id).subs.has(g.sub_agent_id)) {
      agents.get(g.actor_id).subs.set(g.sub_agent_id, { id: g.sub_agent_id, label: g.sub_agent_label || `#${g.sub_agent_id}`, enabled: true });
    }
  }
  const byName = (x, y) => String(x).localeCompare(String(y), undefined, { sensitivity: 'base' });
  const rows = [];
  for (const a of [...agents.values()].sort((x, y) => byName(x.name, y.name) || x.id - y.id)) {
    rows.push({ actorId: a.id, subId: 0, name: a.name, parent: null, enabled: true });
    for (const s of [...a.subs.values()].sort((x, y) => byName(x.label, y.label) || x.id - y.id)) {
      rows.push({ actorId: a.id, subId: s.id, name: s.label, parent: a.name, enabled: s.enabled });
    }
  }
  return rows;
}

function autoAccessCountText(connId) {
  const grants = autoAccess.grants.get(connId);
  if (!grants) return '';
  return grants.length === 0 ? 'none' : grants.length === 1 ? '1 granted' : `${grants.length} granted`;
}

function autoAccessBuildRow(connId, row) {
  const key = autoAccessKey(connId, row.actorId, row.subId);
  const li = document.createElement('li');
  li.className = row.subId ? 'auto-access-row is-sub' : 'auto-access-row';

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = `auto-access-${key.replace(/:/g, '-')}`;
  input.className = 'auto-access-check';
  input.dataset.actorId = String(row.actorId);
  input.dataset.subId = String(row.subId);
  const pending = autoAccess.pending.has(key);
  input.checked = pending ? autoAccess.pending.get(key) : autoAccessGranted(connId, row.actorId, row.subId);
  input.disabled = pending;
  if (pending) li.setAttribute('aria-busy', 'true');

  const label = document.createElement('label');
  label.htmlFor = input.id;
  label.className = 'auto-access-name';
  label.textContent = row.name;
  if (row.subId) {
    const sr = document.createElement('span');
    sr.className = 'auto-access-sr';
    sr.textContent = `, sub-agent of ${row.parent}`;
    label.append(sr);
  }
  li.append(input, label);

  const metaText = row.subId ? (row.enabled ? 'sub-agent' : 'sub-agent · disabled') : '';
  if (metaText) {
    const meta = document.createElement('span');
    meta.className = 'auto-access-meta';
    meta.setAttribute('aria-hidden', 'true');
    meta.textContent = metaText;
    li.append(meta);
  }
  return li;
}

function autoAccessRenderPanel(panel, connId) {
  // A toggled checkbox is replaced (and disabled) while its request runs, which drops focus to <body>;
  // panel.dataset.focusId remembers it so keyboard users land back on the same row afterwards.
  const active = document.activeElement;
  const focusedId = panel.contains(active) ? active.id
    : (!active || active === document.body) ? panel.dataset.focusId || null : null;
  panel.replaceChildren();

  const note = document.createElement('p');
  note.className = 'auto-access-note';
  note.textContent = 'Checked agents can read this connector’s messages from any room. '
    + 'A sub-agent needs its own check: checking its agent does not include it. '
    + 'Agents in a room that an automation of this connector targets can still read it without a check.';
  panel.append(note);

  const err = document.createElement('p');
  err.className = 'auto-access-error';
  err.setAttribute('role', 'alert');
  err.textContent = autoAccess.errors.get(connId) || '';
  err.hidden = !err.textContent;
  panel.append(err);

  const grantsLoaded = autoAccess.grants.has(connId);
  const rows = grantsLoaded ? autoAccessRows(connId) : [];
  if (!grantsLoaded || (autoAccess.subsState === 'loading' && rows.length === 0)) {
    if (!err.textContent) {
      const loading = document.createElement('p');
      loading.className = 'auto-access-status';
      loading.textContent = 'Loading agents…';
      panel.append(loading);
    }
    return;
  }
  if (rows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'auto-access-status';
    empty.textContent = 'No agents yet.';
    panel.append(empty);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'auto-access-list';
  list.setAttribute('aria-label', 'Agents allowed to read this connector');
  for (const row of rows) list.append(autoAccessBuildRow(connId, row));
  panel.append(list);

  if (autoAccess.subsState === 'loading') {
    const loading = document.createElement('p');
    loading.className = 'auto-access-status';
    loading.textContent = 'Loading sub-agents…';
    panel.append(loading);
  } else if (autoAccess.subsState === 'error') {
    const warn = document.createElement('p');
    warn.className = 'auto-access-status';
    warn.textContent = 'Some sub-agents could not be loaded. Close and reopen this section to retry.';
    panel.append(warn);
  }

  if (focusedId) {
    const again = document.getElementById(focusedId);
    if (again && panel.contains(again) && !again.disabled) {
      again.focus();
      delete panel.dataset.focusId;
    }
  }
}

// Repaint one connector's count and (when expanded) its panel, without touching the rest of the tab.
function autoAccessRefresh(connId) {
  const card = document.querySelector(`#s-tab-automation .auto-card[data-conn-id="${connId}"]`);
  if (!card) return;
  const count = card.querySelector('.auto-access-count');
  if (count) count.textContent = autoAccessCountText(connId);
  const panel = card.querySelector('.auto-access-panel');
  if (panel && autoAccess.open.has(connId)) autoAccessRenderPanel(panel, connId);
}

function autoAccessRefreshOpen() {
  for (const id of autoAccess.open) autoAccessRefresh(id);
}

function autoAccessSetOpen(card, connId, open) {
  const btn = card.querySelector('.auto-access-toggle');
  const panel = card.querySelector('.auto-access-panel');
  if (!btn || !panel) return;
  if (open) autoAccess.open.add(connId); else autoAccess.open.delete(connId);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  panel.hidden = !open;
  if (!open) {
    panel.replaceChildren();
    if (autoAccess.subsState === 'error') autoAccess.subsState = 'idle';
    return;
  }
  if (!autoAccess.grants.has(connId)) autoAccessLoadGrants(connId);
  autoAccessLoadSubs();
  autoAccessRenderPanel(panel, connId);
}

async function autoAccessToggle(connId, input) {
  const actorId = Number(input.dataset.actorId);
  const subId = Number(input.dataset.subId) || 0;
  const key = autoAccessKey(connId, actorId, subId);
  if (autoAccess.pending.has(key)) return;
  const want = input.checked;
  const name = input.labels?.[0]?.firstChild?.textContent || 'this agent';
  const panel = input.closest('.auto-access-panel');
  if (panel && document.activeElement === input) panel.dataset.focusId = input.id;
  autoAccess.pending.set(key, want);
  autoAccess.errors.delete(connId);
  autoAccessRefresh(connId);
  try {
    const data = await autoAccessRequest(`/api/automations/connections/${connId}/grants`, {
      method: want ? 'POST' : 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(subId ? { actor_id: actorId, sub_agent_id: subId } : { actor_id: actorId }),
    });
    autoAccess.pending.delete(key);
    if (!autoAccessHasPending(connId) && Array.isArray(data?.grants)) {
      autoAccess.grants.set(connId, data.grants);
    } else {
      const rest = (autoAccess.grants.get(connId) || []).filter(g => !(g.actor_id === actorId && (g.sub_agent_id || 0) === subId));
      if (want) rest.push({ actor_id: actorId, actor_name: null, sub_agent_id: subId || null, sub_agent_label: null, granted_at: null });
      autoAccess.grants.set(connId, rest);
    }
  } catch (e) {
    autoAccess.pending.delete(key);
    autoAccess.errors.set(connId, `Could not ${want ? 'grant' : 'revoke'} access for ${name}: ${e.message}`);
  }
  autoAccessRefresh(connId);
}

// Called after every autoRender(): binds the toggles and fills the expanded panels.
function autoAccessMountAll(container) {
  container.querySelectorAll('.auto-card[data-conn-id]').forEach(card => {
    const connId = Number(card.dataset.connId);
    const btn = card.querySelector('.auto-access-toggle');
    const panel = card.querySelector('.auto-access-panel');
    if (!btn || !panel) return;
    btn.addEventListener('click', () => autoAccessSetOpen(card, connId, !autoAccess.open.has(connId)));
    panel.addEventListener('change', e => {
      if (e.target instanceof HTMLInputElement && e.target.classList.contains('auto-access-check')) autoAccessToggle(connId, e.target);
    });
    if (!autoAccess.grants.has(connId) && !autoAccess.loadSeq.has(connId)) autoAccessLoadGrants(connId);
    const count = card.querySelector('.auto-access-count');
    if (count) count.textContent = autoAccessCountText(connId);
    if (autoAccess.open.has(connId)) autoAccessRenderPanel(panel, connId);
  });
}

function autoAccessForget(connId) {
  autoAccess.open.delete(connId);
  autoAccess.grants.delete(connId);
  autoAccess.errors.delete(connId);
  autoAccess.loadSeq.delete(connId);
}

// WS connection_grants_changed (settings/init.js): another tab or panel changed this connector's grants.
function autoAccessHandleGrantsChanged(msg) {
  const connId = Number(msg.connection_id);
  if (!Number.isSafeInteger(connId) || !Array.isArray(msg.grants)) return;
  if (autoAccessHasPending(connId)) return;
  autoAccess.loadSeq.set(connId, (autoAccess.loadSeq.get(connId) || 0) + 1);
  autoAccess.grants.set(connId, msg.grants);
  autoAccessRefresh(connId);
}
