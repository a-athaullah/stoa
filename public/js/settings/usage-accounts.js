// Settings — usage › Accounts & Limits: which Claude / Codex account each machine is signed in to,
// plus plan limit windows. Data comes from GET /api/usage/accounts; agents report it, the server only stores it.
const UA_SUB_KEY = 'stoa-usage-sub';
const UA_HARNESSES = [
  { id: 'claude', label: 'Claude', login: 'claude login' },
  { id: 'codex', label: 'Codex', login: 'codex login' },
];
const UA_PLATFORMS = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
const UA_AUTH_METHODS = { 'claude.ai': 'Claude.ai sign-in', chatgpt: 'ChatGPT sign-in', api_key: 'API key', apikey: 'API key' };
const UA_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const UA_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let usageSub = (() => { try { return localStorage.getItem(UA_SUB_KEY) === 'accounts' ? 'accounts' : 'overview'; } catch { return 'overview'; } })();

const uaState = {
  data: null,
  loading: false,
  error: null,
  refreshingAll: false,
  allSeq: 0,
  allAcked: false,
  refreshing: new Set(),
  seq: 0,
  applied: 0,
  reloadTimer: null,
  pollTimer: null,
  tickTimer: null,
  addForms: new Map(),
  panelMsg: new Map(),
};

function uaEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

function uaIsVisible() {
  return settingsOpen && usageSub === 'accounts' && document.getElementById('s-tab-usage')?.style.display !== 'none';
}

// ── Sub-tabs ─────────────────────────────────────────────────────────────────
function usageApplySubtab() {
  document.querySelectorAll('.usage-subtab[data-usage-sub]').forEach(b => {
    const on = b.dataset.usageSub === usageSub;
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  });
  const overview = document.getElementById('usage-panel');
  const accounts = document.getElementById('usage-accounts-panel');
  if (overview) overview.hidden = usageSub !== 'overview';
  if (accounts) accounts.hidden = usageSub !== 'accounts';
}

function usageSetSub(sub) {
  if (sub !== 'overview' && sub !== 'accounts') return;
  usageSub = sub;
  try { localStorage.setItem(UA_SUB_KEY, sub); } catch {}
  sLoadUsageTab();
}

document.addEventListener('click', e => {
  const b = e.target.closest?.('.usage-subtab[data-usage-sub]');
  if (b) usageSetSub(b.dataset.usageSub);
});
document.addEventListener('keydown', e => {
  const b = e.target.closest?.('.usage-subtab[data-usage-sub]');
  if (!b || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
  e.preventDefault();
  const next = b.dataset.usageSub === 'overview' ? 'accounts' : 'overview';
  usageSetSub(next);
  document.querySelector(`.usage-subtab[data-usage-sub="${next}"]`)?.focus();
});

// ── Data ─────────────────────────────────────────────────────────────────────
async function uaFetch(method, body) {
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  const url = method === 'GET' ? '/api/usage/accounts' : '/api/usage/accounts/refresh';
  let r;
  try { r = await fetch(url, opts); } catch { return { ok: false, error: 'Network error' }; }
  if (r.status === 401) { showLogin(); return { ok: false, error: 'unauthorized' }; }
  let data = null;
  try { data = await r.json(); } catch {}
  if (!r.ok) return { ok: false, error: (data && data.error) || `${r.status} ${r.statusText}` };
  if (!data || !Array.isArray(data.machines)) return { ok: false, error: 'Unexpected response' };
  return { ok: true, data };
}

// Responses can land out of order (a live-update GET racing a refresh POST); only the newest wins.
function uaApply(seq, data) {
  if (seq < uaState.applied) return false;
  uaState.applied = seq;
  if (uaState.refreshingAll && seq > uaState.allSeq) uaState.allAcked = true;
  uaState.data = data;
  uaState.error = null;
  uaSchedulePoll();
  return true;
}

// A probe the server started on its own (agent connect, periodic) ends in harness_accounts_updated, but one
// that times out sends nothing; while any machine shows refreshing, re-read until it clears.
function uaSchedulePoll() {
  clearTimeout(uaState.pollTimer);
  uaState.pollTimer = null;
  if (!uaState.data.machines.some(m => m.refreshing === true)) return;
  uaState.pollTimer = setTimeout(() => { if (uaIsVisible()) uaLoad(); }, 5000);
}

async function uaLoad() {
  const seq = ++uaState.seq;
  uaState.loading = !uaState.data;
  if (uaState.loading) uaRender();
  const res = await uaFetch('GET');
  uaState.loading = false;
  if (res.ok) uaApply(seq, res.data);
  else if (seq >= uaState.applied) uaState.error = res.error;
  if (uaIsVisible()) uaRender();
}

async function uaRefresh(machineId) {
  if (uaState.refreshingAll || (machineId && uaState.refreshing.has(machineId))) return;
  if (machineId) uaState.refreshing.add(machineId);
  else {
    uaState.refreshingAll = true;
    uaState.allSeq = uaState.seq;
    uaState.allAcked = false;
  }
  uaRender();
  const res = await uaFetch('POST', machineId ? { machine_id: machineId } : {});
  if (machineId) uaState.refreshing.delete(machineId);
  else uaState.refreshingAll = false;
  if (res.ok) uaApply(++uaState.seq, res.data);
  else if (res.error !== 'unauthorized') showToast(`Couldn’t refresh: ${res.error}`, { error: true });
  if (uaIsVisible()) uaRender();
}

function uaRenderIfVisible() {
  if (uaIsVisible() && uaState.data) uaRender();
}

function uaScheduleReload() {
  clearTimeout(uaState.reloadTimer);
  uaState.reloadTimer = setTimeout(() => { if (uaIsVisible()) uaLoad(); }, 250);
}

// WS: a machine reported a fresh snapshot. Off-screen, the next open of the tab refetches anyway.
function uaHandleUpdated() {
  if (uaIsVisible()) uaScheduleReload();
}

function uaHandleActorStatus(actor) {
  if (!actor || !uaIsVisible() || !uaState.data) return;
  const known = uaState.data.machines.some(m => (m.agents || []).some(a => a.actor_id === actor.id));
  if (known) uaScheduleReload();
}

// ── Formatting ───────────────────────────────────────────────────────────────
function uaDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return isNaN(d) ? null : d;
}

function uaClock(d) { return _pad(d.getHours()) + ':' + _pad(d.getMinutes()); }

function uaSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function uaAgo(iso) {
  const d = uaDate(iso);
  if (!d) return 'never';
  const mins = Math.floor((Date.now() - d) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days} d ago`;
  return `${d.getDate()} ${UA_MONTHS[d.getMonth()]}`;
}

function uaFull(d) {
  return `${UA_DAYS[d.getDay()]} ${d.getDate()} ${UA_MONTHS[d.getMonth()]} ${d.getFullYear()} ${uaClock(d)}`;
}

function uaWhen(d) {
  const now = new Date();
  if (uaSameDay(d, now)) return uaClock(d);
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (uaSameDay(d, tomorrow)) return 'tomorrow ' + uaClock(d);
  return `${UA_DAYS[d.getDay()]} ${d.getDate()} ${UA_MONTHS[d.getMonth()]} ${uaClock(d)}`;
}

function uaResets(iso) {
  const d = uaDate(iso);
  if (!d) return 'Reset time unknown';
  const mins = Math.round((d - Date.now()) / 60000);
  if (mins <= 0) return `Reset at ${uaWhen(d)} · refresh for current`;
  const days = Math.floor(mins / 1440), hrs = Math.floor((mins % 1440) / 60), m = mins % 60;
  const span = days ? `${days}d ${hrs}h` : hrs ? `${hrs}h ${m}m` : `${m}m`;
  return `Resets in ${span} · ${uaWhen(d)}`;
}

function uaRetryNote(iso) {
  const d = uaDate(iso);
  return d && d > Date.now() ? `Usage endpoint rate-limited · next check after ${uaWhen(d)}` : '';
}

function uaRelText(kind, iso) {
  return kind === 'resets' ? uaResets(iso) : kind === 'retry' ? uaRetryNote(iso) : uaAgo(iso);
}

function uaPct(n) {
  const v = Math.max(0, Math.min(100, Number(n) || 0));
  return v < 10 && v % 1 ? v.toFixed(1) : String(Math.round(v));
}

// Tone follows the rounded figure on screen, so "70%" is never calm and "90%" never only amber.
function uaTone(n) {
  const pct = Number(uaPct(n));
  return pct >= 90 ? 'crit' : pct >= 70 ? 'warm' : 'calm';
}

const UA_TONE_RANK = { calm: 0, warm: 1, crit: 2 };
const UA_STATUS_TONE = { allowed_warning: 'warm', rejected: 'crit' };

// A window the limiter itself flags is at least as loud as the flag, whatever its percentage says.
function uaMeterTone(l, pct) {
  const base = uaTone(pct), flagged = UA_STATUS_TONE[l.status];
  return flagged && UA_TONE_RANK[flagged] > UA_TONE_RANK[base] ? flagged : base;
}

function uaPlan(plan) {
  const s = String(plan || '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function uaPlural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

// Relative labels re-render in place every 30s while the tab is open.
function uaRel(cls, kind, iso) {
  const el = uaEl('span', cls, uaRelText(kind, iso));
  el.dataset.uaRel = kind;
  el.dataset.uaTs = iso || '';
  return el;
}

function uaTick() {
  if (!uaIsVisible()) { clearInterval(uaState.tickTimer); uaState.tickTimer = null; return; }
  document.querySelectorAll('#usage-accounts-panel [data-ua-rel]').forEach(el => {
    const iso = el.dataset.uaTs || null;
    const prefix = el.dataset.uaPrefix || '';
    const text = uaRelText(el.dataset.uaRel, iso);
    el.textContent = text ? prefix + text : '';
    el.hidden = !text;
  });
}

// ── Derived views ────────────────────────────────────────────────────────────
function uaHarness(machine, id) {
  return machine.harnesses ? machine.harnesses[id] : null;
}

// Ranked by the meter's own tone first; a window the limiter rejected outranks every window it still allows, however full.
function uaTightest(machines) {
  let best = null;
  machines.forEach(m => {
    const panels = uaClaudeEntries(m).map(e => ({ acc: e.acc, label: e.name === 'default' ? 'Claude' : `Claude · ${e.name}` }));
    panels.push({ acc: uaHarness(m, 'codex'), label: 'Codex' });
    panels.forEach(({ acc, label: harness }) => {
      if (!acc || acc.limits_status !== 'ok' || !Array.isArray(acc.limits)) return;
      acc.limits.forEach(l => {
        const pct = Number(l.used_pct);
        if (!isFinite(pct)) return;
        const tone = uaMeterTone(l, pct), rank = UA_TONE_RANK[tone] + (l.status === 'rejected' ? 1 : 0);
        if (!best || rank > best.rank || (rank === best.rank && pct > best.pct)) {
          best = { pct, tone, rank, harness, label: l.label || l.key, resets_at: l.resets_at, host: m.hostname };
        }
      });
    });
  });
  return best;
}

// Claude logins of a machine: the default one (harnesses.claude) first, then named profiles.
function uaClaudeEntries(m) {
  const list = [{ name: 'default', acc: uaHarness(m, 'claude'), status: 'ok', configDir: '' }];
  (Array.isArray(m.claude_profiles) ? m.claude_profiles : []).slice(0, 10).forEach(p => {
    if (!p || typeof p.name !== 'string' || !p.name || p.name === 'default') return;
    list.push({ name: p.name, acc: p.claude && typeof p.claude === 'object' ? p.claude : null, status: p.status, configDir: typeof p.config_dir === 'string' ? p.config_dir : '' });
  });
  return list;
}

function uaLatestProbe(machines) {
  let latest = null;
  machines.forEach(m => {
    const d = uaDate(m.probed_at);
    if (d && (!latest || d > uaDate(latest))) latest = m.probed_at;
  });
  return latest;
}

function uaAccountsByEmail(machines, id) {
  const map = new Map();
  machines.forEach(m => {
    const acc = uaHarness(m, id);
    const email = acc && acc.logged_in !== false ? acc.account?.email : null;
    if (!email) return;
    const key = email.toLowerCase();
    if (!map.has(key)) map.set(key, { email, hosts: [] });
    map.get(key).hosts.push(m.hostname || m.machine_id);
  });
  return map;
}

// ── Render ───────────────────────────────────────────────────────────────────
function uaRender() {
  const host = document.getElementById('usage-accounts-panel');
  if (!host) return;
  const frag = document.createDocumentFragment();
  const d = uaState.data;
  if (!d) {
    if (uaState.error) frag.appendChild(uaRenderError());
    else frag.appendChild(uaEl('div', 'ua-muted', 'Loading accounts…'));
    host.replaceChildren(frag);
    return;
  }
  const act = document.activeElement;
  const keep = act && host.contains(act) && act.closest('.ua-add') ? act : null;
  const sel = keep && typeof keep.selectionStart === 'number' ? [keep.selectionStart, keep.selectionEnd] : null;
  const machines = [...d.machines].sort((a, b) =>
    (b.online ? 1 : 0) - (a.online ? 1 : 0) || String(a.hostname || '').localeCompare(String(b.hostname || '')));
  frag.appendChild(uaRenderHeader(d, machines));
  if (uaState.error) frag.appendChild(uaEl('p', 'ua-inline-error', `Couldn’t reload: ${uaState.error}. Showing the last result.`));
  if (!machines.length) {
    frag.appendChild(uaRenderEmpty());
  } else {
    const notice = uaRenderMismatch(d, machines);
    if (notice) frag.appendChild(notice);
    const list = uaEl('div', 'ua-machines');
    machines.forEach(m => list.appendChild(uaRenderMachine(m)));
    frag.appendChild(list);
  }
  host.replaceChildren(frag);
  if (keep && keep.isConnected) {
    keep.focus();
    if (sel) { try { keep.setSelectionRange(sel[0], sel[1]); } catch {} }
  }
  if (!uaState.tickTimer) uaState.tickTimer = setInterval(uaTick, 30000);
}

function uaRenderError() {
  const box = uaEl('div', 'ua-empty');
  box.appendChild(uaEl('div', 'ua-empty-title', 'Couldn’t load accounts'));
  box.appendChild(uaEl('p', 'ua-empty-body', uaState.error));
  const retry = uaEl('button', 'h-btn-secondary', 'Try again');
  retry.type = 'button';
  retry.addEventListener('click', () => { uaState.error = null; uaLoad(); });
  box.appendChild(retry);
  return box;
}

function uaRefreshIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ua-refresh-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'].forEach(d => {
    const n = document.createElementNS(NS, 'path');
    n.setAttribute('d', d);
    svg.appendChild(n);
  });
  return svg;
}

function uaRefreshButton(label, busy, disabled, onClick, ariaLabel) {
  const b = uaEl('button', 'ua-refresh');
  b.type = 'button';
  b.appendChild(uaRefreshIcon());
  if (label) b.appendChild(uaEl('span', 'ua-refresh-label', busy ? 'Checking…' : label));
  if (ariaLabel) b.setAttribute('aria-label', busy ? 'Checking…' : ariaLabel);
  b.classList.toggle('is-busy', busy);
  b.setAttribute('aria-busy', busy ? 'true' : 'false');
  b.disabled = busy || disabled;
  b.addEventListener('click', onClick);
  return b;
}

// Distinct signed-in emails of a harness over all machines. The server's `accounts` covers default logins only
// (it feeds the mismatch notice); for Claude the header also counts named profiles, each shown as its own card.
function uaAccountCount(d, machines, id) {
  const emails = new Set((Array.isArray(d.accounts?.[id]) ? d.accounts[id] : []).map(e => String(e).toLowerCase()));
  if (id === 'claude') {
    machines.forEach(m => (Array.isArray(m.claude_profiles) ? m.claude_profiles : []).forEach(p => {
      const email = p?.claude && p.claude.logged_in !== false ? p.claude.account?.email : null;
      if (email) emails.add(String(email).toLowerCase());
    }));
  }
  return emails.size;
}

function uaRenderHeader(d, machines) {
  const head = uaEl('header', 'ua-head');
  const text = uaEl('div', 'ua-head-text');
  const parts = [uaPlural(machines.length, 'machine', 'machines')];
  UA_HARNESSES.forEach(h => {
    const n = uaAccountCount(d, machines, h.id);
    if (n) parts.push(`${h.label}: ${uaPlural(n, 'account', 'accounts')}`);
  });
  text.appendChild(uaEl('h2', 'ua-title', machines.length ? parts.join(' · ') : 'No machines yet'));

  const tight = uaTightest(machines);
  if (tight) {
    const line = uaEl('p', 'ua-tightest');
    line.appendChild(uaEl('span', 'ua-tightest-kicker', 'Tightest limit'));
    const where = machines.length > 1 && tight.host ? ` on ${tight.host}` : '';
    const what = uaEl('span', 'ua-tightest-what', `${tight.harness} · ${tight.label}${where}`);
    line.appendChild(what);
    line.appendChild(uaEl('span', `ua-tightest-pct ua-tone-${tight.tone}`, uaPct(tight.pct) + '%'));
    const resets = uaRel('ua-tightest-reset', 'resets', tight.resets_at);
    line.appendChild(resets);
    text.appendChild(line);
  }
  head.appendChild(text);

  const side = uaEl('div', 'ua-head-side');
  const latest = uaLatestProbe(machines);
  if (latest) {
    const checked = uaRel('ua-checked', 'ago', latest);
    checked.dataset.uaPrefix = 'Last checked ';
    checked.textContent = 'Last checked ' + checked.textContent;
    side.appendChild(checked);
  }
  const anyOnline = machines.some(m => m.online);
  const btn = uaRefreshButton('Refresh all', uaState.refreshingAll, machines.length > 0 && !anyOnline, () => uaRefresh());
  if (machines.length && !anyOnline) btn.title = 'No agent is online to check';
  side.appendChild(btn);
  head.appendChild(side);
  return head;
}

function uaRenderEmpty() {
  const box = uaEl('div', 'ua-empty');
  box.appendChild(uaEl('div', 'ua-empty-title', 'No accounts reported yet'));
  box.appendChild(uaEl('p', 'ua-empty-body',
    'Each machine reports which Claude and Codex accounts it is signed in to, and how much of the plan limits is used, when one of its agents connects. Nothing here yet means no agent with an up-to-date Stoa client has checked in.'));
  return box;
}

function uaRenderMismatch(d, machines) {
  const flagged = UA_HARNESSES.filter(h => d.mismatch && d.mismatch[h.id]);
  if (!flagged.length) return null;
  const box = uaEl('section', 'ua-notice');
  box.setAttribute('role', 'note');
  box.appendChild(uaEl('div', 'ua-notice-title', 'Machines are signed in to different accounts'));
  box.appendChild(uaEl('p', 'ua-notice-body', 'Limits are tracked per account, so agents on these machines draw from separate quotas.'));
  flagged.forEach(h => {
    const group = uaEl('div', 'ua-notice-group');
    group.appendChild(uaEl('div', 'ua-notice-harness', h.label));
    const list = uaEl('ul', 'ua-notice-list');
    uaAccountsByEmail(machines, h.id).forEach(({ email, hosts }) => {
      const li = uaEl('li');
      li.appendChild(uaEl('span', 'ua-notice-email', email));
      li.appendChild(uaEl('span', 'ua-notice-hosts', hosts.join(', ')));
      list.appendChild(li);
    });
    group.appendChild(list);
    box.appendChild(group);
  });
  return box;
}

function uaRenderMachine(m) {
  // Refresh all marks every online machine until a list read after the POST arrives; from then on each card
  // follows the server, so machines that already answered drop back to "checked just now".
  const pendingAll = uaState.refreshingAll && !uaState.allAcked && m.online;
  const busy = m.refreshing === true || uaState.refreshing.has(m.machine_id) || pendingAll;
  const card = uaEl('article', 'ua-machine' + (m.online ? '' : ' is-offline') + (busy ? ' is-busy' : ''));
  card.dataset.machineId = m.machine_id;
  const host = m.hostname || 'Unknown machine';
  card.setAttribute('aria-label', host);

  const head = uaEl('header', 'ua-machine-head');
  const ident = uaEl('div', 'ua-machine-ident');
  ident.appendChild(uaEl('h3', 'ua-machine-name', host));
  const meta = uaEl('div', 'ua-machine-meta');
  const platform = UA_PLATFORMS[m.platform] || m.platform;
  if (platform) meta.appendChild(uaEl('span', 'ua-machine-platform', platform));
  const status = uaEl('span', 'ua-status' + (m.online ? ' is-online' : ''));
  status.appendChild(uaEl('span', 'ua-dot'));
  status.appendChild(uaEl('span', null, m.online ? 'Online' : 'Offline'));
  meta.appendChild(status);
  if (busy) {
    meta.appendChild(uaEl('span', 'ua-machine-checked', 'Checking…'));
  } else if (m.probed_at) {
    const checked = uaRel('ua-machine-checked', 'ago', m.probed_at);
    checked.dataset.uaPrefix = m.online ? 'checked ' : 'last report ';
    checked.textContent = checked.dataset.uaPrefix + checked.textContent;
    meta.appendChild(checked);
  }
  ident.appendChild(meta);
  head.appendChild(ident);
  const btn = uaRefreshButton(null, busy, !m.online, () => uaRefresh(m.machine_id), `Refresh ${host}`);
  btn.classList.add('ua-refresh--icon');
  btn.title = m.online ? `Check ${host} now` : 'No agent is online on this machine';
  head.appendChild(btn);
  card.appendChild(head);
  const profilesError = uaProfilesError(m);
  if (profilesError) card.appendChild(profilesError);

  const grid = uaEl('div', 'ua-harnesses');
  const entries = uaClaudeEntries(m);
  const showNames = entries.length > 1 || m.can_manage === true;
  entries.forEach(e => grid.appendChild(uaRenderHarness(UA_HARNESSES[0], e.acc, m.probed_at, {
    profile: showNames ? e.name : null, status: e.status, configDir: e.configDir, footer: panel => uaClaudeFooter(panel, m, e),
  })));
  grid.appendChild(uaRenderHarness(UA_HARNESSES[1], uaHarness(m, 'codex'), m.probed_at));
  card.appendChild(grid);
  const tools = uaProfileTools(m, entries);
  if (tools) card.appendChild(tools);

  const agents = Array.isArray(m.agents) ? m.agents : [];
  if (agents.length) card.appendChild(uaRenderAgents(agents));
  return card;
}

const UA_SOURCES = { session: 'From agent activity · ', ping: 'From a limits check · ' };
const UA_SOURCE_STALE_MS = 3600000;

// Limits checked before the snapshot itself = the server kept the last good numbers through a failed check.
// Limits seen in agent sessions or a ping carry their own observed_at instead, unrelated to probed_at.
function uaLimitsCarried(acc, probedAt) {
  const checked = uaDate(acc.limits_checked_at), probed = uaDate(probedAt);
  return !!(checked && probed && probed - checked > 60000);
}

function uaRenderHarness(h, acc, probedAt, opts = {}) {
  const panel = uaEl('section', 'ua-harness');
  panel.setAttribute('aria-label', opts.profile ? `${h.label} profile ${opts.profile}` : h.label);
  uaFillHarness(panel, h, acc, probedAt, opts);
  if (opts.footer) opts.footer(panel, acc);
  return panel;
}

const UA_PROFILE_STATUS = { missing: 'Profile folder not found', invalid: 'Profile folder can’t be used' };

function uaFillHarness(panel, h, acc, probedAt, opts) {
  const top = uaEl('div', 'ua-harness-top');
  top.appendChild(uaEl('span', 'ua-harness-name', h.label));
  if (opts.profile) {
    const chip = uaEl('span', 'ua-profile', opts.profile);
    if (opts.configDir) chip.title = opts.configDir;
    top.appendChild(chip);
  }
  if (acc && acc.installed !== false && acc.version) top.appendChild(uaEl('span', 'ua-harness-version', 'v' + String(acc.version).replace(/^v/, '')));
  const plan = acc && acc.logged_in ? uaPlan(acc.account?.plan) : '';
  if (plan) top.appendChild(uaEl('span', 'ua-plan', plan));
  panel.appendChild(top);

  if (UA_PROFILE_STATUS[opts.status]) {
    panel.classList.add('is-quiet');
    panel.appendChild(uaEl('p', 'ua-state', UA_PROFILE_STATUS[opts.status]));
    if (opts.configDir) panel.appendChild(uaEl('p', 'ua-hint ua-path', opts.configDir));
    return;
  }
  if (opts.profile && opts.profile !== 'default' && !acc) {
    panel.classList.add('is-quiet');
    panel.appendChild(uaEl('p', 'ua-state', 'Not signed in yet'));
    if (opts.configDir) panel.appendChild(uaEl('p', 'ua-hint ua-path', opts.configDir));
    return;
  }
  if (!acc || acc.installed === false) {
    panel.classList.add('is-quiet');
    panel.appendChild(uaEl('p', 'ua-state', 'Not installed'));
    return;
  }
  if (!acc.logged_in) {
    panel.classList.add('is-quiet');
    panel.appendChild(uaEl('p', 'ua-state', 'Not logged in'));
    if (!opts.footer) {
      const hint = uaEl('p', 'ua-hint');
      hint.appendChild(document.createTextNode('Run '));
      hint.appendChild(uaEl('code', null, h.login));
      hint.appendChild(document.createTextNode(' on this machine.'));
      panel.appendChild(hint);
    }
    return;
  }

  const a = acc.account || {};
  const who = uaEl('div', 'ua-account');
  who.appendChild(uaEl('div', 'ua-email', a.email || 'Signed in'));
  const sub = [a.org_name, UA_AUTH_METHODS[a.auth_method] || a.auth_method].filter(Boolean);
  if (sub.length) who.appendChild(uaEl('div', 'ua-account-sub', sub.join(' · ')));
  panel.appendChild(who);

  const limits = Array.isArray(acc.limits) ? acc.limits : [];
  const status = acc.limits_status;
  if (status === 'not_applicable') {
    panel.appendChild(uaEl('p', 'ua-state', 'API key login — no plan limits'));
  } else if (status === 'token_expired') {
    panel.appendChild(uaTokenExpiredNote(h));
  } else if (status === 'unavailable' && !acc.error && h.id === 'claude') {
    panel.appendChild(uaEl('p', 'ua-state', 'No limit data yet — appears after an agent on this machine runs a task, or press Refresh.'));
  } else if (status !== 'ok') {
    panel.appendChild(uaEl('p', 'ua-state', 'Limits unavailable'));
    if (acc.error && !uaRetryNote(acc.retry_at)) panel.appendChild(uaEl('p', 'ua-hint', acc.error));
  } else if (!limits.length) {
    panel.appendChild(uaEl('p', 'ua-state', 'No limit windows reported'));
  }
  const sourcePrefix = UA_SOURCES[acc.source];
  const observed = sourcePrefix ? uaDate(acc.observed_at) : null;
  const carried = status === 'ok' && !sourcePrefix && uaLimitsCarried(acc, probedAt);
  const stale = carried || !!(observed && Date.now() - observed > UA_SOURCE_STALE_MS);
  if (limits.length && status === 'ok') {
    const list = uaEl('div', 'ua-meters' + (stale ? ' is-stale' : ''));
    limits.forEach(l => list.appendChild(uaRenderMeter(l)));
    panel.appendChild(list);
  }
  if (status === 'ok' && acc.rate_limit_status === 'rejected') panel.appendChild(uaLimitReachedNote(limits));
  if (status === 'ok' && observed) {
    const seen = uaRel('ua-asof', 'ago', acc.observed_at);
    seen.dataset.uaPrefix = sourcePrefix;
    seen.textContent = sourcePrefix + seen.textContent;
    seen.title = uaFull(observed);
    panel.appendChild(seen);
  }
  if (carried) {
    const asOf = uaRel('ua-asof', 'ago', acc.limits_checked_at);
    asOf.dataset.uaPrefix = 'Last known values · as of ';
    asOf.textContent = asOf.dataset.uaPrefix + asOf.textContent;
    if (acc.error) asOf.title = acc.error;
    panel.appendChild(asOf);
  }
  const retry = uaRel('ua-asof', 'retry', acc.retry_at);
  if (retry.textContent) {
    if (acc.error) retry.title = acc.error;
    panel.appendChild(retry);
  }
  const extra = uaExtraUsage(acc.overage);
  if (extra) panel.appendChild(extra);
  const balance = acc.credits && acc.credits.enabled ? acc.credits.balance : null;
  if (balance !== null && balance !== undefined && balance !== '') {
    const credits = uaEl('div', 'ua-credits');
    credits.appendChild(uaEl('span', 'ua-credits-label', 'Credits'));
    credits.appendChild(uaEl('span', 'ua-credits-value', String(balance)));
    panel.appendChild(credits);
  }
}

// Only Codex reports token_expired; Claude limits come from agent sessions, which refresh their own login.
function uaTokenExpiredNote(h) {
  const note = uaEl('p', 'ua-hint ua-hint--warn', 'Token expired — run ');
  note.appendChild(uaEl('code', null, h.login));
  note.appendChild(document.createTextNode(' on that machine.'));
  return note;
}

// Blocked until the last rejected window resets; without a rejected window the time is unknown.
function uaLimitReachedNote(limits) {
  let until = null;
  limits.forEach(l => {
    const d = l.status === 'rejected' ? uaDate(l.resets_at) : null;
    if (d && (!until || d > until)) until = d;
  });
  const note = uaEl('p', 'ua-hint ua-hint--warn', until ? `Limit reached · resets ${uaWhen(until)}` : 'Limit reached');
  if (until) note.title = uaFull(until);
  return note;
}

function uaExtraUsage(o) {
  if (!o) return null;
  let text = null;
  if (o.is_using === true) text = 'Extra usage in use';
  else if (o.status === 'rejected' || o.disabled_reason) text = 'Extra usage off';
  if (!text) return null;
  const el = uaEl('p', 'ua-extra', text);
  if (o.disabled_reason) el.title = String(o.disabled_reason).replace(/_/g, ' ');
  return el;
}

function uaRenderMeter(l) {
  const pct = Math.max(0, Math.min(100, Number(l.used_pct) || 0));
  const label = l.label || l.key || 'Limit';
  const row = uaEl('div', `ua-meter ua-tone-${uaMeterTone(l, pct)}`);
  const line = uaEl('div', 'ua-meter-line');
  const labelEl = uaEl('span', 'ua-meter-label', label);
  labelEl.title = label;
  line.appendChild(labelEl);
  line.appendChild(uaEl('span', 'ua-meter-pct', uaPct(pct) + '%'));
  row.appendChild(line);
  const track = uaEl('div', 'ua-meter-track');
  track.setAttribute('role', 'meter');
  track.setAttribute('aria-label', `${label} used`);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(Math.round(pct)));
  const fill = uaEl('div', 'ua-meter-fill');
  fill.style.width = pct + '%';
  track.appendChild(fill);
  row.appendChild(track);
  row.appendChild(uaRel('ua-meter-reset', 'resets', l.resets_at));
  return row;
}

function uaRenderAgents(agents) {
  const wrap = uaEl('div', 'ua-agents');
  const cap = uaEl('div', 'ua-agents-cap');
  cap.appendChild(uaEl('span', null, 'Agents on this machine'));
  cap.appendChild(uaEl('span', 'ua-agents-cols', 'tokens 7d · turns 7d'));
  wrap.appendChild(cap);
  const list = uaEl('ul', 'ua-agent-list');
  [...agents].sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || (b.tokens_7d || 0) - (a.tokens_7d || 0)).forEach(a => {
    const li = uaEl('li', 'ua-agent' + (a.online ? ' is-online' : ''));
    const av = makeAvatar(a.name, a.avatar_color, a.avatar_url, 20);
    if (!a.avatar_url && a.avatar_symbol) av.textContent = a.avatar_symbol;
    av.classList.add('ua-agent-avatar');
    li.appendChild(av);
    const name = uaEl('span', 'ua-agent-name', a.name || 'Agent');
    name.title = a.name || 'Agent';
    li.appendChild(name);
    const dot = uaEl('span', 'ua-dot');
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', a.online ? 'online' : 'offline');
    li.appendChild(dot);
    li.appendChild(uaEl('span', 'ua-agent-num', _usageFmt(a.tokens_7d || 0)));
    li.appendChild(uaEl('span', 'ua-agent-num ua-agent-turns', _usageFmt(a.turns_7d || 0)));
    list.appendChild(li);
  });
  wrap.appendChild(list);
  return wrap;
}

// ── Claude profiles: sign in / out, add, remove ─────────────────────────────
function uaManageReason(m) {
  if (!m.online) return 'No agent is online on this machine.';
  return (typeof m.manage_reason === 'string' && m.manage_reason) || 'Update the agent on this machine to manage Claude profiles.';
}

function uaProfilesError(m) {
  const raw = typeof m.claude_profiles_error === 'string' ? m.claude_profiles_error.trim() : '';
  if (!raw) return null;
  const el = uaEl('p', 'ua-profiles-error', `Claude profiles on this machine could not be read: ${raw.slice(0, 200)}. Only the default profile is shown.`);
  el.setAttribute('role', 'alert');
  return el;
}

function uaPanelKey(m, name) { return `${m.machine_id}\u0000${name}`; }

function uaSetPanelMsg(m, name, text) {
  const key = uaPanelKey(m, name);
  if (text) uaState.panelMsg.set(key, text);
  else uaState.panelMsg.delete(key);
  uaRenderIfVisible();
}

function uaUsedByText(list) {
  const labels = (Array.isArray(list) ? list : []).map(u => u && typeof u.label === 'string' ? u.label : '').filter(Boolean);
  return labels.length ? 'Used by ' + labels.join(', ') : 'Not used by any agent';
}

function uaActButton(label, onClick, { disabled = false, reason = '', ghost = '' } = {}) {
  const b = uaEl('button', 'ua-act', label);
  b.type = 'button';
  if (ghost) b.dataset.ghost = ghost;
  b.disabled = disabled;
  if (disabled && reason) b.title = reason;
  b.addEventListener('click', onClick);
  return b;
}

// Destructive actions confirm on a second click; both labels sit in hidden ghosts so the width never shifts.
function uaConfirmButton(label, confirmLabel, onConfirm, opts = {}) {
  let armed = false, timer = null;
  const disarm = () => { armed = false; b.textContent = label; b.classList.remove('is-armed'); clearTimeout(timer); };
  const b = uaActButton(label, async () => {
    if (!armed) {
      armed = true; b.textContent = confirmLabel; b.classList.add('is-armed');
      timer = setTimeout(disarm, 4000);
      return;
    }
    clearTimeout(timer);
    b.disabled = true;
    try { await onConfirm(); } finally { if (b.isConnected) { b.disabled = false; disarm(); } }
  }, { ...opts, ghost: label });
  b.dataset.ghost2 = confirmLabel;
  b.classList.add('ua-act--danger');
  b.addEventListener('blur', () => { if (armed && !b.disabled) disarm(); });
  return b;
}

function uaClaudeFooter(panel, m, e) {
  const named = e.name !== 'default';
  const acc = e.acc;
  if (!named && (!acc || acc.installed === false)) return;
  const usedBy = m.claude_used_by && typeof m.claude_used_by === 'object' ? m.claude_used_by[e.name] : undefined;
  if (Array.isArray(usedBy)) panel.appendChild(uaEl('p', 'ua-used-by', uaUsedByText(usedBy)));
  const msg = uaState.panelMsg.get(uaPanelKey(m, e.name));
  if (msg) {
    const note = uaEl('p', 'ua-hint ua-hint--warn', msg);
    note.setAttribute('role', 'alert');
    panel.appendChild(note);
  }
  const canAct = named ? m.can_manage === true && m.online : !!m.online;
  const reason = canAct ? '' : uaManageReason(m);
  const target = { machine_id: m.machine_id, profile: e.name, hostname: m.hostname || '' };
  const row = uaEl('div', 'ua-actions');
  const active = typeof clActiveFor === 'function' ? clActiveFor(m.machine_id, e.name) : null;
  const broken = !!UA_PROFILE_STATUS[e.status];
  if (active) {
    row.appendChild(uaActButton('Continue sign-in', () => clOpenLogin(active.id)));
  } else if (!broken) {
    const signedIn = !!(acc && acc.logged_in);
    row.appendChild(uaActButton(signedIn ? 'Sign in again' : 'Sign in', () => {
      uaSetPanelMsg(m, e.name, null);
      clStartLogin(target);
    }, { disabled: !canAct, reason }));
    if (signedIn) {
      row.appendChild(uaConfirmButton('Sign out', 'Confirm sign out', async () => {
        const res = await clLogout(m.machine_id, e.name);
        if (res.ok) { uaSetPanelMsg(m, e.name, null); showToast(`Signed out of Claude profile ${e.name} on ${m.hostname || 'this machine'}`); }
        else uaSetPanelMsg(m, e.name, `Couldn’t sign out: ${res.error}`);
      }, { disabled: !canAct, reason }));
    }
  }
  if (named) {
    row.appendChild(uaConfirmButton('Remove profile', 'Confirm remove', () => uaRemoveProfile(m, e.name), { disabled: !canAct, reason }));
  }
  if (row.children.length) panel.appendChild(row);
}

async function uaRemoveProfile(m, name) {
  const res = await clRequest('DELETE', '/api/claude-profiles', { machine_id: m.machine_id, name });
  if (res.ok) {
    uaSetPanelMsg(m, name, null);
    showToast(`Removed Claude profile ${name}. Its folder and login stay on ${m.hostname || 'the machine'}.`);
    uaLoad();
    return;
  }
  if (res.status === 409 && Array.isArray(res.data?.used_by) && res.data.used_by.length) {
    const where = res.data.used_by.some(u => u && u.room_id != null) ? ' For a room, change it in that room’s Agents panel.' : '';
    uaSetPanelMsg(m, name, `${uaUsedByText(res.data.used_by)}. Pick another Claude profile for them first.${where}`);
    return;
  }
  uaSetPanelMsg(m, name, `Couldn’t remove: ${res.error}`);
}

function uaProfileTools(m, entries) {
  const def = entries[0].acc;
  if ((!def || def.installed === false) && entries.length < 2) return null;
  const wrap = uaEl('div', 'ua-profile-tools');
  const registryBroken = typeof m.claude_profiles_error === 'string' && !!m.claude_profiles_error.trim();
  const canAdd = m.can_manage === true && m.online && entries.length < 11 && !registryBroken;
  const form = uaState.addForms.get(m.machine_id);
  if (form) {
    wrap.appendChild(form.el);
    form.sync(canAdd);
    return wrap;
  }
  const reason = entries.length >= 11 ? 'A machine can have up to 10 Claude profiles.'
    : registryBroken ? 'Fix the Claude profiles file on this machine before adding a profile.'
    : (canAdd ? '' : uaManageReason(m));
  const add = uaActButton('Add Claude profile', () => uaOpenAddForm(m), { disabled: !canAdd, reason });
  add.classList.add('ua-act--add');
  wrap.appendChild(add);
  if (!canAdd && reason) wrap.appendChild(uaEl('span', 'ua-manage-note', reason));
  return wrap;
}

function uaOpenAddForm(m) {
  const machineId = m.machine_id;
  const hostname = m.hostname || '';
  const el = uaEl('form', 'ua-add');
  el.noValidate = true;
  el.setAttribute('aria-label', `New Claude profile on ${hostname || 'this machine'}`);
  el.appendChild(uaEl('div', 'ua-add-title', 'New Claude profile'));
  el.appendChild(uaEl('p', 'ua-add-note', 'A profile is a separate Claude login with its own settings, CLAUDE.md, skills and MCP servers. Nothing is copied from the default profile.'));
  const uid = machineId.replace(/[^a-z0-9]/gi, '').slice(0, 16) || 'm';
  const field = (label, input, hint) => {
    const f = uaEl('div', 'ua-add-field');
    const l = uaEl('label', 'ua-add-label', label);
    l.htmlFor = input.id;
    f.append(l, input);
    if (hint) { const h = uaEl('span', 'ua-add-hint', hint); h.id = input.id + '-hint'; input.setAttribute('aria-describedby', h.id); f.appendChild(h); }
    return f;
  };
  const name = uaEl('input', 'ua-add-input');
  name.id = `ua-add-name-${uid}`; name.name = 'claude-profile-name'; name.type = 'text';
  name.maxLength = 32; name.autocomplete = 'off'; name.spellcheck = false; name.placeholder = 'work';
  name.setAttribute('autocapitalize', 'off');
  const dir = uaEl('input', 'ua-add-input ua-add-input--path');
  dir.id = `ua-add-dir-${uid}`; dir.name = 'claude-profile-folder'; dir.type = 'text';
  dir.maxLength = 512; dir.autocomplete = 'off'; dir.spellcheck = false; dir.placeholder = '~/.claude-work';
  dir.setAttribute('autocapitalize', 'off');
  const row = uaEl('div', 'ua-add-row');
  row.append(
    field('Name', name, 'Lowercase letters, digits, - and _.'),
    field('Folder (optional)', dir, 'Inside your home folder. Empty = ~/.claude-<name>.'),
  );
  el.appendChild(row);
  const err = uaEl('p', 'ua-add-error');
  err.setAttribute('role', 'alert');
  err.hidden = true;
  el.appendChild(err);
  const btns = uaEl('div', 'ua-add-btns');
  const submit = uaEl('button', 'h-btn-primary ua-add-submit', 'Add and sign in');
  submit.type = 'submit';
  submit.dataset.ghost = 'Adding…';
  const cancel = uaEl('button', 'h-btn-secondary', 'Cancel');
  cancel.type = 'button';
  btns.append(submit, cancel);
  el.appendChild(btns);

  let busy = false, allowed = true;
  const showErr = t => { err.textContent = t || ''; err.hidden = !t; };
  const sync = canAdd => {
    allowed = canAdd;
    submit.disabled = busy || !canAdd;
    submit.title = canAdd ? '' : uaManageReason(uaState.data?.machines.find(x => x.machine_id === machineId) || { online: false });
  };
  name.addEventListener('input', () => {
    showErr('');
    dir.placeholder = `~/.claude-${name.value.trim() || 'work'}`;
  });
  dir.addEventListener('input', () => showErr(''));
  const close = () => {
    uaState.addForms.delete(machineId);
    uaRenderIfVisible();
    document.querySelector(`.ua-machine[data-machine-id="${CSS.escape(machineId)}"] .ua-act--add`)?.focus();
  };
  cancel.addEventListener('click', close);
  el.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); close(); } });
  el.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy || !allowed) return;
    const n = name.value.trim();
    const d = dir.value.trim();
    if (!CL_NAME_RE.test(n)) { showErr('Use 1–32 lowercase letters, digits, - or _, starting with a letter or digit.'); name.focus(); return; }
    if (n === 'default') { showErr('“default” is the machine’s own login. Pick another name.'); name.focus(); return; }
    busy = true; sync(allowed); submit.textContent = 'Adding…'; showErr('');
    const body = { machine_id: machineId, name: n };
    if (d) body.config_dir = d;
    const res = await clRequest('POST', '/api/claude-profiles', body);
    busy = false; submit.textContent = 'Add and sign in'; sync(allowed);
    if (!res.ok) { showErr(res.error); name.focus(); return; }
    uaState.addForms.delete(machineId);
    uaLoad();
    clStartLogin({ machine_id: machineId, profile: n, hostname });
  });
  uaState.addForms.set(machineId, { el, sync });
  uaRenderIfVisible();
  name.focus();
}
