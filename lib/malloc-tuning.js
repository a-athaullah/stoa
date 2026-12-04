'use strict';
// macOS: libmalloc keeps freed large allocations in a cache ("Malloc Large (empty)" in vmmap). The ONNX
// runtime of the semantic worker leaves ~140 MB there. MallocLargeCache=0 turns the cache off, but libmalloc
// reads it only at process start, so the server re-execs itself once with the variable set. execve keeps the
// PID, stdio and cwd, so launchd, pm2, systemd and supervisord see the same process.

function reexecDecision({ platform, env, hasExecve, isMain }) {
  if (platform !== 'darwin') return { reexec: false, reason: 'not-darwin' };
  if (!isMain) return { reexec: false, reason: 'not-main' };
  if (env.MallocLargeCache !== undefined) return { reexec: false, reason: 'already-set' };
  if (env.STOA_MALLOC_TUNING === 'off') return { reexec: false, reason: 'opt-out' };
  if (env.STOA_REEXEC === '1') return { reexec: false, reason: 'already-reexeced' };
  if (env.STOA_TEST === '1') return { reexec: false, reason: 'test' };
  if (env.STOA_SMOKE_BOOT === '1') return { reexec: false, reason: 'smoke-boot' };
  if (!hasExecve) return { reexec: false, reason: 'no-execve' };
  return { reexec: true, reason: 'reexec' };
}

function maybeReexec(opts = {}) {
  const {
    platform = process.platform,
    env = process.env,
    execPath = process.execPath,
    execArgv = process.execArgv,
    argv = process.argv,
    isMain = false,
    log = (msg) => console.log(msg),
  } = opts;
  // Not a destructuring default: an explicit `execve: undefined` means "no execve", never the real one.
  const execve = 'execve' in opts ? opts.execve : process.execve;
  const decision = reexecDecision({ platform, env, hasExecve: typeof execve === 'function', isMain });
  if (decision.reason === 'no-execve') {
    log('[malloc] process.execve unavailable (needs Node 22.15+ / 23.11+): starting without MallocLargeCache=0');
    return decision;
  }
  if (!decision.reexec) return decision;
  try {
    execve(execPath, [execPath, ...execArgv, ...argv.slice(1)], { ...env, MallocLargeCache: '0', STOA_REEXEC: '1' });
  } catch (e) {
    log(`[malloc] re-exec with MallocLargeCache=0 failed, starting normally: ${e && e.message ? e.message : e}`);
    return { reexec: false, reason: 'execve-failed' };
  }
  return decision;
}

module.exports = { reexecDecision, maybeReexec };
