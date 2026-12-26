'use strict';

const BOOLEAN_SETTING_TYPES = new Set(Array.from({ length: 17 }, (_, index) => index + 1));
const SHORTCUT_SETTING_TYPES = new Set([18, 19]);
const STRING_SETTING_TYPES = new Set([18, 19, 20]);
const MAX_PLAYER_SETTING_VALUE_BYTES = 256;

function settingObject(gameState) {
  const settings = gameState && gameState.playerSettings;
  return settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
}

function savedPlayerSettingPayload(gameState, optType) {
  const type = Number(optType);
  if (!Number.isInteger(type) || type < 1 || type > 20) return null;
  const saved = settingObject(gameState)[String(type)];
  if (!saved || typeof saved !== 'object') return null;
  const result = Number(saved.result);
  const value = String(saved.value ?? '');
  if (![0, 1].includes(result) || Buffer.byteLength(value, 'utf8') > MAX_PLAYER_SETTING_VALUE_BYTES) return null;
  return { optType: type, result, value };
}

function normalizePlayerSettingRequest(request) {
  const optType = Number(request && request.optType);
  const result = Number(request && request.result);
  if (!Number.isInteger(optType) || optType < 1 || optType > 20) {
    return { ok: false, reason: 'invalid-setting-type', optType: null };
  }
  if (![0, 1].includes(result)) {
    return { ok: false, reason: 'invalid-setting-result', optType };
  }

  if (BOOLEAN_SETTING_TYPES.has(optType)) {
    return { ok: true, setting: { optType, result, value: '' } };
  }
  if (!STRING_SETTING_TYPES.has(optType)) {
    return { ok: false, reason: 'unsupported-setting-type', optType };
  }

  const value = String(request && request.value || '');
  if (Buffer.byteLength(value, 'utf8') > MAX_PLAYER_SETTING_VALUE_BYTES
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    return { ok: false, reason: 'invalid-setting-value', optType };
  }
  if (SHORTCUT_SETTING_TYPES.has(optType) && value !== '') {
    const shortcuts = value.split(',');
    if (shortcuts.length > 7
      || shortcuts.some((shortcut) => !/^[1-9]\d{0,2}$/u.test(shortcut))
      || new Set(shortcuts).size !== shortcuts.length) {
      return { ok: false, reason: 'invalid-shortcut-list', optType };
    }
  }
  return { ok: true, setting: { optType, result, value } };
}

function applyPlayerSetting(gameState, request) {
  const normalized = normalizePlayerSettingRequest(request);
  if (!normalized.ok) {
    const saved = normalized.optType === null ? null
      : savedPlayerSettingPayload(gameState, normalized.optType);
    return {
      ...normalized,
      gameState,
      response: saved || {
        optType: normalized.optType || 0,
        result: 0,
        value: '',
      },
    };
  }

  const settings = {
    ...settingObject(gameState),
    [String(normalized.setting.optType)]: {
      result: normalized.setting.result,
      value: normalized.setting.value,
    },
  };
  return {
    ok: true,
    setting: normalized.setting,
    gameState: { ...(gameState || {}), playerSettings: settings },
    response: normalized.setting,
  };
}

function savedPlayerSettings(gameState) {
  return Object.keys(settingObject(gameState))
    .map(Number)
    .filter((type) => Number.isInteger(type) && type >= 1 && type <= 20)
    .sort((left, right) => left - right)
    .map((type) => savedPlayerSettingPayload(gameState, type))
    .filter(Boolean);
}

module.exports = {
  MAX_PLAYER_SETTING_VALUE_BYTES,
  applyPlayerSetting,
  normalizePlayerSettingRequest,
  savedPlayerSettingPayload,
  savedPlayerSettings,
};
