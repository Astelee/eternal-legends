'use strict';

const MAX_CURRENCY = 0x7fffffff;
const ENERGY_PER_CHARGE = 5;
const DEFAULT_TRANSFER_ENERGY_CAP = 200;
const DEFAULT_TRANSFER_ENERGY = 100;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function transferEnergySnapshot(account, { energyCap = DEFAULT_TRANSFER_ENERGY_CAP } = {}) {
  const currentState = account && account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  // Map-to-map travel uses the shipped client's 200-energy threshold. Preserve
  // any larger release-backed cap while migrating the old local 20-energy cap.
  const cap = Math.max(0, int(energyCap), int(currentState.transferEnergyCap));
  const currentEnergy = Math.min(cap, Math.max(0,
    int(currentState.transferEnergy, DEFAULT_TRANSFER_ENERGY)));
  return { currentEnergy, maxEnergy: cap };
}

function purchaseTransferEnergy(account, request, {
  pricePerFiveEnergy = 2,
  energyCap = DEFAULT_TRANSFER_ENERGY_CAP,
  minimumGrade = 80,
} = {}) {
  const currentState = account && account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  const { currentEnergy: energy, maxEnergy: cap } = transferEnergySnapshot(account, { energyCap });
  const payType = int(request && request.payType, -1);
  const reject = (reason, extra = {}) => ({
    ok: false,
    reason,
    currentEnergy: Math.min(energy, cap),
    maxEnergy: cap,
    ...extra,
  });

  if (!account) return reject('account-not-found');
  if (int(account.grade) < minimumGrade) return reject('transfer-gate-locked');
  if (payType !== 1 && payType !== 2) return reject('invalid-pay-type');
  if (!Number.isSafeInteger(Number(pricePerFiveEnergy)) || int(pricePerFiveEnergy, -1) < 0) {
    return reject('invalid-transfer-energy-price');
  }
  if (energy >= cap) return reject('transfer-energy-full');

  const chargeCount = Math.ceil((cap - energy) / ENERGY_PER_CHARGE);
  const cost = chargeCount * int(pricePerFiveEnergy);
  if (!Number.isSafeInteger(cost) || cost > MAX_CURRENCY) return reject('transfer-energy-price-out-of-range');

  let balens = Math.max(0, Math.min(MAX_CURRENCY, int(currentState.balens ?? currentState.point)));
  let boundBalens = Math.max(0, Math.min(MAX_CURRENCY, int(currentState.boundBalens ?? currentState.giftToken)));
  if (payType === 1) {
    if (balens < cost) return reject('insufficient-balens', { cost });
    balens -= cost;
  } else {
    const fromBound = Math.min(boundBalens, cost);
    const fromBalens = cost - fromBound;
    if (balens < fromBalens) return reject('insufficient-balens', { cost });
    boundBalens -= fromBound;
    balens -= fromBalens;
  }

  const currentEnergy = Math.min(cap, energy + chargeCount * ENERGY_PER_CHARGE);
  account.gameState = {
    ...currentState,
    balens,
    boundBalens,
    transferEnergy: currentEnergy,
    transferEnergyCap: cap,
  };
  return {
    ok: true,
    currentEnergy,
    maxEnergy: cap,
    chargeCount,
    cost,
    payType,
  };
}

module.exports = {
  DEFAULT_TRANSFER_ENERGY,
  DEFAULT_TRANSFER_ENERGY_CAP,
  ENERGY_PER_CHARGE,
  purchaseTransferEnergy,
  transferEnergySnapshot,
};
