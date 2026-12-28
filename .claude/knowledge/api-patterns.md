# API Patterns

## Authentication & Authorization

### HTTP Routes

#### Public Routes (no auth required)
- `/api/auth/login` - Login endpoint (rate limited: 5 failures / 15 min per IP and per email)
- `/install.sh`, `/install.ps1`, `/install.cmd` - Agent install scripts (require valid `?token=` from `POST /api/agent/install-token`)
- `/api/agent/register` - Agent registration (install-token protected, one-time use)
- `/api/client/manifest` - Client version info
- `/api/client/file/:filename` - Client file download
- Static assets (`/css`, `/js`, `/dist`, etc.)
- `GET /api/health` - Minimal liveness check (no auth, GET only, path must be exact). Returns `{ ok: boolean, db: "ok"|"error", migrations: { pending: number, failed: number } }`. `200` when healthy, `503` when DB error or any migration failed or pending. Result cached 5 s. Intentionally omits version, paths, error messages, and connection status. **Auth bypass is per method+path** (`req.method==='GET' && url.pathname==='/api/health'` in `requireAuth`), not via `AUTH_EXEMPT` list — so POST to same path still returns 401. `/api/health/db` (detailed diagnostics) requires session auth. Its body: SQLite stats + `checks`, `counts`, `agent_queues`, and `memory: { main: process.memoryUsage(), semantic: { usage, size, capacity } | null }` — `semantic` comes from the embedding worker over a `{type:'memory'}` message with a 1 s timeout (`lib/semantic-index.js` `memory()`); off/failed/slow worker → `null`, never an error.

#### SPA Permalink Routes
`/r/<roomId>` and `/r/<roomId>/t/<threadId>` serve `index.html` — the client router resolves the path. Pattern: `APP_ROUTE_RE = /^\/r\/\d{1,15}(?:\/t\/\d{1,15})?\/?$/` (strict digit-only IDs, nothing else under `/r/`). These routes also serve `index.html` when unauthenticated (login overlay appears, permalink URL preserved after sign-in).

#### Protected Routes (require auth — previously public)
- `/uploads/*` - Session cookie, agent header, or signed URL required
- `/connector-media/*` - Session cookie, agent header, or signed URL required

#### Agent HTTP Auth (via headers)
```http
X-Agent-Id: <actor_id>
X-Agent-Secret: <secret>
```

Validation:
```javascript
const h = s => crypto.createHmac('sha256', 'stoa').update(s).digest();
if (crypto.timingSafeEqual(h(agentSecret), h(actor.secret))) { /* authorized */ }
```

**Use case:** Agent upload file, fetch workspace files, access `/uploads/*` and `/connector-media/*`

#### Install Token (human session only)
```
POST /api/agent/install-token
Body: { name?: string, lang?: string }
Response: { token: string, expires_in: 600 }
```
- Requires human session (`req._authUser`); agent header → 403
- Token = 64-char hex, valid 10 minutes, one-time use
- Used in install script URL: `/install.sh?token=<t>`

#### Signed File URL
```
/uploads/<file>?exp=<unix_seconds>&sig=<hex>
/connector-media/<file>?exp=<unix_seconds>&sig=<hex>
```
- `sig = HMAC-SHA256(signingKey, 'file|' + decodedPathname + '|' + exp)`
- Valid: `exp > now` AND `exp <= now + 8 days`; TTL default 7 days
- Path, sig, or exp mismatch → 401
- Helper: `signFileUrl(pathOrUrl, ttlSec = 7*24*3600)`

#### Device Cookie (`stoa_device`)
- Set on successful login: `<userId>.<issuedAt>.<hmac(signingKey,'device|'+userId+'|'+issuedAt)>`
- HttpOnly, SameSite=Lax, Secure when HTTPS, Max-Age 180 days
- Exempts the device from per-email login rate limit

#### Ollama Proxy Token (`/v1/messages`)
```
Authorization: Bearer stoa-proxy:<platId>:<actorId>:<sig>
```
- `sig = HMAC-SHA256(signingKey, 'proxy|' + platId + '|' + actorId + '|' + sha256(actor.secret))`
- Old format `stoa-proxy:<id>` → 401; empty bearer → 401
- Also accepts: `X-Agent-Id` / `X-Agent-Secret` valid headers
- Token is only honoured for a **proxied platform**: `vendor:'ollama'` (forwarded as is to ollama.com) or `api_format:'openai_chat'`
- `api_format` (platform setting, `'anthropic'` default | `'openai_chat'`; validated on POST/PATCH `/api/ai/platforms`, `openai_chat` refused for ollama, missing = anthropic in GET). With `openai_chat` the trigger sends `base_url` = Stoa public URL + proxy token; `lib/openai-translator.js` (pure) turns the Anthropic request into `POST <base_url>/chat/completions` (bare origin → `/v1/chat/completions`, other paths kept) and the reply/SSE back into Anthropic events (text streams live, tool_calls emitted as whole `tool_use` blocks at stream end, upstream errors → Anthropic error shape with upstream status). Only Content-Type/Accept/platform key go upstream. Model not listed by the platform (CLI haiku side-calls) → first `enabled_models`, else first `cached_models`. Key rotation on 429/401/402 (`fetchWithKeyRotation`, shared with Ollama)
- **`vendor: 'venice'`** — preset: URL locked to `https://api.venice.ai/api/v1` (overrideable only via `STOA_TEST_VENICE_PORT` when `STOA_TEST=1`), `api_format` forced `openai_chat`. `extra_body` defaults to `{"venice_parameters":{"include_venice_system_prompt":false,"enable_web_search":"off"}}` on create; kept as-is on PATCH unless explicitly sent. `max_tokens` → `max_completion_tokens` for Venice. Reasoning models: `strip_thinking_response:true` injected into `venice_parameters` unless owner already set it. Reasoning itself (reasoning_content / reasoning_details / thought_signature) round-trips through Stoa-signed thinking blocks for every `openai_chat` platform — see known-issues 0c.
- **`extra_body`** (all `openai_chat` platforms) — JSON object merged before translator fields; validated in `lib/venice.js#extraBodyError`: must be object, ≤ 4096 bytes UTF-8, cannot contain reserved keys (`model messages tools tool_choice stream stream_options`). `null` = no extra_body. Stored as the `extra_body` property of the platform object inside the `ai_platforms` JSON setting (table `settings`), not a DB column.
- **`POST /api/ai/platforms/:id/health`** (Venice only) — calls `GET /api_keys/rate_limits` with platform API key; returns `{ status, message, accessPermitted, balances: {usd, diem}, balances_checked_at }`. 402 → one of three `billingMessage()` strings (USD limit / DIEM limit / empty balance). Balances cached in-memory per platform; cleared on key update. `STOA_TEST_VENICE_PORT` redirects to mock during tests.
- **Model discovery Venice** (`GET /models?type=text`) — `lib/venice.js#parseVeniceModels`: skips `e2ee-*`, `id.includes(':')`, `supportsFunctionCalling !== true`, `offline === true`. Keeps: `{model, tools:true, vision, reasoning, uncensored, context, local:false}`.
- **Image model discovery Venice** (`GET /models?type=image` + `GET /models?type=inpaint` + `GET /models/traits?type=image`) — `lib/venice-images.js#parseVeniceImageModels`: skips `offline===true` and ids with `':'`. Produces `cached_image_models` array stored in platform settings: `{model, kind:'generate'|'edit', uncensored:bool, prompt_limit:int|null, constraints:{aspect_ratios?,resolutions?,width_height_divisor?,max_input_images?,default_aspect_ratio?,default_resolution?}, traits:string[]}`. Edit models from `type=inpaint`; `combineImages:false` → `max_input_images:1`. Traits mapped via `GET /models/traits?type=image` (`data: {trait → model_id}`).
- **`image_models`** (Venice platform setting, owner-only PATCH via existing `/api/ai/platforms/:id`) — `{generate, generate_uncensored, edit, edit_uncensored}` (string|null). Validation: model must exist in `cached_image_models` with matching `kind`; standard slots reject `uncensored:true` models; names with `':'` rejected. `lib/venice-images.js#mergeImageModels`. Defaults filled by `defaultImageModels` after each discovery: `generate` = trait `default`, `generate_uncensored` = trait `most_uncensored`, `edit` = `firered-image-edit`, `edit_uncensored` = `qwen-edit-uncensored`. GET platform returns `cached_image_models` and `image_models`.
- **Run context** (`mcp_tokens.run_platform_id` / `run_model`) — set by gateway `setRunContext` at each trigger, after all model overrides. Venice platform only: `run_platform_id = platform id string`, `run_model = resolved model name`. Non-Venice run → both NULL. `gateway.runContext()` returns current value. If visible tools change after a context update, `notifications/tools/list_changed` is sent.
- **Venice image tools** (`lib/venice-images.js`, served via `lib/mcp-gateway.js`) — `stoa__image_generate` and `stoa__image_edit`. Visible and callable only when `mcp_tokens` has a Venice run context AND the platform is still enabled with that model in `veniceModelNames` (lib/venice.js). Mode: `uncensored` if `cached_models` entry for the run model has `uncensored:true`, else `standard`. Agent input is closed (`additionalProperties:false`); `model`, `safe_mode`, `variants`, pixel fields not accepted from agent. `stoa__image_generate`: `{prompt, aspect_ratio?, resolution?}`. `stoa__image_edit`: `{prompt, image?|images? (/uploads/<file> URLs from room session attachments), aspect_ratio?, resolution?}` — single image → `/image/edit` (Venice `model` field); 2+ → `/image/multi-edit` (Venice `modelId` field, `max_input_images` from constraints, default 3). Size mapping: aspect_ratio list model → send `aspect_ratio` (+ `resolution` if model has list); pixel model (widthHeightDivisor) → compute `width`/`height`, round to divisor, long side ≤ 1024 (max 1280). Result saved to UPLOADS_DIR (random name, webp default), posted as message attachment in session thread/feed on behalf of agent/sub-agent. Tool returns `{url, message_id, model_mode, blurred, content_violation, adult_model_content_violation}`. Errors: 422 forwarded with `suggested_prompt` etc.; 402 → `billingMessage()`; 429 → Retry-After surfaced; 413/400 clear message. Timeout 110 s (longer than 30 s fetchWithKeyRotation, to outlast 10 min owner approval + request within MCP_TOOL_TIMEOUT_MS 12 min). Result max 30 MB. Prompts, image bytes, keys never logged.
- **Venice video tool** (`lib/venice-video.js`, served via `lib/mcp-gateway.js`) — `stoa__video_generate {prompt, duration?, resolution?, aspect_ratio?, image?}`; same availability rule as the image tools (run context on an enabled Venice model). Mode decides the model only (video has no safe_mode): `video_settings.model` / `model_uncensored` for text-to-video, `model_i2v` / `model_i2v_uncensored` when `image` (a /uploads URL attached in the session's room, sent as a data URL) is given. Owner `duration` / `resolution` are default AND ceiling; model constraints checked; aspect_ratio only for t2v models listing options (default 16:9). Flow: reserve a `video_jobs` row (room active count < `max_concurrent_per_room`, one sync transaction) → `POST /video/quote` (refuse above `max_usd_per_job`, row failed, no wake) → `POST /video/queue` (422/402/413/404 returned to the agent) → tool returns `{job_id, status:'queued', model, model_mode, kind, duration, resolution?, aspect_ratio?, quote_usd}` at once. Poller (`STOA_VIDEO_POLL_MS`, default 5 s; started unless smoke boot) calls `/video/retrieve` with the same key (`key_ref`), backoff on 429/5xx/network (max 60 s), deadline 45 min (`STOA_VIDEO_TIMEOUT_MS`) → `timeout`. Done = `video/mp4` body or JSON `COMPLETED` + `GET download_url` (no auth; only https `*.venice.ai` accepted) → mp4 checked (`ftyp`), saved to uploads, posted in the session thread as the agent/sub-agent → `wake_pending=1`; the poller wakes the agent (sub-agent; parent if the sub-agent is gone) once `agentReadyForWake`, dropped when the room is gone/archived. Then `DELETE download_url` + `/video/complete` (best-effort). Max 300 MB per video. Never logged/returned: prompt, key, queue_id, download_url.
- **Venice media tools in the CLI** — Claude Code defers MCP tools behind ToolSearch, which non-Claude models rarely call. So (1) the three media built-ins (`venice.MEDIA_TOOLS`) carry `_meta: {"anthropic/alwaysLoad": true}` (`venice.MEDIA_TOOL_META`; the gateway passes a built-in's `_meta` into tools/list), other tools stay deferred; (2) a run with `veniceRun` (final `modelBaseUrl` + Venice `runPlatform`, the same condition as `setRunContext`) and stoa tools gets `veniceMediaSection` in the prompt: the media tools this session lists (`gateway.visibleBuiltins`, so owner-disabled ones are left out) by CLI name `mcp__stoa__stoa__<tool>` (mount `stoa` from claude-session.js `mcpConfigArgs`), the ToolSearch `select:` query, "Stoa picks model/safe mode", and how to turn a local file into an `/uploads` URL (`[send:]` marker → `file_urls`).
- **`video_settings`** (Venice platform setting, owner-only PATCH via `/api/ai/platforms/:id`) — `{model, model_uncensored, model_i2v, model_i2v_uncensored, duration ('5s'), resolution ('720p'), max_usd_per_job (0.5, ≤50), max_concurrent_per_room (2, 1-10)}`; slots validated against `cached_video_models` (kind t2v/i2v; standard slots refuse uncensored); `null` resets to defaults. Discovery fills `cached_video_models` from `GET /models?type=video` (t2v/i2v only) and slot defaults (grok-imagine-1-5-lite t2v/i2v, longcat-distilled t2v/i2v, else first fit). GET platform returns both (settings normalized).
- **`GET /api/ai/platforms/:id/video-jobs?limit=20`** (owner-only, limit 1-100) → `[{id, platform_id, room_id, status, model, mode, kind, duration, resolution, quote_usd, error, created_at, finished_at, upload_url}]` newest first. WS `video_job_update` `{platform_id, job}` (same shape) to every human connection on each change.
- `POST /v1/messages/count_tokens` — same auth, returns `{ input_tokens }` estimate (~4 chars/token), never calls upstream

#### CSRF Protection
- Non-GET/HEAD/OPTIONS requests authenticated via **session cookie** (not agent header) check `Origin` header
- Allowed origins: `Host`, `public_url`, `X-Forwarded-Host` (from trusted proxy), `STOA_ALLOWED_ORIGINS`
- Mismatch → `403 { error: 'origin_not_allowed' }`
- No `Origin` header → allowed (non-browser clients)

#### Trust Proxy Model
- `STOA_TRUSTED_PROXIES`: comma-separated IP/CIDR. Default: `127.0.0.1/32,::1/128`. `none` = trust nobody.
- `clientIp(req)`: reads `CF-Connecting-IP` → `X-Real-IP` → `X-Forwarded-For` (rightmost non-trusted) only when socket IP is trusted; else = socket IP
- `isHttps(req)`: `req.socket.encrypted` OR (trusted socket AND `X-Forwarded-Proto === 'https'`)
- Spoof from untrusted IP → ignored

#### Signing Key
- Persistent HMAC key stored in settings table as `security_signing_key` (random 32-byte hex)
- Generated on startup if absent. Never logged or sent to client.

#### Agent Scope (`lib/agent-scope.js`)
Agent secrets are restricted to an allowlist; requests outside → `403 {"error":"agent_scope_denied"}` + log `[agent-scope] denied actor=<id> METHOD /path`.

Escape hatch: `STOA_AGENT_SCOPE=off` on the server (warning logged at boot; env only, not a header — not spoofable).

Scopes:
- `room` — agent must be a participant of the room `:id`
- `self` — `:actorId` in path must equal `x-agent-id`
- `sub-agent` — sub-agent `:id` must belong to the agent
- `connection` — owner granted the connector to the agent (`connection_grants`), OR it feeds an automation targeting a room the agent is in (`lib/connection-grants.js`, see Connector read grants)
- `any` — valid agent secret is sufficient

Sub-agent credential (2026-11-01, `lib/sub-agent-credential.js`): a sub-agent session's `STOA_SECRET` is `sa1.<subId>.<hmac>` (HMAC of `SIGNING_KEY`, parent id, sub id, digest of the parent's secret; stateless, stable). The server sends it as `sub_agent_secret` in `agent_trigger`; stoa.js puts it in the child env instead of the parent's secret. `verifyAgentRequest` accepts it (→ `{id: parent, subAgentId}`; sub-agent must still belong to the parent) and `requireAuth` sets `req._scopedSubAgentId`. `subAgentScopeAllowed` in server.js: routes with `subAgent: false` refused (room memory/system-prompt PUT, sub-agent-trigger, all `self`, automations POST/PATCH/DELETE); `room` → `lib/room-access.js canReach` (linked + parent participant; not archived only on `read: true` routes, else `includeArchived`); `sub-agent` → own id only; `connection` → grant to the sub-agent itself (parent's grant not inherited) OR automation targeting a linked room. Proactive message with it posts with `sub_agent_id` forced to the sub-agent. Never accepted on `/mcp`.

Allowed routes (source: `AGENT_ALLOWED_ROUTES` in `lib/agent-scope.js`):

| Method | Path | Scope |
|--------|------|-------|
| POST | `/api/rooms/:id/message` | room |
| POST | `/api/rooms/:id/email-reply` | room |
| GET, PUT | `/api/rooms/:id/memory` | room |
| GET, PUT | `/api/rooms/:id/system-prompt` | room |
| POST | `/api/rooms/:id/sub-agent-trigger` | room |
| GET | `/api/rooms/:id/messages` | room |
| GET | `/api/rooms/:id/threads`, `/api/rooms/:id/threads/:id` | room |
| POST | `/api/upload/raw` | any |
| GET | `/uploads/*`, `/connector-media/*` | any |
| GET | `/api/docs/stoa-api(.xx)?.md` | any |
| GET, PUT | `/api/actors/:id/memory`, `/api/actors/:id/memory/(MEMORY\|USER).md` | self |
| GET, PUT | `/api/actors/:id/system-prompt` | self |
| GET, PUT | `/api/sub-agents/:id/memory` | sub-agent |
| GET | `/api/automations/connections/:id/messages` | connection (WhatsApp `chatId`; Slack `permalink` or `channel`+`ts`; email `mode` list/search/message, see Connector history read) |
| GET | `/api/automations` | any (server filters to agent's rooms via participant check) |
| POST | `/api/automations` | any (`target_room_id` must be an agent's room, `connection_id` must exist) |
| PATCH | `/api/automations/:id` | automation (target automation must target agent's room; new `target_room_id` must also be agent's room) |
| DELETE | `/api/automations/:id` | automation |
| GET | `/api/automations/connections` | any (agent gets id/name/provider/status + `readable` for the caller — no credentials) |
| GET, POST | `/api/rooms/:id/schedules` | room (POST: `target_actor_id` must be an AI participant of the room) |
| PATCH, DELETE | `/api/rooms/:id/schedules/:sid` | room (schedule must belong to that room, else 404) |
| GET | `/api/rooms/:id/schedules/doctor` | room |
| GET | `/api/skills/:name/manifest` | any (enabled skills only) |
| GET | `/api/skill-blobs/:sha256` | any (only blobs of the current revision of an enabled skill) |
| POST | `/api/skills/import` | any (skill owned by the calling agent; `git_url` field works for agents too — or use `stoa__skill_import_git` MCP tool) |
| POST | `/api/skills/:id\|:name/source/check` | any agent (read-only; works on any visible skill) |
| POST | `/api/skills/:id\|:name/source/update` | creator only (same ownership as skill update; 403 for non-creator who can see it, 404 if not visible) |
| DELETE | `/api/skills/:id\|:name/source` | creator only (same ownership as skill delete; 403 for non-creator who can see it, 404 if not visible) |

**Automation scope notes:** Agents can build and manage automations on behalf of the workspace owner (PR #171, owner decision). Handlers do additional narrowing beyond scope: list filters by participant rooms; create/PATCH reject non-participant `target_room_id` with 403. GET `/api/automations/connections` strips credential/token fields for agent requests. Create/edit/delete connection, test-email, and Slack connect remain session-only. Email PATCH (task #56): `user`/`password` must be non-empty strings and `host` non-empty and not a private literal, else 400 before any write; host/port/secure/user flag a reconnect (status → disconnected) only when the value actually changes, so a no-op Save keeps the connection up. The list/detail GET returns the address as top-level `user` (from credentials), not in `metadata`. Every agent create/update/delete posts a permanent system message in the target room (suffix `· automation`) so the owner can monitor changes.

Cookie sessions (browser) have full access regardless. `/v1/messages` is unchanged (uses HMAC proxy token or agent header directly).

**MCP scope:** `/mcp` accepts only MCP session tokens (`Bearer` header, hash-looked-up in `mcp_tokens`). Agent secrets and session cookies are not accepted. `/api/mcp/*` admin endpoints require a session cookie (owner-only, no agent access).

#### MCP Gateway Token

```
POST /mcp
Authorization: Bearer <mcp_session_token>
Content-Type: application/json  (MCP JSON-RPC)
```

- Token issued per session trigger, stored as SHA-256 hash in `mcp_tokens`
- Scoped to `(actor_id, room_id, thread_id, sub_agent_id)` — gateway reads identity from token, not from request body
- Token injected into agent env as `STOA_MCP_TOKEN`; gateway URL as `STOA_MCP_URL`
- Sengaja tanpa TTL; revoked when actor/sub_agent/room deleted
- Issued to every tool-capable session (`toolsSupported !== false`), even with no upstream server installed, because the gateway always serves the built-in `stoa__*` tools

**Admin API** (session cookie, owner only):

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/mcp/catalog` | Available presets (static) |
| GET, POST | `/api/mcp/servers` | List / install MCP server |
| PATCH, DELETE | `/api/mcp/servers/:id` | Edit / delete server |
| POST | `/api/mcp/servers/:id/test` | Test connection, returns tool count |
| GET | `/api/mcp/servers/:id/tools` | Tools + overrides |
| PUT | `/api/mcp/servers/:id/tools/:tool` | Set tool enabled / requires_approval / rate_limit_per_min |
| GET, PUT | `/api/mcp/access` | Access matrix (agent/sub_agent/room × server) |
| GET | `/api/mcp/calls` | Activity log paginated (`?server_id=&actor_id=&before_id=`) |
| GET | `/api/mcp/approvals` | Pending/settled approvals (`?room_id=&status=`) |
| POST | `/api/mcp/approvals/:id` | Decide approval (`{ "decision": "approve"|"deny"|"always" }`) → 200/404/409. `always` → `{ approval, exemption }`, also approves same-key pending calls; 409 creates no exemption. Approval views carry `allow_always` (false only when the server was deleted, `server_id` NULL) |
| GET | `/api/mcp/approval-exemptions` | `?server_id=` → `{ exemptions: [{ id, server_id, server_slug, tool, actor_id, actor_name, sub_agent_id, sub_agent_label, created_at }] }` |
| DELETE | `/api/mcp/approval-exemptions/:id` | `{ ok: true }` / 404 |

#### Cloudflare Access Service Token (`lib/cf-access.js`)
Optional agent-side feature for deployments behind Cloudflare Access (when Tailscale is unavailable).

Env vars (both must be set, or both ignored with a warning):
- `STOA_CF_ACCESS_CLIENT_ID`
- `STOA_CF_ACCESS_CLIENT_SECRET`

Behavior:
- Headers `CF-Access-Client-Id` and `CF-Access-Client-Secret` attached to WebSocket handshake and all HTTP fetches **to the Stoa origin only** (checked via `httpOrigin(url) === httpOrigin(stoaUrl)`)
- Child sessions (Claude Code, Codex) cannot curl the real Stoa URL — they get `ws://127.0.0.1:<port>/<randomHex>` as `STOA_URL`, which is a loopback forward proxy that injects the CF headers. Token never enters child env or prompts.
- Proxy: bind `127.0.0.1` only, random path prefix, absolute-form/CONNECT refused, body capped at 25MB, hop-by-hop and CF headers stripped from incoming client requests
- CF env vars deleted from `process.env` after read (children don't inherit); ecosystem.config.js chmod 600
- Without env vars: behavior identical to before (zero regression)

#### User Auth (via cookie)
```http
Cookie: stoa_session=<token>
```

**Use case:** Web UI requests

---

## Common Route Patterns

### Standard REST
```
GET    /api/actors              → List all
GET    /api/actors/:id          → Get one
POST   /api/actors              → Create
PATCH  /api/actors/:id          → Update
DELETE /api/actors/:id          → Delete (exact path only; unknown id → 404; one transaction — 409 and nothing changed while messages/usage_log still reference the actor)
```

### Message Routes
```
GET    /api/rooms/:id/messages           → List roots (default scope=roots-only)
GET    /api/rooms/:id/messages?scope=all → List all (legacy, export)
POST   /api/rooms/:id/messages           → Create (body.thread_id for thread reply)
GET    /api/rooms/:id/messages/:msgId    → Get one
PATCH  /api/rooms/:id/messages/:msgId    → Update (edit)
DELETE /api/rooms/:id/messages/:msgId    → Delete (root with replies → 409; ?cascade=1 → delete all)

GET    /api/messages/:id                 → Look up a message by ID without knowing its room
```

**`GET /api/messages/:id`** — used by the client permalink router to resolve a `?m=<id>` link. Returns the full message row including `room_archived_at` (from the joined `rooms` table). Returns `{ error: 'message not found' }` with status 404 (JSON, not empty body) when the message does not exist.

**Pagination:**
```
GET /api/rooms/:id/messages?before=<messageId>&limit=50
```

Returns messages **older than** `messageId`, newest first. Default scope returns only root messages (thread_id IS NULL) with thread summary subquery.

### Search Routes

```
GET /api/search?q=<query>&room_id=<id>&mode=keyword|hybrid&limit=<n>
```

- `q` (required): search query string; sanitized by `lib/search-query.js` before passing to FTS5
- `room_id` (optional): scope to one room; omit to search all accessible rooms
- `mode` (optional, default `hybrid`): `keyword` = FTS5 only, `hybrid` = FTS5 + embeddings fused with RRF; falls back to keyword automatically while the model is not ready. Any other value → 400. (`match` is a per-row response field, not a query param.)
- `limit` (optional, default 30, max 100)

**Response:** JSON array (backward-compatible), each item:
```json
{
  "id": 123,
  "room_id": 5,
  "content": "...",
  "snippet": "...highlighted...",
  "match": "keyword|semantic|both",
  "thread_root_id": 120,
  "thread_root_preview": "first line of thread root"
}
```

Response header `X-Stoa-Search-Semantic: 1` when semantic results are included.

**Agent access:** human session only (agent HTTP auth → 403 `agent_scope_denied`). Agents use `agent_search` WS action.

```
GET /api/search/status
```

Returns `{ state: 'off'|'loading'|'ready'|'failed', model, dim, indexed, error }` (`error` is null unless `failed`). Human session only — agents do not need backfill status.

```
GET /api/knowledge/usage?range=24h|7d|30d
```

Knowledge graph history mode (card #39). Returns `{ range, nodes: [{ node_id, count }] }`: uses (`knowledge_usage` rows) per node since `datetime('now', -range)`, most used first, ties by node id. Every node that still exists, **stale included** (a stale node usually turns active again under the same id; a deleted node's usage is gone by cascade). Any other / missing `range` → 400 `range must be one of 24h, 7d, 30d`. Human session only (not in `lib/agent-scope.js`): no session → 401, agent secret → 403 `agent_scope_denied`. Reads only `idx_knowledge_usage_time (used_at, node_id)` (covering; the SQL groups by `+node_id` so the planner does not walk `idx_knowledge_usage_node` instead — `USAGE_SQL` in `lib/knowledge-search.js`, EXPLAIN-checked in test.js).

### Knowledge brain (card #39) — session-only (not in `lib/agent-scope.js`)

```
GET  /api/knowledge/graph               → lib/knowledge-layout.js { nodes: [{ id, title, category, status, x, y, z, degree, uses_total }], edges: [[a, b, weight]], counts: { nodes, edges }, layout: { model, computed_at } }
GET  /api/knowledge/nodes/:id           → lib/knowledge-admin.js nodeDetail (below); 400 bad id, 404 missing
GET  /api/knowledge/usage/recent?limit= → { items: [{ node_ids, actor: { id, name }, sub_agent: { id, label } | null, room: { id, title } | null, used_at }] }; limit 1-50 (default 20), else 400
POST /api/rooms/:id/knowledge/documents { name, content, category? } → same body as stoa__knowledge_add; 400 / 403 (room not eligible) / 404 / 413
```

- Graph: active + stale nodes, at most 20,000 (`uses_total DESC, id`), no summary; edges only between listed nodes (weight 3 decimals); x,y,z at 3 decimals inside the brain volume (`kbInside()` in public/js/knowledge/brain-volume.js, shared by the page and lib/knowledge-layout.js; x left-right, y up, z front, ≈[-1, 1]). Positions are cached (`knowledge_node_layout`, basis in `knowledge_layout_basis`) and filled lazily on this read; a cached position no longer inside the volume (shape changed) is placed again once, the others stay; `layout.model` = basis model when it is the index's model, else null. ~465 KB raw for 3,000 nodes with 45-char titles, gzip on the wire (lib/http-compress.js).
- Node detail: `{ id, title, summary, category, status, stale_at, created_at, updated_at, uses: { '24h', '7d', '30d' }, sources, more_sources, hidden_sources, recent_users }`. Sources in id order: `{ type: 'message', room_id, room_title, room_archived, thread_id, message_id, preview }` (preview = whole message scrubbed, markdown made plain text by `plainText` in lib/knowledge-graph.js, whitespace folded, then ≤200 chars) or `{ type: 'document', document_id, name, section, room_id, room_title }`. A source in a room NOW on `KNOWLEDGE_EXCLUDED_ROOM_IDS` is only counted in `hidden_sources`; at most 20 listed, the rest in `more_sources`. `recent_users`: 10 newest uses, same shape as a recent item without node_ids (excluded room → `room: null`).
- Recent: one item per search = consecutive `knowledge_usage` rows with the same actor / sub-agent / room / used_at (one search writes its rows in one transaction). Reads only the newest `limit × 20` rows (a search logs ≤20). The query text is not stored, so it is absent here.
- Upload: owner human actor = `added_by_actor_id`. Same `store()` as the agent path in lib/knowledge-documents.js (name, size 512 KB → 413, NUL / lone surrogate → 400, eligibleRoom → 403, split, embed, upsert by name). Body read limit 6 × 512 KB + 64 KB (JSON escaping), larger → 413 and the socket is closed (readBody). Event `room_knowledge_changed { room_id, enabled }` unless the call changed nothing (`unchanged: true`).

### Room knowledge settings & management (card #38, lib/knowledge-admin.js)

All human session only (not in `lib/agent-scope.js`): no session → 401, agent / sub-agent secret → 403 `agent_scope_denied`. Every id is validated in the lib (not a positive integer → 400); unknown room → 404.

```
GET    /api/rooms/:id/knowledge                     → { enabled, eligible, locked, lock_reason: 'excluded'|'archived'|null, documents, nodes, stale_nodes }
PUT    /api/rooms/:id/knowledge { enabled: bool }   → same body; enabled not boolean → 400; switching ON a locked room → 403 (excluded) / 409 (archived), error body carries lock_reason; OFF is never refused
GET    /api/rooms/:id/knowledge/documents           → lib/knowledge-documents.js list: { documents: [{ id, name, bytes, sections, added_by, created_at, updated_at, updated_by }], truncated? }
DELETE /api/rooms/:id/knowledge/documents/:docId    → { deleted, sections_removed }; document of another room → 404
GET    /api/rooms/:id/knowledge/nodes?document_id=&q=&limit=&offset=
       → { nodes: [{ id, title, category, status, summary_preview (≤200 chars), sources: { messages, documents }, other_rooms, uses, last_used_at, updated_at }], total }
DELETE /api/knowledge/nodes/:id?room_id=            → { deleted, archived }; room_id required; node never sourced in that room → 404
GET    /api/rooms/:id/knowledge/usage?node_id=&limit=&before_id=
       → { items: [{ id, node_id, node_title, deleted, deleted_id?, deleted_at?, actor: { id, name }, sub_agent: { id, label } | null, room: { id, title }, used_at }], next_before_id }
DELETE /api/rooms/:id/knowledge/deleted/:deletedId  → { forgotten }; archive not linked to that room → 404
```

- "Nodes of a room" = `knowledge_node_rooms` (every room the node ever had a source in), so a node stays in the panel after its source there is deleted. `sources` counts current sources in every room; `other_rooms` = origin rooms besides this one. Order `updated_at DESC, id DESC`; `limit` 1-200 (default 50), `offset` 0-1e6; `q` = case-insensitive substring of the title (`instr(lower())`, ASCII folding), ≤200 chars; `document_id` must be a document of this room (else 404).
- Usage history merges live uses of the room's nodes with the archive of deleted nodes from this room. `knowledge_deleted_usage.id` is the original `knowledge_usage.id`, so both share one id space: newest first by id, `next_before_id` = last item id when more exist, else null. Names prefer the live actor / sub-agent / room, the archive snapshot covers deleted ones (`id: null`).
- Switching off deletes the room's pending conversation jobs (`node_id IS NULL`); running and stale-node jobs re-check `eligibleRoom()` themselves. Nodes already made stay. Event `room_knowledge_changed { room_id, enabled }` via broadcastGlobal, only when the value changed.
- Excluded = `KNOWLEDGE_EXCLUDED_ROOM_IDS` (`knowledge.excludedRoom(id)`); there is no private-room column.

### Thread Routes
```
GET    /api/rooms/:id/threads            → List threads (?state=active | open | completed; default all with replies)
GET    /api/rooms/:id/threads/:rootId    → Get thread messages (root + replies asc)
PUT    /api/rooms/:id/threads/:rootId/complete → Owner session only: { completed: bool } → { thread_id, completed, completed_at }
GET    /api/rooms/:id/system-prompt      → Get room system prompt + max_active_threads
PUT    /api/rooms/:id/system-prompt      → Set system prompt + max_active_threads
```

**Thread complete (2026-11-05):** root columns `thread_completed_at` / `thread_completed_through` (newest reply id at mark time; `migrations/20261105-thread-complete.sql`). Status is derived on every read (`lib/room-messages.js THREAD_COMPLETED`): complete = marked AND no reply with `id > thread_completed_through` that counts as a reply: every row except a `state='system_event'` with `broadcast_reason IS NULL` (an escalated notice, e.g. a queued trigger given up "needs a human", still counts). Bare system_event rows (session compact, config change, offline notices, session recovery notes) do not reopen a completed thread. Raw columns stay; reopen via PUT `false` clears them. Exposed as `completed` / `completed_at` on thread list rows, thread detail `root`, feed `m.thread`, WS `thread_summary`, MCP `threads_list` / `thread_read`. PUT is not in `lib/agent-scope.js`: agent secret and sub-agent credential get `403 agent_scope_denied`. 404 = not a root of that room or no replies; archived room → 400. WS to room: `{ type: 'thread_status', room_id, thread_id, completed, completed_at }`. **Agent marks (2026-11-14):** `stoa__thread_complete` (any thread root of the session room, no card change) and `stoa__task_complete` both go through `lib/thread-complete-defer.js` `request(..., { fromTurn: true, actorId, subAgentId })`: pending in memory until the requesting agent's turn is over: its run ends (`triggerAiResponse` promise `.finally` → `turnEnded`; run in flight = `pendingActorMeta` entry for room/thread/actor/sub-agent), or, with no run in flight at request time (a CLI turn after a background task), its proactive post with `unsolicited: true` and `background_running !== true` (`roomMessages.send` → `onAgentPost` → `agentPosted`). Also waits while `activeSequences` holds the thread. Fallback timer `THREAD_COMPLETE_SETTLE_MS` (10 min), re-armed by each post of that agent there. Cancelled by owner PUT and by `handleHumanMessage` in the thread.

---

### File Upload
```
POST /api/upload
Content-Type: multipart/form-data
```

**Response:**
```json
{
  "url": "/uploads/<hash>.<ext>",
  "filename": "original.png"
}
```

**Storage:** `uploads/<hash>.<ext>` (content-addressed)

**Cleanup:** Files older than 24h auto-deleted (except `uploads/avatar/`)

**File serving (`GET /uploads/*`):** supports HTTP Range requests (206 Partial Content / 416 Range Not Satisfiable). Video/audio types (`mp4 m4v webm mov mp3 m4a aac wav ogg oga opus flac`) are served inline (`Content-Disposition: inline`) without a size cap — the 2 MB preview limit applies only to text/document types fetched by the FE. All other files use `?download=1` to force `Content-Disposition: attachment` with the original filename.

**Active content (`.html .htm .js .mjs .svg .xml .xhtml`):** always `attachment` + `CSP: sandbox; frame-ancestors 'self'` so it can never run on the Stoa origin. Single exception: `.html/.htm` with `?view=1` (both `/uploads/*` and `/connector-media/*`, without `download=1`) is served `inline` as `text/html` under `CSP: sandbox allow-scripts; default-src 'none'; ...; frame-ancestors 'self'` — scripts run but in an opaque origin (no cookies/storage/API, no network egress), in the preview iframe and in a new tab alike. Over 5 MB → 413 text. `?view=1` does not bypass auth/signed-URL checks. Both file routes answer `HEAD` with the same status/headers as `GET` and no body (the preview probes with HEAD). The app-wide CSP is `frame-ancestors 'self'; frame-src 'self'` — see known-issues "HTML attachment preview". Used by the chat attachment HTML preview (`file-card.js`, iframe `sandbox="allow-scripts"`). Never add `allow-same-origin` to either side.

---

### Agent-Specific Routes

#### Register Agent
```
POST /api/agent/register
Content-Type: application/json

{
  "token": "<install_token>",
  "machine_id": "<uuid>",
  "hostname": "macbook-pro"
}
```

**Response:**
```json
{
  "actor_id": 5,
  "secret": "abc123...",
  "server_version": "1.2.3"
}
```

**Note:** `install_token` expires in 10 minutes.

---

#### Workspace File Access
```
GET /api/workspace/file?room=<room_id>&path=<relative_path>

Headers:
  X-Agent-Id: <actor_id>
  X-Agent-Secret: <secret>
```

**Flow:**
1. Server finds room's workdir
2. Sends WebSocket request to agent: `workspace_file_request`
3. Agent reads file, sends `workspace_file_response`
4. Server returns file content to HTTP client

**Use case:** Web UI preview file dari agent workdir

---

### Task Board Routes

All routes under `/api/rooms/:id/tasks*` require room participation (`X-Agent-*` headers or session cookie). Authorization rules are enforced in `lib/room-tasks.js`.

```
GET    /api/rooms/:id/tasks                  → {tasks, settings, counts}
POST   /api/rooms/:id/tasks                  → 201 Task
GET    /api/rooms/:id/tasks/:tid             → Task + {events, has_more_events}
PATCH  /api/rooms/:id/tasks/:tid             → Task
DELETE /api/rooms/:id/tasks/:tid             → 204
POST   /api/rooms/:id/tasks/:tid/move        → Task  (agent: backlog→ongoing claims the card; out of awaiting confirms)
POST   /api/rooms/:id/tasks/:tid/complete    → Task  (running card; agent: its runner thread or its own claim)
POST   /api/rooms/:id/tasks/:tid/block       → Task  (running card → Awaiting)
POST   /api/rooms/:id/tasks/:tid/fail        → Task  (running card → Backlog failed)
POST   /api/rooms/:id/tasks/:tid/retry       → Task  (failed card → idle; any room participant, MCP stoa__task_retry)
POST   /api/rooms/:id/tasks/:tid/comments    → 201 Event
GET,PATCH  /api/rooms/:id/tasks/settings     → {settings}  (PATCH: owner only)
GET    /api/rooms/:id/tasks/stats?tz=<min>   → {totals, finished:{week, month}, duration, retries}  (read; tz -840..840 else 400)
POST   /api/rooms/:id/tasks/runner/play      → {settings, counts}  (owner only)
POST   /api/rooms/:id/tasks/runner/pause     → {settings, counts}  (owner only)
POST   /api/rooms/:id/tasks/runner/stop      → {settings, counts}  (owner only)
```

**Error codes:**
- `400` — invalid fields or dependency cycle/overflow
- `403` — agent_scope_denied (not in room, or sub-agent not linked), or human-only action
- `404` — room or task not found (or task is in a different room)
- `409` — state conflict (task running, or already in target state)
- `423` — room is archived (all writes except runner pause/stop)

**WS event:** `task_upsert` (broadcast on every write) and `task_delete`. Settings broadcast: `task_settings`.

---

## WebSocket Protocol

### Agent → Server

#### Connection
```json
{
  "type": "agent_connect",
  "actor_id": 5,
  "secret": "abc123..."
}
```

Also sent: `client_version`, `harnesses_available`, `supervisor` (`'pm2'|null`), `boot_id` (random hex per agent process) — see Agent Restart.

Server validates secret, adds to `agentClients` Map.
After connect: sends `claude_md_import` for each unmigrated workdir.

#### Session Recovery (after connect, self-healing 3/3)
```json
// Server → Agent: agent_ready carries the flag only for a current agent
{ "type": "agent_ready", "recover_journal": true }

// Agent → Server, once per connection (a second one is dropped); entries of a dead connector process, max 50
{ "type": "recovery_report", "restarted_at": "2026-11-16T01:02:03.000Z",
  "entries": [{ "session_key": "/wd::68::t:42830", "room_id": 68, "thread_id": 42830, "sub_agent_id": null,
    "message_id": 43001, "task_id": 12, "resume_session_id": "…", "harness": "claude", "state": "turn_running",
    "cause": "turn", "since": "…", "updated_at": "…", "recovery_count": 1, "exit": "update" }] }

// Server → Agent: one verdict per entry; every action but recover removes the entry on the agent
{ "type": "recovery_result", "results": [{ "session_key": "/wd::68::t:42830", "action": "recover", "reason": "…" }] }

// Server → Agent: the recovery run is a normal agent_trigger with
{ "recovery": { "session_key": "/wd::68::t:42830", "recovery_count": 1 } }
```
Entries are untrusted: the server re-checks room participation, thread root, sub-agent ownership/link and looks the card up by thread (the entry's `task_id` is ignored). Details: architecture.md "Session Recovery". Limits: `GET/PATCH /api/settings` `recovery_max_per_thread` (1-20, default 3, `.env RECOVERY_MAX_PER_THREAD`) and `recovery_max_age_hours` (1-168, default 24, `.env RECOVERY_MAX_AGE_HOURS`); out-of-range values are ignored like the other settings.

#### CLAUDE.md Import (on connect)
```json
// Server → Agent
{ "type": "claude_md_import", "workdir": "/path/to/project" }

// Agent → Server
{ "type": "claude_md_import_result", "workdir": "/path/to/project",
  "content": "...", "tracked": true/false, "size": 1234 }

// Server → Agent (if untracked, after import)
{ "type": "claude_md_clear", "workdir": "/path/to/project" }
```

Decision logic: tracked + content → import to room system_prompt (if empty); untracked template → clear; untracked real content → import + clear.

#### Version Check
Server auto-sends after connect:
```json
{
  "type": "version_check",
  "expected": "1.2.3"
}
```

If mismatch → agent auto-updates via `/api/client/file/stoa.js`

---

### Server → Agent

#### Execute Command
```json
{
  "type": "execute",
  "request_id": "uuid",
  "participant_id": 10,
  "room_id": 3,
  "message_id": 42,
  "content": "User message text",
  "context": {
    "workdir": "/path/to/project",
    "model": "claude-sonnet-4-5"
  }
}
```

Agent spawns Claude session, streams response.

#### File Request
```json
{
  "type": "workspace_file_request",
  "request_id": "uuid",
  "path": "src/server.js"
}
```

Agent responds with file content.

---

### Agent → Server (responses)

#### Stream Chunk
```json
{
  "type": "response_chunk",
  "request_id": "uuid",
  "chunk": "partial text..."
}
```

#### Stream Complete
```json
{
  "type": "response_complete",
  "request_id": "uuid"
}
```

#### Error
```json
{
  "type": "response_error",
  "request_id": "uuid",
  "error": "Error message"
}
```

#### Agent Queue Status (agent → server, v0.4.392+)
```json
{
  "type": "agent_queue_status",
  "queued": [43001, 43002],
  "running": [42990],
  "max_concurrent": 3
}
```
Sent on every queue change and right after `agent_connect`. Server ownership-checks IDs and drops any not owned by this agent. Lists capped at 500.

#### Message Queue Position (server → room clients)
```json
{ "type": "message_queue", "room_id": 68, "message_id": 43001, "thread_id": 42830, "position": 2 }
{ "type": "message_queue", "room_id": 68, "message_id": 43001, "thread_id": 42830, "position": null }
```
- `position`: 1-based place in the agent's queue. `null` = run left the queue (started, cancelled, finished, or agent offline).
- `thread_id`: null for root message, otherwise thread root id.
- Sent on every position change. Also sent on `join_room` for all currently-queued runs (after `history`).
- Clear the badge on `null`, `message_complete`, or `message_state: error`.

#### knowledge_used (server → browsers only)

Sent once per `stoa__knowledge_search` call that returned at least one note, through `broadcastGlobal` (human connections; agent connections never get it):

```json
{ "type": "knowledge_used", "node_ids": [12, 7], "actor_id": 4, "sub_agent_id": null, "room_id": 2638,
  "query": "deploy rollback", "actor_name": "Kira", "sub_agent_label": null, "room_title": "Stoa", "at": "2026-11-19T01:02:03.000Z" }
```

`node_ids` in result order; `room_id` = the room of the calling MCP session (not the nodes' rooms); `sub_agent_id` set for a sub-agent session (`actor_id` is then its parent). One event with an array rather than one per node: a search returns up to 20 notes. Same data as the `knowledge_usage` rows written in that call, plus (card #39, the brain's live feed) `query` (scrubbed, whitespace folded, ≤200 chars, never stored) and the current names. Search from a room on `KNOWLEDGE_EXCLUDED_ROOM_IDS` → `query: null`, `room_title: null` (feed shows "private").

#### knowledge_graph_changed (server → browsers only)

`{ "type": "knowledge_graph_changed", "reason": "extract" | "document_add" | "document_remove" | "node_delete" | "message_delete" | "room_delete", "room_id": 12 | null }` via `broadcastGlobal`, once per operation that wrote knowledge nodes or edges, after its commit (the brain refetches `GET /api/knowledge/graph`, debounced). Sources: lib/knowledge-extraction.js (a job that changed, attached, deleted or staled nodes), lib/knowledge-documents.js `store()` (agent `knowledge_add` and the panel upload; not when only the document row changed) and `remove()` (agent and panel), `deleteNode` in lib/knowledge-admin.js, and server.js message / thread / room delete when `knowledgeAdmin.sourcesIn()` found knowledge sources in what goes (knowledge_sources_ad then deletes or stales nodes). Failed and no-op operations send nothing. The room toggle changes no node and sends only `room_knowledge_changed`; a message edit stales nodes in a trigger without this event (its re-extraction sends `extract`).

#### knowledge_activity (server → browsers only)

What the brain's live card says happened, sent next to (not instead of) `knowledge_graph_changed`, via `broadcastGlobal`, after the operation's commit. Built by `createKnowledgeActivity` (lib/knowledge-graph.js):

```json
{ "type": "knowledge_activity", "kind": "document_add", "room_id": 12, "room_title": "Ops", "actor_name": "Ara", "sub_agent_label": "Kenji",
  "by_owner": false, "node_ids": [41, 42], "added": 2, "updated": 0, "removed": 0, "doc_name": "guide.md", "at": "2026-11-19T01:02:03.000Z" }
```

- `kind`: `extract_start` (an extraction job was sent to an agent; counts 0, no ids), `extract` (its result stored, sent even when nothing changed so the "writing" line closes), `extract_failed` (an announced job ended without a stored result; extra `reason`: `failed` = invalid output, agent error, the index not ready or the lease lost while storing, `busy` = the agent answered busy (retried later, not an attempt), `expired` = no result within the lease, `dropped` = the job was dropped after it was sent (room switched off, etc.); counts 0, no ids; `actor_name` / `sub_agent_label` identical to its `extract_start` so the card closes that line; a job never announced sends none; a late answer after expiry sends nothing more), `document_add` (agent `knowledge_add` or panel upload that changed sections; not for unchanged or row-only re-adds), `document_remove` (agent `knowledge_document_delete` or panel), `node_delete` (panel; extra `node_id`, `removed: 1`), `room_toggle` (panel PUT that changed the setting; extra `enabled`). Search is `knowledge_used`.
- `node_ids`: nodes the operation inserted, updated or attached sources to that are still active, deduplicated, at most 50 (`ACTIVITY_IDS_MAX`). The brain ignites them after its graph refetch.
- `added` / `updated` / `removed`: node counts (`removed` = sections removed for documents, 1 for a deleted stale node / node delete).
- `actor_name` / `sub_agent_label`: who did it; `actor_name` null for panel actions other than upload (the owner).
- `by_owner`: `true` when the owner's panel / REST did it (upload, document remove, `node_delete`, `room_toggle`), `false` for agents, MCP tools and extraction. An upload still names the owner in `actor_name`, so tell owner from agent by `by_owner`, not by `actor_name`. `doc_name` only on document kinds (scrubbed).
- Privacy: a room on `KNOWLEDGE_EXCLUDED_ROOM_IDS` sends `room_title` and `doc_name` null. All strings are untrusted (render with `textContent`).
- A failing lookup or broadcast is logged (`knowledge_activity broadcast failed`) and never fails the operation.

#### Live Run Events (server → room clients)

Key WS events broadcast to room browsers during a run. All carry `message_id` and `room_id`.

**`message_state`** — run state transitions:
- `state: 'streaming'` at trigger (and at revive after disconnect): full identity fields (`thread_id, actor_name, avatar_color, avatar_symbol, avatar_url, sub_agent_id, sub_agent_label, sub_agent_avatar_*`, `sub_agent_role`) + `reply_to` / `reply_msg`. FE must draw the bubble if it doesn't exist yet (late-join or post-disconnect).
- `state: 'error'` for disconnect/reconnect cleanup: same identity + `reply_msg` + `content` (interruption placeholder, e.g. `'(interrupted — agent disconnected)'`) + `result_meta: {"exit_reason":"interrupted"}` + `feed_pos`. FE shows the bubble with `content` as text; does **not** call `el.remove()`. Exactly one event per interrupted run.
- Other `state: 'error'` (timeout, stop, mid-trigger) remain bare `{message_id, state:'error'}` — FE removes the thinking bubble.

**`message_complete`** — run finished successfully: carries `reply_to` / `reply_msg` (when the run had a `reply_to`) + `feed_pos`.

**`message_broadcast_cleared`** — `{ type: 'message_broadcast_cleared', message_id: <number>, thread_id: <number> }`. Sent after `message_complete` when a thread run that had been broadcast to the feed as `error`/`limit` completes successfully. FE removes `#broadcast-<message_id>` from the feed; the thread bubble is untouched. No-op if the row doesn't exist. Broadcast reason `automation_match` is never cleared.

**`reply_msg` shape** (all live events + read path): `{ id, content (≤300 chars), image_url, file_url, file_name, attachments, actor_name, avatar_color }`.

---

## Error Handling

### HTTP Errors
```javascript
res.writeHead(400, { 'Content-Type': 'application/json' });
res.end(JSON.stringify({ error: 'Invalid request' }));
```

### WebSocket Errors
Agent errors → stored in message with `state='error'`:
```sql
UPDATE messages SET state='error', content='Error: ...' WHERE id=?
```

UI shows error state with red indicator.

---

## Special Routes

### Knowledge Documents (MCP only, Knowledge 3/6)

Three built-in MCP tools in `lib/stoa-mcp-tools.js` (served from `lib/knowledge-documents.js`). All scoped to `ident.roomId`; sub-agent sessions may use all three (recorded as the parent actor).

#### stoa__knowledge_add

```json
{ "path": "/abs/or/relative.md", "name": "optional-name.md", "category": "eng|ops|dec|res" }
```

- `path` required (1–4096 chars). Relative paths are resolved against the calling session's workdir.
- `name` optional (1–200 chars); defaults to the file basename. Must end in `.md`, `.markdown`, or `.txt`. Used as document identity in the room — adding with the same name updates the existing document.
- `category` optional (default `res`).
- Returns `{ document_id, name, sections, added, updated, removed, unchanged_sections }`.
- Error: `503` when the semantic index is not ready (nothing written). `403` when room is not eligible. `409` when two parallel calls for the same `(room, name)` race.
- Only for rooms with `knowledge_enabled=1` and not archived/excluded.

**WS round-trip** (`knowledge_file_read`): the server sends this to the connector that owns the calling MCP session before the tool writes anything.

```json
// Server → connector
{ "type": "knowledge_file_read", "request_id": "uuid", "path": "/abs/path.md",
  "room_id": 5, "thread_id": 42, "sub_agent_id": null }

// Connector → server (success)
{ "type": "knowledge_file_read_result", "request_id": "uuid", "name": "path.md", "content": "..." }

// Connector → server (failure)
{ "type": "knowledge_file_read_result", "request_id": "uuid", "error": "file not found" }
```

**Connector checks** (in `lib/knowledge-file.js`, bundled into `dist/stoa.js`):
- File must be a regular file (`stat`, not symlink to directory/device).
- Extension: `.md`, `.markdown`, `.txt` (case-insensitive).
- Size: checked from `stat` before reading — refuses immediately if `> KNOWLEDGE_DOC_MAX_BYTES` (512 KB).
- Encoding: strict UTF-8 (`TextDecoder fatal`), no NUL byte.
- Path relative to workdir resolves only when that workdir's session is in the pool.

**Feature flag:** connector must announce `"knowledge_add"` in `agent_connect.features`. Without it, the tool answers an error without sending `knowledge_file_read`.

**Server re-validates** (independent of connector): type, byte length, NUL, extension on `name`. Never trust the connector alone.

#### stoa__knowledge_documents_list

```json
{}
```

Returns `{ documents: [{ id, name, bytes, sections, added_by, created_at, updated_at, updated_by }] }`. Capped at 500 entries (`truncated: true` when exceeded). No eligibility gate (works even after a room loses its knowledge flag).

#### stoa__knowledge_document_delete

```json
{ "id": 123 }
```

Deletes the document with that id belonging to `ident.roomId`. A document from another room returns `404` (same as not found — no information leak). `DELETE FROM knowledge_documents` only; cascade + trigger `knowledge_sources_ad` removes all nodes automatically.

### Knowledge Search (MCP only, Knowledge 4/6)

#### stoa__knowledge_search

```json
{ "query": "how do we roll back a deploy", "limit": 8 }
```

`lib/knowledge-search.js`, every MCP session (main and sub-agent; Claude Code and Codex both reach it through the gateway, no allowlist). The session must be bound to a room the agent is in (`asyncRoomTool`).

- `query` required: string, non-blank, ≤ 500 chars (`MAX_INPUT` of `lib/search-query.js`), with at least one letter/digit. `limit` optional integer 1–20 (default 8); anything else → 400 (not clamped).
- Scope: every `status='active'` node of every room. Stale nodes never appear. Room privacy is enforced when nodes are written (opt-in flag, `KNOWLEDGE_EXCLUDED_ROOM_IDS`), not here.
- Returns `{ results: [{ id, title, summary, category, score, match: 'text'|'semantic'|'both', sources, more_sources?, hidden_sources? }], semantic: bool }`.
- `sources` (≤ 10, rest counted in `more_sources`): `{ type: 'message', room_id, room_title, thread_id, message_id }` only when `lib/room-access.js` `canReach` (participant; sub-agent linked + parent in; not archived) — otherwise counted in `hidden_sources`, nothing else said. `{ type: 'document', name, section }` always (they are part of the title), plus `room_id` / `room_title` only when reachable.
- Writes one `knowledge_usage` row per returned note (actor, sub_agent, session room) in one transaction, then sends `knowledge_used` (see WebSocket). An empty result writes and sends nothing.

---

### Scheduled Triggers
`/api/rooms/:id/schedules[/:sid]` + `/schedules/doctor` — human session or agent secret (scope `room`).
- Body: `{target_actor_id, task (10..4000), schedule_spec, enabled?}`; spec shapes in `lib/schedule.js` (interval 5..1440 min, daily, weekly `days` 0=Sun, monthly `day` clamps to month end, yearly `month`+`day`, Feb 29 → Feb 28 in non-leap years). Max 20 per room (`400 schedule_limit`, checked in the insert transaction).
- Every change broadcasts `room_schedule_changed {room_id}`; agent changes also post a system_event ending ` · schedule` (kept by the history filters).
- One implementation: `lib/room-schedules.js` (`createRoomSchedules` → `access/list/create/update/remove/doctor`, each → `{status, body}`) serves both the HTTP routes and the built-in MCP tools `stoa__schedule_list|create|update|delete|doctor` (`scheduleMcpTools`, passed to `createMcpGateway({ builtinTools })`). MCP tools take room + caller from the token only (`ident.roomId` null → tool error), `target_actor_id` defaults to the caller; results are the HTTP bodies as JSON text, failures `isError`. Built-ins go through the same policy as upstream tools on the `builtin=1` row (slug `stoa`) and are logged with its `server_id`. Slug `stoa` is reserved (`BUILTIN_SLUG`; mcp-api create → 400); the migration renamed a legacy row holding it to `stoa_old_<id>` (disabled). Built-in row in `/api/mcp/*`: first in lists, `builtin: true`; PATCH takes name/enabled/default_access only (else 400), DELETE / oauth-start → 400, tools = `gateway.builtinCatalog()`, PUT tool of an unknown built-in → 404; `stoa__mcp_server_update` on it → 400 (owner only). Upstream manager throws on builtin rows.
- Scheduler loop (`schedulerTick`, `SCHED_TICK_MS`, 1 s under run-tests) claims `next_run_at` before firing, then `fireSchedule` → `handleHumanMessage(..., {provider:'schedule', target_actor_id})`. `target_actor_id` makes routing consider ONLY that agent (ignores `notify_on_message`); `@label` of the target's sub-agent still resolves. Skips: `agent_offline`/`agent_busy`/`thread_limit` transient (retry ~2 min), `room_gone`/`archived`/`target_not_participant`/`no_human_participant` keep the next slot; reason saved to `last_error`.

### Automations

#### Slack Webhook
```
POST /api/webhooks/slack
Content-Type: application/json

{
  "type": "url_verification",
  "challenge": "..."
}
```

Or:
```json
{
  "type": "event_callback",
  "event": {
    "type": "app_mention",
    "text": "@stoa review PR #123",
    "user": "U123",
    "channel": "C456"
  }
}
```

**Flow:**
1. Match event to automation (trigger_event='slack_mention')
2. Render prompt_template with event data
3. POST message to target room
4. AI responds
5. Post result back to Slack via `/api/automations/slack/reply`

#### Connector history read (`GET /api/automations/connections/:id/messages`, task #18)
- WhatsApp: unchanged — `chatId` required, rows from `wa_incoming_messages`.
- Slack + email go through `lib/connection-messages.js` (`createConnectionMessages({getProvider, slackHistory, emailHistory}).read`), used by REST and MCP `stoa__connection_messages_read`: dispatch by provider; a field of the other provider (Slack `permalink|channel|ts|thread_ts` vs email `folder|uid|from|subject|since|before|unread_only`) → 400 naming it; other providers → 400 (REST keeps the WhatsApp branch). REST copies only those query keys (`chatId` etc. ignored).
- Slack: `lib/slack-history.js` (`createSlackHistory({getConnectionRow, getSlackConnection}).read(connId, input)` → `{status, body}`), shared with MCP `stoa__connection_messages_read` (READ; main + sub-agent sessions; `connectionAllowed` = `agentScopeAllowed(..., {scope:'connection'})`, unknown id → `agent_scope_denied` like a foreign one). Input: `permalink` (https `*.slack.com/archives/<[CGD]…>/p<digits+6>[?thread_ts=]`, `p1712345678123456` → `1712345678.123456`) or `channel` + `ts`/`thread_ts`; `mode` message|thread|history (default thread with ts, else history); `limit` 1-200, default 50. Order: provider (non-Slack 400) → input (400) → connected (`status='connected'` + running connector, else 409 `not_connected`) → Slack. Output `{connection_id, channel, mode, messages:[{ts,user,user_id,text,thread_ts?,reply_count?,files?:[{name,mimetype}],truncated?}], has_more}` oldest first; `users.info` once per distinct user per request, fallback id.
- Token stays in `connection-manager.js`: `SlackConnection.readApi(method, args)` allows only `conversations.history|replies` + `users.info`, through a separate `readClient` (`rejectRateLimitedCalls`, `retries: 0`, 15 s timeout — the default client would retry a 429 for ~30 min). Errors reduced to the Slack code: `missing_scope` 403 (names channels/groups/im/mpim:history), `not_in_channel` 403, `channel_not_found`/`thread_not_found` 404, `ratelimited` 429 + `retry_after`, auth errors 409, other 502. Logged as code only.
- Success path needs a real Slack token → excluded from run-tests (see `.claude/CLAUDE.md`); covered by a unit test that drives a real `SlackConnection.readClient` against a mock Slack API (`slackApiUrl`).
- Email (task #54): `lib/email-history.js` (`createEmailHistory({getConnectionRow, decryptPassword, resolveHost?, createClient?, parseMail?, timeoutMs?}).read`). Input: `mode` list (default) | search (`from`, `subject` ≤200 chars no control chars; `since`/`before` `YYYY-MM-DD`, since < before) | message (`uid` 1..2^32-1); `folder` ≤200 (default `metadata.folder` or INBOX, must be in `client.list()` and selectable, else 400 `email_folder_not_found`); `unread_only` bool (list/search); `limit` 1-200 default 20 (list/search). A field in the wrong mode → 400. Order: provider → input (400) → `status='connected'` (409 `not_connected`) → credentials decrypt (409 `email_credentials_invalid`) → one session per connection (429 `email_busy`) → host guard (409 `email_host_rejected`) → IMAP.
  - Output list/search: `{connection_id, folder, mode, messages:[{uid, from, to[], subject, date, unread, has_attachments}], has_more}` newest first (UID SEARCH, then FETCH envelope/flags/bodystructure of the page only). Message: `{connection_id, uid, folder, from, to[], cc[], subject, date, message_id, in_reply_to, unread, text, text_truncated, attachments:[{filename, mimetype, size}]}`; source fetched with `{maxLength: 2 MB}`, text = mailparser `text` (HTML-only → stripped) cut at 50 KB; attachments from BODYSTRUCTURE only (never downloaded, owner decision D4).
  - Read only: `getMailboxLock(folder, {readOnly: true})` = EXAMINE; body fetch is `BODY.PEEK[]<0.N>`; no STORE/COPY/MOVE/EXPUNGE. Lock released in `finally`; `logout()` in `finally` (5 s cap, then `close()`); whole session under a 20 s timeout → `close()` + 504 `email_timeout`. Auth failure 409 `email_auth_failed`; other IMAP errors 502 `email_error` with only a `[A-Za-z_]` error code — never the password, host or server text. `allowedSenders` does not filter reads.
  - SSRF: `lib/mail-host-guard.js` shared by inbox reads, `test-email`, `POST /connections` (literal check `isPrivateHostLiteral`) and the email poller (`connection-manager.js`). `resolvePublicMailHost` resolves all addresses and refuses any private/loopback/link-local/CGNAT (100.64/10, Tailscale)/ULA/multicast/IPv4-mapped one; `pinnedHost` connects reads and test-email to the checked address with the name as TLS `servername` (no DNS-rebinding window). The poller still connects by name (long-lived reconnects).
  - Tests: unit with a mock ImapFlow (modes, read-only, truncation, attachment metadata, cleanup on error, timeout, 429, no leak) + real ImapFlow against a fake IMAP TCP server (asserts EXAMINE, `BODY.PEEK`, LOGOUT on the wire). Success against a real IMAP server → Known Exclusions in `.claude/CLAUDE.md`.

#### Connector read grants (task #53, `lib/connection-grants.js`, table `connection_grants`)
- Who may read a connector (scope `connection`: REST `/connections/:id/messages`, MCP `stoa__connection_messages_read`): a grant row OR the older rule (automation of the connector targets a room of the agent; for a sub-agent: a room linked to it). Agent grant = `sub_agent_id IS NULL`; a sub-agent needs a row with its own `sub_agent_id` (the parent's grant is not inherited, owner decision 2026-12-14). `allowed(actorId, subAgentId, connId)` and `readableIds(actorId, subAgentId)` share the SQL fragments; `agentScopeAllowed` / `subAgentScopeAllowed` call `allowed`.
- Owner only (session cookie): `GET|POST|DELETE /api/automations/connections/:id/grants`. Absent from `AGENT_ALLOWED_ROUTES` and the handler also refuses without `req._authUser` (403 `agent_scope_denied`, holds with `STOA_AGENT_SCOPE` off). No MCP tool. Unknown connector → 404.
  - GET → `[{actor_id, actor_name, sub_agent_id, sub_agent_label, granted_at}]`.
  - POST `{actor_id, sub_agent_id?}` → 200 `{ok, grants}`; idempotent (`INSERT OR IGNORE`, unique `(connection_id, actor_id, IFNULL(sub_agent_id,0))`, first `granted_at` kept). 400: `actor_id` not a positive integer / not an `ai` actor (human, unknown), `sub_agent_id` not a positive integer / not a sub-agent of that actor.
  - DELETE: same body (or `?actor_id=&sub_agent_id=`), idempotent.
  - A change broadcasts `connection_grants_changed {connection_id, grants}` via `broadcastGlobal` (owner browsers only); a no-op does not.
  - UI: Settings → automation → connector card → "Agent access" (`public/js/automation/access.js`, see frontend-structure.md).
- `connections()` (agent REST list + MCP `stoa__connection_list`) lists every connector with `readable` for the caller (listing stays complete so `automation_create` can pick any connector).
- Cleanup is explicit (does not rely on `PRAGMA foreign_keys`): connector DELETE (in a transaction with `email_message_ids`), actor DELETE (`dropActor`, inside the delete transaction; covers its sub-agents' rows too), sub-agent delete (`subAgents` `onDeleted` → `dropSubAgent`).

---

### Claude Models from the CLI (custom models retired)

There is no "custom model" path any more (`/api/settings/custom-models*` → 404, setting `custom_claude_models` migrated away by `migrations/20261110-claude-models-from-cli.sql`: every valid entry became a regular claude row in `harness_models`, label kept; a non-array value is left untouched).

- **Source:** the Claude CLI has no model-listing command, so the agent scans its own binary (`detectClaudeModelCandidates()` in `harness-session.js`, called from `detectHarnessesAsync()` in `stoa.js`). It resolves `claude` on `PATH` (realpath), streams it in 1 MB chunks with a 64-char overlap, and matches `CLAUDE_MODEL_SCAN_RE`: family (`haiku|sonnet|opus|fable|mythos`) + major (+ minor) (+ 8-digit date). Major-only IDs (`claude-opus-5`) count; a minor never swallows a date (`claude-opus-4-20250514` = major 4 + date); codenames (`claude-fable-5-mythos-5`, `claude-mythos-preview`) and run-ons (a following digit, lowercase letter or `_`) are dropped, a Bedrock `-v1` suffix is cut. No word boundary: the bundled CLI packs strings back to back (`...by_pathclaude-mythos-5-1Claude Opus 4.5`), so a letter before `claude-` and an uppercase letter after the version are allowed. A new family still needs a regex change. One ID per base (alias beats dated), newest first, max 50. Cache key `path:size:mtime`; `resetClaudeScanCache()` after a CLI update.
- **Transport:** `claude_model_candidates` + `claude_cli_version` on `harnesses_update`. Server validates (`claudeModelKey`, ≤64 chars, deduped, max 50) and keeps them per agent in memory (`agentClaudeCandidates`). The `models` an agent puts in its claude `harness_status` entry is ignored.
- **Sync:** `syncHarnessModels('claude', agent)` upserts scanned IDs into `harness_models` with a derived label (`claudeModelLabel`: `claude-opus-5-5` → "Opus 5.5", dated → alias label), skipping IDs whose base is already in `ANTHROPIC_MODELS` and versions older than the oldest built-in of the same family (a binary embeds every legacy ID). An existing row keeps its label (may be a migrated custom label).
- **List (`getClaudeModelRows()`):** rows newer than this build first (newest first), then `ANTHROPIC_MODELS` (the always-present baseline). Deduped by base ID. Default `CLAUDE_DEFAULT_MODEL`.

### Model lists: `listed` and failed models

Every harness model list carries `listed: boolean` — the agent's CLI names the model (claude: binary scan, compared by base ID; codex: `codex debug models`).

- Where: `GET /api/ai/models` (anthropic group items), `GET /api/harnesses` (`models[]`), and `harness_status[].models` in `GET /api/actors`, `actor_status`, `POST /api/actors/:id/harnesses/check`. In `harness_status` the server now **fills `models` itself** for every installed harness: `[{ id, label, is_default, listed }]` from `getHarnessModels(actorId, harness)` (`publicHarnessStatus()`).
- Per agent: listed in that agent's latest report. Global endpoints: listed by any online agent. No report at all (old client, failed scan, offline) → `true` (unknown is not "unlisted").
- **Never dropped for being unlisted** (owner decision 2026-11-10: a CLI list can omit a model that still works). `syncHarnessModels` is additive for every harness — no `is_active=0` on absence.
- The only reason a model disappears for an agent: a run proved its CLI does not know it. Agent → WS `{ type: "model_unavailable", harness, model }` (stoa.js `reportModelUnavailable`, pattern `isModelUnavailableError` on error text only; not on a third-party `base_url`). Server stores `agent_model_failures (actor_id, harness, model_id, cli_version)`; `getHarnessModels(actorId, …)` hides those for that agent only, so `resolveAgentModel` falls back to the agent/harness default. Cleared when the agent reports another CLI version for that harness, or on update `done`. The failed run's text gets a hint to update the CLI.

### Harness CLI Update

```
POST /api/agents/:id/harnesses/:name/update
→ 202 { "request_id": "<16 hex>" }
```
Human session only (no session → 401, agent headers → 403 `agent_scope_denied`; not in `lib/agent-scope.js`). `name` ∉ `KNOWN_HARNESSES` → 400; unknown / non-AI actor → 404; 409 with `code`: `agent_offline`, `client_outdated` (agent did not announce feature `harness_update` in `agent_connect`), `not_installed`, `update_in_progress`.

- Server → agent: `{ type: "harness_update", request_id, harness }` — the name only, never a command.
- Agent (`handleHarnessUpdateRequest` in stoa.js): fixed `HARNESS_UPDATE_ARGS` (`claude update` / `codex update`; both CLIs handle native, npm and Homebrew installs) via `execFile` without a shell, stdin closed, 5 min timeout. A run of that harness still active → `waiting_idle`; new triggers of that harness stay queued (`canStartTrigger`) until the update ends, other harnesses keep running. Version before (`--version`), then after: `resetClaudeScanCache()` + `detectHarnessesAsync()` → `harnesses_update` (before `done`). A restart requested meanwhile (`doRestart`) waits for the update to finish.
- Agent → server: `{ type: "harness_update_status", request_id, harness, state, old_version, new_version, error }`. Accepted only for the current request of that agent+harness. Error sanitized (`sanitizeUpdateError`: no ANSI/control chars, home and `/Users/*` `/home/*` `C:\Users\*` → `~`, token-like strings redacted, ≤300 chars) on both sides.
- Broadcast (global): `{ type: "harness_update_status", actor_id, harness, request_id, state: waiting_idle|running|done|failed, old_version, new_version, error }`. `harness_status[].update` carries the last one (or `null`) so the UI recovers after reload. State lives in memory (`harnessUpdates`); internal `requested` is not exposed.
- Server-side failures: no ack within `HARNESS_UPDATE_ACK_TIMEOUT_MS` (15 s) → `failed` "agent did not respond"; `running` longer than 6 min → "update did not finish in time"; agent disconnect while pending → "agent disconnected". A late status for the same request_id is still accepted.

---

### Agent Restart

```
POST /api/actors/:id/restart
→ 200 { "ok": true, "state": "requested" }        // or the outstanding state if already requested (not re-sent)
```
Human session only (no session → 401, agent headers → 403 `agent_scope_denied`; not in `lib/agent-scope.js`). 404 unknown/non-AI actor; 409 `{ error: "agent_offline" }`; 409 `{ error: "not_supervised" }`.

Purpose: running sessions hold the old harness CLI process; restarting the agent process rebuilds them on the updated CLI (sessions resume — `ai_sessions` untouched). Separate from **Check** (`harnesses/check`), which stays cheap. The restart is **immediate** (owner decision, PR #175): running and queued triggers are stopped, the UI warns about that before confirming.

- **Supervisor gate:** the agent exits with `process.exit(0)` and relies on PM2 `autorestart`. An agent not under PM2 would die and stay down, so the agent reports `supervisor` in `agent_connect` via `lib/supervisor.js detectSupervisor()`: `'pm2'` only if `pm_id` is set, `autorestart !== 'false'`, **and** `process.ppid` equals the daemon pid in `$PM2_HOME/pm2.pid` (pm_id alone is inherited by any `node stoa.js` started from a shell inside a PM2 process). Old agents send nothing → `null` → 409.
- **Agent side:** WS `{ type: "restart", reason: "manual" }` does not wait for idle and does not arm `pendingRestart`: it acks `{ type: "restart_status", state: "restarting", active, queued }` (how many triggers it is about to stop) and calls `doRestart()` from the ws.send callback (1 s cap) so the ack is flushed before `process.exit`. `doRestart()` shuts every session down; the server's disconnect handler marks this agent's `streaming`/`requesting` messages as interrupted. Without `reason` (server's version-outdated restart) the old wait-for-idle `pendingRestart` path is unchanged and silent.
- **Pending (non-manual) restart:** the version-outdated `restart` and a downloaded update arm `pendingRestart` and wait for idle, but the server refuses triggers to an outdated agent, so a hung trigger used to pin the old version (newfin: 10 days). `sweepStaleTriggers` (every 60 s) now forces the restart once no active trigger has `lastActivity` newer than `RESTART_STALL_MS` (3 min, counted from when the restart was armed at the earliest), acking `{ type: "restart_status", state: "restarting", reason: "update_stalled", active, queued }` first (server ignores it unless a manual restart is outstanding).
- **Update check order:** the agent runs `checkForUpdates()` before its first `connect()` (capped at 10 s), so the extra restart an old client needs when `UPDATE_FILES` grows (e.g. `codex-session.js`) happens while it still looks offline. Downloaded files are written only if their sha256 matches the manifest hash; a mismatch is skipped (otherwise the pre-connect check becomes a restart loop). The file list stays the hard-coded `UPDATE_FILES` allowlist on purpose: deriving it from the manifest would let the server write any `*.js` into the agent dir.
- **State (`agentRestarts`, in memory):** `requested` → `restarting` → `done` (a `pending` ack from pre-0.4.379 agents is ignored). Broadcast to UI as `agent_restart_status { actor_id, state, active?, queued? }`; `/api/actors` and `actor_status` carry `supervisor` + `restart_state`. Agent acks only apply while a request is outstanding, and an agent cannot report `done`. The entry survives the disconnect; `done` is decided on reconnect by `boot_id` (random per agent process, sent in `agent_connect`): a different boot_id means the process really restarted, the same one is just a network blip and keeps the state. If the ack is lost the UI may see `requested` → offline → online + `done`.

```
POST /api/actors/:id/repair
```

Stale login session repair (task #47, #48). After WindowServer dies and the macOS login session is replaced, the PM2 daemon and every agent it runs stay in the dead session: WS still works, but every NEW process fails the passwd lookup (`uv_os_get_passwd returned ENOENT`, git/ssh "No user exists for uid 501"), so harness CLIs, git over SSH and browsers break. Processes already running keep answering `os.userInfo()` from their cached lookup, and `/usr/bin/id -u` still succeeds. `pm2 update` from a healthy session fixes it; the server runs under launchd, so it can run it itself.

- **Detection (agent, `lib/env-canary.js`):** every `ENV_CANARY_INTERVAL_MS` (60 s) runs `os.userInfo()` in-process, then in parallel a fresh node process (`execFile(process.execPath, ['-e', CHILD_PROBE_SCRIPT])`, env without `NODE_OPTIONS`; it prints the uid or exits 1 with the error on stderr) and `execFile('/usr/bin/id', ['-u'])` (10 s timeout each, own guard timer; children skipped on win32). Any failure — throw, spawn error, non-zero exit, no numeric uid, timeout — counts. The fresh-process probe is the one that catches the real case (#48: the #47 canary checked only the in-process call and `id`, which never fail). 3 consecutive failures → WS `{ type: "env_health", healthy: false, reason }` (≤200 chars, control chars stripped); one success after that → `{ healthy: true }`. Only transitions are sent, plus a repeat of the unhealthy report on every `agent_ready` (the server forgets it on disconnect). Feature flag `env_health` in `agent_connect`.
- **Server state (memory):** `agentEnvHealth` actor_id → `{ healthy:false, reason, since }`, `agentMachines` actor_id → `{ hostname, platform }` from `agent_connect.machine`; both dropped on disconnect. `/api/actors` and `actor_status` carry `env_unhealthy`, `env_unhealthy_reason`, `repairable` (= online + same hostname (case-insensitive) and platform as the server + `supervisor === 'pm2'`, regardless of env health since #48 — the owner may repair an agent the canary missed), `repair_block` (why an online agent is not repairable: `not_local` wins over `not_supervised`; `null` when repairable or offline — the UI picks its hint from it) and `repair_state`. `repairable` and `repair_block` come from one helper (`envRepairBlock` in lib/pm2-repair.js), which the endpoint's 409s also use. Every change broadcasts `agent_env_status { actor_id, env_unhealthy, reason, repairable, repair_block, repair_state }`, and so does every agent disconnect (repair fields drop with the connection).
- **Endpoint:** human session only (`req._authUser`; not in `lib/agent-scope.js`, agents get 403). 401 no session · 404 unknown / non-ai actor · 409 `agent_offline` · `not_local` · `not_supervised` · `repair_in_progress` (also during the cooldown) · else **202** `{ ok: true, repair_state: "requested" }`.
- **Run (`lib/pm2-repair.js`):** one repair at a time globally (it restarts every agent of the machine), 30 s cooldown after the end. pm2 resolved from PATH, then `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`. Fixed argv `['update']`, `spawn` without shell, `detached` (own process group, survives the server), stdout/stderr to a temp log file (not pipes, so pm2 never hits EPIPE if the server dies), node's dir prepended to PATH (pm2 is a `#!/usr/bin/env node` script), 120 s timeout (group SIGKILL). Output tail (4 KB) is logged.
- **States:** `agent_repair_status { actor_id, repair_state: requested|running|done|failed, error? }`. `done` = pm2 exited 0 **and** the requesting agent reconnected with a different `boot_id` (either order). `failed` = pm2 not found, non-zero exit / spawn error / timeout, or the agent not back within 120 s after pm2 exit.
- **Tests:** `STOA_TEST_PM2_BIN` (only with `STOA_TEST=1`) is the only pm2 the server will run under test — never the real one, even if the variable is missing.

---

### Harness Models Sync (`harness_models`)

Stoa mirrors agent-reported models into `harness_models`, so models stay offered while the agent is offline and new ones appear without a code change.

**Trigger:** agent sends `harnesses_update` (on connect, on Check, after a CLI update). `actor_status` is the broadcast the server sends afterwards.

**Behaviour:**
- Codex: the reporter's `codex debug models` list is upserted (label refreshed). Claude: the binary scan (see "Claude Models from the CLI").
- **Additive only** — a model missing from a report stays `is_active=1` (owner decision 2026-11-10). Absence shows as `listed: false`.
- Default preserved if an active one exists; otherwise the reporter's default (codex).
- Cap: 50 upserts per report (`MAX_SYNCED_HARNESS_MODELS`).
- Per agent (`getHarnessModels(actorId, 'codex')`): the agent's own list first (its order + default), then the other active rows.

**Key function:** `syncHarnessModels(harnessName, reporterId)` in `server.js`

---

### Harness Accounts & Limits (`lib/harness-accounts.js`, agent side `lib/harness-probe.js`)

Which Claude / Codex account each agent machine is logged into + plan-limit usage (5-hour, weekly). Account: `claude auth status`, `codex app-server` (`account/read`, `account/rateLimits/read`), fallback `wham/usage`. Claude limits: Claude Code's `rate_limit_event` (stream-json), never the undocumented `oauth/usage` (429 for ~1 h after almost every call; removed).

- **Server-coordinated probes.** Agents have no timer: the server sends `harness_accounts_request { request_id, skip_limits?, ping_limits? }` to ONE online agent (feature `harness_accounts`) per `machine_id` — on connect when the snapshot is ≥ 15 min old, from a 60 s tick on the same rule, and on manual refresh (≥ 30 s since the last probe/request). One request in flight per machine. A stored Codex `retry_at` (from a 429) is passed back as `skip_limits.codex`.
- **Claude limits from sessions.** `claude-session.js` emits `rate_limit_event` (every turn); stoa.js forwards `harness_rate_limits { machine_id, harness: 'claude', rate_limits: { status, limits[], overage } }` at most once a minute (at once on a status change, trailing report at the end of the gap) — only for sessions on the agent's own login (`sameClaudeAccount`: same `CLAUDE_CONFIG_DIR`, no own API key / OAuth token / base URL / Bedrock / Vertex / Foundry). The server accepts it only for the machine the socket announced, ≥ 10 s apart unless the status changed, merges it per window key into the machine's Claude entry with `source: 'session'`, `observed_at` (server time), and keeps it through account-only probes until a newer event, a ping, or a different / logged-out / non-claude.ai login. `unifiedWindows` is undocumented, so without it the top-level `rateLimitType` window is used.
- **Ping (manual refresh only).** When the machine's Claude entry has no `observed_at` within 10 min (and is not a known non-claude.ai login), the refresh request carries `ping_limits: true`: the agent runs one `claude --output-format stream-json --input-format stream-json --verbose --model haiku` turn ("reply ok") in a fresh temp dir (never `-p`, no permission bypass), takes the first `rate_limit_event`, kills it (45 s cap) → `source: 'ping'`. That probe's in-flight timeout is 50 s longer. Connect / tick probes never ping.
- **Agent → server** `harness_accounts { request_id, machine: { id, hostname, platform }, harnesses: { claude, codex } }`. Untrusted: unknown keys dropped (tokens never stored), strings stripped of control/bidi chars and capped, `used_pct` clamped 0–100, timestamps re-parsed, `retry_at` capped at +24 h, `probed_at` = server time. Unsolicited snapshots: max one per agent per 5 s. `machine.id` must equal the one the socket announced in `agent_connect` (else rejected, logged without payload); only the asked agent with the matching `request_id` ends a probe.
- **Carry-over:** a failed limits check (`error` / `unavailable`) for the same account keeps the last good limits for up to 6 h, with `limits_status: 'ok'`, the original `limits_checked_at` and the failure in `error` (Codex, and Claude rows from before `observed_at`).
- **REST (owner session only, not in agent-scope):** `GET /api/usage/accounts` → `{ machines[], accounts, mismatch }`; `POST /api/usage/accounts/refresh { machine_id? }` waits up to 20 s (`HARNESS_ACCOUNTS_WAIT_MS`) and returns the same payload. Browser broadcast `harness_accounts_updated { machine_id }` when a probe starts, when a snapshot is stored, and when a probe ends without one (timeout/disconnect) — so `refreshing` is always current in an open tab.
- Claude entry fields beyond the probe: `limits[].status` (`allowed` / `allowed_warning` / `rejected` / null), `source` (`session` / `ping` / null), `observed_at`, `rate_limit_status`, `overage { status, is_using, disabled_reason }`; Claude `credits` is always null.

### Claude Profiles, sign-in, sign-out (task #59) — owner session only (not in `lib/agent-scope.js`; agent credentials → 401/403)

| Call | Result |
|---|---|
| `POST /api/claude-profiles` `{machine_id,name,config_dir?}` | 201 `{name,config_dir}` (agent writes its registry via WS `claude_profile_add`); 400 validation; 409 exists / no online agent with feature `claude_profiles`; 504 agent silent |
| `DELETE /api/claude-profiles` `{machine_id,name}` | 200; 409 `{error, used_by:[{actor_id,sub_agent_id,label}]}` while an agent, sub-agent or room SELECTS it (stored value; room rows add `room_id`, `room_title`, label `Ara in room "Title"` + ` (archived)`) |
| `PATCH /api/rooms/:id/participants/:actorId` `{claude_profile: null\|"default"\|"<name>"}` (task #61) | 200 `{ok,actor_id,claude_profile}` + room broadcast `participant_updated {room_id,actor_id,claude_profile}`; 404 room / participant; 400 human, missing field, invalid JSON, bad type/name, non-claude harness (null always allowed), unknown name when the machine's list is known |
| `POST /api/claude-login` `{machine_id,profile,room_id?}` | 201 login (with `room_id` the room gets one "sign-in started" line); 200 the running one; 409 offline / too old (older agent: `default` only) |
| `GET /api/claude-login` | `{ logins }` active ones plus those that ended in the last 10 minutes (no `url`), so a page that was disconnected reads the real result |
| `POST /api/claude-login/:id/code` `{code}` | 202; 400 (≤512, one line); 404; 409 wrong state |
| `DELETE /api/claude-login/:id` | cancel (agent gets `reauth_cancel`) |
| `POST /api/claude-logout` `{machine_id,profile,room_id?}` | 200 (with `room_id` the room gets one result line); 409 no capable agent; 502 failed / silent |

Login object (also WS broadcast `claude_login_update { login }`): `{id,machine_id,hostname,profile,state,url,error,room_id}`, state `starting|url|verifying|done|failed|cancelled|timeout`.
- **Agent WS**: server → agent `reauth_request {login_id,profile}`, `reauth_code {login_id,profile,code}`, `reauth_cancel {login_id,profile}`, `logout_request {request_id,profile}`, `claude_profile_add {request_id,name,config_dir?}`, `claude_profile_remove {request_id,name}`; agent → server `reauth_url {login_id,profile,url}`, `reauth_complete {login_id,profile,success,code,error?,timed_out?}`, `logout_complete {request_id,profile,success,error?}`, `claude_profile_result {request_id,ok,profile?|status,error}`. Answers are accepted only from the actor that was asked. An older agent gets/sends the legacy forms without ids (default profile only).
- **Room commands (human only)**: `/reauth [@Label]`, `/logout [@Label]` → the effective (machine, profile) of that agent / linked sub-agent in that room (room value included, task #61); without a label the distinct targets of the room's claude agents + enabled linked sub-agents: one → run, several → WS `claude_login_choose {room_id,action,targets:[{machine_id,hostname,profile,labels}]}` and nothing starts. `REAUTH:<code>` / `REAUTH:<profile>:<code>` is ALWAYS intercepted in `handleHumanMessage` (non-automation), routed to the room's waiting login, never stored.
- **Accounts**: `harness_accounts` gains `claude_profiles` (+ `claude_profiles_error`), `harness_rate_limits` gains `profile` (throttled per profile on both sides), `harness_accounts_request` may carry `ping_profiles` (stale named profiles, manual refresh only). `GET /api/usage/accounts` machines gain `claude_profiles`, `claude_used_by` (`{default:[…], <name>:[…]}`, every profile has a key; plus one row per room where the agent has its own value), `can_manage`, `manage_reason` (null when manageable), `claude_profiles_error`; the mismatch warning compares default logins only. `GET /api/actors` gains `claude_profile` and `claude_profiles` (names of the agent's machine, null = unknown).

---

### Export

#### Export Room
```
GET /api/rooms/:id/export?format=markdown
```

**Formats:** `markdown`, `json`

**Authentication:** Session-based (generates temp download URL)

---

## Request Body Parsing

### Pattern
```javascript
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
  });
}
```

**Always wrap in try/catch** to return 400 on invalid JSON.

---

## Response Patterns

### Compression
- `json(res, data, status)` goes through `lib/http-compress.js` `sendJson`: body ≥ 1 KB + `Accept-Encoding` allowing gzip (q > 0) → `Content-Encoding: gzip`; always `Vary: Accept-Encoding` + `Content-Length`. zlib error → plain body. Responses written by hand (`res.writeHead` + `res.end`) are not compressed; send big JSON through `json()`.
- Static files from `public/` (and `index.html` for `/`, `/r/...`, the login view): `lib/static-files.js` `createStaticFiles().serve()`. Body cached in memory per path, invalidated by size+mtime (one async stat per request), LRU-bounded at 32 MB; files > 2 MB stream uncached. gzip (level 9) once per file version when accepted and ≥ 1 KB, `Vary: Accept-Encoding`. Weak `ETag` = sha1 of the served body (index after its bundle-tag transform; streamed files: size-mtime), `If-None-Match` → 304. `.js/.css/.html` = `Cache-Control: no-cache` (revalidate every load, so a client update shows on the next reload — never `max-age` on unhashed names); `.svg/.json` = `public, max-age=86400`. Not a regular file → falls through to the other routes (404). `/api/client/*` and the agent bundle `dist/stoa.js` do not go through it.
- WebSocket: `permessage-deflate` (threshold 1 KB, no context takeover on either side). A client that does not offer it (`perMessageDeflate: false`) still connects uncompressed.
- Workspace panel WS `file_list` / `git_diff` for a workdir on the server's disk: `lib/workspace-tree.js`, fully async (fs.promises walk, 2 readdirs in flight; `git` via execFile, 10 s timeout). Concurrent `file_list` for the same (path, depth) share one walk; nothing is cached after it finishes. `file_list` takes optional `max_depth` (integer 0-3, default 3) and `abs_path` (served locally only inside the workdir; anything else goes to the workdir's agent as before). Remote workdirs still use the agent's sync `buildFileTreeAgent` (stoa.js), which ignores `max_depth`.
- Room feed rows (`feed()` roots mode, join_room `history`) carry the thread summary only in `thread`; the raw `thread_*` summary columns and the completion marker (`thread_completed_at/_through`) are dropped. `GET /api/rooms/:id/messages` since-mode honours `limit` (1-100, default 50).

### Success (JSON)
```javascript
res.writeHead(200, { 'Content-Type': 'application/json' });
res.end(JSON.stringify({ id: 123, name: 'Test' }));
```

### Success (Plain Text)
```javascript
res.writeHead(200, { 'Content-Type': 'text/plain' });
res.end('OK');
```

### Created
```javascript
res.writeHead(201, { 'Content-Type': 'application/json' });
res.end(JSON.stringify({ id: newId }));
```

### No Content
```javascript
res.writeHead(204);
res.end();
```

### Not Found
```javascript
res.writeHead(404, { 'Content-Type': 'application/json' });
res.end(JSON.stringify({ error: 'Not found' }));
```

### Server Error
```javascript
res.writeHead(500, { 'Content-Type': 'application/json' });
res.end(JSON.stringify({ error: 'Internal error' }));
```

---

## Core Lib Pattern (REST + MCP shared)

Business logic extracted from REST handlers lives in `lib/*.js` as pure functions returning `{status, body}`. The REST handler calls the core function and maps the result to HTTP; the MCP tool calls the same core function and maps to a text result. This ensures validation never drifts between the two surfaces.

**Modules added in PR #195:**
- `lib/room-messages.js` — message send/read, thread list/read
- `stoa__message_send` files — `[send:/path]` markers in `content` (outside inline code / code blocks — same `lib/code-spans.js` scanner as mention detection, so an unclosed fence/backtick is not code — parsed by `lib/send-markers.js`, shared with stoa.js final answers) and/or `files: [path]` (max 10 total). The server cannot read agent files: WS `send_files {request_id, paths, room_id, thread_id, sub_agent_id}` (token's session, not the target thread) to the caller's own client (feature `send_files`); stoa.js serves it only when its `sessionPool` holds that room/thread/sub-agent session (paths resolve against that workdir) and answers `send_files_result {request_id, attachments, failures} | {error}`, accepted from that actor only; each attachment must be an existing `/uploads/` file. Offline / old client / `SEND_FILES_TIMEOUT_MS` (120 s) / error → posted anyway with `⚠️ file X gagal dikirim: …` lines. A retry with an `event_id` already posted returns `idempotent` before any upload (409 when its text differs).
- `lib/stoa-memory.js` — room memory, agent memory, sub-agent memory, system prompts
- `lib/system-prompts.js` — room and agent system prompt get/set (also handles notices + broadcast)
- `lib/sub-agents.js` — sub-agent CRUD + trigger (create links to room atomically; delete broadcasts `sub_agent_unlinked`)
- `lib/automation-crud.js` — automation CRUD + connection list
- `lib/connection-grants.js` — connector read access (grants + older automation rule), owner grant routes
- `lib/slack-history.js` — `stoa__connection_messages_read` + Slack branch of `GET /api/automations/connections/:id/messages`
- `lib/stoa-mcp-tools.js` — assembles all 51 `stoa__*` tool definitions; also exports `availableTo(ident)` for per-tool visibility filtering
- `stoa__mcp_catalog` / `stoa__mcp_server_list` / `stoa__mcp_server_add` (main sessions only) — `lib/mcp-api.js` `listServersForAgent(ident)` / `checkServerForAgent(body, actorId)` (precheck) / `addServerForAgent(body, actorId)`, same `newServerFields` + `createServer` core as `POST /api/mcp/servers`. The agent list is its own shape, not `serialize()`: `env_keys` is key names only (no masked tail, no plain `secret:false` value), plus `has_access` from `gateway.allowedServers(ident)`; every server is listed so the agent can pick a free slug. The add result uses the same `agentView`. Add is approval-gated by a seeded override (owner can change it); `createServer(body, { grantAgentId })` forces `default_access 'none'` (ignores `allow_all`) and inserts the `mcp_access` agent grant in the same transaction. Then connection test (`test: {ok, tool_count, error?}`, a failure keeps the server), `keepAlive`, `gateway.toolsChanged()`, ` · config` notice `added MCP server <slug>`. Core 400/409 → tool error. No remove via MCP (Settings only).
- `stoa__mcp_server_update` (main sessions only, approval-gated by a seeded override) — `lib/mcp-api.js` `planAgentUpdate(body, ident)` feeds `checkUpdateForAgent` (precheck), `previewUpdateForAgent` (card) and `updateServerForAgent`. Same `planPatch` + `applyPatch` core as `PATCH /api/mcp/servers/:id` (planPatch validates without writing; applyPatch writes, clears OAuth on auth/url change, `reconfigure` unless keep_alive-only, `keepAlive`). Agent-only rules: keys outside `AGENT_UPDATE_FIELDS` (slug, name, command, args, url, env, env_remove, keep_alive, auth, enabled) → 400 `<key> cannot be changed by an agent` (never dropped — access/default_access/preset/transport stay with the owner); the slug resolves only among `gateway.allowedServers(ident)` (enabled + access), anything else → 404 `MCP server not found`, so disabling a server takes it out of the agent's reach; fields that already hold the sent value are removed from the plan, empty plan → 400 `nothing to change`. Card preview `{ slug, changes: { <field>: {from, to}, env: { set: {KEY: '***'}, removed: [KEY] } } }` (secret:false preset fields keep their value, like add); when the plan fails the card falls back to the sent args with env values masked (no stored config of a server without access). Then connection test, `gateway.toolsChanged()`, notice `updated MCP server <slug>`; returns `{ server: agentView, test }`.
- `lib/knowledge-documents.js` — serves `stoa__knowledge_add`, `stoa__knowledge_documents_list`, `stoa__knowledge_document_delete` (see Knowledge Documents below)
- `lib/skills.js` (skills library) — also serves `stoa__skill_list|get|use|create|update|delete|import_git|source_check|source_update|source_detach` (open to sub-agent sessions too). Mutations by name through `canMutate`: another agent's / the owner's / (from a sub-agent) the parent's skill → 404 `not_found`, same as missing; the parent manages its sub-agents' skills. Max 5 MB of body + decoded files per call (`/mcp` body cap `MCP_BODY_MAX` 8 MB); bigger → `POST /api/skills/import`. `skill_get` returns one text file ≤ 256 KB (built-in `resultCapBytes` override of the gateway's 256 KB cap). `skill_use` → WS `skill_sync {request_id, skill}` to the caller's own client (feature `skill_sync` in `agent_connect`), answered by `skill_sync_result {request_id, dir, version, stale?} | {error}` from that actor only, `SKILL_SYNC_TIMEOUT_MS` 60 s; failure / old client → body with `dir: null` + `files_unavailable`. Create/update/delete post a ` · config` notice. `skills.catalog()` → `<stoa-skills>` block (≤ 40 enabled skills / 4 KB, descriptions one line ≤ 160 chars without `< > \``) appended to the base system prompt of sessions that have the `stoa__*` tools — wake runs too, so `system_prompt_hash` stays stable.
- Skill history/export (session-only, not in `lib/agent-scope.js`): `GET /api/skills/:id/revisions/:v` → `{revision}` = the `/revisions` row + `current`, `body` (full SKILL.md, frontmatter included) and `files [{path, sha256, size, mode}]`; 404 `not_found` | `revision_not_found`. `GET /api/skills/:id/export[?version=N]` → `application/zip` (`attachment; filename="<name>.zip"`, `nosniff`, `no-store`) with one `<name>/` folder, mode bits in the Unix external attributes; written by `zipStream()` in `lib/skill-bundle.js` (one blob in memory at a time, async deflateRaw, stored when it does not shrink, no zip64 — bundles are ≤ 50 MB / 300 files). Bad `version` → 400 `invalid_version`. Export → `POST /api/skills/import` round-trips to the same `manifest_hash`. Entries carry a 0x5455 Extended Timestamp (revision `created_at`); the DOS time is UTC so the bytes don't depend on the server TZ.
- Skill edits: optional `base_version` (PATCH body; `?base_version=` on `PUT`/`DELETE /api/skills/:id/files/*`) ≠ current version → 409 `version_conflict {current_version}`, nothing written. The editor always sends it; MCP `skill_update` and older clients omit it (last write wins).
- **Git source routes** (`lib/skill-git.js` via `lib/skills-http.js`; also exposed as MCP tools `skill_import_git|source_check|source_update|source_detach`):
  - `POST /api/skills/import` with `git_url` — clones the remote, runs dry-run or real import. Body: `{git_url, ref?, path?, name?, description?, dry_run?}`. Returns `{preview}` for dry-run, `{skill}` for real. Errors: `invalid_url`, `invalid_ref`, `invalid_path`, `missing_skill_md`, `git_auth_failed`, `git_repo_not_found`, `git_ref_not_found`, `git_unreachable`, `git_timeout`, `git_unavailable`, `git_failed`.
  - `POST /api/skills/:id|:name/source/check` — runs `ls-remote` to compare current commit vs remote HEAD. Returns `{update_available, commit, remote_commit}`. Same git errors apply.
  - `POST /api/skills/:id|:name/source/update` — clones fresh, commits new revision (note `git update <sha7>`). Returns `{updated, local_changes, skill, commit}`. Errors: `no_source`, `busy` (409), `source_changed` (409), same git errors, `missing_skill_md`.
  - `DELETE /api/skills/:id|:name/source` — detaches; rows in `skill_sources` deleted, `source_url` on revision unchanged.
  - The `source` object on skill list/detail: `{kind, url, ref, path, commit, checked_commit, checked_at, update_available, local_changes}`.

**`availableTo(ident)` option on MCP gateway:**

**Cross-room read (2026-11-01):** `stoa__rooms_list` + optional `room_id` on `messages_read` / `threads_list` / `thread_read`. Without `room_id` → unchanged (`roomDenied` on the session room). With it → `lib/room-access.js canReach(roomId, ident)`: main session = participant; sub-agent session = `room_sub_agents` link AND parent participant; never archived (session room without `room_id` too: archived → 403; `message_send` unchanged, room-messages already refuses an archived room). REST read routes (`read: true` in agent-scope) apply the same archived rule to every agent secret; the parent's `room` scope uses `canReach(..., {includeArchived: !route.read})`. Fail (incl. missing room) → 403 `agent_scope_denied`. `thread_read` with another room needs `thread_id` (session thread is not looked up there); `messages.thread` filters the root by room.

**`file_urls` in `messages_read` / `thread_read` (2026-11-15):** `formatMsgForMcp` in `lib/stoa-mcp-tools.js` now emits `file_urls: string[]` (alongside existing `files: string[]`) containing `/uploads/<file>` paths from `attachments`, `file_url`, and `image_url` columns — only paths starting with `/uploads/`. These are the exact strings `stoa__image_edit` accepts as `image` / `images` inputs. Field absent when empty.

Each tool definition in `stoa-mcp-tools.js` can export `availableTo(ident): boolean`. The gateway calls this before exposing or calling a tool. Sub-agent sessions (`ident.subAgentId != null`) see only: `message_send`, read tools, and `sub_agent_memory_get/set`. All configuration-mutating tools are hidden and refused for sub-agent sessions.

```javascript
// Example: hide sub_agent_create from sub-agent sessions
availableTo: (ident) => !ident.subAgentId,
```

**Behavior changes from REST refactor (PR #195):**
- Non-string inputs that previously caused 500 now return 400.
- `trigger_conditions` sent as an array in PATCH is serialized as JSON (REST was ignoring it).
- Deleting a sub-agent now broadcasts `sub_agent_unlinked` to the room.
- History `GET /api/rooms/:id/messages` now includes `system_event` notices ending in `· config`.
