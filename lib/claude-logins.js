'use strict';
// Server side of Claude sign-in per (machine, profile) (task #59). State lives in memory only: one login
// per (machine_id, profile), different profiles at once. The agent that was asked runs `claude auth login`
// (lib/claude-login-agent.js) and is the only one whose answers are accepted for that login.
//
// The OAuth code is passed straight through to the agent socket. It is never stored on the login object,
// never logged, never broadcast and never part of an error or a response.
//
// Agents without the 'claude_profiles' feature still work for the default profile: they get the old
// reauth_request (no login id) and answer without one; their answers map to their only login.

const crypto = require('crypto');

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const CODE_MAX = 512;
const ACTIVE = new Set(['starting', 'url', 'verifying']);
const URL_HOSTS = new Set(['claude.com', 'claude.ai', 'platform.claude.com']);
const FINISHED_KEEP_MS = 10 * 60 * 1000;

function isAllowedLoginUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return false;
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === 'https:' && URL_HOSTS.has(u.hostname) && !u.username && !u.password && (u.port === '' || u.port === '443');
}

function validCode(code) {
  return typeof code === 'string' && code.trim().length > 0 && code.length <= CODE_MAX && !/[\r\n\u0000]/.test(code);
}

// Agent error text is untrusted: one line, no control characters, capped.
function cleanError(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ').trim().slice(0, 200);
  return s || null;
}

function createClaudeLogins({ sendToAgent, broadcastGlobal, hasFeature, timeoutMs = LOGIN_TIMEOUT_MS, onSignedIn = () => {}, onFinished = () => {} }) {
  const logins = new Map(); // id → login (internal, includes actorId and timer)

  const keyOf = (machineId, profile) => `${machineId}\u0000${profile}`;

  function pub(l) {
    return { id: l.id, machine_id: l.machine_id, hostname: l.hostname, profile: l.profile, state: l.state, url: l.url, error: l.error, room_id: l.room_id };
  }

  function emit(l) {
    broadcastGlobal({ type: 'claude_login_update', login: pub(l) });
  }

  function activeFor(machineId, profile) {
    for (const l of logins.values()) if (l.key === keyOf(machineId, profile) && ACTIVE.has(l.state)) return l;
    return null;
  }

  function finish(l, state, error = null) {
    if (!ACTIVE.has(l.state)) return;
    l.state = state;
    l.error = error;
    l.url = state === 'done' ? null : l.url;
    clearTimeout(l.timer);
    emit(l);
    // Kept for a while so a page that was disconnected can still read the outcome from list(), then forgotten.
    const t = setTimeout(() => logins.delete(l.id), FINISHED_KEEP_MS);
    t.unref?.();
    // Every ending comes through here (answer, timeout, cancel, bad link, disconnect), so the room hears all of them.
    try { onFinished(pub(l)); } catch (e) { console.error('[claude-login] finish hook failed:', e.message); }
  }

  // → { status: 201|200, login } or { status: 409, error }.
  function start({ actorId, machineId, hostname, profile, roomId = null }) {
    const running = activeFor(machineId, profile);
    if (running) return { status: 200, login: pub(running) };
    const modern = hasFeature(actorId, 'claude_profiles');
    if (!modern && profile !== 'default') return { status: 409, error: 'agent is too old for Claude profiles: let it update first' };
    // An older agent runs one login at a time no matter the profile.
    if (!modern) {
      for (const l of logins.values()) if (l.actorId === actorId && ACTIVE.has(l.state)) return { status: 200, login: pub(l) };
    }
    const id = crypto.randomBytes(12).toString('hex');
    const l = { id, key: keyOf(machineId, profile), actorId, modern, machine_id: machineId, hostname: hostname || null, profile, state: 'starting', url: null, error: null, room_id: roomId };
    const sent = sendToAgent(actorId, modern ? { type: 'reauth_request', login_id: id, profile } : { type: 'reauth_request' });
    if (!sent) return { status: 409, error: 'agent is offline' };
    logins.set(id, l);
    l.timer = setTimeout(() => {
      if (!ACTIVE.has(l.state)) return;
      if (l.modern) sendToAgent(l.actorId, { type: 'reauth_cancel', login_id: l.id, profile: l.profile });
      finish(l, 'timeout', 'No sign-in within 5 minutes');
    }, timeoutMs);
    l.timer.unref?.();
    emit(l);
    return { status: 201, login: pub(l) };
  }

  // The login an agent message refers to: by id for a modern agent, else its only active one.
  function ofAgent(actorId, msg) {
    if (typeof msg.login_id === 'string') {
      const l = logins.get(msg.login_id);
      return l && l.actorId === actorId && l.modern ? l : null;
    }
    for (const l of logins.values()) if (l.actorId === actorId && !l.modern && ACTIVE.has(l.state)) return l;
    return null;
  }

  // → the public login once its URL is accepted, else null.
  function onUrl(actorId, msg) {
    const l = ofAgent(actorId, msg);
    if (!l || !ACTIVE.has(l.state) || l.state === 'verifying') return null;
    if (!isAllowedLoginUrl(msg.url)) {
      finish(l, 'failed', 'The agent returned a sign-in link that is not on claude.com / claude.ai');
      return null;
    }
    l.url = msg.url;
    l.state = 'url';
    emit(l);
    return pub(l);
  }

  // → the public login in its final state, else null.
  function onComplete(actorId, msg) {
    const l = ofAgent(actorId, msg);
    if (!l || !ACTIVE.has(l.state)) return null;
    if (msg.success === true) {
      finish(l, 'done');
      try { onSignedIn(pub(l)); } catch (e) { console.error('[claude-login] after sign-in hook failed:', e.message); }
    } else if (msg.timed_out === true) {
      finish(l, 'timeout', 'No sign-in within 5 minutes');
    } else {
      finish(l, 'failed', cleanError(msg.error) || 'Sign-in failed');
    }
    return pub(l);
  }

  // → { status: 202 } or { status, error }. The code goes to the agent socket and nowhere else.
  function submitCode(id, code) {
    const l = logins.get(id);
    if (!l) return { status: 404, error: 'login not found' };
    if (!validCode(code)) return { status: 400, error: `code must be a single line of at most ${CODE_MAX} characters` };
    if (l.state !== 'url') return { status: 409, error: `login is ${l.state}` };
    const sent = sendToAgent(l.actorId, l.modern ? { type: 'reauth_code', login_id: l.id, profile: l.profile, code: code.trim() } : { type: 'reauth_code', code: code.trim() });
    if (!sent) { finish(l, 'failed', 'Agent went offline'); return { status: 409, error: 'agent is offline' }; }
    l.state = 'verifying';
    emit(l);
    return { status: 202 };
  }

  function cancel(id) {
    const l = logins.get(id);
    if (!l) return { status: 404, error: 'login not found' };
    if (!ACTIVE.has(l.state)) return { status: 200, login: pub(l) };
    if (l.modern) sendToAgent(l.actorId, { type: 'reauth_cancel', login_id: l.id, profile: l.profile });
    finish(l, 'cancelled');
    return { status: 200, login: pub(l) };
  }

  function agentDisconnected(actorId) {
    for (const l of logins.values()) if (l.actorId === actorId && ACTIVE.has(l.state)) finish(l, 'failed', 'Agent disconnected');
  }

  // Active logins plus the ones that ended in the last FINISHED_KEEP_MS (without their dead link).
  function list() {
    return [...logins.values()].map(l => (ACTIVE.has(l.state) ? pub(l) : { ...pub(l), url: null }));
  }

  // REAUTH:<code> in a room: the logins waiting for a code that the room started.
  function waitingInRoom(roomId) {
    return [...logins.values()].filter(l => l.room_id === roomId && l.state === 'url').map(pub);
  }

  function get(id) {
    const l = logins.get(id);
    return l ? pub(l) : null;
  }

  return { start, onUrl, onComplete, submitCode, cancel, agentDisconnected, list, waitingInRoom, get, activeFor: (m, p) => { const l = activeFor(m, p); return l ? pub(l) : null; } };
}

module.exports = { createClaudeLogins, isAllowedLoginUrl, validCode, cleanError, CODE_MAX, LOGIN_TIMEOUT_MS };
