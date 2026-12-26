'use strict';

// The bundled client requests these campaign template lists before loading a
// campaign map so it can preload battle assets. The release campaign-node
// table is authoritative: only IDs with local node rows are supported.

function templateIdsFromCampaignField(value) {
  const records = Array.isArray(value) ? value : String(value || '').split('|');
  return records.map((record) => Number(String(record).split(',')[0].trim()))
    .filter((templateId) => Number.isInteger(templateId) && templateId > 0);
}

function campaignSystemArmyPayload(campaignRows, campaignId) {
  const id = Number(campaignId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const rows = Array.isArray(campaignRows)
    ? campaignRows.filter((row) => Number(row.CampaignId) === id && Number(row.NodeState) !== 8)
    : [];
  if (!rows.length) return null;

  const collect = (field) => [...new Set(rows.flatMap((row) => templateIdsFromCampaignField(row[field])))]
    .sort((left, right) => left - right);
  return {
    heroTemplated: collect('Heros'),
    soldierTemplated: collect('Soldiers'),
  };
}

module.exports = {
  templateIdsFromCampaignField,
  campaignSystemArmyPayload,
};
