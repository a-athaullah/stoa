# Known Issues & Design Decisions

## Intentional Limitations

### 0. macOS malloc-tuning re-exec (lib/malloc-tuning.js)
**Decision:** On macOS, the server re-execs itself once at startup via `process.execve` with `MallocLargeCache=0`.

**Why:** libmalloc reads `MallocLargeCache` only at process start, so it cannot be set from running code. Without this, the ONNX runtime inside the semantic search worker leaves ~140 MB of freed allocations in the malloc large cache ("Malloc Large (empty)" in vmmap) indefinitely.

**Gotchas:**
- `STOA_REEXEC=1` is set in the re-exec environment as an anti-loop guard. It is inherited by all child processes (test runners, tools called by the server). Code that spawns children should not interpret this variable.
- `STOA_TEST=1` and `STOA_SMOKE_BOOT=1` both suppress re-exec. The smoke boot trial-run done by the updater must not be counted as a boot or leave any file descriptor open.
- Re-exec fires **before** the boot guard (`lib/boot-guard.js`). This keeps one start = one boot count and ensures no fd or file is opened before the PID re-uses.
- Not the main module (`require.main !== module`) skips re-exec — covers `node -e`, mocha, and require() from other modules.
- If `process.execve` is absent (Node < 22.15 / 23.11), one log line is emitted and the server starts normally. If execve throws, same behavior — one log line, normal start.
- Opt-out: set `STOA_MALLOC_TUNING=off` or pre-set `MallocLargeCache` to any value.

---

### 1. Single-User Design
**Decision:** Stoa is NOT a multi-user collaboration tool.

**Implications:**
- No user permissions/roles
- No room-level access control
- One person owns all actors (human + AI)
- Shared deployment = shared access to everything

**Why:** Optimized for solo developer managing multiple AI agents, not team collaboration.

---

### 2. No Horizontal Scaling
**Decision:** SQLite single-writer model, one server instance.

**Implications:**
- Can't run multiple server instances with load balancer
- WAL mode helps with read concurrency, but writes are serialized

**Why:** Single-user = low concurrent write load. Simplicity > scale.

**If you need scale:** Fork to PostgreSQL + Redis session store.

---

### 3. Restart Disrupts Agent Connections
**Decision:** Server restart → all WebSocket connections drop.

**Implications:**
- Agents must reconnect (automatic, but ~5-10s delay)
- In-flight messages lost (rare, only during restart window)

**Why:** WebSocket state is in-memory. Could persist to DB but adds complexity.

**Mitigation:** Agents auto-reconnect. Server restart is rare (update deployments).

**Self-healing for sub-agent runs (bug/orphan-subagent-wake):**
- Agent processes keep running across a ws drop or server restart. On `agent_connect` the agent
  sends `active_message_ids`; those runs are revived (back to `streaming`), the rest are orphaned.
- Every path that ends a sub-agent run without `agent_complete` (disconnect, reconnect, server
  start, "agent updating", mid-trigger disconnect) stamps `result_meta.exit_reason='interrupted'`
  (server-only value, not in `RESULT_EXIT_REASONS`) and queues a `pending_wakes` row.
  `agent_error` / empty `agent_complete` on a sub-agent queue a normal failure wake.
- `drainWake` only delivers to a connected, current-version agent — otherwise the row waits for
  the next `agent_connect` (triggerAiResponse to an offline/outdated agent returns without
  throwing, which used to consume the wake).
- Loop guard: >3 interrupted runs per (room, thread, sub-agent) in 1 hour → system_event, no wake.
  The server never re-triggers a sub-agent itself; the parent decides.
- Kill switch: `STOA_ORPHAN_WAKE=off` (wakes only; the interrupted stamp stays).
- Agent side: while a tool call is in flight, every trigger watchdog allows up to 30 min of
  silence (`TOOL_STALL_MS` via `idleLimit` in stoa.js): hang watchdog (else 5 min idle / 10 min
  first token), pending update restart (else 3 min). The stale sweep stays a backstop two sweep
  ticks above the watchdog (32 min with a tool, else 20). No tool in flight → old bounds (newfin).
- The 15-min server run timeout (`AGENT_RUN_TIMEOUT_MS`, absolute, not idle) only errors the
  bubble; the agent keeps running. For a sub-agent it writes `result_meta={exit_reason:'timeout',
  awaiting_agent:true}` (server-only key) and does not wake. The disconnect / reconnect / startup
  cleanups treat such rows like `streaming` ones (`RUN_IN_FLIGHT_SQL`), so an agent that dies
  instead of completing still wakes the parent ([sub-agent TERPUTUS]). A late `agent_complete` /
  `agent_error` overwrites/clears the mark → one wake only. Deliberately no time-based sweep: the
  agent watchdogs are idle-based (debug-log defers extend them), so a timer would wake the parent
  for runs still legitimately working.
- Results across a drop (bug/agent-outbox): stoa.js `send()` holds `agent_complete` /
  `agent_error` in an in-memory outbox (max 50, oldest dropped) and flushes it FIFO after
  `agent_ready`; an entry leaves only when `ws.send`'s callback confirms, so a frame cut by a drop
  is replayed. Outbox ids ride in `active_message_ids`, so the run is revived instead of orphaned
  and the queued interrupted wake is dropped → parent woken once, by the real result. Tokens and
  progress are still dropped while disconnected. Lost on agent process restart (not persisted).
- Server side, `agent_complete` / `agent_error` apply only to a row owned by the sending actor
  (`room_participants.actor_id`) that is still finishable (`RUN_FINISHABLE_SQL`: in flight, or
  errored by the server — interrupted, run timeout, agent updating). Guarded `UPDATE … RETURNING`,
  so a replay/duplicate or a result for a row already `complete` / errored by the agent itself is
  logged and ignored: no broadcast, no wake, no saveSession. `room_id` comes from the row, never
  from the message. "(stopped by user)" with the agent offline stays final.
- Harness failure detail (task #30): a harness that exits non-zero with empty content no longer
  shows only "(agent returned an empty reply)". codex-session.js resolves (claude-session.js
  rejects) with the RAW `exitCode` / `signal` / `stderrTail` (≤16 KB); those two files ship as
  separate update files and must not require `lib/`. stoa.js turns it into
  `error_detail = { harness, exit_code, signal, stderr_tail }` via `lib/harness-error.js`
  (redacted: Authorization/cookie headers, Bearer, key=value secrets, signed-URL params, sk-/ghp_/
  xox/AKIA/AIza/JWT/PEM, long opaque strings; home/user paths → `~`; ≤20 lines / 2 KB) and sends
  it in `agent_complete.result_meta.error_detail` or `agent_error.error_detail`. The server
  re-validates and re-redacts it (`sanitizeErrorDetail`, only kept when `exit_reason='error'`),
  fills an empty bubble with "Harness <name> failed (exit N): <last error line>" and stores the
  detail in `result_meta`. No stderr / malformed detail → old placeholder (agent_complete) or
  untouched content (agent_error). Old agents send no detail → unchanged behaviour.
- Half-open sockets (bug/ws-heartbeat): `lib/ws-heartbeat.js` pings every socket each
  `STOA_WS_HEARTBEAT_MS` (default 30000, integer 1000-300000, invalid → warning + default;
  run-tests.js uses 2000). A socket that sent no bytes at all since the previous tick is
  `terminate()`d → the normal `close` handler runs the disconnect cleanup + orphan wakes, so a
  vanished agent machine is noticed in 30-60 s instead of the OS TCP timeout. The old
  `pingInterval` option on `WebSocketServer` was never a ws option (silently ignored). Browsers
  and ws clients auto-pong. A superseded agent socket that gets terminated is a no-op thanks to
  the socket-current guard in `close`. Liveness = any inbound byte on the TCP socket, so a large
  frame on a slow link (binary `proxy_file_read_result` is base64 over WS) is not mistaken for a
  dead peer even though its pong is queued behind it.
- Agent side (stoa.js `attachHeartbeatWatchdog`): armed by the first server ping only (older
  servers, e.g. newfin v0.68.1, never ping → no reconnect loop). Any ping or message resets it;
  silence past max(90 s, 3 × last observed ping gap) → `terminate()` → normal reconnect. Covers a
  half-open server/proxy (cloudflared) that would otherwise leave the agent waiting forever.
- Startup cleanup lives in `lib/orphan-runs.js` (`cleanupStartupOrphans`, with
  `enqueueOrphanWakes`, `RUN_IN_FLIGHT_SQL`) so it is unit-tested on a temp DB.
- Tests: run-tests.js sets `AGENT_RUN_TIMEOUT_MS=15000` so the timeout path runs for real.

**Session recovery after a connector restart (task #28, `lib/session-recovery.js`) — design decisions:**
- The server decides (entries come from the agent's disk: ownership can only be checked server-side); the
  consecutive count lives in the journal entry (survives both restarts, resets when the work settles).
- Interrupted sub-agent runs are not recovered as the sub-agent: the parent is already woken for them
  (`pending_wakes`, lib/orphan-runs.js) and decides; a second turn would race it. A sub-agent whose run
  had ended but whose background work died is recovered as the sub-agent (its result wakes the parent).
- Limit / failure → `returnToBacklog` (idle, thread kept). If the owner's runner is still playing, it may
  start that card again; that new run is a normal run (a crashing card then loops through the runner, as it
  would without recovery), not a recovery loop.
- A card whose agent stays away longer than the restart grace (10 min) still goes to Backlog with
  `RESTART_UNRECOVERED` (quiet mode); a recovery arriving later still resumes the thread, without the
  "Task #N masih ongoing" line (the card is no longer running).
- The recovery prompt and notice use the agent's language (`adapter_config.lang`); task events and logs stay English/Indonesian like the rest.

**Self-healing for parent triggers refused by "agent updating" (bug/outdated-trigger-lost):**
- Incident 2026-10-22 03:30–03:35 UTC, room 68 (msgs 43448/43450/43453/43455): a parent trigger to
  an outdated agent was set `state='error'` + restart and dropped; sub-agents had a wake, parents had nothing.
- Now the refused parent trigger goes into `pending_retriggers` (room, participant, trigger_message_id =
  the `reply_to` it answers or NULL for scheduler/wake/cascade, thread_id, prompt, attachments,
  outside_history, attempts). Placeholder text: "(agent updating — akan diproses otomatis setelah
  restart)"; a sub-agent keeps "(agent updating — please retry)" because its parent is woken and decides.
- Dedup at enqueue: one row per (participant, trigger_message_id), or per (participant, thread, prompt)
  when there is no trigger message.
- `drainRetriggers` runs on every `agent_connect`: chains per (participant, thread), FIFO by id,
  next row only after the previous replay returned. Delivered only to a current-version agent
  (`agentReadyForWake`). The row stays until the replay returns → a crash mid-replay re-delivers
  (at-least-once); a row whose trigger already has a complete/streaming reply from that participant
  is dropped without replay. A successful replay runs `cascadeMentionsAfterWake` (the refused run
  never reached triggerAgentsSequential's cascade).
- Give-up: `attempts >= 3` (each refused/failed replay +1) or older than 30 min → row deleted +
  system_event "trigger <id> tidak terproses — butuh manusia" in the thread. Attempts are checked on
  drain; age is also checked by `sweepExpiredRetriggers` every `RETRIGGER_SWEEP_MS` (60 s, 500 ms
  under run-tests), so an agent that never reconnects still produces the notice. The sweep skips
  chains being drained; `giveUpRetrigger` only reports when its DELETE removed the row (no double notice).
- Room feed: the placeholder goes through `maybeBroadcastError` (`broadcast_reason='error'`, 10-min
  per-thread flood guard kept). The give-up system_event calls `setBroadcastReason` directly and
  always reaches the feed (threaded rows only): it is the terminal "a human must act" signal, at most
  once per queued trigger, so it cannot flood — and the placeholder usually spent the guard already.

---

### 4. File Upload Size Limit
**Limit:** 10MB per file (configurable via `MAX_UPLOAD_SIZE` env var).

**Why:** SQLite `BLOB` limit is ~1GB, but large files slow down DB. Use external storage (S3, CDN) for large assets.

**Workaround:** Agent can reference files by path (no upload needed).

---

## Known Bugs & Workarounds

### 0. Theme — Design Rules (do not flag in audit)

**Rule: Never use `.dark` selector or hardcoded colors.**

All colors must use CSS tokens (e.g., `var(--h-ink)`). The old binary `.dark` class is gone — there is no `.dark { }` block. Themes are applied via `[data-theme="<id>"]` on `<html>`.

**Rule: New tokens must be defined in all 11 themes.**

If a token is added to one theme's block in `base.css`, it must be added to all 11 theme blocks. Missing it causes invisible or broken UI in the themes that lack it.

**Rule: No `.dark` in JS either.**

Do not check `document.documentElement.classList.contains('dark')` or toggle `.dark` class. Use `currentTheme()` from `core.js` to read the active theme ID, or `document.documentElement.dataset.theme`.

**Known tight pairs (by design, not a bug):**
- Warm Paper hint text: ~3.57:1 against minimum 3.0
- Dark hint/card text: ~3.31:1 against minimum 3.0
These are the pre-existing colors; they were not degraded by the themes feature.

---

### 0b. Thinking-Signature 400 — 3-Layer Defense (R19)
**Bug family:** `400 Invalid signature in thinking block`, `400 thinking blocks cannot be modified`, `400 thinking blocks must remain as they were`.

**Root cause:** Claude signs thinking blocks against the full turn content. Any upstream mutation (compact truncation, session sanitizer, orphan stripping) invalidates the signature. Non-Anthropic models via proxy emit unsigned thinking blocks that Anthropic rejects on resume. Third-party endpoints can't validate Anthropic-proprietary signatures.

**Defense (lib/thinking-sanitizer.js + stoa.js):**

| Layer | What | Where |
|-------|------|-------|
| 1. Preventif | `sanitizeThinking({thirdParty})` — direct Anthropic: drop unsigned, redacted w/o data, strip cache_control; third-party (base_url set): strip ALL thinking | `prepareResume()`, every resume path |
| 2. Klasifikasi | `isThinkingSignatureError()` — match "thinking" + (signature \| cannot be modified \| must remain), length < 600, provider-agnostic | catch block + content intercept in `processTrigger` |
| 3. Recovery | One-shot per trigger: backup `.sig-bak` → aggressive strip all → resume + retry | `processTrigger`, after classification |

**Design decisions (do not flag in audit):**

| Decision | Rationale |
|----------|-----------|
| Don't strip signed thinking from non-latest turns preventively | No wire copy in Stoa — strip = mutate valid turn → cache miss + trigger "cannot be modified" |
| Unsigned thinking dropped, not demoted to text | Model mimicry: non-Anthropic models copy `[thinking]` marker into their output (see THINKING_MARKER_RE) |
| Placeholder `(thinking elided)` not `[thinking]` | `[thinking]` proven to be mimicked; we have a regex to clean it up |
| Recovery mutates JSONL with `.sig-bak` backup | No wire copy; backup = recoverable |
| Content-path detection uses length < 600 | CLI returns API errors as result text; long agent replies discussing the bug contain the same phrases |
| Not gated by provider/base_url | Proxies forward Anthropic error bodies verbatim |
| Stoa reasoning envelope (`signature` starting `stoa-oa1.`) counts as unsigned | Thinking from an `openai_chat` platform is signed by Stoa, not Anthropic (see 0c). Without this the Venice → Claude switch would keep the block (it has a signature) and Anthropic would answer 400. Prefix lives in `STOA_REASONING_PREFIX`; stoa.js carries its own inline copy of the sanitizer, keep both in sync |

### 0c. openai_chat reasoning round-trip (task #20)
Reasoning models on `openai_chat` platforms (Venice, Gemini/DeepSeek/OpenRouter-style) return `reasoning_content` (or `reasoning`), `reasoning_details`, `thought_signature`, and per tool call `extra_content` (Gemini `extra_content.google.thought_signature`). In a tool loop they must come back exactly as received.

- Response → Anthropic `thinking` block (text = reasoning_content/reasoning, else text of reasoning_details) whose `signature` is a Stoa envelope `stoa-oa1.<b64url platId>.<b64url JSON payload>.<hmac>`. HMAC = `SIGNING_KEY` over platform id + payload + sha256(thinking text). Payload: `rk` (text key), `rd`, `ts`, `tc` {tool_call id: extra_content}. Streaming: `thinking_delta` live, `signature_delta` when the block closes (before text opens); data that arrives later (late `thought_signature`, tool `extra_content`) is sealed in one extra empty thinking block before the tool_use blocks.
- Request → `translateAssistant` opens envelopes of the target platform only and restores the fields on the assistant message (`extra_content` onto the matching tool call). Envelope of another platform, forged/damaged/edited block, Anthropic-signed thinking, `redacted_thinking` → dropped.
- Payload > 192 KB → upstream data not preserved (thinking text still shown, warning logged). Signature > 384 KB, bad base64/JSON → block dropped, never a crash.

| Decision | Rationale |
|----------|-----------|
| Envelope inside the thinking `signature`, not a DB side table | CLI stores and replays the block verbatim; no server state, survives resume on any machine |
| HMAC binds platform id | Reasoning from platform A must never reach platform B (other provider, other account) |
| Resume onto an `openai_chat` platform still strips ALL thinking (thirdParty) | Only affects a resume (new CLI process); the tool loop inside one process keeps its blocks in memory, which is where reasoning_details are required. Earlier turns' reasoning is optional for the providers documented. Keeps the Claude ↔ proxy switch rules simple |
| `strip_thinking_response:true` still injected for Venice reasoning models | Per API reference it only removes `<think>` tags written into `content`; reasoning arrives in separate fields. Owner can override via extra_body. Verify on the live smoke test that reasoning_content survives it |
| reasoning_content is sent back | Venice accepts it on assistant messages; DeepSeek thinking-mode tool loops require it |

---

### 1. Message Streaming Race Condition
**Symptom:** Occasionally, streamed message chunks arrive out of order, resulting in garbled text.

**Cause:** WebSocket message delivery not guaranteed in-order when network is slow.

**Workaround:** Agent sends sequence number in chunks (not implemented yet).

**Status:** Low priority (rare occurrence).

---

### 2. Session Compaction Memory Spike
**Symptom:** Server memory spikes when Claude session compacts (long conversation).

**Cause:** Claude SDK loads full conversation into memory during compaction.

**Mitigation:** 
- Idle timeout (30 min) reduces long-lived sessions
- Don't panic-delete `ai_sessions` — let compaction finish

**Status:** Inherent to Claude SDK. Monitor memory, scale vertically if needed.

---

### 3. Voice Input Browser Support
**Symptom:** Voice input button does nothing on Firefox, Safari.

**Cause:** Web Speech API is WebKit-only (Chrome, Edge).

**Workaround:** Use Chrome/Edge, or type manually.

**Status:** Won't fix (browser API limitation).

---

### 4. `.env` Lost PORT → Server Came Up on 3000 (2026-10-21)
**Symptom:** After a restart the server listened on 3000 (`parseInt(process.env.PORT) || 3000`) and every client lost it. The live `.env` held only `MAX_AI_TURNS=15`.

**Cause:** `writeEnv()` did read → `writeFileSync` (truncate + write). The throwaway server from `run-tests.js` ran with the project dir as `__dirname`, so `PATCH /api/settings` in test.js wrote the **live** `.env`; parallel runs (mutation worktrees symlinked `.env`) raced the truncate and one wrote a file with only its own key.

**Fix (`lib/env-file.js`, branch bug/env-clobber):**
- `STOA_ENV_FILE` overrides the env file path (loader + writer). `run-tests.js` points it at a temp copy of `.env` and fails the run (`liveEnvTouched`) if the live `.env` changes anyway.
- `setEnvKey` writes a temp file in the same dir and `renameSync`s it over (readers never see a truncated file), keeps the file mode (new file 0600), follows a symlinked `.env`, and saves the previous content to `.env.bak` (gitignored). Synchronous → serial within one process. Two *processes* writing the same file can still lose one update (last rename wins), but never get an empty/partial file.
- Values with CR/LF are rejected (key injection, e.g. `HUMAN_NAME="x\nPORT=1"`); `PATCH /api/settings` returns 400 for such `human_name`.
- Startup logs `[env] PORT not set, falling back to 3000; check <file>` to stdout **and** stderr when PORT is missing/unusable. Default behavior unchanged.

**Mutation worktrees:** copy `.env` into the worktree, never symlink it.

### 5. Test Rows Left in the Live DB from a Worktree (2026-10-22)
**Symptom:** After a review run, the live DB had `__cascade-*` rooms, `__scope-wa__` connections and `__cascade_test_global__` settings.

**Cause:** the reviewer's worktree had `db/stoa.db` symlinked to the live DB and ran `test.js` directly with `STOA_TEST=1`. Integration tests that INSERT through `require('./db')` wrote to the live file, while their cleanup went through the test server, so the rows stayed.

**Fix (branch improvement/test-db-guard):**
- `run-tests.js` writes a random token into its DB copy (table `stoa_test_marker`, which only exists in copies) and passes it as `STOA_TEST_DB_TOKEN`.
- `test.js` refuses to run unless `DB_PATH` is set, does not resolve (through symlinks) to the repo's `db/stoa.db`, and holds the matching token. The repo-path check runs before the DB is opened. The token check opens the DB read-only. A path check alone can be bypassed by any new symlink or path; the token can't be satisfied by the live DB.
- From a worktree without `db/stoa.db`, `run-tests.js` copies the DB and `.env` from the main worktree (`git rev-parse --git-common-dir`). Nobody needs to link the live DB anymore.
- The copy also sets `mcp_servers.enabled=0` (except slug `stoa`, the built-in row): a live server with `default_access='all'` showed up in the MCP policy tests' tool lists and made real upstream calls.


### 6. Agents Crash-Looped After `dist/stoa.js` Vanished on a Live Server (2026-11-13)
**Symptom:** Kira and Probe coder restarted hundreds of times with `MODULE_NOT_FOUND ./lib/...`.

**Cause:** the server built `dist/stoa.js` once at startup (`agentBundleReady`). When the bundle was deleted later, `clientFilePath('stoa.js')` fell back to the raw `stoa.js` source, the manifest offered its hash, and agents installed a file that requires `./lib/*` they do not have. The agent only compared the hash before overwriting itself.

**Fix (branch bug/update-guardrail-dist, task #16):**
- Server: `agentBundleStatus()` re-reads `dist/stoa.js` on every `/api/client/manifest` and `/api/client/file/stoa.js` request and rejects it when missing, empty, without `CLIENT_VERSION`, failing a compile check (`vm.Script` over `Module.wrap`, never run; verdict cached by content hash), or requiring relative modules other than `./claude-session` / `./codex-session` (`lib/agent-bundle-check.js`). A failed esbuild at startup rejects for the whole boot, because the previous boot's bundle is still on disk. Rejected → manifest omits `stoa.js` (agents stay on their version), file endpoint 503. The raw source is never served; `SAFE_CLIENT_BUNDLE` (downgrade guard baseline) is only taken from a bundle that passed. One log line per distinct failure, one on recovery. Install scripts download through the same endpoint (`curl -f` + `set -e`, `Invoke-WebRequest` + `Stop`) so a fresh install aborts instead of installing source.
- Agent (`checkForUpdates`): after the hash check, writes `<base>.new.js`, runs `node --check` in a child process (30 s timeout) and, for `stoa.js`, the same relative-require check. Failure → temp file deleted, running file untouched, no restart, and that manifest hash is remembered (`rejectedUpdates`) so it is not downloaded again until the server publishes a different hash. Success → old file copied to `<name>.bak`, then atomic rename.

**Not a finding:**
- No automatic rollback after a crash on restart: the rollback code would live in the very file that fails to load (the incident crashed at `require` time, before any agent code ran); doing it right needs a separate launcher in front of pm2. Verification before overwrite covers the incident's failure class; `.bak` is there for a manual rollback.
- No WS report of a rejected update to the server: no light channel exists, and the agent log line plus the server's own withheld log cover diagnosis. The rejected hash is in memory only: a restart retries it once.
- Files are verified and installed one by one (same as before): a rejected `claude-session.js` does not block a valid `stoa.js`.

---

### 7. Sub-Agent Session Compacted in a Loop, Marker Named the Parent (2026-11-24)
**Symptom:** 409 "Ara · session compacted" markers in 95 minutes in one thread. The compacted session was the sub-agent Hugo's, whose 280 KB system prompt kept every session above the auto-compact threshold even right after `/compact`.

**Cause:** (a) stoa.js auto-compacted again after every run because nothing checked whether the previous compact had brought the session under the threshold. (b) server.js handled sub-agent compact events as the parent's: marker named the parent agent, failure cooldown read/written only on the `sub_agent_id IS NULL` row, `context_tokens_used` reset for every session of the parent in the thread, and the parent and sub-agent shared one `pendingCompacts`/`recentCompacts` key.

**Fix (branch bug/sub-agent-system-prompt-cap, PR #297):**
- stoa.js `finishCompact` (all three compact paths): truncates, then measures the resumed session file. Still above `AUTO_COMPACT_THRESHOLD` → `lib/compact-guard.js` pauses that session key for `COMPACT_INEFFECTIVE_COOLDOWN_MS` (default 6 h) and the agent sends one `compact_ineffective` `{ room_id?, thread_id, sub_agent_id, claude_session_id, size_kb, threshold_kb, paused_until }`. `shouldAutoCompact` (post-run check + 60-min sweep) skips a paused key. A compact that shrinks the session clears the pause; keys that shrink are never paused. Manual compact bypasses the pause. The pause lives in agent memory: an agent restart allows one more attempt (and one more report).
- server.js: every compact event resolves `sub_agent_id` through `resolveCompactSubAgent` (`sub_agents.parent_actor_id` = sending agent). A sub_agent_id that is not the sender's (or not a positive integer) drops the event — no fallback to the parent's row. Session writes use `sub_agent_id IS ?`. Keys come from `compactKeyFor(room, thread, subAgentId)` (`room:thread:sa<id>` for sub-agents); `parseCompactKey` for restore/disconnect; thread detail `is_compacting` also reports a pending sub-agent compact. Markers and `system_event` use the sub-agent label. A sub-agent compact does not broadcast `context_update` (the context bar tracks the parents' own sessions). `compact_error` writes the 30-min cooldown even without pending state. `compact_ineffective` writes the pause (bounded to now..+24 h) and the reason into `compact_failure_cooldown_until` / `compact_failure_error` of that session row and one system_event marker.

**Not a finding:**
- Parent and sub-agent compacting the same thread at once share the thread's progress bar in the UI (`compact_start`/`compact_done` carry `thread_id` only): the first `compact_done` hides the bar while the other still runs. Markers, cooldowns and DB state are per session; only the transient bar is shared.

---

## Design Constraints

### 0. max_concurrent > 1 — No Workdir File Lock
**Decision:** When `max_concurrent` is raised above 1 (default: 1), threads in different Stoa threads but the same workdir can run git or edit files simultaneously. No file lock or coordination is added.

**Why:** Single-user design; each thread is expected to own its workdir. The default of 1 is safe for all cases. Users who raise the limit are expected to either work on different workdirs or accept the race risk.

**Implication:** Keep `max_concurrent = 1` for rooms where the agent edits shared code or runs git. Assign separate workdirs per thread to safely run parallel.

---

### 1. No Real-Time Collaboration Editing
**Not Supported:** Multiple users editing same message simultaneously (CRDTs, OT).

**Why:** Single-user design. If you share access, last-write-wins.

---

### 2. No End-to-End Encryption
**Not Supported:** Messages stored in plaintext in SQLite.

**Why:** Single-user on trusted machine. If you need E2EE, encrypt DB at filesystem level (LUKS, FileVault).

---

### 3. No Native Mobile App
**Not Supported:** iOS/Android native apps.

**Why:** PWA (Progressive Web App) via browser is sufficient for mobile access. Native app = 2x maintenance burden.

---

### 4. Claude Models Come From the CLI Binary Scan
**Decision (2026-11-10):** Claude models are synced from each agent's binary scan into `harness_models`, like Codex models from `codex debug models`. `ANTHROPIC_MODELS` is only the baseline that is always offered. The custom-model feature is retired (models a CLI release brings are not "custom").

**Why:** Claude CLI has no model-listing command, but its binary embeds the IDs it knows. A model added via an update shows up after the CLI update (Settings → Agents → Update), no Stoa PR.

**Implication:** A scan also returns legacy IDs; versions older than the oldest built-in of a family are skipped. A future family not in `ANTHROPIC_MODELS` is taken whole.

---

### 5. Models Are Never Removed for Being Absent From a CLI List
**Decision (owner, 2026-11-10):** A model missing from a CLI's list may still be usable. Lists only add (`listed: false` marks absence). The only way a model disappears is per agent, after a real run failed with "unknown model" (`agent_model_failures`), until that agent's CLI version changes.

**Not a finding:** `syncHarnessModels` never sets `is_active=0` — on purpose.

---

### 7. Task Board — Stop and completion_mode Are Human-Only; Agents Play/Pause, Set Concurrency, Start and Confirm Cards
**Decision (2026-11-12, superseded in part on 2026-12-02):** Runner play/pause/stop and changing concurrency were HTTP-only and human-only (`isHuman(who)`), with no MCP tool.

**Owner decision (2026-12-02, task #50):** agents may play and pause the runner and change its concurrency: MCP `stoa__task_runner` (`action: play | pause`, `concurrency: 1-5`, at least one; concurrency applied first) and the agent-secret REST routes `POST /tasks/runner/(play|pause)` + `PATCH /tasks/settings` (`lib/agent-scope.js`). Both paths run the same `runner.play/pause` and `core.updateSettings`. Still human-only:
- Stop (`runner.stop` → 403; `/tasks/runner/stop` is absent from the agent scope): it aborts running turns, other agents' work included.
- `completion_mode` (`updateSettings` → 403 for an agent, even with a valid concurrency in the same body): it decides how an agent's own runs end.

Each agent change posts a `system_event` notice ending in ` · tasks` (kept by the feed/history filters in `lib/room-messages.js`), e.g. `A (sub-agent probe) paused the task runner · tasks`. The name comes from the caller's ids: its participant row (`actor_id`) and its own sub-agent (`sub_agent_id` + `parent_actor_id`), never a lookup by name. No notice for the owner (it made the change) or when nothing changed (play while running, pause while paused, the same concurrency).

Archived room: play / concurrency → 423 for everyone; pause stays allowed (halt flag) for the owner and agents; stop for the owner only.

**Owner decision (2026-11-12, after #250):** agents may do the rest. An agent moves an idle Backlog card to `ongoing` to work on it itself (`claim()`: event `claimed`, `claimed_by_actor_id` / `claimed_by_sub_agent_id`, no thread), and moves a card out of Awaiting (event `confirmed` with the agent as actor). The owner still starts cards only with Play (a human move to `ongoing` → 409); the UI drag is unchanged.

**Not a finding:**
- A claimed card is not capped by the room's concurrency (the agent chose to work on it) but takes a slot, so the runner starts fewer cards.
- The runner's no-reply / quiet-thread check and the startup reaper skip claimed cards: no server turn carries them. Stop still returns them to Backlog.
- `claimed_by_*` stay on the card after its run (history, like `thread_id`); `runStart` clears them, and `checkWorking` decides by them only while the card runs.
- A running card moved by the agent working on it: `finished` = complete, `awaiting` = block, `backlog` = release (claimed cards only; a runner run would be picked again at once).
- Retry of a failed card is open to any room participant, human or agent (HTTP `retry` + MCP `stoa__task_retry`, both `core.retry`). Not limited to the agent that failed it: the card is idle afterwards and nobody works on it yet.

**Implication:** An agent that tries to call `POST /api/rooms/:id/tasks/runner/stop` with agent credentials gets 403; play / pause / concurrency succeed and leave a ` · tasks` notice.

---

### 11. Task Board — Restart Keeps Running Cards in Ongoing; Threads Persist Across Runs
**Decision (2026-11-16, task #26):** Server restart no longer returns runner cards to Backlog. Cards stay in Ongoing with their column, status, `thread_id`, and `message_id` unchanged; no event is written. The runner turns off; the owner presses Play to restart it.

**Why:** Returning cards to Backlog on restart lost their thread context and caused double-work if the agent had already finished the task (the restart just missed the final reply). Keeping them in place lets the agent's self-healing recovery (card 3/3) continue in the same thread, and if recovery never comes the grace period catches it cleanly.

**Grace period (`restartGraceMs`, env `TASK_RESTART_GRACE_MS`, default 10 min):** while recovering, the quiet-thread / no-reply / `maxMs` checks are skipped. Activity in the thread (a new agent reply, or the thread becoming busy) ends the grace. No activity before the grace expires — behavior is mode-dependent (completion mode read live at expiry):
- `quiet` mode → `returnToBacklog(RESTART_UNRECOVERED)`: the card goes back to Backlog, idle, with the reason in a `stopped` event; its thread stays linked.
- `agent` mode → card removed from `recovering`, stays in Ongoing; the `AGENT_UNDECIDED` / `maxMs` clock starts from that point. Rationale: in agent mode the thread may be intentionally quiet for a long time (agent waiting on a background job or deploy on another machine — exactly the incident thread 71454). Sending it to Backlog would interrupt valid in-progress work; the existing `AGENT_UNDECIDED` safety net catches true abandonment.

**Thread persistence across runs (`KEEP_THREAD` SQL, `lib/room-tasks.js`):** `runStart` and `claim` keep `thread_id` / `message_id` when the root message still exists (checked with a subquery). The runner's `dispatch` now takes a `threadId` and posts the task message as a reply there (`server.js handleHumanMessage`), so the agent has prior context. `runAttach` only writes `thread_id` / `message_id` when the card started without one (condition: `thread_id IS NULL`). `lastReply` only counts agent replies after the current run's task message (the latest `messages.id` with `task_id` in the card's thread), preventing a quiet-mode finish from the previous run's reply.

**New thread only when:** (a) the root message was deleted (KEEP_THREAD check fails → NULL), or (b) `stoa__task_retry` was called (clears `thread_id` / `message_id` explicitly in `retry()`).

**Not a finding:**
- `returnToBacklog(roomId, taskId, reason)` on the runner validates `reason` (string, 1–1000 chars, trimmed): returns 400 for empty/too-long, 409 if the card is not running or belongs to another room. It does not abort a running turn — callers use it only when the thread is idle.
- Grace is in-memory only: a second restart before the first grace expires resets it (`reap()` runs again, `until` is refreshed). No persistent state needed; a double-restart is treated as a new interruption.
- A card whose root was deleted gets a new thread on the next run. That is consistent with `task_retry` and expected: the old thread no longer exists in the room.

---

### 8. Task Rank Uses Fractional Indexing — Not Integers
**Decision:** Card order in Backlog/Awaiting uses a floating-point `rank` column. `placeRank` computes midpoints; a rebalance runs when gaps collapse to < 1e-10.

**Why:** Avoids renumbering the whole column on every drag. The rebalance is triggered lazily, not on every insert.

**Not a finding:** `db.prepare` inside `placeRank` is per-call, not cached — intentional since it's a cold path (called only on create/move, not reads).

---

### 9. Task Description: `<` in Inline Code Spans → `\<` in Composed Message
**Decision:** `inertHtml` (used in `composeTaskMessage`) escapes `<` as `\<` inside code spans/fences. This prevents Claude from treating the description's HTML as actual markup in the prompt.

**Why:** Descriptions are user-authored Markdown; raw HTML tags in them would otherwise be misread by the model as literal instructions.

---

### 10. Agent Thread Complete Waits for the Agent's Turn; Reopen Stays Human-Only
**Decision (2026-11-14):** `stoa__thread_complete` (separate from the task board) and `stoa__task_complete` never write the thread mark mid-turn. `lib/thread-complete-defer.js` keeps the request pending until the requesting agent's turn is over: the Stoa run ends, or, for a CLI turn that started on its own after a background task (no `activeSequences` entry, no run in flight), its `unsolicited` closing reply arrives with no background task left. A fallback timer (`THREAD_COMPLETE_SETTLE_MS`, 10 min, re-armed by the agent's posts in the thread) writes it when no closing reply ever comes.

**Why:** The mark covers the replies that exist when written; a newer reply reopens the thread (auto-reopen, owner decision). The old defer only waited on `activeSequences`, so a `task_complete` from a background wake-up was written at once and the agent's own closing report reopened it (thread 69571, card #18).

**Not a finding:**
- Pending requests are in memory: a server restart drops them and the thread stays open (as before the call). No migration on purpose.
- Agents can mark but never reopen; reopen (PUT `completed:false`) stays owner-only (`lib/agent-scope.js` does not list the PUT route). A human message in the thread or an owner mark/reopen cancels a pending agent mark.
- An agent mark can land up to `THREAD_COMPLETE_SETTLE_MS` late when the turn produced no closing reply: correctness (not reopened by its own reply) over latency.

---

### 6. Harness CLI Update Holds That Harness's Triggers
**Decision:** While `claude update` / `codex update` is pending on an agent, new triggers for that harness wait in the agent queue. npm rewrites files in place, so a run starting mid-install could hit a half-written CLI; waiting also lets `waiting_idle` end under steady traffic. Other harnesses keep running. A restart requested meanwhile waits for the update (an interrupted install can leave the CLI broken).

---

## Migration Gotchas

### Immutable Migrations
**Rule:** Never edit a migration file after it's been applied.

**Why:** `migrations` table tracks by filename. Editing = inconsistent state across deployments.

**If you made a mistake:** Create a new migration to fix it.

---

### Schema Drift
**Symptom:** `schema.sqlite.sql` doesn't match actual DB schema.

**Cause:** Someone manually ran `ALTER TABLE` without creating migration.

**Fix:** 
1. Compare `schema.sqlite.sql` vs `PRAGMA table_info(...)`
2. Create migration to sync
3. Update `schema.sqlite.sql`

---

### No `db.prepare` at Module Level in server.js
**Rule:** Module-level code in `server.js` runs before `runMigrations` (which also applies the schema on a fresh DB). A top-level `db.prepare` on any table crashes a fresh install with `no such table`. Keep the SQL as a constant and prepare it inside the handler.

**Why tests missed it once:** run-tests uses a copy of the live DB, where every table already exists. The test "server boots from an empty DB" now covers this by spawning `server.js` against an empty `DB_PATH`.

---

## Test Coverage Exclusions

### Endpoints Without Tests
**Documented in `.claude/CLAUDE.md`:**

| Endpoint | Reason |
|----------|--------|
| `POST /api/automations/slack/connect` (success case) | Needs valid Slack token |
| `GET /api/workspace/file` | Needs active agent + real file |

**Status:** Intentional. Testing these requires external services.

---

### Flaky Tests

**Known:**
- `Thread — GET /rooms/:id/messages default scope=roots-only` — fails consistently due to test data isolation: earlier thread tests create replies with `state='complete'` that appear in roots-only query results. Pre-existing, not caused by any specific PR. Track separately for fix.

**If you see new flaky test:** File bug, investigate root cause.

### Model `tools:false` Means No Tools At All (DeepSeek DSML leak)

`cached_models[].tools === false` makes the agent run the CLI with `--tools ""` and skips the MCP token, so the model gets zero tools. DeepSeek on Netra (`api_format: 'openai_chat'`) then wrote its native tool-call markup (`<｜DSML｜ calls>…`) as reply text and the turn ended with nothing run. Root cause: model discovery/health probed Ollama's `/api/show`, which OpenAI-compatible platforms lack, and the failed probe was stored as `tools:false`. `probeCapabilities` now skips `/api/show` for `openai_chat` and treats any failed or unreadable probe as unknown (`tools:true`); `tools:false` only comes from an `/api/show` answer whose `capabilities` lack `tools`. Models stored before the fix keep their old flag until the platform's models are fetched again.

---

## Security Notes

### Agent Secret Storage
**Current:** SHA-256 HMAC with hardcoded salt (`'stoa'`).

**Limitation:** Salt is in source code. If attacker has DB + source → can brute-force secrets.

**Mitigation:** Use strong random secrets (32+ chars). Change salt in production.

---

### Trust Proxy Design (R20 — public exposure hardening)
**Decision:** Client IP and HTTPS flag are only derived from proxy headers when the socket IP is in `STOA_TRUSTED_PROXIES` (default: loopback only).

**Why:** Prevents IP spoofing via `X-Forwarded-For` and `X-Forwarded-Proto` from untrusted clients. Required for correct rate limiting, CSRF, and Secure cookie behavior behind a public reverse proxy.

**Implication:** Self-hosters running behind nginx/Caddy on VPS must set `STOA_TRUSTED_PROXIES` to their proxy IP(s). Do not flag `clientIp()` or `isHttps()` as potentially spoofy — the guard is in `lib/net-trust.js`.

---

### Signed File URLs (R20)
**Design:** `/uploads/*` and `/connector-media/*` are no longer public. External access (agents on remote machines, Slack/email automations sending media links) uses signed URLs: `?exp=<unix_seconds>&sig=<hmac>`.

**TTL:** Default 7 days, max 8 days (`exp <= now + 8 days`). Sig = `HMAC-SHA256(signingKey, 'file|' + pathname + '|' + exp)`.

**Why:** Files could contain sensitive data (WA media, uploaded documents). Signed URLs tie access to a time window without requiring a session.

**Implication:** Any code path that sends file URLs to agents or external services must call `signFileUrl()`. Browser access still works via same-origin session cookie — no change for UI.

---

### Upload Orphan GC + Upload Dirs (R18)
**Design:** `gcTick()` (scheduler loop, every 6 h, first tick right after boot) deletes files in `UPLOADS_DIR` that no message/avatar references (`lib/upload-gc.js`). Files younger than `UPLOAD_GC_GRACE_MS` (24 h) are never orphans.

**Why the grace period:** an agent uploads first (`/api/upload/raw`) and the message carrying `attachments` is written only when its turn completes — a tick in between used to delete the fresh file.

**Why the dirs are env-overridable (`STOA_UPLOADS_DIR`, `STOA_CONNECTOR_MEDIA_DIR`):** the test server used to share the repo `uploads/`. Its GC compared the live files with the DB copy (copied without `-wal`, so recent messages were missing) and deleted live attachments (2026-10-26, msgs 45023/45265). `run-tests.js` now points both at temp dirs and fails the run if a live upload disappears. Never point a throwaway server at the live dirs.

**Throwaway servers — isolate DB_PATH AND all three file dirs (2026-11-19 incident):** every file in `data/skill-blobs` was deleted in one sweep while the DB rows stayed (skills listed 26/59/25 files, `skill_use` returned `dir: null`). Likely cause: `.claude/tools/screenshots/capture.js` booted a demo server with its own `DB_PATH` but the default blob dir; its first `gcTick()` saw no `skill_files` rows and removed every blob. Rule: any server started with a non-default `DB_PATH` must also set `STOA_UPLOADS_DIR`, `STOA_CONNECTOR_MEDIA_DIR` and `STOA_SKILL_BLOBS_DIR` to temp dirs (`run-tests.js` and `capture.js` do). Two backstops if a script forgets:
- `lib/gc-isolation.js` `sharedLiveDirs()`: with `DB_PATH` off the default and a dir still at its default, `server.js` logs one `[gc] DB_PATH is isolated but ...` warning and skips the upload GC (`auditUploads`, daily `cleanupUploads`) and/or `skills.gc()` for that dir. The live install (no `DB_PATH`, or `DB_PATH` = `db/stoa.db`) is unaffected.
- `skills.gc()` returns 0 and logs `[skills-gc] skipped` when `skill_files` is empty but the dir holds blobs. Trade-off: blobs of the very last deleted skill stay on disk until another skill exists — a small leak, never a wipe.

---

### Ollama Proxy Token (R20)
**Old format:** `stoa-proxy:<platform_id>` — no secret, trivially forgeable.

**New format:** `stoa-proxy:<platId>:<actorId>:<sig>` where `sig = HMAC-SHA256(signingKey, 'proxy|platId|actorId|sha256(actor.secret))`.

**Why:** Old format allowed any client to proxy arbitrary Ollama requests through Stoa. New format ties the token to a specific actor's secret — rotating or deleting the actor invalidates the token automatically.

**Implication:** Ollama sessions started before the server upgrade may need to be re-triggered. Do not flag the bearer verification block as redundant — bypass in `requireAuth` is intentional (SDK doesn't send cookies), but the handler itself verifies before reading the body.

---

### Device Cookie for Rate Limit Exemption (R20)
**Cookie:** `stoa_device = <userId>.<issuedAt>.<hmac(signingKey,'device|'+userId+'|'+issuedAt)>`, HttpOnly, SameSite=Lax, Max-Age 180 days.

**Purpose:** Distinguishes a known device from a fresh attacker IP. When an email is under brute-force from many IPs, only the known device (holding a valid `stoa_device` for that user) is exempt from the per-email lockout. IP-based lockout still applies to the device's IP independently.

---

### Install Token Required for Agent Install (R20)
**Old behavior:** `GET /install.sh` was public — anyone who could reach the server could install an agent.

**New behavior:** `GET /install.sh?token=<t>` — token must be generated by a logged-in human (`POST /api/agent/install-token`). Token is 64-char hex, valid 10 min, one-time use. Script without valid token returns `exit 1` with a clear error message.

**Why:** Public install endpoint let any network-reachable client register agents and obtain agent secrets, giving full API access.

---

### Agent Secret Scoping (R21)
**Decision:** Agent secrets (`x-agent-id` / `x-agent-secret`) are restricted to a least-privilege allowlist (`lib/agent-scope.js`). Before R21, a valid agent secret had near-admin access to the full API — identical to a human session.

**Risk it closes:** Prompt injection via untrusted content (WhatsApp, email, Slack, web) could cause an agent to curl admin endpoints (delete rooms, read settings, generate install tokens, etc.).

**Implementation:** `matchAgentRoute(method, pathname)` in `lib/agent-scope.js` returns `{scope, id}` (+ `subAgent: false` on routes refused to a sub-agent credential) or null. Scope checks are: `room` (participant check), `self` (actor id match), `sub-agent` (ownership), `connection` (automation feed), `automation` (automation targets agent's room), `any` (valid agent sufficient). Non-matching requests → `403 {error:'agent_scope_denied'}` + one log line.

**Escape hatch:** `STOA_AGENT_SCOPE=off` on server (warning logged at boot). Not gated by request headers — cannot be spoofed.

**Implication:** Do not flag `requireAuth` agent bypass as "agent has full access" — that was closed in R21. When auditing, check `lib/agent-scope.js` for allowlist coverage instead.

### Cross-Room Read + Sub-Agent REST Credential (2026-11-01, owner decision)
**Decision:** Agents and sub-agents may read messages/threads of other rooms they belong to (MCP `room_id`, `stoa__rooms_list`). Archived rooms are NOT readable that way (owner). Sub-agent sessions no longer get the parent's `STOA_SECRET`: they get a per-sub-agent credential (`lib/sub-agent-credential.js`) limited to rooms the sub-agent is linked to and to what its MCP session may do.

**Why stateless HMAC instead of a token table:** stable value → session env unchanged between triggers (no respawn, see MCP token TTL below); revoked by deleting the sub-agent or rotating the parent's secret; no migration.

**Limit (do not flag as a bypass):** the sub-agent has a shell on its parent's machine — the parent's agent config (with the real secret) is readable there. This narrows the official path (env + API), it is not an OS sandbox. `STOA_AGENT_SCOPE=off` lifts sub-agent limits too (same escape hatch).

**Archived = not readable, everywhere (owner, 2026-11-01):** routes flagged `read: true` in `lib/agent-scope.js` (GET room messages / threads / thread) refuse an archived room for the parent's secret and the sub-agent credential; the MCP read tools refuse it too, the session's own room included. Other routes (proactive message, email-reply, upload, room memory, schedules, MCP `message_send`) keep their master behavior (`canReach(..., {includeArchived: true})`): the scope adds no archived check there. Posting itself is still refused by `lib/room-messages.js` (`400 room is archived`), exactly as on master. Not changed: agent_search WS and the prompt history builder (context the server injects, not a read the agent asks for).

### Agent Automation Access (R21 extension — PR #171)
**Decision (owner):** Agents can create, update, and delete automations, but only targeting rooms they are participants of. Scope `automation` was added to cover PATCH/DELETE by automation id.

**Rationale:** Workspace owner explicitly requested this so agents can set up automations on their behalf (e.g., "Ara, create an automation for email from client X"). Alternative (session-only) would require the human to do it manually.

**Risk mitigation:**
- `target_room_id` is validated against participant membership on POST and PATCH — an agent cannot create or move an automation to a room it doesn't belong to.
- `GET /api/automations/connections` strips credential/token fields; agents receive only `id`, `name`, `provider`, `status`.
- Every agent create/update/delete posts a permanent system message in the target room (suffix `· automation`) — the owner sees all changes live and can revoke them.
- Connection create/edit/delete, test-email, and Slack connect remain session-only (human login required); agents cannot touch credentials.

**Do not flag** the automation routes in `lib/agent-scope.js` as "agents have admin automation access" — the handler-level participant check is the enforcement layer, not scope alone.

### Agent Scheduled-Trigger Access (2026-10-24, owner decision)
**Decision:** Agents can list/create/update/delete scheduled triggers of rooms they are in (`/api/rooms/:id/schedules*`, scope `room`), so the owner can ask an agent to set one up.

**Risk mitigation:** `target_actor_id` must be an AI participant of the same room; schedule ids only resolve inside their room (cross-room id → 404); 20 per room cap; interval floor 5 min; every agent change posts a permanent ` · schedule` notice. The scheduler never interrupts: target busy in the room → `agent_busy` skip.

**Do not flag:** the doctor `overdue` check lives in `lib/schedule.js diagnoseSchedule` (unit-tested) because an overdue row is claimed by the 1 s test loop before an HTTP test could observe it.

**MCP tools (2026-10-24, owner request):** the same operations are built-in MCP tools `stoa__schedule_*`, so agents find them without reading docs. Consequence: `mcpTokenForTrigger` no longer waits for an installed MCP server — every tool-capable session gets a token and the `stoa` MCP config. Sessions created before this change get a new env once and respawn on their next trigger (one-time). Built-ins keep their own guard (room from token, participant re-check, same core as the HTTP API), the same as the agent-scope `room` rule for `/api/rooms/:id/schedules`. Since 2026-11-01 they are also behind the owner's MCP policy (row `stoa`, default_access 'all'); REST endpoints are deliberately not (owner decision).

---

### MCP Gateway — Token Without TTL (design decision, PR #186 audit INFO 2)
**Decision:** MCP session tokens have no expiry (revoked only when agent/sub-agent/room deleted).

**Rationale:** A token with TTL would expire mid-session, forcing a new token to be injected into the agent's env. Changing env causes session restart (`needsEnvChange` check in `stoa.js`), violating session persistence. Token lives only in agent process env (never in argv, never in API responses), scoped to `(actor, room, thread, sub_agent)`, stored as SHA-256 hash.

**Audit note:** Do not flag as "no TTL = infinite validity". The token cannot be extracted from the process env of a running agent by any API. If the agent process is compromised, the token is only useful for that agent's own MCP scope — no cross-room or cross-agent access.

---

### MCP Gateway — No Private IP Blocklist on HTTP Upstream URL (design decision, PR #186 audit INFO 1)
**Decision:** `validateUrl` in `lib/mcp-upstreams.js` checks protocol (http/https) and embedded credentials only — does not block private/internal IP ranges.

**Rationale:** Owner-only endpoint; single-user system. Connecting to `localhost` or LAN addresses is a legitimate use case (local MCP server). Note is marked "Not a finding." inline in `lib/mcp-upstreams.js`.

**Audit note:** If Stoa becomes multi-user, add SSRF protection (private IP blocklist + DNS rebinding guard). For now, do not flag.

---

### MCP Tool Output — Prompt Injection Risk
**Risk:** Tool results (e.g., Slack messages, Notion page content) are injected into the agent's context. A crafted document could attempt to hijack the agent.

**Mitigations in place:**
- `requires_approval` flag for write tools (owner reviews before execution)
- Rate limit per tool to cap blast radius
- `args_preview` in `mcp_calls` is redacted (keys containing token/secret/password → `***`)
- Owner can disable individual tools or entire servers instantly

**Implication:** High-trust MCP servers (read-only Notion, documentation lookups) are low risk. Write-capable servers (GitHub PR creation, Slack messages) should always have `requires_approval` or strict access policy.

---

### Cloudflare Access Service Token for Agents (R21)
**Decision:** `lib/cf-access.js` adds optional CF Access service token support for agents connecting through a Cloudflare Access-protected domain (use case: agents on machines without Tailscale).

**Design — token isolation:**
- Headers sent **only to the Stoa origin** (origin comparison in `cfHeadersFor`)
- Child sessions (Claude Code, Codex) use a loopback forward proxy (`startCfForwardProxy`) that injects the CF headers — token never enters child env or their prompts
- CF env vars deleted from `process.env` after reading — children don't inherit

**Design — proxy security:**
- Binds `127.0.0.1` only; random path prefix (only handed-out URLs can use it)
- Absolute-form and CONNECT requests refused
- Body capped at 25MB; hop-by-hop and CF headers stripped from incoming requests
- No logging of header values or secrets

**Zero regression guarantee:** When `STOA_CF_ACCESS_CLIENT_ID` / `STOA_CF_ACCESS_CLIENT_SECRET` are not set, code paths that attach headers are never reached and child sessions receive the normal `STOA_URL` value.

**Implication:** Do not flag loopback proxy as "open proxy" — it only forwards to the Stoa origin (enforced by `target.origin !== upstream` check) and is unreachable from outside the machine.

---

### SQL Injection
**Mitigation:** All queries use prepared statements (`db.prepare(...).run(...)`).

**Exception:** Dynamic table names (sanitized with allowlist).

**Audit:** Search codebase for string interpolation in SQL → none found (as of last audit).

---

### XSS
**Mitigation:** 
- User input rendered via `marked.js` (markdown parser with sanitization)
- No `eval()` or `innerHTML` with unsanitized input

**Audit:** Manual review of message rendering code. No known XSS vectors.

---

### Path Traversal
**Mitigation:**
- All file paths sanitized with `path.basename()` before filesystem access
- Agent workdir paths validated on registration

**Audit:** Search for `../` in file path handling → all blocked.

---

### HTML attachment preview (`?view=1`) — sandbox boundaries

**Design:** `.html/.htm` with `?view=1` is served inline under `CSP: sandbox allow-scripts; default-src 'none'; ...` (opaque origin: no Stoa cookies, storage, API, or network egress via fetch/XHR/img/etc.). Every Stoa response also carries `frame-src 'self'`, so the preview iframe cannot navigate itself to another origin (meta refresh, `location=`, link click) — a page's own `default-src` does not cover navigation; only the embedder's `frame-src` does. Verified in Chrome: canary got 0 hits with `frame-src 'self'`, 3 hits without it. Same-origin PDF iframes are unaffected.

**Known limit (do not flag):** "Open in new tab" loads the page top-level. It stays opaque-origin (no cookies/storage/API, no fetch egress), but nothing can stop a top-level document from navigating its own tab (`location=`, meta refresh) to an external site — that is equivalent to the user opening an untrusted link. Accepted: the user chose to open the uploaded file in its own tab.

**Known limit — keyboard after clicking inside the preview (do not flag):** once the user clicks inside the HTML preview iframe, focus moves into that cross-origin (opaque) document, so Esc and the Left/Right arrow keys go to the iframe, not the dialog — the dialog stays open and prev/next keys do nothing. Close with the X button or a backdrop click; use the on-screen arrows to switch files. Browser behaviour for cross-origin frames; accepted by Ara (2026-11-19, task #40). Do not add focus-stealing tricks (blur/refocus timers, postMessage key relays) to work around it.

**Do not** add `allow-same-origin` to the CSP or the iframe, and do not add non-self origins to `frame-src` without re-checking this.

## Performance Notes

### Large Room Scalability
**Tested up to:** 10k messages per room.

**Performance:**
- Message load: ~50ms (indexed query)
- Search: ~100ms (FTS5)
- Render: ~200ms (DOM manipulation)

**Bottleneck:** Frontend rendering for 1000+ messages at once.

**Mitigation:** Lazy load messages (batches of 50).

---

### Concurrent Rooms
**Tested:** 20 active rooms (20 AI sessions, 5 agents).

**Performance:**
- Server memory: ~500MB
- CPU: ~10% idle, ~50% during concurrent AI responses

**Bottleneck:** Claude API rate limits, not Stoa server.

---

### 5. Threading — Parallel Git Operations Risk
**Decision:** Accept risk of two threads editing same workdir + git simultaneously.

**Implications:**
- Two threads in same room using same workdir can cause git conflicts (branch overwrite, mixed commits)
- Already possible today with sub-agents running in parallel

**Mitigation:** Prompt instructs agents to check `git status`/branch before git actions. Backlog: git worktree per thread (`.stoa-worktrees/<thread_id>`).

---

### 6. CLAUDE.md Import — Git-Tracked Files Not Imported
**Decision:** CLAUDE.md files tracked by git are never imported to room system_prompt, never cleared.

**Why:** Avoid diff in user's repo. Claude Code already loads CLAUDE.md from disk — importing creates duplicate instructions.

**Implication:** User must manually set system prompt for rooms using git-tracked CLAUDE.md workdirs.

---

### 8. Knowledge Documents — Document Nodes Are Isolated From Conversation Nodes

**Decision (Knowledge 3/6):** Document nodes are never candidates for merge during conversation extraction (Knowledge 2/6). `candidatesFor` and `store()` in `lib/knowledge-extraction.js` skip any active node that has at least one `knowledge_sources` row with `document_id IS NOT NULL` (`nodeHasDoc`).

**Why:** If document nodes were merge targets, a re-ingest would overwrite conversation summaries (the document's content would be treated as an update to what the conversation said). Conversely, conversation extraction attaching a source to a document node would corrupt the document's section tracking on re-ingest.

**Edges are still allowed:** a document node and a conversation node can be linked by an edge (cosine ≥ `KNOWLEDGE_EDGE_SIM`). Only merge is blocked.

**Implication:** Do not flag `nodeHasDoc` or the extraction exclusion as "over-cautious" — the isolation is load-bearing for re-ingest correctness.

---

### 9. Knowledge Documents — SECTION_MAX Is Derived From MAX_TEXT

**Decision:** `SECTION_MAX` in `lib/knowledge-documents.js` is computed as `MAX_TEXT - TITLE_MAX - 1` (1879 chars), where `MAX_TEXT` is imported from `lib/semantic-index.js`. This ensures the embedded text (`title + "\n" + summary`) always fits within the semantic index's read window.

**Why:** The semantic index only reads the first `MAX_TEXT` characters of a node's concatenated title and summary for embedding. A section longer than `SECTION_MAX` would have tail content that is invisible to semantic search — it would be stored but never retrievable via search.

**Consequence:** A document that could previously hold sections up to ~4000 chars now has them split at ≤1879 chars. Scrubbing runs before splitting, so a secret token cannot straddle a split boundary and leak through partial redaction.

**Not a finding:** `SECTION_MAX` is not hardcoded — it tracks `MAX_TEXT` automatically. If the semantic index limit changes, section splitting adjusts without a separate edit.

---

### 7. Hybrid Search — Local Embeddings, Best Effort
**Decision:** Semantic search uses a local ONNX model (`Xenova/multilingual-e5-small` q8 via optional dependency `@huggingface/transformers`), never a paid API. Brute-force cosine over an in-memory index in a worker thread (`lib/semantic-worker.js`); no vector extension. GET /api/search `mode=hybrid` (default) fuses FTS + vector ranks with RRF; `match` = keyword|semantic|both; header `X-Stoa-Search-Semantic: 1|0`.

**Why:** Owner rejects pay-as-you-go APIs. 25k messages × 384 floats ≈ 40 MB, query 5–120 ms on M4.

**Implications / gotchas:**
- Semantic is best effort: model loading/failed/missing dependency/`STOA_SEMANTIC_SEARCH=off`/4 s timeout → keyword result, still 200. Status: GET /api/search/status.
- First start downloads ~130 MB into `models/` (`STOA_MODEL_DIR`, gitignored); full backfill of ~26k messages ≈ 25 min at ~1 core (sleeps as long as each batch took). Server+worker RSS ≈ 600 MB while backfilling.
- Never `worker.terminate()` the embedding worker while it is inferring: onnxruntime-node aborts the whole process (`libc++abi: Napi::Error`). It is only terminated after it reports `fatal` (idle). Plain process exit is fine.
- e5 cosine scores are tightly packed (relevant ≈ 0.86, unrelated ≈ 0.80): no absolute threshold; semantic hits below best − 0.05 are dropped, max 20.
- Tests run with `STOA_SEMANTIC_BACKEND=hash` (set by run-tests.js): deterministic trigram hashing, no model. Keyword tests pin `mode=keyword`, because backfill timing would flip `match` between keyword and both. Real-model quality is not covered by automated tests (needs the 130 MB download) — measured manually, see ~/project/stoa-feature/search-hybrid.md.

---

## Future Improvements (Not Implemented)

### Virtual Scrolling
**Would help:** Rooms with 10k+ messages.

**Complexity:** Medium (need to track scroll position, render window).

---

### Message Search Filters
**Missing:** Filter by date, actor, room.

**Workaround:** Search syntax: `"query" room:general after:2024-01-01`

**Status:** Not implemented (FTS5 doesn't support structured filters out-of-box).

---

### Scheduled Automations
**Missing:** Cron-like triggers (e.g., "daily standup reminder").

**Workaround:** Use external cron + webhook.

**Status:** Planned (low priority).

---

### Multi-Connection Slack Pool
**Implemented:** Automations can use different Slack connections.

**Missing:** Round-robin or failover logic.

**Status:** Single connection per automation (manual selection).

---

### Static identity / sub-agent system_prompt live in the system prompt (task #45)

**Problem (2026-11-24, Hugo):** `server.js` put `identityLine` (identity, role, purpose, the sub-agent's whole `system_prompt`, output rules) into `fullPrompt`, the turn prompt, on every trigger. A resumed session therefore stored one full copy per run (Hugo: 249 user entries of ~297KB in an 86MB file). The CLI's `--append-system-prompt` was NOT the cause: it is written to the session file about twice in total.

**Decision:** for a client that advertises the `system_prompt_fresh` feature, `identityLine` is appended to the composed system prompt (and so enters `system_prompt_hash`) and is left out of the turn prompt. Older clients keep the old behaviour. Memory sections, history and the task stay in the turn prompt on purpose (they change per turn).

**Gotcha:** Claude Code (2.1.x) records the system prompt once per conversation and reuses it on every `--resume`, even when a later launch passes different text (`--system-prompt-snapshot`, default on) until a compact. A hash-change restart would therefore never apply an edited prompt. `stoa.js` passes `--system-prompt-snapshot off` (via `systemPromptFlags`) when `claude --help` lists the flag; older CLIs without the flag have no snapshot behaviour. Consequence: an edited prompt (room, agent, sub-agent, skill catalog) applies on the next run, and the prompt-cache prefix restarts at that point.

**Convention:** long reference material belongs in a file in the workdir, read on demand, not in `system_prompt`. Creating/updating a sub-agent whose `system_prompt` exceeds 16KB or 48KB returns a `warning` field (never a rejection; hard cap stays 64KB).

### Stale login session: env_unhealthy + Repair via `pm2 update` (task #47)

**Problem (2026-11-24):** WindowServer died, macOS started a new login session; the PM2 daemon and all agents stayed in the old one (`os.userInfo()` → "No user exists for uid 501", `/usr/bin/id` fails, Chromium and git over SSH break) while still looking online. The `com.PM2` launchd job does not help: its `pm2 resurrect` attaches to the old daemon that is still alive.

**Decision:** agents detect it with a canary (`lib/env-canary.js`), the UI shows a banner, and Repair runs `pm2 update` from the server (launchd = healthy session). Only agents on the server's own machine and under PM2 are repairable (since #48 regardless of the canary's verdict). Repair restarts EVERY agent of the machine; Aan accepted that (2026-11-24) over leaving broken agents connected, so there is no idle guard — the UI confirm dialog says so. Automatic repair (stage 3) is not built.

**What if pm2 is missing or `pm2 update` fails half way?** Missing → `failed` ("pm2 not found on this machine") before anything runs. Non-zero exit or 120 s timeout → `failed` with the reason, output tail in `logs/stoa.log`; the agents may be down at that point (pm2 already killed the daemon) and need a manual `pm2 resurrect`/`pm2 update` from a Terminal — the server never retries on its own. pm2 runs detached with a file (not a pipe) for output, so a server crash mid-update does not kill it. A success whose agent never reconnects becomes `failed` after 120 s.

**Gotcha — the canary must probe a NEW process (task #48, 2026-11-27):** in a real stale session the long-running agent process still got `os.userInfo()` right (cached lookup, verified via inspector on PID 72853) and `/usr/bin/id -u` still printed 501; only freshly spawned processes failed (`uv_os_get_passwd returned ENOENT`). The #47 canary checked only those two, so no banner ever appeared. It now spawns `process.execPath -e <probe>`; don't drop that child probe in favour of a cheaper in-process check. Because detection can still miss, Repair is also offered manually for every online local PM2 agent (header button), healthy or not — `not_unhealthy` is gone.

**Gotcha:** `machineIdentity()` (lib/harness-probe.js) reads the user via `osUser()`, which tolerates the `os.userInfo()` throw. Keep it that way: otherwise `agent_connect.machine` is null in a stale session and the agent is never `repairable`.

### Server memory is mostly the semantic search worker (task #51)

**Measured (2026-12-02, copy of the live DB, 62k vectors):** server without semantic search ~77 MB footprint; with it ~560 MB. The worker holds the e5 ONNX model (~300 MB native, of which ~140 MB is freed memory macOS libmalloc keeps cached — `MallocLargeCache=0` in the launchd plist releases it; ops decision, needs a restart), the tokenizer, and the vector matrix (`size × 384 × 4` bytes). Full report: `~/project/stoa-feature/memory-profiling.md`.

**Decisions:** the Unigram tokenizer's CharTrie (505k node objects, ~135 MB heap) is replaced after load by `lib/compact-trie.js` (vocab Map + prefix Set, identical output; only when `extractor.tokenizer._tokenizer.model` has the expected shape, else the library trie stays and one line is logged). Vector slots are sized from the stored COUNT + 2048 at boot and grow 1.25× (min +1024) — doubling jumped 96 → 192 MB at 65,537 vectors. Watch it with `memory` in `GET /api/health/db`.

**Gotcha:** a started `createSemanticIndex` worker keeps a MessagePort ref'd (the `unref()` on the Worker is not enough), so a unit test that brings one to `ready` keeps test.js from exiting. Test the ready path through the server (`/api/health/db`) or drive `lib/semantic-worker.js` directly and `terminate()` it.

## Documentation Sync

### 5-Language Requirement
**Rule:** `docs/guide-usage.*.md` must be updated in all 5 languages (EN, ID, JA, KO, ZH) simultaneously.

**Enforcement:** Pre-commit hook blocks partial updates.

**Bypass:** `SKIP_DOCS_SYNC=1 git commit` (emergency only).

---

### Audit Exclusions
**Documented in `.claude/CLAUDE.md`:**

Migration `20260609-automation-connections.sql` has `CHECK(provider IN ('slack','discord'))` but server only supports `'slack'`.

**Why:** Migration is immutable. Schema baseline updated to match server behavior. No runtime impact.

---

## Support & Community

### Bug Reports
**Where:** https://github.com/a-athaullah/stoa/issues

**Include:**
- Server logs (`pm2 logs stoa`)
- Agent logs (if agent-related)
- Steps to reproduce
- Expected vs actual behavior

---

### Feature Requests
**Where:** GitHub Issues with `enhancement` label.

**Priority:** Features that align with single-user, multi-agent design.

**Non-goals:** Multi-user collaboration, enterprise features, native mobile apps.
