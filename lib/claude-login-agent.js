'use strict';
// Agent side of Claude sign-in / sign-out per profile (task #59). The server (lib/claude-logins.js) asks;
// this runs `claude auth login` / `claude auth logout` under the profile's CLAUDE_CONFIG_DIR, one login
// process per profile, and forwards only the OAuth URL. The code the owner pastes is written to that
// process's stdin and nowhere else: never logged, never echoed back, never part of an error text.
// Bundled into dist/stoa.js.

const profiles = require('./claude-profiles');

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const LOGOUT_TIMEOUT_MS = 30 * 1000;
const CODE_MAX = 512;
const URL_HOSTS = new Set(['claude.com', 'claude.ai', 'platform.claude.com']);
const URL_CANDIDATE_RE = /https:\/\/[^\s"'<>]+/g;
const MAX_OUTPUT = 64 * 1024;

// First https URL on an allowed Claude host in the CLI output, or null.
function findLoginUrl(text) {
  for (const m of String(text).matchAll(URL_CANDIDATE_RE)) {
    const raw = m[0].replace(/[).,;\]]+$/, '');
    if (isAllowedLoginUrl(raw)) return raw;
  }
  return null;
}

function isAllowedLoginUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return false;
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === 'https:' && URL_HOSTS.has(u.hostname) && !u.username && !u.password && (u.port === '' || u.port === '443');
}

function validCode(code) {
  return typeof code === 'string' && code.trim().length > 0 && code.length <= CODE_MAX && !/[\r\n\u0000]/.test(code);
}

function profileName(msg) {
  return typeof msg.profile === 'string' && msg.profile ? msg.profile : profiles.DEFAULT_PROFILE;
}

function createClaudeLoginAgent({ send, spawn = require('child_process').spawn, resolveProfileDir = profiles.resolveProfileDir,
  spawnEnv = profiles.spawnEnv, loginTimeoutMs = LOGIN_TIMEOUT_MS, logoutTimeoutMs = LOGOUT_TIMEOUT_MS, onLoginSuccess = () => {}, log = console }) {
  const logins = new Map(); // profile → { proc, loginId, timer, done }

  function reply(type, fields) { send({ type, ...fields }); }

  function stop(profile) {
    const l = logins.get(profile);
    if (!l) return;
    logins.delete(profile);
    l.done = true;
    clearTimeout(l.timer);
    try { l.proc.kill(); } catch {}
  }

  // A null configDir = the agent's own env, exactly as before profiles (default profile).
  function dirFor(profile) {
    return profile === profiles.DEFAULT_PROFILE ? null : resolveProfileDir(profile);
  }

  function startLogin(msg) {
    const profile = profileName(msg);
    const loginId = typeof msg.login_id === 'string' ? msg.login_id.slice(0, 64) : undefined;
    const ids = { login_id: loginId, profile };
    // A process still running from an earlier attempt would otherwise block this one forever.
    stop(profile);
    let dir;
    try { dir = dirFor(profile); } catch (err) {
      reply('reauth_complete', { ...ids, success: false, code: -1, error: err.message });
      return;
    }
    let proc;
    try { proc = spawn('claude', ['auth', 'login'], { stdio: ['pipe', 'pipe', 'pipe'], env: spawnEnv(dir), windowsHide: true }); } catch (err) {
      reply('reauth_complete', { ...ids, success: false, code: -1, error: `cannot start claude: ${err.code || err.message}` });
      return;
    }
    const l = { proc, loginId, done: false, urlSent: false, output: '' };
    logins.set(profile, l);
    l.timer = setTimeout(() => {
      if (logins.get(profile) !== l) return;
      stop(profile);
      reply('reauth_complete', { ...ids, success: false, code: -1, error: 'timed out', timed_out: true });
    }, loginTimeoutMs);
    l.timer.unref?.();
    const onData = (chunk) => {
      if (l.urlSent) return;
      l.output = (l.output + chunk.toString()).slice(-MAX_OUTPUT);
      const url = findLoginUrl(l.output);
      if (url) {
        l.urlSent = true;
        l.output = '';
        reply('reauth_url', { ...ids, url });
      }
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.stdin?.on('error', () => {});
    proc.on('close', (code) => {
      if (l.done) return;
      l.done = true;
      clearTimeout(l.timer);
      if (logins.get(profile) === l) logins.delete(profile);
      const success = code === 0;
      reply('reauth_complete', { ...ids, success, code, ...(success ? {} : { error: `claude auth login exited with code ${code}` }) });
      if (success) {
        try { onLoginSuccess(profile, dir); } catch (err) { log.error(`[stoa] after-login cleanup failed: ${err.message}`); }
      }
    });
    proc.on('error', (err) => {
      if (l.done) return;
      l.done = true;
      clearTimeout(l.timer);
      if (logins.get(profile) === l) logins.delete(profile);
      reply('reauth_complete', { ...ids, success: false, code: -1, error: `cannot start claude: ${err.code || 'error'}` });
    });
  }

  function submitCode(msg) {
    const profile = profileName(msg);
    const l = logins.get(profile);
    // The login id must match when the server sent one: a late code never reaches a newer login.
    if (!l || l.done || (msg.login_id !== undefined && msg.login_id !== l.loginId)) return;
    if (!validCode(msg.code)) return;
    if (l.proc.stdin?.writable) l.proc.stdin.write(msg.code.trim() + '\n');
  }

  function cancel(msg) {
    const profile = profileName(msg);
    const l = logins.get(profile);
    if (!l || (msg.login_id !== undefined && msg.login_id !== l.loginId)) return;
    stop(profile);
  }

  function logout(msg) {
    const profile = profileName(msg);
    const requestId = typeof msg.request_id === 'string' ? msg.request_id.slice(0, 64) : undefined;
    const ids = { request_id: requestId, profile };
    let dir;
    try { dir = dirFor(profile); } catch (err) {
      reply('logout_complete', { ...ids, success: false, error: err.message });
      return;
    }
    let proc;
    try { proc = spawn('claude', ['auth', 'logout'], { stdio: ['ignore', 'ignore', 'ignore'], env: spawnEnv(dir), windowsHide: true }); } catch (err) {
      reply('logout_complete', { ...ids, success: false, error: `cannot start claude: ${err.code || err.message}` });
      return;
    }
    let done = false;
    const finish = (fields) => { if (done) return; done = true; clearTimeout(timer); reply('logout_complete', { ...ids, ...fields }); };
    const timer = setTimeout(() => { try { proc.kill(); } catch {} finish({ success: false, error: 'timed out' }); }, logoutTimeoutMs);
    timer.unref?.();
    proc.on('close', (code) => finish(code === 0 ? { success: true } : { success: false, error: `claude auth logout exited with code ${code}` }));
    proc.on('error', (err) => finish({ success: false, error: `cannot start claude: ${err.code || 'error'}` }));
  }

  // → true when the message was one of ours.
  function handle(msg) {
    switch (msg?.type) {
      case 'reauth_request': startLogin(msg); return true;
      case 'reauth_code': submitCode(msg); return true;
      case 'reauth_cancel': cancel(msg); return true;
      case 'logout_request': logout(msg); return true;
      default: return false;
    }
  }

  // Socket closed: the server forgets these logins, so their processes must not linger.
  function killAll() {
    for (const profile of [...logins.keys()]) stop(profile);
  }

  return { handle, killAll, active: () => [...logins.keys()] };
}

module.exports = { createClaudeLoginAgent, findLoginUrl, isAllowedLoginUrl, validCode, CODE_MAX, LOGIN_TIMEOUT_MS };
