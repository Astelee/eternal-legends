'use strict';

// 4.2 official Hot Events references and reward contracts observed in
// decrypted 4475/4476 packets. Where the source only showed a panel or paid
// flow, keep it display-only until its settlement contract is known.
//
// Display language is pt-BR: the game client shows the reference name and
// description (via the Admin calendar seed and the Hot Events feed) directly,
// and the rest of the interface is already Portuguese. The English names are
// kept in OFFICIAL_EVENT_LEGACY_ENGLISH below only for the one-time rename
// migration of calendar rows seeded before the translation.
const OFFICIAL_EVENT_REFERENCES = Object.freeze([
  ['solar-divine-tree', 'Árvore Divina do Sol / Árvore do Sol Ardente', 'Official tree observations; possible GoldenTree UI / C_BOTTLE_OP (8604) match',
    'A sessão oficial mostrou uma entrada da Árvore Divina do Sol e um painel com prévia de tesouro, ascensão, registros e sorteio. Não há tabela oficial de prêmios, janela de ativação ou liquidação.'],
  ['arcane-feast', 'Banquete Arcano', 'Official Hot Events panel; multiplexed route 142',
    'A rota 142 envia os modelos nativos de receita, tarefa e progresso; as receitas cobrem os nove pares de três moldes e três ingredientes, e os resgates de progresso/tarefa e as ofertas de ingrediente resolvem por personagem. Quatro pares, a ordem do quadro e as recompensas de baú 5/7/9 são confirmadas por print; os demais pares seguem a matriz de modelos de comida do catálogo.'],
  ['angels-blessing', 'Bênção do Anjo / Bênção Angélica', 'Official Hot Events panel; client route 9645/131 (AngelBlessingOpReq)',
    'O painel oficial confirma níveis pagos de Balens e sorteios, mas não há direito de pagamento, prêmios ou liquidação local.'],
  ['recharge-gift-pack', 'Pacote de Presente de Recarga', 'Official Hot Events panel, 2026-11-29',
    'Evento de recarga cumulativa com oito marcos de Balens durante o ciclo. As recompensas dos marcos ainda não foram configuradas.'],
  ['special-exchange-ii', 'Troca Especial II', 'Official Hot Events panel, 2026-11-29',
    'A oferta troca 25 Penas de Ouro Negro por 10 Varinhas Douradas (item 208022), até 2 vezes. Cada troca consome o item listado.'],
  ['light-up-wartune', 'Ilumine Wartune', 'Official Hot Events panel, 2026-11-29',
    'Alcance o nível 1–160 durante o evento para resgatar esta recompensa uma vez.'],
  ['stamina-consumption', 'Consumo de Vigor', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Limites do evento: 150, 300 e 450 de vigor gasto. O vigor gasto atualiza o contador deste evento.'],
  ['solo-arena', 'Arena Solo · Evento Especial', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Limites do evento: 3, 5 e 8 desafios da Arena Solo concluídos. Os desafios concluídos avançam o contador deste evento.'],
  ['defeat-riotous-sylph-elite', 'Derrote a Sílfide Elite Tumultuada', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Vitórias contra encontros seniores do Atol dos Silfos avançam o contador deste evento.'],
  ['dragon-tattoo-upgrade', 'Aprimoramento de Tatuagem de Dragão', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Limites do evento: 20, 50, 100 e 200 aprimoramentos de tatuagem bem-sucedidos. Aprimoramentos normais e avançados contam.'],
  ['clothing-devour', 'Devoração de Trajes', 'Official Hot Events sidebar, full scan 2026-11-29',
    'Devore trajes para ganhar EXP de moda; o progresso da devoração avança o contador deste evento.'],
  ['black-gold-quill-pen', 'Pena de Ouro Negro', 'Official Hot Events sidebar, full scan 2026-11-29',
    'As trocas usam a Pena de Ouro Negro (item 2126907) como custo e o segundo item listado como recompensa.'],
]);

function taskPackage(id, threshold, rewards) {
  return Object.freeze({
    id, threshold,
    condition: Object.freeze({ id: 0, value: 0, bak: 0, bak2: 0, bak3: 0, bak4: 0 }),
    rewards: Object.freeze(rewards.map(([itemId, count]) => Object.freeze({ itemId, count, isBind: true }))),
    limit: 1,
  });
}
function progressPackage(id, conditionId, threshold, rewards) {
  return Object.freeze({
    ...taskPackage(id, threshold, rewards),
    condition: Object.freeze({ id: conditionId, value: threshold, bak: 0, bak2: 0, bak3: 0, bak4: 0 }),
  });
}
function exchangePackage(id, costItemId, costCount, purchaseLimit, rewardItemId, rewardCount) {
  return Object.freeze({
    id, threshold: 0, costItemId, costCount, limit: purchaseLimit,
    condition: Object.freeze({ id: 11, value: costCount, bak: costItemId, bak2: purchaseLimit, bak3: 0, bak4: 0 }),
    offerItems: Object.freeze([Object.freeze({ itemId: costItemId, count: costCount, isBind: true }), Object.freeze({ itemId: rewardItemId, count: rewardCount, isBind: true })]),
    rewards: Object.freeze([Object.freeze({ itemId: rewardItemId, count: rewardCount, isBind: true })]),
  });
}
const OFFICIAL_HOT_EVENT_RULES = Object.freeze({
  'arcane-feast': Object.freeze({ nativePanelOnly: true }),
  'recharge-gift-pack': Object.freeze({
    activeType: 99999, progressKey: 'recharge-balens',
    packages: Object.freeze([
      progressPackage('recharge-099', 99999, 100, []),
      progressPackage('recharge-199', 99999, 200, []),
      progressPackage('recharge-499', 99999, 500, []),
      progressPackage('recharge-999', 99999, 1000, []),
      progressPackage('recharge-1999', 99999, 2000, []),
      progressPackage('recharge-2999', 99999, 3000, []),
      progressPackage('recharge-4999', 99999, 5000, []),
      progressPackage('recharge-9999', 99999, 10000, []),
    ]),
  }),
  'stamina-consumption': Object.freeze({
    activeType: 505, progressKey: 'stamina-spent',
    packages: Object.freeze([
      progressPackage('stamina-150', 505, 150, [[2126907, 1], [-100, 150000], [4020003, 1], [208101, 200]]),
      progressPackage('stamina-300', 505, 300, [[2126907, 1], [-100, 250000], [3020010, 2], [208101, 300]]),
      progressPackage('stamina-450', 505, 450, [[2126906, 1], [208009, 10], [2125147, 2], [208101, 500]]),
    ]),
  }),
  'solo-arena': Object.freeze({
    activeType: 26, progressKey: 'solo-arena-challenges',
    packages: Object.freeze([
      progressPackage('solo-arena-3', 26, 3, [[2126907, 1], [-100, 250000], [2127004, 1], [208101, 200]]),
      progressPackage('solo-arena-5', 26, 5, [[2126907, 1], [208009, 10], [208052, 1], [208101, 300]]),
      progressPackage('solo-arena-8', 26, 8, [[2126907, 1], [-100, 350000], [2126219, 1], [208101, 500]]),
    ]),
  }),
  'defeat-riotous-sylph-elite': Object.freeze({
    activeType: 194, progressKey: 'sylph-atoll-senior-wins',
    packages: Object.freeze([
      progressPackage('sylph-elite-1', 194, 1, [[2126907, 1], [208001, 5], [2271001, 10], [208101, 200]]),
      progressPackage('sylph-elite-3', 194, 3, [[2126907, 1], [-100, 250000], [208017, 2], [208101, 300]]),
      progressPackage('sylph-elite-5', 194, 5, [[2126906, 1], [-100, 350000], [208052, 1], [208101, 500]]),
    ]),
  }),
  'dragon-tattoo-upgrade': Object.freeze({
    activeType: 509, progressKey: 'dragon-tattoo-upgrades',
    packages: Object.freeze([
      progressPackage('tattoo-20', 509, 20, [[2126907, 2], [-100, 150000]]),
      progressPackage('tattoo-50', 509, 50, [[2126907, 3], [-100, 200000], [2125057, 15]]),
      progressPackage('tattoo-100', 509, 100, [[2126907, 4], [-100, 250000], [208020, 1]]),
      progressPackage('tattoo-200', 509, 200, [[2126907, 6], [-100, 400000], [2032201, 1]]),
    ]),
  }),
  'clothing-devour': Object.freeze({
    activeType: 501, progressKey: 'clothing-devour-exp',
    packages: Object.freeze([
      progressPackage('devour-500', 501, 500, [[2126907, 3], [-100, 150000]]),
      progressPackage('devour-1500', 501, 1500, [[2126907, 4], [-100, 200000], [2131181, 1]]),
      progressPackage('devour-2500', 501, 2500, [[2126907, 5], [-100, 250000], [2131181, 1]]),
      progressPackage('devour-4000', 501, 4000, [[2126907, 6], [-100, 400000], [2126203, 10]]),
    ]),
  }),
  'special-exchange-ii': Object.freeze({
    activeType: 10, packages: Object.freeze([
      exchangePackage('special-exchange-ii-1', 2126907, 25, 2, 208022, 10),
    ]),
  }),
  'black-gold-quill-pen': Object.freeze({
    activeType: 10, exchangeCurrencyId: 2126907, packages: Object.freeze([
      exchangePackage('quill-01', 2126907, 150, 2, 2125073, 1),
      exchangePackage('quill-02', 2126907, 65, 2, 2125062, 1),
      exchangePackage('quill-03', 2126907, 27, 50, 2273201, 1),
      exchangePackage('quill-04', 2126907, 15, 50, 9020001, 75),
      exchangePackage('quill-05', 2126907, 15, 15, 9020002, 6),
      exchangePackage('quill-06', 2126907, 150, 5, 2125087, 20),
      exchangePackage('quill-07', 2126907, 45, 10, 208020, 1),
      exchangePackage('quill-08', 2126907, 20, 80, 208024, 20),
      exchangePackage('quill-09', 2126907, 10, 60, 4010001, 1),
      exchangePackage('quill-10', 2126907, 20, 5, 2060031, 1),
      exchangePackage('quill-11', 2126907, 5, 20, 2030102, 1),
      exchangePackage('quill-12', 2126907, 36, 30, 2131140, 1),
      exchangePackage('quill-13', 2126907, 1, 150, 208027, 1),
      exchangePackage('quill-14', 2126907, 10, 60, 208014, 100),
      exchangePackage('quill-15', 2126907, 1, 0, 2030101, 50),
    ]),
  }),
  'light-up-wartune': Object.freeze({
    activeType: 45,
    minGrade: 1,
    maxGrade: 160,
    activeDetail: 'Alcance o nível 1–160 durante o evento para resgatar esta recompensa uma vez.',
    conditionDetail: 'Disponível uma vez por personagem enquanto estiver no nível 1–160 durante o evento.',
    packages: Object.freeze([
      Object.freeze({ id: 'light-up-level-reward', limit: 1,
        condition: Object.freeze({ id: 45, value: 1, bak: 160, bak2: 0, bak3: 0, bak4: 0 }),
        rewards: Object.freeze([[2125100, 1], [2125062, 1], [2030503, 1], [2030102, 3], [2125090, 3], [2060014, 1], [2124070, 1]]
          .map(([itemId, count]) => Object.freeze({ itemId, count, isBind: true }))) }),
    ]),
  }),
});

const OFFICIAL_HOT_EVENTS = Object.freeze(OFFICIAL_EVENT_REFERENCES
  .filter((entry) => entry[0] !== 'solar-divine-tree')
  .map((entry) => Object.freeze({
    id: entry[0], name: entry[1],
    ...(OFFICIAL_HOT_EVENT_RULES[entry[0]] || {}),
  })));

const officialHotEventSourceId = (id) => 'local-hot-official-' + String(id || '');
const officialHotEventIds = new Set(OFFICIAL_HOT_EVENTS.map((event) => officialHotEventSourceId(event.id)));

// Legacy English display names (before the pt-BR translation, Jan 2 2027).
// Used only by the one-time rename migration of Admin calendar rows seeded
// with the English defaults: a row is renamed only when its current name
// still equals the legacy English name, so an Admin-edited name is never
// touched. Keyed by the official event id.
const OFFICIAL_EVENT_LEGACY_ENGLISH_NAMES = Object.freeze({
  'solar-divine-tree': 'Solar Divine Tree / Blazing Sun Tree',
  'arcane-feast': 'Arcane Feast',
  'angels-blessing': 'Angel’s Blessing / Angelic Benediction',
  'recharge-gift-pack': 'Recharge Gift Pack',
  'special-exchange-ii': 'Special Exchange II',
  'light-up-wartune': 'Light Up Wartune',
  'stamina-consumption': 'Stamina Consumption',
  'solo-arena': 'Solo Arena · Hot Event',
  'defeat-riotous-sylph-elite': 'Defeat Riotous Sylph Elite',
  'dragon-tattoo-upgrade': 'Dragon Tattoo Upgrade',
  'clothing-devour': 'Clothing Devour',
  'black-gold-quill-pen': 'Black Gold Quill Pen',
});

module.exports = {
  OFFICIAL_EVENT_REFERENCES,
  OFFICIAL_HOT_EVENTS,
  OFFICIAL_HOT_EVENT_RULES,
  OFFICIAL_EVENT_LEGACY_ENGLISH_NAMES,
  officialHotEventSourceId,
  officialHotEventIds,
};
