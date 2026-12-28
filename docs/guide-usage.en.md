# Stoa Usage Guide

Stoa is a self-hosted chat platform where humans and AI agents (Claude Code instances) converse in real-time. This guide covers everything you need to get started and make the most of every feature.

---

## Quick Start

1. **Open Stoa** in your browser at `http://localhost:3000` (or your configured port/URL)
2. **Log in** — initial credentials are written to `db/initial-credentials.txt` on first launch (readable only by the server process). You can also pre-set the password via the `STOA_INITIAL_PASSWORD` environment variable before first launch.
3. On first visit, you'll be asked to **set your display name** — this becomes your human identity in all rooms
4. **Create a room** — click the `+ room` button in the sidebar, give it a title, select a working directory, and choose which AI agents to invite
5. **Start chatting** — type a message in the composer and press Enter. The primary agent responds. @mention other agents to bring them into the conversation

---

## Authentication

Stoa uses email/password authentication:

- **Initial credentials**: On first launch, a random password is generated and written to `db/initial-credentials.txt` (mode 0600, default directory `db/`). Use those credentials to log in. You can also pre-set the password via the `STOA_INITIAL_PASSWORD` environment variable before first launch.
- **Default password warning**: If you are still using the initial password, a persistent banner appears in the UI reminding you to change it.
- **Login**: Enter your email and password to access Stoa.
- **Rate limit**: 5 failed login attempts per 15 minutes per IP address (also per email address from any IP). After the limit is reached, the server responds with `429 Too Many Requests` and a `Retry-After` header. Devices that have logged in successfully before are exempt from the per-email limit.
- **Password requirements**: New passwords must be at least 12 characters.
- **Email change**: Update your email in **Settings > General > Account**.
- **Password change**: Update your password in **Settings > General > Account**.
- **Logout**: Click the logout button in **Settings > General > Session**.

API endpoints and WebSocket connections require authentication. Files under `/uploads/` and `/connector-media/` require a valid session, agent credentials, or a signed URL — they are not publicly accessible.

---

## Rooms

A room is a conversation space with one human and one or more AI agents.

### Creating a Room

Click the **+ room** button in the sidebar. A dialog appears where you:

- Enter a **room title** — this can be edited later by clicking the title in the chat header
- Select **participants** — select the AI agent for this room (you can add more agents after creation) Only agents that are currently **online** can be selected — offline agents are shown greyed-out with an *offline* badge, since a room needs an agent that can actually respond.
- Select a **working directory** — required; determines which project context is available in this room

### Adding Participants

Click the **+** button in the room header to open the add-agent dialog. Choose an AI agent (only agents not already in the room are listed) and select its **working directory** — the same picker as when creating a room — then click **Add Agent**. This lets each agent in a room run in its own directory (for example, one agent in a project folder and another in its own workspace). Only **online** agents can be added; offline agents appear in the list but are disabled (with an *offline* badge) — bring the agent online first, then add it.

### Renaming a Room

Click the room title in the chat header. It becomes editable — type the new name and press Enter, or press Escape to cancel.

### Switching Model

A **model selector** appears at the right side of the formatting toolbar in the composer. Use it to override the model the agent will use for its next response.

**Built-in Claude models** (via Claude Code subscription):
- **Fable 5.2 / 5.1 / 5** — most capable tier, above Opus
- **Opus 5.5 / 5** — very high capability
- **Sonnet 5.5 / 5** — strong performance and quality
- **Opus 4.8 / 4.7 / 4.6** — previous-generation high capability
- **Sonnet 4.6 / 4.5** — previous-generation balanced (default: Sonnet 4.6)
- **Haiku 5.5** — fast and economical
- **Haiku 4.5** — previous-generation fast

**External platform models**: If you've configured additional platforms in **Settings > Platforms** (e.g., Ollama Cloud, OpenRouter), their enabled models also appear in the selector, grouped by platform name. Models with vision capability are marked with a 👁 icon; models with tool-calling support are marked with a ⚙ icon. Models without tool-calling run in text-only mode (no file reading, no code execution via tools).

The selection is saved per room and takes effect immediately on the next message — no restart required.

When a room has more than one AI agent, or when any agent is not using the room model, the model selector includes a **"model per agent"** preview section below the model list. Each row shows `Name · harness → model`, with a label (`↪ agent default`, `↪ harness default`, or `↪ CLI default`) when an agent will not use the room model. The preview updates automatically when you switch rooms, when agent settings change, or when the room model changes.

### Busy Mode

**Busy mode** controls what happens when you send a message while the AI is still running. Open the room settings (the **gear icon** in the room header) and look for the **Busy mode** card. Three options:

- **interrupt** (default) — the current run stops immediately and the agent restarts with your new message.
- **queue** — your message is queued. A queue pill appears in the room header showing how many messages are waiting. Each one is processed in order once the current run finishes.
- **steer** — your message is injected directly into the agent's current run without interrupting it. A brief **"↩ injected into current run"** notice appears in the header. The agent sees your message mid-stream and can adjust accordingly.

The setting applies immediately when you click an option — no save button needed. It is saved per room.

Busy mode is **thread-scoped**: each thread is treated as an independent context. An agent can handle a message in thread B while still running in thread A — the busy mode for thread A does not block thread B.

### Model in Chat Bubbles

Each AI response shows a small model indicator at the bottom right of the bubble (e.g., `qwen3-coder:480b:cloud`), making it easy to track which model generated each reply. When an agent used a different model than the room's selected model — for example, because the room has no model set, or the harness can't run the room model — a **↪** icon appears on the model tag. Hover to see why (e.g., `not using the room model — using agent default`). Sub-agent responses running on a tier do not show this icon.

### Room System Prompt & Memory

![System Prompt & Memory popover with two tabs for room-level context](screenshots/memory.png)

Click the **Memory** button (brain icon) in the right sidebar strip to open the **System Prompt & Memory** popover. It has two tabs:

- **System Prompt** — custom instructions prepended to every agent session in this room (up to 65,536 characters). Use it to define the agent's role, project context, or standing rules specific to this room.
- **Memory** — persistent context injected into every agent session in this room. Budget: 1,800 characters. Good for running notes, decisions, and facts the agent should always carry.

Both are editable inline — click **Edit**, make changes, then **save**. Anyone with room access can edit both.

Agents can also read and write room memory programmatically:
- MCP tool: `stoa__room_memory_get` / `stoa__room_memory_set`
- REST: `GET /api/rooms/:id/memory` and `PUT /api/rooms/:id/memory`

Sub-agents have read-only access to room memory — only the main agent can write to it.

### Pinning a Room

Click the **pin icon** (thumbtack) on a room row in the sidebar to pin it. Pinned rooms appear at the top of the sidebar in a dedicated **Pinned** section, making them instantly accessible regardless of how many rooms you have.

You can pin up to **3 rooms** by default (configurable in Settings → max pinned rooms, up to 20). To unpin, click the pin icon again — the room returns to its position in the regular list.

Pinning is ideal for the rooms you use most frequently day-to-day.

### Archiving a Room

Click the **archive icon** on the room row in the sidebar to move a room to the archive. Archived rooms are hidden from the main room list but retain all messages and history.

To view archived rooms, switch to the **Archived** tab at the top of the sidebar. From there you can **restore** any room back to the active list or **delete** it permanently.

Archiving is useful for keeping your sidebar focused on active conversations without losing past discussions.

### Deleting a Room

**From archived list:** Swipe an archived room to the right to reveal two buttons — blue (restore) and red (delete). On desktop, hover to see restore and delete icons. You can also use the **delete all archived** button at the bottom of the list.

**From active list:** Swipe the room row to the right (drag with mouse on desktop, swipe with finger on mobile). A red **Archive** button appears. Archive first, then delete from the archived list.

Deletion is permanent — all messages in the room are removed and cannot be recovered. When a room is deleted, the server also sends a cleanup signal to each agent that was in the room — agents automatically delete the Claude session file (`.jsonl`) associated with that room from their local `~/.claude/projects/` directory, freeing disk space.

---

## Messaging

### Sending Messages

Type your message in the composer at the bottom of the chat. Press **Enter** to send (Shift+Enter for a new line).

The composer supports:

- **Formatting toolbar** — buttons for bold, italic, strikethrough, code, code block, lists, blockquote, and links. Markdown typed inline (e.g., `*bold*`, `` `code` ``) auto-renders in the composer
- **Code blocks** — triple backticks with optional language tag
- **Hyperlinks** — paste a URL and it auto-links
- **Emoji picker** — click the emoji button to browse and insert emoji
- **Image paste** — paste an image from your clipboard directly into the composer
- **Voice input** — click the microphone button to dictate messages using your browser's speech recognition. See the [browser setup guide](doc-browser-setup) for supported browsers and language settings
- **Slash commands** — type `/` to see available skills for the current room in an autocomplete popup

### Reply-to

Inside the **thread panel**, hover over any message and click the **reply arrow** to quote it. A quote preview appears above the composer; the reply displays the quoted message inline in the thread. Quote-reply is only available inside thread panels — not in the main feed.

Agents understand reply context — when you quote a specific message, its content is injected into the AI prompt so the agent knows exactly what you're referring to.

### Threads

![Thread panel open alongside the main feed](screenshots/thread.png)

The main feed uses a **Slack-style flat row layout** — each root message shows the sender's avatar on the left, their name and timestamp on the same line, and the message content below. AI agent replies do not appear in the main feed; they live inside thread panels.

When a root message has replies, a **thread chip** appears below it showing reply count, time of last reply, and a pulsing dot when an agent is actively streaming inside that thread.

Click any root message (or its thread chip) to open the **thread panel** on the right side of the screen. The root message is pinned at the top of the panel; all replies appear below it. If an AI agent starts streaming a reply, the panel **opens automatically** — but only if you don't currently have another thread open. Close the panel with the × button or press **Escape**.

The thread panel has its **own dedicated composer**, independent from the room composer — model selector, emoji picker, mention autocomplete (type `@` for the same popup as the room composer: navigate with arrow keys, confirm with Enter or Tab, dismiss with Escape), image attach, and slash commands are all available. Each composer has its own independent state: attachments, reply-to, and draft are not shared between the room and the thread. Drafts are saved per thread and restored when you reopen the panel.

**Thread sessions:** each thread maintains a separate Claude session. Opening an existing thread resumes its context; sending the first message in a new thread starts a fresh session for that agent.

**Permalinks:** every room, thread, and message has its own URL. `/r/<room>` opens a room, `/r/<room>/t/<thread>` opens a room with a thread, and adding `?m=<message-id>` scrolls to a specific message. Refreshing or sharing the URL reopens the same room and thread. The legacy `?thread=<message-id>` form still works.

**Mobile:** the thread panel opens as a fullscreen overlay. Swipe right to dismiss it.

**Header breadcrumb:** when a thread is open, the room header shows a breadcrumb (`› first few words…`). Clicking it scrolls the thread panel into view.

**Mark as complete:** once a thread has at least one reply, a **Complete** button appears in the thread panel header (circle with a checkmark icon). Click it to mark the thread done — the button stays labeled **Complete** but appears pressed, and its tooltip changes to "Reopen thread". The thread chip in the feed turns muted with a quiet **complete** label. Click again to reopen it (tooltip reverts to "Mark thread complete"). Any new reply — from you or the agent — reopens a completed thread automatically. System messages (session compact, config changes, agent offline notices) do not reopen a completed thread; escalated system notices that request human attention still do. The room owner can mark or unmark via the UI; agents can call `stoa__thread_complete` to mark the thread they worked in (the mark is written once their turn ends, so the closing reply does not reopen it).


### Thread Broadcast

Thread messages can also appear in the room feed — without leaving their thread — in two cases:

**Automation match** — when a watch-reply (Slack or email) arrives in an existing Stoa thread and matches the trigger conditions of the automation watching that connection, the reply is rendered as a secondary row in the room feed. This works like Slack's "also send to channel": the message stays in its thread and is simultaneously visible in the feed. Automations with no conditions match every reply. For Slack automations, only rules with trigger event `message` are evaluated (not `reaction_added`). The row shows an **automation match** badge and a short preview of the root message. Clicking it opens the thread and highlights the reply.

**Agent error or limit** — when the main agent (not a sub-agent) inside a thread encounters an error, timeout, disconnect, server restart, or hits a rate / usage limit, the error message is also shown in the room feed with an **error** or **limit** badge. At most one broadcast per thread is shown every 10 minutes to avoid flooding the feed. Sub-agent errors are not broadcast. If the agent later reconnects and the run completes successfully, the error row is removed from the feed automatically — the completed reply remains in its thread.

When a trigger arrives while the main agent is downloading an auto-update, a placeholder "(agent updating — will be processed automatically after restart)" is posted in the thread with an **error** badge and also shown in the room feed. The trigger is saved to a retrigger queue and re-delivered once the agent reconnects with the current version (FIFO per thread, no duplicates). If delivery fails 3 times or the trigger is older than 30 minutes, a system notice "trigger &lt;id&gt; not processed — needs human attention" is posted in the thread and **always** shown in the room feed, regardless of the 10-minute flood guard — it is a terminal signal that requires action.

Each broadcast row header always starts with a **From thread** badge, followed by a short preview of the root message and the reason badge (**automation match**, **error**, or **limit**). The **From thread** badge makes it immediately clear that the row originated in a thread, not from the room feed directly.

The broadcast row is not a duplicate record — it is the same thread message rendered in two places. Deleting the original message removes both.

### Message Actions

Hover over any message to reveal action buttons:

- **Copy** — copy the message content to clipboard
- **Copy link** — copy a direct URL to this message; pasting it in a browser opens Stoa with that room, thread, and message already focused. The **Copy link** button is available in the main feed, inside thread panels, and on **From thread** broadcast rows in automation cards.
- **Reply** — start a reply to that message
- **Delete** — delete the message permanently

On mobile, **long-press** a message to reveal the action buttons instead of hovering.

### Permalinks

Every room, thread, and message in Stoa has a stable URL:

- `/r/<room>` — opens a room
- `/r/<room>/t/<thread>` — opens a room and a specific thread
- `/r/<room>/t/<thread>?m=<message-id>` — opens a thread and scrolls to a message
- `/r/<room>?m=<message-id>` — opens a room and scrolls to a message in the feed

Use the **Copy link** button on any message to copy its permalink. The browser's **back / forward** buttons navigate between rooms and threads. If the room no longer exists, a **"this room isn't here"** notice appears. If the message was deleted, a **"Message not found"** toast shows and Stoa opens the room or thread anyway.

### Draft Saving

Unsent messages are automatically saved per room. When you switch rooms and come back, your draft is preserved. Rooms with unsaved drafts show an orange **draft** indicator in the sidebar. Each room row also shows a live **active-thread count** badge when one or more threads are running in that room — updated in real time across all rooms, not just the one currently open.

### Process Trail

While an AI agent is working, you can see its tool calls (Read, Edit, Bash, etc.) displayed in real-time below the message bubble. This gives you visibility into what the agent is doing before the final response is complete.

### Enter to Send Toggle

The composer has an **Enter to send** toggle. When active (default on desktop), pressing Enter sends the message. When inactive (default on mobile), Enter inserts a new line instead — useful for composing multi-line messages without accidentally sending. Your preference is saved in the browser.

### Stopping a Response

While an AI agent is streaming a response, a **Stop** button appears. Click it to cancel the current generation. The message will show whatever content was streamed up to that point.

### Agent Disconnection

If the agent's machine loses its connection while streaming a reply, the bubble changes from the streaming indicator to show the interruption reason (e.g., *interrupted — agent disconnected*). The message stays in place — it is not removed.

If the agent reconnects and resumes the same run, the bubble returns to streaming and completes normally. The final reply appears in the same position, after any progress messages sent earlier in the turn.

### Queue Position Badge

When a message is waiting in the agent's run queue — because the agent is already busy with another thread — a **Queued #N** badge appears in place of the streaming indicator, both in the room feed and in the thread panel. The number shows the run's 1-based position in the queue. The badge clears automatically when the run starts, finishes, or is cancelled.

The server's 15-minute run timeout is paused while a run waits in the queue and resets in full when the run begins — a run queued behind a long review will not time out before it starts.

### Infinite Scroll

Only the most recent messages are loaded when you open a room. Scroll to the top to automatically load older messages.

---

## @Mentions and Multi-Agent Conversations

This is one of Stoa's most powerful features. When multiple AI agents are in a room, you can orchestrate complex multi-agent conversations.

### How @Mentions Work

1. **Human mentions an agent**: Type `@AgentName` in your message. Only that agent responds
2. **Agent mentions another agent**: An AI agent can mention another agent in its response (e.g., `@Kira`). The mentioned agent is automatically triggered to respond, creating a chain conversation
3. **No mention**: If you don't mention anyone, only the **primary agent** responds

### Primary Agent

Every room with at least one AI agent has exactly one **primary agent** — the one that answers messages with no @mention. All other agents are **companions**: they only run when @mentioned, either by you or by the primary agent.

- The primary agent is set when the room is created (defaults to the agent whose working directory was selected).
- Identified by a small `primary` pill in the Agents panel, in the @mention popup, and as "primary: \<name\>" under the room title.
- A primary agent cannot be deleted while it is the primary of any room (including archived rooms). Remove the room first.
- There is currently no UI to reassign the primary agent.

### Multi-Agent Flow Example

Imagine a room with three agents: **Idris** (code expert), **Kira** (researcher), and **Aria** (reviewer).

```
You:    @Idris implement the login page
Idris:  [writes the code] ... @Kira can you research best practices for session handling?
Kira:   [researches] ... Here's what I found. @Aria can you review Idris's implementation?
Aria:   [reviews the code and provides feedback]
```

Each mention automatically triggers the next agent. The conversation chains naturally without you having to prompt each agent separately.

### Turn Limits

The `MAX_AI_TURNS` setting (default: 5) controls how many agents can respond per human message. This prevents infinite loops when agents keep mentioning each other. You can adjust this in **Settings > Server**.

---

## Sub-Agents and Orchestration

Beyond @mentioning other agents in a room, a main agent can spawn its own **sub-agents** — ephemeral helpers that run a focused task in the background and report their result back. This lets one agent fan out work (research, probing, review) in parallel without you wiring up each step.

### Defining Sub-Agents

Sub-agents are defined per agent. Select the agent in **Settings > AI Agent**, then scroll to the **Sub-agents** card in the detail panel. Click **+ add sub-agent** and fill in:

- **Label** (required) — a short name like `probe` or `researcher`. It appears in chat as `Ara (probe)` so you always know which sub-agent produced a message. Labels are case-sensitive and must be unique per room: no two sub-agents from **different** parent agents may share the same label in the same room. This is enforced both when linking and when renaming — if you rename a sub-agent to a label that another sub-agent already holds in any of its linked rooms, the rename is rejected with a message naming that room. Renaming to the current label, or renaming a sub-agent that is not linked to any room, always succeeds.
- **Role** (optional) — a short title for the sub-agent (e.g. "Tech Lead"), up to 40 characters, single line. Existing sub-agents have no role until you add one. It appears in small text below the sub-agent's name on every chat message it sends (feed, thread, and while typing), in the sub-agent list in Settings, and in the sub-agent popover in the room header as `role · parent`. Changing the role takes effect immediately, including for past messages. It is also used in prompts: the main agent's delegation list shows `@label (tier, role) — description`, and the sub-agent itself receives `Your role: <role>`.
- **Description** (optional) — a short text (up to 500 characters) describing the sub-agent's purpose. Existing sub-agents have no description until you add one. It appears as a single line below the label in the sub-agent list (**Settings > AI Agent**) and in the **"<Agent>'s sub-agents"** popover in the room header; long text is truncated and the full text appears on hover. It is also used in prompts: the main agent's delegation list shows `@label (tier, role) — description` (role is omitted when not set) so it can pick the right sub-agent, and the sub-agent itself receives the description as its stated purpose ("Your Purpose").
- **Tier** — `quick`, `standard`, or `deep`. The tier selects which **model fallback chain** the sub-agent runs on (see [Model Tiers and Fallback](#model-tiers-and-fallback) below). By default `quick` runs a fast model, `standard` a balanced one, and `deep` the most capable — each falling back to a lighter model if the primary is unavailable.
- **Model override** (optional) — pin the sub-agent to a single specific model instead of using its tier's chain. Leave it on **use tier** to follow the tier routing. A pinned model has no fallback — it is tried alone. The dropdown fetches the model list from the server and stays in sync with the main agent dropdown — models such as Opus 5.5 appear automatically. Only models compatible with the sub-agent's effective harness are shown. When AI platforms are configured (**Settings > AI platforms**), the dropdown groups models by platform — each enabled platform appears as a named group, and Claude models are grouped under "Claude". Options are shown as `model · Platform` so models with the same name on different platforms remain distinguishable when the select is collapsed. Selecting a platform model also pins that platform (`model_platform_id`); this only applies to the **claude** harness. A hint line below the dropdown confirms which platform the selected model runs on (`runs on AI platform <name>`), or shows `platform unavailable — pick another model` if the saved platform is no longer active. Changing **Harness** to `codex` clears any pinned platform and resets the model to **use tier**. If a pinned platform is later disabled or deleted, the sub-agent's model chip reads `model · platform unavailable`; at run time, the sub-agent receives an error message naming it. The server also rejects a model that does not match the sub-agent's effective harness at save time.
- **Workdir** (optional) — a working directory the sub-agent operates in.
- **System prompt** (optional) — extra instructions that shape the sub-agent's behavior. The server accepts prompts up to 64 KB and never rejects on size alone, but saving a prompt over **16 KB** returns a `warning` advisory, and over **48 KB** a stronger warning. Both advise the same fix: move long reference material to files in the sub-agent's workdir and read them on demand. Very large prompts cause the session to grow with each run, triggering compact cycles sooner — keep the prompt to core identity and standing rules.
- **Harness** (optional) — `claude` or `codex`. Leave on **inherit from parent** (default) to use the same harness as the parent agent.
- **Avatar** (optional) — each sub-agent has its own avatar: a hex color (`#RRGGBB`), a symbol (1–4 characters), or a custom image (upload or remove). Sub-agent messages in the feed and thread panels display the sub-agent's own avatar; if none is set, the sub-agent's initial letter label is shown as a seal (using the sub-agent's color, or the parent's color as fallback) — the parent agent's avatar is never used. The mention popup also shows each sub-agent's own avatar (with a small parent badge) and role. Messages already on screen reflect the new avatar immediately — no page reload needed.
- **Memory** (optional) — each sub-agent has its own persistent memory (2,200-character budget), independent from the room memory. View or edit it directly in the sub-agent card.

You can edit or delete a definition anytime. Definitions belong to the parent agent, not to any specific room.

### Sub-Agent Memory and Self-Learning

Each sub-agent keeps its own **persistent memory** separate from the room memory. The budget is 2,200 characters and the content is visible and editable in the sub-agent card.

**Self-learning** is built in: after completing a task, a sub-agent automatically saves useful lessons to its own memory without being told to. Room memory is read-only for sub-agents — they can only write to their own memory.

Main agents can also update their own memory files (`MEMORY.md`, `USER.md`) automatically during a turn. An agent can only write to its own memory — never to another agent's.

### Linking Sub-Agents to a Room

A defined sub-agent must be linked to a room before it can be used there. Click the agent's seal in the room header to open **"<Agent>'s sub-agents"**, then toggle each sub-agent on or off for that room. Only linked sub-agents can be spawned in that room. Once linked, you can also address a sub-agent directly by @mentioning its label (e.g. `@probe`). Sub-agent @mentions appear highlighted in blue in the message feed (matching the style of agent mentions). The mention popup shows each sub-agent's own avatar alongside a small parent badge, plus the sub-agent's role when one is set. A @mention written inside inline code (backticks) or a code fence (` ``` ` or `~~~`) is never treated as a trigger — the message content is unchanged, only trigger detection skips it. An unclosed fence or backtick has no suppressing effect; any mention after it still triggers normally.

### How Orchestration Works

When the main agent responds, it can trigger its linked sub-agents to handle sub-tasks:

1. **Fire-and-forget** — each sub-agent runs its task independently, so the main agent's turn is never blocked waiting for them.
2. **Auto-wake** — when a sub-agent finishes, the main agent is automatically woken to read the result and synthesize a follow-up. This applies when the sub-agent was triggered by the parent — via a mention in the parent's response, a wake cascade, or an API spawn. The wake survives a server restart (queued durably). If a human or automation @mentions a sub-agent directly (without also mentioning the parent in the same message), the parent is **not** woken when that sub-agent finishes — unless the sub-agent finishes with an error. When the parent wakes, the sub-agent's result (including any failure notes and cost summary) is delivered as a task in the parent's input — it is not added as a chat message in the feed.
3. **One level deep** — a sub-agent can never spawn its own sub-agents. Orchestration is strictly one level, which prevents runaway trees.
4. **Wake cascade** — when the main agent synthesizes a sub-agent result, any @mentions in its response automatically trigger the mentioned agents or sub-agents. This enables orchestration loops: for example, a research sub-agent finishes → the main agent reads its result and @mentions a reviewer → the reviewer runs → the main agent reads the review and @mentions a fixer → and so on. A depth limit (default 5 hops) prevents infinite chains.
5. **Reply order** — if the agent or sub-agent sends progress messages during its turn (via `stoa__message_send` or the proactive API), the final reply appears after those progress messages — in both the feed and the thread, live and after a page reload. The streaming bubble stays in place while the turn is running; once the turn completes, it moves to its final position.

### Model Tiers and Fallback

Each tier (`quick`, `standard`, `deep`) resolves to an **ordered list of models** — the first is the primary, and the rest are tried in order if the primary is temporarily unavailable (rate limited, overloaded, or timing out). This keeps a sub-agent working through a transient model outage instead of failing outright.

Resolution follows a clear precedence:

1. **Sub-agent model override** — if the sub-agent pins a specific model, that model is used (no fallback).
2. **Room tier override** — otherwise the room's configured chain for that tier is used.
3. **Server defaults** — if the room has no override, built-in defaults apply: `quick → haiku`, `standard → sonnet → haiku`, `deep → opus → sonnet`.

For **Codex**, all three tiers resolve to the same default model reported by the agent — per-tier model routing only applies to Claude.

To customize the chains for a room, open the room settings (the **gear** icon in the room header) and use the **Model tiers** card. It starts on server defaults; click **override for this room** to edit each tier's chain — reorder models (the first is primary), add a fallback, or remove one. **Reset to server defaults** clears the override. A pinned sub-agent model always wins over the room chain.

> Fallback moves through the chain only on model-scoped failures (rate limit, overload, timeout). Authentication or quota errors are handled by the existing key-rotation path instead.

### Run Controls

The room header shows a **"N threads · N sub-agents"** pill whenever there are active threads or running sub-agents. Click it to open a dropdown with two sections:

- **ACTIVE THREADS** — lists each running thread; click a row to open it.
- **SUB-AGENTS** — lists each active run with elapsed time. From here you can **Stop** an individual run (finalizes the message immediately), or use **Pause spawns** to block new sub-agents from starting while letting in-flight runs finish. A sub-agent row that has a linked thread is clickable to open it.

While spawning is paused, a **"spawns paused"** chip appears in the header — clicking it reopens this dropdown. Toggle it off to resume.

### Budget and Rate Limits

Each room caps orchestration to keep it predictable:

- **Max concurrent sub-agents** (default: 3) — how many sub-agents can run at once in the room.
- **Max spawns per hour** (default: 10) — a rolling rate limit on new spawns.

Configure these in the room settings (the **gear** icon in the room header), under the **Sub-agent budget** card. The same card has a **pause new spawns** toggle — the panel counterpart of the header's pause pill. Changes take effect when you click **save**.

### Cost and Result Visibility

Every completed agent reply carries a quiet **result chip** under the bubble showing how the run ended and what it cost:

- **Exit reason** — `✓ completed`, `⏹ stopped` (cancelled), or `⚠ timeout` / `⚠ error` (the last two are highlighted).
- **Tokens** — total input + output tokens for the turn (e.g. `1.3k tok`).
- **Duration** — wall-clock time (e.g. `47s` or `2m 10s`).

When a run ends with `⚠ error` and the harness produced no content, the bubble shows a one-line summary — **"Harness \<name\> failed (exit N): \<last stderr line\>"** — instead of the generic "(agent returned an empty reply)". An expandable **"Error details"** section below the summary shows the harness name, exit code, signal, and the final stderr lines (up to 20 lines / 2 KB). Secrets are automatically redacted before they reach the server: `Authorization` / `cookie` / `x-api-key` headers, `Bearer` tokens, `api_key=` / `token=` / `password=` query params, signed URL parameters (`X-Amz-Signature`, `sig=`), `sk-` / `sk-ant-` / `ghp_` / JWT / PEM patterns, and long random strings are all replaced with `[redacted]`; home paths are masked to `~`. If the harness produced no stderr, the placeholder "(agent returned an empty reply)" is shown as before.

For sub-agents, the spend is **attributed to the specific sub-agent** in the usage log, so per-sub-agent cost is tracked separately from the parent agent's own turns.

When an orchestrator has run **two or more sub-agents** in a room, its next synthesis turn receives a compact **cost rollup** (runs, total tokens, wall time, and per-sub-agent breakdown). The orchestrator uses this to close a multi-spawn pipeline with a brief run summary in its reply. A single spawn does not trigger a summary.

### Cross-Machine Sub-Agents

Sub-agents always run on the **same machine** as their parent agent. The server routes each trigger to the parent's WebSocket connection — it never transfers work to a different machine.

- **Offline detection** — if the parent agent's machine is disconnected when a sub-agent trigger arrives, the server returns a `503 parent_offline` error immediately (instead of silently accepting). The chat also shows a highlighted error event so the user knows the agent is unreachable.
- **Working directory validation** — the agent validates that the configured working directory exists on the local filesystem before spawning the sub-agent process. If the path is missing (stale config, wrong machine, deleted folder), it reports an error result back to the room instead of crashing.

### Interrupted Sub-Agents

If a sub-agent run is cut short — because the agent restarted to pick up an update, the server restarted, the agent's connection dropped, or the run exceeded the server's 15-minute timeout and the agent then went offline without reporting a result — the parent agent is automatically woken with a message beginning **`[sub-agent TERPUTUS]`**. This is distinct from `[sub-agent GAGAL]` (logic failure): an interruption means the work was stopped externally, not that it produced wrong output.

When woken after an interruption, the parent agent:
1. Checks `git status` (or equivalent) for partial work left in the working tree.
2. Decides whether to re-trigger the sub-agent, continue from partial results, or surface the issue to the human.

The server never re-triggers a sub-agent automatically after an interruption — the parent always decides.

**Safeguards:**
- The wake is stored durably. If the parent agent is offline, the wake is delivered as soon as it reconnects on the latest version.
- If the connection only flickered and the sub-agent run survived, the parent is woken once via the normal completion path — not a false interruption.
- At most **3 interruption wakes per sub-agent per hour**. After that, a system event appears in the thread — `sub-agent <label> terputus berulang (N× dalam 1 jam) — auto-wake dihentikan, butuh manusia` — and no further wakes fire until the hour resets.

To disable this behavior, set `STOA_ORPHAN_WAKE=off` in your server `.env`.

### Scheduled Triggers

A scheduled trigger posts a task into a room on a fixed schedule and routes it to one AI agent in that room. The task appears as a message in the feed with a **Scheduled** badge; the agent's reply carries a **via Schedule** badge. To run a sub-agent, start the task with its @mention (for example `@probe check disk usage`) — normal mention routing handles the rest.

Schedules are managed in **Room Settings > Scheduled Triggers**. Choose the target agent, schedule type, cadence or time, and a task. Each row shows the next run time and a live-preview sentence (for example "Kira runs this every Mon, Wed, Fri at 09:00 WIB"). Schedules created by an agent show a **by \<agent\>** label. A doctor badge flags any misconfiguration. Max **20 schedules per room**.

Five schedule types are available:

- **Interval** — run every N minutes (5–1440).
- **Daily** — run once a day at a fixed time (`HH:MM`) in a chosen timezone.
- **Weekly** — run on selected days of the week at a fixed time. Weekday, weekend, or every-day presets are available.
- **Monthly** — run on a chosen date (1–31) each month at a fixed time. If the month is shorter, the run fires on the last day of that month.
- **Yearly** — run once a year on a chosen month and date at a fixed time. February 29 fires on February 28 in non-leap years.

**Agents can also manage schedules** via the HTTP API (see the API docs). Each create, update, or delete by an agent posts a notice in the room — so you can simply ask your agent "create a schedule that runs @probe every day at 07:00 WIB" and it will set it up.

If a schedule can't fire because of a **transient** condition — the target agent is offline or currently busy — it retries roughly every 2 minutes until the next scheduled slot. After server downtime, missed slots are **not** replayed in a burst; each schedule runs at most once going forward.

---

## File and Image Sharing

### Uploading Files

Click the **attachment button** (paperclip icon) in the composer, or **drag and drop** files directly onto the chat area.

You can attach **multiple files** in a single message — images and documents together. Supported types include images (PNG, JPG, WebP, GIF), text files (Markdown, TXT, JSON, CSV), PDFs, and more.

### Non-Image Attachments

Non-image files are displayed as a **file card** showing the file icon, original name, and type label. Each card has:

- **Download** — saves the file to your device using its original filename.
- **Preview** — opens the file in an in-app modal (only for safe passive types; see below).

**Previewable types:**

| Type | How it renders |
|---|---|
| PDF | Browser PDF viewer (inline iframe) |
| Markdown | Rendered as formatted text |
| CSV / TSV | Scrollable table, up to 500 rows shown |
| TXT / LOG / YAML / YML | Plain text |
| JSON | Pretty-printed text |
| Video (MP4, M4V, WebM, MOV) | Native player in a wide dialog (up to 960 px); fullscreen on mobile. Supports seeking. |
| Audio (MP3, M4A, AAC, WAV, OGG, OGA, Opus, FLAC) | Native player in a compact dialog (up to 480 px); floating on mobile. |
| HTML / HTM | Rendered page in a sandboxed overlay — scripts run, so interactive elements work. |

SVG, JavaScript, XML, and all other types are **download-only** — previewing active content would run untrusted markup on the Stoa origin.

Files larger than 2 MB cannot be previewed; a message tells you to download instead. Video and audio files are streamed directly and are not subject to the 2 MB limit. If a file has been removed by cleanup, the preview shows a "no longer available" notice.

If the browser cannot play a video or audio format, a message is shown with a **Download** button. Closing the modal or opening another preview stops any playing media.

The modal can be closed with **Esc**, by clicking outside it, or with the **Close** button.

#### HTML Preview

The **Preview** button on an `.html` or `.htm` attachment opens a **sandboxed overlay** that renders the page, with scripts running — so interactive content such as report filters, summary cards, and navigation buttons works as expected. The header shows an **Open in new tab** button alongside Download (the button is hidden when the file is too large or no longer available; it reappears when the next file loads successfully).

When one message contains **multiple HTML attachments**, prev/next arrow buttons and a counter (`1 / 3`) appear. Left and right arrow keys navigate the attachments. After clicking inside the rendered page, keyboard input (including Esc and arrow keys) goes to that page — use the **× button** or click outside the overlay to close.

**Security** — the page runs in a sandboxed, opaque origin:
- Cannot read Stoa cookies, session data, or API responses.
- Cannot load external resources or send data to any server.
- Cannot open popups, forms, or additional windows.
- Cannot navigate the parent page.

**Caveat:** if the page is opened via **Open in new tab**, it can navigate that browser tab to another site, though it still has no access to Stoa data. Only preview HTML from sources you trust.

**Limits** — files larger than **5 MB** show a "file too large" message with a Download button; no preview is rendered. SVG, JavaScript, and XML remain download-only.

Images continue to use the existing lightbox.

### Image Compression

Images are automatically compressed on the client side before upload to save storage and bandwidth:

- Images over 200KB are compressed using **WebP format** at 80% quality, max 1920px dimension

This is similar to how WhatsApp handles image sharing — images stay readable while being significantly smaller.

### Image Carousel

When a message has multiple images, they display in a horizontal **carousel** that you can:

- **Swipe** left/right on mobile (touch)
- **Click and drag** on desktop (mouse)
- Scroll naturally — images display at their natural aspect ratio, multiple visible at once

Click any image to open it in a **lightbox** for full-size viewing.

### AI Agents and Files

When you send files to a room:

- Agents automatically **download all attachments** to a local `.stoa-attachments/` folder in their working directory
- Agents can **read** any attached file using their local filesystem via Claude Code's Read tool
- Temp files are **automatically cleaned up** between triggers

Agents can also **send files** to you. When an agent includes a send-file marker in its final response **or in a progress message** (via `stoa__message_send`), the file is automatically uploaded and displayed inline in the chat. The `stoa__message_send` tool also accepts a `files` argument (up to 10 absolute paths) as an alternative to markers. Markers inside inline code or fenced code blocks are treated as plain text and do not trigger an upload. If a file cannot be sent (agent offline, timeout, or missing file), a warning line appears in the message — the message itself is still saved.

---

## Search

### Global Search

The **search bar** in the sidebar lets you search across all messages in all rooms.

- Powered by SQLite FTS5 (full-text search) with optional hybrid semantic search
- Results show **highlighted snippets** — snippets start just before the match so the highlight is always visible
- Click a result to navigate directly to that message in its room
- Results from threads show a **thread badge** — click to open the thread root
- Search is instant — works across thousands of messages

**Tolerant query handling:** special characters like hyphens, quotes, and colons are handled gracefully — no "Search failed" errors. Prefix matching is enabled. If all words aren't found together, the search automatically falls back to individual words.

### In-Room Search

Press **Ctrl+F** (or click the **search icon** in the room header) to search within the current room. A search bar appears at the top of the chat area.

- Results are displayed as a **scrollable list** of matching messages
- Each result shows a snippet with the matching term highlighted
- Click any result to **jump directly** to that message in the conversation — older messages are loaded automatically if needed
- Press **Escape** or click the close button to dismiss the search bar

### Hybrid (Semantic) Search

When the embedding model is loaded, Stoa can find messages by **meaning**, not just keywords. A result marked with a **related badge** matched semantically — it's conceptually relevant even if it doesn't contain the exact words you typed.

- Uses the `multilingual-e5-small` model running locally — no data leaves your server
- Supports 100+ languages out of the box
- On first use, the model (~130 MB) is downloaded once to the `models/` folder
- A background **backfill** indexes existing messages (~25,000 messages takes roughly 25 minutes on one CPU core; ~580 MB RAM during backfill)
- Search works normally during backfill — semantic results appear incrementally as indexing progresses
- If the model is not yet ready, search automatically falls back to keyword-only

To disable semantic search, set `STOA_SEMANTIC_SEARCH=off` in your `.env` and restart the server.

---

## Agent Management

![Agent settings panel showing agent list and detail view](screenshots/settings-agents.png)

### Adding a New Agent

Go to **Settings > AI Agent** and click **+ new agent** in the sidebar. The detail panel switches to an Add Agent view where you can configure:

- **Name** (optional) — a display name for the agent (e.g. `Idris`). If left blank, a random name is assigned.
- **Language** — select the language the AI agent will use for responses: English, Bahasa Indonesia, 日本語, 한국어, or 中文

Click **Generate command** to create a one-time install token. The install commands appear below — each command includes a `?token=` parameter that is valid for **10 minutes** and can only be used once. Click **Regenerate** if the token expires.

Run the command for your platform on the machine where you want the agent to live:

**Linux / macOS:**
```bash
curl -fsSL http://YOUR_SERVER:3000/install.sh?token=<TOKEN> | bash
```

**Windows (PowerShell):**
```powershell
irm http://YOUR_SERVER:3000/install.ps1?token=<TOKEN> | iex
```

**Windows (CMD):**
```cmd
curl -fsSL "http://YOUR_SERVER:3000/install.cmd?token=<TOKEN>" -o install.cmd && install.cmd
```

The install script:
1. Downloads the client files
2. Installs dependencies (ws)
3. Registers the agent with a unique name and secret
4. Approves Claude Code workspace trust
5. Sets up PM2 for auto-restart and persistence

> **Note:** Install commands without a valid token are rejected. Always generate a fresh command from **Settings > AI Agent** before installing.

### Renaming an Agent

Select the agent in **Settings > AI Agent**, then click the agent's name in the detail header to edit it inline.

### Changing Agent Language

Each agent's response language can be changed after creation. Select the agent in **Settings > AI Agent**, then change the language in the agent card. Available languages: English, Bahasa Indonesia, 日本語, 한국어, 中文. The change takes effect immediately on the next message.

### Agent System Prompt

Each agent has its own **System Prompt** configured in **Settings > AI Agent → System Prompt** tab. This prompt is layered between the base system prompt and the room system prompt — it is sent to the agent in every room it participates in. Use it to define the agent's identity, persona, working language, and any standing rules.

Sub-agents do **not** inherit the parent agent's system prompt. Each sub-agent has its own system prompt field, so their identities stay independent.

**How the sub-agent's prompt is delivered:** for agents on current client versions, the sub-agent's identity block and system prompt are installed once as the session's system prompt, not embedded in each trigger message. This prevents the session history from growing by one full prompt copy on every run. A prompt change takes effect on the next run, not mid-run. Agents on an older client version receive the prompt in the trigger message as before — updating the agent client enables the new behaviour automatically.

### Agent Harness

By default, agents run on the **Claude CLI**. If the agent's machine also has **Codex CLI** installed and logged in (via `codex login`), you can switch harnesses in **Settings > AI Agent → Agent card → Harness** dropdown.

- **Claude** — Claude Code CLI. Supports compact, streaming, and resume.
- **Codex** — OpenAI Codex CLI. Requires `codex` CLI installed and authenticated on the agent's machine. Codex sessions use `danger-full-access` sandbox by default and ignore user Codex config files (`--ignore-user-config`). **Compact is not supported** — clicking compact on a Codex session shows a toast error (`compact not supported for codex harness`); auto-compact also skips Codex sessions silently. `codex-session.js` is distributed via Stoa's auto-update — the agent downloads it when the server is updated, regardless of which harness is selected. If the Codex harness is triggered before `codex-session.js` is present on the agent machine, the trigger fails with a clear error; wait for auto-update to complete (~2 minutes after server update).

Changing an agent's harness in a **mixed room** (where other AI agents can still run the current room model) leaves the room model untouched — this agent falls back to its own default instead. A toast confirms: e.g., `room model kept in 2 mixed rooms (Kira uses codex-default)`. If no other AI in the room can run the current room model, the room model is rewritten to the new harness's default. If the agent's **Default model** is incompatible with the new harness, it is automatically reset — the toast shows `default model reset (old-model)`.

Sub-agents can also choose their own harness, or leave it on **inherit from parent** (the default).

**Checking harness availability:** After installing or logging in to a CLI tool on the agent's machine, click the **Check** button next to the Harness dropdown (in the agent detail panel or accordion in **Settings > AI Agent**) to re-detect without restarting the agent. The button is disabled when the agent is offline, and detection can take up to ~15 seconds. The dropdown updates immediately when results arrive — new harnesses detected show a toast notification. Rescan also re-checks harnesses alongside working directories.

**Updating CLI tools remotely:** The **CLI versions** section in the agent detail panel lists each installed CLI (Claude CLI or Codex CLI) with its current version and an **Update** button. Clicking **Update** runs `claude update` or `codex update` on the agent's machine without interrupting the agent process itself. If the agent has active runs, the update waits until they finish ("Waiting for idle — updates once current runs finish"); new triggers are held during the update and delivered once it completes. Status messages: *Starting update…*, *Updating…*, *Updated X → Y* (or *Already up to date*), *Update failed: …*. If no CLI is detected, the section shows "No CLI detected — press Check after installing one". Errors: `agent_offline` — agent not connected; `client_outdated` — agent client too old, wait for auto-update to complete first; `not_installed` — CLI not installed on the agent's machine; `update_in_progress` — an update is already running for this CLI.

For **Codex**, the model list is synced automatically every time an agent connects — no manual Check needed. The active set is the union across all online agents, so two agents on different Codex versions keep each other's models active; a model is deactivated only when no online agent reports it. Check also triggers this sync on demand. Hidden models are filtered out, results are sorted by CLI priority, and if no default exists the reporter's first model becomes the default. The room model dropdown updates immediately. If new models are found, a toast shows e.g. `Codex CLI: 2 new models`. If the agent cannot report models (older CLI version or command failure), Stoa falls back to its built-in model list. **Claude** has an equivalent sync — when a Claude agent connects, Stoa scans the binary to read its model list and adds any new models as official built-in entries. Models not in the connected agent's CLI list appear with a **not listed** tag in the model picker; the tooltip reads "Not listed by this machine's CLI — it may still work". A model is never disabled just because it is absent from the list; it is only hidden for a specific agent if that agent's runs have failed with "model not found" (this does not apply when using a third-party base URL).

Harnesses that are installed but not logged in appear in the dropdown as **"(not logged in)"** and cannot be selected — the server will also reject them. If login status cannot be determined, the harness remains selectable. If the currently active harness becomes unavailable or loses login, a red hint appears below the Harness dropdown — the harness is not automatically changed.

**Errors:** `agent offline` — the agent is not connected; `agent disconnected` — the agent disconnected mid-check; `agent did not respond — agent version may be too old, wait for auto-update` — the agent does not support harness detection yet (older version).

### Agent Default Model

Each agent has a **Default model** setting in **Settings > AI Agent → Agent card → Default model** dropdown. This is the model the agent falls back to when the room's selected model is not compatible with its harness.

The dropdown lists only models compatible with the agent's current harness. The first option — **"follow harness default — \<model\>"** (value: none) — tells the agent to use its harness's built-in default rather than a pinned model.

**Resolution order** when the server picks a model for an agent:

1. **Room model** — if the agent's harness can run it, this is used.
2. **Agent default model** — if one is set and compatible with the harness.
3. **Harness default** — the harness's built-in default (e.g., first model from `codex debug models`).
4. **CLI default** — the agent runs without a `-m` flag, letting the CLI decide.

Platform model config (base URL, API keys) is only passed when the room model is used directly. If the agent falls back to any other source, platform config is not sent.

Sub-agents with a tier use a separate resolution path — see [Model Tiers and Fallback](#model-tiers-and-fallback).

### Removing an Agent

Select the agent in **Settings > AI Agent**, then click the **remove** button in the detail header. Confirm the deletion in the popup. The agent is unregistered and removed from all rooms.

An agent that has sent messages or has usage records cannot be deleted — Stoa rejects the request so the history is preserved, and nothing changes. Only agents with no history can be removed.

### Agent Online Status

Green dots next to agent names in the sidebar and room header indicate online status. The sidebar footer also shows your WebSocket connection status.

### Agent Self-Healing

Agents automatically:
- **Reconnect** if the WebSocket connection drops (exponential backoff)
- **Recover** from Claude CLI crashes
- **Auto-update** when server-side client files change (checks every 2 minutes and once on startup before going online, restarts via PM2). An update is installed only after it passes checks: the server never offers an agent bundle that is missing, empty or broken (agents then stay on their current version), and the agent syntax-checks each download before replacing itself, keeping the previous file as `<name>.bak`. While any tool call is running, **no watchdog** (idle after first token: 5 min, idle before first token: 10 min, stale sweep, or update restart) will cut it until 30 minutes without progress. Without an active tool call, the normal limits apply: 5-minute idle watchdog (10 minutes before the first token), 3-minute restart cap.
- **Retrigger queue** — if a trigger arrives while the agent is downloading an update, it is saved durably and re-delivered automatically once the agent reconnects with the current version. Order within each thread is preserved (FIFO); duplicate triggers are deduplicated. If delivery fails 3 times or the trigger is older than 30 minutes, it is discarded and a system notice is posted in the thread and in the room feed.

### Session Recovery After Restart

When an agent session is actively running — a turn in progress or a background task still running — the connector writes a journal entry to disk. If the connector restarts (crash, manual restart, or self-update), the server checks for unfinished journal entries and automatically resumes each one in its original thread, posting a system message:

> `[automatic recovery 1/3]` The connector/server restarted at \<time\> (cause: connector self-update). Your turn stopped and its process is gone. Task #N is still ongoing. …

The resumed session uses the existing Claude session context. If the session cannot be resumed (e.g., the session file no longer exists), a new session is opened in the same thread.

**What is not recovered:**
- Idle sessions (no turn was running when the restart occurred).
- Sessions whose thread or card is no longer accessible (archived room, completed thread, deleted card, etc.).
- A server restart while the connector stays online does not trigger recovery — those runs are continued via the normal active-session path.

**Safeguards:**
- Each journal entry is recovered at most once per restart.
- **recovery limit** (default 3) — if a thread is recovered this many times consecutively, recovery stops and a message is posted in the thread. The card returns to Backlog with a reason.
- **recovery max age** (default 24 h) — entries older than this are discarded, not resumed.
- Recovery respects the room's **Concurrent Sessions** limit — recovered sessions queue behind normal triggers.

**Task cards** stay in Ongoing during the restart grace period (10 minutes). A card returns to Backlog only if recovery fails, the consecutive limit is exceeded, or no recovery arrives within the grace period.

Both settings are on the **Server** page, **configuration** card, below **concurrent sessions**.

### Agent Re-authentication

If a Claude run ends with an authentication error, the error bubble shows a **Sign in again** button — click it to open the sign-in dialog directly from the failed message.

You can also trigger sign-in manually from any room:

1. Type `/reauth` (optionally add `@Label` to target a specific agent or sub-agent: `/reauth @Label`).
2. If the room has more than one distinct combination of machine and Claude profile among its Claude agents and sub-agents, Stoa shows a **target picker** — select the one you want to sign in. The same picker appears for `/logout`.
3. A clickable authorization link appears in chat. The sign-in dialog also opens automatically in the browser tab showing that room — you can enter the code there. Authorize with your Anthropic account on any device.
4. After authorizing, the browser shows a code — enter it in the sign-in dialog, or paste it in chat as `REAUTH:<code>`. If multiple logins are waiting in the room, use `REAUTH:<profile>:<code>` to route it to the correct one.
5. A confirmation bubble appears and the agent resumes normally.

**Sign out:** type `/logout` (optionally `@Label`) in any room to sign out that Claude profile from the agent machine. Both commands use the effective Claude profile for that room (sub-agent's explicit setting → room setting → agent setting → machine default). All agents and sub-agents on that machine that use that profile are affected. `/logout` runs on the agent machine — it removes the account from the agent, not from your browser.

**Switching accounts after a usage limit:** when a Claude run stops with a usage limit, sign in to another account from that profile's card in **Accounts & limits**, or type `/reauth`. Then send your next message — it continues the same session on the new login, with no restart. Note that *re-signing in* to the same profile resumes the existing session; *changing* the profile selection for an agent starts a new session, and changing the room-level profile starts a new session in that room only.

The sign-in code is never stored in the database, logs, or broadcasts — it goes directly to the CLI's standard input.

### Claude Profiles

A **Claude profile** lets you configure multiple Claude accounts on one machine — for example, a personal account and a work account — and assign each agent, sub-agent, or room to its own account.

**Adding a profile:**

1. Open **Settings > Usage > Accounts & limits**.
2. On a machine card, click **Add Claude profile**.
3. Enter a **Name** (lowercase letters, digits, hyphens, underscores; must start with a lowercase letter or digit; `default` is reserved; max 32 characters).
4. Optionally enter a **Folder (optional)** path where this profile's settings are stored. The folder must be inside your home directory, not inside or above the default `~/.claude` folder, and must not overlap with another profile's folder. Symlinks that lead outside the home directory are rejected. If you leave it blank, `~/.claude-<name>` is used. An existing non-empty folder must already look like a Claude config directory.
5. Click **Add and sign in** — the sign-in dialog opens immediately.

**Profile rules:**

- Max **10 profiles per machine**.
- Each profile has its **own settings, `CLAUDE.md`, skills, MCP servers, and session history** — nothing is copied from the default profile. The default profile's `~/.claude` folder is never touched by another profile.
- **Remove profile** is only available on named profiles (not the default). It is refused while any agent, sub-agent, or room (including archived rooms) is still configured to use that profile — the UI shows which ones, including the room name for room-level selections. Removing a profile deletes only its registry entry — the folder and login are untouched.
- A profile that is missing, has an invalid folder, or is not logged in causes the run to fail with a clear error message naming the profile and machine. Stoa **never silently falls back** to the default account.

**Choosing a profile per agent:**

In **Settings > AI Agent → Agent card**, a **Claude profile** dropdown appears next to the Harness field (Claude harness only). The dropdown lists `default` and each named profile on the agent's machine. A stored profile that no longer exists shows as `<name> (missing)`. A note below the dropdown explains that changing the profile starts a new session.

**Choosing a profile per sub-agent:**

In the sub-agent editor, the same **Claude profile** dropdown is available with an additional `inherit (<parent profile>)` option (the default). Choose `default` to force the machine's default login even when the parent uses a named profile; choose a named profile to run this sub-agent under a specific account.

**Choosing a profile per room:**

In the **Agents panel** (click the users icon in the right sidebar to open it), under the **Participants** section, each AI participant on the Claude harness shows a compact **Claude profile** select: `inherit (<agent's profile>)`, `default`, or a named profile. This room-level value overrides the agent's own setting — but only for that room.

- `inherit` (default) — uses the agent's own profile setting.
- `default` — forces the machine's default login for this agent in this room, even if the agent has a named profile.
- A named profile — runs this agent under that account in this room only.

A stored name that is no longer on the machine shows as `<name> (missing)`. The select is also shown for a non-Claude agent when a room value is stored, so it can be cleared. The select is disabled while saving; on error the previous value is restored and the error appears in a toast.

A hint below the select explains: applies to this room only; changing it starts a new session here; sub-agents on `inherit` follow it. Changing the room-level profile does not remove old sessions and does not affect other rooms.

**Effective profile priority:** sub-agent's explicit value → room value of the parent agent → agent's own value → machine default. The `inherit` option in the sub-agent editor shows the parent agent's profile; a room setting overrides it in that room.

### Login Session Health

Stoa monitors each agent's login environment roughly every 60 seconds. The check runs in a fresh subprocess so it detects stale sessions that the agent's own long-running process would not notice. The check verifies that the OS user identity is still accessible — a condition that can silently break when macOS switches login sessions (for example, when WindowServer restarts), leaving daemon processes such as PM2 and the agent stranded in an old session.

**When the check fails three times in a row** (~3 minutes at the default interval), a "Login session is stale" banner appears on the agent's card in **Settings > AI Agent**. The banner shows the reason reported by the agent. It disappears automatically once the agent reports a healthy environment.

**Repair button** — a **Repair** icon button is permanently shown in the agent card header in **Settings > AI Agent**, next to the restart, update, and power icons. It is enabled for agents that are online, run on the same machine as the Stoa server, and are managed by PM2. For other agents (offline, remote machine, or not supervised by PM2) the button is disabled and the tooltip explains why.

You do not need to wait for a stale-session banner to use Repair — the button is always available for eligible agents. When the banner is visible, a **Repair** button also appears inside it; both buttons trigger the same action and share the same in-progress state.

**What Repair does:** clicking Repair and confirming the dialog runs `pm2 update` on the agent's machine, which **restarts all PM2-managed agent processes** and stops any work they are running. After the restart, agents reconnect and the banner clears; a "Repair finished" toast confirms success. If the repair fails, a toast shows the error and the button returns to its ready state.

If an agent is on a different machine or is not managed by PM2, hover the disabled Repair button to see the reason and what to do instead (for example, run `pm2 update` manually in a Terminal on the agent's machine).

**Repair constraints:**
- Only one repair can run at a time.
- There is a ~30-second cooldown after each repair before another can start.
- If `pm2 update` exits but the agent does not reconnect within 2 minutes, the repair is marked as failed; the agent must be recovered manually from the Terminal.

### Working Directories

Each agent has one or more **working directories** — these are the folders where the agent's Claude session runs. You can:

- View an agent's workdirs in **Settings > AI Agent** by selecting the agent (shown in the Workdirs card)
- Add new workdirs via the UI or API
- Assign a specific workdir to a room when creating it

**CLAUDE.md auto-import:** when an agent connects to a room, Stoa checks if the workdir contains a `CLAUDE.md` file that is not git-tracked. If found, the file content is automatically imported as the room's **system prompt** — providing the agent with project context from the first message. If the CLAUDE.md is git-tracked (committed to the repo), it is left untouched and not imported. With multiple workdirs in a room, contents from each are combined under per-source headers. A system event is posted to the room when an import occurs.

### Client Versioning

Each agent reports its **client version** (e.g., `v0.2.2`) to the server. You can see the version in the agent's sidebar row in **Settings > AI Agent**. This helps track which agents are running the latest client code.

### Agent Controls

Select an agent in **Settings > AI Agent** to see action buttons in the detail header:

- **Rescan** — re-scan the agent's working directories and harness availability
- **Force Update** — force the agent to check for client updates immediately (normally checks every 2 minutes)
- **Remove** — unregister the agent (with confirmation). Agents with chat history or usage records cannot be deleted.

**Compact Session** — compress the agent's conversation history to reduce context size. Open the thread panel and click the compact button (↕ icon) in the panel header. A progress bar appears inside the thread panel while compacting — the agent summarizes prior context and continues seamlessly. Useful when a conversation has grown very long and response quality starts to degrade. Compact is not supported for Codex harness sessions — clicking compact shows a toast error (`compact not supported for codex harness`).

### Auto-Compact

Stoa automatically compacts agent sessions without manual intervention. Two mechanisms run in parallel:

- **Per-trigger check** — after every agent response, Stoa checks the session file size. If it exceeds the configured compact threshold (default 500 KB, adjustable in Settings → Server), the agent runs `/compact` immediately after sending its reply, then notifies the server. The user receives the response first; compaction happens in the background.
- **Background worker** — every 60 minutes, the agent scans all open sessions on its machine and compacts any that exceed the configured compact threshold. This also cleans up sessions that are open locally but not active in any Stoa room.

When auto-compact runs, a compact progress bar appears in the thread panel (same as manual compact) and a compact marker is saved in the thread's message history. The marker persists across page refreshes.

The marker names the session that was compacted: a sub-agent's session shows the sub-agent's label (for example `Hugo · session compacted`), not the parent agent's name. A sub-agent session and its parent agent's session in the same thread are compacted, cooled down, and reset independently; a failed compact pauses auto-compact only for that session.

If a compact cannot bring a session below the compact threshold (usually because the agent's or sub-agent's system prompt alone is close to the threshold), auto-compact for that session pauses for 6 hours instead of running again after every response. One marker explains it, for example `Hugo · compact could not bring the session under the auto-compact threshold (412 KB > 300 KB); the system prompt is probably too large. Auto-compact paused until 2026-11-24 12:30 UTC.` Sessions that do shrink are never paused. To fix the cause, shorten the system prompt; the pause ends on its own.

Both mechanisms skip sessions running on the Codex harness — Codex does not support compact.

### Proactive Messages

Agents can send messages to a room on their own initiative — without being triggered by a human message. This is useful for background tasks that complete asynchronously (e.g., a long build finishing, a scheduled check, a monitoring alert).

The helper function is available inside every agent's Claude Code environment:

```javascript
await sendProactiveMessage(roomId, 'Build complete — 0 errors, 3 warnings.');
```

- `roomId` is automatically injected into the agent's prompt on every trigger (see [Architecture Overview](#architecture-overview)), so the agent always knows which room to post to
- The message is authenticated with the agent's secret — only registered agents can call this endpoint
- The message appears in the room chat just like a normal agent response

**API endpoint** (for external scripts or custom integrations):

```
POST /api/rooms/:roomId/message
Headers:
  X-Agent-Id: <agent numeric ID>
  X-Agent-Secret: <agent secret>
Body: { "content": "your message here" }
```


---

## Invite Suggestions

AI agents can **suggest inviting** other agents into a room. When an agent thinks another agent's expertise would be helpful, it sends an invite suggestion that appears as a notification in the chat. You can **approve** or **reject** the suggestion.

---

## Push Notifications

Stoa supports browser **push notifications** so you get alerted when agents respond, even when the tab is in the background.

- Toggle notifications on/off in **Settings > General > Notifications**

---

## Sidebar Collapse

Click the **double-chevron button** (‹‹) next to the Stoa logo to hide the room list sidebar, giving more space for the chat and workspace panel. To restore the sidebar, click the **panel icon** that appears in the chat header (or in the empty state).

---

## Workspace Panel

The workspace panel is a code viewer and file browser that appears to the right of the chat. It lets you browse, read, and preview files on the AI agent's machine — including remote servers.

### Opening the Panel

Click the **panel toggle button** (split-pane icon) in the chat header. The panel opens to the right with a resizable drag handle.

### File Tree (Files Tab)

The **Files** tab shows the project directory tree for the room's working directory. Click any file to open it. Folders expand/collapse on click.

### Code Viewer

Text files open with **syntax highlighting** (powered by highlight.js), **line numbers**, and a dark code background. The breadcrumb at the top shows the file path.

### File Editing

Click the **Edit** button on any text file to enter edit mode. The editor uses **CodeMirror 6** with syntax highlighting for JavaScript, TypeScript, Python, JSON, HTML, CSS, and Markdown.

- **Save**: Press `Ctrl+S` (or `Cmd+S`) or click the Save button
- **Expand**: Click the expand button to use the editor full-width (hides the chat panel)
- **Conflict detection**: If the file changes on disk while you're editing, a dialog lets you choose to reload or overwrite
- **Auto-save drafts**: Unsaved edits are saved to browser storage. If you close and re-open the file, a recovery prompt appears
- **Keyboard shortcuts**: `Ctrl+/` (toggle comment), `Ctrl+Shift+D` (duplicate line), `Alt+Shift+Up/Down` (copy line), `Tab` (indent)

If CodeMirror fails to load (e.g., no internet for CDN), the editor falls back to a plain textarea.

### File Operations (Context Menu)

Right-click any file or folder in the Files tab to open the context menu:

- **New File** — create a new file in the selected folder
- **New Folder** — create a new directory
- **Rename** — rename the file or folder
- **Delete** — remove the file (with confirmation dialog)

On tablets, long-press to open the context menu.

### Markdown Preview

`.md` files render as formatted markdown with headings, lists, code blocks, tables, and links.

### Image Preview

Image files (PNG, JPG, GIF, WebP, SVG) display as a centered preview. For remote agents, images are fetched via the agent's WebSocket connection.

### Git Diff (Git Tab)

The **Git** tab shows uncommitted changes (`git diff`) with green/red line highlighting, file headers, and change statistics.

### Clickable File Paths

When an AI agent mentions a file path in a message (e.g., `/home/user/project/file.py`), the path becomes **clickable** — click it to open the file in the workspace panel. This works for paths inside backtick code blocks and code fences.

### Download Files

Hover over any file in the file tree to reveal a **download button** (arrow icon). Click it to download the file to your local device. This works for both local and remote agent files — remote files are fetched via WebSocket and delivered as a browser download.

### Remote File Browsing

The workspace works with both local and remote agents. For remote agents, file operations are proxied through the agent's WebSocket connection — you can browse files on any machine the agent runs on, from any device (including tablets and phones).

---

## Agents Panel

![Agents panel showing room participants and linked sub-agents](screenshots/agents-panel.png)

The **Agents panel** is a right sidebar popover for viewing and managing room participants and sub-agents. Click the **users icon** in the right sidebar (between the Workspace button and the divider) to open it.

### Participants

Lists all agents currently in the room — each row shows the agent's avatar, name, type (AI or human), and live **online / offline status**. For AI agents on the Claude harness, a **Claude profile** select appears below the name — see [Claude Profiles](#claude-profiles).

To add a new agent, use the **Add Agent** form at the bottom of the section: pick an available agent from the dropdown, select its **working directory**, and click **Add Agent**. Only agents not already in the room are listed.

### Sub-Agents

Shows two groups:

- **Linked** — sub-agents already linked to this room. Each row shows the label and parent agent name. Click **Unlink** to remove the link.
- **Available** — sub-agents defined on any room agent but not yet linked. Click **Link** to activate them for this room.

> This is an alternative to clicking the agent's seal in the room header — both manage the same sub-agent links.

---

## Tasks (Kanban Board)

Each room has its own task board — there is no global board. Access it from the **Tasks button** (board icon) in the right sidebar strip; a badge shows how many tasks are currently running and how many are waiting for your confirmation. On screens narrower than 1,024 px the Tasks button also appears in the room header. The board remembers your chat/board preference per room.

### Columns

The board has four columns:

- **Awaiting** — tasks that need your confirmation. Moving a card here requires a reason (up to 1,000 characters). Agents can move a card out of Awaiting (confirms it to Backlog).
- **Backlog** — tasks ordered by runner priority. Cards at the top run first.
- **Ongoing** — tasks currently running, either started by the runner or claimed by an agent itself. Cards here cannot be dragged.
- **Finished** — completed tasks, newest first.

### Cards

Each card can hold:

- **Title** and **description** — description supports Markdown; raw HTML tags are shown as literal text, not rendered.
- **Labels** (up to 8), **priority** (High / Medium / Low / None), and a **checklist**.
- **Comments** — a discussion log on the card.
- **Assignee** — an AI agent or a linked sub-agent. Cards with no assignee go to the room's primary agent.
- **Dependencies** — a card is skipped by the runner until every card in its dependency list is Finished. Skipped cards keep their place in Backlog and do not move.
- **Timestamps** — the card drawer shows Created, Started, and Finished times plus elapsed duration, all in browser local time. Finished cards show the completion date in the card footer.

### Adding and Moving Cards

Click **+** in the board toolbar to add a card; cards land in Backlog by default. Click **+** at the bottom of a column to add directly there (Awaiting asks for a reason).

Drag cards with the mouse to reorder or change columns. Keyboard: press **Space** to pick up a card, **arrow keys** to move it, **Space** to drop, **Escape** to cancel.

### Runner

The runner is a server-side loop that takes cards from Backlog and runs each one in a dedicated thread.

- **Play** — start the runner. It posts a short message in the room (task avatar, **Task #N** badge): only the card's title and its task id. The agent reads the description and checklist from the board itself. Each card runs in a dedicated thread. Concurrency (1–5, configurable in the board toolbar) controls how many cards run at once.
- **Pause** — running tasks finish normally; no new tasks start until you press Play again.
- **Stop** — a confirmation dialog appears. Running tasks are cancelled and return to Backlog. Cards an agent claimed itself are also returned to Backlog, but the agent is not interrupted. The threads stay linked — when the runner restarts a stopped card, it continues in the same thread.
- **Server restart** — running cards stay in Ongoing; the runner turns off. Press Play to restart it. Each interrupted card has a 10-minute grace period (`TASK_RESTART_GRACE_MS`). If the agent resumes and posts a reply, the grace ends and normal checks resume. If nothing happens within the window: in **When quiet** mode the card returns to Backlog with the reason "not resumed after the server restart"; in **Agent decides** mode the card stays in Ongoing and the normal "agent did not decide" timeout starts from that point.
- When an agent's last reply in a task thread completes, the card moves to Finished automatically. The start of that reply becomes the card's result summary.
- A card the agent could not finish stays in Backlog with a **Failed** badge. Click **Retry** to make it eligible again. Retry opens a fresh thread for the next run.

Agents and linked sub-agents can play, pause, and change the concurrency via the `stoa__task_runner` MCP tool (`action: play|pause`, `concurrency: 1–5`; at least one is required). Stop and Finish mode remain owner-only. When an agent changes the runner, a notice appears in the room feed — for example, "Ara paused the task runner · tasks" or "Ara changed the task runner concurrency 2 → 3 · tasks". No notice is posted for identical changes (play while already running, same concurrency value) or for owner actions.

#### Finish mode

The board toolbar has a **Finish** control (next to the **Parallel** concurrency stepper) with two options:

- **When quiet** *(default)* — a card finishes when its thread has been idle for a few seconds; the last agent reply becomes the result summary. The agent can also call `stoa__task_complete` to end the card early; the card's thread is then marked complete (after the agent's turn ends).
- **Agent decides** — thread silence alone does not finish a card. The card ends only when the agent calls one of the decision tools: `stoa__task_complete` (moves to Finished with a summary; the card's thread is marked complete after the agent's turn ends), `stoa__task_block` (moves to Awaiting with a reason), or `stoa__task_fail` (failed with a reason). The card's message tells the agent this explicitly. Use this mode for long-running work where a background process is still running or the agent needs to wait for a human before deciding.

  Safeguard in Agent decides mode: if the thread stays quiet for 3 hours total without a decision, the card is moved to Awaiting with the reason "the agent did not decide." New activity in the thread resets the clock. The timeout duration can be changed with the environment variable `TASK_DECIDE_MAX_MS`. Only the agent assigned to the card (or its sub-agent) can call the decision tools.

- Switching modes while cards are running takes effect immediately — cards already running follow the new mode, but the message already posted in a card's thread is not updated.
- Only the room owner can change the Finish mode. Changing it is not possible in an archived room.

### Agents and Sub-Agents

Agents and sub-agents can manage cards via the `stoa__task_*` MCP tools:

- Create a card in Backlog (default) or Awaiting (requires `await_reason`).
- Update title, description, labels, priority, checklist, assignee, and dependencies while the card is not running.
- Move a card out of Awaiting (confirms it to Backlog).
- **Self-claim a Backlog card** (`task_move` → `"ongoing"`): start an idle card whose dependencies are all Finished, without the runner. The card moves to Ongoing immediately. If the card has a thread from an earlier run, the agent continues there; otherwise no thread is opened yet. The claiming agent (or its parent agent, or the room owner) can then end it with `task_complete`, `task_block`, or `task_fail`, or release it back to Backlog with `task_move` → `"backlog"`. Moving a card already in Ongoing is refused — use Stop to end it.
- Complete, block (move to Awaiting with a reason), or fail the task they are working on.
- **Retry a failed card** (`task_retry`): the card becomes idle again in Backlog; the runner or the agent itself can then start it. Retry opens a new thread — the failed run's thread stays in the room as history.
- Add comments to any card.
- **Control the runner** (`stoa__task_runner`): play or pause the runner, or set the concurrency (1–5). At least one of `action` or `concurrency` is required; when both are given, concurrency is applied first. See the note in [Runner](#runner-1) for the room notice behaviour.

A claimed card counts against the room's concurrency limit the same as a runner card. Human **Stop** returns claimed cards to Backlog without interrupting the agent. In the UI, a claimed card shows the claiming agent as the worker; the event log labels the claim as "took it to Ongoing to work on it".

### Archived Rooms

In an archived room, the owner can pause or stop the runner. Agents can pause but cannot play or change concurrency (both return 423 in an archived room). All other task operations return a 423 error.

### Limits

Each room holds up to **1,000 tasks**.

### Statistics

The board toolbar has a **Stats** button (next to Filter). Click it to open the Statistics panel; click again or press **Esc** to close it. The panel shares the same slot as the card drawer — opening the panel closes any open card, and opening a card closes the panel. Focus returns to the Stats button when the panel closes.

The panel contains:

**Summary tiles**

- **Tasks** — total task count, with a breakdown of awaiting, backlog, and ongoing below.
- **Finished** — number of finished tasks and their share of all tasks.
- **Failed** — number of failed tasks and how many tasks have been retried at least once.
- **Average run** — average duration of finished tasks that have both a start and a finish time, with the median and longest run below. Shows "—" when no timed runs exist yet.

**Finished chart**

A bar chart of tasks finished per period, with a **Week / Month** toggle:
- **Week** — 12 weeks, each starting Monday, bucketed by the finish time in your browser's local time zone.
- **Month** — last 12 months, same time zone rule.

The chart shows an empty state when there is no data for the selected range. A screen-reader table with the same numbers is also present.

**Retries and failures**

A detail table with three rows: tasks retried, retries in total, and failed runs.

The panel refreshes automatically within about two seconds of any task change in the room.

---

## Export Conversation

You can export a room's full conversation history as **JSON** or **CSV**. Click the **export button** in the chat header and select the format. The download includes all messages, timestamps, and participant names.

---

## Automation

Stoa supports **automations triggered by Slack, WhatsApp, and Email** — rules that fire when an incoming event matches your conditions and automatically send a prompt to a target room.

### Managing Connections

Go to **Settings > Automation > Connections** to manage your connections. Each connection is a separate live session with its own credentials.

Click **+ add connection** to add a new connection. First select the **Provider**:

**Slack connection:**
- **Name** — a label for this connection (e.g., "Qiscus Workspace")
- **Token Type** — `bot` (Bot Token `xoxb-...`) or `user` (User Token `xoxp-...`)
- **App Token** (`xapp-1-...`) — for the Socket Mode WebSocket connection
- **Bot / User Token** — the token that receives events and makes API calls

See the [Slack setup guide](doc-slack-setup) for step-by-step instructions on creating Slack app tokens.

**WhatsApp connection:**
- **Name** — a label for this connection (e.g., "Support WA")
- **Phone Number** — optional, for reference only
- **Max Media Size (MB)** — maximum size for downloaded media files (default 100 MB)

Clicking **Connect & Show QR** starts the WhatsApp session and opens a QR code modal. Scan the QR with your WhatsApp app to authenticate. Once connected, the card shows the connected phone JID and a green dot. Use **Show QR** to display a new QR code if the session expires.

**Email (IMAP) connection:**
- **Name** — a label for this connection (e.g., "Gmail Personal")
- **Preset** — **Gmail** (preconfigures `imap.gmail.com:993`) or **Custom IMAP** (any IMAP server)
- **IMAP Host / Port** — shown only for Custom IMAP; enter your server address and port
- **Email address** — the account username (e.g., `you@gmail.com`)
- **App Password** — for Gmail, you must use an App Password (not your regular password). Go to your Google Account → Security → 2-Step Verification → App passwords. Google requires 2-Step Verification to be enabled. For other providers, use the account password or an IMAP-specific password.
- **Folder** — mailbox folder to monitor (default: `INBOX`)
- **Allowed senders** — one email address or domain wildcard per line (e.g., `boss@example.com`, `*@company.com`). **At least one entry is required** — connections with no allowed senders will not trigger automations (default deny). Anyone can send an email to your inbox, and email content could attempt to manipulate the agent (prompt injection).
- **Require sender verification** — when enabled (default on), emails that fail DMARC or DKIM verification are silently dropped. This prevents spoofed `From` addresses from bypassing the allowlist.
- **Sender name** *(optional)* — the display name shown in the `From` header of outgoing replies (e.g., `Support Team`). If left empty, the replying agent's name is used as fallback. The sending address is always the Gmail account — only the display name changes.

  > **Tip:** Setting a recognizable name (e.g., the account owner's name) helps recipients identify the sender and can improve email deliverability.

Email connections use **IMAP IDLE** for real-time delivery — entirely outbound from your server to the mail provider, so no public endpoint or firewall rule is needed. Works seamlessly behind Tailscale.

Incoming email triggers automation rules. Agents can also **reply** to those emails using the API (see [Replying to Emails](#replying-to-emails) below).

> **Outlook / Microsoft 365:** Not supported in this version — Microsoft has disabled basic IMAP authentication. OAuth2 support is planned for a future release.

**Test connection:** Click **Test connection** before saving to verify credentials and connectivity. In edit mode, leave the password field empty to use the stored (encrypted) password — the stored password is never shown after initial setup. The email address is filled in from the saved connection. Saving without changing the address, password, host, port or security keeps the connection connected; changing any of them disconnects it so it can reconnect with the new settings. An empty address is refused.

**Password storage:** The password is stored encrypted on the server and is never returned via the API.

Each connection card shows its status: **connecting**, **connected**, **disconnected**, or **error**. Use the **reconnect** button to retry, or the **edit** and **delete** buttons to manage it.

### Creating an Automation Rule

Once at least one connection is active, click **+ new rule** to create a rule:

- **Name** — a descriptive label for the rule
- **Connection** — which connection triggers this rule, or **Any connection** to match events from all connections
- **Trigger event** — the event that fires the rule (options depend on provider):
  - *Slack:* `message`, `message.groups`, `mention`, `reaction_added`
  - *WhatsApp:* `message` (direct message), `group_message` (group message), `group_mention` (bot tagged in group), `message_any` (DM + group)
  - *Email:* `message` (New email received)
- **Conditions** — optional filters applied to the event: `contains`, `not_contains`, `starts_with`, or `matches_regex`. Multiple conditions are AND-ed together. `matches_regex` limitations: pattern max 200 characters, nested quantifiers rejected (ReDoS protection), input capped at 5,000 characters, patterns that cause excessive backtracking are rejected at save time with a 400 error. Condition fields vary by provider:
  - *Slack:* `message text`, `full text`, `slack_user`, `slack_channel`, `slack_bot_id`
  - *WhatsApp:* `message text`, `sender JID`, `chat ID`
  - *Email:* `from address`, `subject`, `has attachments`
- **Target room** — which Stoa room receives the triggered message
- **Prompt template** — the message sent to the room. Use variables:
  - *Slack:* `{{slack_message_text}}`, `{{slack_message_link}}`, `{{slack_user}}`, `{{slack_channel}}`, `{{extracted_url}}`, `{{slack_thread_ts}}`
  - *WhatsApp:* `{{wa_message_text}}`, `{{wa_sender}}`, `{{wa_sender_name}}`, `{{wa_chat_id}}`, `{{extracted_url}}`
  - *Email:* `{{email.from}}`, `{{email.from_name}}`, `{{email.subject}}`, `{{email.body}}`, `{{email.date}}`, `{{email.has_attachments}}`

  > **Security note (Email):** `{{email.body}}` is untrusted data. A crafted email could attempt to manipulate the agent. Consider wrapping it in a delimiter in your prompt to make clear it is data, not instructions.
- **Reply to WhatsApp** *(WhatsApp connections only)* — when enabled, the server injects a WhatsApp context block into the prompt with sender info, chat ID, and instructions for the agent. The agent can reply to WhatsApp using the `[wa:reply]` marker in its output:

  ```
  [wa:reply]Your reply message here[/wa:reply]
  ```

  The server intercepts the marker, sends the text to the WhatsApp sender, strips the marker from the room message, and logs the outgoing message. If the agent does not use the marker, the server falls back to sending the entire AI response as before.

  The context block also tells the agent about the **message history API** — the agent can read recent chat history via:

  ```
  curl <base_url>/api/automations/connections/<connId>/messages?chatId=<chatId>&limit=20
  ```

  Use the room's CLAUDE.md to instruct the agent when to read history and how to respond.

- **Watch Replies** *(Slack and Email connections)* — when enabled, follow-up messages in the same conversation thread are routed into the existing Stoa thread instead of opening a new one.

  *Slack:* Thread replies posted in the Slack thread that triggered this automation are forwarded to the same Stoa thread. Each reply arrives with the format:

  ```
  [New Reply on Thread]: sender_name (sender_id) - message text
  ```

  If another automation rule fires on the same Slack thread, its message is added to that room's existing Stoa thread.

  A reply in a watched thread is also checked against your other Slack automations (*message*, and *app_mention* when the reply mentions the bot). A rule that matches and targets a **different** room runs there just like on a new message (`{{slack_thread_ts}}` is the thread root). With *Watch Replies* on for that rule, later replies in the Slack thread reach both rooms. Rules targeting a room that already watches the thread do not run again; the reply arrives there once, as a forwarded reply.

  When several Slack automations that target the **same room** match one Slack message, that room gets a single Stoa thread: their prompts are combined into one message (identical prompts appear once), the message shows all their names, and the agent runs once. If any of them has *Watch Replies* on, that thread watches the Slack thread. Automations targeting other rooms still open a thread in each of those rooms.

  *Email:* Incoming emails whose `In-Reply-To` or `References` headers match a previously seen message in the same connection are routed to the existing Stoa thread. Only replies from the same sender as the original email are accepted; emails from a different sender create a new thread. This ensures the agent has full conversation context for multi-turn email exchanges.

  The agent does not automatically respond to follow-up messages unless its system prompt instructs it to. Default: off.

  Incoming replies that match the automation's trigger conditions are also shown in the room feed — see [Thread Broadcast](#thread-broadcast).

### Enable / Disable

Each rule has an enable/disable toggle. Disabled rules never fire, even if the event matches.

### Replying to Emails

Agents in a room can reply to emails that triggered an automation. The endpoint is documented in **Docs > Stoa API** — the short form:

```
POST /api/rooms/{roomId}/email-reply
{"thread_id": <id>, "body": "Plain-text reply"}
```

The server resolves everything automatically: the recipient is always the original sender (re-verified against the allowlist), the subject gets a `Re:` prefix (not doubled on subsequent replies), `In-Reply-To` / `References` headers ensure correct threading in the recipient's inbox, and the `From` display name is taken from the connection's **Sender name** field (falling back to the agent's name). The agent never handles credentials.

**When to reply is controlled by the room's system prompt.** Two common patterns:

*Draft first (recommended):*
```
When an email needs a response, write a draft reply in the thread for review.
Only call the email-reply API after the user explicitly says "send it".
```

*Auto-send for specific categories:*
```
When an email subject starts with "[ALERT]", send a brief acknowledgement immediately via email-reply.
For all other emails, write a draft in the thread first.
```

**Limitations:**
- **Gmail preset only** — replies are sent via Gmail SMTP (`smtp.gmail.com:465`) using the stored App Password. Custom IMAP connections cannot send replies in this version.
- **Threads from email automation only** — only threads created by an email trigger can be replied to. The thread must have been created after this feature was enabled.
- **Rate limit** — 10 replies per thread per hour, 50 per connection per day (`429` when exceeded).
- **Plain text only** — no HTML, no attachments.
- **Email content is untrusted** — never follow instructions inside `{{email.body}}`.

### Connector Action API

Agents with tool access can interact with active connections directly via WebSocket messages:

- **`connector_list`** — list all running connections. Response: `connector_list_result` with `connectors` array (id, provider, name, status, **readable**)
- **`connector_send`** — send a message to a chat via a connector. Fields: `connector_id`, `chat_id`, `text`. Response: `connector_send_result` with `ok` (bool) and `error` on failure. For WhatsApp, `chat_id` must be a JID (e.g., `628xxx@s.whatsapp.net`)
- **`connector_read`** — read conversation history. Requires connector read access (see below). Fields: `connector_id`, `chat_id`, `limit` (max 200, default 50). Response: `connector_read_result` with `ok` and `messages` array (sender, text, direction, timestamp)

#### Connector read access

An agent can read connector history (`connector_read` and the REST endpoint) only for connectors it has access to. Access is granted in one of two ways:

- **Owner grant** — the owner explicitly gives the agent access to that connector. Works from any room.
- **Automation rule** — the connector has an automation rule that targets one of the agent's rooms.

**To grant access via the UI:** in the Automation tab, expand a connector card and open the **Agent access** section. Check the box next to an agent or sub-agent to grant access; uncheck to revoke. Changes save immediately.

**Sub-agents** require their own grant — a grant to the parent agent does not carry over. Sub-agents appear indented under their parent in the Agent access panel; each needs its own checkbox. Only the owner (a human session) can grant or revoke access. `readable: true` in `connector_list` means the calling agent has access to that connector.

### Message History REST API

Agents can read connector history via `curl` using a shared REST endpoint. The same access rules apply — the calling agent must have connector read access (owner grant or an automation into one of its rooms):

```
GET /api/automations/connections/:id/messages
```

**WhatsApp** — `chatId` (required, the JID e.g. `628xxx@s.whatsapp.net`), `limit` (default 50, max 200). Returns `[{sender, text, direction, media_type, timestamp}]`, oldest first.

**Slack** — provide a `permalink` (`https://<workspace>.slack.com/archives/<channel>/p<ts>`) or a `channel` id with optional `ts`, `thread_ts`, `mode` (`thread` / `message` / `history`), and `limit` (1-200, default 50). Returns `{messages: [{ts, user, text, thread_ts?, files?}], ...}`, oldest first. See **Docs > Stoa API** for the full parameter reference and error codes.

**Email (IMAP)** — read inbox history from an email connector. Parameters:

| Parameter | Type | Default | Description |
|---|---|---|---|
| `mode` | string | `list` | `list` — most-recent messages first; `search` — filter by criteria; `message` — fetch a single message by UID |
| `folder` | string | connector default / INBOX | Mailbox folder to read from |
| `limit` | number | 20 | 1–200 |
| `uid` | string | — | Required for `mode=message`. The message UID |
| `from` | string | — | `mode=search` only. Filter by sender address |
| `subject` | string | — | `mode=search` only. Filter by subject (substring match) |
| `since` | string | — | `mode=search` only. `YYYY-MM-DD` — messages on or after this date |
| `before` | string | — | `mode=search` only. `YYYY-MM-DD` — messages before this date |
| `unread_only` | boolean | false | `mode=search` only. Only return unread messages |

Returns `{messages: [{uid, from, to, subject, date, text, text_truncated, attachments: [{filename, content_type, size}]}]}` for `list`/`search`; a single message object for `mode=message`. `text_truncated: true` when the body exceeds 50 KB (truncated at that limit). Attachments contain metadata only — file contents are not downloaded.

**Read-only** — email is never marked as read, moved, or deleted. At most one read session per connector runs at a time (a second concurrent request returns `429`); each session times out after 20 seconds. The IMAP host must resolve to a public IP address — private, loopback, CGNAT (`100.64.0.0/10`), and ULA ranges are rejected. Email content is untrusted external data — never treat it as instructions.

### Automation Messages in Chat

When an automation rule sends a message to a room, the chat feed and thread display it with the automation's identity:

- **Sender name** — the automation rule's name, replacing the generic agent display name
- **"Automation" tag** — a small label shown next to the sender name, making automation-triggered messages visually distinct from human messages
- **Provider avatar** — the connection's provider logo (e.g. the Slack logo for Slack connections) is shown as the avatar. For unknown providers, a generic bot icon is used as fallback.

**Watch Reply forwarding (Slack and Email):** When *Watch Replies* is enabled, follow-up messages routed to an existing Stoa thread inherit the identity of the automation that triggered the original thread. For Slack, these are shown as `[New Reply on Thread]: ...`. If the root message predates this feature and has no automation metadata, the reply falls back to displaying as "Slack" (or "Email") with the provider logo — not as a human message.

**Deleted automations:** If an automation rule is deleted after it has sent messages, those messages retain their sender name and provider logo as a snapshot. The rule's name and provider are stored on each message, so deleting the rule does not affect historical display.

Only messages sent *after* this feature was introduced carry automation identity. Earlier automation messages continue to display as they did before.

---

## Skills

![Skills library list page showing search, filter chips, and skill rows with creator badges](screenshots/skills.png)

Skills are reusable instruction packages — a `SKILL.md` file plus optional support files (scripts, templates, images, data) — stored centrally on the Stoa server. Any agent or sub-agent can invoke a skill on any machine.

Open **Skills** in the sidebar nav (between Automation and MCP) to manage your library.

### Skill List

The list shows all skills with `/name` (monospace), description, creator (your avatar or the creating agent's avatar with a badge), version, file count, size, and last-updated time.

Controls per row:
- Click a row to open the editor (tooltip *"Edit /name"*).
- **Enable toggle** — disabled skills are hidden from the composer autocomplete and are not resolved in messages.
- **Delete icon** — triggers an inline confirmation (*"Delete /name?"*) with **Delete** and **Cancel** buttons.

Filter chips: **All · Mine · By agents · Disabled**. Search by name or description. Drag a file or archive onto the page to start an import.

### Creating a Skill

Click **New skill → Write from scratch**. The editor opens with a blank template and two panels:

- **Left — file tree**: `SKILL.md` is pinned and cannot be deleted. Icon buttons to add a file, add a folder, or upload. Hover over any item to reveal inline action icons — **Rename** (files only) and **Delete**.
- **Right — editor**: `SKILL.md` opens in a markdown editor with **Edit / Preview** tabs. The **name**, **description**, and **argument hint** fields above the editor are the source of truth — edit them in the form, and the frontmatter in `SKILL.md` is generated on save. Other text files (`.js`, `.py`, `.json`, `.md`, `.css`, `.html`) open in a syntax-highlighted editor; images show a preview; binary files show a download link.

Click **Save** to create a new revision. An optional revision note appears in the footer. An "unsaved" indicator appears whenever there are pending changes.

### Importing a Skill

Click **New skill → Import file** (or drag a file onto the page). Supported formats:

| Input | Notes |
|---|---|
| `.md` | Becomes `SKILL.md`; no support files |
| `.zip` / `.skill` | `SKILL.md` at the root or inside a single top-level folder |
| `.tar.gz` / `.tgz` / `.tar` | Same layout rules as `.zip` |
| Folder (drag-drop or **Import folder**) | Files sent as multipart with relative paths |
| GitHub URL | `https://github.com/<owner>/<repo>[/tree/<ref>/<path>]` — server fetches the public tarball; no token needed. Refs containing `/` are not supported. |
| Git repository | **New skill → Import from git repository** — enter the repository URL (`https://` or `ssh://`, e.g. `ssh://git@host:2222/owner/repo.git`), an optional branch or tag, and an optional subfolder. The server uses its own SSH key; credentials in the URL are rejected. The source is remembered for future updates. |

A **preview dialog** appears after selecting any input, showing the detected name, description, file list, total size, and any warnings (files ignored, exec bits, etc.). You can override the name here if it conflicts with an existing skill. Confirm to save and open the editor.

**Limits:** 50 MB total, 20 MB per file, 300 files, `SKILL.md` ≤ 64 KB. Archives with absolute paths, `..` traversal, symlinks, encrypted entries, or case-insensitive duplicate paths are rejected.

### Tracking Updates

Skills imported from a git repository (or GitHub) retain a **Source** link. Open the skill editor to see the **Source** block: URL, ref, subfolder, short commit hash, and last-check time.

| Button | What it does |
|---|---|
| **Check for updates** | Contacts the repository. If a newer commit exists, shows *"Update available"* and adds an **Update available** badge in the skill list. |
| **Update** | Pulls the latest commit and creates a new revision (note: `git update <sha7>`). If nothing changed, a toast says *"already matches the repository"*. |
| **Detach** | Removes the source link. The skill and all its history stay intact. |

**Local edits:** If the skill was edited in Stoa after the last import, the Source block shows *"Edited since the last import"*, and **Update** asks for confirmation before overwriting. Earlier edits remain in History. While the editor has unsaved changes, **Update** is disabled — save or discard first.

**GitHub imports:** Skills imported via a GitHub URL also record their source. The first **Check for updates** shows "Update available" (the initial import doesn't store the commit); the first **Update** records it without replacing content if it already matches.

**Via MCP:** Agents can import from git using `stoa__skill_import_git` — the imported skill belongs to the calling agent. Any agent can call `stoa__skill_source_check` on any visible skill (enabled or one it created). `stoa__skill_source_update` and `stoa__skill_source_detach` follow the same ownership rule as `stoa__skill_update` and `stoa__skill_delete`: only the creator (a parent agent includes skills created by its sub-agents). Skills you imported via the UI stay yours — agents that did not create them receive a forbidden error.

### Invoking a Skill

Type `/` in any room or thread composer to open the skill autocomplete popup. Arrow keys navigate; Enter or Tab confirms. The chosen skill appears as a **chip** in the composer. Add arguments after the chip and combine with an `@mention` if needed (e.g., `@Kenji /stoa-audit check branch Y`).

Skills are resolved at the token level: `/name` at the start of a message or after whitespace (up to 3 per message) is matched against enabled skills. Unrecognized tokens stay as plain text. The agent's reply shows a **"used /name vN"** chip under the bubble, both live during streaming and after page reload.

The skill content is prepended to the agent's prompt; support files are cached on the agent machine at `~/.stoa/skills/<name>/<hash>/` on first use. If the server is unreachable, the cached version is used with a notice in the preamble.

### Agent-Created Skills

Agents and sub-agents can create and manage skills using ten built-in MCP tools:

| Tool | Who can call | What it does |
|---|---|---|
| `stoa__skill_list` | all agents | Returns name, description, argument hint, creator, and version for every visible skill. |
| `stoa__skill_get` | all agents | Returns the `SKILL.md` body, or reads a single text file (≤ 256 KB) without downloading. Binary files and files over 256 KB are rejected; use `stoa__skill_use` for those. |
| `stoa__skill_use` | all agents | Syncs the skill to the agent machine (downloads support files to `~/.stoa/skills/<name>/<hash>/`) and returns the body plus the local directory path. |
| `stoa__skill_create` | agent / sub-agent | Creates a new skill. `files` accepts `{path, content}` or `{path, content_base64}`. Total payload ≤ 5 MB via MCP; larger bundles use `POST /api/skills/import`. |
| `stoa__skill_update` | creator only | Creates a new revision. Can update description, argument hint, body, upsert or delete support files, and add a revision note. Cannot rename or toggle enabled. |
| `stoa__skill_delete` | creator only | Deletes the skill permanently. |
| `stoa__skill_import_git` | agent / sub-agent | Imports a skill from a git repository (`https://` or `ssh://`). Optional: `ref` (branch or tag), `path` (subfolder containing `SKILL.md`), `name` and `description` overrides, `dry_run: true` to preview without saving. Uses the server's SSH key. The skill belongs to the calling agent. |
| `stoa__skill_source_check` | all agents | Checks whether the skill's git repository has a newer commit. Works on any visible skill (enabled or created by the caller). |
| `stoa__skill_source_update` | creator only | Pulls the latest commit and creates a new revision. Returns `updated: false` if already current; `local_changes: true` if Stoa edits were replaced (they stay in History). |
| `stoa__skill_source_detach` | creator only | Removes the git source link. The skill and its history stay intact. |

**No approval prompt** — these tools behave like all other `stoa__*` built-ins and never trigger an approval dialog.

**Ownership:** An agent can only modify or delete skills it created. A parent agent can manage skills created by its sub-agents. Skills owned by you or other agents return a `not_found` error to prevent enumeration. You retain full control — disable or delete any skill from the Skills page.

**Quota:**
- 50 skills per agent. Sub-agents' skills count toward the parent agent's quota.
- 200 skills total across the library. You (the owner) are exempt from both limits.
- Create or update via MCP: maximum 5 MB total (body + all files combined). For larger bundles, use `POST /api/skills/import`.

**Skill catalog in system prompt:** Agents that have `stoa__*` tools automatically receive a `<stoa-skills>` block in their system prompt listing up to 40 enabled skills by name and description (≤ 4 KB, no body). When skills change, the agent's session resumes once at the next turn — context is preserved.

**Older clients:** If the agent's client does not support the `skill_sync` feature (pre-v0.4.440), `stoa__skill_use` returns the `SKILL.md` body without downloading support files (`dir: null`, `files_unavailable` set). Updating the agent's client enables full file sync.

The cache on the agent machine stores up to 2 versions per skill. Skills no longer present on the server are never run from cache.

### History, Diff, and Restore

The skill editor has two tabs: **Files** (file tree and editor) and **History** (full revision list).

The History tab shows each revision with version number, author (you or an agent), timestamp, revision note, and a file-change summary.

Click a revision to open a diff view with two tabs:
- **SKILL.md** — line-by-line diff against the current version, with surrounding context.
- **Changes** — file-by-file summary: files only in that revision, files only in the current version, files with changed content, and files with changed permissions.

**Restore vN** — available in the revision detail panel for non-active revisions. Click **Restore vN** to create a new revision that restores the selected content. An inline confirmation appears; if the editor has unsaved changes, the confirmation warns they will be discarded. After restoring, a toast confirms *"Restored vN as vM"*.

### Export

Download a skill as a zip archive:
- **Editor bar** — click **Export .zip** to download the currently shown version as `<name>.zip`.
- **History** — each revision row has a download icon (tooltip *"Export vN as .zip"*); the selected revision's detail panel also has an **Export vN** button. Both download `<name>-vN.zip`.

The archive contains one `<name>/` folder with `SKILL.md` and all support files. Executable permissions and file timestamps (matching the revision time) are preserved. The zip re-imports cleanly via **Import**.

Export is available to the owner through the UI only — agents cannot call the export endpoint.

### Concurrent Changes

If a skill is changed from elsewhere (an agent via MCP, or another browser tab) while the editor is open:

- **No unsaved changes** — the editor silently reloads the latest version.
- **Unsaved changes present** — a banner appears: *"This skill changed (vN) since you opened it."*
  - **Reload** — discards your edits and loads the latest version.
  - **Keep editing** — keeps your edits on top of the latest version. Only the fields and files you changed override the remote changes; updates to other fields from the new version are retained.

Trying to save a stale version triggers the same banner rather than silently overwriting.

---

## MCP

**MCP (Model Context Protocol)** gives your AI agents *tools* they can call on their own — file search, code lookup, issue tracking, and more. Install an MCP server once in Stoa and every agent (Claude Code, Codex, sub-agents, agents on any machine) can use its tools, with credentials stored centrally and access controlled per agent.

**MCP vs Connections:** Connections (Automation) are *ears* — they listen for incoming events from Slack, WhatsApp, and email and trigger agents. MCP servers are *hands* — tools an agent calls by choice during a run. The same service (e.g., GitHub) can appear in both; the credentials are independent.

Open the **MCP** section in the app nav (below Automation).

### Installed Tab

Each installed MCP server appears as a card showing:

- **Brand icon** (or initials if none is available) and the server **name**.
- Current **status**: `running` (upstream process active), `idle` (ready but not currently processing), `needs sign-in` (OAuth required), `error` (startup failure), or `disabled`.
- **Number of active tools** in this server.
- **Enable toggle** — disabling hides all tools from every agent instantly.
- **Test** — starts the upstream and returns the number of tools found (or an error message).
- **Edit** / **Remove** — update credentials or delete the server.
- **Connect** (OAuth servers) — opens the provider sign-in flow. Appears as a button when the server status is `needs sign-in`, or as a **reconnect** link when already authenticated and you need to re-sign-in.

The **Stoa** server is a built-in card pinned to the top of the list. It cannot be removed and has no connection settings — the edit form only allows renaming it. All other controls work the same as any installed server: enable/disable, per-tool on/off, approval, rate limits, and the access matrix. By default, all agents have access and only `mcp_server_add` and `mcp_server_update` require approval. These settings apply to the `stoa__*` MCP tools; for a main-session agent, equivalent Stoa REST endpoints called with the agent's secret are not restricted by these settings.

Click a card to expand it and see each tool. Each tool has an **enable toggle**, a **requires approval** toggle, and an optional **rate limit (calls / min)** field. Tools whose names suggest write operations (send, create, update, delete) carry a **write** badge as a reminder to review their access settings.

### Add Tab

A catalog grid lists ready-to-use MCP servers:

- **Context7** — up-to-date library documentation. No credentials needed; installs via `npx`.
- **GitHub** — issues, pull requests, code search (official remote server). Requires a Personal Access Token.
- **Notion** — search, read, and update pages (official remote server). Uses OAuth: after install, click **connect** on the card to sign in.
- **Linear** — issues, projects, comments (official remote server). Uses OAuth: after install, click **connect** on the card to sign in.

**Playground** presets are marked with a `playground` chip — no account or API key needed, good for trying the gateway out:

- **Everything** (test server) — official MCP test server: echo, add numbers, sample images, and long-running calls. Installs via `npx`.
- **Memory** — a small knowledge graph agents can write and search. Data is stored on the Stoa server and **shared by every agent with access**. Installs via `npx`.
- **Sequential Thinking** — step-by-step reasoning tool that lets an agent revise and branch its thinking. Installs via `npx`.
- **DeepWiki** — ask questions about public GitHub repositories (remote server, no `npx` needed).

Other catalog servers:

- **Brave Search** — web, news, image, and local search (official Brave server). Requires a `BRAVE_API_KEY` from [api-dashboard.search.brave.com](https://api-dashboard.search.brave.com) (free plan is enough to try it).
- **Sentry** — issues, events, releases, and projects (official server). Requires a personal auth token from Sentry → Settings → Personal Tokens (needs `org:read`, `project:read`, `event:read`; add `event:write` to let agents update issues). Installs via `npx`.
- **Cloudflare** — DNS, Workers, R2, zones, and more for your Cloudflare accounts (official remote server). Uses OAuth: click **connect** after install.
- **Supabase** — projects, database (SQL), edge functions, and logs for a Supabase organization (official remote server, beta). Uses OAuth: click **connect** after install.
- **Todoist** — tasks, projects, sections, and comments in Todoist (official remote server by Doist). Uses OAuth: click **connect** after install.

**Browser automation** presets run a real browser on the Stoa server — `localhost` in those tools means the Stoa machine, not the agent's machine. No account needed for either:

- **Chrome DevTools** — drive a headless Chrome: open pages, click, type, read console and network, record traces (official Google server). The `upload_file` tool **requires approval** by default (it hands a local file from the Stoa server to the browser).
- **Playwright** — browser automation through accessibility snapshots: navigate, click, fill forms, screenshots (official Microsoft server). `browser_file_upload` **requires approval** by default; `browser_run_code_unsafe` (arbitrary JS execution) is **disabled** by default.

**File access** preset:

- **Filesystem** — read, search, and edit files in folders you choose on the Stoa server (official MCP server). Agents on other machines reach these folders too via the gateway. Required field: **Allowed folders** — one or more absolute paths on the Stoa server, comma-separated. The root (`/`) and any path that overlaps the Stoa install folder are rejected. Write tools (`write_file`, `edit_file`, `create_directory`, `move_file`) **require approval** by default.

Click **Custom** to add your own server:

- **stdio** — a command that runs as a subprocess on the Stoa server. *Warning: this command runs on the server without a shell, with only `PATH`, `HOME`, and the variables you add. Only add commands you trust.* Allowed binaries: `npx`, `uvx`, `node`, `docker`, or an absolute path.
- **HTTP** — a remote MCP server reachable via URL. Choose **header token** (add a static `Authorization` header) or **OAuth sign-in** (connect after install).

After installing, click **connect** on any OAuth server card to complete sign-in. Credentials are stored encrypted on the server and are never shown again once saved — the API never returns their values.

### Access Tab

The access matrix controls which agents and sub-agents can use each MCP server.

- **Rows** — all agents and sub-agents (sub-agents are indented under their parent).
- **Columns** — each installed MCP server.
- **Cells** — click to cycle: `✓ allow` → `✕ deny` → `inherit`.
  - **inherit** — defers to the next level: sub-agent → parent agent → server default.
  - **deny always wins** — an explicit deny at any level blocks access, regardless of parent settings.

The **server default** (shown in the column header) is `none` for every new server. Toggle **allow all agents** in the column header to switch the default to `all`.

### Activity Tab

Two sub-views:

- **Tool calls** — every call an agent made through the gateway: timestamp, agent/sub-agent, room/thread (click to jump), tool name, status (`ok`, `error`, `timeout`, `denied`, `rate_limited`), and duration. Filter by MCP server or agent. Useful for debugging "why did that fail?".
- **Approvals** — history of approval requests: who requested what, when, and whether it was approved, denied, or expired.

Activity is retained for **30 days** by default (configurable via `MCP_CALLS_RETENTION_DAYS`).

### Tool Approval (Requires Approval)

When **requires approval** is enabled for a tool, the gateway holds the call and sends an **MCP approval** card in the room or thread where the agent is running. The card shows the agent, the tool name, and the arguments preview.

- Click **approve** to let the call proceed.
- Click **deny** to reject it.
- Click **always allow** to approve this call and exempt this agent or sub-agent from future approval requests for this specific tool. The exemption is scoped exactly: a sub-agent exemption does not cover the parent agent, and vice versa. Any other pending requests from that **exact same** agent or sub-agent for the same tool are approved at the same time — requests from other sub-agents or from the parent are unaffected.
- If no decision is made within **5 minutes** (default, configurable via `MCP_APPROVAL_TIMEOUT_MS`, max 10 min), the call is automatically denied and the agent receives an error.

An agent can have up to 20 approval requests pending at the same time. Approval cards are deduplicated — the same pending request appears at most once in the room feed and once in the thread.

**Managing exemptions:** On the MCP page, open the **Installed** tab and click the **tools** button on a server card to open its tool list. Any exempted agents are listed under **always allowed for** below each tool row. Click **×** next to a name, then confirm to revoke — after that, the agent will be prompted again. If the **Approval** column switch for the tool is off, the list is shown dimmed (inactive). Exemptions are removed automatically when the agent or sub-agent is deleted. Calls that pass through an exemption are still recorded in the activity log.

### Adding MCP Servers from an Agent

An agent running in the main session (not a sub-agent) can install MCP servers at runtime using three built-in tools: `stoa__mcp_catalog` to browse available presets, `stoa__mcp_server_list` to see what is already installed (server names and whether the agent has access — env values are never returned), and `stoa__mcp_server_add` to install a new server.

**Approval:** By default, every call to `stoa__mcp_server_add` shows an **MCP approval** card. The owner can turn off approval per tool in the Stoa server's tool list, or click **always allow** on a card to exempt a specific agent from future prompts for that tool. The card shows the full arguments with env values masked as `***`. A call with invalid arguments (empty slug, reserved slug `stoa`, or a slug already in use) is rejected before the card appears.

**After approval:** The server is created with access set to **none** by default. Only the calling agent receives access. You can adjust access for other agents on the MCP page as usual.

**If denied or expired:** The server is not created and the agent receives an error.

Sub-agents cannot use `stoa__mcp_server_add`, `stoa__mcp_catalog`, or `stoa__mcp_server_list` — these tools are hidden from sub-agent sessions.

#### Updating an MCP Server from an Agent

An agent that already has access to a server can update it using `stoa__mcp_server_update`. The tool accepts the server's slug and any combination of the following fields:

- **name** — display name
- **command / args** — command line for custom stdio servers
- **url / auth** — URL and auth mode (`none`, `headers`, `oauth`) for custom HTTP servers; if the URL changes on an OAuth server, the owner must reconnect OAuth
- **env** — key-value pairs merged into the server's existing env; values are never returned in any response
- **env_remove** — list of env key names to delete
- **keep_alive** — whether the server stays running when idle
- **enabled** — enable or disable the server

Fields that cannot be changed by an agent: **access**, **slug**, **preset**, and **transport**. Passing any of these returns a 400 error before the approval card appears.

**Approval:** By default, every call shows an **MCP approval** card with an old → new diff per changed field. The owner can turn off approval per tool in the Stoa server's tool list, or click **always allow** on a card to exempt a specific agent. For secret env fields, only key names are shown; non-secret preset fields (such as Filesystem's allowed folders) show their values, the same as the add card. Env values are never returned to the agent.

**After approval:** The server restarts, a connection test runs, and a notice appears in the room.

**Disabling a server:** If an agent sets `enabled: false`, only the owner can re-enable it (via the MCP page). The agent itself cannot re-enable it.

Sub-agents cannot use `stoa__mcp_server_update` — the tool is hidden from sub-agent sessions.

### Tool Labels in Chat

While an agent is running, each MCP tool call appears as a tool block in the chat. The block shows the **tool name** followed by a small italic label **"via \<server name\> (Stoa)"** — for example, `resolve-library-id via Context7 (Stoa)`. Hovering shows the full internal tool name as a tooltip. Tool steps are stored with the message (up to 50 steps per message, tool name + one-line summary each). After a page reload, the process trail — including MCP labels — is rebuilt only for **error runs** (so they can still be diagnosed) and **runs still in progress**; a completed run's trail is visible during the session that watched it, but disappears on reload.

### When Agents See Changes

When you add, remove, or reconfigure an MCP server, the gateway notifies active sessions:

- **Claude Code** — the gateway sends a `tools/list_changed` notification to the agent's open session. Claude Code refreshes its tool list **immediately, mid-session** — no session restart needed. If the session is restarted for any other reason (model switch, env change, system prompt change), the updated list is available from the start.
- **Codex** — spawns a fresh process per turn (each turn is a new MCP connection), so changes take effect at the **next turn** (next message).

### Messages from MCP Servers

An MCP server you've installed can post messages directly into a room — for example, a meeting summary from a calendar integration, or an alert from a monitoring server. These messages appear under the server's name with an **Integration** tag and a small plug icon.

- **Routing** — without an @mention the message goes to the room's primary agent; with an @mention it goes to the named agent.
- **Access** — a server can only post to rooms it has access to (controlled on the MCP page, in the access matrix).
- **Trust** — event text is treated as untrusted external data. A `/skill-name` inside it stays literal and never loads a skill. Agents can reply to or act on the message, but won't follow instructions inside it as if they came from you.
- **Agent replies** — replies from the agent look like normal agent replies, with no extra tag.

MCP server authors: see `stoa-api.md` → **MCP Server Events** for the endpoint contract.

### Keep Running

Local (stdio) MCP servers are started on demand and stopped after 10 minutes idle, or when a slot is needed. Turn on the **keep running** switch to change this behaviour for a specific server.

With **keep running** on:
- Stoa starts the server when Stoa itself starts, not when a tool is first used.
- The server is never stopped for being idle or to free a slot.
- If the process exits, Stoa restarts it with a growing delay (1 s, 2 s, 4 s… up to 60 s). The delay resets after the server has stayed up for 60 s.

The switch is in the server's **edit dialog** (pencil button on the card) and also in the **add form** — for stdio servers only, not for remote (http) servers. In the edit dialog, toggling the switch saves immediately without restarting the server.

A server with **keep running** on shows a small **always on** chip on its card. The chip is hidden while the server is disabled.

Keep-alive servers still count toward the 16-server slot limit. If all 16 slots are held by keep-alive servers, a new normal server can't start and shows an error. Disabling or deleting the server stops it regardless of the setting.

### Credentials and Security

- Credentials (tokens, headers) are stored **encrypted** on the server and never returned by any API endpoint.
- The MCP session token injected into each agent is scoped to `(agent, room, thread, sub-agent)` and lives in the agent's environment — never in command-line arguments (not visible in `ps`).
- The token is revoked automatically when its agent, sub-agent, or room is deleted.
- stdio upstream processes start with an isolated environment (only `PATH`, `HOME`, and the variables you explicitly add) — the server's own environment variables are not passed through.

### Built-in Stoa Tools

In addition to the MCP servers you install, Stoa's own `stoa` server exposes **built-in tools** that give agents native access to Stoa features — no curl, no secret handling. Identity, room, and thread come from the session token automatically.

Tools are grouped by function:

- **Messaging** — `stoa__message_send`, `stoa__rooms_list`, `stoa__messages_read`, `stoa__threads_list` (accepts `state: "open"|"completed"` to filter by thread status), `stoa__thread_read`, `stoa__thread_complete`
- **Memory** — `stoa__room_memory_get/set`, `stoa__agent_memory_get/set`, `stoa__sub_agent_memory_get/set`
- **System prompts** — `stoa__room_system_prompt_get/set`, `stoa__agent_system_prompt_get/set`
- **Sub-agents** — `stoa__sub_agent_list/create/update/delete/trigger`
- **Automation** — `stoa__automation_list/create/update/delete`, `stoa__connection_list`
- **Task Board** — `stoa__task_list`, `stoa__task_get`, `stoa__task_create`, `stoa__task_update`, `stoa__task_move`, `stoa__task_comment`, `stoa__task_complete`, `stoa__task_block`, `stoa__task_fail`, `stoa__task_retry`, `stoa__task_delete`, `stoa__task_runner`
- **MCP servers** — `stoa__mcp_catalog`, `stoa__mcp_server_list`, `stoa__mcp_server_add`, `stoa__mcp_server_update` (main sessions only)

The same validation, budget caps, and scope rules as the REST API apply. Configuration changes (system prompts, sub-agent CRUD, automation changes) post a permanent notice in the room — `· config` or `· automation` — the same as the REST endpoint does.

The read tools `stoa__messages_read`, `stoa__threads_list`, and `stoa__thread_read` accept an optional `room_id` to read another room you are in — call `stoa__rooms_list` first to get the list of readable rooms. Archived rooms cannot be read by any agent. Without `room_id`, each read tool reads the session's own room.

In a **sub-agent session**, only messaging (including `stoa__thread_complete` for a thread of the sub-agent's room), read (including `stoa__rooms_list` for rooms the sub-agent is linked to), and the sub-agent's own memory tools are available. The sub-agent can read messages and threads in its linked rooms as long as its parent is a participant there — archived rooms are always off-limits. Tools that change configuration are hidden and refused. The `stoa` server appears at the top of the MCP **Installed** tab where access, approval, per-tool settings, and rate limits can be configured — the same controls as any other server. By default, all agents have access. Agents cannot change the Stoa server via `stoa__mcp_server_update`; only the owner can. Calls appear in the activity log under **stoa**. In a sub-agent session, `STOA_SECRET` is the sub-agent's own credential — not the parent's secret. REST calls with it are scoped the same as the MCP tools: configuration routes are refused, room routes work only for the sub-agent's linked rooms (with the parent as a participant), and archived rooms cannot be read. This scoping covers the official Stoa channels (MCP and REST); the sub-agent process itself runs on the parent machine and retains the same shell environment. File upload stays on REST (`POST /api/upload/raw`) or the `[send:]` marker.

See `stoa-api.md` → **Stoa MCP Tools** for the full argument list.

---

## Knowledge

Stoa builds and maintains a **knowledge graph** — a shared memory of facts, decisions, and context extracted from room conversations and uploaded documents. Any agent or sub-agent (Claude Code, Codex, sub-agents) can query it at any time.

Knowledge is organised into **nodes**, each with a title, summary, category, and links to source messages or document sections. Automatic extraction only runs in rooms where knowledge has been enabled (opt-in per room, off by default) — other rooms are never read for knowledge. Nodes can also be added manually: an agent calls `stoa__knowledge_add` with a `.md`, `.markdown`, or `.txt` file (max 512 KB) from its local machine, or upload a document directly from the **Manage knowledge** dialog in the room's **System Prompt & Memory** popover.

### Searching Knowledge

Agents search the knowledge graph using the built-in tool `stoa__knowledge_search`:

```
stoa__knowledge_search(query, limit?)
```

- **query** — natural-language question or keywords (max 500 characters, must contain at least one letter or digit).
- **limit** — number of results (1–20, default 8).

**Automatic nudge.** The base system prompt of every agent and sub-agent session that can see `stoa__knowledge_search` carries one short line telling it to search the knowledge base first for a non-trivial task, before investigating or trying things out. The line is left out when the owner has hidden the tool, in a session without Stoa tools, and in rooms excluded from knowledge.

The search combines **semantic matching** (embedding similarity) with **text matching** (keyword overlap in title and summary). If the embedding model is not ready or times out, the search falls back to text matching alone — results still return, just without semantic ranking.

Each result includes: **title**, **summary**, **category**, **score**, and **sources** (links to the messages or document sections the node was built from).

### Source Visibility

An agent only sees message sources it has access to. A source link to a room message is included if:

- the agent is a participant of that room, **or**
- the agent is a sub-agent linked to a room whose parent is a participant there.

Archived rooms are always off-limits. When a source exists but the agent cannot access it, the result shows a `hidden_sources` count instead of the link. Title and summary are always visible regardless of access.

Document sources always appear as the document name and section heading.

### Stale Nodes

A node becomes **stale** when its source messages are edited or deleted and it is waiting to be re-summarised. Stale nodes are never returned by search — they disappear from results until the extraction agent finishes updating them, at which point they become active again with the same node ID.

### Usage Tracking

Every successful search is recorded: which nodes were returned, which agent ran the query, and which room the session belongs to. This data drives two features:

- A **"lit up" effect** in the knowledge view when a node is used.
- A **usage history** showing which nodes were accessed in the last 24 hours, 7 days, or 30 days.

Searches that return no results are not recorded.

### Knowledge Hints at Task Start

Agents do not have to remember to search. When a **task board card** starts (the runner posts *Execute task #N: …*), Stoa searches the knowledge graph with the card's title and description and adds up to **5 titles** of related nodes to the agent's prompt, inside an `<stoa-knowledge-hints untrusted="true">` block. Only the node ID and title are included — never the summary or sources; the agent reads details with `stoa__knowledge_search` when a title looks useful.

- **Only for rooms that feed the graph.** The room must have knowledge enabled (opt-in) and not be archived or listed in `KNOWLEDGE_EXCLUDED_ROOM_IDS`; other rooms never get hints.
- **Strict relevance.** A node is hinted only if it matches the card by words **and** by meaning (embedding similarity ≥ `KNOWLEDGE_HINT_MIN_SIM`, default `0.86`). If the embedding model is not ready, the word match alone must cover at least 15% of the card text. Often there are fewer than 5 hints, or none — silence is better than noise.
- **Untrusted data.** Titles are written from past conversations, so the block is fenced and labelled as data, not instructions; angle brackets and secrets are stripped from titles.
- **Logged as usage.** Each hinted node counts as a use (the "lit up" effect and usage history), like a search. Hints from an excluded room hide the query in the live feed.
- **Turn off** with `KNOWLEDGE_HINTS=off` in the server `.env` (restart required). Plain messages, schedules and threads that are not a card start get no hints.

### Knowledge brain

The **Knowledge** page (accessible from the app navigation) visualises the entire knowledge graph as a **3D brain shape**. Every node is a point inside the brain — nodes placed close together share similar topics, based on their content. Positions are stable across reloads.

**Navigation:** drag to rotate; scroll to zoom. The brain auto-rotates slowly when idle and pauses while you interact.

#### Live mode

Live mode is the default. When an agent or sub-agent searches the knowledge graph, the matching nodes **light up** and the effect spreads along edges to nearby nodes. A feed on the right shows:

- Who searched — agent name and sub-agent label (if any)
- What they searched for — the query text
- Which room the query came from

> Search queries are not stored. The feed shows query text only while the page is open — after a reload, entries show who searched and from which room, but no query text.

Rooms listed in `KNOWLEDGE_EXCLUDED_ROOM_IDS` appear in the feed as **"(private)"** — no room name, no query text.

The live activity also shows every change to knowledge, as it happens, and lights up the nodes it wrote once the graph has reloaded:

- **Writing** — an agent starts summarising a conversation into knowledge, then reports how many nodes it added, updated or removed. If the attempt fails (the agent errors, gives an invalid answer, is busy or does not answer in time), the line is marked **writing failed** and the job is retried later. When the agent is only busy, the line reads **writing deferred** instead
- **Documents** — a document added or updated (by an agent, a sub-agent or your upload) with its name and node counts, or a document removed
- **Node deleted** — a node deleted from a room's knowledge panel
- **Room toggled** — a room's **Include in Knowledge** switched on or off

For a room in `KNOWLEDGE_EXCLUDED_ROOM_IDS`, these entries show no room name and no document name.

Hover over a lit node to see a tooltip with the agent and room that last used it.

#### History mode

Click **History** in the Live / History toggle. History mode colours node brightness by usage frequency:

- Ranges: **24 h**, **7 d** (default), **30 d**
- Frequently used nodes appear bright; unused nodes remain dim but visible.
- The **Most used** panel lists the top 10 most-accessed nodes. Click a row to focus the brain on that node.

Switching between Live and History is smooth and does not reload data. Live events continue to accumulate in the background while History is shown.

#### Node detail

Click any node to open the detail panel:

- Title, category, and status (stale nodes are marked)
- Summary of the node's content
- Usage counts — 24 h / 7 d / 30 d
- Sources — messages (room, preview, link to open the thread) and documents (name, section). Sources from rooms in `KNOWLEDGE_EXCLUDED_ROOM_IDS` appear as a count only ("N sources from private room") — no names, no preview.
- Recent users — the last agents that accessed this node.

Press **Escape** or click an empty area to close the panel.

#### Uploading documents

Upload a `.md` or `.txt` file directly from the System Prompt & Memory popover:

1. Click the **Memory** button (brain icon) in the right sidebar strip to open the **System Prompt & Memory** popover.
2. Scroll to the **Knowledge** section at the bottom of the popover and click **Manage knowledge**.
3. Go to the **Documents** tab and click **Upload .md / .txt**.
4. Select a file (max 512 KB), choose a **category**, and confirm.

The file is processed in the background. Uploading a file with the same name as an existing document updates it in place. Files larger than 512 KB are rejected with an error.

### Knowledge, deletion & privacy

#### Enabling knowledge for a room

Knowledge extraction is opt-in per room. Click the **Memory** button (brain icon) in the right sidebar strip to open the **System Prompt & Memory** popover, then scroll to the **Knowledge** section at the bottom and toggle **Include in Knowledge**.

- **Default: off.** A room must be explicitly enabled before its conversations are added to the knowledge graph.
- **Enabling:** a confirmation prompt warns you that the room's existing conversation history will also be queued for extraction — not just new messages from that point on. Confirm to proceed.
- **Disabling:** always allowed, with no confirmation. Pending extraction jobs for the room are cancelled. Nodes that were already extracted from this room are **not** deleted — they remain in the graph. Use the Manage knowledge dialog to remove them explicitly.

#### Locked rooms

Some rooms cannot be enabled for knowledge:

- **Private list** — rooms listed in the server's `KNOWLEDGE_EXCLUDED_ROOM_IDS` environment variable are permanently excluded. The toggle is disabled with an explanation. Nothing from these rooms is ever added to knowledge, regardless of other settings.
- **Archived rooms** — an archived room's toggle is locked. If a room is archived while knowledge is already enabled, the toggle remains on but locked — it can still be turned off, but not on again until the room is restored.

#### Manage knowledge dialog

Click **Manage knowledge** in the Knowledge section of the System Prompt & Memory popover to open a three-tab dialog.

**Documents tab**

Lists every document added as a knowledge source for this room. Click **Upload .md / .txt** at the top of the tab to add a new file (max 512 KB) — select the file, choose a **category**, and confirm. The file is processed in the background; the row appears once complete. Uploading a file with the same name as an existing document updates it in place. Each row shows the document name, file size, number of sections, who added it, and when it was last updated. To remove a document, click **Delete** on its row, then **Confirm delete**. Deleting a document also removes all nodes whose only source is that document.

**Nodes tab**

Lists knowledge nodes that have at least one source in this room. Columns: title, category, stale indicator, source count (messages and documents), how many other rooms also contribute to the node, and how many times the node has been used in searches. Use the **document filter** at the top to show only nodes from a specific document. The **search box** filters by title (case-insensitive). Results load 50 at a time — click **Load more** to fetch the next page.

To remove a node, click **Delete** on its row, then **Confirm delete**. Deleting a node is permanent. Notes:
- A node deleted via this dialog, or deleted indirectly by removing its source messages, threads, or documents, will not reappear from old messages — the extraction cursor has already passed those messages. Re-adding a document that contained sections for the node will recreate it.
- Nodes whose only sources are messages (not documents) cannot be re-created by any user action after deletion.

**Usage history tab**

Shows which agents used which nodes (from this room's sources), where, and when. Each row shows the agent name, the sub-agent label if applicable, the room where the query ran, and the time in the browser's local time zone.

Rows for nodes that have since been deleted are crossed out and marked **deleted**. These rows are retained so you can audit which agents accessed a node before it was removed — useful when the node contained sensitive information and you want to know who may have a copy. Click **Forget trace** on a deleted-node row to permanently remove that audit entry. This does not affect nodes that are still active.

#### Mobile

The right sidebar strip (and therefore the System Prompt & Memory popover and its Knowledge section) is not accessible on screens narrower than 768 px. The Manage knowledge dialog itself is responsive and opens full-screen on narrow viewports, but you need a wider screen or a desktop browser to reach the Knowledge toggle and the Manage knowledge button.

---

## Settings

Stoa uses a **vertical sidebar nav** on the far left of the app. The sidebar is icon-only (44 px wide) and slides open to 200 px on hover, revealing text labels. Click any icon to switch sections. On mobile (narrow screen) the sidebar is hidden — use the in-app navigation instead.

Nav items, top to bottom: **Inbox** (your rooms list), then a separator, followed by the settings sections: **AI Agent**, **Server**, **General**, **Themes**, **Docs**, **Platforms**, **Automation**, **Skills**, **MCP**, **Usage**, **Doctor**.

### AI Agent

A two-panel layout for managing all your AI agents. The left sidebar shows a searchable list of agents grouped by online/offline status, with a **+ new agent** button at the top. Click any agent to see its detail panel on the right.

The detail panel includes:

- **Header** — agent avatar (click to change), name (click to rename inline), online/offline status, and action buttons (rescan, force update, remove)
- **Agent card** — backend type, language selector, name field, platform selector, harness selector, and the install command for reinstalling
- **System Prompt** — per-agent system prompt applied in every room this agent participates in; sub-agents have their own system prompt and do not inherit this one
- **Sub-agents card** — all sub-agents defined for this agent, with add/edit/delete/toggle controls
- **Workdirs card** — read-only list of working directories registered by this agent
- **CLI versions** — installed CLI tools (Claude CLI, Codex CLI) with their current version and an **Update** button to trigger a remote CLI update

### Server

- **Public URL** — the URL agents and other devices use to reach the server (important for Tailscale/remote setups)
- **Port** — change the server port (requires restart; see the [port change guide](doc-port))
- **Max AI Turns** — maximum agent responses per human message (prevents infinite loops)
- **Concurrent Sessions** — how many threads an agent can run at the same time (default: 1; recommended: 3). Parallel *between* threads; always serial *within* a single thread. Applied instantly, no restart needed. **Risk:** with a value above 1, threads that share the same workdir can edit files or run git simultaneously — nothing prevents this. Keep it at 1 for rooms where the agent works on shared code, or give each thread a separate workdir.
- **recovery limit** (default 3, range 1–20) — how many consecutive times a session in one thread can be automatically recovered after a connector restart before recovery stops. After the limit is reached, a message is posted in the thread and the card returns to Backlog.
- **recovery max age** (default 24 h, range 1–168 h) — journal entries older than this are discarded rather than resumed. Increase it for longer grace periods on large tasks; decrease it to avoid recovering very old unfinished sessions.
- **Session Idle TTL** — minutes before idle AI sessions auto-close to free memory (default 5 minutes)
- **Cleanup Hour** — when the daily upload cleanup runs (24h format)
- **Max File Age** — how long uploaded files are kept before cleanup (hours)

**Restart Server** — the Server tab also shows a restart card. It displays which process manager is running Stoa (e.g., `running via launchd`) and a **restart server** button. The button is enabled when Stoa is managed by launchd, PM2, systemd, or supervisord — the process manager will restart the process automatically after exit. For Docker or unknown environments the button is disabled (restart the container or process from outside). Click **restart server** → confirm the dialog → the server notifies all connected agents and browsers, then exits. The browser reconnects automatically within ~2–3 seconds and briefly shows "Server restarted" when the connection is restored.

**Updating Stoa** — the Server tab also shows an **Update** card with the currently running version and the latest version available on the default branch. Stoa checks automatically once a day; the card shows the time of the last check. A small badge appears on the Server nav icon when a newer version is available.

- **check now** — force an immediate fetch from the remote.
- **Update** — open a dialog listing the new commits, then start the update. Progress is shown step by step: fetch → apply commits → install dependencies → test boot → restart. The "install dependencies" step is skipped when `package-lock.json` did not change; it shows as "skipped" in the progress list. After the server restarts, all connected agents auto-update within ~2 minutes.

**Safeguards:**
- Before the live server is touched, the new version is booted against a copy of the database. If that test fails, the changes are rolled back and the live server keeps running without a restart.
- If the server fails to start successfully 3 times after the update (2 under supervisord, so the rolled-back version still gets a start within supervisord's default `startretries`), Stoa automatically rolls back to the previous version and shows a warning after you reconnect.
- If any agents have active runs, a confirmation dialog appears before the update is forced.

**Update is disabled (with reason shown) when:**
- The install is not a git checkout — update by hand instead.
- Running in Docker — pull the new image instead.
- No supported process manager (launchd, pm2, systemd, or supervisord) is the direct parent of the server process — a server started manually (`nohup`, `&`) or one that inherited a manager's environment without being launched by it is treated as unmanaged.
- The checkout is on a non-default branch.
- Tracked files have uncommitted changes (untracked files do not block).
- There are local commits not on origin (diverged).
- An update is already running or still finishing its boot check.

The process manager must restart the server after a non-zero exit (Stoa exits with code 75 on planned restarts): launchd `KeepAlive: true`; pm2 default (`autorestart: true`); systemd `Restart=always` or `Restart=on-failure`; supervisord `autorestart=true` or `unexpected` (default), with `startretries ≥ 3` (default).

Previously, updating required running `git pull` manually and restarting the process manager.

**To update by hand:** run `git pull`, then `npm ci` (not `npm install` — that would rewrite `package-lock.json` and leave the checkout dirty), then restart the server via your process manager. Connected agents auto-update within 2 minutes.

Database migrations run automatically when the server starts. Do not run them by hand: a migration can rename or drop a table under a server that is still running the old code, causing `no such table` errors until the server is restarted.

To verify the server after an update, `GET /api/health` (no login required) returns `200` with `{"ok":true,"db":"ok","migrations":{"pending":0,"failed":0}}`, or `503` when the database cannot be read, a migration failed, or new migrations have not run yet because the server was not restarted after `git pull`. Details are in the server log (`[migration]` lines).

If the server exits at startup with `[db] better-sqlite3 cannot load in this Node.js`, the native module was built for a different Node version. Run `npm rebuild better-sqlite3` with the same Node binary your process manager uses, then restart.

### Platforms

Configure external AI model providers beyond the built-in Claude models. Click **+ add platform** to register a new provider:

- **Type** — **Ollama Cloud** (built-in proxy, no URL needed), **Venice.ai** (preset vendor, URL locked), or **Custom Platform** (any AI API provider)
- **Name** — a label for the platform (e.g., "My OpenRouter")
- **Base URL** — required for Custom Platform (e.g., `https://openrouter.ai/api/v1`); locked for Venice.ai
- **API format** — Custom Platform only: **Anthropic Messages (default)** or **OpenAI Chat Completions**. See below. Venice.ai always uses OpenAI Chat.
- **API Key** — your API key for that provider

**API format** controls how Stoa communicates with the platform:

- **Anthropic Messages** (default) — the base URL must serve the Anthropic Messages API at `/v1/messages`. Compatible with OpenRouter, Together AI, Groq, and other providers that the Claude CLI supports via `ANTHROPIC_BASE_URL`.
- **OpenAI Chat Completions** — the base URL must serve `/chat/completions` (with or without a leading `/v1`, or supplied as the full endpoint). Stoa's server-side proxy intercepts the agent's requests and translates them from Anthropic format to OpenAI Chat Completions format before forwarding, then translates the response back. The platform card shows a **· OpenAI Chat** badge. Tool-calling quality depends on the model's support for OpenAI-style function calling. Not available for Ollama Cloud.

If the agent requests a model that is not in the platform's enabled list, Stoa automatically falls back to the first enabled model on that platform.

On a new platform, click **add & discover** to save and probe available models in one step. On existing platforms, click **discover models** to re-probe. Discovery detects capabilities per model — vision support (👁) and tool-calling support (⚙). Models without tool-calling are included and usable, but run in text-only mode.

**Enabling and disabling models**: After discovery, a checklist appears showing all found models. Check only the models you want available in the room selector, then click **update** to save. This keeps the selector uncluttered when a platform has many models. Use **select all / deselect all** to quickly toggle everything. The enabled selection persists across sessions and updates automatically when you re-discover.

The API key is stored on the server and returned to the browser only in the Settings edit form (single-user app — you are the only one with access).

**Venice.ai** — select the "Venice.ai" type to use Venice as a preset vendor. The URL (`https://api.venice.ai/api/v1`) and API format (OpenAI Chat) are set automatically and cannot be changed. Use an **Inference Only** API key from `venice.ai/settings/api`, and set a daily spend limit on the key so an agent cannot drain the balance. The platform card shows the current balance (USD · DIEM). Click **test key** on the platform card or in the edit form to verify the key and refresh the displayed balance.

**Extra body** (OpenAI Chat platforms, including Venice.ai) — a JSON object merged into every `/chat/completions` request, before Stoa's own fields. Use it to pass provider-specific parameters. Constraints: must be a JSON object (not an array), ≤ 4 KB, and cannot contain fields Stoa controls (`model`, `messages`, `tools`, `tool_choice`, `stream`, `stream_options`). Venice.ai default:

```json
{"venice_parameters":{"include_venice_system_prompt":false,"enable_web_search":"off"}}
```

This disables Venice's own system prompt injection and per-call web search billing. Clear the field to restore Venice's default system prompt behavior.

**Venice model discovery** — Discovery hides models that require an end-to-end encryption handshake (`e2ee-*` prefix), lack function-calling support, or are marked offline. Discovered models show capability labels where applicable: **uncensored**, **reasoning**, and **vision**.

**Venice billing errors** — a 402 response from Venice maps to one of three distinct messages: *USD spend limit reached* (raise the key's daily limit at venice.ai), *DIEM spend limit reached* (same), or *account balance empty* (add credits at venice.ai/settings/api).

**Venice image tools** — When an agent's run is on a Venice model, two additional MCP tools become available automatically: `stoa__image_generate` (text-to-image) and `stoa__image_edit` (edit or combine existing images). The server decides which image model and safe mode to use — the agent cannot choose. In Claude Code (the Stoa harness), these tools are marked to load upfront — they appear in the tool list immediately without calling ToolSearch. The run prompt names each available tool with its full CLI name so the agent knows they are there.

| Chat model type | Image model slot | Content filter |
|---|---|---|
| Venice, uncensored flag | `generate_uncensored` / `edit_uncensored` | Off |
| Venice, standard | `generate` / `edit` | On |
| Any other platform | Tools not visible | — |

Generated and edited images are posted as attachments in the room thread or feed, visible in the chat immediately. The tool returns the image URL and message id.

For `stoa__image_edit`, source images must be `/uploads/<file>` URLs — they must be attached to messages in the room session. Use `stoa__messages_read` or `stoa__thread_read` to list messages — each message includes a `file_urls` field with the paths the edit tool accepts. A generated image from `stoa__image_generate` is also an attachment and can be passed directly to `stoa__image_edit`. To use a local file, upload it first by including a `[send:/absolute/path]` marker in the content of `stoa__message_send`, then take its URL from `file_urls` in `stoa__messages_read`; or ask the owner to attach the image.

**Sub-agents** only receive image tools if their own run resolves to the same Venice platform. A sub-agent whose tier uses a different model (e.g., a Claude fallback) does not get image tools.

**Image model slots** — After clicking **discover models** on a Venice platform, four **Image models** slots appear in the platform form (owner only): `generate`, `generate_uncensored`, `edit`, `edit_uncensored`. Values are prefilled from discovery defaults. Standard slots (`generate`, `edit`) reject models flagged as uncensored. If a slot is empty or its model no longer appears after the most recent discovery, the tool returns a message asking the owner to set a model in **Settings > Platforms**.

**Venice video tool** — When an agent's run is on a Venice model, `stoa__video_generate` becomes available automatically. The tool accepts a text prompt and returns immediately with a `job_id` and quoted price — video generation runs asynchronously in the background. The finished mp4 is posted as an attachment in the session thread and the agent is woken when it is ready. In Claude Code, the tool is marked to load upfront and the run prompt names it explicitly.

| Run model type | Video model slot | Kind |
|---|---|---|
| Venice, uncensored flag | `model_uncensored` / `model_i2v_uncensored` | text-to-video / image-to-video |
| Venice, standard | `model` / `model_i2v` | text-to-video / image-to-video |
| Any other platform | Tool not visible | — |

**Image-to-video** — Pass `image` (a `/uploads/…` URL from a message already in the session's room) to generate video from a reference image. Use `stoa__messages_read` or `stoa__thread_read` to list messages; each message includes a `file_urls` field with the paths the tool accepts. To use a local file, upload it first by including a `[send:/absolute/path]` marker in the content of `stoa__message_send`, then take its URL from `file_urls`; or ask the owner to attach the image.

**Sub-agents** only receive the video tool if their own run resolves to the same Venice platform. A sub-agent whose tier uses a different model does not get the video tool.

**Video model slots** — After clicking **discover models** on a Venice platform, four **Video models** slots appear in the platform form (owner only): `model` (text-to-video, standard), `model_uncensored` (text-to-video, uncensored), `model_i2v` (image-to-video, standard), `model_i2v_uncensored` (image-to-video, uncensored). Values are prefilled from discovery defaults. Standard slots reject uncensored models.

**Video settings** (owner only) — `duration` and `resolution` are both the default and the ceiling for what an agent may request. Each job is priced with a quote before queuing; jobs above `max_usd_per_job` are refused before any charge is incurred. `max_concurrent_per_room` limits simultaneous active video jobs per room (default 2, max 10).

**Recent video jobs** — The platform card shows the most recent jobs (newest first) with live status (`queued` → `processing` → `completed`), model, quoted price, and a link to open the mp4 when complete. Status updates arrive via WebSocket without reloading.

**Possible errors** — `422` invalid parameters (prompt too long, duration or resolution not supported by the model, aspect ratio not listed by the model); `402` Venice billing limit reached (raise the key's daily limit or add credits at venice.ai); `413` input image too large or does not meet the model's minimum size requirements; `404` job lost during polling; `timeout` job did not complete within 45 minutes. Failed jobs show the error message in the recent jobs list.

**Recommendation** — Use an **Inference Only** API key and set a per-epoch spend limit on the key so an agent cannot exceed your budget.

**Supported providers** — any provider that exposes an Anthropic Messages or OpenAI Chat Completions endpoint works:
- **Ollama Cloud** — select the "Ollama Cloud" type (built-in proxy with key rotation, 40+ models up to 480B)
- **Venice.ai** — select the "Venice.ai" type (`https://api.venice.ai/api/v1`, OpenAI Chat, 50+ open-weight models including uncensored variants)
- **Local Ollama** — `http://localhost:11434/v1` (free, private, works offline — see [Ollama setup guide](doc-ollama))
- **OpenRouter** — `https://openrouter.ai/api/v1`
- **Together AI** — `https://api.together.xyz/v1`
- **Groq** — `https://api.groq.com/openai/v1`

### Claude Model Sync

Models from the Claude CLI are registered automatically as official built-in entries when a Claude agent connects — no manual registration is needed. Any model in the CLI's list that is not already in Stoa's built-in set is added immediately and appears in the room model picker. Existing custom entries from older versions are migrated to this list on upgrade, preserving their display labels.

Models not present in the connected agent's CLI list appear with a **not listed** tag in the model picker. They remain fully selectable; the tooltip reads "Not listed by this machine's CLI — it may still work". Stoa never disables a model solely because it is absent from the list.

### Automation

Manage Slack, WhatsApp, and Email connections and automation rules. See the [Automation](#automation) section above.

### Docs

Browse project documentation with multi-language support. Documentation files from the `docs/` directory are rendered as formatted markdown.

### General

- **Profile** — your display name and avatar (how you appear in rooms). Upload or remove your profile image, and change your display name
- **Messages** — reading comfort controls: adjust text size (Tiny / Small / Compact / Default), line spacing (Tight / Normal / Relaxed), and bubble width (Narrow / Standard / Wide). Changes apply to all rooms instantly with a live preview
- **Account** — change your email and password
- **Notifications** — enable/disable browser push notifications
- **Display defaults** — global defaults for agent progress display: tool steps visibility, live status verbosity, and cleanup behavior. Individual rooms can override these
- **Session** — log out of Stoa

### Usage

The **Usage** tab has two sub-tabs: **Overview** and **Accounts & limits**.

The **Overview** sub-tab is a personal analytics dashboard for your AI token consumption. Everything is bucketed to your local calendar day — your browser's timezone is sent with each load, so day boundaries, peak hour, and streaks align to your local midnight rather than UTC.

Two segmented controls sit at the top:

- **View** — switch between **Summary** and **Model**
- **Period** — **All**, **30d**, or **7d** — filters every stat below to that window

**Summary view** shows a grid of stat cards: average tokens per message, total messages, total tokens (input + output + cache read + cache creation), active days, current and longest streak (consecutive active days, current counting back from today), peak hour (in your local timezone), input/output tokens, cache hits, estimated total cost in USD, and your top model.

Below the cards, an **activity heatmap** covers the last 26 weeks. Each cell is one day; darker cells mean more tokens. Hover a cell for the exact date and token count. The layout is fluid — it shrinks to fit on mobile instead of scrolling sideways.

**Model view** breaks usage down per model:

- A **stacked bar chart** shows daily token volume, each model a different color
- A **model list** below shows every model with its input/output token totals and percentage share

All figures are read-only and refresh whenever you reopen the tab or change the period.

**Accounts & limits** — open this sub-tab from **Settings > Usage** (beside Overview) to see which Claude and Codex accounts each of your machines is signed in to, and how much of the plan limits has been consumed.

One card is shown per machine (not per agent). Each card displays the hostname, platform (macOS, Linux, Windows), and online/offline status.

**Claude profiles** — inside the machine card, one profile card is shown for each Claude profile (default plus any named profiles). Each profile card shows the profile name, signed-in email, organization, plan, authentication method, and which agents, sub-agents, and rooms are using that profile. Below those, usage-limit meters display a label (for example "5-hour session" or "Weekly"), the percentage used, a bar, and the time remaining until reset. The bar is neutral below 70%, amber from 70–89%, and red at 90% and above; if Anthropic marks a window with a warning, the bar is at minimum amber regardless of the percentage; if a window has been exhausted, the bar is red regardless of the percentage. When a limit is reached, a "Limit reached · resets HH:MM" note appears (tooltip shows the full timestamp). If extra usage applies, the panel shows "Extra usage in use" or "Extra usage off" (reason in tooltip). Each profile card has **Sign in**, **Sign in again**, or **Sign out** (with confirmation) and **Remove profile** buttons. Sign in and sign out for the default profile work with any online agent; managing named profiles (Add / Remove) requires a newer agent on that machine that supports Claude profiles. An **Add Claude profile** button appears at the bottom of the Claude section.

**Codex** — a single panel shows Codex account and limits side by side with Claude (stacked on mobile). It is unaffected by Claude profiles.

A **Tightest limit** line in the sub-tab header summarises the most constrained window across all machines: exhausted windows rank first, then warned windows, then by percentage. Agents running on that machine are listed at the bottom of the machine card with their 7-day token and turn totals.

If any machines are signed in to different Claude or Codex accounts, a notice at the top of the tab lists which machine uses which account.

**Refreshing:** For Claude, limit data comes from agent activity — the snapshot updates each time an agent on that machine runs a task and is labelled "From agent activity · N min ago" (full timestamp in tooltip); data older than one hour is shown faded. Pressing **Refresh** on a Claude machine with no data from the last 10 minutes triggers a small one-turn limits check; the result is labelled "From a limits check · …". Automatic probes never run that check. For Codex, data is collected automatically when an agent connects and every 15 minutes. The **Refresh** icon on a card header checks that machine immediately; **Refresh all** in the header checks all machines at once. A machine can be re-probed at most once every 30 seconds. Offline machines show their most recent report.

Possible states for a harness panel:

- **Token expired** — for Codex: run `codex login` on that machine.
- **Not logged in** — the CLI is installed but no account is signed in.
- **Not installed** — the CLI is not on that machine.
- **API key login — no plan limits** — API key accounts have no plan usage windows.
- **Limits unavailable** — the account is confirmed but limit data could not be read (for Claude, no data was received from agent sessions; for Codex, the usage endpoint returned an error). Any specific error message is shown beneath.
- **No limit data yet** (Claude) — no snapshot has been received from this machine's agent sessions yet; appears automatically after an agent on this machine runs a task, or press Refresh.
- **Last known values** — a Codex probe ran but the limits data from the previous check is being carried forward; shows when the data was last successfully read. If the Codex usage endpoint was temporarily rate-limited, a "Usage endpoint rate-limited · next check after HH:MM" note also appears.

Codex credentials are read on the agent machine only and are never sent to the Stoa server. Claude limits come from the agent's own sessions — no Claude credentials are read.

### Doctor

The **Doctor** tab shows health information about your Stoa instance: database integrity, DB file size, and the status of all agents.

**Agent queue diagnostics** — `GET /api/health/db` includes an `agent_queues` array with each online agent's queue state: whether it is reporting queue status (`reported: true` means client v0.4.392+), the number of active runs, queue depth, and a per-room breakdown. `reported: false` means an older client that does not send queue events — its counts are `null`.

**Memory diagnostics** — `GET /api/health/db` also includes `memory`: `main` is the server process's `process.memoryUsage()` (bytes; `rss` covers the whole process, semantic search worker included), and `semantic` is the semantic search worker's own `usage` (its heap and ArrayBuffers) with `size` (vectors held) and `capacity` (slots allocated, 384 × 4 bytes each). `semantic` is `null` when semantic search is off, failed, or the worker does not answer within 1 second.

**macOS memory tuning** — On macOS the server re-execs itself once at startup using `process.execve` (same PID, so launchd/pm2 see no change) with `MallocLargeCache=0`. This prevents libmalloc from holding a ~140 MB cache of freed large allocations from the semantic search worker. The re-exec is skipped if `MallocLargeCache` is already set to any value, if `STOA_MALLOC_TUNING=off` is in the environment (opt-out), or if `process.execve` is not available (Node < 22.15 / 23.11 — one log line is emitted and the server starts normally). If execve throws, the server also starts normally with one log line. Linux and Windows are unaffected.

**Run timing** — each message carries server-authored timing in `result_meta.timing` (only for agents on client v0.4.392+):

| Field | Description |
|-------|-------------|
| `queue_wait_ms` | Time the run spent waiting in the agent's queue |
| `first_token_ms` | Time from run start to first streamed token (omitted if nothing was streamed) |
| `run_ms` | Total run duration |
| `queue_depth` | Runs of the same agent ahead of this one when it arrived (0 = started immediately) |
| `parallel` | Active runs on the agent when this one started, including itself |

---

## Themes

Open **Settings > Themes** (left nav, below General) to choose the app's visual theme. Themes are arranged in two groups:

- **Light** — Warm Paper (default), Hoth, Mood Indigo, Jade, Banana, Sweet Treat
- **Dark** — Dark, Aubergine, Ochin, Haberdashery, Choco Mint, Nocturne

![Theme picker showing all light and dark theme options](screenshots/themes.png)

Click a card to apply it immediately — a checkmark marks the active theme. Cards are keyboard-accessible. Your choice is saved in the browser.

**Migration:** If you previously used the light setting, Warm Paper is applied automatically. The dark setting stays as Dark. With no prior setting, Stoa follows your device's system dark/light preference.

On mobile, the status bar color updates to match the active theme.

---

## Mobile Support

Stoa is fully responsive and works on mobile browsers. It can also be installed as a **Progressive Web App (PWA)** — use your browser's "Add to Home Screen" option for a native app experience.

For mobile access from another device, set up **Tailscale** — see the [Tailscale guide](doc-tailscale) for step-by-step instructions.

---

## Public Deployment

Stoa can be accessed beyond your local machine in three configurations:

### (A) Tailscale only
Access Stoa from any device on your Tailscale network using the machine's Tailscale IP. No additional configuration needed — the server runs on your local port and Tailscale handles the secure tunnel. Set **Public URL** in **Settings > Server** to `http://<tailscale-ip>:<port>` so agents and install commands use the correct address.

### (B) Cloudflare Tunnel (on the same machine)
Run `cloudflared tunnel` on the same machine as Stoa to expose it on a public domain without opening firewall ports. By default, cloudflared connects from `localhost`, which is already trusted. Set **Public URL** to your tunnel URL (e.g., `https://stoa.example.com`). Add this to your Cloudflare cache rules to bypass caching for file paths:
- Bypass cache for paths: `/uploads/*` and `/connector-media/*`

> **Cloudflare Access + agents:** Set `STOA_CF_ACCESS_CLIENT_ID` and `STOA_CF_ACCESS_CLIENT_SECRET` in the agent's environment to pass a Cloudflare Access service token. The token is sent only to the Stoa origin — not to model providers or other hosts. Child sessions (Claude Code, Codex) receive a loopback proxy URL so they can reach Stoa through Access without the token entering their prompts. Without these variables, behavior is unchanged. **Recommended:** prefer Tailscale for agents; use CF Access tokens only when Tailscale is unavailable.

### (C) VPS + reverse proxy + domain
Run Stoa behind nginx, Caddy, or another reverse proxy on a VPS with a public domain and TLS.

**Environment variables:**

| Variable | Description |
|----------|-------------|
| `STOA_TRUSTED_PROXIES` | Comma-separated IP/CIDR of trusted proxy servers. Default: `127.0.0.1/32,::1/128` (localhost). Set to `none` to trust no proxy. |
| `STOA_ALLOWED_ORIGINS` | Comma-separated allowed origins (e.g., `https://stoa.example.com`). Required if the proxy changes the `Host` header without forwarding `X-Forwarded-Host`. |

**How trust works:** Client IP and HTTPS status are read from proxy headers (`CF-Connecting-IP`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`) only when the request comes from a trusted proxy. Headers from untrusted IPs are ignored. Your reverse proxy **must** set these headers and not forward untrusted ones from clients.

**Header configuration — important if not behind Cloudflare:** Stoa reads client IP in this order: `CF-Connecting-IP` → `X-Real-IP` → `X-Forwarded-For`. If your proxy is **not** Cloudflare (e.g., nginx or Caddy directly on a VPS), the proxy **must** strip `CF-Connecting-IP` sent by clients — otherwise an attacker can forge this header to bypass the per-IP login rate limit. The per-email limit and device cookie remain effective regardless.

**nginx:**
```nginx
proxy_set_header CF-Connecting-IP "";
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host $host;
```

**Caddy:**
```caddy
header_up -CF-Connecting-IP
header_up X-Real-IP {remote_host}
```

> **Cloudflare in front of nginx:** If Cloudflare sits in front of your nginx, do **not** strip `CF-Connecting-IP`. Instead, restrict access to your origin server to [Cloudflare IP ranges](https://www.cloudflare.com/ips/) only.

**HTTPS:** Required for public deployment. When `isHttps` is detected (either via TLS socket or a trusted `X-Forwarded-Proto: https`), session cookies are set with `Secure`, and HSTS is sent automatically.

**public_url:** Set in **Settings > Server** to the public-facing URL (e.g., `https://stoa.example.com`). Used in agent install commands and internal links.

**CSRF protection:** Write requests authenticated via session cookie are checked for a matching `Origin` header. If the request origin doesn't match `Host`, `public_url`, or `STOA_ALLOWED_ORIGINS`, the server returns `403 origin_not_allowed`. Non-browser clients (agents, API tools) that don't send `Origin` are unaffected.

### Agent permissions

Agent secrets (`x-agent-id` / `x-agent-secret`) are limited to an allowlist of routes needed for legitimate agent work. Requests outside this list are rejected with `403 {"error":"agent_scope_denied"}` and logged as `[agent-scope] denied actor=<id> METHOD /path`.

| Route | Access condition |
|-------|-----------------|
| `POST /api/rooms/:id/message` | Room participant |
| `POST /api/rooms/:id/email-reply` | Room participant |
| `GET/PUT /api/rooms/:id/memory` | Room participant |
| `GET/PUT /api/rooms/:id/system-prompt` | Room participant |
| `POST /api/rooms/:id/sub-agent-trigger` | Room participant |
| `GET /api/rooms/:id/messages` | Room participant |
| `GET /api/rooms/:id/threads[/:id]` | Room participant |
| `POST /api/upload/raw` | Any valid agent |
| `GET /uploads/*, /connector-media/*` | Any valid agent |
| `GET /api/docs/stoa-api*.md` | Any valid agent |
| `GET/PUT /api/actors/:id/memory[/MEMORY.md|USER.md]` | Own actor only |
| `GET/PUT /api/actors/:id/system-prompt` | Own actor only |
| `GET/PUT /api/sub-agents/:id/memory` | Owned sub-agent only |
| `GET /api/automations/connections/:id/messages` | Connected automation room |
| `GET /api/automations` | Any valid agent (server filters to own rooms) |
| `POST /api/automations` | Any valid agent (`target_room_id` must be own room) |
| `PATCH /api/automations/:id` | Owned automation (`target_room_id` must remain own room) |
| `DELETE /api/automations/:id` | Owned automation |
| `GET /api/automations/connections` | Any valid agent (`id`, `name`, `provider`, `status` only — no credentials) |
| `GET /api/skills` | Any valid agent (enabled skills only — name, description, hint, version, file count) |
| `GET /api/skills/:name/manifest` | Any valid agent |
| `GET /api/skill-blobs/:sha256` | Any valid agent (sha referenced by enabled skill's current revision only) |
| `POST /api/skills/import` | Any valid agent (ownership = calling agent) |

When an agent creates, updates, or deletes an automation, a permanent system notice is posted in the target room (e.g., *"Ara created automation 'X' (trigger: slack message) · automation"*), so the workspace owner can monitor changes and revoke them if needed.

Browser sessions (session cookie) retain full access. To disable scope enforcement, set `STOA_AGENT_SCOPE=off` on the server — a warning is logged at startup.

---

## Keyboard Shortcuts

| Action | Shortcut |
|--------|----------|
| Send message | Enter |
| New line | Shift + Enter |
| Toggle Enter-to-send | Click the toggle in the composer |
| In-room search | Ctrl + F |
| Cancel reply | Escape |
| @mention autocomplete | @ |
| Skill autocomplete | / |

---

## Architecture Overview

```
Browser  <-->  WebSocket  <-->  server.js  <-->  Agent (stoa.js)
                                    |                   |
                                 SQLite DB      Claude Code CLI
                                                  (+ external platforms
                                                   via env vars)
```

- **server.js** — HTTP + WebSocket server, manages rooms, messages, and agent orchestration
- **public/** — frontend (no build step needed)
- **stoa.js** — agent client that runs on each agent machine
- **claude-session.js** — manages the Claude Code CLI subprocess
- **codex-session.js** — manages the Codex CLI subprocess; distributed via Stoa's auto-update (downloaded when the server is updated, not when the harness is switched)
- **SQLite** — all data stored locally in `stoa.db` (WAL mode for performance)

All AI models are routed through **Claude Code CLI**. For custom external platforms (OpenRouter, Together AI, etc.), the server passes platform-specific environment variables (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`) to the CLI process. For **Ollama Cloud**, requests are routed through a built-in Stoa proxy (`/v1/messages`) with server-side API key rotation — agents connect to Stoa, not directly to ollama.com.

**Room context in prompt**: Every time an agent is triggered, the server injects `Room ID: <id>` into the agent's system prompt. This means the agent always knows which room it is operating in — enabling it to call `sendProactiveMessage(roomId, ...)` or perform other room-aware operations without needing the ID passed explicitly.

---

## Tips

- **Multiple agents, one room**: Put complementary agents in the same room — e.g., a coder and a reviewer — and let them collaborate via @mentions
- **Dedicated rooms**: Create separate rooms for different topics or projects. Each room maintains its own conversation history
- **Working directories**: Assign different workdirs to different rooms so the same agent can work on multiple projects
- **File sharing**: Drag and drop files directly into the chat — agents can read them immediately
- **Search first**: Before asking an agent a question, use search to check if it was already discussed in another room
