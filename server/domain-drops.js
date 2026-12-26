'use strict';

const { selectDropItemsById } = require('./campaign-drops');

const DATA_STATUS = 'mapped-secret-event-option-drop-chain';

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function integer(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function idSet(value) {
  const source = Array.isArray(value) ? value : String(value || '').split(',');
  return new Set(source.map((entry) => integer(entry, 0)).filter((entry) => entry > 0));
}

function selectWeighted(rowsToSelect, random = Math.random) {
  const candidates = rows(rowsToSelect).filter((row) => Number(row && row.Random) > 0
    && Number.isFinite(Number(row.Random)));
  const totalWeight = candidates.reduce((total, row) => total + Number(row.Random), 0);
  if (!candidates.length || totalWeight <= 0) return null;
  const unit = Math.min(0.999999999999, Math.max(0, Number(random()) || 0));
  const target = unit * totalWeight;
  let accumulated = 0;
  return candidates.find((row) => {
    accumulated += Number(row.Random);
    return target < accumulated;
  }) || candidates[candidates.length - 1];
}

function domainEventOptions(event, optionRows) {
  if (!event) return [];
  return [1, 2, 3].map((slot) => Number(event[`Option${slot}`]) || 0)
    .filter((optionId) => optionId > 0)
    .map((optionId) => rows(optionRows).find((row) => Number(row.OptionId) === optionId))
    .filter(Boolean);
}

function selectDomainEvent(secretId, layer, {
  secretRows, eventRandomRows, eventRows, optionRows, grade = 0,
  maxLayer = 0, treasures = [], random = Math.random,
} = {}) {
  const normalizedSecretId = integer(secretId, -1);
  const normalizedLayer = integer(layer, -1);
  const secret = rows(secretRows).find((row) => Number(row.SecretId) === normalizedSecretId);
  if (!secret || normalizedLayer < 1 || normalizedLayer > Number(secret.MaxLayer)) return null;

  const ownedTreasures = idSet(treasures);
  const eligible = rows(eventRandomRows).filter((row) => (
    Number(row.SecretId) === normalizedSecretId
    && Number(row.Layer) === normalizedLayer
    && Number(row.Random) > 0
    && (Number(row.NeedGrade) <= 0 || Number(row.NeedGrade) <= integer(grade))
    && (Number(row.NeedMaxLayer) <= 0 || Number(row.NeedMaxLayer) <= integer(maxLayer))
    && (Number(row.NeedTreasure) <= 0 || ownedTreasures.has(Number(row.NeedTreasure)))
  ));
  const randomRow = selectWeighted(eligible, random);
  if (!randomRow) return null;
  const event = rows(eventRows).find((row) => Number(row.EventId) === Number(randomRow.EventId));
  if (!event) return null;
  return {
    secret,
    layer: normalizedLayer,
    randomRow,
    event,
    options: domainEventOptions(event, optionRows),
  };
}

function resolveDomainOption(optionId, {
  optionRows, dropItems, event = null, random = Math.random, selectionOptions = {},
} = {}) {
  const normalizedOptionId = integer(optionId, -1);
  if (normalizedOptionId <= 0) return null;
  const option = rows(optionRows).find((row) => Number(row.OptionId) === normalizedOptionId);
  if (!option) return null;
  if (event && !domainEventOptions(event, optionRows)
    .some((candidate) => Number(candidate.OptionId) === normalizedOptionId)) return null;

  // Type 1 / DropType 1 is the release's item reward path. Type 2 options
  // mutate domain treasure progression and must be processed by the domain
  // state handler; they are deliberately not converted into guessed items.
  if (Number(option.Type) !== 1 || Number(option.DropType) !== 1
    || !Number.isSafeInteger(Number(option.DropId)) || Number(option.DropId) <= 0) {
    return { option, drops: [], stateOnly: Number(option.Type) === 2 };
  }
  const drops = selectDropItemsById(option.DropId, dropItems, random, selectionOptions);
  return drops === null ? null : { option, drops, stateOnly: false };
}

module.exports = {
  DATA_STATUS,
  selectDomainEvent,
  domainEventOptions,
  resolveDomainOption,
};
