'use strict';
// One entry point for reading a connector's messages, dispatched by provider: Slack (lib/slack-history.js)
// or email (lib/email-history.js). Used by GET /api/automations/connections/:id/messages and the MCP
// tool stoa__connection_messages_read. A field of the other provider is refused (400) instead of being
// silently ignored, so an agent learns it is talking to the wrong kind of connector.

const SLACK_FIELDS = ['permalink', 'channel', 'ts', 'thread_ts'];
const EMAIL_FIELDS = ['folder', 'uid', 'from', 'subject', 'since', 'before', 'unread_only'];
const COMMON_FIELDS = ['mode', 'limit'];
const FIELDS = [...SLACK_FIELDS, ...EMAIL_FIELDS, ...COMMON_FIELDS];

const present = (v) => v !== undefined && v !== null && v !== '';

function createConnectionMessages({ getProvider, slackHistory, emailHistory }) {
  async function read(connId, input = {}) {
    const provider = getProvider(connId);
    if (!provider) return { status: 404, body: { error: 'Not found' } };
    const reader = provider === 'slack' ? slackHistory : provider === 'email' ? emailHistory : null;
    if (!reader) return { status: 400, body: { error: `connection ${connId} is a ${provider} connector; messages can be read from slack and email connectors only` } };
    const foreign = (provider === 'slack' ? EMAIL_FIELDS : SLACK_FIELDS).filter(f => present(input[f]));
    if (foreign.length) {
      return { status: 400, body: { error: `${foreign.join(', ')} ${foreign.length > 1 ? 'are' : 'is'} not used with ${provider === 'email' ? 'an' : 'a'} ${provider} connector (${provider} fields: ${(provider === 'slack' ? SLACK_FIELDS : EMAIL_FIELDS).concat(COMMON_FIELDS).join(', ')})` } };
    }
    const own = {};
    for (const f of (provider === 'slack' ? SLACK_FIELDS : EMAIL_FIELDS).concat(COMMON_FIELDS)) if (present(input[f])) own[f] = input[f];
    return reader.read(connId, own);
  }
  return { read };
}

module.exports = { createConnectionMessages, FIELDS, SLACK_FIELDS, EMAIL_FIELDS };
