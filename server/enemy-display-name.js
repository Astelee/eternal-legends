'use strict';

// Enemy hero display names (Cylon Twins, Diego's report 2026-12-30).
//
// The battle payload named every enemy hero after the campaign node
// (node.NodeName_en — "[Symbiosis] Ice Spirit Cylon" for both twins),
// so the two Cylon twins were indistinguishable in the fight: same
// name in the scene, same name on the aggregated boss bar, and nothing
// saying which twin is immune to what. The official 4.2 data DOES
// carry the per-twin name in Portuguese — but split across two fields
// that swap between maps:
//
//   normal   3141: TemplateName "Água Gêmea" / AddName "Imunidade Física - Cylon"
//   normal   3142: TemplateName "Água Gêmea" / AddName "Imune à Magia - Cylon"
//   nightmare 4131: TemplateName "Imunidade Física - Cylon" / AddName "Água Gêmea"
//   nightmare 4132: TemplateName "Imune à Magia - Cylon" / AddName "Água Gêmea"
//   hell     221321/221322: TemplateName "Imunidade Física - Cylon" /
//     "Imune à Magia - Cylon", AddName "[Água]"
//
// The rule below is general, not Cylon-only: prefer whichever of
// TemplateName / AddName names the immunity (the /imunidade|imune/i
// test), else the template's own name, else the node's localized name.
// That also fixes every other boss that showed English in battle while
// the map showed Portuguese (Wulfgar, Tollo, Sam, ...): their
// TemplateName_pt IS their name.
//
// The client renders the in-scene label from the hero's nickName and
// the top-bar title from the client's own template AddName ("<" +
// AddNameLang + ">"), so on the nightmare/hell maps the bar reads
// exactly like the original ("<Água Gêmea> Imunidade Física -
// Cylon"); on the normal map the title duplicates the name
// ("<Imunidade Física - Cylon> Imunidade Física - Cylon") because the
// client's AddName there IS the immunity name — a cosmetic wart of the
// official data, not something the server can fix without renaming
// the template. The aggregated single boss bar is the mobile client's
// design (it sums both twins' HP); per-twin identity lives in the
// in-scene labels and the portrait ("bonequinho") detail panel.

const IMMUNITY_NAME_RE = /imunidade|imune|immune|immunity/i;
// Generic template names that name nobody (e.g. "多人" = "multiplayer"
// on some pawn templates): never use them as a display name.
const GENERIC_TEMPLATE_NAMES = new Set(['多人', '多人 ', '']);

function cleanName(value) {
  const name = String(value || '').trim();
  return name && !GENERIC_TEMPLATE_NAMES.has(name) ? name : '';
}

function pickName(template, node, suffix) {
  const templateName = cleanName(template && template[`TemplateName_${suffix}`]);
  const addName = cleanName(template && template[`AddName_${suffix}`]);
  if (IMMUNITY_NAME_RE.test(templateName)) return templateName;
  if (IMMUNITY_NAME_RE.test(addName)) return addName;
  if (templateName) return templateName;
  if (addName) return addName;
  return cleanName(node && node[`NodeName_${suffix}`])
    || cleanName(node && node.NodeName)
    || cleanName(node && node.NodeName_en)
    || (suffix === 'pt' ? 'Wulfgar' : 'Wulfgar');
}

// { pt, en } display names for one enemy hero template on one node.
function enemyHeroDisplayName(template, node) {
  return {
    pt: pickName(template, node, 'pt'),
    en: pickName(template, node, 'en'),
  };
}

module.exports = { enemyHeroDisplayName };
