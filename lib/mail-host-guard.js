'use strict';
// SSRF guard for user-supplied mail hosts (IMAP connectors, test-email, email inbox reads): the host
// must resolve, and only to public addresses. Callers connect to the returned address (pinned, with
// the host name kept as TLS servername) so a second DNS answer cannot swap in a private IP.

const net = require('net');
const dns = require('dns');

const HOST_MAX = 253;
const HOST_RE = /^[A-Za-z0-9.\-:[\]]+$/;

const BLOCKED = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) BLOCKED.addSubnet(a, p, 'ipv6');

function isPrivateAddress(ip) {
  let a = String(ip || '').trim();
  const mapped = a.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) a = mapped[1];
  const family = net.isIP(a);
  if (!family) return true;
  return BLOCKED.check(a, family === 4 ? 'ipv4' : 'ipv6');
}

// Cheap check without DNS for save-time validation: localhost names and private IP literals.
function isPrivateHostLiteral(rawHost) {
  const host = String(rawHost || '').trim().replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return net.isIP(host) ? isPrivateAddress(host) : false;
}

// host → { address, host } or { error } (a message safe to return to the caller).
async function resolvePublicMailHost(rawHost, { lookup = dns.promises.lookup } = {}) {
  const host = typeof rawHost === 'string' ? rawHost.trim().replace(/^\[(.*)\]$/, '$1') : '';
  if (!host || host.length > HOST_MAX || !HOST_RE.test(host)) return { error: 'Invalid mail host' };
  let addrs;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    return { error: 'Cannot resolve mail host' };
  }
  if (!Array.isArray(addrs) || !addrs.length) return { error: 'Cannot resolve mail host' };
  if (addrs.some(r => isPrivateAddress(r.address))) return { error: 'Mail host resolves to a private/loopback address' };
  return { host, address: addrs[0].address };
}

// Connection options for a resolved target: connect to the checked address, verify TLS against the name.
const pinnedHost = (target) => ({ host: target.address, ...(net.isIP(target.host) ? {} : { servername: target.host }) });

module.exports = { resolvePublicMailHost, isPrivateAddress, isPrivateHostLiteral, pinnedHost };
