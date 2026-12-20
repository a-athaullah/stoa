'use strict';

// Slack automation runner: matches an incoming Slack event against the enabled
// automations and fires the ones that match. Shared by the top-level path (new
// message / reaction / edit) and the watched-thread path (a reply in a Slack
// thread that one or more Stoa threads already watch through watch_reply).
//
// Dependencies are injected so the routing decisions are testable without a
// live Slack connection: { db, handleHumanMessage, setBroadcastReason,
// resolveNames(event, ctx) -> { slackUser, slackChannel }, log }.

const { evaluateConditions, replyMatchesAnyAutomation } = require('./evaluate-conditions');
const { normalizeSlackCodeFences } = require('./slack-fences');
const { watchReplyAutomation } = require('./automation-identity');

function nowTag() {
  return new Date().toISOString().replace('T', ' ').replace('Z', ' UTC');
}

function extractSlackFullText(event) {
  const parts = [];
  if (event.text) parts.push(event.text);
  for (const att of (event.attachments || [])) {
    if (att.pretext) parts.push(att.pretext);
    if (att.text) parts.push(att.text);
    if (att.fallback && !att.text) parts.push(att.fallback);
    for (const block of (att.blocks || [])) {
      if (block.text?.text) parts.push(block.text.text);
      for (const el of (block.elements || [])) {
        if (el.text?.text) parts.push(el.text.text);
        for (const subEl of (el.elements || [])) {
          if (subEl.text) parts.push(subEl.text);
        }
      }
    }
  }
  for (const block of (event.blocks || [])) {
    if (block.text?.text) parts.push(block.text.text);
    for (const el of (block.elements || [])) {
      if (el.text?.text) parts.push(el.text.text);
    }
  }
  return parts.join('\n');
}

// Stoa threads watching a Slack thread: one per room, the oldest message in
// that room carrying the thread ts. A Slack thread can be watched by several
// rooms (one automation per room); a reply is delivered to each of them, and
// within a room always to the same Stoa thread.
function findWatchingThreads(db, slackThreadTs) {
  if (!slackThreadTs) return [];
  return db.prepare(
    `SELECT m.id, m.room_id, m.thread_id, m.automation_id, m.automation_name, m.automation_provider
       FROM messages m
      WHERE m.id IN (SELECT MIN(id) FROM messages WHERE slack_thread_ts = ? GROUP BY room_id)
      ORDER BY m.id`
  ).all(slackThreadTs);
}

function parseConditions(auto, log) {
  let conditions;
  try { conditions = JSON.parse(auto.trigger_conditions || '[]'); } catch {
    log(`[automation] id=${auto.id} has invalid trigger_conditions JSON, skipping`, 'error');
    return null;
  }
  if (!Array.isArray(conditions)) {
    log(`[automation] id=${auto.id} trigger_conditions is not an array, skipping`, 'error');
    return null;
  }
  return conditions;
}

// Event-level variables, resolved once per event (no N+1 Slack API calls).
function slackEventContext(event, { isReaction, workspace }) {
  const text = isReaction ? (event.reaction || '') : (event.text || '');
  const userId = event.user || '';
  const channelId = isReaction ? (event.item?.channel || '') : (event.channel || '');
  const tsForLink = isReaction ? (event.item?.ts || '') : (event.ts || '');
  const messageLink = tsForLink
    ? `https://${workspace}.slack.com/archives/${channelId}/p${tsForLink.replace('.', '')}`
    : '';
  const fullText = isReaction ? '' : extractSlackFullText(event);
  return {
    userId,
    channelId,
    messageLink,
    extractedUrl: (text.match(/https?:\/\/[^\s]+/) || [])[0] || '',
    botId: event.bot_id || '',
    fieldValues: { message_text: text, slack_full_text: fullText, slack_bot_id: event.bot_id || '', slack_user: userId, slack_channel: channelId, reaction: text },
    // Conditions match the raw Slack text; only the prompt copy is fence-normalized.
    promptText: normalizeSlackCodeFences(text),
    promptFullText: normalizeSlackCodeFences(fullText),
  };
}

function renderSlackPrompt(template, vars) {
  return template
    .replace(/\{\{slack_message_text\}\}/g, () => vars.promptText)
    .replace(/\{\{slack_message_link\}\}/g, () => vars.messageLink)
    .replace(/\{\{slack_thread_ts\}\}/g, () => vars.threadTs)
    .replace(/\{\{slack_user\}\}/g, () => vars.slackUser)
    .replace(/\{\{slack_channel\}\}/g, () => vars.slackChannel)
    .replace(/\{\{extracted_url\}\}/g, () => vars.extractedUrl)
    .replace(/\{\{slack_full_text\}\}/g, () => vars.promptFullText)
    .replace(/\{\{slack_bot_id\}\}/g, () => vars.botId);
}

// Per-process registry of the Stoa thread each (room, Slack thread) got from an
// automation fire. withRoot(key, fn) runs fn(knownRootId) one at a time per key
// and remembers the root id fn returns, so fires for the same room and Slack
// event that overlap (message + app_mention of one Slack message, each with its
// own automations) continue one Stoa thread instead of each starting a root:
// the lookup and the insert of the root are no longer a check-then-insert race.
// Entries expire ttlMs after their last use; a busy entry is never dropped.
function createSlackRoomThreads({ ttlMs = 120_000, maxEntries = 500 } = {}) {
  const entries = new Map(); // key -> { tail, rootId, exp, busy }
  return {
    withRoot(key, fn, now = Date.now()) {
      let e = entries.get(key);
      if (!e || (e.exp < now && e.busy === 0)) {
        e = { tail: Promise.resolve(), rootId: null, exp: 0, busy: 0 };
        entries.set(key, e);
      }
      e.busy++;
      e.exp = now + ttlMs;
      const run = e.tail.then(() => fn(e.rootId));
      e.tail = run.then(id => { if (id && !e.rootId) e.rootId = id; }, () => {})
        .finally(() => { e.busy--; e.exp = Date.now() + ttlMs; });
      if (entries.size > maxEntries) {
        for (const [k, x] of entries) { if (x.exp < now && x.busy === 0) entries.delete(k); }
      }
      return run;
    },
    size: () => entries.size,
  };
}

const defaultRoomThreads = createSlackRoomThreads();

// Merges the prompts of automations that fire into one room for one event:
// identical prompts appear once, different ones are joined in firing order.
function mergeSlackPrompts(prompts) {
  return [...new Set(prompts)].join('\n\n---\n\n');
}

// Posts one message for every automation in `autos` (all target the same room
// and fired for the same Slack event) into that room, so the room gets one
// Stoa thread and its agent runs once. A Slack thread already watched in that
// room, or already started there by an overlapping fire of this event,
// continues in that Stoa thread; otherwise a new thread starts and, when any of
// the automations has watch_reply on, is registered as the room's watcher.
async function fireSlackAutomationGroup(deps, autos, prompt, { slackTs, slackThreadTs, channel }) {
  const { db, handleHumanMessage } = deps;
  const roomId = autos[0].target_room_id;
  const watchTs = slackThreadTs || slackTs;
  const watch = autos.some(a => a.watch_reply);
  const identity = {
    id: autos[0].id,
    name: [...new Set(autos.map(a => a.name))].join(' + '),
    provider: 'slack',
  };
  const post = async (knownRootId) => {
    let threadId = null;
    if (slackThreadTs) {
      const existingRoot = db.prepare(
        'SELECT id, thread_id FROM messages WHERE slack_thread_ts = ? AND room_id = ? ORDER BY id LIMIT 1'
      ).get(slackThreadTs, roomId);
      if (existingRoot) threadId = existingRoot.thread_id || existingRoot.id;
    }
    if (!threadId && knownRootId) threadId = knownRootId;
    const msgId = await handleHumanMessage(roomId, prompt, null, null, null, null, threadId, identity);
    const bump = db.prepare("UPDATE automations SET run_count=run_count+1, last_run_at=datetime('now') WHERE id=?");
    for (const a of autos) bump.run(a.id);
    const rootId = threadId || msgId || null;
    if (watch && rootId && watchTs) {
      db.prepare('UPDATE messages SET slack_thread_ts = ? WHERE id = ? AND slack_thread_ts IS NULL').run(watchTs, rootId);
    }
    return rootId;
  };
  if (!watchTs) return post(null);
  const roomThreads = deps.roomThreads || defaultRoomThreads;
  return roomThreads.withRoot(`${roomId}|${channel || ''}|${watchTs}`, post);
}

// Matches the event against `automations` and fires every match whose target
// room is not in `excludeRoomIds`. Resolves once all fired automations have
// posted; returns the ids of the automations that fired.
async function runSlackAutomations(deps, { automations, event, eventType, isEdit = false, previousMessage = null, workspace = '', excludeRoomIds = null, viaThreadIds = null }) {
  const log = deps.log || ((line, level) => (level === 'error' ? console.error : console.log)(line));
  const isReaction = eventType === 'reaction_added';
  const ctx = slackEventContext(event, { isReaction, workspace });
  const via = viaThreadIds && viaThreadIds.length ? ` (via watched thread ${viaThreadIds.join(',')})` : '';

  const toFire = [];
  for (const auto of automations) {
    const conditions = parseConditions(auto, log);
    if (!conditions) continue;

    const { matched, failedIndex } = evaluateConditions(conditions, ctx.fieldValues);
    if (!matched) {
      log(`[${nowTag()}] [automation:${auto.name}] skipped - reason=condition_failed[${failedIndex}] slack_ts=${event.ts || '-'}${isEdit ? ' is_edit=true' : ''}`);
      continue;
    }

    // Anti-double-trigger: only fire from edit when conditions transition false→true
    if (isEdit && previousMessage) {
      const prevText = previousMessage.text || '';
      const prevFieldValues = { message_text: prevText, slack_full_text: extractSlackFullText(previousMessage), slack_bot_id: previousMessage.bot_id || '', slack_user: previousMessage.user || '', slack_channel: ctx.channelId, reaction: prevText };
      if (evaluateConditions(conditions, prevFieldValues).matched) {
        log(`[${nowTag()}] [automation:${auto.name}] skipped - reason=edit_already_matched slack_ts=${event.ts || '-'}`);
        continue;
      }
    }

    // The room already watches this Slack thread and receives the reply
    // through watch_reply; firing again there would post it twice.
    if (excludeRoomIds && excludeRoomIds.has(auto.target_room_id)) {
      log(`[${nowTag()}] [automation:${auto.name}] skipped - reason=room_already_watching room=${auto.target_room_id} slack_ts=${event.ts || '-'}`);
      continue;
    }

    log(`[${nowTag()}] [automation:${auto.name}] condition_matched - event=${eventType} channel=${ctx.channelId} slack_ts=${event.ts || event.event_ts || '-'}${isEdit ? ' (from edit)' : ''}${via}`);
    toFire.push(auto);
  }
  if (toFire.length === 0) return [];

  const { slackUser, slackChannel } = await deps.resolveNames(event, ctx);
  const slackTs = event.ts || '';
  const slackThreadTs = event.thread_ts || null;
  // One Stoa thread per room: automations of this event that target the same
  // room post one merged message there (task #57).
  const byRoom = new Map();
  for (const auto of toFire) {
    if (!byRoom.has(auto.target_room_id)) byRoom.set(auto.target_room_id, []);
    byRoom.get(auto.target_room_id).push(auto);
  }
  const runs = [...byRoom.values()].map(autos => {
    const roomId = autos[0].target_room_id;
    const prompts = autos.map(auto => {
      log(`[${nowTag()}] [automation:${auto.name}] triggered - room=${roomId}`);
      return renderSlackPrompt(auto.prompt_template || '', {
        ...ctx, slackUser, slackChannel, threadTs: event.thread_ts || event.ts || '',
      });
    });
    if (autos.length > 1) log(`[${nowTag()}] [automation] merged ${autos.length} automations (${autos.map(a => a.id).join(',')}) into one message - room=${roomId}`);
    return fireSlackAutomationGroup(deps, autos, mergeSlackPrompts(prompts), { slackTs, slackThreadTs, channel: ctx.channelId })
      .catch(e => log(`[automation] room ${roomId} trigger error: ${e.message}`, 'error'));
  });
  await Promise.all(runs);
  return toFire.map(a => a.id);
}

// A reply in a Slack thread that Stoa threads already watch:
//  1. deliver it to every watching Stoa thread (one per room), broadcasting it
//     there when it matches any `message` automation (unchanged behaviour).
//     Slack sends message + app_mention for one reply; only the first of the
//     two routes it (`route` false on the second);
//  2. fire the matching automations of this event type (`automations`) whose
//     target room does NOT watch the thread yet, exactly like a new message
//     (their run continues the thread on the next reply when watch_reply is on).
// `broadcastAutomations` defaults to `automations` (the `message` ones).
// Returns { routedRoomIds, firedAutomationIds }.
async function routeWatchedSlackReply(deps, { watchers, automations, broadcastAutomations = automations, event, eventType = 'message', senderName, workspace = '', route = true }) {
  const log = deps.log || ((line, level) => (level === 'error' ? console.error : console.log)(line));
  const replyText = `[New Reply on Thread]:\n${senderName} (${event.user}) - ${normalizeSlackCodeFences(event.text || '')}`;
  const replyFieldValues = { message_text: event.text || '', slack_full_text: extractSlackFullText(event), slack_bot_id: event.bot_id || '', slack_user: event.user || '', slack_channel: event.channel || '', reaction: '' };
  const matchesAny = route && replyMatchesAnyAutomation(broadcastAutomations, replyFieldValues);

  const watcherRoomIds = new Set(watchers.map(w => w.room_id));
  const routedRoomIds = new Set();
  for (const watched of (route ? watchers : [])) {
    const stoaThreadId = watched.thread_id || watched.id;
    try {
      const insertedId = await deps.handleHumanMessage(watched.room_id, replyText, null, null, null, null, stoaThreadId, watchReplyAutomation(watched));
      log(`[${nowTag()}] [watch_reply] routed slack thread reply to stoa thread ${stoaThreadId} in room ${watched.room_id}`);
      if (insertedId && matchesAny) {
        deps.setBroadcastReason(insertedId, 'automation_match', watched.room_id);
        log(`[${nowTag()}] [watch_reply] broadcast: automation_match for msg ${insertedId} in room ${watched.room_id}`);
      }
    } catch (e) {
      log(`[watch_reply] room ${watched.room_id} route error: ${e.message}`, 'error');
    }
    routedRoomIds.add(watched.room_id);
  }

  // Excluded even when a room's delivery failed: it is still a watcher, and a
  // fresh automation run there would fork a second thread for the same Slack thread.
  const firedAutomationIds = await runSlackAutomations(deps, {
    automations, event, eventType, workspace, excludeRoomIds: watcherRoomIds,
    viaThreadIds: watchers.map(w => w.thread_id || w.id),
  });
  return { routedRoomIds: [...routedRoomIds], firedAutomationIds };
}

// Per-process dedup for Slack deliveries (key -> expiresAt).
//  - claimEvent: Slack may redeliver an event; each (ts, channel, type) — or
//    (ts, channel, edit ts) for edits, (event_ts, item channel) for reactions —
//    is handled once, so one event never fires an automation twice.
//  - claimWatchRoute: message + app_mention of one reply share a ts; only the
//    first routes it into the watching Stoa threads.
function createSlackEventGate({ ttlMs = 120_000, maxEntries = 500 } = {}) {
  const seen = new Map();
  function claim(key, now) {
    if (seen.has(key)) return false;
    seen.set(key, now + ttlMs);
    if (seen.size > maxEntries) {
      for (const [k, exp] of seen) { if (exp < now) seen.delete(k); }
    }
    return true;
  }
  return {
    claimEvent(eventType, event, isEdit, now = Date.now()) {
      const key = eventType === 'reaction_added'
        ? `${event.event_ts}:${event.item?.channel}:${eventType}`
        : isEdit
          ? `${event.ts}:${event.channel}:edited:${event.edited?.ts || ''}`
          : `${event.ts}:${event.channel}:${eventType}`;
      return claim(key, now);
    },
    claimWatchRoute(event, now = Date.now()) {
      return claim(`watch:${event.ts}:${event.channel}`, now);
    },
  };
}

module.exports = {
  createSlackEventGate,
  createSlackRoomThreads,
  mergeSlackPrompts,
  extractSlackFullText,
  findWatchingThreads,
  renderSlackPrompt,
  runSlackAutomations,
  routeWatchedSlackReply,
};
