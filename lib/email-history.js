'use strict';
// Read an email connector's mailbox over IMAP: list the latest messages, search them, or read one.
// Shared by GET /api/automations/connections/:id/messages (provider email) and the MCP tool
// stoa__connection_messages_read, so validation and error wording cannot drift between the two.
//
// Read only: the mailbox is opened with EXAMINE (readOnly) and bodies are fetched with BODY.PEEK, so
// \Seen and every other flag stay as they were; nothing is flagged, moved or deleted. Attachments are
// reported from BODYSTRUCTURE (name, mimetype, size), never downloaded. One IMAP session per
// connector at a time (Gmail caps simultaneous logins); a second call meanwhile answers 429.
// allowedSenders only filters what triggers automations; it does not narrow what may be read here.
// Errors returned or logged never carry the password, the IMAP host or the server's raw message.

const { resolvePublicMailHost, pinnedHost } = require('./mail-host-guard');

const MODES = ['list', 'search', 'message'];
const SEARCH_FIELDS = ['from', 'subject', 'since', 'before'];
const LIMIT_DEFAULT = 20;
const LIMIT_MAX = 200;
const FOLDER_MAX = 200;
const FIELD_MAX = 200;
const UID_MAX = 4294967295;
const TEXT_MAX = 50 * 1024;
const SOURCE_MAX = 2 * 1024 * 1024;   // raw message bytes fetched for one message read
const SUBJECT_MAX = 1000;
const ADDRESSES_MAX = 50;
const ATTACHMENTS_MAX = 100;
const TIMEOUT_MS = 20000;
const LOGOUT_MS = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CTRL_RE = /[\u0000-\u001f\u007f]/;

const present = (v) => v !== undefined && v !== null && v !== '';

function parseDay(v) {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : d;
}

function parseBool(v) {
  if (v === true || v === 'true' || v === '1') return true;
  if (v === false || v === 'false' || v === '0') return false;
  return null;
}

function defaultFolder(meta) {
  const f = typeof meta?.folder === 'string' ? meta.folder.trim() : '';
  return f && f.length <= FOLDER_MAX && !CTRL_RE.test(f) ? f : 'INBOX';
}

// Input → { mode, folder, uid, from, subject, since, before, unreadOnly, limit } or { error } (400).
function resolveQuery(input = {}, folderDefault = 'INBOX') {
  const { mode: rawMode, folder: rawFolder, uid: rawUid, unread_only: rawUnread, limit: rawLimit } = input;
  if (present(rawMode) && !MODES.includes(rawMode)) return { error: `mode must be one of ${MODES.join(', ')} for an email connector` };
  const mode = rawMode || 'list';
  const q = { mode, folder: folderDefault, uid: null, from: null, subject: null, since: null, before: null, unreadOnly: false, limit: LIMIT_DEFAULT };

  if (present(rawFolder)) {
    if (typeof rawFolder !== 'string' || rawFolder.length > FOLDER_MAX || CTRL_RE.test(rawFolder) || !rawFolder.trim()) return { error: `folder must be a mailbox name of at most ${FOLDER_MAX} characters` };
    q.folder = rawFolder.trim();
  }

  if (mode === 'message') {
    const n = typeof rawUid === 'string' && /^\d{1,10}$/.test(rawUid) ? Number(rawUid) : rawUid;
    if (!Number.isInteger(n) || n < 1 || n > UID_MAX) return { error: 'uid (a positive integer from mode list/search) is required for mode message' };
    q.uid = n;
  } else if (present(rawUid)) return { error: 'uid is only used with mode message' };

  for (const f of SEARCH_FIELDS) {
    if (!present(input[f])) continue;
    if (mode !== 'search') return { error: `${f} is only used with mode search` };
    if (f === 'since' || f === 'before') {
      const d = parseDay(input[f]);
      if (!d) return { error: `${f} must be a date YYYY-MM-DD` };
      q[f] = d;
    } else {
      if (typeof input[f] !== 'string' || input[f].length > FIELD_MAX || CTRL_RE.test(input[f]) || !input[f].trim()) return { error: `${f} must be text of at most ${FIELD_MAX} characters` };
      q[f] = input[f].trim();
    }
  }
  if (q.since && q.before && q.since >= q.before) return { error: 'since must be earlier than before' };

  if (present(rawUnread)) {
    const b = parseBool(rawUnread);
    if (b === null) return { error: 'unread_only must be true or false' };
    if (mode === 'message' && b) return { error: 'unread_only is not used with mode message' };
    q.unreadOnly = b;
  }

  if (present(rawLimit)) {
    if (mode === 'message') return { error: 'limit is not used with mode message' };
    const n = typeof rawLimit === 'string' && /^\d{1,4}$/.test(rawLimit) ? Number(rawLimit) : rawLimit;
    if (!Number.isInteger(n) || n < 1 || n > LIMIT_MAX) return { error: `limit must be an integer 1-${LIMIT_MAX}` };
    q.limit = n;
  }
  return q;
}

const clip = (s, max) => String(s ?? '').slice(0, max);
const formatAddress = (a) => {
  const addr = clip(a?.address, 320);
  const name = clip(a?.name, 200).replace(/[<>"]/g, '').trim();
  return name && addr ? `${name} <${addr}>` : (addr || name || null);
};
const addressList = (list) => (Array.isArray(list) ? list.slice(0, ADDRESSES_MAX).map(formatAddress).filter(Boolean) : []);
const isoDate = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null);
const unread = (flags) => !(flags && typeof flags.has === 'function' ? flags.has('\\Seen') : Array.isArray(flags) && flags.includes('\\Seen'));

// BODYSTRUCTURE → [{ filename, mimetype, size }]: leaf parts sent as attachment or carrying a file name.
function attachmentsOf(node, out = []) {
  if (!node || out.length >= ATTACHMENTS_MAX) return out;
  if (Array.isArray(node.childNodes) && node.childNodes.length) {
    for (const c of node.childNodes) attachmentsOf(c, out);
    return out;
  }
  const filename = node.dispositionParameters?.filename || node.parameters?.name || null;
  if (node.disposition === 'attachment' || filename) {
    out.push({ filename: filename ? clip(filename, 255) : null, mimetype: clip(node.type || 'application/octet-stream', 255), size: Number.isFinite(node.size) ? node.size : null });
  }
  return out;
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();
}

function summary(m) {
  const e = m.envelope || {};
  return {
    uid: m.uid,
    from: addressList(e.from)[0] || null,
    to: addressList(e.to),
    subject: clip(e.subject, SUBJECT_MAX),
    date: isoDate(e.date),
    unread: unread(m.flags),
    has_attachments: attachmentsOf(m.bodyStructure).length > 0,
  };
}

class ReadError extends Error {
  constructor(status, body) { super(body.error); this.status = status; this.body = body; }
}

const safeCode = (e) => (typeof e?.code === 'string' && /^[A-Za-z_]{1,40}$/.test(e.code) ? e.code : null);

function imapFailure(e) {
  if (e instanceof ReadError) return { status: e.status, body: e.body };
  if (e?.emailTimeout) return { status: 504, body: { error: `the IMAP server did not answer within ${Math.round(e.ms / 1000)}s; retry later`, code: 'email_timeout' } };
  if (e?.authenticationFailed) return { status: 409, body: { error: 'the IMAP server rejected the connector credentials; update them in Automations > Connections', code: 'email_auth_failed' } };
  const code = safeCode(e);
  return { status: 502, body: { error: `IMAP request failed${code ? ` (${code})` : ''}`, code: 'email_error' } };
}

function createEmailHistory({
  getConnectionRow,
  decryptPassword,
  resolveHost = resolvePublicMailHost,
  createClient = (opts) => { const { ImapFlow } = require('imapflow'); return new ImapFlow(opts); },
  parseMail = (src) => require('mailparser').simpleParser(src, { skipImageLinks: true }),
  timeoutMs = TIMEOUT_MS,
  log = console,
}) {
  const active = new Set();

  async function listMessages(client, q) {
    const criteria = {};
    if (q.from) criteria.from = q.from;
    if (q.subject) criteria.subject = q.subject;
    if (q.since) criteria.since = q.since;
    if (q.before) criteria.before = q.before;
    if (q.unreadOnly) criteria.seen = false;
    if (!Object.keys(criteria).length) criteria.all = true;
    const uids = ((await client.search(criteria, { uid: true })) || []).filter(Number.isInteger).sort((a, b) => b - a);
    const page = uids.slice(0, q.limit);
    const rows = [];
    if (page.length) {
      for await (const m of client.fetch(page.join(','), { uid: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })) rows.push(m);
    }
    rows.sort((a, b) => b.uid - a.uid);
    return { folder: q.folder, mode: q.mode, messages: rows.map(summary), has_more: uids.length > page.length };
  }

  async function readMessage(client, q) {
    const m = await client.fetchOne(String(q.uid), { uid: true, envelope: true, flags: true, bodyStructure: true, source: { maxLength: SOURCE_MAX } }, { uid: true });
    if (!m) throw new ReadError(404, { error: `no message with uid ${q.uid} in ${q.folder}`, code: 'email_message_not_found' });
    const source = Buffer.isBuffer(m.source) ? m.source : Buffer.from(String(m.source || ''));
    let text = '';
    try {
      const parsed = await parseMail(source);
      text = parsed?.text || stripHtml(parsed?.html);
    } catch { text = ''; }
    const e = m.envelope || {};
    return {
      uid: m.uid,
      folder: q.folder,
      from: addressList(e.from)[0] || null,
      to: addressList(e.to),
      cc: addressList(e.cc),
      subject: clip(e.subject, SUBJECT_MAX),
      date: isoDate(e.date),
      message_id: e.messageId ? clip(e.messageId, 998) : null,
      in_reply_to: e.inReplyTo ? clip(e.inReplyTo, 998) : null,
      unread: unread(m.flags),
      text: text.slice(0, TEXT_MAX),
      text_truncated: text.length > TEXT_MAX || source.length >= SOURCE_MAX,
      attachments: attachmentsOf(m.bodyStructure),
    };
  }

  async function session(client, q) {
    await client.connect();
    const boxes = (await client.list()) || [];
    const box = boxes.find(b => b.path === q.folder);
    const noSelect = box && box.flags && typeof box.flags.has === 'function' && box.flags.has('\\Noselect');
    if (!box || noSelect) throw new ReadError(400, { error: `folder ${JSON.stringify(q.folder)} does not exist in this mailbox`, code: 'email_folder_not_found' });
    const lock = await client.getMailboxLock(q.folder, { readOnly: true });
    try {
      return q.mode === 'message' ? await readMessage(client, q) : await listMessages(client, q);
    } finally {
      lock.release();
    }
  }

  function withTimeout(work, ms, onTimeout) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { onTimeout(); reject(Object.assign(new Error('timeout'), { emailTimeout: true, ms })); }, ms);
    });
    work.catch(() => {});
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }

  // input: { mode?, folder?, uid?, from?, subject?, since?, before?, unread_only?, limit? } → { status, body }
  async function read(connId, input) {
    const row = getConnectionRow(connId);
    if (!row) return { status: 404, body: { error: 'Not found' } };
    if (row.provider !== 'email') return { status: 400, body: { error: `connection ${connId} is a ${row.provider} connector; this reads email connectors only` } };
    let meta = {}; try { meta = JSON.parse(row.metadata || '{}') || {}; } catch { meta = {}; }
    const q = resolveQuery(input, defaultFolder(meta));
    if (q.error) return { status: 400, body: { error: q.error } };
    if (row.status !== 'connected') {
      return { status: 409, body: { error: `email connection ${connId} is not connected (status: ${row.status}); reconnect it in Automations > Connections`, code: 'not_connected' } };
    }
    let creds = {}; try { creds = JSON.parse(row.credentials || '{}') || {}; } catch { creds = {}; }
    let password = null;
    try { password = creds.password ? decryptPassword(creds.password) : null; } catch { password = null; }
    if (!creds.user || !password) return { status: 409, body: { error: 'the email connector credentials cannot be read; re-enter them in Automations > Connections', code: 'email_credentials_invalid' } };

    if (active.has(connId)) return { status: 429, body: { error: `another read of email connection ${connId} is still running; retry when it finishes`, code: 'email_busy' } };
    active.add(connId);
    let client = null;
    try {
      const target = await resolveHost(meta.host);
      if (target.error) return { status: 409, body: { error: `${target.error}; fix the host in Automations > Connections`, code: 'email_host_rejected' } };
      const port = Number.isInteger(Number(meta.port)) && Number(meta.port) > 0 && Number(meta.port) < 65536 ? Number(meta.port) : 993;
      client = createClient({
        ...pinnedHost(target), port, secure: meta.secure !== false,
        auth: { user: creds.user, pass: password },
        logger: false, emitLogs: false, disableAutoIdle: true,
        tls: { rejectUnauthorized: true },
        connectionTimeout: timeoutMs, greetingTimeout: timeoutMs, socketTimeout: timeoutMs,
      });
      const c = client;
      if (typeof c.on === 'function') c.on('error', () => {});
      const body = await withTimeout(session(c, q), timeoutMs, () => { try { c.close(); } catch { /* already closed */ } });
      return { status: 200, body: { connection_id: connId, ...body } };
    } catch (e) {
      const f = imapFailure(e);
      if (f.status >= 500 || f.body.code === 'email_auth_failed') log.error(`[email-history] conn=${connId} mode=${q.mode} failed: ${f.body.code}${safeCode(e) ? ` (${safeCode(e)})` : ''}`);
      return f;
    } finally {
      if (client) {
        const c = client;
        try {
          await withTimeout(Promise.resolve().then(() => c.logout()), LOGOUT_MS, () => { try { c.close(); } catch { /* already closed */ } });
        } catch { /* closed above */ }
      }
      active.delete(connId);
    }
  }

  return { read };
}

module.exports = { createEmailHistory, resolveQuery, attachmentsOf, stripHtml, MODES, TEXT_MAX, SOURCE_MAX };
