'use strict';

const { parsePackItems } = require('./vip-system');
const { scheduleOccurrence } = require('./realm-day-clock');

// This is the local, release-catalog roster. Catalog rows do not carry the
// official server's activation state, so all known package groups are listed
// together without synthetic hourly windows.
// Hot Events schedule rows use the client's generic activity renderer (type 0).
// Type 166 is TYPE_CUMULATIVE_RECHARGE_DAY and routes to the Daily Recharge
// screen, whose day-index controller is incompatible with Hot Events packs.
const HOT_EVENT_VIEW_TYPE = 0;

const HOT_EVENT_GROUPS = Object.freeze([
  {
    activeType: 131,
    key: 'angel-guardian-gifts',
    title: 'Pacotes de Presente do Anjo Guardião',
    order: 1,
    allowEmptyReward: true,
  },
  { activeType: 141, key: 'wish-recruitment', title: 'Presentes do Recrutamento de Desejos', order: 2, calendarManaged: true },
  { activeType: 150, key: 'return-gifts', title: 'Presentes de Retorno', order: 3 },
  { activeType: 1001, key: 'covenant-gifts', title: 'Presentes do Pacto', order: 4, calendarManaged: true },
  {
    activeType: 1002,
    key: 'season-battle-pass',
    title: 'Passe de Batalha da Temporada',
    order: 5,
    allowEmptyReward: true,
  },
  {
    activeType: 1003,
    key: 'guard-recruitment-order',
    title: 'Ordem de Recrutamento de Guarda',
    order: 6,
    allowEmptyReward: true,
  },
  {
    activeType: 1004,
    key: 'return-battle-pass',
    title: 'Passe de Batalha de Retorno',
    order: 7,
    allowEmptyReward: true,
  },
]);

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

// The bundled Hot Events parser slices fields using this exact escaped format.
function formatHotEventClientDate(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const pad = (part) => String(part).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function purchaseCount(gameState = {}, row = {}) {
  const activeType = int(row.ActiveType);
  const issue = int(row.Issue);
  const id = int(row.Id);
  const calendarSuffix = String(row.CalendarCycleKey || '').trim();
  if (String(row.ProductId || '').trim()) {
    const lifetime = gameState.localShopPurchases && gameState.localShopPurchases.lifetime || {};
    const baseKey = `8:${activeType}:${issue}:${id}`;
    return Math.max(0, int(lifetime[calendarSuffix ? `${baseKey}:calendar:${calendarSuffix}` : baseKey]));
  }
  const claims = gameState.hotEventPanelClaims && typeof gameState.hotEventPanelClaims === 'object'
    ? gameState.hotEventPanelClaims : {};
  const baseKey = `${activeType}:${issue}:${id}`;
  return Math.max(0, int(claims[calendarSuffix ? `${baseKey}:calendar:${calendarSuffix}` : baseKey]));
}

function packageLimit(row = {}) {
  if (row.Unlimited === true) return 0;
  if (int(row.ActiveType) === 1002) return 1;
  const configured = int(row.PurchaseLimit, 0);
  return String(row.ProductId || '').trim() ? Math.max(0, configured) : Math.max(1, configured);
}

function hotEventPackageEligible(row = {}, gradeValue = null) {
  if (gradeValue === null || gradeValue === undefined || gradeValue === '') return true;
  const grade = int(gradeValue, -1);
  if (grade < 0) return false;
  const minGrade = Math.max(0, int(row.MinGrade ?? row.min_grade));
  const maxGrade = Math.max(0, int(row.MaxGrade ?? row.max_grade));
  const releaseGiftLevel = Math.max(0, int(row.GiftLevel));
  const minimum = Math.max(minGrade, releaseGiftLevel);
  return (!minimum || grade >= minimum) && (!maxGrade || grade <= maxGrade);
}

function issueCompare(left, right) {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  return Number.isFinite(leftNumber) && Number.isFinite(rightNumber)
    ? leftNumber - rightNumber : String(left).localeCompare(String(right));
}

function validPackageRows(group, rows, rechargeByProduct) {
  return rows
    .filter((row) => int(row.ActiveType) === group.activeType && int(row.Id) > 0
      && (group.allowEmptyReward || String(row.Item || '').trim()))
    .filter((row) => {
      const productId = String(row.ProductId || '').trim();
      if (!productId) return true;
      const product = rechargeByProduct.get(productId);
      return product && int(product.ProductType) === 8;
    });
}

function collectRosterEvents(sourceRows, groups, rechargeByProduct) {
  const events = [];
  for (const group of groups) {
    const groupRows = validPackageRows(group, sourceRows, rechargeByProduct);
    const issueKeys = [...new Set(groupRows.map((row) => String(row.Issue ?? '').trim()))]
      .sort(issueCompare);
    for (const [issueIndex, issue] of issueKeys.entries()) {
      const rows = groupRows
        .filter((row) => String(row.Issue ?? '').trim() === issue)
        .sort((a, b) => int(a.Sort) - int(b.Sort) || int(a.Id) - int(b.Id));
      if (!rows.length) continue;
      const issueSuffix = issueKeys.length > 1 ? ` · Ciclo ${issueIndex + 1}` : '';
      events.push({
        activeId: `local-hot-${group.key}${issue ? `-${issue}` : ''}`,
        group,
        issue,
        title: `${group.title}${issueSuffix}`,
        rows,
      });
    }
  }
  return events;
}

function buildHotEventPanelFeed(activityGiftPackages = [], rechargeRows = [], now = Date.now(), options = {}) {
  const rechargeByProduct = new Map((Array.isArray(rechargeRows) ? rechargeRows : [])
    .map((row) => [String(row.ProductId || '').trim(), row]));
  const sourceRows = Array.isArray(activityGiftPackages) ? activityGiftPackages : [];
  const sourceCalendarEvents = new Map((Array.isArray(options.calendarEvents) ? options.calendarEvents : [])
    .filter((event) => String(event.status || 'scheduled') === 'scheduled'
      && String(event.source_active_id || '').trim())
    .map((event) => [String(event.source_active_id).trim(), event]));
  const scheduledSourceIds = new Set(sourceCalendarEvents.keys());
  const groups = HOT_EVENT_GROUPS.filter((group) => (
    group.activeType !== 1002 || options.seasonPassActive
      || scheduledSourceIds.has(`local-hot-${group.key}`)
  ));
  const events = collectRosterEvents(sourceRows, groups, rechargeByProduct);
  const includeUnscheduledCatalog = options.includeUnscheduledCatalog === true;
  const includeUpcomingScheduled = options.includeUpcomingScheduled === true;
  const actives = [];
  const packageRowsByActiveId = new Map();
  const calendarOrderByActiveId = new Map();
  for (const [eventIndex, event] of events.entries()) {
    const sourceEvent = sourceCalendarEvents.get(event.activeId);
    const occurrence = sourceEvent ? scheduleOccurrence(sourceEvent, now) : null;
    const sourceStartsAt = occurrence ? occurrence.startsAt : 0;
    const sourceEndsAt = occurrence ? occurrence.endsAt : 0;
    if (!includeUnscheduledCatalog && (!sourceEvent || !event.group.calendarManaged)) continue;
    const upcoming = Boolean(sourceEvent && occurrence && occurrence.status === 'upcoming');
    if (sourceEvent && (!occurrence || (occurrence.status !== 'active'
      && !(includeUpcomingScheduled && upcoming)))) continue;
    const playableRows = event.rows.filter((row) => {
      const items = parsePackItems(row.Item);
      return Array.isArray(items) && items.length > 0;
    });
    const rowsForFeed = includeUnscheduledCatalog ? event.rows : playableRows;
    const releaseRows = sourceEvent
      ? rowsForFeed.map((row) => ({
        ...row,
        MinGrade: Math.max(0, int(sourceEvent.min_grade)),
        MaxGrade: Math.max(0, int(sourceEvent.max_grade)),
        CalendarEventId: int(sourceEvent.event_id),
        CalendarCycleKey: `${int(sourceEvent.event_id)}:${int(occurrence.index) + 1}`,
        CalendarManaged: Boolean(event.group.calendarManaged),
        CalendarUpcoming: upcoming,
      }))
      : rowsForFeed.map((row) => ({
        ...row,
        CalendarManaged: Boolean(event.group.calendarManaged),
      }));
    let sourceRewardItems = [];
    let sourcePackageRow = null;
    if (sourceEvent) {
      let configuredRewards = [];
      try { configuredRewards = JSON.parse(String(sourceEvent.rewards_json || '[]')); } catch {}
      sourceRewardItems = (Array.isArray(configuredRewards) ? configuredRewards : []).map((reward) => {
        const type = String(reward && reward.type || '');
        const templateId = type === 'item' ? int(reward.templateId)
          : ({ gold: -100, balens: -400, boundBalens: -500, vipExp: -5500 })[type] || 0;
        const count = type === 'item' ? int(reward.count) : int(reward.amount);
        return templateId && count > 0
          ? { templateId, templateType: 1, count, isbind: type === 'item' && Boolean(reward.isBind), length: 0, job: 0 }
          : null;
      }).filter(Boolean);
      const eventId = int(sourceEvent.event_id);
      const firstRow = releaseRows[0] || {};
      if (sourceRewardItems.length) {
        sourcePackageRow = {
          Id: 1_000_000_000 + eventId,
          ActiveType: int(firstRow.ActiveType),
          Issue: firstRow.Issue ?? '',
          PurchaseLimit: 1,
          ProductId: '',
          Item: sourceRewardItems.map((reward) => `${reward.templateId},${reward.count},${reward.isbind ? 1 : 0}`).join('|'),
          CalendarEventId: eventId,
          CalendarCycleKey: `${eventId}:${int(occurrence.index) + 1}`,
          CalendarManaged: Boolean(event.group.calendarManaged),
          SourceActiveId: event.activeId,
          MinGrade: Math.max(0, int(sourceEvent.min_grade)),
          MaxGrade: Math.max(0, int(sourceEvent.max_grade)),
        };
      }
    }
    if (!includeUnscheduledCatalog && releaseRows.length === 0 && !sourceRewardItems.length) continue;
    actives.push({
      activeId: event.activeId,
      beginDate: sourceEvent ? formatHotEventClientDate(sourceStartsAt) : '',
      endDate: sourceEvent ? formatHotEventClientDate(sourceEndsAt) : '',
      title: sourceEvent ? String(sourceEvent.name || event.title).slice(0, 120) : event.title,
      detail: sourceEvent ? String(sourceEvent.description || 'Um pacote de recompensa de Hot Events agendado.').slice(0, 500)
        : 'Recompensas configuradas no catálogo local.',
      conditionDetail: sourceEvent
        ? sourcePackageRow
          ? 'As ofertas continuam disponíveis; a recompensa local adicional pode ser resgatada uma vez durante esta janela agendada.'
          : 'Ofertas disponíveis durante esta janela agendada.'
        : 'As recompensas e os limites seguem a configuração do catálogo.',
      getway: 1,
      activeType: HOT_EVENT_VIEW_TYPE,
      startTime: sourceEvent ? formatHotEventClientDate(sourceStartsAt) : '',
      stopTime: sourceEvent ? formatHotEventClientDate(sourceEndsAt) : '',
      order: eventIndex + 1,
      appendParam: '',
      calendarUpcoming: upcoming,
      packages: [...releaseRows.map((row) => ({
        packageId: String(int(row.Id)),
        order: int(row.Sort),
        items: (parsePackItems(row.Item) || []).map((item) => ({
          templateId: int(item.itemId),
          templateType: 1,
          count: int(item.count),
          isbind: Boolean(item.isBind),
          length: 0,
          job: 0,
        })),
        conditions: [{
          conditionId: 0,
          conditionValue: 0,
          conditionBak: 0,
          conditionBak2: 0,
          conditionBak3: 0,
          conditionBak4: 0,
        }],
      })), ...(sourcePackageRow ? [{
        packageId: String(sourcePackageRow.Id),
        order: releaseRows.length + 1,
        items: sourceRewardItems,
        conditions: [{
          conditionId: 0,
          conditionValue: 0,
          conditionBak: 0,
          conditionBak2: 0,
          conditionBak3: 0,
          conditionBak4: 0,
        }],
      }] : [])],
    });
    packageRowsByActiveId.set(event.activeId, sourcePackageRow ? [...releaseRows, sourcePackageRow] : releaseRows);
    if (sourceEvent) calendarOrderByActiveId.set(event.activeId, {
      startsAt: sourceStartsAt,
      eventId: int(sourceEvent.event_id),
    });
  }

  const scheduledEvents = (Array.isArray(options.calendarEvents) ? options.calendarEvents : [])
    .filter((event) => String(event.status || 'scheduled') === 'scheduled')
    .filter((event) => !String(event.source_active_id || '').trim())
    .filter((event) => Number(event.ends_at) >= now
      && (Number(event.starts_at) <= now || (includeUpcomingScheduled && Number(event.starts_at) > now)))
    .sort((left, right) => Number(left.starts_at) - Number(right.starts_at)
      || Number(left.event_id) - Number(right.event_id));
  for (const event of scheduledEvents) {
    const eventId = int(event.event_id);
    if (eventId <= 0) continue;
    let configuredRewards = [];
    try { configuredRewards = JSON.parse(String(event.rewards_json || '[]')); } catch {}
    if (!Array.isArray(configuredRewards) || configuredRewards.length === 0) continue;
    const rewardItems = configuredRewards.map((reward) => {
      const type = String(reward && reward.type || '');
      const templateId = type === 'item' ? int(reward.templateId)
        : ({ gold: -100, balens: -400, boundBalens: -500, vipExp: -5500 })[type] || 0;
      const count = type === 'item' ? int(reward.count) : int(reward.amount);
      return templateId && count > 0
        ? { templateId, templateType: 1, count, isbind: type === 'item' && Boolean(reward.isBind), length: 0, job: 0 }
        : null;
    }).filter(Boolean);
    if (!rewardItems.length) continue;
    const activeId = `local-calendar-${eventId}`;
    const startsAt = Number(event.starts_at);
    const endsAt = Number(event.ends_at);
    const upcoming = startsAt > now;
    const startDateText = formatHotEventClientDate(startsAt);
    const endDateText = formatHotEventClientDate(endsAt);
    const packageRow = {
      Id: 1,
      ActiveType: -1,
      Issue: eventId,
      PurchaseLimit: 1,
      ProductId: '',
      Item: rewardItems.map((reward) => `${reward.templateId},${reward.count},${reward.isbind ? 1 : 0}`).join('|'),
      CalendarEventId: eventId,
      CalendarUpcoming: upcoming,
      MinGrade: Math.max(0, int(event.min_grade)),
      MaxGrade: Math.max(0, int(event.max_grade)),
    };
    actives.push({
      activeId,
      beginDate: startDateText,
      endDate: endDateText,
      title: String(event.name || `Evento local ${eventId}`).slice(0, 120),
      detail: String(event.description || 'Um evento local agendado.').slice(0, 500),
      conditionDetail: 'Disponível uma vez por personagem durante a janela do evento.',
      getway: 1,
      activeType: HOT_EVENT_VIEW_TYPE,
      startTime: startDateText,
      stopTime: endDateText,
      order: actives.length + 1,
      appendParam: '',
      calendarUpcoming: upcoming,
      packages: [{
        packageId: '1',
        order: 1,
        items: rewardItems,
        conditions: [{
          conditionId: 0,
          conditionValue: 0,
          conditionBak: 0,
          conditionBak2: 0,
          conditionBak3: 0,
          conditionBak4: 0,
        }],
      }],
    });
    packageRowsByActiveId.set(activeId, [packageRow]);
    calendarOrderByActiveId.set(activeId, { startsAt, eventId });
  }

  // Admin-scheduled official references use captured native activity types,
  // packages, conditions, and cycle-scoped progress. Unsupported captures may
  // expose preview packages, but those rows are never claimable.
  const officialEvents = Array.isArray(options.officialHotEvents) ? options.officialHotEvents : [];
  for (const reference of officialEvents) {
    // Arcane Feast already has its native route-142 panel; don't publish a second, empty generic row.
    if (reference.nativePanelOnly === true) continue;
    const activeId = 'local-hot-official-' + String(reference.id || '');
    const sourceEvent = sourceCalendarEvents.get(activeId);
    if (!sourceEvent) continue;
    const occurrence = scheduleOccurrence(sourceEvent, now);
    const upcoming = occurrence && occurrence.status === 'upcoming';
    if (!occurrence || (occurrence.status !== 'active' && !(includeUpcomingScheduled && upcoming))) continue;
    const startsAt = Number(occurrence.startsAt);
    const endsAt = Number(occurrence.endsAt);
    const startText = formatHotEventClientDate(startsAt);
    const endText = formatHotEventClientDate(endsAt);
    const cycleKey = `${int(sourceEvent.event_id)}:${int(occurrence.index) + 1}`;
    const configured = Array.isArray(reference.packages) ? reference.packages : [];
    const previews = Array.isArray(reference.previewPackages) ? reference.previewPackages : [];
    const sourcePackages = configured.length ? configured : previews;
    const rows = sourcePackages.map((definition, index) => {
      const rewards = Array.isArray(definition.rewards) ? definition.rewards : [];
      const offerItems = Array.isArray(definition.offerItems) ? definition.offerItems : rewards;
      const condition = definition.condition || {};
      const row = {
        Id: index + 1,
        OfficialPackageId: String(definition.id || index + 1),
        ActiveType: int(reference.activeType, HOT_EVENT_VIEW_TYPE),
        Issue: int(sourceEvent.event_id),
        Sort: index + 1,
        Item: rewards.map((item) => `${int(item.itemId)},${int(item.count)},${item.isBind ? 1 : 0}`).join('|'),
        ProductId: '',
        PurchaseLimit: Math.max(0, int(definition.limit, 1)),
        Unlimited: Number(definition.limit) === 0,
        CostItemId: Math.max(0, int(definition.costItemId)),
        CostCount: Math.max(0, int(definition.costCount)),
        ProgressKey: String(reference.progressKey || ''),
        ProgressThreshold: Math.max(0, int(definition.threshold)),
        ProgressOnly: Boolean(reference.progressKey && int(definition.threshold) > 0 && rewards.length === 0),
        PackageCondition: {
          conditionId: Math.max(0, int(condition.id)),
          conditionValue: Math.max(0, int(condition.value)),
          conditionBak: Math.max(0, int(condition.bak)),
          conditionBak2: Math.max(0, int(condition.bak2)),
          conditionBak3: Math.max(0, int(condition.bak3)),
          conditionBak4: Math.max(0, int(condition.bak4)),
        },
        OfferItems: offerItems.map((item) => ({
          templateId: int(item.itemId), templateType: 1, count: int(item.count),
          isbind: Boolean(item.isBind), length: 0, job: 0,
        })),
        CalendarEventId: int(sourceEvent.event_id),
        CalendarCycleKey: cycleKey,
        CalendarManaged: true,
        CalendarUpcoming: Boolean(upcoming),
        SourceActiveId: activeId,
        MinGrade: Math.max(0, int(sourceEvent.min_grade || reference.minGrade)),
        MaxGrade: Math.max(0, int(sourceEvent.max_grade || reference.maxGrade)),
        OfficialContract: true,
        // A scheduled Recharge Gift Pack can report cumulative spend before
        // its per-package reward list is recovered. Keep these rows visible
        // for progress, but unclaimable until an actual reward definition is
        // configured.
        PreviewOnly: configured.length === 0 || rewards.length === 0,
      };
      return row;
    });
    const supportedPackages = rows.filter((row) => !row.PreviewOnly);
    const activePackages = rows.map((row) => ({
      packageId: String(row.Id),
      order: row.Sort,
      items: row.OfferItems,
      conditions: [row.PackageCondition],
    }));
    const hasPlayableRows = supportedPackages.length > 0;
    actives.push({
      activeId,
      beginDate: startText,
      endDate: endText,
      title: String(sourceEvent.name || reference.name).slice(0, 120),
      detail: String(reference.activeDetail || ((!hasPlayableRows && reference.previewDetail)
        || sourceEvent.description || reference.description || 'Evento oficial.')).slice(0, 500),
      conditionDetail: reference.conditionDetail || (reference.progressKey
        ? 'O progresso e as recompensas seguem os requisitos do evento.'
        : hasPlayableRows
          ? 'As trocas usam o item do evento listado e os limites registrados.'
          : 'Prévia da recompensa; o progresso local ainda não está disponível.'),
      getway: 1,
      // The roster row carries the event's own type (505 for Stamina, 26
      // for Solo Arena, ...): the client's SumActiveinfoMsg proto defines
      // activeType (field 9) and has no statusType field, so a type sent
      // only as statusType is dropped on encode and the client sees a
      // generic type-0 event. The panel category is the packet-level
      // mainType (0), sent separately. statusType is kept so the paired
      // 4476 status row still carries the condition type.
      activeType: int(reference.activeType, HOT_EVENT_VIEW_TYPE),
      statusType: int(reference.activeType, HOT_EVENT_VIEW_TYPE),
      startTime: startText,
      stopTime: endText,
      order: actives.length + 1,
      appendParam: '',
      calendarUpcoming: Boolean(upcoming),
      previewOnly: !hasPlayableRows,
      packages: activePackages,
    });
    packageRowsByActiveId.set(activeId, rows);
    calendarOrderByActiveId.set(activeId, { startsAt, eventId: int(sourceEvent.event_id) });
  }

  // The client sorts by order. Keep the active window first, then follow
  // the Admin calendar's next occurrence rather than release group/issue order.
  if (!includeUnscheduledCatalog) {
    actives.sort((left, right) => {
      const leftOrder = calendarOrderByActiveId.get(left.activeId) || {};
      const rightOrder = calendarOrderByActiveId.get(right.activeId) || {};
      return Number(Boolean(left.previewOnly)) - Number(Boolean(right.previewOnly))
        || Number(Boolean(left.calendarUpcoming)) - Number(Boolean(right.calendarUpcoming))
        || (Number(leftOrder.startsAt) || 0) - (Number(rightOrder.startsAt) || 0)
        || (Number(leftOrder.eventId) || 0) - (Number(rightOrder.eventId) || 0)
        || String(left.activeId).localeCompare(String(right.activeId));
    });
    actives.forEach((active, index) => { active.order = index + 1; });
  }

  return { actives, packageRowsByActiveId };
}

function hotEventProgressStorageKey(row = {}) {
  const sourceActiveId = String(row.SourceActiveId || '').trim();
  const cycleKey = String(row.CalendarCycleKey || '').trim();
  const progressKey = String(row.ProgressKey || '').trim();
  return sourceActiveId && cycleKey && progressKey
    ? `${sourceActiveId}:${cycleKey}:${progressKey}` : '';
}

function hotEventProgressValue(gameState = {}, row = {}) {
  const key = hotEventProgressStorageKey(row);
  const progress = gameState.hotEventPanelProgress && typeof gameState.hotEventPanelProgress === 'object'
    ? gameState.hotEventPanelProgress : {};
  return key ? Math.max(0, int(progress[key])) : 0;
}

function recordHotEventProgress(gameState = {}, feed, progressKey, amount = 1) {
  const target = String(progressKey || '').trim();
  const delta = Math.max(0, int(amount));
  if (!target || !delta || !feed) return false;
  const progress = gameState.hotEventPanelProgress && typeof gameState.hotEventPanelProgress === 'object'
    ? { ...gameState.hotEventPanelProgress } : {};
  let changed = false;
  for (const active of feed.actives || []) {
    if (active.calendarUpcoming) continue;
    const rows = feed.packageRowsByActiveId.get(active.activeId) || [];
    const row = rows.find((candidate) => candidate.ProgressKey === target
      && (!candidate.PreviewOnly || candidate.ProgressOnly));
    if (!row) continue;
    const key = hotEventProgressStorageKey(row);
    if (!key) continue;
    const current = Math.max(0, int(progress[key]));
    progress[key] = Math.min(Number.MAX_SAFE_INTEGER, current + delta);
    changed = true;
  }
  if (changed) gameState.hotEventPanelProgress = progress;
  return changed;
}

function playerBagItemCount(gameState = {}, templateId) {
  const id = Math.floor(Number(templateId) || 0);
  if (id <= 0) return 0;
  return (Array.isArray(gameState.inventory) ? gameState.inventory : []).reduce((total, item) => (
    Number(item && (item.bagType ?? 1)) === 1 && (Number(item && item.objectId) || 0) === 0
      && Number(item && item.templateId) === id
      ? total + Math.max(0, Math.floor(Number(item && item.count) || 0)) : total
  ), 0);
}

function hotEventPanelStatus(gameState = {}, feed, grade = null) {
  const datas = [];
  if (!feed) return datas;
  for (const active of feed.actives) {
    const rows = feed.packageRowsByActiveId.get(active.activeId) || [];
    const hasVisiblePackage = rows.some((row) => hotEventPackageEligible(row, grade));
    const activeProgressRow = rows.find((row) => row.ProgressKey);
    const progressValue = activeProgressRow ? hotEventProgressValue(gameState, activeProgressRow) : 0;
    datas.push({
      activeId: active.activeId,
      value: activeProgressRow ? progressValue : 0,
      isShow: !active.calendarUpcoming && hasVisiblePackage,
      type: int(active.statusType, int(active.activeType, HOT_EVENT_VIEW_TYPE)),
      activeCharge: 0,
      state: active.calendarUpcoming ? 0 : 1,
      consumeMsg: [],
      packdata: rows.map((row) => {
        const eligible = hotEventPackageEligible(row, grade);
        const used = purchaseCount(gameState, row);
        const limit = packageLimit(row);
        const claimed = limit > 0 && used >= limit;
        const progress = row.ProgressKey ? hotEventProgressValue(gameState, row) : 0;
        const progressEligible = !row.ProgressKey || progress >= Math.max(0, int(row.ProgressThreshold));
        const costAvailable = !row.CostItemId || playerBagItemCount(gameState, row.CostItemId) >= row.CostCount;
        const officialRow = Boolean(row.OfficialContract) && !row.PreviewOnly;
        let status;
        if (active.calendarUpcoming || row.PreviewOnly) {
          status = 3;
        } else if (officialRow && row.CostItemId > 0) {
          // Captured official type-10 exchanges use status 1 when the token
          // offer can be purchased and status 3 when it cannot. Their
          // getCount field is the configured offer cap, not prior purchases.
          status = eligible && costAvailable && !claimed ? 1 : 3;
        } else if (officialRow && row.ProgressKey) {
          // The client treats status 1 as claimable and status 2 as claimed.
          // Keep completed-but-unclaimed tasks claimable until a claim request
          // is actually settled in the local claim ledger.
          status = !eligible || !progressEligible ? 3 : claimed ? 2 : 1;
        } else {
          // Keep the older local release and calendar package behavior intact.
          status = claimed ? 2 : 1;
        }
        return {
          packId: String(int(row.Id)),
          status,
          countDown: 0,
          isShow: !active.calendarUpcoming && eligible && (officialRow || !claimed),
          param1: '',
          finishValue: row.ProgressKey ? progressValue : 0,
          getCount: row.CostItemId > 0 && officialRow
            ? Math.max(0, int(row.PurchaseLimit))
            : used,
        };
      }),
    });
  }
  return datas;
}
function findHotEventPackage(feed, activeId, packageId) {
  if (!feed) return null;
  const rows = feed.packageRowsByActiveId.get(String(activeId || '')) || [];
  return rows.find((row) => !row.CalendarUpcoming && !row.PreviewOnly
    && String(int(row.Id)) === String(packageId || '')) || null;
}

function markHotEventPackageClaim(gameState = {}, row = {}) {
  const claims = gameState.hotEventPanelClaims && typeof gameState.hotEventPanelClaims === 'object'
    ? { ...gameState.hotEventPanelClaims } : {};
  const baseKey = `${int(row.ActiveType)}:${int(row.Issue)}:${int(row.Id)}`;
  const key = String(row.CalendarCycleKey || '').trim()
    ? `${baseKey}:calendar:${String(row.CalendarCycleKey).trim()}` : baseKey;
  claims[key] = Math.max(0, int(claims[key])) + 1;
  gameState.hotEventPanelClaims = claims;
  return claims[key];
}

module.exports = {
  HOT_EVENT_GROUPS,
  HOT_EVENT_VIEW_TYPE,
  buildHotEventPanelFeed,
  formatHotEventClientDate,
  findHotEventPackage,
  hotEventPanelStatus,
  hotEventPackageEligible,
  markHotEventPackageClaim,
  hotEventProgressValue,
  recordHotEventProgress,
  playerBagItemCount,
  packageLimit,
  purchaseCount,
};
