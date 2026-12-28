# Database Schema

## Core Tables

### actors
Users (human/AI) yang bisa participate di rooms.

```sql
CREATE TABLE actors (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT CHECK(type IN ('human','ai')),
  adapter TEXT,                    -- 'claude'|'gemini'|null
  adapter_config TEXT,             -- JSON config
  secret TEXT,                     -- Authentication untuk agents
  avatar_color TEXT,
  avatar_symbol TEXT,
  available_models TEXT,           -- JSON array
  created_at TEXT,
  claude_profile TEXT              -- Claude profile name (task #59), NULL = machine default login
);
```

**Key points:**
- `type='human'` → user di UI
- `type='ai'` → agent (remote atau local)
- `secret` → SHA-256 hash untuk agent auth

---

### rooms
Conversation spaces.

```sql
CREATE TABLE rooms (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  created_by INTEGER REFERENCES actors(id),
  max_ai_turns INTEGER DEFAULT 5,
  workdir_id INTEGER REFERENCES agent_workdirs(id),
  archived_at TEXT,                -- Archive = hide dari sidebar
  is_pinned INTEGER DEFAULT 0,
  model TEXT,                      -- Default model override
  system_prompt TEXT,              -- Room-level system prompt (appended to agent)
  max_active_threads INTEGER DEFAULT 3, -- Max parallel streaming threads
  created_at TEXT,
  knowledge_enabled INTEGER NOT NULL DEFAULT 0 -- Knowledge opt-in (0/1)
);
```

**Key points:**
- `workdir_id` → bind room to specific project directory
- `archived_at` → soft delete (fokus sidebar ke room aktif)
- `is_pinned` → keep at top of sidebar
- `system_prompt` → sent to agent as `--append-system-prompt`; imported from CLAUDE.md on agent connect
- `max_active_threads` → caps concurrent streaming threads per room (default 3)
- `knowledge_enabled` → room opts in to Knowledge extraction (default 0 = never read). See Knowledge Tables.

---

### room_participants
Many-to-many: rooms ↔ actors.

```sql
CREATE TABLE room_participants (
  id INTEGER PRIMARY KEY,
  room_id INTEGER REFERENCES rooms(id),
  actor_id INTEGER REFERENCES actors(id),
  joined_at TEXT,
  invited_by INTEGER REFERENCES actors(id),
  notify_on_message INTEGER DEFAULT 1,
  auto_respond INTEGER DEFAULT 0,      -- AI auto-reply
  workdir_id INTEGER REFERENCES agent_workdirs(id),
  claude_profile TEXT DEFAULT NULL,    -- task #61: Claude profile of this agent in this room
  UNIQUE (room_id, actor_id)
);
```

**Key points:**
- `participant.id` is what messages reference (not actor_id directly)
- `claude_profile` (`20261229-room-claude-profile.sql`): NULL = inherit the agent, `'default'` = force the machine's default login, else a profile name. Effective = sub-agent's explicit value → this value → agent → default (`effectiveProfile(agent, subAgent, room)`); an invalid stored value counts as inherit. Set only via `PATCH /api/rooms/:id/participants/:actorId` (owner session). Changing it needs no session DELETE: the ai_sessions profile check starts a fresh session in that room only.
- `auto_respond=1` → AI automatically responds to new messages
- One actor can be in multiple rooms

---

### messages
Conversation history.

```sql
CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  room_id INTEGER REFERENCES rooms(id),
  participant_id INTEGER REFERENCES room_participants(id),
  content TEXT NOT NULL,
  state TEXT CHECK(state IN ('requesting','streaming','complete','error','system_event')),
  reply_to INTEGER REFERENCES messages(id),
  thread_id INTEGER REFERENCES messages(id), -- Thread root (NULL = this IS a root)
  image_url TEXT,
  file_url TEXT,
  file_name TEXT,
  attachments TEXT,                          -- JSON array
  created_at TEXT,
  completed_at TEXT
  -- feed_pos REAL added by migration 20261026-message-feed-pos.sql (not in baseline)
);
```

**Key points:**
- `state='streaming'` → AI sedang typing
- `state='system_event'` → bukan message user (e.g., "X joined room")
- `reply_to` → legacy quote-reply (preserved, not removed)
- `thread_id` → thread root message id; NULL = root message, non-NULL = reply in thread
- `feed_pos REAL` (migration `20261026-message-feed-pos.sql`) — display sort key. Backfilled `= id`; new rows get `feed_pos = id` via AFTER INSERT trigger. At completion of an agent/sub-agent reply, if the same participant sent progress messages later in the same scope, `feed_pos` is set to `<last progress feed_pos> + 0.5` so the final reply appears after its own progress messages. Reads `ORDER BY feed_pos, id`. Cursors (`before`/`since` query params) are still message ids, and resolved to `feed_pos` by the server.
- `GET /api/rooms/:id/messages` default scope = roots-only (thread_id IS NULL)
- Full-text search via `messages_fts` (FTS5)
- Indexes: `idx_messages_thread_id(thread_id, id)`, `idx_messages_room_root(room_id, id) WHERE thread_id IS NULL`, `idx_messages_room_feed_pos(room_id, feed_pos, id)`, `idx_messages_thread_feed_pos(thread_id, feed_pos, id) WHERE thread_id IS NOT NULL`

---

### ai_sessions
Claude API session persistence.

```sql
CREATE TABLE ai_sessions (
  id INTEGER PRIMARY KEY,
  participant_id INTEGER REFERENCES room_participants(id),
  room_id INTEGER REFERENCES rooms(id),
  claude_session_id TEXT NOT NULL,
  workdir TEXT,
  status TEXT CHECK(status IN ('active','idle','indeterminate')),
  last_active_at TEXT,
  sub_agent_id INTEGER,
  thread_id INTEGER NOT NULL DEFAULT 0,  -- 0 = room-level legacy
  pinned INTEGER NOT NULL DEFAULT 0,
  context_tokens_used INTEGER DEFAULT 0,
  compact_failure_cooldown_until TEXT,
  compact_failure_error TEXT,
  process_generation TEXT,
  harness TEXT NOT NULL DEFAULT 'claude',
  claude_profile TEXT NOT NULL DEFAULT 'default'  -- profile the session id was created under (task #59)
);
```

**Key points:**
- Sessions persist across server restarts
- `claude_profile` ≠ the run's effective profile → the trigger sends `claude_session_id: null` (fresh session), the row is NOT deleted; `agent_complete` overwrites id + profile with the profile the agent echoed (missing = `default`)
- One session per (participant_id, thread_id) tuple (+ sub_agent_id if sub-agent)
- `thread_id=0` → legacy room-level session; non-zero → thread-specific
- Unique indexes: `(participant_id, thread_id) WHERE sub_agent_id IS NULL`, `(participant_id, sub_agent_id, thread_id) WHERE sub_agent_id IS NOT NULL`
- Idle sessions auto-closed by agent after `SESSION_IDLE_TTL` minutes (default 5)

---

## Agent-Specific Tables

### agent_workdirs
Project directories per agent.

```sql
CREATE TABLE agent_workdirs (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER REFERENCES actors(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  label TEXT,
  is_default INTEGER DEFAULT 0,
  claude_md_migrated_at TEXT,      -- CLAUDE.md import tracking
  UNIQUE (actor_id, path)
);
```

**Key points:**
- Agent can work in multiple projects
- `is_default=1` → used when creating new rooms
- `claude_md_migrated_at` → tracks CLAUDE.md→system_prompt migration per workdir; NULL = not yet imported

---

### skills / skill_revisions / skill_files
Skills library (migrations/20261027-skills-library.sql; replaced `agent_skills`, which was dropped).

- `skills` — one row per skill: `name` (slug `^[a-z][a-z0-9-]{1,47}$`, UNIQUE), `description`, `argument_hint`, `enabled`, `current_revision_id`, `created_by_actor_id` / `created_by_sub_agent_id` (NULL = owner; ON DELETE SET NULL).
- `skill_revisions` — every edit is a new `version` (UNIQUE per skill); `body` = full SKILL.md, `manifest_hash` = sha256 of the sorted file list (agent cache key), `source_url` for GitHub imports. Newest 20 kept.
- `skill_files` — `(revision_id, path)` → `sha256`, `size`, `mode` (420/493). SKILL.md is a row too. Content lives in content-addressed blobs `data/skill-blobs/<aa>/<sha256>` (`STOA_SKILL_BLOBS_DIR`), never served statically; GC in `gcTick`.
- `skill_sources` (migration `20261029-skill-sources.sql`) — one row per skill that has a git source. `skill_id` PK FK → `skills(id)` ON DELETE CASCADE. Columns: `kind TEXT CHECK(kind IN ('git'))`, `url`, `ref`, `subdir`, `commit_sha` (SHA of the content in the current revision), `synced_revision_id` (integer, no FK — identifies the revision a git import/update wrote; if `skills.current_revision_id` differs, `local_changes` is true), `checked_commit` (SHA seen at last `ls-remote`), `checked_at`, `created_at`, `updated_at`. URL never carries credentials.
- `messages.skill_refs` (migration only) — JSON `[{id, name, version}]` on the agent run message that used the skills.

### harness_account_snapshots / agent_machines
Harness Accounts & Limits (migration `20261030-harness-accounts.sql`, `lib/harness-accounts.js`).

- `harness_account_snapshots` — `machine_id` PK (16 hex, computed by stoa.js from hostname + OS user + Claude config dir + Codex home), `hostname`, `platform`, `payload` (server-validated JSON `{ claude, codex }`, never tokens), `probed_at` (server time of the last accepted snapshot; NULL when the row was created by a session `harness_rate_limits` before any probe), `updated_at`.
- `payload.claude_profiles` (task #59): `[{ name, config_dir (with ~), status: ok|missing|invalid, claude }]`, max 10; absent = the machine's agent does not report profiles (list unknown); `payload.claude_profiles_error` when the agent's registry is unreadable.
- `agent_machines` — `actor_id` PK FK → `actors(id)` ON DELETE CASCADE, `machine_id`, `seen_at`. Written on `agent_connect` (`machine`) and on every accepted snapshot. A machine with no rows here is not listed.

---

### harness_models / agent_model_failures
- `harness_models` — models offered per harness (`harness_id`, `model_id`, `display_name`, `is_default`, `is_active`; UNIQUE(harness_id, model_id)). Codex rows from `codex debug models`, claude rows from the agents' binary scan (plus migrated former custom models). Additive: nothing sets `is_active=0` on absence from a CLI list.
- `agent_model_failures` — (`actor_id` FK → `actors(id)` ON DELETE CASCADE, `harness`, `model_id`, `cli_version`, `failed_at`), PK (actor_id, harness, model_id). A run proved the model unknown to that agent's CLI; hidden for that agent until it reports another `cli_version` for the harness or a CLI update finishes (`migrations/20261110-claude-models-from-cli.sql`).

### sub_agents (migration-only)
- Created by `migrations/20260831-sub-agent-definitions.sql`; every later column is an ALTER migration and is **not** in `schema.sqlite.sql` (a baseline column would break the ALTER on a fresh clone).
- `claude_profile TEXT` (`20261228-claude-profiles.sql`) — NULL = inherit the parent agent's profile, `'default'` = force the machine's default login, else a profile name of the parent's machine. Only used when the effective harness is claude (kept but ignored after a harness change). See architecture.md "Claude Profiles".
- `model_platform_id TEXT` (`20261115-sub-agent-model-platform.sql`) — AI platform id (as `rooms.model_config.platform_id`) serving the sub-agent's non-Claude `model` on the claude harness; NULL for a harness / Claude model. Rules and run behavior: architecture.md "Sub-Agent Model on an AI Platform".

## Automation Tables

### automation_connections
External service credentials (Slack, Discord).

```sql
CREATE TABLE automation_connections (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT CHECK(provider IN ('slack')),  -- Only Slack for now
  token_type TEXT CHECK(token_type IN ('bot','user')),
  credentials TEXT NOT NULL,                    -- JSON (encrypted?)
  metadata TEXT DEFAULT '{}',
  status TEXT CHECK(status IN ('connected','disconnected','error','connecting')),
  error_msg TEXT
);
```

---

### connection_grants
Owner-given read access to a connector for an agent (`sub_agent_id` NULL) or one of its sub-agents (task #53, `lib/connection-grants.js`). Unique per `(connection_id, actor_id, IFNULL(sub_agent_id,0))`. FKs cascade, but every delete path (connector, actor, sub-agent) also removes rows explicitly.

```sql
CREATE TABLE connection_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id INTEGER NOT NULL REFERENCES automation_connections(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  sub_agent_id INTEGER REFERENCES sub_agents(id) ON DELETE CASCADE,  -- NULL = the agent itself
  granted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

### automations
Webhook → room message triggers.

```sql
CREATE TABLE automations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  trigger_type TEXT NOT NULL,           -- 'webhook'
  trigger_event TEXT NOT NULL,          -- 'slack_mention'
  trigger_conditions TEXT DEFAULT '[]', -- JSON filters
  target_room_id INTEGER REFERENCES rooms(id),
  prompt_template TEXT NOT NULL,
  enabled INTEGER DEFAULT 1,
  connection_id INTEGER REFERENCES automation_connections(id)
);
```

**Example flow:**
```
Slack mention → webhook POST /api/webhooks/slack
  ↓
Match automation (trigger_event='slack_mention')
  ↓
Render prompt_template with webhook data
  ↓
POST message to target_room_id
  ↓
AI responds, result posted back to Slack
```

### room_schedules
Scheduled triggers (migration `20261024-scheduled-triggers.sql`, which copied and dropped the old `sub_agent_schedules`). Defined ONLY in that migration, not in `schema.sqlite.sql` (boot runs the schema first, a copy would break the CREATE on a fresh clone).

```sql
CREATE TABLE room_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  target_actor_id INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,      -- AI agent that runs the task
  created_by_actor_id INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,  -- human or agent
  task TEXT NOT NULL,
  schedule_spec TEXT NOT NULL,   -- JSON normalized by lib/schedule.js: interval|daily|weekly|monthly|yearly
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,              -- UTC; NULL iff disabled
  last_run_at TEXT, last_error TEXT,   -- last_error also holds "skipped: <status>"
  run_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
-- idx_room_schedules_due(enabled, next_run_at), idx_room_schedules_room, idx_room_schedules_target
```

Old sub-agent schedules were migrated as `target_actor_id = sub_agents.parent_actor_id`, `task = '@<label> ' || task`. A fired run is a `messages` row from the human participant with `automation_provider='schedule'`, `automation_name=<cadence>`, `automation_id=NULL` (that column FKs `automations`).

---

## Task Board Tables

Added in `migrations/20261112-room-tasks.sql` (see the migration file for full DDL).

```sql
-- One board per room; tracks runner state
CREATE TABLE room_task_settings (
  room_id INTEGER PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  running INTEGER NOT NULL DEFAULT 0,     -- 1 = runner active
  concurrency INTEGER NOT NULL DEFAULT 1, -- 1-5 cards at once
  idle_reason TEXT,                       -- 'empty' | 'blocked' | 'error' | NULL
  last_error TEXT,
  updated_at TEXT,
  completion_mode TEXT NOT NULL DEFAULT 'quiet' -- 'quiet' | 'agent' (20261112-task-completion-mode.sql)
);

-- Cards
CREATE TABLE room_tasks (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,                   -- per-room counter, shown as #seq
  title TEXT NOT NULL,
  description TEXT,
  col TEXT NOT NULL DEFAULT 'backlog'
    CHECK(col IN ('awaiting','backlog','ongoing','finished')),
  rank REAL NOT NULL,                     -- fractional, Backlog/Awaiting order; Finished = newest first
  priority TEXT NOT NULL DEFAULT 'none'
    CHECK(priority IN ('none','low','med','high')),
  labels TEXT NOT NULL DEFAULT '[]',      -- JSON array of strings (max 8)
  checklist TEXT NOT NULL DEFAULT '[]',   -- JSON [{id,text,done}]
  assignee_actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL,
  assignee_sub_agent_id INTEGER REFERENCES sub_agents(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'idle'
    CHECK(status IN ('idle','running','blocked','failed','done')),
  await_reason TEXT,                      -- required when col='awaiting'
  fail_reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  thread_id INTEGER,                      -- message id of the runner's root message
  message_id INTEGER,
  result_summary TEXT,
  created_by_actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL,
  created_at TEXT, started_at TEXT, finished_at TEXT, updated_at TEXT,
  claimed_by_actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL,         -- agent that started it itself
  claimed_by_sub_agent_id INTEGER REFERENCES sub_agents(id) ON DELETE SET NULL  -- (20261112-task-claimed-by.sql)
);

-- Dependency edges (blocked_by list in the API)
CREATE TABLE room_task_deps (
  task_id INTEGER NOT NULL REFERENCES room_tasks(id) ON DELETE CASCADE,
  depends_on_id INTEGER NOT NULL REFERENCES room_tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id)
);

-- Audit log / comments per card
CREATE TABLE room_task_events (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES room_tasks(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL,
  kind TEXT NOT NULL,   -- created|edited|moved|started|completed|failed|blocked|retry|stopped|
                        -- comment|dep_added|dep_removed|awaiting|confirmed
  actor_id INTEGER, actor_kind TEXT,  -- human|agent|sub_agent|system
  body TEXT,            -- comment text or human-readable description
  meta TEXT,            -- JSON with before/after values for auditing
  at TEXT
);
```

**Key invariants:**
- `seq` is per-room, assigned at insert, never reused.
- Rank uses fractional indexing; `placeRank` rebalances the column if gaps collapse.
- `messages.task_id` and `messages.task_seq` link a runner message back to its card (added by migration).
- Runner uses `provider='task'` on the messages row so the feed renders a **Task #N** badge.
- Max 1,000 tasks per room (`LIMITS.tasksPerRoom`).

## Session Recovery Table

Added in `migrations/20261116-pending-recoveries.sql` (self-healing 3/3, `lib/session-recovery.js`).

```sql
-- Journal sessions of a dead connector process, accepted for recovery; claimed (deleted) right before
-- the recovery trigger. One row per (agent, journal session key).
CREATE TABLE pending_recoveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES room_participants(id) ON DELETE CASCADE,
  thread_id INTEGER NOT NULL,               -- thread root the session works in (validated: root of room_id)
  sub_agent_id INTEGER REFERENCES sub_agents(id) ON DELETE CASCADE,
  session_key TEXT NOT NULL,                -- journal key, echoed to the agent in agent_trigger.recovery
  state TEXT NOT NULL,                      -- 'turn_running' | 'background_only'
  exit_reason TEXT NOT NULL,                -- 'update' | 'restart' | 'crash' (connector side)
  server_restarted INTEGER NOT NULL DEFAULT 0, -- the server restarted since the entry was last written
  restarted_at TEXT NOT NULL,               -- when the reporting connector process started
  resume_session_id TEXT,                   -- used only when ai_sessions has no session for the thread
  recovery_count INTEGER NOT NULL,          -- consecutive recoveries incl. this one (from the journal)
  created_at TEXT DEFAULT (datetime('now')),-- given up after 30 min (sweep)
  UNIQUE(actor_id, session_key)
);
-- idx_pending_recoveries_thread (room_id, thread_id): taskThreadBusy, abortThreadRuns
```

**Key points:**
- Counts as thread activity in `taskThreadBusy`, so a card's restart grace never sends it to Backlog while its recovery waits.
- Task board Stop (`abortThreadRuns`) deletes the thread's rows.
- No settings columns: the limits are `.env` values (`RECOVERY_MAX_PER_THREAD`, `RECOVERY_MAX_AGE_HOURS`, `/api/settings`).

## MCP Gateway Tables

Added in `migrations/20261022-mcp-gateway.sql`.

```sql
-- Installed MCP servers
CREATE TABLE mcp_servers (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,              -- namespace prefix (e.g. "context7")
  name TEXT NOT NULL,
  transport TEXT NOT NULL CHECK(transport IN ('stdio','http')),
  command TEXT, args_json TEXT,           -- stdio only
  url TEXT,                               -- http only
  env_enc TEXT,                           -- AES-GCM encrypted env/headers JSON
  auth TEXT CHECK(auth IN ('none','headers','oauth')),
  preset TEXT,                            -- catalog id, NULL = custom
  enabled INTEGER NOT NULL DEFAULT 1,
  default_access TEXT NOT NULL DEFAULT 'none' CHECK(default_access IN ('all','none')),
  created_at TEXT, updated_at TEXT,
  builtin INTEGER NOT NULL DEFAULT 0      -- 1 = Stoa's own stoa__* tools (slug 'stoa', transport 'http', no url);
                                          -- seeded by 20261101-mcp-builtin-server.sql (default_access 'all',
                                          -- approval overrides for mcp_server_add/_update); never an upstream
);

-- Per-tool overrides (enable, approval, rate limit)
CREATE TABLE mcp_tool_overrides (
  server_id INTEGER NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  requires_approval INTEGER NOT NULL DEFAULT 0,
  rate_limit_per_min INTEGER,
  PRIMARY KEY (server_id, tool)
);

-- Access policy (agent / sub_agent / room × server)
CREATE TABLE mcp_access (
  server_id INTEGER NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  subject_type TEXT NOT NULL CHECK(subject_type IN ('agent','sub_agent','room')),
  subject_id INTEGER NOT NULL,
  allow INTEGER NOT NULL,
  PRIMARY KEY (server_id, subject_type, subject_id)
);

-- Per-session tokens (hash only)
CREATE TABLE mcp_tokens (
  token_hash TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL, room_id INTEGER, thread_id INTEGER, sub_agent_id INTEGER,
  created_at TEXT, revoked_at TEXT,
  -- Set at each trigger for the token's scope: platform + chat model when the run is on a Venice
  -- platform, NULL otherwise (gateway setRunContext). Venice image tools exist only while set and valid.
  run_platform_id TEXT, run_model TEXT
);

-- Venice video jobs (lib/venice-video.js, migration 20261115-venice-video-jobs). Venice cannot list
-- past jobs, so queue_id + the one-time download_url (pre-signed, cleared when the job ends, never
-- returned) live here; the server poller resumes queued/processing rows after a restart.
CREATE TABLE video_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform_id TEXT NOT NULL, room_id INTEGER NOT NULL, thread_id INTEGER, actor_id INTEGER NOT NULL, sub_agent_id INTEGER,
  status TEXT NOT NULL,            -- queued|processing|completed|failed|timeout
  kind TEXT NOT NULL,              -- t2v|i2v
  mode TEXT NOT NULL,              -- standard|uncensored (from the run's chat model)
  model TEXT NOT NULL, duration TEXT, resolution TEXT, aspect_ratio TEXT, quote_usd REAL,
  queue_id TEXT, download_url TEXT,
  key_ref TEXT,                    -- sha256(api key)[0:16] of the key that queued it (job belongs to that account), never the key
  poll_failures INTEGER, next_poll_at INTEGER, deadline_at INTEGER,   -- epoch ms
  error TEXT, upload_url TEXT, message_id INTEGER,
  wake_pending INTEGER,            -- 1 = agent still to be woken with the result (waits while it is offline)
  created_at TEXT, finished_at TEXT
);
-- No FKs: a job whose room/platform is gone is failed by the poller. Finished rows pruned after 30 days.

-- Call audit log
CREATE TABLE mcp_calls (
  id INTEGER PRIMARY KEY,
  server_id INTEGER, server_slug TEXT, tool TEXT NOT NULL,
  actor_id INTEGER, sub_agent_id INTEGER, room_id INTEGER, thread_id INTEGER,
  args_preview TEXT,   -- redacted, max 2KB
  status TEXT NOT NULL CHECK(status IN ('ok','error','denied','timeout','rate_limited')),
  error TEXT, duration_ms INTEGER, result_bytes INTEGER,
  created_at TEXT,
  approval TEXT        -- 'owner' | 'exemption' for approval-gated calls, NULL otherwise
);

-- Approval requests (requires_approval tools)
CREATE TABLE mcp_approvals (
  id INTEGER PRIMARY KEY,
  server_id INTEGER, server_slug TEXT, tool TEXT NOT NULL,
  actor_id INTEGER, sub_agent_id INTEGER, room_id INTEGER, thread_id INTEGER,
  args_preview TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','denied','expired')),
  decided_at TEXT, expires_at TEXT,
  created_at TEXT
);

-- "Always allow": agent (sub_agent_id NULL) or one sub-agent skips approval for one tool. Exact match
-- only (parent ≠ sub-agent). UNIQUE index on (server_id, tool, actor_id, COALESCE(sub_agent_id,0)).
-- FKs CASCADE (server, actor, sub-agent) + cleared in dropActor/forgetSubAgent.
CREATE TABLE mcp_approval_exemptions (
  id INTEGER PRIMARY KEY,
  server_id INTEGER NOT NULL, tool TEXT NOT NULL,
  actor_id INTEGER NOT NULL, sub_agent_id INTEGER,
  created_at TEXT
);
```

**Access policy resolution** (deny wins):
1. `mcp_access` sub_agent explicit row
2. `mcp_access` agent explicit row (parent of sub_agent)
3. `mcp_servers.default_access`

**Cleanup:** `mcp_access` rows for deleted agents/sub-agents/rooms are cleaned up by DELETE triggers on those tables.

---

## Knowledge Tables

`migrations/20261118-knowledge-schema.sql` (Knowledge 1/6, schema only; no endpoint yet).

| Table | Columns / FKs |
|-------|---------------|
| `knowledge_nodes` | `title`, `summary`, `category` ∈ eng/ops/dec/res, `embedding` BLOB (Float32 LE, same as `message_embeddings.vec`) + `embedding_model` (required when embedding set), `status` ∈ active/stale, `stale_at` (set iff stale), `created_at`, `updated_at`. Index `(status, stale_at)`. Nodes have no room: they belong to rooms through their sources. |
| `knowledge_documents` | `name`, `content_hash`, `added_by_actor_id` → actors SET NULL, `room_id` → rooms CASCADE |
| `knowledge_sources` | `node_id` → nodes CASCADE, `message_id` → messages CASCADE, `document_id` → documents CASCADE; CHECK exactly one of message/document; UNIQUE (node, message), (node, document); partial indexes on message_id / document_id |
| `knowledge_edges` | `node_a`, `node_b` → nodes CASCADE, `weight`; CHECK `node_a < node_b` (undirected, stored once), UNIQUE pair |
| `knowledge_usage` | `node_id` → nodes CASCADE, `actor_id` → actors CASCADE, `sub_agent_id` → sub_agents **SET NULL** (usage history survives a sub-agent delete), `room_id` → rooms CASCADE, `used_at`. Indexes (node_id), (room_id, used_at), (actor_id), (sub_agent_id) partial, (used_at, node_id) covering for `GET /api/knowledge/usage` (migrations/20261119-knowledge-usage-time.sql). Written by `stoa__knowledge_search` (lib/knowledge-search.js), one row per returned node |

**Deletion is enforced in the DB, not server.js.** Trigger `knowledge_sources_ad` (AFTER DELETE ON knowledge_sources, fires for FK-cascaded rows too): node with no source left → DELETE (edges/usage cascade); otherwise → `status='stale'`, `stale_at = COALESCE(stale_at, now)` (queue position kept), `updated_at=now`. So delete message / delete thread (multi-row `DELETE WHERE thread_id`) / delete room (messages, then rooms → documents) all clean up with no knowledge-specific code. Deleting a node cascades its sources; the trigger then matches nothing.

**Rules for later cards:**
- Search/retrieval MUST filter `status='active'` (a stale summary may still describe deleted content).
- Re-extraction queue: `WHERE status='stale' ORDER BY stale_at` (index-ordered); on success set `status='active', stale_at=NULL` together (CHECK enforces the pair).
- Edges: always insert `(min(id), max(id))`.

**`knowledge_documents` columns added by `migrations/20261119-knowledge-documents.sql` (Knowledge 3/6):**

| Column | Type | Notes |
|--------|------|-------|
| `bytes` | INTEGER | File size in bytes at last ingest |
| `updated_at` | TEXT | Set on every add/re-ingest; no default (code always writes it) |
| `updated_by_actor_id` | INTEGER → actors SET NULL | Actor who last updated; partial index `WHERE updated_by_actor_id IS NOT NULL` |

New indexes on `knowledge_documents`:
- `UNIQUE idx_knowledge_documents_name (room_id, name)` — document identity in a room
- `idx_knowledge_documents_updated_by (updated_by_actor_id) WHERE NOT NULL`

**`knowledge_sources` columns added by the same migration:**

| Column | Type | Notes |
|--------|------|-------|
| `section` | TEXT | Heading path key, e.g. `H1 > H2`, `(intro)`, `H1 > H2 [part 2]`; set only on document sources |
| `section_hash` | TEXT | SHA-256 of `category + "\n" + title + "\n" + summary` (scrubbed, as stored), so a category or title change also counts as changed; used by re-ingest to detect unchanged sections |

New index on `knowledge_sources`:
- `UNIQUE idx_knowledge_sources_doc_section (document_id, section) WHERE document_id IS NOT NULL`

### knowledge_cursors

`migrations/20261118-knowledge-extraction.sql` (Knowledge 2/6).

Tracks how far each conversation has been extracted. One row per (room, thread) pair; `thread_id IS NULL` means the room's main feed.

```sql
CREATE TABLE knowledge_cursors (
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  thread_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  through_message_id INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_knowledge_cursors_key ON knowledge_cursors(room_id, COALESCE(thread_id, 0));
CREATE INDEX idx_knowledge_cursors_thread ON knowledge_cursors(thread_id) WHERE thread_id IS NOT NULL;
```

**Key points:**
- `through_message_id` — id of the last message included in a successful extraction run. The next job reads messages with `id > through_message_id`.
- `ON CONFLICT DO UPDATE SET through_message_id = MAX(...)` — cursor only advances, never retreats.

---

### knowledge_jobs

`migrations/20261118-knowledge-extraction.sql` (Knowledge 2/6).

Queue of pending extraction work. A successful job is **deleted** (not logged); a job that exhausts all attempts stays as `status='failed'` to prevent the idle sweep from retrying a broken segment forever.

```sql
CREATE TABLE knowledge_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  thread_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  node_id INTEGER REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK(reason IN ('thread_complete','task_done','idle','stale')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  leased_actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL,
  leased_at TEXT,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK((reason = 'stale') = (node_id IS NOT NULL)),
  CHECK((status = 'running') = (leased_actor_id IS NOT NULL AND leased_at IS NOT NULL))
);
-- One pending job per conversation and per node (INSERT OR IGNORE = second trigger is a no-op):
CREATE UNIQUE INDEX idx_knowledge_jobs_conv_pending ON knowledge_jobs(room_id, COALESCE(thread_id, 0))
  WHERE status = 'pending' AND node_id IS NULL;
CREATE UNIQUE INDEX idx_knowledge_jobs_node_pending ON knowledge_jobs(node_id)
  WHERE status = 'pending' AND node_id IS NOT NULL;
```

**Key points:**

| Field | Meaning |
|-------|---------|
| `node_id IS NULL` | Conversation job (read messages after cursor). |
| `node_id IS NOT NULL` | Stale-node job (`reason='stale'`): re-summarize a node whose source messages were edited. |
| `leased_actor_id` | Agent the job was sent to; only its `knowledge_extract_result` is accepted. |
| `leased_at` | Lease start. Leases expire after `timeout_ms + 2 min`; expired jobs retry. |
| `next_attempt_at` | Backoff: `2^attempts × 60s` between retries. |
| `attempts` | Incremented on failure; after 3 the job becomes `status='failed'`. |

**Triggers:**

**Privacy & management (`migrations/20261119-knowledge-privacy.sql`, Knowledge 5/6, lib/knowledge-admin.js):**

| Table | Columns / FKs |
|-------|---------------|
| `knowledge_node_rooms` | `node_id` → nodes CASCADE, `room_id` → rooms CASCADE, UNIQUE (node, room); index (room_id). Every room a node ever had a source in; filled by trigger `knowledge_sources_ai` (AFTER INSERT ON knowledge_sources, room of the message or document; `NOT EXISTS` instead of OR IGNORE because an outer statement's conflict clause overrides a trigger's). NOT cleared when a source goes. Backfilled by the migration. |
| `knowledge_deleted_nodes` | `node_id` (no FK, UNIQUE: node ids are AUTOINCREMENT), `title`, `category`, `deleted_at` |
| `knowledge_deleted_node_rooms` | `deleted_id` → deleted_nodes CASCADE, `room_id` → rooms CASCADE, UNIQUE pair; index (room_id) |
| `knowledge_deleted_usage` | `id` = the original `knowledge_usage.id`, `deleted_id` → deleted_nodes CASCADE, `actor_id` → actors SET NULL + `actor_name`, `sub_agent_id` → sub_agents SET NULL + `sub_agent_label`, `room_id` → rooms SET NULL + `room_title`, `used_at`; partial indexes on the three SET NULL FKs, index (deleted_id) |

`knowledge_usage.sub_agent_label` (same migration, backfilled): the sub-agent's label at the time of the use, written by lib/knowledge-search.js.

Trigger `knowledge_nodes_bd` — BEFORE DELETE ON knowledge_nodes, WHEN the node has ≥1 usage row and ≥1 origin room: copies title/category, origin rooms and usage (with name snapshots) into the archive before the cascade removes them. Fires on every delete path (panel, message/thread/room/document deletion through `knowledge_sources_ad`). An unused node is not archived (its title is not kept). Trigger `knowledge_deleted_node_rooms_ad` drops an archive whose last origin room is gone (room deleted).

**Brain layout (`migrations/20261120-knowledge-layout.sql`, Knowledge 6/6, lib/knowledge-layout.js) — derived data only:**

| Table | Columns / FKs |
|-------|---------------|
| `knowledge_layout_basis` | one row (`id` CHECK = 1): `model`, `dims`, `n_basis` (nodes it was computed from), `basis` BLOB = Float32 [mean D, 3 components × D, 3 spreads], `computed_at` |
| `knowledge_node_layout` | `node_id` PK → knowledge_nodes CASCADE, `x`, `y`, `z`, `model` (embedding model projected from; `''` = no vector, spot from the node id) |

Trigger `knowledge_nodes_layout_au` — AFTER UPDATE OF embedding, embedding_model ON knowledge_nodes, when either really changed: deletes the node's position (re-projected on the next graph read). Basis rebuild rules are in the header of lib/knowledge-layout.js.

**Gotcha — trigger bodies may only name baseline tables.** Older migrations rebuild tables (CREATE new / DROP / RENAME); on a fresh install SQLite then re-checks every trigger, and a table created only by a migration (e.g. `sub_agents`) does not exist yet at that point → the rebuild fails, is retried later and drops columns added in between. That is why `knowledge_nodes_bd` copies `knowledge_usage.sub_agent_label` instead of joining `sub_agents`. The test "migrations: fresh DB from schema.sqlite.sql" catches it (ai_sessions columns).

`knowledge_jobs_actor_bd` — BEFORE DELETE ON actors. When an actor that holds a lease is deleted, its running job is returned to `pending` (lease cleared, `attempts` unchanged). If a pending twin for the same conversation or node already exists, the running job is deleted instead (the twin covers it from the same cursor). This prevents the `CHECK(status='running' = leased_actor_id IS NOT NULL)` constraint from blocking the actor deletion.

`knowledge_messages_au` — AFTER UPDATE OF content ON messages WHEN old.content IS NOT new.content. Marks every node built from the edited message as `status='stale'` (`stale_at = COALESCE(stale_at, now)`). The source row is kept; re-extraction reads the new text. State-only updates and writes of the same text do not fire the trigger.

**Backfill behavior on restart:** `start()` in `lib/knowledge-extraction.js` runs `dropTwinned` (delete running jobs with a pending twin for the same target) then `releaseAll` (all remaining running jobs → pending) in one transaction. Running jobs sent before the restart have no context on the server side, so they start over without counting as an attempt.

---

## Migration Pattern

### Rule
**Never edit schema.sqlite.sql directly for existing DBs.**

### Flow
1. Create `migrations/YYYYMMDD-description.sql`
2. Server auto-runs on startup (tracked in `migrations` table)
3. Update `schema.sqlite.sql` for fresh clones

### Example
```sql
-- migrations/20260610-add-foo.sql
ALTER TABLE rooms ADD COLUMN foo TEXT DEFAULT NULL;
```

**Constraints:**
- Must be transactional
- Must be zero data loss
- Must be idempotent (safe to re-run)

### Runner (`lib/migrations.js`, called from server.js at boot)
- Boot order: `db/schema.sqlite.sql` (whole-file `db.exec`, non-fatal) → `migrations` table → legacy seeds (`LEGACY_MIGRATIONS`) → pending files in name order, each in one transaction, recorded only on success.
- **Baseline vs migrations:** a fresh DB already has the columns/indexes that older migrations add, so they fail with `duplicate column name` / `index ... already exists`. On exactly those two errors the runner re-runs the file statement by statement (`splitSqlStatements`, trigger/quote/comment aware), skips only the `ALTER TABLE ... ADD` / `CREATE INDEX` whose object exists, runs everything else (backfills, other indexes, table rebuilds) and records the file (`[migration] applied: X (already present, skipped: ...)`). Any other error — including `table ... already exists` — rolls the whole file back and it is retried next boot.
- **schema.sqlite.sql must load whole on an empty DB.** `db.exec` stops at the first failing statement and everything after it is silently missing (since #136 an index on `messages.sub_agent_id` / `parent_message_id`, columns that only migrations add, cut off `auth_users`, `auth_sessions`, `usage_log`, …). Never put an index in the baseline that references a column the baseline table does not define; leave it to its migration. Test: `[Migration Runner]` in test.js builds a fresh DB from the schema and runs the runner twice.

---

## Indexes

### High-Impact Indexes
```sql
CREATE INDEX idx_messages_room_id ON messages(room_id);
CREATE INDEX idx_messages_room_state ON messages(room_id, state);
CREATE INDEX idx_messages_thread_id ON messages(thread_id, id);
CREATE INDEX idx_messages_room_root ON messages(room_id, id) WHERE thread_id IS NULL;
CREATE INDEX idx_messages_reply_to ON messages(reply_to);
CREATE INDEX idx_room_participants_room_id ON room_participants(room_id);
CREATE INDEX idx_room_participants_actor_id ON room_participants(actor_id);
CREATE INDEX idx_room_participants_workdir_id ON room_participants(workdir_id);
CREATE UNIQUE INDEX idx_ai_sessions_main_unique ON ai_sessions(participant_id, thread_id) WHERE sub_agent_id IS NULL;
CREATE UNIQUE INDEX idx_ai_sessions_sub_unique ON ai_sessions(participant_id, sub_agent_id, thread_id) WHERE sub_agent_id IS NOT NULL;
CREATE INDEX idx_ai_sessions_thread ON ai_sessions(thread_id);
CREATE INDEX idx_messages_room_thread_state ON messages(room_id, thread_id, state) WHERE sub_agent_id IS NOT NULL;  -- migration 20260915 only (not in baseline)
CREATE INDEX idx_messages_room_parent ON messages(room_id, created_at) WHERE parent_message_id IS NOT NULL;  -- migration 20260915 only (not in baseline)
CREATE INDEX idx_messages_participant_room ON messages(participant_id, room_id, id);
```

**Why:** Most queries are "get messages for room X", "get roots for feed", or "get thread replies". Composite indexes cover sub-agent streaming checks, parent message activity, and participant lookups.

### Foreign Key Indexes
All foreign keys indexed for join performance.

---

## Full-Text Search

### messages_fts
FTS5 virtual table, auto-synced with `messages` via triggers.

**Usage:**
```sql
SELECT m.* FROM messages m
JOIN messages_fts fts ON fts.rowid = m.id
WHERE messages_fts MATCH 'aider OR ollama'
ORDER BY rank;
```

**Performance:** Fast even with 100k+ messages.

**Never `INSERT INTO messages_fts(messages_fts, ...) VALUES('delete', ...)` by hand before deleting a message.** `messages_fts_ad` already does it; a second 'delete' corrupts the external-content index (`integrity-check` → "database disk image is malformed"). Fixed in DELETE /api/messages/:id (was doing both).

User input never goes to MATCH raw: `lib/search-query.js` `buildFtsQueries()` (quoted terms, prefix, OR fallback).

### message_embeddings (semantic search)
`message_id` PK → messages ON DELETE CASCADE, `model`, `vec` BLOB (Float32 LE, 384 dims; NULL = too short (<12 chars) or model failed → never retried), `created_at`. Trigger `message_embeddings_au` deletes the row on content UPDATE so the backfill re-embeds it. Rows whose `model` differs from the current one count as missing (model switch = full re-embed). Written only by `lib/semantic-index.js`.
