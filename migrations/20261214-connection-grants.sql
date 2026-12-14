-- Connector read grants (task #53): the owner lets an agent, or one of its sub-agents, read a connector
-- (stoa__connection_messages_read, GET /api/automations/connections/:id/messages) from any room. Checked
-- next to the older rule (an automation of the connector targets a room of the agent); see
-- lib/connection-grants.js. sub_agent_id NULL = the agent itself; a parent's grant never covers its
-- sub-agents. Only adds a table, no existing row changes.
CREATE TABLE IF NOT EXISTS connection_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id INTEGER NOT NULL REFERENCES automation_connections(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  sub_agent_id INTEGER REFERENCES sub_agents(id) ON DELETE CASCADE,
  granted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_connection_grants_unique
  ON connection_grants(connection_id, actor_id, IFNULL(sub_agent_id, 0));
CREATE INDEX IF NOT EXISTS idx_connection_grants_actor ON connection_grants(actor_id);
CREATE INDEX IF NOT EXISTS idx_connection_grants_sub_agent ON connection_grants(sub_agent_id) WHERE sub_agent_id IS NOT NULL;
