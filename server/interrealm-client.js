'use strict';

function createInterRealmClient({ baseUrl, realmId, token, timeoutMs = 4000 } = {}) {
  const coordinatorUrl = String(baseUrl || '').replace(/\/+$/, '');
  const localRealmId = String(realmId || '').trim().toLowerCase();
  const realmToken = String(token || '');
  const enabled = Boolean(coordinatorUrl && localRealmId && realmToken);

  async function request(path, { method = 'GET', body } = {}) {
    if (!enabled) return { ok: false, disabled: true, error: 'Inter-realm coordination is not configured.' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(250, timeoutMs));
    try {
      const response = await fetch(`${coordinatorUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${realmToken}`,
          'X-Wartune-Realm': localRealmId,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      let payload = {};
      try { payload = await response.json(); } catch {}
      if (!response.ok) {
        return { ok: false, status: response.status, error: payload.error || `Coordinator returned HTTP ${response.status}.`, payload };
      }
      return { ok: true, ...payload };
    } catch (error) {
      return { ok: false, error: error && error.name === 'AbortError' ? 'Coordinator request timed out.' : String(error && error.message || error) };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    enabled,
    realmId: localRealmId,
    heartbeat: () => request(`/v1/realms/${encodeURIComponent(localRealmId)}/heartbeat`, { method: 'POST', body: {} }),
    realms: () => request('/v1/realms'),
    publishRankingSnapshot: (snapshot) => request('/v1/rankings/snapshot', {
      method: 'POST', body: snapshot,
    }),
    rankingSnapshots: () => request('/v1/rankings/snapshots'),
    mithrilMine: (operation) => request('/v1/mithril-mine', { method: 'POST', body: operation }),
    acknowledgeMithrilMine: (claimIds, userId) => request('/v1/mithril-mine/ack', {
      method: 'POST', body: { claimIds, userId },
    }),
    seasonPvpTeams: (operation) => request('/v1/season-pvp/teams', { method: 'POST', body: operation }),
    crossRooms: (operation) => request('/v1/cross-rooms', { method: 'POST', body: operation }),
    crossRoomPresence: (players) => request('/v1/cross-rooms/presence', { method: 'POST', body: { players } }),
    crossRealmCharacter: (targetRealmId, userId) => request('/v1/cross-rooms/presence/lookup', {
      method: 'POST', body: { realmId: targetRealmId, userId },
    }),
    pollCrossRoomInvites: () => request('/v1/cross-rooms/invites/poll', { method: 'POST', body: {} }),
    publishWorldChat: (message) => request('/v1/world-chat', { method: 'POST', body: message }),
    publishCrossBugle: (message) => request('/v1/world-chat', {
      method: 'POST', body: { ...message, kind: 'crossBugle' },
    }),
    latestWorldChat: () => request('/v1/world-chat/latest', { method: 'POST', body: {} }),
    pollWorldChat: (afterSequence) => request('/v1/world-chat/poll', {
      method: 'POST', body: { afterSequence },
    }),
    createMatch: (match) => request('/v1/matches', { method: 'POST', body: match }),
    getMatch: (matchId) => request(`/v1/matches/${encodeURIComponent(matchId)}`),
    claimMatch: (matchId, leaseToken) => request(`/v1/matches/${encodeURIComponent(matchId)}/claim`, {
      method: 'POST', body: { leaseToken },
    }),
    startMatch: (matchId, leaseToken) => request(`/v1/matches/${encodeURIComponent(matchId)}/start`, {
      method: 'POST', body: { leaseToken },
    }),
    failMatch: (matchId, reason, leaseToken) => request(`/v1/matches/${encodeURIComponent(matchId)}/fail`, {
      method: 'POST', body: { reason, leaseToken },
    }),
    completeMatch: (matchId, result, leaseToken) => request(`/v1/matches/${encodeURIComponent(matchId)}/complete`, {
      method: 'POST', body: { result, leaseToken },
    }),
    cancelMatch: (matchId, reason) => request(`/v1/matches/${encodeURIComponent(matchId)}/cancel`, {
      method: 'POST', body: { reason },
    }),
    eventRegistrations: (eventId, groupId) => request(
      `/v1/events/${encodeURIComponent(eventId)}/registrations?groupId=${encodeURIComponent(groupId)}`),
    registerEventEntry: (eventId, groupId, entry) => request(
      `/v1/events/${encodeURIComponent(eventId)}/registrations?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: entry }),
    removeEventEntry: (eventId, groupId, entityId) => request(
      `/v1/events/${encodeURIComponent(eventId)}/registrations/${encodeURIComponent(entityId)}?groupId=${encodeURIComponent(groupId)}`,
      { method: 'DELETE' }),
    startGuildBattle: (eventId, groupId) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/start?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: {} }),
    guildBattleState: (eventId, groupId) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/state?groupId=${encodeURIComponent(groupId)}`),
    guildBattlePlayers: (eventId, groupId) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/players?groupId=${encodeURIComponent(groupId)}`),
    publishGuildBattlePresence: (eventId, groupId, players) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/presence?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: { players } }),
    guildBattlePresence: (eventId, groupId) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/presence?groupId=${encodeURIComponent(groupId)}`),
    guildBattleTowers: (eventId, groupId, road, towerIds = []) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/towers?groupId=${encodeURIComponent(groupId)}&road=${encodeURIComponent(road)}&towerIds=${encodeURIComponent(towerIds.join(','))}`),
    captureGuildBattleTower: (eventId, groupId, capture) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/towers?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: capture }),
    startGuildBattleAttack: (eventId, groupId, attack) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/attacks?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: attack }),
    guildBattleAttacks: (eventId, groupId) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/attacks?groupId=${encodeURIComponent(groupId)}`),
    settleGuildBattleAttack: (eventId, groupId, attackId, result) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/attacks/${encodeURIComponent(attackId)}/result?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: result }),
    guildBattleAttackActions: (eventId, groupId, attackId, afterIndex = -1) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/attacks/${encodeURIComponent(attackId)}/actions?groupId=${encodeURIComponent(groupId)}&afterIndex=${encodeURIComponent(afterIndex)}`),
    submitGuildBattleAttackAction: (eventId, groupId, attackId, action) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/attacks/${encodeURIComponent(attackId)}/actions?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: action }),
    joinGuildBattle: (eventId, groupId, entry) => request(
      `/v1/events/${encodeURIComponent(eventId)}/battle/join?groupId=${encodeURIComponent(groupId)}`,
      { method: 'POST', body: entry }),
  };
}

module.exports = { createInterRealmClient };
