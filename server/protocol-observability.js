'use strict';

const UNHANDLED_PACKET_LOG_INTERVAL_MS = 60_000;
// The shipped release bundle has 558 distinct request wire IDs. Keep room for
// the full client surface so an audit session does not stop recording after
// its first 50 unsupported commands.
const MAX_UNHANDLED_CODES_PER_SESSION = 600;

function shouldRecordUnhandledPacket(session, codeValue, now = Date.now()) {
  const code = Number(codeValue);
  if (!session || !Number.isInteger(code) || code < 0 || code > 0xffff) return false;

  let lastLoggedAt = session.unhandledProtocolLastLoggedAt;
  if (!(lastLoggedAt instanceof Map)) {
    lastLoggedAt = new Map();
    session.unhandledProtocolLastLoggedAt = lastLoggedAt;
  }
  const previous = lastLoggedAt.get(code);
  if (previous !== undefined && Number(now) - previous < UNHANDLED_PACKET_LOG_INTERVAL_MS) {
    return false;
  }
  if (previous === undefined && lastLoggedAt.size >= MAX_UNHANDLED_CODES_PER_SESSION) return false;

  lastLoggedAt.set(code, Number(now));
  return true;
}

function unhandledPacketSummary(session, packet, phase, name = '') {
  const code = Number(packet && packet.code) || 0;
  return {
    userId: Number(session && (session.userId || (session.account && session.account.userId))) || 0,
    phase: String(phase || 'game'),
    code,
    hex: `0x${code.toString(16).padStart(4, '0')}`,
    name: String(name || 'UNKNOWN').slice(0, 80),
    clientId: Number(packet && packet.clientId) || 0,
    routeId: Number(packet && packet.routeId) || 0,
    bodyBytes: Math.max(0, Number(packet && packet.body && packet.body.length) || 0),
  };
}

module.exports = {
  UNHANDLED_PACKET_LOG_INTERVAL_MS,
  MAX_UNHANDLED_CODES_PER_SESSION,
  shouldRecordUnhandledPacket,
  unhandledPacketSummary,
};
