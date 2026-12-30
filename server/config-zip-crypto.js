// ENCZ + XXTEA crypto for the client config archive (res/release/config-*.zip).
//
// Why this exists: the client does NOT read the loose JSON files in
// res/release/config/. It loads ALL config tables from the ENCRYPTED
// config.zip (resolved via version.json inside version.zip). The archive
// starts with the magic "ENCZ", followed by XXTEA-encrypted data whose
// plaintext is [4-byte LE length][zip bytes][zero padding to a multiple
// of 4]. The key is derived from "WartuneHD#2026$Protect" (first 16 UTF-8
// bytes as 4 little-endian uint32s). This mirrors the client's `vrt`
// class (decryptBinary) in the 4.2.1.0 bundle.
//
// Dec 30 2026: quest 100 was changed to "Ocupe uma Mina de Ouro" in the
// loose JSON files (fb45f3a) but the client kept showing the old quest
// because the config.zip still held the old data. This module lets the
// server-side tests prove the zip the client actually downloads carries
// the same quest data as the loose files.
'use strict';

const DELTA = 2654435769; // 0x9E3779B9
const MASK = 0xFFFFFFFF;
const CONFIG_ZIP_KEY = 'WartuneHD#2026$Protect';

function keyWords(keyString) {
  const bytes = Buffer.from(keyString, 'utf8').subarray(0, 16);
  const padded = Buffer.alloc(16);
  bytes.copy(padded);
  return [
    padded.readUInt32LE(0),
    padded.readUInt32LE(4),
    padded.readUInt32LE(8),
    padded.readUInt32LE(12),
  ];
}

// The XXTEA MX round function (same as the client's `Trt`).
function mx(sum, y, z, p, e, k) {
  const a = (((z >>> 5) ^ ((y << 2) & MASK)) + ((y >>> 3) ^ ((z << 4) & MASK))) & MASK;
  const b = ((sum ^ y) + ((k[(p & 3) ^ e] ^ z) & MASK)) & MASK;
  return (a ^ b) >>> 0;
}

function xxteaDecryptWords(v, k) {
  const n = v.length;
  if (n < 2) return v.slice();
  const out = v.slice();
  const rounds = Math.floor(6 + 52 / n);
  let sum = (DELTA * rounds) >>> 0;
  let y = out[0];
  for (let i = 0; i < rounds; i++) {
    const e = (sum >>> 2) & 3;
    for (let p = n - 1; p > 0; p--) {
      const z = out[p - 1];
      y = out[p] = (out[p] - mx(sum, y, z, p, e, k)) >>> 0;
    }
    const z = out[n - 1];
    y = out[0] = (out[0] - mx(sum, y, z, 0, e, k)) >>> 0;
    sum = (sum - DELTA) >>> 0;
  }
  return out;
}

function xxteaEncryptWords(v, k) {
  const n = v.length;
  if (n < 2) return v.slice();
  const out = v.slice();
  const rounds = Math.floor(6 + 52 / n);
  let sum = 0;
  let z = out[n - 1];
  for (let i = 0; i < rounds; i++) {
    sum = (sum + DELTA) >>> 0;
    const e = (sum >>> 2) & 3;
    for (let p = 0; p < n - 1; p++) {
      const y = out[p + 1];
      z = out[p] = (out[p] + mx(sum, y, z, p, e, k)) >>> 0;
    }
    const y = out[0];
    z = out[n - 1] = (out[n - 1] + mx(sum, y, z, n - 1, e, k)) >>> 0;
  }
  return out;
}

// Decrypt an ENCZ config archive -> the plaintext zip bytes.
// Throws if the magic is not "ENCZ" or the length prefix is invalid.
function decryptConfigZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || buffer.subarray(0, 4).toString('ascii') !== 'ENCZ') {
    throw new Error('not an ENCZ config archive');
  }
  const cipher = buffer.subarray(4);
  if (cipher.length % 4 !== 0) throw new Error('ENCZ payload is not a multiple of 4 bytes');
  const words = new Array(cipher.length / 4);
  for (let i = 0; i < words.length; i++) words[i] = cipher.readUInt32LE(i * 4);
  const plainWords = xxteaDecryptWords(words, keyWords(CONFIG_ZIP_KEY));
  const plain = Buffer.alloc(plainWords.length * 4);
  for (let i = 0; i < plainWords.length; i++) plain.writeUInt32LE(plainWords[i], i * 4);
  const length = plain.readUInt32LE(0);
  if (length > plain.length - 4) throw new Error(`invalid ENCZ length prefix: ${length}`);
  return plain.subarray(4, 4 + length);
}

// Encrypt plaintext zip bytes -> an ENCZ config archive (same format).
function encryptConfigZip(plainZipBytes) {
  const payload = Buffer.alloc(4 + plainZipBytes.length + ((-((4 + plainZipBytes.length)) % 4) + 4) % 4);
  payload.writeUInt32LE(plainZipBytes.length, 0);
  plainZipBytes.copy(payload, 4);
  const words = new Array(payload.length / 4);
  for (let i = 0; i < words.length; i++) words[i] = payload.readUInt32LE(i * 4);
  const encWords = xxteaEncryptWords(words, keyWords(CONFIG_ZIP_KEY));
  const enc = Buffer.alloc(encWords.length * 4);
  for (let i = 0; i < encWords.length; i++) enc.writeUInt32LE(encWords[i], i * 4);
  return Buffer.concat([Buffer.from('ENCZ', 'ascii'), enc]);
}

module.exports = { decryptConfigZip, encryptConfigZip, CONFIG_ZIP_KEY };
