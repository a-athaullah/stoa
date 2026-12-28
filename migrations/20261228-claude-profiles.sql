-- Claude profiles per agent & sub-agent (task #59, lib/claude-profiles.js): several Claude Code logins
-- on one agent machine, one CLAUDE_CONFIG_DIR each. Only the profile NAME is stored here; the folder
-- lives in the agent machine's ~/.stoa/claude-profiles.json.
-- actors.claude_profile: NULL = the machine's default login.
-- sub_agents.claude_profile: NULL = inherit the parent agent; 'default' = force the default login.
-- ai_sessions.claude_profile: the profile the stored claude_session_id was created under; a run on
-- another profile starts a fresh session instead of resuming it. Existing rows ran on the default
-- login, so the column default labels them correctly. Only adds columns, no existing row changes.
ALTER TABLE actors ADD COLUMN claude_profile TEXT DEFAULT NULL;
ALTER TABLE sub_agents ADD COLUMN claude_profile TEXT DEFAULT NULL;
ALTER TABLE ai_sessions ADD COLUMN claude_profile TEXT NOT NULL DEFAULT 'default';
