# Battle Rating schema

This records the formulas verified against the user-provided official 4.1.7.0
client capture (`Pasted text.txt`, bundle version `4.1.7.0`, dated 2026-04-10)
and how the local server applies them. The capture includes the Character,
Guard, Rare Weapon, and Sylph rating calculators. A live official Cloud City
comparison on 2026-11-26 confirms the displayed Inventory and Character rating
are the same HeroInfo value; active Sylph and Guard ratings are displayed as
separate system values and are not added into Character Battle Rating.

The component equations below are verified. The live Inventory and Character
screens both showed 4,909,713 while the active Sylph showed 551,707 and the
Guard in battle showed 4,586,795. This confirms that
`HeroInfoMsg.fightingCapacity` is the displayed Inventory/Character rating;
`fightPower` and `FightCapacity` remain independent system ratings. The local
server now follows that boundary and does not add the latter two values to the
hero rating.

The 2026-12-02 official 4.2.0.3 capture adds 81 startup `ArmyMsg` snapshots
with the server-supplied `fightingCapacity` and nested `SimpleHeroInfoMsg`.
Directly applying the component equation below to the nested `total*` fields
does not reproduce that outer rating: 80 snapshots yield 4,926,115 from the
packet versus 9,770,478 from that substitution, and one yields 4,791,703
versus 9,508,358. This mismatch is diagnostic, not proof that the component
equation is wrong: the nested totals may not be the calculator's exact input
vector. It confirms the client receives the final rating from the server, but
does not establish the full server-side total formula or how to reconstruct it
from `SimpleHeroInfoMsg` alone. Treat that remaining composition as unverified.

A controlled socket/gem change in capture
`ccde0cff-6548-4f89-9a0a-e2d14aacdce4` isolated one component. Between the
baseline and final `ArmyMsg`, the only changed nested numeric property was
`totalMagicAttack`: 1,253,413 → 1,251,386. The server-supplied
`fightingCapacity` changed 4,926,115 → 4,923,987, a decrease of 2,128. This
matches exactly:

```text
floor(1.05 * 1,253,413) - floor(1.05 * 1,251,386) = 2,128
```

This strongly indicates the received `totalMagicAttack` is already the final
combat value for the rating term `floor(1.05 * MATK)`; applying
`totalPre.magicattack` (193%) to that nested total again double-scales it.
The follow-up capture (`a9b11144-6e30-42c2-932f-79b39c427a9a`) replaced that
gem with a Physical Attack gem. Although the gems were different levels, the
actual packet deltas are available: only
`totalPhyAttack` rose by 371 and `totalMagicAttack` fell by 2,027. The outer
rating fell by 1,757, exactly:

```text
371 + floor(1.05 * 1,251,386) - floor(1.05 * 1,253,413) = -1,757
```

This supports a direct 1:1 contribution from the final `totalPhyAttack` value
and confirms the earlier Magic Attack coefficient in this swap. Gem level
does not affect the inference because it uses the observed property deltas;
the other `SimpleHeroInfoMsg` numeric fields remained unchanged. This resolves
the PATK and MATK terms for these states, but the other rating components still
need isolated before/after changes. The prior-session EKey remains preserved
locally; this second capture was on the existing connection and did not
negotiate a new key.

A later MDEF-to-PDEF gem swap was captured in
`bebcfec7-c0fc-4321-9133-f353137240a8`. Compared with the preceding installed
gem state, only `totalPhyDefence` and `totalMagicDefence` changed:
PDEF 805,290 → 805,777 (+487), MDEF 1,038,152 → 1,036,073 (-2,079), while
`fightingCapacity` changed 4,924,358 → 4,922,766 (-1,592). The rating delta
equals the sum of those two observed stat deltas. This validates the net result
for this swap and is consistent with the component equation's 1:1 PDEF/MDEF
terms, but because both stats changed together it does not independently
measure either coefficient.

A same-stat PDEF gem replacement was isolated in capture
`caa9c70f-4be3-4635-92dc-53b96a3769ef`. Relative to the preceding installed
state, only `totalPhyDefence` changed (805,777 → 805,661, -116), and
`fightingCapacity` changed by the same amount (4,922,766 → 4,922,650, -116).
This independently confirms a direct 1:1 contribution for final PDEF in this
state. The following capture isolates MDEF separately.

The next capture (`e932f537-8503-4621-b3ce-8fc9040bd4bd`) isolated MDEF by
comparing the larger and smaller MDEF gems. PDEF stayed at 805,290; MDEF fell
from 1,038,152 to 1,036,739 (-1,413), and `fightingCapacity` fell from
4,924,358 to 4,922,945 (-1,413). No other nested numeric stat changed. This
independently confirms a direct 1:1 contribution for final MDEF in this state.

The HP gem sequence was captured in `8d30d11d-bc9d-4ea4-8507-da59be33796e`.
Comparing the Level 3 and Level 1 HP gem states, only `hp` and
`totalLive` changed (6,183,082 → 6,181,311, -1,771), while
`fightingCapacity` changed 4,922,851 → 4,922,497 (-354). The rating delta
matches exactly:

```text
floor(6,181,311 / 5) - floor(6,183,082 / 5) = -354
```

This independently confirms the `floor(totalLive / 5)` rating contribution.

A Crit/Force Hit change was isolated in capture
`a204916b-dcf6-43a2-9f52-4ce29ab16bff`. Relative to the preceding state,
only `totalForceHit` changed (27,717 → 26,759, -958), and
`fightingCapacity` changed 4,922,497 → 4,921,539 (-958). This confirms a
direct 1:1 rating contribution for final Force Hit in this state.

A Block/Parry change was isolated in capture
`ef4f6fa6-65a2-4642-a822-03f7d81614a7`. Only `totalParry` changed
(26,191 → 25,313, -878), and `fightingCapacity` changed 4,921,539 →
4,920,661 (-878). This confirms a direct 1:1 rating contribution for final
Parry in this state.

A Conat Army gem conversion sequence was captured in
`0a6e2249-43d3-4463-b11c-d288f4c75ee8`. The final snapshot versus the prior
state changed `totalConatArmy` by +24, `totalCaptain` by +24, and
`totalLive` by -1,090; other nested numeric fields were unchanged. Rating fell
by 194. The measured Live term accounts for -218 rating, leaving +24 from the
Conat Army change. With the captured Captain and Conat coefficients both 100%,
the client equation reduces this contribution to final `totalConatArmy`, so
the observation supports a direct 1:1 rating contribution for that value.

## Character

The inventory panel reads `HeroInfoMsg.fightingCapacity`. The client bundle has
a Character component calculator, but it does not calculate the final
inventory total. Its `BaseFightingCapacity` inputs come from the
`HeroInfoMsg.totalPre` object supplied by the server.

For a Character property vector `x` and rate vector `r = totalPre`, the client
first calculates:

```text
P  = floor(x.power       * r.power       / 100)
I  = floor(x.intel       * r.intel       / 100)
F  = floor(x.physi       * r.physi       / 100)
A  = floor(x.agility     * r.agility     / 100)
C  = floor(x.captain     * r.captain     / 100)
PA = floor((4*P + x.attack)             * r.attack       / 100)
MA = floor((4*I + x.magicattack)        * r.magicattack  / 100)
PD = floor((P + 4*A + x.defence)        * r.defence      / 100)
MD = floor((I + 4*A + x.magicdefence)  * r.magicdefence / 100)
HP = floor((20*F + x.live)              * r.live         / 100)
TR = floor((C + x.conat)                * r.conat        / 100)
FH = floor(x.forcehit                   * r.forcehit     / 100)
PR = floor(x.parry                      * r.parry        / 100)
```

Then:

```text
CharacterRating = PA + floor(1.05*MA) + PD + MD + floor(HP/5)
                + TR + FH + PR
                + 2*defensePenetration + criticalResistance + parryPenetration
                + 3*reduceResi
                + 2*(fireResi + waterResi + electResi + windResi + darkResi + lightResi)
```

The local server uses a saved per-account rate vector when one exists. The
official 4.2.0.3 runtime capture recorded the same 13 coefficient values on
two refreshes, so these now supply the local fallback. This is enough to apply
the captured Battle Rating math, but one official character cannot prove that
the server never varies the coefficients by character.

### Cross-check from `totalpre capture.txt`

The additional root capture is the official minified client bundle
[`bundle_release-0ca2961e90.js`](https://sqh5hw-cdn.wan.com/7road/js/bundle_release-0ca2961e90.js),
not an exported `HeroInfoMsg` or runtime `totalPre` object. Its embedded version
marker is 4.2.0.1 (dated 2026-11-12). It confirms that `readHeroRoleInfo` checks for
`e.totalPre` and copies each provided field into the existing
`BaseFightingCapacity` fields. The 4.2.0.3 class can hold 23 numeric
`BasePropertiesMsg` values, but the calculator reads only 13 of them as
coefficients: `power`, `agility`, `intel`, `physi`, `captain`, `attack`,
`defence`, `magicattack`, `magicdefence`, `live`, `conat`, `forcehit`, and
`parry`. The other 10 members are raw character attributes; penetration,
resistance, and element values are added directly from the player's property
vector, not used as `totalPre` rates. So 26 fields are not required for this
coefficient vector.

The live 4.2.0.3 runtime hook captured those 13 `e.totalPre` values four times
across two refreshes:

```text
power=100 agility=100 intel=100 physi=100 captain=100
attack=193 defence=193 magicattack=193 magicdefence=198 live=227
conat=100 forcehit=120 parry=123
```

The official `calculatePlayerFightCapacity` implementation confirms these are
the coefficients applied to the scaled character terms, while penetration,
resistance, and elemental stats come from the raw player vector. The packet
capture saw response code 150 (`U_C_SERIAL_ARMY`) carrying the startup model;
the client did not emit a separate code 113 in these refreshes. Runtime
`e.totalPre` was still observed, so the required coefficient set was recovered
without packet 113. Whether this vector is identical for every official
character remains unverified.

The values are carried in `army.SimpleHeroInfoMsg.totalPre`, protobuf field 73,
whose nested type is `BasePropertiesMsg`. Packet 113 is the standalone HeroInfo
response, but startup can also embed `SimpleHeroInfoMsg` in packet 150. Inspect
the embedded/runtime object rather than requiring a standalone 113.

The native General help gives these primary-attribute conversions:

```text
PATK += 4 * Strength       PDEF += 1 * Strength
PDEF += 4 * Armor          MDEF += 4 * Armor
MATK += 4 * Intellect      MDEF += 1 * Intellect
HP   += 20 * Endurance
```

The local HeroInfo payload now includes those conversions in its total combat
properties. The client and server rating calculations remove that embedded
portion and reapply the captured `totalPre` rates, preserving the original
Battle Rating while exposing the converted PATK/PDEF/MATK/MDEF/HP to the sheet
and battle system exactly once. `Crit` and `Block` map to HeroInfo `ForceHit`
and `Parry`, respectively; both are rate-scaled once by the matching
coefficients. `ParryResistance` is not a separate term in the Character
calculator; its direct rating term is `ParryPenetration`.

## Sylph

The official client derives the Sylph's base attributes as follows, where
`g = growthRate / 80`:

```text
strengthBase  = template.Power  + floor((grade - 1)*g)
intellectBase = template.Intel  + floor((grade - 1)*g)
staminaBase   = template.Physi  + floor((grade - 1)*g)
armorBase     = template.Armor  + floor((grade - 1)*g)
```

Using the Sylph's current final `strength`, `intellect`, `stamina`, and `armor`
and aptitude coefficients `coeStrength`, `coeIntellect`, `coeStamina`, and
`coeArmor`:

```text
PATK = floor(1.8*strength*coeStrength/1000)
MATK = floor(1.8*intellect*coeIntellect/1000)
PDEF = floor((0.9*armor*coeArmor + 0.9*strength*coeStrength)/1000)
MDEF = floor((0.9*armor*coeArmor + 0.9*intellect*coeIntellect)/1000)
HP   = floor(6*stamina*coeStamina/1000) + template.InitHp
SylphRating = ceil(700 + PATK + MATK + PDEF + MDEF + HP/5)
```

This is the exact client fallback `PetData.calculatefightPower`; when the
server supplies `fightingCapacity`, the client uses that value instead. The
official server-side formula for that supplied value is not present in the
capture. Ruby's local Sylph data showed why sending only the fallback was wrong
for the local server: its displayed PATK/MATK/PDEF/MDEF/HP matched the base
values plus `bagAttack`, `bagMagicattack`, `bagDefence`, `bagMagicdefence`, and
`bagLiving` exactly. The local server therefore generates its supplied rating
from those same complete displayed combat values:

```text
PATK = base PATK + bagAttack
MATK = base MATK + bagMagicattack
PDEF = base PDEF + bagDefence
MDEF = base MDEF + bagMagicdefence
HP   = base HP + bagLiving
SylphRating = ceil(700 + PATK + MATK + PDEF + MDEF + HP/5)
```

For Ruby's active Odin, this gives 1,041,061 from the currently saved base
attributes, aptitudes, equipment, and artifact totals, instead of 4,646 from
the fallback-only value. This local server rating follows the visible stat
aggregation; the official server-side implementation remains unverified.

## Guard

For each Guard, the official client builds resonance values from the selected
star row. For each `AttrResonance` pair `(type, amount)`:

```text
resonanceValue = floor(Resonance * amount * playerAttribute(type) / 100000000)
```

Type 6 and type 8 both use the higher of player PATK and MATK. The client also
subtracts the equipped player Rare Weapon contribution for that property using
`floor(baseFightingCapacity[type] * rareWeaponProperty / 100)` before applying
resonance. `baseFightingCapacity` is populated from `totalPre`. Type 4 and type
5 both read player Physique in this Guard calculation.

For each resonant combat property 6 through 13, the Guard adds the resonance
value, equipment base and per-level values, and active talent expertise
attributes. It then applies the summed expertise percentage buff and divides
Live (type 10) by five:

```text
combatProperty = resonanceValue + equipmentValue + expertiseAttribute
combatProperty += trunc(combatProperty * expertiseBuffPercent / 100)
LiveContribution = floor(combatProperty / 5)  // only for type 10
```

Element resonance contributes `2*value` for each resistance and `3*value` for
Resistance Reduction (type 20). The official Guard total is:

```text
GuardRating = sum(combat contributions for resonant types 6..13)
            + sum(2*element resistance values)
            + 3*ResistanceReduction
            + sum(guardFightingCapacity for Rare Weapons assigned to this Guard)
```

Each assigned Rare Weapon first combines its upgrade `ProId` and template
`Starpro` values. Socketed Rare Weapons contribute
`floor(donorProperty * AttrPercent / 100)` using the assigned weapon's hole
level, socket number, and profile. For a weapon assigned to a Guard, its
`guardFightingCapacity` is the Guard formula applied to that combined property
map:

```text
Attack + MagicAttack + Defence + MagicDefence + floor(Live/5)
+ Conat + ForceHit + Parry
+ 2*DefensePenetration + CriticalResistance + ParryPenetration
+ 3*ResistanceReduction + 2*sum(element resistances)
```

For completeness, the Rare Weapon's own displayed `fightingCapacity` uses a
different calculator. In addition to the same flat combat terms above, it adds
`5*Power + 8*Agility + 5*Intellect + 4*Physique`, then floors the sum. Those
four weighted base stats are not part of the weapon's Guard capacity.

The local Guard calculation now includes Rare Weapons assigned by Guard ID,
uses the official PATK/MATK max for resonance, and excludes star activation and
handbook display attributes that the official `getGuardFight` formula does not
add to the Guard's own rating. The 4.1.7.0 client returns the last Guard marked
`isFight` while iterating its active Guard collection; the local server selects
the first. They agree when one Guard is active, which is the expected formation
invariant, but this edge case differs if corrupted data marks multiple Guards
active.

## Verification boundary

| Component | 4.1.7.0 equation verified | Local implementation | Remaining dependency |
|---|---|---|---|
| Character | Yes, including the 13 rate coefficients, per-stage floors, and rating weights | Matches the captured calculator using the captured 13-value fallback | Confirm whether the coefficient vector is shared across official characters; compare Ruby's local property vector against the reference |
| Sylph | Yes, including grade growth and `ceil(700 + ...)` fallback | Matches the captured fallback | Official current Sylph attributes/aptitudes or server `fightPower` |
| Guard | Yes, including resonance, equipment, expertise, element weights, Rare Weapon correction, and assigned weapon capacity | Matches when one Guard is active and inputs match | Live Guard data, Rare Weapon properties, and base capacity values |
| Inventory/Character Battle Rating | Live official panels show it equals `HeroInfoMsg.fightingCapacity`; component ratings remain separate | Character rating only; active Sylph and Guard capacities are not added | Confirm whether the captured 13 coefficients vary between official characters |

The component math is verified against 4.1.7.0, but the complete official
Battle Rating schema and an exact Ruby/local total are not. Do not describe the
local summed total as official-exact until the composition rule and live input
values are captured.

## Screenshot comparison

The supplied screenshots show Elida's MATK at 1,251,799 and Ruby's at 471,392,
a 780,407 difference, while Ruby's displayed overall rating is 4,631,355
higher. The displayed MATK alone cannot be converted to an exact rating delta:
the calculator also applies the raw intellect and magic-attack inputs with the
captured 193% coefficient. The screenshots do not include Elida's full raw
property vector, Sylph, Guard, or Rare Weapon data, so they cannot reproduce
both official totals exactly.
