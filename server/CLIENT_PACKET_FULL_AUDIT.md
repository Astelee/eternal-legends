# Full Client Packet and Server Response Audit

Generated from the pinned client catalog, active release bundle, and current server source on 2026-12-01T20:36:24.094Z.

## Scope and inventory

- Client catalog: 569 protocol names across 558 wire codes.
- Client-to-server request names: 562 across 551 wire codes.
- Active-bundle direct send callsites found: 745 across 498 enum types.
- Server direct packet-code checks: 360 catalog rows have at least one static numeric comparison in server source.
- Catalog rows using safe-unavailable fallback map: 71.
- Client-sent codes with no detected direct route or safe fallback: 0. These are review candidates; helper and alias flows can be missed.
- Client request codes with no direct route match: 0.
- Server literal-code, explicitly typed sendGamePacket callsites: 1189, 448 distinct response codes, 393 distinct protobuf types.

## Client-sent route review candidates

No client-sent protocol types lacked a detected direct route or safe fallback.

## Files

- [client-packet-full-audit.csv](client-packet-full-audit.csv): one row per protocol name, including aliases, direction, sender evidence, route evidence, and decoder candidates.
- [client-packet-sender-sites.csv](client-packet-sender-sites.csv): each direct client sender callsite and nearby protobuf constructor candidates.
- [server-response-packet-sites.csv](server-response-packet-sites.csv): each server send site with a literal response code and explicit protobuf type.

## Interpretation limits

This is a static inventory. A direct client send proves a callsite exists, not that a UI can reach it or that the server operation succeeds. Nearby protobuf constructor matches are candidates, not guaranteed request types when several constructors appear in the same minified method. Server route checks do not prove persistence, reward settlement, or successful client rendering. Dynamic response codes, wrapper-based sends, helper dispatch, multiplexed routeId handlers, session-specific paths, and shared wire-code aliases require manual review. A row labeled no explicit static route means the scan did not find a simple numeric comparison; it is a gap to verify, not proof that the route is absent.

## Coverage notes

- A direct bundle sender is the strongest evidence of client origin. C/CH/CR prefixes are only a naming convention. U_C and other ambiguous names are deliberately marked unresolved unless a client sender is observed. Aliases are kept as separate rows.
- server_decoder_candidates are protobuf decoders statically found inside matching dispatch blocks; empty cells mean no candidate was found by this scan.
- The historic [client-request-audit.csv](client-request-audit.csv) remains unchanged; its empty-body sweep columns are historical and should not be interpreted as current route coverage.
- No feature was enabled and no reward or settlement behavior was invented by generating this inventory.
