'use strict';
// Agent side of Harness Accounts & Limits (server: lib/harness-accounts.js). Reads which Claude / Codex
// account this machine is logged into and how much of the plan limits is used.
//
// Claude limits come from Claude Code's own `rate_limit_event` (stream-json), which every turn of an
// agent session already carries: no extra request and no token handling here. Its undocumented
// oauth/usage endpoint is not used: it answers 429 for about an hour after almost every call. Only a
// manual refresh of a machine without a recent event runs one tiny haiku turn (claudeLimitsPing).
//
// Codex goes through `codex app-server`, which owns its token refresh; the direct HTTP fallback reads
// the token for that one request only, never returned, logged or written anywhere.
//
// Every dependency (commands, HTTP, keychain, files, clock) is injectable so the parsing and the
// decisions are testable without the CLIs installed.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const ALLOWED_HOSTS = new Set(['chatgpt.com']);
const VERSION_TIMEOUT_MS = 5_000;
const CMD_TIMEOUT_MS = 10_000;
const HTTP_TIMEOUT_MS = 10_000;
const APP_SERVER_TIMEOUT_MS = 12_000;
// The server waits 20 s for an answer to a refresh; one harness hanging must not cost the other.
const HARNESS_CAP_MS = 18_000;
const PING_TIMEOUT_MS = 45_000;
// The ping starts a whole Claude Code process, so a pinging probe gets its own, longer cap.
const PING_CAP_MS = PING_TIMEOUT_MS + 5_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const RATE_LIMIT_STATUSES = new Set(['allowed', 'allowed_warning', 'rejected']);
const profiles_ = require('./claude-profiles');
// Env vars that make a Claude Code process use another login or provider than the agent's own.
const CLAUDE_ACCOUNT_ENV = ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

function claudeConfigDir(env) {
  return (env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')).normalize('NFC');
}

function codexHome(env) {
  return env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function osUser(env) {
  try { return env.USER || os.userInfo().username; } catch { return env.USERNAME || ''; }
}

// Agents of one machine + OS user + harness config dirs share a login, so they share this id.
// Only the hash leaves the machine, never the paths.
function machineIdentity(env = process.env) {
  const hostname = os.hostname();
  const id = crypto.createHash('sha256')
    .update([hostname, osUser(env), claudeConfigDir(env), codexHome(env)].join('|'))
    .digest('hex').slice(0, 16);
  return { id, hostname, platform: process.platform };
}

// A session's rate_limit_event describes the account its process runs under. It belongs to this
// machine's card only when that is the agent's own login (same config dir, no other credentials or
// provider), the one machineIdentity() and the auth status probe describe.
function sameClaudeAccount(sessionEnv, agentEnv = process.env) {
  if (claudeConfigDir(sessionEnv) !== claudeConfigDir(agentEnv)) return false;
  return CLAUDE_ACCOUNT_ENV.every(k => (sessionEnv[k] || '') === (agentEnv[k] || ''));
}

function parseVersion(stdout) {
  const m = String(stdout || '').match(/\d+\.\d+\.\d+[\w.+-]*/);
  return m ? m[0].slice(0, 64) : null;
}

function toIso(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  return null;
}

function titleCase(s) {
  return String(s).split(/[_\s-]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function limitKey(raw) {
  return String(raw).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 48);
}

function windowLabel(mins) {
  if (mins === 300) return '5-hour session';
  if (mins === 10080) return 'Weekly';
  if (mins % 1440 === 0) return `${mins / 1440}-day window`;
  if (mins % 60 === 0) return `${mins / 60}-hour window`;
  return `${mins}-minute window`;
}

function windowKey(mins, fallback) {
  if (mins === 300) return 'five_hour';
  if (mins === 10080) return 'seven_day';
  return Number.isInteger(mins) && mins > 0 ? `window_${mins}` : fallback;
}

const LIMIT_ORDER = (k) => (k === 'five_hour' ? 0 : k === 'seven_day' ? 1 : 2);

function claudeLimit(rawKey, utilization, resetsAt, status) {
  const key = limitKey(rawKey);
  if (!key) return null;
  let label = titleCase(rawKey);
  let window = null;
  if (key === 'five_hour') { label = '5-hour session'; window = 300; }
  else if (key === 'seven_day') { label = 'Weekly'; window = 10080; }
  else if (key.startsWith('seven_day_')) { label = `Weekly · ${titleCase(key.slice(10))}`; window = 10080; }
  return {
    key, label, used_pct: Math.round(utilization * 1000) / 10, resets_at: toIso(resetsAt), window_mins: window,
    status: RATE_LIMIT_STATUSES.has(status) ? status : null,
  };
}

// rate_limit_event.rate_limit_info → { status, limits, overage } or null. `unifiedWindows` (one entry per
// window, utilization 0–1, resetsAt epoch seconds) is not in the SDK docs, so it is optional: without it
// the top-level rateLimitType / utilization / resetsAt describe the one window the event is about (a
// rejected window without a utilization is full).
function parseClaudeRateLimitEvent(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  const status = RATE_LIMIT_STATUSES.has(info.status) ? info.status : null;
  const limits = [];
  const add = (l) => { if (l && !limits.some(x => x.key === l.key) && limits.length < 12) limits.push(l); };
  const uw = info.unifiedWindows && typeof info.unifiedWindows === 'object' && !Array.isArray(info.unifiedWindows) ? info.unifiedWindows : null;
  if (uw) {
    for (const [k, w] of Object.entries(uw)) {
      if (w && typeof w === 'object' && typeof w.utilization === 'number' && Number.isFinite(w.utilization)) add(claudeLimit(k, w.utilization, w.resetsAt, w.status));
    }
  } else if (typeof info.rateLimitType === 'string' && info.rateLimitType) {
    const u = typeof info.utilization === 'number' && Number.isFinite(info.utilization) ? info.utilization : status === 'rejected' ? 1 : null;
    if (u !== null) add(claudeLimit(info.rateLimitType, u, info.resetsAt, status));
  }
  limits.sort((a, b) => LIMIT_ORDER(a.key) - LIMIT_ORDER(b.key));
  const hasOverage = 'overageStatus' in info || 'isUsingOverage' in info || 'overageDisabledReason' in info;
  const overage = hasOverage ? {
    status: RATE_LIMIT_STATUSES.has(info.overageStatus) ? info.overageStatus : null,
    is_using: typeof info.isUsingOverage === 'boolean' ? info.isUsingOverage : null,
    disabled_reason: typeof info.overageDisabledReason === 'string' && /^[a-z0-9_]{1,48}$/.test(info.overageDisabledReason) ? info.overageDisabledReason : null,
  } : null;
  if (!status && !limits.length && !overage) return null;
  return { status, limits, overage };
}

// Session events arrive on every turn: at most one report per minGapMs, except at once when a status
// changes (a window hitting its limit must not wait); the last throttled one is sent when the gap ends.
function createRateLimitReporter({ emit, now = () => Date.now(), minGapMs = 60_000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let lastAt = -Infinity;
  let lastSig = null;
  let pending = null;
  let timer = null;
  const signature = (r) => [r.status, r.overage?.status, ...r.limits.map(l => `${l.key}:${l.status}`)].join('|');
  const flush = (r) => {
    pending = null;
    if (timer) { clearTimer(timer); timer = null; }
    lastAt = now();
    lastSig = signature(r);
    emit(r);
  };
  return function report(r) {
    if (!r) return;
    if (now() - lastAt >= minGapMs || signature(r) !== lastSig) { flush(r); return; }
    pending = r;
    if (!timer) {
      timer = setTimer(() => { timer = null; if (pending) flush(pending); }, Math.max(0, lastAt + minGapMs - now()));
      timer?.unref?.();
    }
  };
}

function codexWindow(w, fallbackKey, prefix, suffixLabel) {
  if (!w || typeof w !== 'object' || typeof w.usedPercent !== 'number') return null;
  const mins = Number.isInteger(w.windowDurationMins) ? w.windowDurationMins : null;
  const base = windowKey(mins, fallbackKey);
  return {
    key: prefix ? limitKey(`${prefix}_${base}`) : base,
    label: (mins ? windowLabel(mins) : titleCase(fallbackKey)) + (suffixLabel ? ` · ${suffixLabel}` : ''),
    used_pct: w.usedPercent,
    resets_at: toIso(w.resetsAt),
    window_mins: mins,
  };
}

// account/rateLimits/read: the main bucket (rateLimits) plus any other metered bucket by limit id.
function parseCodexRateLimits(result) {
  const limits = [];
  let credits = null;
  if (!result || typeof result !== 'object') return { limits, credits };
  const main = result.rateLimits && typeof result.rateLimits === 'object' ? result.rateLimits : null;
  const push = (snap, prefix, suffixLabel) => {
    for (const [w, fb] of [[snap.primary, 'primary'], [snap.secondary, 'secondary']]) {
      const l = codexWindow(w, fb, prefix, suffixLabel);
      if (l && !limits.some(x => x.key === l.key)) limits.push(l);
    }
  };
  if (main) {
    push(main, null, null);
    const c = main.credits;
    if (c && typeof c === 'object') credits = { enabled: c.hasCredits === true || c.unlimited === true, balance: c.unlimited ? 'unlimited' : (c.balance ?? null) };
  }
  const byId = result.rateLimitsByLimitId && typeof result.rateLimitsByLimitId === 'object' ? result.rateLimitsByLimitId : {};
  for (const [id, snap] of Object.entries(byId)) {
    if (!snap || typeof snap !== 'object' || id === (main?.limitId || 'codex')) continue;
    push(snap, id, snap.limitName || titleCase(id));
  }
  limits.sort((a, b) => LIMIT_ORDER(a.key) - LIMIT_ORDER(b.key));
  return { limits, credits };
}

// wham/usage (fallback): snake_case, windows in seconds, reset as epoch seconds.
function parseWhamUsage(body) {
  const limits = [];
  if (!body || typeof body !== 'object') return { limits, credits: null, email: null, plan: null };
  const rl = body.rate_limit && typeof body.rate_limit === 'object' ? body.rate_limit : {};
  for (const [w, fb] of [[rl.primary_window, 'primary'], [rl.secondary_window, 'secondary']]) {
    if (!w || typeof w !== 'object' || typeof w.used_percent !== 'number') continue;
    const mins = Number.isFinite(w.limit_window_seconds) ? Math.round(w.limit_window_seconds / 60) : null;
    const reset = Number.isFinite(w.reset_at) ? w.reset_at
      : Number.isFinite(w.reset_after_seconds) ? Date.now() / 1000 + w.reset_after_seconds : null;
    limits.push({ key: windowKey(mins, fb), label: mins ? windowLabel(mins) : titleCase(fb), used_pct: w.used_percent, resets_at: toIso(reset), window_mins: mins });
  }
  limits.sort((a, b) => LIMIT_ORDER(a.key) - LIMIT_ORDER(b.key));
  const c = body.credits && typeof body.credits === 'object' ? body.credits : null;
  return {
    limits,
    credits: c ? { enabled: c.has_credits === true || c.unlimited === true, balance: c.unlimited ? 'unlimited' : (c.balance ?? null) } : null,
    email: typeof body.email === 'string' ? body.email : null,
    plan: typeof body.plan_type === 'string' ? body.plan_type : null,
  };
}

function entry(fields) {
  return { installed: true, version: null, logged_in: null, account: null, limits_status: 'unavailable', limits: [], credits: null, error: null, retry_at: null,
    source: null, rate_limit_status: null, overage: null, ...fields };
}

// The Codex usage endpoint can answer 429 with a Retry-After. The server remembers it and passes it
// back (skip_limits) so no probe calls the endpoint again before then.
function rateLimited(base, provider, retryAt) {
  return entry({ ...base, limits_status: 'error', error: `Rate limited by ${provider}; next check after the wait`, retry_at: retryAt });
}

function retryAtFrom(d, res) {
  return new Date(d.now() + Math.min(res.retryAfter || 900, 86400) * 1000).toISOString();
}

// ── Default I/O ────────────────────────────────────────────────────────────────────────────────

function run(cmd, args, timeout, env) {
  const { execFile } = require('child_process');
  return new Promise((resolve) => {
    try {
      const child = execFile(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: MAX_RESPONSE_BYTES, env }, (err, stdout) => {
        resolve({ code: err ? (err.code === 'ENOENT' ? -1 : err.killed ? -2 : typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '' });
      });
      child.on('error', () => resolve({ code: -1, stdout: '' }));
    } catch {
      resolve({ code: -1, stdout: '' });
    }
  });
}

// → { status, body, retryAfter } (body parsed JSON or null, retryAfter seconds or null); status 0 =
// network failure / timeout.
function httpGetJson(url, headers, timeout = HTTP_TIMEOUT_MS) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) return Promise.resolve({ status: 0, body: null });
  const https = require('https');
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const req = https.get(u, { headers: { Accept: 'application/json', 'User-Agent': 'stoa-agent', ...headers }, timeout }, (res) => {
      let size = 0;
      const chunks = [];
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_RESPONSE_BYTES) { req.destroy(); finish({ status: 0, body: null }); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        const ra = parseInt(res.headers['retry-after'], 10);
        finish({ status: res.statusCode, body, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null });
      });
      res.on('error', () => finish({ status: 0, body: null }));
    });
    req.on('timeout', () => { req.destroy(); finish({ status: 0, body: null }); });
    req.on('error', () => finish({ status: 0, body: null }));
  });
}

function readFile(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

// One JSON-RPC session: initialize, account/read, account/rateLimits/read, then exit.
// → { account: result|null, rateLimits: result|null } or null when the app-server is unusable.
function codexAppServer(env, timeout = APP_SERVER_TIMEOUT_MS) {
  const { spawn } = require('child_process');
  return new Promise((resolve) => {
    let proc;
    try { proc = spawn('codex', ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); }
    catch { resolve(null); return; }
    const results = {};
    let buf = '';
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { proc.kill(); } catch {}
      resolve(v);
    };
    const timer = setTimeout(() => finish(results[2] || results[3] ? { account: results[2] ?? null, rateLimits: results[3] ?? null } : null), timeout);
    proc.on('error', () => finish(null));
    proc.on('exit', () => finish(results[2] || results[3] ? { account: results[2] ?? null, rateLimits: results[3] ?? null } : null));
    proc.stdout.on('data', (d) => {
      buf += d;
      if (buf.length > MAX_RESPONSE_BYTES) { finish(null); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) {
          if (m.error) { finish(null); return; }
          write({ method: 'initialized' });
          write({ id: 2, method: 'account/read', params: { refreshToken: false } });
          write({ id: 3, method: 'account/rateLimits/read' });
        } else if (m.id === 2 || m.id === 3) {
          results[m.id] = m.error ? { error: true } : (m.result ?? null);
          if (2 in results && 3 in results) finish({ account: results[2], rateLimits: results[3] });
        }
      }
    });
    const write = (o) => { try { proc.stdin.write(JSON.stringify(o) + '\n'); } catch {} };
    write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'stoa', title: 'Stoa', version: '1' } } });
  });
}

// One Claude Code turn ("reply ok", haiku) in a fresh empty dir, in the same stream-json mode as agent
// sessions (not -p / --print, billed separately; no permission bypass, it needs no tools), only to read
// the rate_limit_event that comes with the reply. → rate_limit_info or null (none / timeout / failure).
function claudeLimitsPing(env, timeout = PING_TIMEOUT_MS) {
  const { spawn } = require('child_process');
  return new Promise((resolve) => {
    let dir;
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stoa-limits-')); } catch { resolve(null); return; }
    let proc;
    let settled = false;
    let timer = null;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { proc?.kill(); } catch {}
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      resolve(v);
    };
    try {
      proc = spawn('claude', ['--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--model', 'haiku'],
        { cwd: dir, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch { finish(null); return; }
    timer = setTimeout(() => finish(null), timeout);
    proc.on('error', () => finish(null));
    proc.on('exit', () => finish(null));
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d;
      if (buf.length > MAX_RESPONSE_BYTES) { finish(null); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m?.type === 'rate_limit_event') { finish(m.rate_limit_info ?? null); return; }
        if (m?.type === 'result') { finish(null); return; }
      }
    });
    try { proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: 'reply ok' } }) + '\n'); } catch { finish(null); }
  });
}

function defaultDeps(env) {
  return {
    env,
    platform: process.platform,
    now: () => Date.now(),
    run: (cmd, args, timeout) => run(cmd, args, timeout, env),
    httpGetJson,
    readFile,
    codexAppServer: () => codexAppServer(env),
    claudeLimitsPing: () => claudeLimitsPing(env),
  };
}

// ── Claude ─────────────────────────────────────────────────────────────────────────────────────

// Account and plan from `claude auth status`. Limits are filled in by the server from session events;
// with pingLimits (manual refresh of a machine without a recent event) one ping reads them here.
async function probeClaude(d) {
  const ver = await d.run('claude', ['--version'], VERSION_TIMEOUT_MS);
  if (ver.code === -1) return null;
  if (ver.code !== 0) return entry({ installed: false, error: 'claude --version failed' });
  const version = parseVersion(ver.stdout);
  const auth = await d.run('claude', ['auth', 'status'], CMD_TIMEOUT_MS);
  let st;
  try { st = JSON.parse(auth.stdout); } catch { return entry({ version, limits_status: 'error', error: 'Could not read claude auth status' }); }
  if (st.loggedIn !== true) return entry({ version, logged_in: st.loggedIn === false ? false : null, limits_status: 'not_applicable' });
  const account = { email: st.email ?? null, org_name: st.orgName ?? null, plan: st.subscriptionType ?? null, auth_method: st.authMethod ?? null };
  const base = { version, logged_in: true, account };
  if (st.authMethod !== 'claude.ai' || (st.apiProvider && st.apiProvider !== 'firstParty')) return entry({ ...base, limits_status: 'not_applicable' });
  if (!d.pingLimits) return entry(base);
  const parsed = parseClaudeRateLimitEvent(await d.claudeLimitsPing());
  if (!parsed?.limits.length) return entry({ ...base, error: 'No rate limit data from the limits check' });
  return entry({ ...base, limits_status: 'ok', limits: parsed.limits, source: 'ping', rate_limit_status: parsed.status, overage: parsed.overage });
}

// ── Codex ──────────────────────────────────────────────────────────────────────────────────────

async function codexViaHttp(d, base) {
  let auth;
  try { auth = JSON.parse(d.readFile(path.join(codexHome(d.env), 'auth.json')) || ''); } catch { auth = null; }
  const t = auth?.tokens;
  if (!t?.access_token) {
    if (auth?.OPENAI_API_KEY) return entry({ ...base, account: { email: null, org_name: null, plan: null, auth_method: 'api_key' }, limits_status: 'not_applicable' });
    return entry({ ...base, limits_status: 'unavailable', error: 'Login token not found on this machine' });
  }
  if (d.skipLimits?.codex) return rateLimited(base, 'OpenAI', d.skipLimits.codex);
  const headers = { Authorization: `Bearer ${t.access_token}`, ...(t.account_id ? { 'ChatGPT-Account-Id': t.account_id } : {}) };
  const res = await d.httpGetJson(CODEX_USAGE_URL, headers);
  if (res.status === 401 || res.status === 403) return entry({ ...base, limits_status: 'token_expired' });
  if (res.status === 429) return rateLimited(base, 'OpenAI', retryAtFrom(d, res));
  if (res.status !== 200) return entry({ ...base, limits_status: 'error', error: res.status ? `Usage endpoint returned HTTP ${res.status}` : 'Usage endpoint unreachable' });
  const w = parseWhamUsage(res.body);
  const account = { email: w.email, org_name: null, plan: w.plan, auth_method: 'chatgpt' };
  if (!w.limits.length) return entry({ ...base, account, credits: w.credits, limits_status: 'unavailable', error: 'Unrecognized usage response' });
  return entry({ ...base, account, credits: w.credits, limits_status: 'ok', limits: w.limits });
}

async function probeCodex(d) {
  const ver = await d.run('codex', ['--version'], VERSION_TIMEOUT_MS);
  if (ver.code === -1) return null;
  if (ver.code !== 0) return entry({ installed: false, error: 'codex --version failed' });
  const version = parseVersion(ver.stdout);
  const login = await d.run('codex', ['login', 'status'], CMD_TIMEOUT_MS);
  if (login.code === 1) return entry({ version, logged_in: false, limits_status: 'not_applicable' });
  const base = { version, logged_in: login.code === 0 ? true : null };
  const rpc = await d.codexAppServer();
  const acct = rpc?.account && !rpc.account.error ? rpc.account : null;
  if (!acct) return codexViaHttp(d, base);
  const a = acct.account;
  if (!a) return entry({ version, logged_in: false, limits_status: 'not_applicable' });
  if (a.type !== 'chatgpt') {
    return entry({ ...base, logged_in: true, account: { email: null, org_name: null, plan: null, auth_method: a.type === 'apiKey' ? 'api_key' : String(a.type || 'unknown') }, limits_status: 'not_applicable' });
  }
  const account = { email: a.email ?? null, org_name: null, plan: a.planType ?? null, auth_method: 'chatgpt' };
  const withAccount = { ...base, logged_in: true, account };
  if (!rpc.rateLimits || rpc.rateLimits.error) {
    const viaHttp = await codexViaHttp(d, withAccount);
    return viaHttp.account?.email ? viaHttp : { ...viaHttp, account };
  }
  const { limits, credits } = parseCodexRateLimits(rpc.rateLimits);
  if (!limits.length) return entry({ ...withAccount, credits, limits_status: 'unavailable', error: 'Unrecognized usage response' });
  return entry({ ...withAccount, limits_status: 'ok', limits, credits });
}

// ── Entry point ────────────────────────────────────────────────────────────────────────────────

function capped(promise, ms) {
  let timer;
  return Promise.race([
    promise.catch(() => entry({ limits_status: 'error', error: 'Probe failed' })),
    new Promise(resolve => { timer = setTimeout(() => resolve(entry({ limits_status: 'error', error: 'Probe timed out' })), ms); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
}

// One Claude card per registered profile (lib/claude-profiles.js): the same probe, run with that
// profile's CLAUDE_CONFIG_DIR and without the agent's inherited account variables. A profile whose folder
// is missing or invalid is listed with its status and not probed (the CLI would create the folder).
async function probeClaudeProfiles(d) {
  const listed = d.listProfiles();
  const pingSet = new Set(Array.isArray(d.pingProfiles) ? d.pingProfiles : []);
  const profiles = await Promise.all(listed.profiles.map(async (p) => {
    if (p.status !== 'ok') return { name: p.name, config_dir: p.config_dir, status: p.status, claude: null };
    const env = profiles_.spawnEnv(p.dir, d.env);
    const pd = { ...defaultDeps(env), now: d.now, pingLimits: pingSet.has(p.name), ...(d.profileDeps ? d.profileDeps(env) : {}) };
    const claude = await capped(probeClaude(pd), pd.pingLimits ? PING_CAP_MS : HARNESS_CAP_MS);
    return { name: p.name, config_dir: p.config_dir, status: 'ok', claude };
  }));
  return { profiles, error: listed.error || null };
}

// → the harness_accounts payload (without type / request_id).
async function probeHarnessAccounts(overrides = {}) {
  const env = overrides.env || process.env;
  const d = { listProfiles: () => profiles_.listProfiles({ env }), ...defaultDeps(env), ...overrides };
  const [claude, codex, prof] = await Promise.all([
    capped(probeClaude(d), d.pingLimits ? PING_CAP_MS : HARNESS_CAP_MS),
    capped(probeCodex(d), HARNESS_CAP_MS),
    probeClaudeProfiles(d).catch((err) => ({ profiles: [], error: `Claude profiles: ${err.message}`.slice(0, 200) })),
  ]);
  const out = { machine: machineIdentity(env), probed_at: new Date(d.now()).toISOString(), harnesses: { claude, codex }, claude_profiles: prof.profiles };
  if (prof.error) out.claude_profiles_error = prof.error;
  return out;
}

module.exports = {
  probeHarnessAccounts, probeClaude, probeCodex, machineIdentity, sameClaudeAccount,
  parseClaudeRateLimitEvent, createRateLimitReporter, parseCodexRateLimits, parseWhamUsage, parseVersion,
};
