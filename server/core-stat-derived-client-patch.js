'use strict';

function patchCoreStatDerivedClientBundle(source) {
  if (typeof source !== 'string' || !source) {
    throw new Error('The 4.2 client bundle source is empty');
  }

  const methodStart = 'calculatePlayerFightCapacity(t){';
  const methodEnd = '}calculateGuardFightCapacity(t){';
  const starts = source.split(methodStart).length - 1;
  if (starts !== 1) {
    throw new Error(`Expected one player fight-capacity method, found ${starts}`);
  }

  const start = source.indexOf(methodStart);
  const boundary = source.indexOf(methodEnd, start);
  if (boundary < 0) throw new Error('Could not find the player fight-capacity boundary');

  const current = source.slice(start, boundary + 1);
  const idempotentSignature = 'r=Math.floor((t.attack+(e-t.power)*this.attackRate)';
  if (current.includes(idempotentSignature)) return source;
  if (!current.includes('(e*this.attackRate+t.attack)*this.baseInfo.attack/100')
    || !current.includes('(i*this.magicAttackRate+t.magicattack)*this.baseInfo.magicattack/100')
    || !current.includes('(e+n*this.defenceRate+t.defence)*this.baseInfo.defence/100')
    || !current.includes('(i+n*this.defenceRate+t.magicdefence)*this.baseInfo.magicdefence/100')
    || !current.includes('(s*this.liveRate+t.live)*this.baseInfo.live/100')) {
    throw new Error('The 4.2 player fight-capacity formula does not match the verified source');
  }

  // The server now includes primary-attribute conversions in the combat
  // totals. Subtract those raw additions and reapply the captured totalPre
  // rates so the client preserves the original rating without double-counting.
  const patchedMethod = 'calculatePlayerFightCapacity(t){let e=Math.floor(t.power*this.baseInfo.power/100),i=Math.floor(t.intel*this.baseInfo.intel/100),s=Math.floor(t.physi*this.baseInfo.physi/100),n=Math.floor(t.agility*this.baseInfo.agility/100),a=Math.floor(t.captain*this.baseInfo.captain/100),r=Math.floor((t.attack+(e-t.power)*this.attackRate)*this.baseInfo.attack/100),o=Math.floor((t.magicattack+(i-t.intel)*this.magicAttackRate)*this.baseInfo.magicattack/100),h=Math.floor((t.defence+(e-t.power)+(n-t.agility)*this.defenceRate)*this.baseInfo.defence/100),l=Math.floor((t.magicdefence+(i-t.intel)+(n-t.agility)*this.defenceRate)*this.baseInfo.magicdefence/100),d=Math.floor((t.live+(s-t.physi)*this.liveRate)*this.baseInfo.live/100),c=Math.floor((a*this.conatRate+t.conat)*this.baseInfo.conat/100),_=Math.floor(this.forcehitRate*t.forcehit*this.baseInfo.forcehit/100),u=Math.floor(this.parryRate*t.parry*this.baseInfo.parry/100),p=0;return p+=2*t.defensePenetration,p+=1*t.criticalResistance,p+=1*t.parryPenetration,p+=3*t.reduceResi,p+=2*t.waterResi,p+=2*t.fireResi,p+=2*t.electResi,p+=2*t.windResi,p+=2*t.darkResi,p+=2*t.lightResi,r+Math.floor(1.05*o)+h+l+Math.floor(d/5)+c+_+u+p}';
  return source.slice(0, start) + patchedMethod + source.slice(boundary + 1);
}

module.exports = { patchCoreStatDerivedClientBundle };
