'use strict';

const fs = require('fs');
const path = require('path');
const { CLIENT_REQUESTS_BY_CODE } = require('./client-request-catalog');
const { BAG_PROTOCOL_NAME_ENTRIES } = require('./bag-protocol');

const root = path.resolve(__dirname, '..');
const clientPath = path.join(root, 'js/bundle_release-6938732abd.js');
const serverPath = path.join(__dirname, 'index.js');
const bundle = fs.readFileSync(clientPath, 'utf8');
const server = fs.readFileSync(serverPath, 'utf8');
const serverConstants = new Map();
for (const file of fs.readdirSync(__dirname).filter(name => name.endsWith('.js') && !name.endsWith('.test.js') && name !== 'full-client-packet-audit.js')) {
  const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
  for (const m of source.matchAll(/\bconst\s+([A-Z][A-Z0-9_]+)\s*=\s*(\d+)\b/g)) serverConstants.set(m[1], Number(m[2]));
}
const constantNamesByCode = new Map();
for (const [name, value] of serverConstants) {
  if (!constantNamesByCode.has(value)) constantNamesByCode.set(value, []);
  constantNamesByCode.get(value).push(name);
}

function csvCell(value) {
  const s = String(value == null ? '' : value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csv(rows, headers) {
  return [headers.join(','), ...rows.map(row => headers.map(h => csvCell(row[h])).join(','))].join('\r\n') + '\r\n';
}
function lineAt(source, offset) { return source.slice(0, offset).split('\n').length; }
function allMatches(re, source) {
  const out = [];
  for (const m of source.matchAll(re)) out.push(m);
  return out;
}
function blockAfter(source, offset) {
  const open = source.indexOf('{', offset);
  if (open < 0) return '';
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '/' && source[i + 1] === '/') { i = source.indexOf('\n', i); if (i < 0) break; continue; }
    if (ch === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i + 2); if (i < 0) break; i++; continue; }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  return '';
}

const protoAliases = new Map();
for (const m of allMatches(/(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*com\.road\.yishi\.(?:proto|pb)\.([A-Za-z0-9_$.]+)/g, bundle)) protoAliases.set(m[1], m[2]);
for (const m of allMatches(/([A-Za-z_$][\w$]*)\s*=\s*com\.road\.yishi\.(?:proto|pb)\.([A-Za-z0-9_$.]+)/g, bundle)) protoAliases.set(m[1], m[2]);
const clientSendRows = [];
const clientByName = new Map();
const sendRe = /(?:[A-Za-z_$][\w$]*\.)?(?:send|sendProtoBuffer|sendProtobuffer)\s*\(\s*Bn\.([A-Z0-9_]+)\s*,/g;
for (const m of allMatches(sendRe, bundle)) {
  const start = m.index;
  const before = bundle.slice(Math.max(0, start - 2000), start);
  const methodStarts = [...before.matchAll(/(?:static\s+)?([A-Za-z_$][\w$]*)\s*\([^{}]*\)\s*\{/g)]
    .filter(m => !/^(?:if|for|while|switch|catch)$/.test(m[1]));
  const methodRegion = methodStarts.length ? before.slice(methodStarts[methodStarts.length - 1].index) : before;
  const ctorMatches = [...methodRegion.matchAll(/new\s+([A-Za-z_$][\w$]*)\b/g)].map(x => x[1]);
  const localAliases = new Map(protoAliases);
  for (const alias of new Set(ctorMatches)) {
    const local = [...before.matchAll(new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*com\\.road\\.yishi\\.(?:proto|pb)\\.([A-Za-z0-9_$.]+)`, 'g'))];
    if (local.length) localAliases.set(alias, local[local.length - 1][1]);
  }
  const uniqueTypes = [...new Set(ctorMatches.slice(-2).map(a => localAliases.get(a)).filter(Boolean))];
  const name = m[1];
  const row = {
    protocol_type: name,
    wire_code: [...CLIENT_REQUESTS_BY_CODE].find(([, names]) => names.includes(name))?.[0] ?? '',
    sender_occurrences: 1,
    request_proto_candidates: uniqueTypes.join('|'),
    client_bundle: path.relative(root, clientPath),
    bundle_line: lineAt(bundle, start),
    bundle_offset: start,
    evidence: 'Bn enum passed to client send/sendProtoBuffer helper; protobuf candidates inferred from enclosing minified method',
  };
  clientSendRows.push(row);
  if (!clientByName.has(name)) clientByName.set(name, []);
  clientByName.get(name).push(row);
}

const handleStart = server.indexOf('function handleGamePacket(');
const handleEnd = server.indexOf('\nfunction ', handleStart + 10);
const dispatchSource = handleStart >= 0 ? server.slice(handleStart, handleEnd > 0 ? handleEnd : undefined) : server;
const unavailableBlockStart = server.indexOf('const localUnavailableRequestReasons = new Map([');
const unavailableBlockEnd = server.indexOf('\n]);', unavailableBlockStart);
const unavailableBlock = unavailableBlockStart >= 0 ? server.slice(unavailableBlockStart, unavailableBlockEnd + 4) : '';
const inboundBlockStart = server.indexOf('const INBOUND_PROTOCOL_NAMES = new Map([');
const inboundBlockEnd = server.indexOf('\n]);', inboundBlockStart);
const inboundBlock = inboundBlockStart >= 0 ? server.slice(inboundBlockStart, inboundBlockEnd + 4) : '';

function classify(name) {
  if (clientByName.has(name)) return 'client-originated packet (send callsite observed)';
  if (/^(?:C_|CH_|CR_)/.test(name)) return 'client-request enum by naming convention (sender not found)';
  if (/^(?:U_C_|G_)/.test(name)) return 'direction unresolved by name; inspect sender/handler evidence';
  if (/^(?:C_|CH_|CR_)/.test(name)) return 'client-to-server request';
  if (/^L_/.test(name)) return 'login / gateway protocol';
  return 'other protocol';
}
function directDispatchMatches(code) {
  const symbols = (constantNamesByCode.get(Number(code)) || []).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const symbolPart = symbols.length ? `|(?:Number\\(packet\\.code\\)|packet\\.code)\\s*===\\s*(?:${symbols.join('|')})\\b` : '';
  const re = new RegExp(`(?:Number\\(packet\\.code\\)|packet\\.code)\\s*===\\s*${code}(?!\\d)|${code}\\s*===\\s*(?:Number\\(packet\\.code\\)|packet\\.code)(?!\\d)|\\[([^\\]]*)\\]\\.includes\\(Number\\(packet\\.code\\)\\)${symbolPart}`, 'g');
  return [...server.matchAll(re)].filter(m => (m[1] || '').length ? (m[1] || '').split(',').some(v => Number(v.trim()) === Number(code)) : true);
}
function supportedSetDispatchMatches(code) {
  const matches = [];
  for (const declaration of allMatches(/function\s+([A-Za-z_$][\w$]*)\s*\([^{}]*\)\s*\{/g, server)) {
    const body = blockAfter(server, declaration.index);
    if (!/\.has\(\s*code\s*\)/.test(body)) continue;
    for (const set of body.matchAll(/new Set\(\s*\[([^\]]*)\]\s*\)/g)) {
      const values = set[1].split(',').map(value => Number(value.trim())).filter(Number.isFinite);
      if (values.includes(Number(code))) matches.push(declaration[1]);
    }
  }
  return [...new Set(matches)];
}
function supportedMapDispatchMatches(code) {
  const matches = [];
  for (const declaration of allMatches(/const\s+([A-Za-z_$][\w$]*)\s*=\s*new Map\(\s*\[([\s\S]*?)\]\s*\);/g, server)) {
    const values = [...declaration[2].matchAll(/\[\s*(\d+)\s*,/g)].map((entry) => Number(entry[1]));
    if (!values.includes(Number(code))) continue;
    const mapName = declaration[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mapVariableUsage = new RegExp(`\\b${mapName}\\.(?:has|get)\\(\\s*(?:packet\\.code|Number\\(packet\\.code\\))\\s*\\)`);
    if (mapVariableUsage.test(server)) matches.push(mapName);
  }
  return [...new Set(matches)];
}
const guardedHelperDispatch = new Map();
const handleGamePacketEnd = server.indexOf('\nfunction ', handleStart + 10);
const handleGamePacketBody = handleStart >= 0
  ? server.slice(handleStart, handleGamePacketEnd > 0 ? handleGamePacketEnd : undefined) : '';
for (const declaration of allMatches(/function\s+([A-Za-z_$][\w$]*)\s*\([^{}]*\)\s*\{/g, server)) {
  const name = declaration[1];
  if (name === 'handleGamePacket' || !new RegExp(`\\b${name}\\s*\\(\\s*session\\s*,\\s*packet\\s*\\)`).test(handleGamePacketBody)) continue;
  const body = blockAfter(server, declaration.index);
  const guards = [
    ...[...body.matchAll(/Number\(packet\s*&&\s*packet\.code\)\s*!==\s*(\d+)\b/g)].map((match) => Number(match[1])),
    ...[...body.matchAll(/Number\(packet\.code\)\s*===\s*(\d+)\b/g)].map((match) => Number(match[1])),
  ];
  const localCodeAliases = [...body.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*Number\(packet\s*&&\s*packet\.code\)/g)]
    .map((match) => match[1]);
  for (const alias of localCodeAliases) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    guards.push(...[...body.matchAll(new RegExp(`\\b${escaped}\\s*===\\s*(\\d+)\\b`, 'g'))]
      .map((match) => Number(match[1])));
  }
  for (const code of new Set(guards)) {
    if (!guardedHelperDispatch.has(code)) guardedHelperDispatch.set(code, []);
    guardedHelperDispatch.get(code).push(name);
  }
}
function decoderCandidates(code) {
  const out = new Set();
  const symbols = (constantNamesByCode.get(Number(code)) || []).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const symbolPart = symbols.length ? `|(?:Number\\(packet\\.code\\)|packet\\.code)\\s*===\\s*(?:${symbols.join('|')})\\b` : '';
  const exact = new RegExp(`(?:Number\\(packet\\.code\\)|packet\\.code)\\s*===\\s*${code}(?!\\d)|${code}\\s*===\\s*(?:Number\\(packet\\.code\\)|packet\\.code)(?!\\d)|\\[([^\\]]*)\\]\\.includes\\(Number\\(packet\\.code\\)\\)${symbolPart}`, 'g');
  for (const m of server.matchAll(exact)) {
    if (!m[0].includes(String(code)) && !(m[1] || '').split(',').some(v => Number(v.trim()) === Number(code))) continue;
    const region = blockAfter(server, m.index + m[0].length);
    for (const d of region.matchAll(/([A-Za-z_$][\w$]*Proto)\.([A-Za-z0-9_$.]+)\.decode\(packet\.body\)/g)) out.add(`${d[1]}.${d[2]}`);
    for (const call of region.matchAll(/\b(handle[A-Z][A-Za-z0-9_$]*)\s*\(session\s*,\s*packet\s*\)/g)) {
      const fnStart = server.indexOf(`function ${call[1]}(`);
      if (fnStart < 0) continue;
      const fnBody = blockAfter(server, fnStart);
      for (const d of fnBody.matchAll(/([A-Za-z_$][\w$]*Proto)\.([A-Za-z0-9_$.]+)\.decode\(packet\.body\)/g)) out.add(`${d[1]}.${d[2]}`);
    }
  }
  return [...out];
}
function responseCandidates(code) {
  const out = new Map();
  const symbols = (constantNamesByCode.get(Number(code)) || []).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const symbolPart = symbols.length ? `|(?:Number\\(packet\\.code\\)|packet\\.code)\\s*===\\s*(?:${symbols.join('|')})\\b` : '';
  const exact = new RegExp(`(?:Number\\(packet\\.code\\)|packet\\.code)\\s*===\\s*${code}(?!\\d)|${code}\\s*===\\s*(?:Number\\(packet\\.code\\)|packet\\.code)(?!\\d)|\\[([^\\]]*)\\]\\.includes\\(Number\\(packet\\.code\\)\\)${symbolPart}`, 'g');
  for (const m of server.matchAll(exact)) {
    if (!m[0].includes(String(code)) && !(m[1] || '').split(',').some(v => Number(v.trim()) === Number(code))) continue;
    const region = blockAfter(server, m.index + m[0].length);
    for (const send of region.matchAll(/sendGamePacket\(\s*[A-Za-z_$][\w$]*\s*,\s*(\d+)\s*,\s*gameProto\.([A-Za-z0-9_$.]+)\s*,/g)) out.set(`${send[1]}:${send[2]}`, `${send[1]} ${send[2]}`);
    for (const call of region.matchAll(/\b(handle[A-Z][A-Za-z0-9_$]*)\s*\(session\s*,\s*packet\s*\)/g)) {
      const fnStart = server.indexOf(`function ${call[1]}(`);
      if (fnStart < 0) continue;
      const fnBody = blockAfter(server, fnStart);
      for (const send of fnBody.matchAll(/sendGamePacket\(\s*[A-Za-z_$][\w$]*\s*,\s*(\d+)\s*,\s*gameProto\.([A-Za-z0-9_$.]+)\s*,/g)) out.set(`${send[1]}:${send[2]}`, `${send[1]} ${send[2]}`);
    }
  }
  return [...out.values()].join('|');
}
function routeStatus(code, names) {
  if (Number(code) === 9645) return 'multiplexed active-event router; inspect routeId-specific handlers';
  if (names.length && names.every((name) => /^L_/.test(name))) return 'gateway/login handler path outside game-packet dispatcher';
  const hits = directDispatchMatches(code);
  const setHits = supportedSetDispatchMatches(code);
  const mapHits = supportedMapDispatchMatches(code);
  const helperHits = guardedHelperDispatch.get(Number(code)) || [];
  const unavailable = new RegExp(`\\[\\s*${code}\\s*,`).test(unavailableBlock);
  const inboundAlias = new RegExp(`\\[\\s*${code}\\s*,`).test(inboundBlock);
  const bagAlias = BAG_PROTOCOL_NAME_ENTRIES.some(([bagCode]) => Number(bagCode) === Number(code))
    && dispatchSource.includes('isBagCommand(packet.code');
  if (helperHits.length) return `guarded helper dispatch (${helperHits.join('|')})`;
  if (unavailable) return 'explicit safe-unavailable fallback map';
  if (hits.length) return `explicit dispatch (${hits.length} code checks)`;
  if (setHits.length) return `set-based handler dispatch (${setHits.join('|')})`;
  if (mapHits.length) return `map-based handler dispatch (${mapHits.join('|')})`;
  if (bagAlias) return 'indirect dispatch through isBagCommand alias map';
  if (inboundAlias) return 'name registered only; no numeric direct dispatch found';
  return 'no explicit route match found by static scan';
}

const historicFunctionalStatus = new Map();
const historicCsv = fs.readFileSync(path.join(__dirname, 'client-request-audit.csv'), 'utf8').trim().split(/\r?\n/);
for (const line of historicCsv.slice(1)) {
  const cells = line.split(',');
  if (cells.length >= 5) historicFunctionalStatus.set(`${cells[0]}:${cells[1]}`, cells[4]);
}

const packetRows = [];
for (const [code, names] of [...CLIENT_REQUESTS_BY_CODE].sort((a, b) => a[0] - b[0])) {
  const kinds = names.map(classify);
  const sendRows = names.flatMap(name => clientByName.get(name) || []);
  const dispatched = directDispatchMatches(code);
  const candidates = decoderCandidates(code);
  const responses = responseCandidates(code);
  const status = routeStatus(code, names);
  for (const name of names) {
    const sameNameRows = clientByName.get(name) || [];
    packetRows.push({
      wire_code: code,
      protocol_type: name,
      direction_class: classify(name),
      client_sender_count: sameNameRows.length,
      client_request_proto_candidates: [...new Set(sameNameRows.flatMap(r => r.request_proto_candidates.split('|').filter(Boolean)))].join('|'),
      client_sender_lines: sameNameRows.map(r => r.bundle_line).join('|'),
      server_route_status: status,
      server_direct_code_check_count: dispatched.length,
      server_decoder_candidates: candidates.join('|'),
      server_response_candidates_code_type: responses,
      historic_functional_status: historicFunctionalStatus.get(`${code}:${name}`) || '',
      safe_unavailable_fallback: /safe-unavailable/.test(status),
      catalog_alias_count: names.length,
      audit_note: names.length > 1 ? 'wire code has multiple protocol aliases; determine by payload/callsite' : '',
    });
  }
}

const responseRows = [];
const responseRe = /sendGamePacket\(\s*([A-Za-z_$][\w$]*)\s*,\s*(\d+)\s*,\s*gameProto\.([A-Za-z0-9_$.]+)\s*,/g;
for (const m of allMatches(responseRe, server)) {
  responseRows.push({
    response_code: Number(m[2]),
    protobuf_type: m[3],
    target_variable: m[1],
    server_source_line: lineAt(server, m.index),
    server_source_offset: m.index,
    callsite_context: server.slice(m.index, Math.min(server.length, m.index + 180)).replace(/\s+/g, ' ').trim(),
    evidence: 'literal response code and explicit gameProto type at sendGamePacket callsite',
  });
}

const summary = {
  catalog_protocol_names: [...CLIENT_REQUESTS_BY_CODE.values()].reduce((n, a) => n + a.length, 0),
  catalog_wire_codes: CLIENT_REQUESTS_BY_CODE.size,
  inbound_request_names: packetRows.filter(r => /client-request|client-originated/.test(r.direction_class)).length,
  inbound_request_codes: new Set(packetRows.filter(r => /client-request|client-originated/.test(r.direction_class)).map(r => r.wire_code)).size,
  client_send_call_sites: clientSendRows.length,
  client_types_with_direct_send: clientByName.size,
  explicit_dispatch_code_checks: packetRows.filter(r => r.server_direct_code_check_count > 0).length,
  safe_unavailable_catalog_rows: packetRows.filter(r => r.safe_unavailable_fallback).length,
  inbound_with_explicit_numeric_dispatch: new Set(packetRows.filter(r => /client-request|client-originated/.test(r.direction_class) && r.server_direct_code_check_count > 0).map(r => r.wire_code)).size,
  inbound_with_no_static_direct_route: new Set(packetRows.filter(r => !/^L_/.test(r.protocol_type) && /client-request|client-originated/.test(r.direction_class) && /no explicit route|name registered only/.test(r.server_route_status)).map(r => r.wire_code)).size,
  server_response_send_sites: responseRows.length,
  unique_response_codes: new Set(responseRows.map(r => r.response_code)).size,
  unique_response_protobufs: new Set(responseRows.map(r => r.protobuf_type)).size,
};

const outPacket = path.join(__dirname, 'client-packet-full-audit.csv');
const outClient = path.join(__dirname, 'client-packet-sender-sites.csv');
const outResponses = path.join(__dirname, 'server-response-packet-sites.csv');
const outMd = path.join(__dirname, 'CLIENT_PACKET_FULL_AUDIT.md');
fs.writeFileSync(outPacket, csv(packetRows, ['wire_code','protocol_type','direction_class','client_sender_count','client_request_proto_candidates','client_sender_lines','server_route_status','server_direct_code_check_count','server_decoder_candidates','server_response_candidates_code_type','historic_functional_status','safe_unavailable_fallback','catalog_alias_count','audit_note']));
fs.writeFileSync(outClient, csv(clientSendRows, ['wire_code','protocol_type','sender_occurrences','request_proto_candidates','client_bundle','bundle_line','bundle_offset','evidence']));
fs.writeFileSync(outResponses, csv(responseRows, ['response_code','protobuf_type','target_variable','server_source_line','server_source_offset','callsite_context','evidence']));
const typeGroups = new Map();
for (const row of packetRows) typeGroups.set(row.direction_class, (typeGroups.get(row.direction_class) || 0) + 1);
const staticGapCandidates = packetRows.filter(r => !/^L_/.test(r.protocol_type) && r.client_sender_count > 0 && r.server_direct_code_check_count === 0 && !r.safe_unavailable_fallback && /no explicit route/.test(r.server_route_status));
const gapLines = [...new Map(staticGapCandidates.map(r => [`${r.wire_code}:${r.protocol_type}`, `- ${r.wire_code} ${r.protocol_type}${r.client_request_proto_candidates ? ` (${r.client_request_proto_candidates})` : ''}`])).values()];
const report = `# Full Client Packet and Server Response Audit\n\nGenerated from the pinned client catalog, active release bundle, and current server source on ${new Date().toISOString()}.\n\n## Scope and inventory\n\n- Client catalog: ${summary.catalog_protocol_names} protocol names across ${summary.catalog_wire_codes} wire codes.\n- Client-to-server request names: ${summary.inbound_request_names} across ${summary.inbound_request_codes} wire codes.\n- Active-bundle direct send callsites found: ${summary.client_send_call_sites} across ${summary.client_types_with_direct_send} enum types.\n- Server direct packet-code checks: ${summary.explicit_dispatch_code_checks} catalog rows have at least one static numeric comparison in server source.\n- Catalog rows using safe-unavailable fallback map: ${summary.safe_unavailable_catalog_rows}.\n- Client-sent codes with no detected direct route or safe fallback: ${staticGapCandidates.length}. These are review candidates; helper and alias flows can be missed.\n- Client request codes with no direct route match: ${summary.inbound_with_no_static_direct_route}.\n- Server literal-code, explicitly typed sendGamePacket callsites: ${summary.server_response_send_sites}, ${summary.unique_response_codes} distinct response codes, ${summary.unique_response_protobufs} distinct protobuf types.\n\n## Client-sent route review candidates\n\n${gapLines.length ? gapLines.join('\n') : 'No client-sent protocol types lacked a detected direct route or safe fallback.'}\n\n## Files\n\n- [client-packet-full-audit.csv](client-packet-full-audit.csv): one row per protocol name, including aliases, direction, sender evidence, route evidence, and decoder candidates.\n- [client-packet-sender-sites.csv](client-packet-sender-sites.csv): each direct client sender callsite and nearby protobuf constructor candidates.\n- [server-response-packet-sites.csv](server-response-packet-sites.csv): each server send site with a literal response code and explicit protobuf type.\n\n## Interpretation limits\n\nThis is a static inventory. A direct client send proves a callsite exists, not that a UI can reach it or that the server operation succeeds. Nearby protobuf constructor matches are candidates, not guaranteed request types when several constructors appear in the same minified method. Server route checks do not prove persistence, reward settlement, or successful client rendering. Dynamic response codes, wrapper-based sends, helper dispatch, multiplexed routeId handlers, session-specific paths, and shared wire-code aliases require manual review. A row labeled no explicit static route means the scan did not find a simple numeric comparison; it is a gap to verify, not proof that the route is absent.\n\n## Coverage notes\n\n- A direct bundle sender is the strongest evidence of client origin. C/CH/CR prefixes are only a naming convention. U_C and other ambiguous names are deliberately marked unresolved unless a client sender is observed. Aliases are kept as separate rows.\n- server_decoder_candidates are protobuf decoders statically found inside matching dispatch blocks; empty cells mean no candidate was found by this scan.\n- The historic [client-request-audit.csv](client-request-audit.csv) remains unchanged; its empty-body sweep columns are historical and should not be interpreted as current route coverage.\n- No feature was enabled and no reward or settlement behavior was invented by generating this inventory.\n`;
fs.writeFileSync(outMd, report);
console.log(JSON.stringify({summary, outputs:[outMd,outPacket,outClient,outResponses]}, null, 2));






