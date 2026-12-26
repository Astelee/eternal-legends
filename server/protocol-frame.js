'use strict';

const GAME_PACKET_HEADER_BYTES = 20;
const MAX_GAME_PACKET_LENGTH = 0xffff;
const MAX_GAME_PACKET_BODY_BYTES = MAX_GAME_PACKET_LENGTH - GAME_PACKET_HEADER_BYTES;

function gamePacketLength(bodyLength) {
  if (!Number.isSafeInteger(bodyLength) || bodyLength < 0) return null;
  const packetLength = GAME_PACKET_HEADER_BYTES + bodyLength;
  return packetLength <= MAX_GAME_PACKET_LENGTH ? packetLength : null;
}

module.exports = {
  GAME_PACKET_HEADER_BYTES,
  MAX_GAME_PACKET_LENGTH,
  MAX_GAME_PACKET_BODY_BYTES,
  gamePacketLength,
};
