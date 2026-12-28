'use strict';
// Claude profiles (task #59): several Claude Code logins on one agent machine, one config dir each
// (CLAUDE_CONFIG_DIR). The registry lives on the agent machine (~/.stoa/claude-profiles.json); the
// server only ever sends a profile NAME, never a path. Bundled into dist/stoa.js (agent side) and
// required by server.js for the name rules and the inheritance.
//
// "default" is reserved and implicit: it means "do not set CLAUDE_CONFIG_DIR at all", because an
// explicit CLAUDE_CONFIG_DIR=~/.claude selects another macOS Keychain entry than an unset one
// (the entry name hashes the env string). The same dir therefore always travels as the same
// canonical string (the one stored at save time).

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PROFILE = 'default';
const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_PROFILES = 10;
const REGISTRY_REL = path.join('.stoa', 'claude-profiles.json');
// Env vars that point a Claude Code process at another login or provider. A named profile drops
// whatever the agent process inherited, so it can never run on the default account by accident.
const CLAUDE_ACCOUNT_ENV = ['CLAUDE_SECURESTORAGE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const CONFIG_MARKERS = ['.claude.json', 'projects', '.credentials.json'];
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 2_000;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

class ProfileError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function isProfileName(v) {
  return typeof v === 'string' && PROFILE_NAME_RE.test(v) && v !== DEFAULT_PROFILE;
}

// Stored value of actors.claude_profile / sub_agents.claude_profile from an API body.
// → { value } (null | 'default' | name) or { error }. `allowDefault` is false for an agent (NULL already = default).
function normalizeStoredProfile(v, { allowDefault = true } = {}) {
  if (v === null || v === undefined || v === '') return { value: null };
  if (typeof v !== 'string') return { error: 'claude_profile must be a string or null' };
  if (v === DEFAULT_PROFILE) return { value: allowDefault ? DEFAULT_PROFILE : null };
  if (!PROFILE_NAME_RE.test(v)) return { error: 'claude_profile must match ^[a-z0-9][a-z0-9_-]{0,31}$' };
  return { value: v };
}

// Effective profile of a run: sub-agent → the parent agent's room value → parent agent → default.
// On a sub-agent and on a room (room_participants.claude_profile, task #61) NULL inherits and the
// literal 'default' forces the machine's default login. Any other stored value that is not a valid
// name counts as inherit.
function effectiveProfile(agentProfile, subAgent, roomProfile = null) {
  if (subAgent) {
    if (subAgent.claude_profile === DEFAULT_PROFILE) return DEFAULT_PROFILE;
    if (isProfileName(subAgent.claude_profile)) return subAgent.claude_profile;
  }
  if (roomProfile === DEFAULT_PROFILE) return DEFAULT_PROFILE;
  if (isProfileName(roomProfile)) return roomProfile;
  return isProfileName(agentProfile) ? agentProfile : DEFAULT_PROFILE;
}

function registryPath(home) { return path.join(home, REGISTRY_REL); }

function defaultConfigDirs(home, env) {
  const out = [path.join(home, '.claude')];
  if (env && typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR) out.push(env.CLAUDE_CONFIG_DIR);
  return out;
}

// Canonical path of a dir that may not exist yet: realpath of the deepest existing ancestor + the rest.
function canonical(p) {
  const rest = [];
  let cur = p;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest.reverse()).normalize('NFC');
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      const parent = path.dirname(cur);
      if (parent === cur) return p.normalize('NFC');
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

const within = (child, parent) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const overlaps = (a, b) => a === b || within(a, b) || within(b, a);

// → canonical NFC dir, or throws ProfileError. `others` = canonical dirs of the other profiles.
function validateConfigDir(raw, { home, env = process.env, others = [], mustExist = false }) {
  if (typeof raw !== 'string' || !raw.trim()) throw new ProfileError('config_dir must be a non-empty string');
  if (raw.length > 1024 || /[\u0000-\u001f\u007f]/.test(raw)) throw new ProfileError('config_dir contains invalid characters');
  let p = raw.trim().normalize('NFC');
  if (p.split(/[\\/]+/).includes('..')) throw new ProfileError('config_dir must not contain ".."');
  if (p === '~') p = home;
  else if (p.startsWith('~/')) p = home + p.slice(1);
  if (!path.isAbsolute(p)) throw new ProfileError('config_dir must be an absolute path or start with ~/');
  const realHome = canonical(home);
  let dir;
  try { dir = canonical(path.normalize(p)); } catch (err) { throw new ProfileError(`config_dir cannot be resolved: ${err.code || err.message}`); }
  if (!within(dir, realHome)) throw new ProfileError('config_dir must be inside the home folder (symlinks may not leave it)');
  for (const d of defaultConfigDirs(home, env)) {
    if (overlaps(dir, canonical(d))) throw new ProfileError('config_dir must not be, contain or sit inside the default Claude config folder');
  }
  for (const o of others) {
    if (overlaps(dir, o)) throw new ProfileError('config_dir overlaps the folder of another profile', 409);
  }
  let st = null;
  try { st = fs.lstatSync(dir); } catch (err) { if (err.code !== 'ENOENT') throw new ProfileError(`config_dir cannot be read: ${err.code}`); }
  if (!st) {
    if (mustExist) throw new ProfileError('config folder is missing', 404);
    return dir;
  }
  if (!st.isDirectory()) throw new ProfileError('config_dir is not a folder');
  const entries = fs.readdirSync(dir);
  if (entries.length && !CONFIG_MARKERS.some(m => entries.includes(m))) {
    throw new ProfileError('config_dir is a non-empty folder that does not look like a Claude config folder');
  }
  return dir;
}

// → { profiles } or { error } (corrupt file: named profiles fail, the file is never overwritten).
function readRegistry(home) {
  let raw;
  try { raw = fs.readFileSync(registryPath(home), 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return { profiles: [] };
    return { error: `cannot read ${REGISTRY_REL}: ${err.code || err.message}` };
  }
  let data;
  try { data = JSON.parse(raw); } catch { return { error: `${REGISTRY_REL} is not valid JSON` }; }
  if (!data || !Array.isArray(data.profiles)) return { error: `${REGISTRY_REL} has no "profiles" array` };
  const profiles = [];
  for (const p of data.profiles.slice(0, MAX_PROFILES)) {
    if (p && isProfileName(p.name) && typeof p.config_dir === 'string' && path.isAbsolute(p.config_dir)) {
      profiles.push({ name: p.name, config_dir: p.config_dir });
    }
  }
  return { profiles };
}

function writeRegistry(home, profiles) {
  const file = registryPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ profiles }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Several agents of one machine share the registry: a short exclusive lock around read-modify-write.
function withLock(home, fn) {
  const lock = registryPath(home) + '.lock';
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(lock); continue; } } catch {}
      if (Date.now() > deadline) throw new ProfileError('profile registry is busy, try again', 409);
      Atomics.wait(SLEEP_CELL, 0, 0, 25);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch {} }
}

function addProfile({ home = os.homedir(), env = process.env, name, config_dir }) {
  if (!isProfileName(name)) throw new ProfileError(name === DEFAULT_PROFILE ? '"default" is reserved' : 'name must match ^[a-z0-9][a-z0-9_-]{0,31}$');
  return withLock(home, () => {
    const reg = readRegistry(home);
    if (reg.error) throw new ProfileError(reg.error, 409);
    if (reg.profiles.some(p => p.name === name)) throw new ProfileError(`profile "${name}" already exists`, 409);
    if (reg.profiles.length >= MAX_PROFILES) throw new ProfileError(`at most ${MAX_PROFILES} profiles per machine`, 409);
    const others = reg.profiles.map(p => { try { return canonical(p.config_dir); } catch { return p.config_dir; } });
    const dir = validateConfigDir(config_dir || `~/.claude-${name}`, { home, env, others });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const profile = { name, config_dir: dir };
    writeRegistry(home, [...reg.profiles, profile]);
    return profile;
  });
}

// Removes the registry entry only: never the folder, never the login.
function removeProfile({ home = os.homedir(), name }) {
  if (!isProfileName(name)) throw new ProfileError('unknown profile', 404);
  return withLock(home, () => {
    const reg = readRegistry(home);
    if (reg.error) throw new ProfileError(reg.error, 409);
    if (!reg.profiles.some(p => p.name === name)) throw new ProfileError(`profile "${name}" does not exist`, 404);
    writeRegistry(home, reg.profiles.filter(p => p.name !== name));
    return true;
  });
}

// Config dir of a profile at use time, re-validated (the folder may have been moved, replaced by a
// symlink, or deleted since). → null for default; throws ProfileError otherwise. Never creates it:
// the CLI would silently start an empty, logged-out config there.
function resolveProfileDir(name, { home = os.homedir(), env = process.env } = {}) {
  if (name === DEFAULT_PROFILE || name === undefined || name === null) return null;
  if (!isProfileName(name)) throw new ProfileError(`invalid Claude profile name "${String(name).slice(0, 40)}"`);
  const reg = readRegistry(home);
  if (reg.error) throw new ProfileError(reg.error, 409);
  const p = reg.profiles.find(x => x.name === name);
  if (!p) throw new ProfileError(`Claude profile "${name}" does not exist on this machine`, 404);
  const others = reg.profiles.filter(x => x !== p).map(x => { try { return canonical(x.config_dir); } catch { return x.config_dir; } });
  const dir = validateConfigDir(p.config_dir, { home, env, others, mustExist: true });
  if (dir !== p.config_dir) throw new ProfileError(`Claude profile "${name}": its folder now resolves elsewhere (symlink changed)`);
  return dir;
}

// Status of every registered profile for the accounts snapshot. → [{ name, config_dir (with ~), dir, status }]
function listProfiles({ home = os.homedir(), env = process.env } = {}) {
  const reg = readRegistry(home);
  if (reg.error) return { error: reg.error, profiles: [] };
  return {
    profiles: reg.profiles.map(p => {
      let status = 'ok';
      let dir = null;
      try { dir = resolveProfileDir(p.name, { home, env }); } catch (err) { status = err.status === 404 ? 'missing' : 'invalid'; }
      return { name: p.name, config_dir: tildify(p.config_dir, home), dir, status };
    }),
  };
}

function tildify(p, home) {
  const h = canonical(home);
  if (p === h) return '~';
  return within(p, h) ? '~/' + p.slice(h.length + 1) : p;
}

// Env overlay of a Claude run. Default profile: {} (identical to before profiles existed). Named:
// CLAUDE_CONFIG_DIR + every inherited account variable set to null = "delete from the inherited env"
// (claude-session.js removes null keys; an empty string would still count as set for some of them).
function profileEnv(configDir) {
  if (!configDir) return {};
  const out = { CLAUDE_CONFIG_DIR: configDir };
  for (const k of CLAUDE_ACCOUNT_ENV) out[k] = null;
  return out;
}

// Process env for a one-off CLI call (auth login/logout/status) under a profile.
function spawnEnv(configDir, base = process.env) {
  const env = { ...base };
  if (!configDir) return env;
  for (const k of CLAUDE_ACCOUNT_ENV) delete env[k];
  env.CLAUDE_CONFIG_DIR = configDir;
  return env;
}

// Session transcript of Claude Code: <config dir>/projects/<encoded workdir>/<id>.jsonl. The default
// profile uses the agent's own config dir (its CLAUDE_CONFIG_DIR, else ~/.claude).
function sessionFilePath(workdir, sessionId, configDir = null, { home = os.homedir(), env = process.env } = {}) {
  if (!workdir || !sessionId) return null;
  const base = configDir || (env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude'));
  const encoded = workdir.replace(/\//g, '-').replace(/\\/g, '-').replace(/:/g, '');
  return path.join(base, 'projects', encoded, `${sessionId}.jsonl`);
}

module.exports = {
  DEFAULT_PROFILE, PROFILE_NAME_RE, MAX_PROFILES, CLAUDE_ACCOUNT_ENV, ProfileError,
  isProfileName, normalizeStoredProfile, effectiveProfile, registryPath, readRegistry, validateConfigDir,
  addProfile, removeProfile, resolveProfileDir, listProfiles, profileEnv, spawnEnv, sessionFilePath, tildify,
};
