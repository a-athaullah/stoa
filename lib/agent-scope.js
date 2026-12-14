'use strict';
// Least privilege for agent secrets (x-agent-id / x-agent-secret without a human session).
// An agent reads untrusted content (WA, email, Slack, web), so a prompt-injected agent must not be
// able to reach admin APIs. Only routes with proven agent usage are listed; the evidence is the
// file:line that tells an agent to call it (or the agent client code that calls it).
//
// scope:
//   'room'       — agent must be a participant of the room in the path (capture group 1)
//   'self'       — the actor id in the path must be the agent itself
//   'sub-agent'  — the sub-agent in the path must belong to the agent
//   'connection' — the owner granted the connector to the agent, or it feeds an automation targeting a
//                  room the agent is in (lib/connection-grants.js)
//   'automation' — the automation in the path must target a room the agent is in
//   'any'        — a valid agent is enough
//   read: true   — a message / thread read route: an archived room is refused to every agent secret
//                  (owner decision 2026-11-01, same rule as the MCP read tools, lib/room-access.js)
//
// Sub-agent credential (lib/sub-agent-credential.js; owner decision 2026-11-01): the STOA_SECRET of a
// sub-agent session. It gets what its MCP session gets, nothing more (server.js subAgentScopeAllowed):
//   subAgent: false → refused (the MCP tool is hidden from or refused to a sub-agent session)
//   'room'          → only rooms the sub-agent is linked to and its parent is in (read: not archived)
//   'sub-agent'     → only its own row
//   'connection'    → a connector granted to the sub-agent itself (not its parent's grant), or one feeding
//                     an automation that targets one of those rooms
// The parent's own secret keeps the scopes above. Limit: the sub-agent still has a shell on its
// parent's machine, so this narrows the official path (env + API), it is not an OS sandbox.
//
// The built-in MCP tools (lib/stoa-mcp-tools.js) apply the same scopes from the session token. Their
// additions are create / update / delete of the agent's OWN sub-agents (owner decision 2026-10-25) and,
// in a sub-agent session, changes to that sub-agent's OWN system_prompt / description / role / avatar
// (owner decision 2026-10-28; stoa__self_update / stoa__self_avatar_set). Over HTTP those routes stay
// session-only.

const AGENT_ALLOWED_ROUTES = [
  // Proactive message: server.js PROACTIVE_INSTRUCTIONS / PROACTIVE_INSTRUCTIONS_SUB_AGENT; docs/stoa-api.md "Send a Message"
  { method: 'POST', re: /^\/api\/rooms\/(\d+)\/message$/, scope: 'room' },
  // Email thread reply: lib/email-threading.js:23 (curl in prompt); docs/stoa-api.md "Reply to Email Thread"
  { method: 'POST', re: /^\/api\/rooms\/(\d+)\/email-reply$/, scope: 'room' },
  // Room memory: server.js room-memory prompt section (curl PUT .../rooms/$STOA_ROOM_ID/memory); docs/stoa-api.md "Read/Update Room Memory"
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/memory$/, scope: 'room' },
  { method: 'PUT', re: /^\/api\/rooms\/(\d+)\/memory$/, scope: 'room', subAgent: false },
  // Room system prompt: docs/stoa-api.md "Read/Update Room System Prompt"
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/system-prompt$/, scope: 'room' },
  { method: 'PUT', re: /^\/api\/rooms\/(\d+)\/system-prompt$/, scope: 'room', subAgent: false },
  // Sub-agent spawn: agent-only endpoint (server.js handler requires verifyAgentRequest)
  { method: 'POST', re: /^\/api\/rooms\/(\d+)\/sub-agent-trigger$/, scope: 'room', subAgent: false },
  // Read-only room context for participants (history / threads); read: never an archived room
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/messages$/, scope: 'room', read: true },
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/threads$/, scope: 'room', read: true },
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/threads\/\d+$/, scope: 'room', read: true },
  // File upload: stoa.js extractAndUploadFiles (fetch /api/upload/raw with agent headers); docs/stoa-api.md "Upload a File"
  { method: 'POST', re: /^\/api\/upload\/raw$/, scope: 'any' },
  // File download with agent headers: docs/stoa-api.md "/uploads/* URLs require ... agent credentials"
  { method: 'GET', re: /^\/uploads\//, scope: 'any' },
  { method: 'GET', re: /^\/connector-media\//, scope: 'any' },
  // API docs in the agent's language: server.js DEFAULT_BASE_SYSTEM_PROMPT (curl $BASE_URL/api/docs/stoa-api.md); docs/stoa-api.<lang>.md
  { method: 'GET', re: /^\/api\/docs\/stoa-api(\.[a-z]{2})?\.md$/, scope: 'any' },
  // Agent memory: server.js agent-memory prompt section (curl PUT .../actors/$STOA_ACTOR_ID/memory/MEMORY.md)
  { method: 'GET', re: /^\/api\/actors\/(\d+)\/memory$/, scope: 'self', subAgent: false },
  { method: 'PUT', re: /^\/api\/actors\/(\d+)\/memory\/(MEMORY|USER)\.md$/, scope: 'self', subAgent: false },
  // Agent's own system prompt: server.js handler allows reqAgentId === actorId
  { method: 'GET', re: /^\/api\/actors\/(\d+)\/system-prompt$/, scope: 'self', subAgent: false },
  { method: 'PUT', re: /^\/api\/actors\/(\d+)\/system-prompt$/, scope: 'self', subAgent: false },
  // Sub-agent self-learning memory: server.js sub-agent prompt section (curl PUT .../sub-agents/<id>/memory)
  { method: 'GET', re: /^\/api\/sub-agents\/(\d+)\/memory$/, scope: 'sub-agent' },
  { method: 'PUT', re: /^\/api\/sub-agents\/(\d+)\/memory$/, scope: 'sub-agent' },
  // Sub-agent avatar set by its parent (owner decision 2026-10-26; stoa__sub_agent_avatar_set is the MCP
  // path). Removing it (DELETE) stays session-only.
  { method: 'POST', re: /^\/api\/sub-agents\/(\d+)\/avatar$/, scope: 'sub-agent' },
  // WA chat history: server.js WhatsApp automation prompt ("To read recent chat history: curl .../connections/<id>/messages")
  { method: 'GET', re: /^\/api\/automations\/connections\/(\d+)\/messages$/, scope: 'connection' },
  // Agents build automations on request (owner decision, PR #171). Handlers narrow these further:
  // list → only automations targeting the agent's rooms; create/update → target room must be one of
  // the agent's rooms; connections → id/name/provider/status only, never credentials.
  // Connection create/edit/delete, test-email, Slack connect and read grants (/connections/:id/grants)
  // stay session-only.
  { method: 'GET', re: /^\/api\/automations$/, scope: 'any' },
  { method: 'POST', re: /^\/api\/automations$/, scope: 'any', subAgent: false },
  { method: 'PATCH', re: /^\/api\/automations\/(\d+)$/, scope: 'automation', subAgent: false },
  { method: 'DELETE', re: /^\/api\/automations\/(\d+)$/, scope: 'automation', subAgent: false },
  { method: 'GET', re: /^\/api\/automations\/connections$/, scope: 'any' },
  // Agents build scheduled triggers on request (owner decision, 2026-10-24). Handler narrows further:
  // target must be an AI participant of the same room, schedule ids resolve only inside their room,
  // and every agent change posts a " · schedule" system notice in the room.
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/schedules$/, scope: 'room' },
  { method: 'POST', re: /^\/api\/rooms\/(\d+)\/schedules$/, scope: 'room' },
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/schedules\/doctor$/, scope: 'room' },
  { method: 'PATCH', re: /^\/api\/rooms\/(\d+)\/schedules\/\d+$/, scope: 'room' },
  { method: 'DELETE', re: /^\/api\/rooms\/(\d+)\/schedules\/\d+$/, scope: 'room' },
  // Task board (owner decision 2026-11-11; stoa__task_* are the MCP
  // path, docs/stoa-api.md "Task Board"). Handler narrows further (lib/room-tasks.js): a card id resolves only
  // inside its room; an agent may start a Backlog card itself (move to ongoing) and confirm an Awaiting one;
  // complete / block / fail only for the card it is working on (its runner thread, or the card it started).
  // Runner play / pause and the concurrency (PATCH /tasks/settings) are open to agents too (owner decision
  // 2026-12-02, task #50; stoa__task_runner is the MCP path): the handler refuses an agent's completion_mode
  // (403) and posts a " · tasks" notice for each change. /tasks/runner/stop stays session-only (absent here):
  // it aborts running turns.
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/tasks$/, scope: 'room', read: true },
  { method: 'POST', re: /^\/api\/rooms\/(\d+)\/tasks$/, scope: 'room' },
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/tasks\/stats$/, scope: 'room', read: true },
  { method: 'GET', re: /^\/api\/rooms\/(\d+)\/tasks\/\d+$/, scope: 'room', read: true },
  { method: 'PATCH', re: /^\/api\/rooms\/(\d+)\/tasks\/\d+$/, scope: 'room' },
  { method: 'DELETE', re: /^\/api\/rooms\/(\d+)\/tasks\/\d+$/, scope: 'room' },
  { method: 'POST', re: /^\/api\/rooms\/(\d+)\/tasks\/\d+\/(?:move|complete|block|fail|retry|comments)$/, scope: 'room' },
  { method: 'POST', re: /^\/api\/rooms\/(\d+)\/tasks\/runner\/(?:play|pause)$/, scope: 'room' },
  { method: 'PATCH', re: /^\/api\/rooms\/(\d+)\/tasks\/settings$/, scope: 'room' },
  // Skills library (lib/skills.js): stoa.js ensureSkill reads a skill's manifest and its file blobs on
  // first use; the handler serves enabled skills only, and a blob only when the current revision of an
  // enabled skill references it. Import: big bundles from an agent go over curl, and git_url imports
  // (the skill belongs to the calling agent). Git source (owner decision 2026-10-29; stoa__skill_import_git
  // / skill_source_* are the MCP path): check on any skill the agent can see, update / detach only on
  // its own (lib/skills.js sourceTarget). Clones use the server's SSH key, so that key's access decides
  // which repositories an agent can import from. Editing and deleting skills stays session-only over HTTP.
  { method: 'GET', re: /^\/api\/skills\/[a-z][a-z0-9-]{1,47}\/manifest$/, scope: 'any' },
  { method: 'GET', re: /^\/api\/skill-blobs\/[0-9a-f]{64}$/, scope: 'any' },
  { method: 'POST', re: /^\/api\/skills\/import$/, scope: 'any' },
  { method: 'POST', re: /^\/api\/skills\/(?:\d{1,15}|[a-z][a-z0-9-]{1,47})\/source\/(?:check|update)$/, scope: 'any' },
  { method: 'DELETE', re: /^\/api\/skills\/(?:\d{1,15}|[a-z][a-z0-9-]{1,47})\/source$/, scope: 'any' },
  // Deliberately absent: GET /api/search and GET /api/search/status. Search over HTTP spans every
  // room, and the status payload (backfill progress, model errors) only drives the human search UI.
  // Agents search through the WS agent_search message, which is scoped to their rooms and already
  // gets the semantic half. Not a finding.
];

// Routes that authenticate themselves with their own credential and are skipped by the cookie /
// agent-secret middleware. The handler MUST verify that credential before doing anything else.
//   /mcp — MCP gateway (lib/mcp-gateway.js). Auth is a per-session MCP bearer token from mcp_tokens;
//          an agent secret is never accepted there, and the token is useless on any other route
//          (it is not a session cookie and not an agent secret). Admin routes /api/mcp/* stay
//          session-only: they are absent from AGENT_ALLOWED_ROUTES on purpose (installing an MCP
//          server runs a command on the Stoa server).
//   /api/mcp/events — events from an MCP server (lib/mcp-events.js). Auth is that server's events
//          token from mcp_event_tokens; a session cookie or agent secret is never accepted there.
const SELF_AUTHENTICATED_PATHS = new Set(['/mcp', '/api/mcp/events']);
function isSelfAuthenticatedPath(pathname) {
  return SELF_AUTHENTICATED_PATHS.has(pathname);
}

// → { scope, id[, subAgent: false][, read: true] } (id = numeric path capture, or null; subAgent:false =
// refused to a sub-agent credential; read = refused on an archived room) | null when not allowed.
function matchAgentRoute(method, pathname) {
  if (typeof method !== 'string' || typeof pathname !== 'string') return null;
  for (const r of AGENT_ALLOWED_ROUTES) {
    if (r.method !== method) continue;
    const m = pathname.match(r.re);
    if (!m) continue;
    return { scope: r.scope, id: m[1] && /^\d+$/.test(m[1]) ? Number(m[1]) : null, ...(r.subAgent === false ? { subAgent: false } : {}), ...(r.read ? { read: true } : {}) };
  }
  return null;
}

// Escape hatch, read from the server env only (a client cannot toggle it).
function agentScopeEnforced(envValue) {
  return String(envValue ?? '').trim().toLowerCase() !== 'off';
}

module.exports = { AGENT_ALLOWED_ROUTES, matchAgentRoute, agentScopeEnforced, isSelfAuthenticatedPath };
