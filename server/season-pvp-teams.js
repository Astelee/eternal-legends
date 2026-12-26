'use strict';

const crypto = require('node:crypto');

function createSeasonPvpTeamService({ db, maxMembers = 3 } = {}) {
  if (!db) throw new Error('Season PvP teams require the coordinator database.');
  db.exec(`
    CREATE TABLE IF NOT EXISTS season_pvp_teams (
      team_id TEXT PRIMARY KEY,
      realm_id TEXT NOT NULL,
      leader_user_id INTEGER NOT NULL,
      team_name TEXT NOT NULL,
      members_json TEXT NOT NULL,
      applications_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS season_pvp_teams_name ON season_pvp_teams(team_name);
    CREATE INDEX IF NOT EXISTS season_pvp_teams_leader ON season_pvp_teams(realm_id, leader_user_id);
  `);

  const byId = db.prepare('SELECT * FROM season_pvp_teams WHERE team_id=?');
  const allTeams = db.prepare('SELECT * FROM season_pvp_teams ORDER BY updated_at DESC');
  const saveTeam = db.prepare(`UPDATE season_pvp_teams SET team_name=?,members_json=?,applications_json=?,updated_at=? WHERE team_id=?`);

  function parse(value) {
    try { const parsed = JSON.parse(String(value || '[]')); return Array.isArray(parsed) ? parsed : []; }
    catch { return []; }
  }
  function identity(realmId, userId) { return `${String(realmId || '').toLowerCase()}:${Number(userId) || 0}`; }
  function profileFor(input, realm) {
    const userId = Number(input && input.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) return null;
    return {
      userId,
      site: String(Number(realm.siteId) || realm.id),
      nickName: String(input.nickName || `Player ${userId}`).slice(0, 32),
      job: Math.max(0, Number(input.job) || 0),
      grade: Math.max(0, Number(input.grade) || 0),
      head: Math.max(0, Number(input.head) || 0),
      pos: 0,
      wing: String(input.wing || '').slice(0, 64),
      hat: String(input.hat || '').slice(0, 64),
      fashionArm: String(input.fashionArm || '').slice(0, 64),
      fashionCloth: String(input.fashionCloth || '').slice(0, 64),
      hide: Boolean(input.hide),
      consortiaName: String(input.consortiaName || '').slice(0, 64),
      arm: String(input.arm || '').slice(0, 64),
      cloth: String(input.cloth || '').slice(0, 64),
      realmId: String(realm.id).toLowerCase(),
    };
  }
  function publicTeam(row) {
    if (!row) return null;
    const members = parse(row.members_json);
    return {
      teamId: row.team_id,
      leaderId: Number(row.leader_user_id),
      num: members.length,
      fighting: members.reduce((sum, item) => sum + (Number(item.fighting) || 0), 0),
      teamName: row.team_name,
      leaderName: String((members.find((item) => item.userId === Number(row.leader_user_id)) || {}).nickName || ''),
      score: 0,
      rank: -1,
      members: members.map(({ realmId, fighting, ...member }) => member),
      rewardCount: 0,
    };
  }
  function locateMember(realmId, userId) {
    const key = identity(realmId, userId);
    for (const row of allTeams.all()) {
      const members = parse(row.members_json);
      if (members.some((member) => identity(member.realmId, member.userId) === key)) return { row, members };
    }
    return null;
  }
  function run(input, realm) {
    const op = Number(input && input.op);
    const actor = profileFor(input && input.actor, realm);
    const now = Date.now();
    if (!actor) return { ok: true, error: 'A valid authenticated player profile is required.' };
    const current = locateMember(realm.id, actor.userId);

    if (op === 1) { // CREATE_TEAM
      const name = String(input.teamName || '').trim().slice(0, 24);
      if (!name) return { ok: true, error: 'Enter a team name.' };
      if (current) return { ok: true, error: 'You are already in a Season PvP team.' };
      const members = [{ ...actor, pos: 1 }];
      const teamId = crypto.randomUUID();
      db.prepare(`INSERT INTO season_pvp_teams (team_id,realm_id,leader_user_id,team_name,members_json,applications_json,created_at,updated_at)
        VALUES (?,?,?,?,?,'[]',?,?)`).run(teamId, realm.id, actor.userId, name, JSON.stringify(members), now, now);
      return { ok: true, team: publicTeam(byId.get(teamId)) };
    }
    if (op === 6) { // TEAM_LIST
      const query = String(input.teamName || '').trim().toLocaleLowerCase();
      return { ok: true, teams: allTeams.all().filter((row) => !query || row.team_name.toLocaleLowerCase().includes(query)).slice(0, 100).map(publicTeam) };
    }
    if (op === 7 || op === 11) { // TEAM_INFO / SELF_TEAM_INFO
      const row = op === 7 && input.teamId ? byId.get(String(input.teamId)) : current && current.row;
      return { ok: true, team: publicTeam(row), applications: row && Number(row.leader_user_id) === actor.userId ? parse(row.applications_json) : [] };
    }
    if (op === 2) { // APPLY_TEAM
      if (current) return { ok: true, error: 'You are already in a Season PvP team.' };
      const teamIds = Array.isArray(input.teamIds) ? input.teamIds.slice(0, 20).map(String) : [];
      if (!teamIds.length) return { ok: true, error: 'Select a team first.' };
      const results = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const id of teamIds) {
          const row = byId.get(id);
          if (!row) continue;
          const members = parse(row.members_json);
          const applications = parse(row.applications_json);
          if (members.length >= maxMembers || members.some((m) => identity(m.realmId, m.userId) === identity(realm.id, actor.userId))) continue;
          if (applications.some((m) => identity(m.realmId, m.userId) === identity(realm.id, actor.userId))) continue;
          applications.push(actor);
          saveTeam.run(row.team_name, row.members_json, JSON.stringify(applications), now, row.team_id);
          results.push(row.team_id);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return results.length ? { ok: true, applied: results } : { ok: true, error: 'No selected team can accept this application.' };
    }
    if (op === 5) { // LEADER_DEAL_TEAM_INFO (accept/reject applications by user id)
      if (!current || Number(current.row.leader_user_id) !== actor.userId) return { ok: true, error: 'Only the team leader can process applications.' };
      const choose = Number(input.choose);
      if (choose !== 1 && choose !== 2) return { ok: true, error: 'Choose accept or reject.' };
      const wanted = new Set((Array.isArray(input.userIds) ? input.userIds : []).map(Number));
      const applications = parse(current.row.applications_json);
      const members = current.members;
      const kept = [];
      for (const applicant of applications) {
        if (!wanted.has(Number(applicant.userId))) { kept.push(applicant); continue; }
        if (choose === 1 && members.length < maxMembers) members.push({ ...applicant, pos: members.length + 1 });
      }
      saveTeam.run(current.row.team_name, JSON.stringify(members), JSON.stringify(kept), now, current.row.team_id);
      return { ok: true, team: publicTeam(byId.get(current.row.team_id)), applications: kept };
    }
    if (op === 8) { // LEAVE_TEAM
      if (!current) return { ok: true, left: false };
      if (Number(current.row.leader_user_id) === actor.userId) return { ok: true, error: 'The team leader must dissolve the team.' };
      const members = current.members.filter((member) => identity(member.realmId, member.userId) !== identity(realm.id, actor.userId));
      members.forEach((member, index) => { member.pos = index + 1; });
      saveTeam.run(current.row.team_name, JSON.stringify(members), current.row.applications_json, now, current.row.team_id);
      return { ok: true, left: true };
    }
    if (op === 10) { // DISSOLVE_TEAM
      if (!current || Number(current.row.leader_user_id) !== actor.userId) return { ok: true, error: 'Only the team leader can dissolve this team.' };
      db.prepare('DELETE FROM season_pvp_teams WHERE team_id=?').run(current.row.team_id);
      return { ok: true, dissolved: true };
    }
    if (op === 9) { // KIT_TEAM_PERSON
      if (!current || Number(current.row.leader_user_id) !== actor.userId) return { ok: true, error: 'Only the team leader can remove a member.' };
      const targetUserId = Number(input.userId);
      if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0 || targetUserId === actor.userId) {
        return { ok: true, error: 'Select a different team member.' };
      }
      const matches = current.members.filter((member) => Number(member.userId) === targetUserId);
      if (matches.length !== 1) return { ok: true, error: 'The selected member is unavailable or ambiguous.' };
      const targetIdentity = identity(matches[0].realmId, targetUserId);
      const members = current.members.filter((member) => identity(member.realmId, member.userId) !== targetIdentity);
      members.forEach((member, index) => { member.pos = index + 1; });
      saveTeam.run(current.row.team_name, JSON.stringify(members), current.row.applications_json, now, current.row.team_id);
      return { ok: true, team: publicTeam(byId.get(current.row.team_id)), removedUserId: targetUserId };
    }
    if (op === 20) { // LOOK_TEAM_INFO
      const row = input.teamId ? byId.get(String(input.teamId)) : null;
      return { ok: true, team: publicTeam(row) };
    }
    return { ok: true, unsupported: true, error: 'This Season PvP operation has no verified local settlement contract.' };
  }

  return { run };
}

module.exports = { createSeasonPvpTeamService };
