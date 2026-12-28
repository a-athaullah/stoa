-- Claude profile per room (task #61): the same agent can run on another Claude login in each room.
-- room_participants.claude_profile: NULL = inherit the agent's profile; 'default' = force the machine's
-- default login even when the agent has a named profile; otherwise a profile name of the agent's machine.
-- Effective profile of a run = sub-agent's explicit value -> this room value -> agent -> default.
-- Only adds a column; every existing row stays NULL, which is exactly the behaviour before.
ALTER TABLE room_participants ADD COLUMN claude_profile TEXT DEFAULT NULL;
