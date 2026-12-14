'use strict';
// Connector read access (task #53). An agent may read a connector (stoa__connection_messages_read,
// GET /api/automations/connections/:id/messages) when EITHER
//   - the owner granted it (connection_grants row with sub_agent_id NULL), from any room, OR
//   - an automation of that connector targets a room the agent is in (the older rule, kept).
// A sub-agent needs its own grant (row with its sub_agent_id): the parent's grant never covers it
// (owner decision 2026-12-14, D2); the older rule for a sub-agent also needs the target room linked to it.
// Grants are given and taken back by the owner only (HTTP routes are session-only, no MCP tool).
//
// allowed() and readableIds() answer the same question (one connector / every connector) from the same
// SQL fragments, so the scope check and the `readable` flag of the connector list cannot drift.

const ok = (body, status = 200) => ({ status, body });
const fail = (status, error) => ({ status, body: { error } });

const AGENT_GRANT = 'SELECT connection_id FROM connection_grants WHERE actor_id=? AND sub_agent_id IS NULL';
const AGENT_AUTOMATION = `SELECT a.connection_id FROM automations a
  JOIN room_participants rp ON rp.room_id=a.target_room_id AND rp.actor_id=?
  WHERE a.connection_id IS NOT NULL`;
const SUB_GRANT = 'SELECT connection_id FROM connection_grants WHERE actor_id=? AND sub_agent_id=?';
const SUB_AUTOMATION = `SELECT a.connection_id FROM automations a
  JOIN room_participants rp ON rp.room_id=a.target_room_id AND rp.actor_id=?
  JOIN room_sub_agents rsa ON rsa.room_id=a.target_room_id AND rsa.sub_agent_id=?
  WHERE a.connection_id IS NOT NULL`;

const idOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);

function createConnectionGrants({ db, notify }) {
  const q = {
    agentAll: db.prepare(`${AGENT_GRANT} UNION ${AGENT_AUTOMATION}`),
    agentOne: db.prepare(`SELECT 1 FROM (${AGENT_GRANT} UNION ALL ${AGENT_AUTOMATION}) WHERE connection_id=? LIMIT 1`),
    subAll: db.prepare(`${SUB_GRANT} UNION ${SUB_AUTOMATION}`),
    subOne: db.prepare(`SELECT 1 FROM (${SUB_GRANT} UNION ALL ${SUB_AUTOMATION}) WHERE connection_id=? LIMIT 1`),
    connection: db.prepare('SELECT 1 FROM automation_connections WHERE id=?'),
    actor: db.prepare('SELECT type FROM actors WHERE id=?'),
    subAgent: db.prepare('SELECT 1 FROM sub_agents WHERE id=? AND parent_actor_id=?'),
    list: db.prepare(`SELECT g.actor_id, a.name AS actor_name, g.sub_agent_id, sa.label AS sub_agent_label, g.granted_at
      FROM connection_grants g JOIN actors a ON a.id=g.actor_id LEFT JOIN sub_agents sa ON sa.id=g.sub_agent_id
      WHERE g.connection_id=? ORDER BY a.name COLLATE NOCASE, g.actor_id, g.sub_agent_id IS NOT NULL, sa.label COLLATE NOCASE, g.sub_agent_id`),
    insert: db.prepare('INSERT OR IGNORE INTO connection_grants (connection_id, actor_id, sub_agent_id) VALUES (?, ?, ?)'),
    remove: db.prepare('DELETE FROM connection_grants WHERE connection_id=? AND actor_id=? AND sub_agent_id IS ?'),
    dropConnection: db.prepare('DELETE FROM connection_grants WHERE connection_id=?'),
    dropActor: db.prepare('DELETE FROM connection_grants WHERE actor_id=?'),
    dropSubAgent: db.prepare('DELETE FROM connection_grants WHERE sub_agent_id=?'),
  };

  function allowed(actorId, subAgentId, connId) {
    return subAgentId == null
      ? !!q.agentOne.get(actorId, actorId, connId)
      : !!q.subOne.get(actorId, subAgentId, actorId, subAgentId, connId);
  }

  // → Set of connector ids the caller may read.
  function readableIds(actorId, subAgentId) {
    const rows = subAgentId == null ? q.agentAll.all(actorId, actorId) : q.subAll.all(actorId, subAgentId, actorId, subAgentId);
    return new Set(rows.map((r) => r.connection_id));
  }

  function list(connId) {
    if (!q.connection.get(connId)) return fail(404, 'Not found');
    return ok(q.list.all(connId));
  }

  // body { actor_id, sub_agent_id? } → { actorId, subAgentId } | { error: {status, body} }.
  function target(connId, body) {
    if (!q.connection.get(connId)) return { error: fail(404, 'Not found') };
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: fail(400, 'Invalid JSON') };
    const actorId = idOf(body.actor_id);
    if (!actorId) return { error: fail(400, 'actor_id must be a positive integer') };
    const subRaw = body.sub_agent_id;
    const subAgentId = subRaw == null ? null : idOf(subRaw);
    if (subRaw != null && !subAgentId) return { error: fail(400, 'sub_agent_id must be a positive integer') };
    if (q.actor.get(actorId)?.type !== 'ai') return { error: fail(400, 'actor_id must be an agent') };
    if (subAgentId != null && !q.subAgent.get(subAgentId, actorId)) return { error: fail(400, 'sub_agent_id does not belong to this agent') };
    return { actorId, subAgentId };
  }

  const changed = (connId) => notify({ type: 'connection_grants_changed', connection_id: connId, grants: q.list.all(connId) });

  // Idempotent: granting again keeps the first granted_at (200 both times).
  function grant(connId, body) {
    const t = target(connId, body);
    if (t.error) return t.error;
    if (q.insert.run(connId, t.actorId, t.subAgentId).changes) changed(connId);
    return ok({ ok: true, grants: q.list.all(connId) });
  }

  // Idempotent too: a grant that is not there is already revoked.
  function revoke(connId, body) {
    const t = target(connId, body);
    if (t.error) return t.error;
    if (q.remove.run(connId, t.actorId, t.subAgentId).changes) changed(connId);
    return ok({ ok: true, grants: q.list.all(connId) });
  }

  // Delete paths clear grants themselves: the FK cascade only runs with PRAGMA foreign_keys=ON.
  return {
    allowed, readableIds, list, grant, revoke,
    dropConnection: (id) => q.dropConnection.run(id),
    dropActor: (id) => q.dropActor.run(id),
    dropSubAgent: (id) => q.dropSubAgent.run(id),
  };
}

module.exports = { createConnectionGrants };
