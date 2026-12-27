'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const state = {
    accounts: [],
    accountsByKey: new Map(),
    characters: [],
    items: new Map(),
    mailItems: new Map(),
    mailCart: [],
    realms: [],
    dashboard: null,
    selectedCharacter: null,
    storeProducts: [],
    pendingGrant: null,
    mailPending: null,
    mailSending: false,
    characterRequest: 0,
    itemRequest: 0,
    ledgerRequest: 0,
    inventoryRequest: 0,
    mailItemRequest: 0,
    dashboardRequest: 0,
    activityRequest: 0,
    campaignRequest: 0,
    calendarRequest: 0,
    calendarLoadedRealm: '',
    calendarEvents: [],
    serverClock: null,
    releaseCalendarEvents: [],
    releaseEventTotals: null,
    calendarRewardsDraft: [],
    eventCalendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
    eventCalendarView: 'month',
    editingCalendarEventId: 0,
    editingCalendarSourceActiveId: '',
    eventRoster: [],
    eventRosterTotals: null,
    clientEventInventory: null,
    codeRequest: 0,
    catalogRequest: 0,
    monitorRequest: 0,
    searchTimer: 0,
    mailSearchTimer: 0,
    activitySearchTimer: 0,
  };
  const jobNames = new Map([[1, 'Knight'], [2, 'Archer'], [3, 'Mage']]);
  const MEMORY_CARD_EVENT_SOURCE = 'local-memory-card-v1';

  function isMemoryCardCalendarEditor() {
    return state.editingCalendarSourceActiveId === MEMORY_CARD_EVENT_SOURCE;
  }

  function isWishRecruitCalendarEditor() {
    return state.editingCalendarSourceActiveId === 'wish-recruit:141';
  }

  function isOfficialHotPreviewEditor() {
    return state.editingCalendarSourceActiveId.startsWith('local-hot-official-');
  }

  function updateCalendarRewardMode() {
    const memoryCard = isMemoryCardCalendarEditor();
    const nativeSpecial = state.editingCalendarSourceActiveId.startsWith('new-active:');
    const wishRecruit = isWishRecruitCalendarEditor();
    const officialPreview = isOfficialHotPreviewEditor();
    const releaseGroup = Boolean(state.editingCalendarSourceActiveId)
      && !memoryCard && !nativeSpecial && !wishRecruit && !officialPreview;
    const releaseRewardsOnly = nativeSpecial || wishRecruit || officialPreview;
    const type = $('#eventRewardType');
    for (const option of type.options) option.disabled = memoryCard && option.value !== 'item';
    if (memoryCard) type.value = 'item';
    $('#eventRewardType').disabled = memoryCard || releaseRewardsOnly;
    $('#eventRewardBindField').hidden = memoryCard || releaseRewardsOnly;
    for (const selector of ['#eventRewardType', '#eventRewardTemplateField', '#eventRewardAmountField',
      '#eventRewardCountField', '#btnAddEventReward', '#eventCalendarRewardList']) {
      $(selector).hidden = releaseRewardsOnly;
    }
    $('#eventCalendarRewardHelp').textContent = memoryCard
      ? 'Leave the list empty to use all 45 release rewards. A custom pool needs 10–12 item rewards; the final item is the special reward. New boards use the saved pool, while boards already in progress keep their saved rewards.'
      : wishRecruit
        ? 'Uses the shipped Wish Recruitment pool and claim rules. The Admin calendar only controls when implemented route 141 operations are available.'
        : officialPreview
          ? 'This controls only the in-game preview title and display window. Rewards and claims remain disabled until this event has verified rules.'
        : releaseGroup
        ? 'Release package rewards stay intact. Add an optional one-time item or currency reward, or leave this empty to schedule the release offers only.'
        : nativeSpecial
          ? 'This event uses its native reward and claim handler. Leave rewards empty to schedule that release event; optional local rewards are not available here.'
        : 'Add one or more item or currency rewards.';
  }

  function updateEventCalendarScheduleMode() {
    const relative = $('#eventCalendarScheduleMode').value === 'server-day';
    $('#eventCalendarRelativeFields').hidden = !relative;
    $('#eventCalendarAbsoluteFields').hidden = relative;
    $('#eventCalendarStartDay').required = relative;
    $('#eventCalendarDurationDays').required = relative;
    $('#eventCalendarStart').required = !relative;
    $('#eventCalendarEnd').required = !relative;
  }

  async function api(path, options = {}) {
    const adminToken = new URLSearchParams(location.search).get('adminToken') || '';
    const url = adminToken
      ? path + (path.includes('?') ? '&' : '?') + 'adminToken=' + encodeURIComponent(adminToken)
      : path;
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    let data;
    try { data = await response.json(); }
    catch { throw new Error('The local server returned an invalid response (HTTP ' + response.status + ').'); }
    if (!response.ok) throw new Error(data.error || ('Local server returned HTTP ' + response.status + '.'));
    return data;
  }

  function setMessage(node, message, kind = '') {
    node.textContent = message || '';
    node.className = 'msg' + (kind ? ' ' + kind : '');
  }

  function formatNumber(value) {
    return Math.max(0, Math.floor(Number(value) || 0)).toLocaleString();
  }

  function selectedKey(character) {
    return character ? String(character.realmId) + ':' + String(character.characterId) : '';
  }

  function showModule(name) {
    const validModules = ['overview', 'activity', 'grants', 'inventory', 'mail', 'coins', 'events', 'codes', 'gm', 'monitoring', 'servers', 'store', 'benefits', 'new-events'];
    const valid = validModules.includes(name) ? name : 'overview';
    const paneModule = valid === 'inventory' ? 'inventory' : valid;
    for (const pane of document.querySelectorAll('.module-pane')) pane.hidden = pane.id !== 'sec-' + paneModule;
    for (const button of document.querySelectorAll('[data-nav]')) button.classList.toggle('on', button.dataset.nav === valid);
    if (valid === 'activity') loadActivity();
    else if (valid === 'events') { loadCatalog('events'); loadCampaigns(); loadEventCalendar(); }
    else if (valid === 'codes') loadCodes();
    else if (valid === 'monitoring') loadMonitoring();
    else if (valid === 'servers') { loadDashboard(); }
    else if (valid === 'store') loadCatalog('store');
    else if (valid === 'benefits') loadCatalog('benefits');
    else if (valid === 'new-events') { loadCatalog('new-events'); loadCampaigns('new-server'); }
    if (valid === 'gm') renderGmTarget();
  }

  function updateOverview() {
    $('#metricAccounts').textContent = formatNumber(state.accounts.length);
    const character = state.selectedCharacter;
    $('#metricCharacter').textContent = character ? String(character.nickName || 'Unnamed').slice(0, 18) : '—';
    $('#metricRealm').textContent = character ? String(character.realmName || character.realmId) : 'Choose a target below';
    $('#metricCoins').textContent = character ? formatNumber(character.adminCoins) : '—';
    const target = character
      ? character.nickName + ' · ' + character.realmName + ' · Lv ' + character.grade + ' · ' + formatNumber(character.adminCoins) + ' Admin Coins'
      : 'Select an account and character in Player grants.';
    $('#overviewTarget').textContent = target;
    $('#walletCharacter').textContent = character
      ? character.nickName + ' · ' + character.realmName + ' · Account ' + character.accountId
      : 'Choose a character in Player grants.';
    $('#walletBalance').textContent = character ? formatNumber(character.adminCoins) : '—';
    $('#btnSimulateTopup').disabled = !character;
    updateStorePurchaseState();
  }

  function updateStorePurchaseState() {
    const target = $('#storePurchaseTarget');
    if (!target) return;
    const character = state.selectedCharacter;
    target.textContent = character
      ? character.nickName + ' · ' + character.realmName + ' · ' + formatNumber(character.adminCoins) + ' Admin Coins'
      : 'Choose a character in Characters first.';
    const productId = $('#storePurchaseProduct').value;
    const product = state.storeProducts.find((item) => item.id === productId && item.available);
    const activeTypeLabel = $('#storeActiveTypeLabel');
    const activeType = $('#storeActiveType');
    activeType.replaceChildren();
    const packageOptions = product && Array.isArray(product.packageOptions)
      ? product.packageOptions : [];
    if (packageOptions.length) {
      for (const packageOption of packageOptions) {
        const option = document.createElement('option');
        option.value = String(packageOption.id) + ':' + String(packageOption.activeType);
        option.textContent = '#' + String(packageOption.id) + ' · Activity ' + String(packageOption.activeType)
          + ' · Issue ' + String(packageOption.issue) + ' · Lv ' + String(packageOption.requiredGrade)
          + ' · ' + String(packageOption.name || 'Release package');
        activeType.append(option);
      }
      activeTypeLabel.hidden = false;
    } else {
      activeTypeLabel.hidden = true;
      const option = document.createElement('option');
      option.value = '0:0';
      option.textContent = option.value;
      activeType.append(option);
    }
    $('#btnSimulateStoreProduct').disabled = !character || !product;
  }

  function renderRealmStatus() {
    const root = $('#realmStatusList');
    root.replaceChildren();
    const dashboard = state.dashboard;
    const realms = Array.isArray(dashboard && dashboard.realms) ? dashboard.realms : [];
    if (!realms.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No configured realm status is available.';
      root.append(empty);
      $('#dashboardUpdated').textContent = 'Unavailable';
      return;
    }
    for (const realm of realms) {
      const entry = document.createElement('div');
      entry.className = 'realm-status-entry';
      const left = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = String(realm.name || realm.id);
      const id = document.createElement('small');
      id.textContent = String(realm.id || '');
      left.append(name, id);
      const status = document.createElement('span');
      const online = realm.status === 'online';
      status.className = 'realm-status-pill ' + (online ? 'online' : 'offline');
      status.textContent = online ? 'Online' : (realm.status === 'unconfigured' ? 'Not configured' : 'Offline');
      entry.append(left, status);
      root.append(entry);
    }
    const metrics = dashboard.localMetrics || {};
    const local = document.createElement('p');
    local.className = 'field-help';
    local.textContent = String(dashboard.currentRealm && dashboard.currentRealm.name || 'Local realm') + ': '
      + formatNumber(metrics.accountsWithCharacters) + ' characters · '
      + formatNumber(metrics.charactersOnline) + ' online · uptime ' + formatDuration(metrics.uptimeSeconds);
    root.append(local);
    $('#dashboardUpdated').textContent = 'Updated ' + new Date().toLocaleTimeString();
  }

  function formatDuration(seconds) {
    let remaining = Math.max(0, Math.floor(Number(seconds) || 0));
    const days = Math.floor(remaining / 86400);
    remaining %= 86400;
    const hours = Math.floor(remaining / 3600);
    remaining %= 3600;
    const minutes = Math.floor(remaining / 60);
    return [days ? days + 'd' : '', hours ? hours + 'h' : '', minutes + 'm'].filter(Boolean).join(' ');
  }

  function renderActivity(operations, message = '') {
    const rows = Array.isArray(operations) ? operations : [];
    const body = $('#activityBody');
    body.replaceChildren();
    if (!rows.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 8;
      cell.className = 'ledger-empty-row';
      cell.textContent = message || 'No recent admin operations.';
      row.append(cell);
      body.append(row);
      setMessage($('#activityStatus'), message || 'No recent admin operations for this realm.');
      renderOverviewActivity([], message || 'No recent operations for this realm.');
      return;
    }
    for (const operation of rows) {
      const row = document.createElement('tr');
      const utc = Number(operation.at) > 0 ? new Date(Number(operation.at)).toISOString().replace('T', ' ').slice(0, 19) : 'Unknown';
      for (const value of [String(operation.id || ''), utc, String(operation.admin || 'Local Admin'), String(operation.action || 'Admin operation'), String(operation.target || 'Realm'), String(operation.mode || 'Local'), String(operation.summary || ''), String(operation.result || 'Success')]) {
        const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
      }
      body.append(row);
    }
    setMessage($('#activityStatus'), rows.length + ' recent admin operation' + (rows.length === 1 ? '' : 's') + ' loaded.', 'ok');
    renderOverviewActivity(rows.slice(0, 8));
  }

  function renderOverviewActivity(operations, emptyMessage = '') {
    const root = $('#overviewActivityList');
    root.replaceChildren();
    if (!operations.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = emptyMessage || 'No recent admin operations.';
      root.append(empty);
      return;
    }
    for (const operation of operations) {
      const entry = document.createElement('div');
      entry.className = 'overview-activity-entry';
      const title = document.createElement('strong');
      title.textContent = String(operation.action || 'Admin operation') + ' · ' + String(operation.target || 'Realm');
      const details = document.createElement('span');
      details.textContent = String(operation.summary || '');
      entry.append(title, details);
      root.append(entry);
    }
  }

  async function loadDashboard() {
    const requestId = ++state.dashboardRequest;
    try {
      const result = await api('/api/admin/dashboard');
      if (requestId !== state.dashboardRequest) return;
      state.dashboard = result;
      state.realms = Array.isArray(result.realms) ? result.realms : [];
      renderRealmStatus();
      const headerRealm = state.realms.find((realm) => String(realm.id) === String(result.currentRealm && result.currentRealm.id));
      $('#headerRealmStatus').textContent = (headerRealm && headerRealm.name || 'Local realm') + ' · ' + (headerRealm && headerRealm.status === 'online' ? 'ONLINE' : 'OFFLINE');
      $('#headerRealmCount').textContent = formatNumber(state.realms.length) + ' configured realm' + (state.realms.length === 1 ? '' : 's');
      const select = $('#activityRealm');
      const previous = select.value;
      fillOptions(select, state.realms, state.realms.length ? 'Select a realm' : 'No realms configured',
        (realm) => realm.id,
        (realm) => realm.name + ' · ' + (realm.status === 'online' ? 'Online' : 'Offline'));
      const selected = state.realms.some((realm) => String(realm.id) === previous)
        ? previous
        : String(result.currentRealm && result.currentRealm.id || state.realms[0] && state.realms[0].id || '');
      select.value = selected;
      const campaignSelect = $('#campaignRealm');
      const campaignPrevious = campaignSelect.value;
      fillOptions(campaignSelect, state.realms, state.realms.length ? 'Select a realm' : 'No realms configured', (realm) => realm.id, (realm) => realm.name + ' · ' + (realm.status === 'online' ? 'Online' : 'Offline'));
      campaignSelect.value = state.realms.some((realm) => String(realm.id) === campaignPrevious) ? campaignPrevious : selected;
      const codeSelect = $('#codeRealm');
      const codePrevious = codeSelect.value;
      fillOptions(codeSelect, state.realms, state.realms.length ? 'Select a realm' : 'No realms configured', (realm) => realm.id, (realm) => realm.name + ' · ' + (realm.status === 'online' ? 'Online' : 'Offline'));
      codeSelect.value = state.realms.some((realm) => String(realm.id) === codePrevious) ? codePrevious : selected;
      const calendarSelect = $('#calendarRealm');
      const calendarPrevious = calendarSelect.value;
      fillOptions(calendarSelect, state.realms, state.realms.length ? 'Select a realm' : 'No realms configured', (realm) => realm.id, (realm) => realm.name + ' · ' + (realm.status === 'online' ? 'Online' : 'Offline'));
      calendarSelect.value = state.realms.some((realm) => String(realm.id) === calendarPrevious) ? calendarPrevious : selected;
      renderServers();
      await loadActivity(selected);
    } catch (error) {
      if (requestId !== state.dashboardRequest) return;
      state.dashboard = null;
      state.realms = [];
      renderRealmStatus();
      $('#headerRealmStatus').textContent = 'Realm status unavailable';
      $('#headerRealmCount').textContent = 'No realm data';
      renderServers();
      renderActivity([], 'Could not load dashboard: ' + error.message);
    }
  }

  async function loadActivity(realmId = $('#activityRealm').value) {
    const requestId = ++state.activityRequest;
    const realm = String(realmId || '').trim();
    if (!realm) {
      renderActivity([], 'Select a configured realm to load its activity.');
      return;
    }
    setMessage($('#activityStatus'), 'Loading recent admin operations…');
    try {
      const params = new URLSearchParams({ realmId: realm, limit: '100' });
      const search = String($('#activitySearch').value || '').trim();
      const category = String($('#activityCategory').value || '');
      const characterId = String($('#activityCharacterId').value || '').trim();
      if (search) params.set('search', search);
      if (category) params.set('category', category);
      if (characterId) params.set('characterId', characterId);
      const result = await api('/api/admin/operations?' + params.toString());
      if (requestId !== state.activityRequest || $('#activityRealm').value !== realm) return;
      renderActivity(Array.isArray(result.operations) ? result.operations : []);
    } catch (error) {
      if (requestId !== state.activityRequest) return;
      renderActivity([], 'Could not load activity: ' + error.message);
    }
  }

  async function refreshActivityForRealm(realmId) {
    const target = String(realmId || '');
    const select = $('#activityRealm');
    if ([...select.options].some((option) => option.value === target)) select.value = target;
    await loadActivity(target || select.value);
  }

  function formatTimestamp(value) {
    const text = String(value ?? '');
    const numeric = typeof value === 'number' || /^\d{10,13}$/.test(text);
    const date = numeric ? new Date(Number(value)) : new Date(text);
    return Number.isFinite(date.getTime()) && date.getTime() > 0 ? date.toLocaleString() : '—';
  }

  function buildNormalEventRoster() {
    const releaseRows = Array.isArray(state.releaseCalendarEvents) ? state.releaseCalendarEvents : [];
    const memoryRelease = releaseRows.find((entry) => String(entry.id || '') === 'native:8682');
    const wishRecruitRelease = releaseRows.find((entry) => String(entry.id || '') === 'wish-recruit:141');
    const rechargeRelease = releaseRows.find((entry) => String(entry.id || '') === 'special:1');
    const privilegeRelease = releaseRows.find((entry) => String(entry.id || '') === 'special:10001');
    const rows = state.eventRoster.map((entry) => {
      const memory = String(entry.id || '') === 'memory-flips' && memoryRelease;
      const wishRecruit = String(entry.id || '') === 'wish-recruitment' && wishRecruitRelease;
      const recharge = String(entry.id || '') === 'daily-recharge-streak' && rechargeRelease;
      const privilege = String(entry.id || '') === 'lord-privilege-card' && privilegeRelease;
      const managedRelease = wishRecruit || recharge || privilege;
      return {
        ...entry,
        rosterKind: 'system',
        rosterData: memory
          ? `${memoryRelease.schedule} · ${memoryRelease.rewardSummary}`
          : wishRecruit
            ? `${wishRecruitRelease.schedule} · ${wishRecruitRelease.rewardSummary}`
            : recharge ? `${rechargeRelease.schedule} · ${rechargeRelease.rewardSummary}`
              : privilege ? `${privilegeRelease.schedule} · ${privilegeRelease.rewardSummary}`
          : String(entry.rosterData || `${formatNumber(entry.rows)} ${String(entry.rowLabel || 'release rows')}`),
        availability: memory ? String(memoryRelease.statusLabel || entry.availability || 'Native handler')
          : wishRecruit ? String(wishRecruitRelease.statusLabel || entry.availability || 'Local event window')
            : recharge ? String(rechargeRelease.statusLabel || entry.availability)
              : privilege ? String(privilegeRelease.statusLabel || entry.availability)
                : entry.availability,
        source: memory ? String(memoryRelease.source || entry.source || '')
          : wishRecruit ? String(wishRecruitRelease.source || entry.source || '')
            : recharge ? String(rechargeRelease.source || entry.source || '')
              : privilege ? String(privilegeRelease.source || entry.source || '') : entry.source,
        manageSourceActiveId: managedRelease
          ? managedRelease.sourceActiveId : entry.manageSourceActiveId,
        draftId: entry.id,
      };
    });

    const operations = state.clientEventInventory && Array.isArray(state.clientEventInventory.operations)
      ? state.clientEventInventory.operations : [];
    const integratedRoutes = new Set(['8682', '141']);
    const routeStatuses = {
      implemented: 'Implemented locally',
      partial: 'Partially implemented · some operations remain unavailable',
      fallback: 'Safe fallback only · no event mutation',
      empty: 'Empty-state only · no active schedule',
      unavailable: 'No local schedule / settlement',
    };
    for (const operation of operations) {
      const routeId = String(operation.routeId || '');
      if (integratedRoutes.has(routeId)) continue;
      rows.push({
        id: `client-route:${routeId}`,
        rosterKind: 'client-route',
        name: String(operation.name || `Client route ${routeId}`),
        category: 'Client event routes',
        coverage: String(operation.coverage || 'Client route discovered; local settlement not confirmed.'),
        rosterData: `Route ${routeId} · ${operation.transport === 'native' ? 'native' : 'multiplexed'}`,
        availability: routeStatuses[operation.status] || String(operation.status || 'Unclassified'),
        source: `Client operation ${routeId}`,
      });
    }

    for (const event of releaseRows) {
      // Memory Flips and Wish Recruitment already appear as server systems
      // above, with their live schedule and native handler merged into those rows.
      if (['native:8682', 'wish-recruit:141', 'special:1', 'special:10001']
        .includes(String(event.id || ''))) continue;
      const schedule = event.startsAt && event.endsAt
        ? `${formatTimestamp(event.startsAt)} – ${formatTimestamp(event.endsAt)}`
        : String(event.schedule || 'No published activation dates');
      rows.push({
        id: `release:${event.id}`,
        rosterKind: 'release',
        name: String(event.name || 'Release event activity'),
        category: String(event.category || 'Release activity'),
        coverage: String(event.rewardSummary || 'Release-managed reward data'),
        rosterData: schedule,
        availability: String(event.statusLabel || event.status || 'Unknown'),
        source: String(event.source || 'Bundled release data'),
        manageSourceActiveId: event.editable ? event.sourceActiveId : '',
      });
    }

    const history = state.clientEventInventory && state.clientEventInventory.calendarHistory;
    const historyEntries = history && Array.isArray(history.events) ? history.events : [];
    const historyKey = (value) => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]/g, '').replace(/exchange$/, '');
    for (const event of historyEntries) {
      const key = historyKey(event.name);
      if (!key) continue;
      const existing = rows.find((row) => historyKey(row.name) === key);
      const occurrenceCount = Number(event.occurrencesSince2024_03_07) || 0;
      const dates = Array.isArray(event.observedStarts) ? event.observedStarts : [];
      const historySummary = occurrenceCount
        ? `${formatNumber(occurrenceCount)} WTU calendar appearances since ${String(history.coverageFrom || '2024-03-07')}`
        : 'Listed in the WTU historical event index';
      const datedSummary = dates.length
        ? ` · dated event-page entries: ${dates.slice(-3).join(', ')}${dates.length > 3 ? ` (+${dates.length - 3} earlier)` : ''}`
        : '';
      if (existing) {
        existing.rosterData = `${String(existing.rosterData || '').trim()} · ${historySummary}${datedSummary}`.trim();
        existing.source = `${String(existing.source || 'Local event data')} · WTU historical reference`;
        continue;
      }
      rows.push({
        id: `wtu-history:${key}`,
        rosterKind: 'historical-reference',
        name: String(event.name || 'Historical event'),
        category: 'WTU historical calendar',
        coverage: 'Historical calendar name/date evidence only. Verify vanilla client assets, release data, and settlement before wiring or activation.',
        rosterData: `${historySummary}${datedSummary}`,
        availability: 'Reference only · not scheduled',
        source: 'WTU Calendar / Events · historical reference',
      });
    }
    return rows;
  }

  function renderEventRoster() {
    const body = $('#eventRosterBody');
    if (!body) return;
    const allRows = buildNormalEventRoster();
    const query = String($('#eventRosterSearch').value || '').trim().toLowerCase();
    const categorySelect = $('#eventRosterCategory');
    const selectedCategory = String(categorySelect.value || '');
    const categories = [...new Set(allRows.map((entry) => String(entry.category || 'Other')))]
      .sort((left, right) => left.localeCompare(right));
    categorySelect.replaceChildren(new Option('All categories', ''));
    for (const label of categories) categorySelect.add(new Option(label, label));
    if (categories.includes(selectedCategory)) categorySelect.value = selectedCategory;
    const category = String(categorySelect.value || '');
    const rows = allRows.filter((entry) => {
      if (category && entry.category !== category) return false;
      if (!query) return true;
      return [entry.name, entry.category, entry.coverage, entry.availability, entry.source, entry.rosterData]
        .some((value) => String(value || '').toLowerCase().includes(query));
    });
    body.replaceChildren();
    if (!rows.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 6;
      cell.className = 'ledger-empty-row';
      cell.textContent = allRows.length ? 'No event roster entries match these filters.' : 'No event roster entries were returned.';
      row.append(cell);
      body.append(row);
    }
    for (const entry of rows) {
      const row = document.createElement('tr');
      const nameCell = document.createElement('td');
      const name = document.createElement('strong');
      name.textContent = String(entry.name || 'Event system');
      const source = document.createElement('small');
      source.className = 'event-roster-source';
      source.textContent = String(entry.source || 'Local server handler');
      nameCell.append(name, source);
      const categoryCell = document.createElement('td');
      categoryCell.textContent = String(entry.category || 'Other');
      const coverageCell = document.createElement('td');
      coverageCell.textContent = String(entry.coverage || 'Server handler available');
      const dataCell = document.createElement('td');
      dataCell.textContent = String(entry.rosterData || `${formatNumber(entry.rows)} ${String(entry.rowLabel || 'release rows')}`);
      const availabilityCell = document.createElement('td');
      const availability = document.createElement('span');
      const current = String(entry.availability || 'Server-wired');
      availability.className = 'event-runtime-pill'
        + (current.startsWith('Active now') || current === 'Implemented locally' ? ' active' : '');
      availability.textContent = current;
      availabilityCell.append(availability);
      const actionCell = document.createElement('td');
      if (entry.manageSourceActiveId) {
        const manage = document.createElement('button');
        manage.type = 'button';
        manage.className = 'ghost ev-btn-sm';
        manage.dataset.eventRosterManage = String(entry.manageSourceActiveId);
        manage.textContent = 'Manage';
        actionCell.append(manage);
      } else if (entry.rosterKind === 'system') {
        const draft = document.createElement('button');
        draft.type = 'button';
        draft.className = 'ghost ev-btn-sm';
        draft.dataset.eventRosterDraft = String(entry.draftId || entry.id || '');
        draft.textContent = 'Draft mail';
        actionCell.append(draft);
      } else {
        actionCell.textContent = entry.rosterKind === 'client-route' ? 'Route review'
          : entry.rosterKind === 'historical-reference' ? 'Reference only' : 'Release managed';
      }
      row.append(nameCell, categoryCell, coverageCell, dataCell, availabilityCell, actionCell);
      body.append(row);
    }
    $('#eventRosterCount').textContent = 'Showing ' + formatNumber(rows.length) + ' of '
      + formatNumber(allRows.length) + ' normal roster entries';

    const summary = $('#eventRosterSummary');
    if (summary) {
      summary.replaceChildren();
      const inventoryTotals = state.clientEventInventory && state.clientEventInventory.totals || {};
      const rosterTotals = state.eventRosterTotals || {};
      const stats = [
        [state.eventRoster.length, 'local server systems'],
        [inventoryTotals.clientOperationRoutes || 0, 'client routes catalogued'],
        [state.releaseCalendarEvents.length, 'release activities listed'],
        [rosterTotals.recurringScheduleRows || 0, 'recurring timetables'],
        [inventoryTotals.clientUiPackages || 0, 'vanilla UI packages indexed'],
        [inventoryTotals.mergedCalendarReferences || 0, 'historical event names indexed'],
      ];
      for (const [value, label] of stats) {
        const item = document.createElement('div');
        item.className = 'event-roster-stat';
        const count = document.createElement('strong');
        count.textContent = formatNumber(value);
        const caption = document.createElement('span');
        caption.textContent = label;
        item.append(count, caption);
        summary.append(item);
      }
    }
  }

  function renderClientEventInventory(inventory = {}) {
    state.clientEventInventory = inventory;
    const totals = inventory.totals || {};
    $('#eventClientInventorySummary').textContent = formatNumber(totals.clientOperationRoutes)
      + ' client event routes (' + formatNumber(totals.multiplexedEventRoutes) + ' multiplexed + '
      + formatNumber(totals.nativeEventRoutes) + ' native) · ' + formatNumber(totals.locallyImplementedRoutes)
      + ' implemented · ' + formatNumber(totals.partiallyImplementedRoutes || 0)
      + ' partially implemented · ' + formatNumber(totals.clientAssetFamilies)
      + ' resource families · ' + formatNumber(totals.assetFiles) + ' family assets · '
      + formatNumber(totals.clientUiPackages) + ' vanilla UI packages / '
      + formatNumber(totals.clientUiPackageFiles) + ' files · '
      + formatNumber(totals.mergedCalendarReferences) + ' historical event names / '
      + formatNumber(totals.datedEventReferences) + ' dated WTU event references';
    const families = (Array.isArray(inventory.assetFamilies) ? inventory.assetFamilies : []).map((entry) => ({
      name: entry.name,
      assetFiles: formatNumber(entry.assetFiles),
      releaseCoverage: entry.releaseCoverage,
    }));
    renderSimpleTable($('#eventClientFamilyBody'), families, [
      ['name', 'Client family'], ['assetFiles', 'UI assets'], ['releaseCoverage', 'Release data and local handler coverage'],
    ]);
    const uiPackages = (Array.isArray(inventory.uiPackages) ? inventory.uiPackages : []).map((entry) => ({
      name: entry.name,
      assets: formatNumber(entry.assetFiles),
      fuiPackages: formatNumber(entry.packageFiles),
      evidence: entry.evidence,
    }));
    renderSimpleTable($('#eventClientUiPackageBody'), uiPackages, [
      ['name', 'Vanilla UI package'], ['fuiPackages', 'FUI files'], ['assets', 'Package / art files'], ['evidence', 'Evidence'],
    ]);
    const operations = (Array.isArray(inventory.operations) ? inventory.operations : []).map((entry) => ({
      routeId: entry.routeId,
      name: entry.name,
      status: ({ implemented: 'Implemented locally', partial: 'Partially implemented', fallback: 'Safe fallback only', empty: 'Empty-state only', unavailable: 'No local schedule / settlement' })[entry.status] || entry.status,
      coverage: entry.coverage,
    }));
    renderSimpleTable($('#eventClientOperationBody'), operations, [
      ['routeId', 'Route'], ['name', 'Client activity'], ['status', 'Local status'], ['coverage', 'Evidence and coverage'],
    ]);
  }

  function draftEventCampaign(button) {
    const event = state.eventRoster.find((entry) => String(entry.id) === String(button.dataset.eventRosterDraft));
    if (!event) return;
    $('#campaignKind').value = 'event';
    $('#campaignName').placeholder = 'e.g. Weekend celebration';
    if (!$('#campaignName').value.trim()) $('#campaignName').value = String(event.name || 'Event') + ' announcement';
    if (!$('#campaignTitle').value.trim()) $('#campaignTitle').value = String(event.name || 'Event').slice(0, 50);
    $('#campaignForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!$('#campaignContents').value.trim()) $('#campaignContents').focus({ preventScroll: true });
    setMessage($('#campaignStatus'), 'Drafting a mail campaign for ' + String(event.name || 'this event')
      + '. This does not activate or reschedule the in-game event.', 'ok');
  }

  function campaignRealmId() {
    return String($('#campaignRealm').value || state.dashboard && state.dashboard.currentRealm && state.dashboard.currentRealm.id || '');
  }

  function eventCalendarRealmId() {
    return String($('#calendarRealm').value || state.dashboard && state.dashboard.currentRealm && state.dashboard.currentRealm.id || '');
  }

  function toDateTimeLocal(timestamp) {
    const date = new Date(Number(timestamp));
    if (!Number.isFinite(date.getTime())) return '';
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function eventCalendarOccurrence(event, now = Date.now()) {
    const startsAt = Number(event.startsAt) || 0;
    const endsAt = Number(event.endsAt) || 0;
    if (!startsAt || endsAt <= startsAt) return { status: 'Ended', startsAt, endsAt };
    const repeatDays = Math.max(0, Number(event.repeatEveryDays) || 0);
    const repeatCount = repeatDays > 0 ? Math.max(1, Number(event.repeatCount) || 1) : 1;
    const repeatMs = repeatDays * 86400000;
    let index = repeatMs > 0 && now >= startsAt ? Math.floor((now - startsAt) / repeatMs) : 0;
    if (index >= repeatCount) return {
      status: 'Ended', startsAt: startsAt + (repeatCount - 1) * repeatMs,
      endsAt: endsAt + (repeatCount - 1) * repeatMs,
    };
    let currentStart = startsAt + index * repeatMs;
    let currentEnd = endsAt + index * repeatMs;
    if (now > currentEnd && index + 1 < repeatCount) {
      index += 1;
      currentStart = startsAt + index * repeatMs;
      currentEnd = endsAt + index * repeatMs;
    }
    return { status: now < currentStart ? 'Scheduled' : now <= currentEnd ? 'Active' : 'Ended',
      startsAt: currentStart, endsAt: currentEnd };
  }

  function eventCalendarStatus(event, now = Date.now()) {
    return event.status === 'cancelled' ? 'Cancelled' : eventCalendarOccurrence(event, now).status;
  }

  function eventCalendarRewardLabel(reward) {
    if (reward.type === 'item') return 'Item #' + formatNumber(reward.templateId)
      + ' × ' + formatNumber(reward.count) + (reward.isBind ? ' · Bound' : '');
    const names = { gold: 'Gold', balens: 'Balens', boundBalens: 'Bound Balens', vipExp: 'VIP XP' };
    return String(names[reward.type] || reward.type) + ' · ' + formatNumber(reward.amount);
  }

  function renderEventCalendarRewards() {
    const root = $('#eventCalendarRewardList');
    root.replaceChildren();
    if (!state.calendarRewardsDraft.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = isMemoryCardCalendarEditor()
        ? 'Using the release Memory Flips reward pool.' : 'Add at least one reward.';
      root.append(empty);
      return;
    }
    state.calendarRewardsDraft.forEach((reward, index) => {
      const row = document.createElement('div');
      row.className = 'event-calendar-reward-entry';
      const label = document.createElement('span');
      const special = isMemoryCardCalendarEditor() && index === state.calendarRewardsDraft.length - 1;
      label.textContent = (isMemoryCardCalendarEditor()
        ? (special ? 'Special reward · ' : 'Normal option · ') : '') + eventCalendarRewardLabel(reward);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost ev-btn-sm';
      remove.dataset.eventRewardRemove = String(index);
      remove.textContent = 'Remove';
      row.append(label, remove);
      root.append(row);
    });
  }

  function renderEventCalendarRows() {
    const body = $('#eventCalendarBody');
    body.replaceChildren();
    if (!state.calendarEvents.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 5;
      cell.className = 'ledger-empty-row';
      cell.textContent = 'No local calendar events in this realm.';
      row.append(cell);
      body.append(row);
      return;
    }
    for (const event of [...state.calendarEvents].sort((a, b) => {
      const left = eventCalendarOccurrence(a);
      const right = eventCalendarOccurrence(b);
      const statusOrder = { Active: 0, Scheduled: 1, Ended: 2 };
      return (statusOrder[left.status] ?? 3) - (statusOrder[right.status] ?? 3)
        || left.startsAt - right.startsAt || Number(a.id) - Number(b.id);
    })) {
      const row = document.createElement('tr');
      const titleCell = document.createElement('td');
      const title = document.createElement('strong');
      title.textContent = String(event.name || 'Local event');
      const description = document.createElement('small');
      description.className = 'event-roster-source';
      description.textContent = String(event.description || 'No announcement text');
      titleCell.append(title, description);
      const duration = document.createElement('td');
      duration.textContent = event.scheduleMode === 'server-day' && Number(event.startDay) > 0
        ? `Server day ${Number(event.startDay)} · ${Number(event.durationDays) || 1} days`
          + (Number(event.repeatEveryDays) > 0
            ? ` · repeats every ${Number(event.repeatEveryDays)} days × ${Number(event.repeatCount) || 1}`
            : '')
        : formatTimestamp(event.startsAt) + ' – ' + formatTimestamp(event.endsAt);
      const rewards = document.createElement('td');
      const eventRewards = Array.isArray(event.rewards) ? event.rewards : [];
      const memoryCard = String(event.sourceActiveId || '') === MEMORY_CARD_EVENT_SOURCE;
      const officialPreview = String(event.sourceActiveId || '').startsWith('local-hot-official-');
      rewards.textContent = officialPreview ? 'Preview only · claims disabled' : eventRewards.length
        ? eventRewards.map((reward, index) => (memoryCard
          ? (index === eventRewards.length - 1 ? 'Special · ' : 'Normal · ') : '') + eventCalendarRewardLabel(reward)).join(' · ')
        : memoryCard ? 'Release pool · 35 normal options + 10 special rewards' : '—';
      if (Number(event.minGrade) > 0 || Number(event.maxGrade) > 0) {
        rewards.textContent += ` · Levels ${Number(event.minGrade) || 1}–${Number(event.maxGrade) || 'any'}`;
      }
      const statusCell = document.createElement('td');
      const status = document.createElement('span');
      const statusText = eventCalendarStatus(event);
      status.className = 'event-runtime-pill' + (statusText === 'Active' ? ' active' : '');
      status.textContent = statusText;
      statusCell.append(status);
      const actions = document.createElement('td');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'ghost ev-btn-sm';
      edit.dataset.eventCalendarEdit = String(event.id);
      edit.textContent = 'Edit';
      actions.append(edit);
      if (event.status !== 'cancelled') {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'ghost ev-btn-sm';
        cancel.dataset.eventCalendarCancel = String(event.id);
        cancel.textContent = 'Cancel';
        actions.append(cancel);
      }
      row.append(titleCell, duration, rewards, statusCell, actions);
      body.append(row);
    }
  }

  function renderEventCalendar() {
    const grid = $('#eventCalendarGrid');
    if (!grid) return;
    grid.replaceChildren();
    const selectedMonth = new Date(state.eventCalendarMonth.getFullYear(), state.eventCalendarMonth.getMonth(), 1);
    const year = selectedMonth.getFullYear();
    const yearView = state.eventCalendarView === 'year';
    const serverYearView = state.eventCalendarView === 'server-year';
    $('#eventCalendarMonthLabel').textContent = serverYearView ? 'Year 1 · server days 1–365' : yearView
      ? `${year} · full year` : selectedMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const toggle = $('#btnCalendarViewToggle');
    if (toggle) toggle.textContent = yearView ? 'Month view' : 'Year view';
    $('#btnCalendarPrevious').disabled = serverYearView;
    $('#btnCalendarNext').disabled = serverYearView;
    $('#btnCalendarPrevious').setAttribute('aria-label', yearView ? 'Previous year' : 'Previous month');
    $('#btnCalendarNext').setAttribute('aria-label', yearView ? 'Next year' : 'Next month');
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const datedReleaseEvents = state.releaseCalendarEvents.filter((event) => Number(event.startsAt) > 0 && Number(event.endsAt) > 0);
    const calendarWindows = (event, rangeStart, rangeEnd) => {
      const dayMs = 24 * 60 * 60 * 1000;
      const clock = state.serverClock || {};
      const launchAt = Number(clock.dayOneAt) || 0;
      let firstStart = Number(event.startsAt) || 0;
      let firstEnd = Number(event.endsAt) || 0;
      if ((event.scheduleMode === 'server-day' || Number(event.startDay) > 0)
        && Number(event.startDay) > 0 && launchAt) {
        firstStart = launchAt + (Number(event.startDay) - 1) * dayMs;
        firstEnd = firstStart + Math.max(1, Number(event.durationDays) || 1) * dayMs - 1;
      }
      if (!firstStart || firstEnd < firstStart) return [];
      const intervalDays = Math.max(0, Number(event.repeatEveryDays) || 0);
      const count = intervalDays > 0 ? Math.max(1, Number(event.repeatCount) || 1) : 1;
      let index = intervalDays > 0 && rangeStart > firstEnd
        ? Math.max(0, Math.floor((rangeStart - firstStart) / (intervalDays * dayMs))) : 0;
      const result = [];
      for (; index < count; index += 1) {
        const startsAt = firstStart + index * intervalDays * dayMs;
        const endsAt = firstEnd + index * intervalDays * dayMs;
        if (startsAt > rangeEnd) break;
        if (endsAt >= rangeStart) result.push({ startsAt, endsAt, index });
        if (intervalDays <= 0) break;
      }
      return result;
    };
    const dayEvents = (dayStart) => {
      const dayEnd = dayStart + 24 * 60 * 60 * 1000 - 1;
      const local = state.calendarEvents.filter((event) => event.status !== 'cancelled'
        && calendarWindows(event, dayStart, dayEnd).length > 0);
      const release = datedReleaseEvents.filter((event) => {
        if (event.calendarEventId) return false;
        return calendarWindows(event, dayStart, dayEnd).length > 0;
      });
      return { local, release };
    };
    const addWeekdayHeadings = (target, short = false) => {
      for (const dayName of weekdays) {
        const heading = document.createElement('span');
        heading.className = short ? 'event-calendar-weekday event-calendar-weekday-short' : 'event-calendar-weekday';
        heading.textContent = short ? dayName.slice(0, 1) : dayName;
        target.append(heading);
      }
    };
    const note = $('#eventCalendarYearNote');
    if (serverYearView) {
      grid.className = 'event-calendar-grid event-calendar-year';
      const clock = state.serverClock || {};
      const launchAt = Number(clock.dayOneAt) || 0;
      const currentDay = Number(clock.serverDay) || 0;
      const toDayWindows = (event) => {
        if ((event.scheduleMode === 'server-day' || Number(event.startDay) > 0) && Number(event.startDay) > 0) {
          const start = Number(event.startDay);
          const duration = Math.max(1, Number(event.durationDays) || 1);
          const interval = Math.max(0, Number(event.repeatEveryDays) || 0);
          const count = interval > 0 ? Math.max(1, Number(event.repeatCount) || 1) : 1;
          return Array.from({ length: count }, (_, index) => ({
            start: start + index * interval,
            end: start + index * interval + duration - 1,
          }));
        }
        if (!launchAt || !Number(event.startsAt) || !Number(event.endsAt)) return [];
        return [{
          start: Math.floor((Number(event.startsAt) - launchAt) / 86400000) + 1,
          end: Math.floor((Number(event.endsAt) - launchAt) / 86400000) + 1,
        }];
      };
      const visibleLocal = state.calendarEvents.filter((event) => event.status !== 'cancelled')
        .flatMap((event) => toDayWindows(event).map((window) => ({ event, window })))
        .filter((entry) => entry.window.end >= 1 && entry.window.start <= 365);
      const visibleRelease = state.releaseCalendarEvents.filter((event) => !event.calendarEventId)
        .flatMap((event) => toDayWindows(event).map((window) => ({ event, window })))
        .filter((entry) => entry.window.end >= 1 && entry.window.start <= 365);
      if (note) note.textContent = launchAt
        ? `Day 1 started ${formatTimestamp(launchAt)}. This view follows the first 365 server days; release windows without a local schedule stay reference-only.`
        : 'Configure the realm Day 1 start time to anchor a server-year roster.';
      for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
        const firstServerDay = monthIndex * 30 + 1;
        const dayCount = monthIndex === 11 ? 35 : 30;
        const card = document.createElement('section');
        card.className = 'event-year-month';
        const title = document.createElement('div');
        title.className = 'event-year-month-title';
        title.textContent = `Month ${monthIndex + 1} · Days ${firstServerDay}–${firstServerDay + dayCount - 1}`;
        card.append(title);
        const dayGrid = document.createElement('div');
        dayGrid.className = 'event-calendar-grid event-calendar-mini-grid event-server-day-grid';
        for (let dayOffset = 0; dayOffset < dayCount; dayOffset += 1) {
          const serverDay = firstServerDay + dayOffset;
          const local = visibleLocal.filter((entry) => serverDay >= entry.window.start && serverDay <= entry.window.end);
          const release = visibleRelease.filter((entry) => serverDay >= entry.window.start && serverDay <= entry.window.end);
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'event-year-day' + (local.length ? ' has-local-event' : '')
            + (release.length ? ' has-release-event' : '') + (serverDay === currentDay ? ' current-server-day' : '');
          button.dataset.calendarServerDay = String(serverDay);
          button.textContent = String(serverDay);
          const names = [...local.map((entry) => entry.event.name), ...release.map((entry) => entry.event.name)];
          if (names.length) button.title = names.join(' · ');
          dayGrid.append(button);
        }
        card.append(dayGrid);
        grid.append(card);
      }
      return;
    }
    if (yearView) {
      grid.className = 'event-calendar-grid event-calendar-year';
      const yearStart = new Date(year, 0, 1).getTime();
      const yearEnd = new Date(year + 1, 0, 1).getTime() - 1;
      const datedCount = datedReleaseEvents.filter((event) => Number(event.startsAt) <= yearEnd && Number(event.endsAt) >= yearStart).length;
      const recurringCount = state.releaseCalendarEvents.filter((event) => event.status === 'recurring').length;
      if (note) note.textContent = `${datedCount} release activities have dated windows in ${year}. ${recurringCount} recurring timetables are listed in the roster; their exact run dates remain governed by the game schedule. Unscheduled release groups are listed without invented dates.`;
      for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
        const month = new Date(year, monthIndex, 1);
        const card = document.createElement('section');
        card.className = 'event-year-month';
        const monthButton = document.createElement('button');
        monthButton.type = 'button';
        monthButton.className = 'event-year-month-title';
        monthButton.dataset.calendarMonth = String(month.getTime());
        monthButton.textContent = month.toLocaleDateString(undefined, { month: 'long' });
        card.append(monthButton);
        const miniGrid = document.createElement('div');
        miniGrid.className = 'event-calendar-grid event-calendar-mini-grid';
        addWeekdayHeadings(miniGrid, true);
        const offset = (month.getDay() + 6) % 7;
        const days = new Date(year, monthIndex + 1, 0).getDate();
        for (let blank = 0; blank < offset; blank += 1) {
          const spacer = document.createElement('span');
          spacer.className = 'event-year-day-spacer';
          miniGrid.append(spacer);
        }
        for (let day = 1; day <= days; day += 1) {
          const date = new Date(year, monthIndex, day);
          const dayStart = date.getTime();
          const matches = dayEvents(dayStart);
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'event-year-day'
            + (matches.local.length ? ' has-local-event' : '')
            + (matches.release.length ? ' has-release-event' : '');
          button.dataset.calendarDate = String(dayStart);
          button.textContent = String(day);
          const names = [...matches.local.map((event) => event.name), ...matches.release.map((event) => event.name)];
          if (names.length) button.title = names.join(' · ');
          miniGrid.append(button);
        }
        card.append(miniGrid);
        grid.append(card);
      }
      return;
    }
    grid.className = 'event-calendar-grid';
    if (note) {
      const recurringCount = state.releaseCalendarEvents.filter((event) => event.status === 'recurring').length;
      note.textContent = `${datedReleaseEvents.length} dated release activities are in the roster · ${recurringCount} recurring timetables are listed below and in the normal roster.`;
    }
    addWeekdayHeadings(grid);
    const offset = (selectedMonth.getDay() + 6) % 7;
    const firstDay = new Date(year, selectedMonth.getMonth(), 1 - offset);
    for (let index = 0; index < 42; index += 1) {
      const date = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + index);
      const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
      const cell = document.createElement('div');
      cell.className = 'event-calendar-day' + (date.getMonth() === selectedMonth.getMonth() ? '' : ' outside-month');
      cell.setAttribute('role', 'gridcell');
      const dayButton = document.createElement('button');
      dayButton.type = 'button';
      dayButton.className = 'event-calendar-day-number';
      dayButton.dataset.calendarDate = String(dayStart);
      dayButton.textContent = String(date.getDate());
      cell.append(dayButton);
      const matching = dayEvents(dayStart);
      const releaseForDay = matching.release.filter((event) => {
        const startsAt = Number(event.startsAt) || 0;
        const endsAt = Number(event.endsAt) || 0;
        return endsAt - startsAt <= 31 * 24 * 60 * 60 * 1000
          || date.getDate() === 1
          || new Date(startsAt).toDateString() === date.toDateString();
      });
      for (const event of matching.local) {
        const chip = document.createElement('button');
        chip.type = 'button';
        const status = eventCalendarStatus(event);
        chip.className = 'event-calendar-chip' + (status === 'Active' ? ' active' : '') + (status === 'Cancelled' ? ' cancelled' : '');
        chip.dataset.eventCalendarEdit = String(event.id);
        chip.title = String(event.name || 'Local event') + ' · ' + status;
        chip.textContent = String(event.name || 'Local event');
        cell.append(chip);
      }
      for (const event of releaseForDay) {
        const chip = document.createElement('span');
        chip.className = 'event-calendar-chip release' + (event.status === 'active' ? ' active' : '');
        chip.title = String(event.name || 'Release event') + ' · ' + String(event.statusLabel || '')
          + ' · ' + String(event.schedule || '') + ' · ' + String(event.rewardSummary || '');
        chip.textContent = String(event.name || 'Release event') + ' · release';
        cell.append(chip);
      }
      grid.append(cell);
    }
  }

  function renderEventReleaseRoster() {
    const body = $('#eventReleaseRosterBody');
    if (!body) return;
    const filter = String($('#eventCalendarActivityFilter').value || 'all');
    const rows = state.releaseCalendarEvents.filter((event) => {
      if (filter === 'active') return event.status === 'active' || event.status === 'available';
      if (filter === 'scheduled') return event.status === 'scheduled';
      if (filter === 'recurring') return event.status === 'recurring';
      if (filter === 'other') return !['active', 'available', 'scheduled', 'recurring'].includes(event.status);
      return true;
    });
    body.replaceChildren();
    if (!rows.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 6;
      cell.className = 'ledger-empty-row';
      cell.textContent = state.releaseCalendarEvents.length ? 'No release-backed events match this filter.' : 'No release-backed activity was returned.';
      row.append(cell);
      body.append(row);
      return;
    }
    for (const event of rows) {
      const row = document.createElement('tr');
      const nameCell = document.createElement('td');
      const name = document.createElement('strong');
      name.textContent = String(event.name || 'Event activity');
      const category = document.createElement('small');
      category.className = 'event-roster-source';
      category.textContent = String(event.category || 'Release activity');
      nameCell.append(name, category);
      const schedule = document.createElement('td');
      schedule.textContent = event.scheduleMode === 'server-day' && Number(event.startDay) > 0
        ? `Server day ${Number(event.startDay)} · ${Number(event.durationDays) || 1} days`
        : event.startsAt && event.endsAt
          ? formatTimestamp(event.startsAt) + ' – ' + formatTimestamp(event.endsAt)
          : String(event.schedule || 'No schedule published in this release table.');
      const rewards = document.createElement('td');
      rewards.textContent = String(event.rewardSummary || 'Release-managed reward data');
      const statusCell = document.createElement('td');
      const status = document.createElement('span');
      status.className = 'event-runtime-pill' + (event.status === 'active' || event.status === 'available' ? ' active' : '');
      status.textContent = String(event.statusLabel || event.status || 'Unknown');
      statusCell.append(status);
      const source = document.createElement('td');
      source.textContent = String(event.source || 'Bundled client/release data');
      const actions = document.createElement('td');
      if (event.editable && event.sourceActiveId) {
        const manage = document.createElement('button');
        manage.type = 'button';
        manage.className = 'ghost ev-btn-sm';
        manage.dataset.eventReleaseManage = String(event.sourceActiveId);
        manage.textContent = 'Manage';
      manage.title = event.editorType === 'official-hot-event'
        ? 'Set this official Hot Event schedule; its captured reward and progress handlers are active'
        : event.editorType === 'official-hot-preview'
        ? 'Set this official Hot Event preview title and display window; claims remain disabled'
        : event.editorType === 'memory-card'
        ? 'Set Memory Flips duration and its optional reward pool'
        : event.editorType === 'new-active'
          ? 'Set this native New Active duration and level range'
          : event.editorType === 'wish-recruit'
            ? 'Set Wish Recruitment availability window'
          : 'Set the event duration and an optional one-time reward package';
        actions.append(manage);
      } else {
        actions.textContent = 'Release managed';
      }
      row.append(nameCell, schedule, rewards, statusCell, source, actions);
      body.append(row);
    }
  }

  function resetEventCalendarForm(dayTimestamp = null) {
    state.editingCalendarEventId = 0;
    state.editingCalendarSourceActiveId = '';
    state.calendarRewardsDraft = [];
    const hasSelectedCalendarDate = dayTimestamp !== null && dayTimestamp !== undefined
      && Number.isFinite(Number(dayTimestamp));
    const start = new Date(hasSelectedCalendarDate ? Number(dayTimestamp) : Date.now());
    if (hasSelectedCalendarDate && start.getHours() === 0 && start.getMinutes() === 0 && start.getSeconds() === 0) start.setHours(10, 0, 0, 0);
    const roundedStart = new Date(Math.ceil(start.getTime() / 60000) * 60000);
    const end = new Date(roundedStart.getTime() + 24 * 60 * 60 * 1000);
    $('#eventCalendarFormTitle').textContent = 'Create local event';
    $('#eventCalendarRewardHeading').textContent = 'Rewards';
    $('#eventCalendarName').value = '';
    $('#eventCalendarDescription').value = '';
    $('#eventCalendarScheduleMode').value = hasSelectedCalendarDate ? 'absolute' : 'server-day';
    $('#eventCalendarStartDay').value = '1';
    $('#eventCalendarDurationDays').value = '7';
    $('#eventCalendarRepeatEveryDays').value = '0';
    $('#eventCalendarRepeatCount').value = '1';
    $('#eventCalendarMinGrade').value = '0';
    $('#eventCalendarMaxGrade').value = '0';
    $('#eventCalendarStart').value = toDateTimeLocal(roundedStart.getTime());
    $('#eventCalendarEnd').value = toDateTimeLocal(end.getTime());
    $('#btnSaveEventCalendar').textContent = 'Save event';
    updateEventCalendarScheduleMode();
    updateCalendarRewardMode();
    renderEventCalendarRewards();
    setMessage($('#eventCalendarStatus'), 'Schedule the event and add one or more item/currency rewards.');
  }

  function editEventCalendarEntry(eventId) {
    const event = state.calendarEvents.find((entry) => Number(entry.id) === Number(eventId));
    if (!event) return;
    state.editingCalendarEventId = Number(event.id);
    state.editingCalendarSourceActiveId = String(event.sourceActiveId || '');
    state.calendarRewardsDraft = Array.isArray(event.rewards) ? event.rewards.map((reward) => ({ ...reward })) : [];
    const memoryCard = isMemoryCardCalendarEditor();
    const wishRecruit = isWishRecruitCalendarEditor();
    const officialPreview = isOfficialHotPreviewEditor();
    $('#eventCalendarFormTitle').textContent = memoryCard ? 'Manage Memory Flips'
      : wishRecruit ? 'Manage Wish Recruitment availability'
      : officialPreview ? 'Manage official Hot Event preview'
      : state.editingCalendarSourceActiveId ? 'Manage existing Hot Events group' : 'Edit local event';
    $('#eventCalendarRewardHeading').textContent = memoryCard ? 'Custom Memory Flips pool (optional)'
      : wishRecruit ? 'Release reward rules'
      : officialPreview ? 'Preview only · no claims'
      : state.editingCalendarSourceActiveId ? 'Additional reward package' : 'Rewards';
    $('#eventCalendarName').value = String(event.name || '');
    $('#eventCalendarDescription').value = String(event.description || '');
    $('#eventCalendarScheduleMode').value = event.scheduleMode === 'server-day' ? 'server-day' : 'absolute';
    $('#eventCalendarStartDay').value = String(Number(event.startDay) || 1);
    $('#eventCalendarDurationDays').value = String(Number(event.durationDays) || 1);
    $('#eventCalendarRepeatEveryDays').value = String(Number(event.repeatEveryDays) || 0);
    $('#eventCalendarRepeatCount').value = String(Number(event.repeatCount) || 1);
    $('#eventCalendarMinGrade').value = String(Number(event.minGrade) || 0);
    $('#eventCalendarMaxGrade').value = String(Number(event.maxGrade) || 0);
    $('#eventCalendarStart').value = toDateTimeLocal(event.startsAt);
    $('#eventCalendarEnd').value = toDateTimeLocal(event.endsAt);
    $('#btnSaveEventCalendar').textContent = memoryCard ? 'Save Memory Flips schedule'
      : wishRecruit ? 'Save Wish Recruitment schedule'
      : officialPreview ? 'Save preview window'
      : state.editingCalendarSourceActiveId ? 'Save schedule and reward' : 'Save changes';
    updateEventCalendarScheduleMode();
    updateCalendarRewardMode();
    renderEventCalendarRewards();
    setMessage($('#eventCalendarStatus'), memoryCard
      ? 'The native game event uses this exact schedule. An empty reward list keeps the release pool; a custom pool applies to newly created boards.'
      : wishRecruit
        ? 'This schedule gates Wish Recruitment operations 1–4, 11, and 12. The release pool, pity, costs, and claim limits stay unchanged.'
      : officialPreview ? 'The game will show this title during the selected local preview window. Rewards and claims remain disabled.'
      : state.editingCalendarSourceActiveId
        ? 'Editing a release-backed group. Its existing release offers stay intact; this adds one claimable local reward package during the saved window.'
      : 'Editing event #' + String(event.id) + '. Saving updates its in-game duration and rewards.', 'ok');
    $('#eventCalendarForm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function manageReleaseHotEvent(sourceActiveId) {
    const realmId = eventCalendarRealmId();
    if (state.calendarLoadedRealm !== realmId) {
      await loadEventCalendar();
      if (state.calendarLoadedRealm !== realmId) return;
    }
    const releaseEvent = state.releaseCalendarEvents.find((entry) => entry.editable
      && String(entry.sourceActiveId || '') === String(sourceActiveId || ''));
    if (!releaseEvent) return;
    const existing = state.calendarEvents.find((entry) => String(entry.sourceActiveId || '') === String(sourceActiveId));
    if (existing) {
      editEventCalendarEntry(existing.id);
      return;
    }
    resetEventCalendarForm();
    state.editingCalendarSourceActiveId = String(sourceActiveId);
    const memoryCard = isMemoryCardCalendarEditor();
    const wishRecruit = isWishRecruitCalendarEditor();
    const nativeSpecial = String(sourceActiveId).startsWith('new-active:');
    const officialPreview = isOfficialHotPreviewEditor();
    $('#eventCalendarFormTitle').textContent = memoryCard ? 'Manage Memory Flips'
      : wishRecruit ? 'Manage Wish Recruitment availability'
      : nativeSpecial ? 'Manage native New Active schedule'
      : officialPreview ? 'Manage official Hot Event preview' : 'Manage existing Hot Events group';
    $('#eventCalendarRewardHeading').textContent = memoryCard ? 'Custom Memory Flips pool (optional)'
      : wishRecruit ? 'Release reward rules'
      : nativeSpecial ? 'Native release rewards'
      : officialPreview ? 'Preview only · no claims' : 'Additional reward package';
    $('#eventCalendarName').value = String(releaseEvent.name || 'Hot Events');
    $('#eventCalendarDescription').value = memoryCard
      ? 'Scheduled Memory Flips event.' : wishRecruit ? 'Scheduled local Wish Recruitment window.'
        : officialPreview ? 'Official Hot Event preview. Rewards are not available on this realm yet.' : 'Scheduled local reward package.';
    $('#btnSaveEventCalendar').textContent = memoryCard ? 'Save Memory Flips schedule'
      : wishRecruit ? 'Save Wish Recruitment schedule'
      : officialPreview ? 'Save preview window' : 'Save schedule and reward';
    updateCalendarRewardMode();
    setMessage($('#eventCalendarStatus'), memoryCard
      ? 'Set the native event duration. Leave rewards empty to use t_s_memorycard, or add 10–12 item rewards for custom boards.'
      : wishRecruit
        ? 'Set when the local Wish Recruitment handlers are available. Release pool, pity, costs, and claim rules stay unchanged.'
      : nativeSpecial
        ? 'Set the activation window for this native New Active event. Its existing claim handler and release reward rules remain in use.'
      : officialPreview ? 'Set the local display window and title. The client will show the entry, with rewards and claims disabled.'
        : 'Set the activation window. Release offers stay intact; an extra claimable package is optional.', 'ok');
    $('#eventCalendarForm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function addEventCalendarReward() {
    if (isMemoryCardCalendarEditor() && state.calendarRewardsDraft.length >= 12) {
      return setMessage($('#eventCalendarStatus'), 'A custom Memory Flips pool can have 10–12 item rewards.', 'bad');
    }
    if (state.calendarRewardsDraft.length >= 12) {
      return setMessage($('#eventCalendarStatus'), 'An event can have at most 12 reward entries.', 'bad');
    }
    const type = $('#eventRewardType').value;
    if (type === 'item') {
      const templateId = Number($('#eventRewardTemplateId').value);
      const count = Number($('#eventRewardCount').value);
      if (!Number.isSafeInteger(templateId) || templateId <= 0 || !Number.isSafeInteger(count) || count <= 0) {
        return setMessage($('#eventCalendarStatus'), 'Enter a positive item template ID and quantity.', 'bad');
      }
      state.calendarRewardsDraft.push({ type, templateId, count, isBind: $('#eventRewardBind').checked });
      $('#eventRewardTemplateId').value = '';
      $('#eventRewardCount').value = '1';
    } else {
      const amount = Number($('#eventRewardAmount').value);
      if (!Number.isSafeInteger(amount) || amount <= 0) return setMessage($('#eventCalendarStatus'), 'Reward amount must be a positive whole number.', 'bad');
      state.calendarRewardsDraft.push({ type, amount });
      $('#eventRewardAmount').value = '1000';
    }
    renderEventCalendarRewards();
    setMessage($('#eventCalendarStatus'), 'Reward added. Save the event to publish it.', 'ok');
  }

  async function loadEventCalendar() {
    const requestId = ++state.calendarRequest;
    const realmId = eventCalendarRealmId();
    if (!realmId) return;
    setMessage($('#eventCalendarStatus'), 'Loading scheduled events…');
    try {
      const result = await api('/api/admin/event-calendar?realmId=' + encodeURIComponent(realmId));
      if (requestId !== state.calendarRequest || eventCalendarRealmId() !== realmId) return;
      state.calendarEvents = Array.isArray(result.events) ? result.events : [];
      state.serverClock = result.serverClock || null;
      state.releaseCalendarEvents = Array.isArray(result.releaseEvents) ? result.releaseEvents : [];
      state.calendarLoadedRealm = realmId;
      state.releaseEventTotals = result.releaseEventTotals || null;
      const clock = state.serverClock;
      $('#eventCalendarServerClock').textContent = clock && Number(clock.dayOneAt) > 0
        ? `Realm Day ${Number(clock.serverDay) || 0} · Day 1 began ${formatTimestamp(clock.dayOneAt)} · the yearly roster is anchored to this clock.`
        : 'This realm has no configured Day 1 start time.';
      if (state.releaseEventTotals) {
        const totals = state.releaseEventTotals;
        $('#eventReleaseTotals').textContent = formatNumber(totals.hotEventGroups) + ' Hot Events release groups · '
          + formatNumber(totals.hotEventPackageRows) + ' package rows · '
          + formatNumber(totals.specialActivityRows) + ' configured New Active rows · '
          + formatNumber(totals.seasonScheduleRows) + ' seasonal schedule rows · '
          + formatNumber(totals.recurringScheduleRows) + ' recurring client timetables';
      }
      renderEventCalendar();
      renderEventCalendarRows();
      renderEventReleaseRoster();
      renderEventRoster();
      setMessage($('#eventCalendarStatus'), state.calendarEvents.length + ' calendar event'
        + (state.calendarEvents.length === 1 ? '' : 's') + ' loaded for ' + realmId + '.', 'ok');
    } catch (error) {
      if (requestId !== state.calendarRequest) return;
      state.calendarEvents = [];
      state.serverClock = null;
      state.releaseCalendarEvents = [];
      state.calendarLoadedRealm = realmId;
      renderEventCalendar();
      renderEventCalendarRows();
      renderEventReleaseRoster();
      renderEventRoster();
      setMessage($('#eventCalendarStatus'), 'Could not load event calendar: ' + error.message, 'bad');
    }
  }

  async function saveEventCalendar(event) {
    event.preventDefault();
    const realmId = eventCalendarRealmId();
    if (!realmId) return setMessage($('#eventCalendarStatus'), 'Choose a realm for this event.', 'bad');
    const memoryCard = isMemoryCardCalendarEditor();
    if (memoryCard && state.calendarRewardsDraft.length > 0
      && (state.calendarRewardsDraft.length < 10 || state.calendarRewardsDraft.length > 12
        || state.calendarRewardsDraft.some((reward) => reward.type !== 'item'))) {
      return setMessage($('#eventCalendarStatus'), 'Use no rewards to keep the release pool, or add 10–12 item rewards for a custom pool.', 'bad');
    }
    const releaseGroup = Boolean(state.editingCalendarSourceActiveId) && !memoryCard;
    if (!memoryCard && !releaseGroup && !state.calendarRewardsDraft.length) return setMessage($('#eventCalendarStatus'), 'Add at least one event reward.', 'bad');
    const scheduleMode = $('#eventCalendarScheduleMode').value;
    const startDay = Number($('#eventCalendarStartDay').value);
    const durationDays = Number($('#eventCalendarDurationDays').value);
    const repeatEveryDays = Number($('#eventCalendarRepeatEveryDays').value || 0);
    const repeatCount = Number($('#eventCalendarRepeatCount').value || 1);
    if (scheduleMode === 'server-day'
      && (!Number.isSafeInteger(startDay) || startDay < 1 || startDay > 366
        || !Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 366)) {
      return setMessage($('#eventCalendarStatus'), 'Choose a server start day and duration from 1 to 366.', 'bad');
    }
    if (!Number.isSafeInteger(repeatEveryDays) || repeatEveryDays < 0 || repeatEveryDays > 365
      || !Number.isSafeInteger(repeatCount) || repeatCount < 1 || repeatCount > 52
      || (repeatEveryDays > 0 && (!state.editingCalendarSourceActiveId || scheduleMode !== 'server-day'
        || repeatCount < 2 || durationDays > repeatEveryDays
        || startDay + repeatEveryDays * (repeatCount - 1) > 366))) {
      return setMessage($('#eventCalendarStatus'), 'Repeat schedules require a managed release event, server-day dates, a duration no longer than the interval, and all starts in Year 1.', 'bad');
    }
    const startsAt = new Date($('#eventCalendarStart').value);
    const endsAt = new Date($('#eventCalendarEnd').value);
    if (scheduleMode === 'absolute'
      && (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt)) {
      return setMessage($('#eventCalendarStatus'), 'Choose a valid start and an end time after it.', 'bad');
    }
    const minGrade = Number($('#eventCalendarMinGrade').value || 0);
    const maxGrade = Number($('#eventCalendarMaxGrade').value || 0);
    if (!Number.isSafeInteger(minGrade) || minGrade < 0 || minGrade > 160
      || !Number.isSafeInteger(maxGrade) || maxGrade < 0 || maxGrade > 160
      || (minGrade && maxGrade && maxGrade < minGrade)) {
      return setMessage($('#eventCalendarStatus'), 'Character levels must be 0–160, and the maximum must be at least the minimum.', 'bad');
    }
    const editingReleaseGroup = Boolean(state.editingCalendarSourceActiveId);
    const officialPreview = isOfficialHotPreviewEditor();
    const body = {
      realmId,
      ...(state.editingCalendarEventId ? { id: state.editingCalendarEventId } : {}),
      sourceActiveId: state.editingCalendarSourceActiveId,
      name: $('#eventCalendarName').value.trim(),
      description: $('#eventCalendarDescription').value.trim(),
      scheduleMode,
      ...(scheduleMode === 'server-day' ? { startDay, durationDays } : {
        startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(),
      }),
      minGrade,
      maxGrade,
      repeatEveryDays,
      repeatCount,
      rewards: state.calendarRewardsDraft,
    };
    $('#btnSaveEventCalendar').disabled = true;
    try {
      const result = await api('/api/admin/event-calendar/save', { method: 'POST', body: JSON.stringify(body) });
      state.eventCalendarMonth = new Date(Number(result.event.startsAt));
      resetEventCalendarForm();
      await loadEventCalendar();
      setMessage($('#eventCalendarStatus'), editingReleaseGroup
        ? officialPreview ? 'Preview saved. The game sidebar now follows this Admin display window; rewards remain closed.'
          : memoryCard ? 'Memory Flips schedule and reward pool saved. The native game event will use these settings.'
          : state.calendarRewardsDraft.length
            ? 'Schedule saved. Release offers remain intact, with one extra reward package during this window.'
            : 'Schedule saved. Release offers will appear during this window.'
        : 'Event saved. Its calendar window and rewards are active for its scheduled duration.', 'ok');
    } catch (error) {
      setMessage($('#eventCalendarStatus'), error.message, 'bad');
    } finally { $('#btnSaveEventCalendar').disabled = false; }
  }

  async function cancelEventCalendar(eventId) {
    const event = state.calendarEvents.find((entry) => Number(entry.id) === Number(eventId));
    const memoryCard = event && String(event.sourceActiveId || '') === MEMORY_CARD_EVENT_SOURCE;
    const nativeSpecial = event && String(event.sourceActiveId || '').startsWith('new-active:');
    if (!event || !window.confirm(event.sourceActiveId
      ? memoryCard
        ? 'Close Memory Flips? The native game event will stop accepting actions until it is scheduled again.'
        : nativeSpecial
          ? 'Close “' + String(event.name) + '”? Its native New Active window and claims will be disabled.'
          : 'Cancel the local schedule for “' + String(event.name) + '”? It will disappear from Hot Events until scheduled again.'
      : 'Cancel “' + String(event.name) + '”? Players will no longer see or claim it.')) return;
    try {
      await api('/api/admin/event-calendar/cancel', {
        method: 'POST', body: JSON.stringify({ realmId: eventCalendarRealmId(), id: Number(eventId) }),
      });
      if (state.editingCalendarEventId === Number(eventId)) resetEventCalendarForm();
      await loadEventCalendar();
      setMessage($('#eventCalendarStatus'), event.sourceActiveId
        ? memoryCard ? 'Memory Flips is closed in the game.'
          : nativeSpecial ? 'New Active schedule cancelled and closed in the game.'
            : 'Local schedule cancelled. The event is hidden in Hot Events.'
        : 'Event cancelled and removed from the in-game Hot Events feed.', 'ok');
    } catch (error) { setMessage($('#eventCalendarStatus'), error.message, 'bad'); }
  }

  function renderCampaignRows(rows, body, includeType) {
    if (!body) return;
    body.replaceChildren();
    if (!rows.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = includeType ? 7 : 6;
      cell.className = 'ledger-empty-row';
      cell.textContent = 'No campaigns saved in this realm.';
      row.append(cell);
      body.append(row);
      return;
    }
    for (const campaign of rows) {
      const row = document.createElement('tr');
      const cells = [formatTimestamp(campaign.createdAt)];
      if (includeType) cells.push(campaign.kind === 'new-server' ? 'New server' : 'Event');
      cells.push(String(campaign.name || '') + ' · ' + String(campaign.title || ''));
      cells.push(campaign.targetMode === 'all' ? 'All characters' : 'Character #' + String(campaign.targetUserId || '—'));
      cells.push(String(campaign.status || 'draft'));
      const result = campaign.result || {};
      cells.push(campaign.status === 'sent'
        ? formatNumber(result.recipientCount) + ' delivered' + (Number(result.itemAttachments) ? ' · ' + formatNumber(result.itemAttachments) + ' item mails' : '')
        : campaign.status === 'failed' ? String(result.error || 'Delivery failed') : '—');
      const actionCell = document.createElement('td');
      if (campaign.status === 'draft') {
        const send = document.createElement('button');
        send.type = 'button'; send.className = 'ev-btn-sm'; send.dataset.campaignSend = String(campaign.id);
        send.dataset.campaignSummary = [campaign.name, campaign.title, String(campaign.contents || '').slice(0, 240), rewardSummary(campaign.rewards)].join(' · ');
        send.textContent = 'Send';
        const cancel = document.createElement('button');
        cancel.type = 'button'; cancel.className = 'ghost ev-btn-sm'; cancel.dataset.campaignCancel = String(campaign.id); cancel.textContent = 'Cancel';
        actionCell.append(send, cancel);
      } else actionCell.textContent = '—';
      for (const value of cells) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); }
      row.append(actionCell);
      body.append(row);
    }
  }

  async function loadCampaigns(forceKind = undefined) {
    const requestId = ++state.campaignRequest;
    const realmId = campaignRealmId();
    const kind = forceKind === undefined ? String($('#campaignFilter').value || '') : forceKind;
    if (!realmId) return;
    try {
      const result = await api('/api/admin/campaigns?realmId=' + encodeURIComponent(realmId));
      if (requestId !== state.campaignRequest) return;
      const campaigns = Array.isArray(result.campaigns) ? result.campaigns : [];
      renderCampaignRows(campaigns.filter((entry) => !kind || entry.kind === kind), $('#campaignBody'), true);
      renderCampaignRows(campaigns.filter((entry) => entry.kind === 'new-server'), $('#newCampaignBody'), false);
      setMessage($('#campaignStatus'), campaigns.length + ' saved campaign' + (campaigns.length === 1 ? '' : 's') + ' in ' + realmId + '.', '');
    } catch (error) {
      if (requestId !== state.campaignRequest) return;
      renderCampaignRows([], $('#campaignBody'), true);
      setMessage($('#campaignStatus'), error.message, 'bad');
    }
  }

  async function createCampaign(event) {
    event.preventDefault();
    const realmId = campaignRealmId();
    const targetMode = $('#campaignTarget').value;
    const character = state.selectedCharacter;
    if (!realmId) return setMessage($('#campaignStatus'), 'Choose a configured realm.', 'bad');
    if (targetMode === 'character' && (!character || String(character.realmId) !== realmId)) {
      return setMessage($('#campaignStatus'), 'Select a character in the campaign realm, or choose all characters.', 'bad');
    }
    const rewards = { currencies: {} };
    for (const [field, key] of [['campaignGold', 'gold'], ['campaignBalens', 'balens'], ['campaignBoundBalens', 'boundBalens'], ['campaignAdminCoins', 'adminCoins']]) {
      const amount = Number($('#' + field).value || 0);
      if (!Number.isSafeInteger(amount) || amount < 0) return setMessage($('#campaignStatus'), 'Reward amounts must be non-negative whole numbers.', 'bad');
      if (amount > 0) rewards.currencies[key] = amount;
    }
    const templateId = Number($('#campaignItemId').value || 0);
    const itemCount = Number($('#campaignItemCount').value || 1);
    if (templateId < 0 || !Number.isSafeInteger(templateId) || !Number.isSafeInteger(itemCount) || itemCount <= 0) {
      return setMessage($('#campaignStatus'), 'Item ID and quantity must be valid whole numbers.', 'bad');
    }
    if (templateId > 0) rewards.item = { templateId, count: itemCount };
    const body = {
      kind: $('#campaignKind').value, realmId,
      name: $('#campaignName').value.trim(), title: $('#campaignTitle').value.trim(),
      contents: $('#campaignContents').value.trim(), targetMode,
      ...(targetMode === 'character' ? { accountId: character.accountId, characterId: character.characterId } : {}),
      rewards,
    };
    $('#btnSaveCampaign').disabled = true;
    try {
      await api('/api/admin/campaigns', { method: 'POST', body: JSON.stringify(body) });
      setMessage($('#campaignStatus'), 'Campaign saved as a draft. Review its target before sending.', 'ok');
      $('#campaignName').value = '';
      $('#campaignTitle').value = '';
      $('#campaignContents').value = '';
      await loadCampaigns();
    } catch (error) { setMessage($('#campaignStatus'), error.message, 'bad'); }
    finally { $('#btnSaveCampaign').disabled = false; }
  }

  async function runCampaignAction(button, action) {
    const campaignId = Number(button.dataset[action === 'send' ? 'campaignSend' : 'campaignCancel']);
    if (!campaignId) return;
    const realmId = campaignRealmId();
    const operation = action === 'send' ? 'send' : 'cancel';
    const confirmation = action === 'send'
      ? 'Send this campaign now?\n\n' + String(button.dataset.campaignSummary || '') + '\n\n' + (button.closest('tr') && button.closest('tr').textContent.includes('All characters') ? 'This sends mail and rewards to every character in ' + realmId + '.' : 'This sends mail and rewards to the selected character.')
      : 'Cancel this unsent draft?';
    if (!window.confirm(confirmation)) return;
    button.disabled = true;
    try {
      const result = await api('/api/admin/campaigns/' + operation, {
        method: 'POST', body: JSON.stringify({ campaignId, realmId }),
      });
      setMessage($('#campaignStatus'), action === 'send'
        ? 'Delivered to ' + formatNumber(result.recipientCount) + ' character(s).' : 'Draft cancelled.', 'ok');
      await loadCampaigns();
      await refreshActivityForRealm(realmId);
    } catch (error) { setMessage($('#campaignStatus'), error.message, 'bad'); button.disabled = false; }
  }

  function selectedAdminRealm() {
    return String($('#codeRealm').value || state.dashboard && state.dashboard.currentRealm && state.dashboard.currentRealm.id || '');
  }

  function rewardSummary(rewards) {
    const pieces = [];
    for (const [key, amount] of Object.entries(rewards && rewards.currencies || {})) {
      const label = ({ gold: 'Gold', balens: 'Balens', boundBalens: 'Bound Balens', adminCoins: 'Admin Coins' })[key] || key;
      pieces.push(formatNumber(amount) + ' ' + label);
    }
    if (rewards && rewards.item) pieces.push(formatNumber(rewards.item.count) + ' × Item #' + rewards.item.templateId);
    return pieces.join(' · ') || 'No reward';
  }

  async function loadCodes() {
    const requestId = ++state.codeRequest;
    const realmId = selectedAdminRealm();
    if (!realmId) return;
    try {
      const result = await api('/api/admin/redeem-codes?realmId=' + encodeURIComponent(realmId));
      if (requestId !== state.codeRequest) return;
      const body = $('#codeBody'); body.replaceChildren();
      for (const code of Array.isArray(result.codes) ? result.codes : []) {
        const row = document.createElement('tr');
        const values = [code.code, rewardSummary(code.rewards), formatNumber(code.claims) + ' / ' + formatNumber(code.maxClaims), code.expiresAt ? formatTimestamp(code.expiresAt) : 'Never', code.active ? 'Active' : 'Inactive', code.note || '—'];
        for (const value of values) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); }
        const actionCell = document.createElement('td');
        if (code.active) { const deactivate = document.createElement('button'); deactivate.type = 'button'; deactivate.className = 'ghost ev-btn-sm'; deactivate.dataset.codeDeactivate = String(code.id); deactivate.textContent = 'Deactivate'; actionCell.append(deactivate); }
        row.append(actionCell); body.append(row);
      }
      if (!body.children.length) { const row = document.createElement('tr'); row.innerHTML = '<td colspan="7" class="ledger-empty-row">No codes created in this realm.</td>'; body.append(row); }
    } catch (error) { setMessage($('#codeStatus'), error.message, 'bad'); }
  }

  async function createCode(event) {
    event.preventDefault();
    const realmId = selectedAdminRealm();
    const currencies = {};
    for (const [field, key] of [['codeGold', 'gold'], ['codeBalens', 'balens'], ['codeBoundBalens', 'boundBalens'], ['codeAdminCoins', 'adminCoins']]) {
      const amount = Number($('#' + field).value || 0);
      if (!Number.isSafeInteger(amount) || amount < 0) return setMessage($('#codeStatus'), 'Reward amounts must be non-negative whole numbers.', 'bad');
      if (amount > 0) currencies[key] = amount;
    }
    const templateId = Number($('#codeItemId').value || 0);
    const itemCount = Number($('#codeItemCount').value || 1);
    if (templateId > 0) currencies.__item = 0;
    const rewards = { currencies };
    if (templateId > 0) rewards.item = { templateId, count: itemCount };
    delete currencies.__item;
    const expiresAt = $('#codeExpiry').value ? new Date($('#codeExpiry').value).getTime() : null;
    const body = { realmId, code: $('#codeValue').value.trim(), maxClaims: Number($('#codeMaxClaims').value), expiresAt, note: $('#codeNote').value.trim(), rewards };
    try {
      const result = await api('/api/admin/redeem-codes', { method: 'POST', body: JSON.stringify(body) });
      setMessage($('#codeStatus'), 'Created code ' + result.code.code + '.', 'ok');
      $('#codeValue').value = ''; $('#codeNote').value = '';
      await loadCodes();
      await refreshActivityForRealm(realmId);
    } catch (error) { setMessage($('#codeStatus'), error.message, 'bad'); }
  }

  async function claimCode(event) {
    event.preventDefault();
    const character = state.selectedCharacter;
    if (!character) return setMessage($('#claimCodeStatus'), 'Choose a character first.', 'bad');
    const body = { realmId: character.realmId, accountId: character.accountId, characterId: character.characterId, code: $('#claimCodeValue').value.trim() };
    $('#btnClaimCode').disabled = true;
    try {
      const result = await api('/api/admin/redeem-codes/claim', { method: 'POST', body: JSON.stringify(body) });
      setMessage($('#claimCodeStatus'), 'Redeemed for ' + result.character.nickName + ': ' + rewardSummary(result.rewards) + '.', 'ok');
      $('#claimCodeValue').value = '';
      await loadCharacters($('#accountSelect').value, selectedKey(character));
      await loadCodes();
      await refreshActivityForRealm(character.realmId);
    } catch (error) { setMessage($('#claimCodeStatus'), error.message, 'bad'); }
    finally { $('#btnClaimCode').disabled = !state.selectedCharacter; }
  }

  function renderCodeClaimTarget() {
    const character = state.selectedCharacter;
    $('#claimCodeTarget').textContent = character
      ? character.nickName + ' · ' + character.realmName + ' · Account ' + character.accountId
      : 'Choose a character in Characters first.';
    $('#btnClaimCode').disabled = !character;
  }

  function renderGmTarget() {
    const character = state.selectedCharacter;
    $('#gmTarget').textContent = character ? character.nickName + ' · ' + character.realmName : 'Choose a character in Characters first.';
    $('#btnSendGm').disabled = !character;
  }

  async function simulateTopup(event) {
    event.preventDefault();
    const character = state.selectedCharacter;
    const currency = $('#simulationCurrency').value;
    const amount = Number($('#simulationAmount').value);
    if (!character) return setMessage($('#simulationStatus'), 'Choose a character first.', 'bad');
    if (!['balens', 'boundBalens'].includes(currency) || !Number.isSafeInteger(amount) || amount <= 0) {
      return setMessage($('#simulationStatus'), 'Choose a supported currency and positive whole-number amount.', 'bad');
    }
    const label = currency === 'balens' ? 'Balens' : 'Bound Balens';
    if (!window.confirm('Add ' + formatNumber(amount) + ' ' + label + ' to ' + character.nickName + ' on ' + character.realmName + '? This is a local simulation with no external payment.')) return;
    $('#btnSimulateTopup').disabled = true;
    try {
      const result = await api('/api/admin/topup-simulation', { method: 'POST', body: JSON.stringify({ realmId: character.realmId, accountId: character.accountId, characterId: character.characterId, currency, amount }) });
      setMessage($('#simulationStatus'), 'Added ' + formatNumber(result.amount) + ' ' + label + ' to ' + result.character.nickName + (result.rechargeCredited ? ' · recharge credit and VIP XP updated.' : '.'), 'ok');
      await loadCharacters($('#accountSelect').value, selectedKey(character));
      await refreshActivityForRealm(character.realmId);
    } catch (error) { setMessage($('#simulationStatus'), error.message, 'bad'); }
    finally { $('#btnSimulateTopup').disabled = !state.selectedCharacter; }
  }

  async function simulateStoreProduct(event) {
    event.preventDefault();
    const character = state.selectedCharacter;
    const product = state.storeProducts.find((item) => item.id === $('#storePurchaseProduct').value
      && item.available);
    if (!character) return setMessage($('#storePurchaseStatus'), 'Choose a character first.', 'bad');
    if (!product) return setMessage($('#storePurchaseStatus'), 'Choose a product with local settlement support.', 'bad');
    const optionParts = String($('#storeActiveType').value || '0:0').split(':');
    const templateId = Math.max(0, Number(optionParts[0]) || 0);
    const activeType = Math.max(0, Number(optionParts[1]) || 0);
    const freePointNote = Number(product.unsettledFreePoint) > 0
      ? ' The release FreePoint value (' + formatNumber(product.unsettledFreePoint)
        + ') is not represented as a local game balance and will not be credited.' : '';
    const warning = 'Deduct ' + formatNumber(product.adminCoinsCost) + ' Admin Coins for ' + product.name
      + ' and grant ' + product.reward + ' to ' + character.nickName + ' on ' + character.realmName
      + '? This is a local simulation with no external payment.' + freePointNote;
    if (!window.confirm(warning)) return;
    $('#btnSimulateStoreProduct').disabled = true;
    try {
      const requestId = window.crypto && typeof window.crypto.randomUUID === 'function'
        ? window.crypto.randomUUID()
        : Date.now().toString(16) + '-' + Math.random().toString(16).slice(2).padEnd(16, '0');
      const result = await api('/api/admin/store-simulation', {
        method: 'POST',
        body: JSON.stringify({
          realmId: character.realmId,
          accountId: character.accountId,
          characterId: character.characterId,
          productId: product.id,
          templateId,
          activeType,
          requestId,
        }),
      });
      setMessage($('#storePurchaseStatus'), (result.replayed ? 'Already processed: ' : 'Applied: ')
        + product.name + ' for ' + formatNumber(product.adminCoinsCost) + ' Admin Coins · '
        + formatNumber(result.adminCoinsRemaining) + ' Admin Coins remain.', 'ok');
      await loadCharacters($('#accountSelect').value, selectedKey(character));
      await Promise.all([refreshActivityForRealm(character.realmId), loadCatalog('store')]);
    } catch (error) {
      setMessage($('#storePurchaseStatus'), error.message, 'bad');
    } finally {
      updateStorePurchaseState();
    }
  }

  async function sendGmNotice(event) {
    event.preventDefault();
    const character = state.selectedCharacter;
    if (!character) return setMessage($('#gmStatus'), 'Choose a character first.', 'bad');
    const title = $('#gmTitle').value.trim(); const contents = $('#gmContents').value.trim();
    if (!title || title.length > 50 || !contents || contents.length > 1000) return setMessage($('#gmStatus'), 'Enter a subject (up to 50 characters) and message (up to 1,000 characters).', 'bad');
    if (!window.confirm('Send this GM notice to ' + character.nickName + ' on ' + character.realmName + '?')) return;
    $('#btnSendGm').disabled = true;
    try {
      const result = await api('/api/admin/mail-notice', { method: 'POST', body: JSON.stringify({ realmId: character.realmId, accountId: character.accountId, characterId: character.characterId, title, contents }) });
      setMessage($('#gmStatus'), 'Notice sent to ' + result.character.nickName + '.', 'ok');
      $('#gmContents').value = '';
      await loadInventory(character);
      await refreshActivityForRealm(character.realmId);
    } catch (error) { setMessage($('#gmStatus'), error.message, 'bad'); }
    finally { $('#btnSendGm').disabled = !state.selectedCharacter; }
  }

  async function loadMonitoring() {
    const requestId = ++state.monitorRequest;
    const realmId = String($('#activityRealm').value || state.dashboard && state.dashboard.currentRealm && state.dashboard.currentRealm.id || '');
    if (!realmId) return;
    setMessage($('#monitorStatus'), 'Reading realm process metrics…');
    try {
      const result = await api('/api/admin/monitoring?realmId=' + encodeURIComponent(realmId));
      if (requestId !== state.monitorRequest) return;
      const runtime = result.runtime || {}; const memory = runtime.memory || {}; const players = result.players || {};
      $('#monitorRuntime').textContent = formatDuration(runtime.uptimeSeconds);
      $('#monitorMemory').textContent = formatBytes(memory.rssBytes) + ' / ' + formatBytes(memory.heapUsedBytes);
      $('#monitorOnline').textContent = formatNumber(players.onlineCharacters);
      $('#monitorEvents').textContent = formatNumber(result.eventsLast24Hours);
      const details = $('#monitorDetails'); details.replaceChildren();
      for (const [label, value] of [['Realm', (result.realm && result.realm.name) || realmId], ['Process ID', runtime.pid], ['Node version', runtime.node], ['Started', formatTimestamp(runtime.startedAt)], ['Heap allocated', formatBytes(memory.heapTotalBytes)], ['External memory', formatBytes(memory.externalBytes)], ['Characters with accounts', formatNumber(players.accountsWithCharacters)], ['Metrics updated', formatTimestamp(result.observedAt)]]) {
        const dt = document.createElement('dt'); dt.textContent = label; const dd = document.createElement('dd'); dd.textContent = String(value ?? '—'); details.append(dt, dd);
      }
      setMessage($('#monitorStatus'), 'Metrics loaded from ' + (result.realm && result.realm.name || realmId) + '.', 'ok');
    } catch (error) { setMessage($('#monitorStatus'), error.message, 'bad'); }
  }

  function formatBytes(value) {
    const bytes = Math.max(0, Number(value) || 0);
    if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
    if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(0) + ' MB';
    return (bytes / 1024).toFixed(0) + ' KB';
  }

  function renderServers() {
    const root = $('#serverStatusList');
    if (!root) return;
    root.replaceChildren();
    const realms = state.dashboard && Array.isArray(state.dashboard.realms) ? state.dashboard.realms : [];
    for (const realm of realms) {
      const card = document.createElement('article'); card.className = 'server-status-card';
      const title = document.createElement('strong'); title.textContent = String(realm.name || realm.id);
      const id = document.createElement('span'); id.className = 'muted'; id.textContent = String(realm.id || '');
      const pill = document.createElement('span'); pill.className = 'realm-status-pill ' + (realm.status === 'online' ? 'online' : 'offline');
      pill.textContent = realm.status === 'online' ? 'Online' : (realm.status === 'unconfigured' ? 'Not configured' : 'Offline');
      card.append(title, id, pill); root.append(card);
    }
    const metrics = state.dashboard && state.dashboard.localMetrics || {};
    $('#serverMetrics').textContent = state.dashboard
      ? (state.dashboard.currentRealm.name || 'Local realm') + ' · ' + formatNumber(metrics.accountsWithCharacters) + ' characters · ' + formatNumber(metrics.charactersOnline) + ' online · uptime ' + formatDuration(metrics.uptimeSeconds)
      : 'Server status is unavailable.';
  }

  async function loadCatalog(section) {
    const requestId = ++state.catalogRequest;
    try {
      const result = await api('/api/admin/catalog?section=' + encodeURIComponent(section));
      if (requestId !== state.catalogRequest) return;
      if (section === 'store') {
        state.storeProducts = Array.isArray(result.rechargePackages) ? result.rechargePackages : [];
        const recharge = $('#storeRechargeBody'); recharge.replaceChildren();
        for (const item of state.storeProducts) {
          const row = document.createElement('tr');
          const values = [
            String(item.name || '') + ' · ' + String(item.id || ''),
            item.price,
            item.reward,
            String(item.productTypeName || item.productType),
            item.available ? (Number(item.unsettledFreePoint) > 0
              ? 'Available · local game rewards settle; FreePoint ' + formatNumber(item.unsettledFreePoint) + ' is not credited'
              : 'Available in local simulation')
              : 'Unavailable · ' + String(item.availabilityReason || 'No local settlement'),
          ];
          for (let index = 0; index < values.length; index += 1) {
            const cell = document.createElement('td');
            cell.textContent = values[index];
            if (index === values.length - 1) cell.className = item.available ? 'store-status-supported' : 'store-status-unavailable';
            row.append(cell);
          }
          recharge.append(row);
        }
        const productSelect = $('#storePurchaseProduct');
        const previousProductId = productSelect.value;
        productSelect.replaceChildren();
        const availableProducts = state.storeProducts.filter((item) => item.available);
        if (!availableProducts.length) {
          const option = document.createElement('option'); option.value = ''; option.textContent = 'No locally supported products'; productSelect.append(option);
        } else {
          for (const item of availableProducts) {
            const option = document.createElement('option');
            option.value = item.id;
            option.textContent = item.name + ' · ' + item.price + ' · ' + formatNumber(item.adminCoinsCost) + ' Admin Coins';
            productSelect.append(option);
          }
          productSelect.value = availableProducts.some((item) => item.id === previousProductId)
            ? previousProductId : availableProducts[0].id;
        }
        updateStorePurchaseState();
        const gifts = $('#storeGiftBody'); gifts.replaceChildren();
        for (const item of result.localPackages || []) {
          const row = document.createElement('tr');
          for (const value of [String(item.id), item.name, formatNumber(item.level), item.purchaseLimit ? formatNumber(item.purchaseLimit) : 'No configured limit', item.price]) { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); }
          gifts.append(row);
        }
        if (!recharge.children.length) { const row = document.createElement('tr'); row.innerHTML = '<td colspan="5" class="ledger-empty-row">No USD recharge rows.</td>'; recharge.append(row); }
        if (!gifts.children.length) { const row = document.createElement('tr'); row.innerHTML = '<td colspan="5" class="ledger-empty-row">No local gift packages.</td>'; gifts.append(row); }
        setMessage($('#storeCatalogStatus'), 'Bundled store catalogue loaded · '
          + formatNumber(result.supportedCount) + ' supported · '
          + formatNumber(result.unsupportedCount) + ' unavailable by local settlement rules.', 'ok');
      } else if (section === 'benefits') {
        renderSimpleTable($('#vipPackageBody'), result.vipPackages || [], [['grade', 'Grade'], ['name', 'Name'], ['price', 'Configured price']]);
        renderSimpleTable($('#vipPrivilegeBody'), result.vipPrivileges || [], [['grade', 'Grade'], ['name', 'Privilege'], ['description', 'Description']]);
        const counts = $('#benefitCounts'); counts.replaceChildren();
        for (const [label, value] of [['First recharge reward rows', result.firstRechargeRewards], ['Growth fund milestones', result.growthFundMilestones]]) {
          const card = document.createElement('div'); card.className = 'dash-kpi'; const title = document.createElement('span'); title.className = 'kpi-title'; title.textContent = label; const number = document.createElement('strong'); number.className = 'kpi-val'; number.textContent = formatNumber(value); card.append(title, number); counts.append(card);
        }
        setMessage($('#benefitsStatus'), 'VIP and progression benefit data loaded from the current release tables.', 'ok');
      } else if (section === 'events') {
        state.eventRoster = Array.isArray(result.roster) ? result.roster : [];
        state.eventRosterTotals = result.totals || null;
        state.clientEventInventory = result.clientEventInventory || {};
        renderClientEventInventory(result.clientEventInventory || {});
        renderEventRoster();
        setMessage($('#eventCatalogStatus'), result.managementNote || 'Locally wired event roster loaded.', 'ok');
      } else if (section === 'new-events') {
        const root = $('#newEventFeatureList'); root.replaceChildren();
        for (const feature of result.features || []) { const entry = document.createElement('div'); entry.className = 'catalog-feature-entry'; const title = document.createElement('strong'); title.textContent = feature.name; const detail = document.createElement('span'); detail.textContent = formatNumber(feature.rows) + ' release rows · ' + (feature.schedule ? feature.schedule + ' · ' : '') + feature.status; entry.append(title, detail); root.append(entry); }
        $('#newEventNote').textContent = result.note || '';
        setMessage($('#newEventStatus'), 'Release-backed new-server feature data loaded.', 'ok');
      }
    } catch (error) {
      const statusId = ({ events: 'eventCatalogStatus', store: 'storeCatalogStatus', benefits: 'benefitsStatus', 'new-events': 'newEventStatus' })[section];
      if (statusId) setMessage($('#' + statusId), error.message, 'bad');
    }
  }

  function renderSimpleTable(body, rows, columns) {
    body.replaceChildren();
    for (const item of rows) {
      const row = document.createElement('tr');
      for (const [key] of columns) { const cell = document.createElement('td'); cell.textContent = String(item[key] || '—'); row.append(cell); }
      body.append(row);
    }
    if (!body.children.length) { const row = document.createElement('tr'); const cell = document.createElement('td'); cell.colSpan = columns.length; cell.className = 'ledger-empty-row'; cell.textContent = 'No release rows.'; row.append(cell); body.append(row); }
  }

  async function deactivateCode(button) {
    const codeId = Number(button.dataset.codeDeactivate);
    if (!codeId || !window.confirm('Deactivate this code? Existing claims remain recorded.')) return;
    button.disabled = true;
    try { await api('/api/admin/redeem-codes/deactivate', { method: 'POST', body: JSON.stringify({ realmId: selectedAdminRealm(), codeId }) }); await loadCodes(); }
    catch (error) { setMessage($('#codeStatus'), error.message, 'bad'); button.disabled = false; }
  }

  function fillOptions(select, rows, placeholder, getValue, getLabel) {
    select.replaceChildren(new Option(placeholder, ''));
    for (const row of rows) select.add(new Option(getLabel(row), String(getValue(row))));
  }

  function renderAccounts(preserveUser = '') {
    fillOptions(
      $('#accountSelect'),
      state.accounts,
      state.accounts.length ? 'Select an account' : 'No accounts with characters',
      (account) => String(account.userName).toLocaleLowerCase(),
      (account) => account.userName + ' · Account UID ' + (account.accountUid || 'unavailable'),
    );
    $('#accountSelect').disabled = state.accounts.length === 0;
    if (preserveUser && state.accountsByKey.has(preserveUser)) $('#accountSelect').value = preserveUser;
  }

  async function loadAccounts() {
    const previousUser = $('#accountSelect').value;
    try {
      const result = await api('/api/admin/accounts');
      state.accounts = Array.isArray(result.accounts) ? result.accounts : [];
      state.accountsByKey = new Map(state.accounts.map((account) => [String(account.userName).toLocaleLowerCase(), account]));
      renderAccounts(previousUser);
      $('#metricApi').textContent = 'Online';
      setMessage($('#grantStatus'), state.accounts.length
        ? 'Accounts loaded. Select a character to continue.'
        : 'No account with a character is registered on the configured realms.', state.accounts.length ? '' : '');
      updateOverview();
      const userKey = $('#accountSelect').value;
      if (userKey) await loadCharacters(userKey, selectedKey(state.selectedCharacter));
      else await clearSelectedCharacter();
    } catch (error) {
      state.accounts = [];
      state.accountsByKey.clear();
      renderAccounts();
      $('#metricApi').textContent = 'Offline';
      setMessage($('#grantStatus'), error.message, 'bad');
      await clearSelectedCharacter();
    }
  }

  async function clearSelectedCharacter({ keepCharacters = false } = {}) {
    state.selectedCharacter = null;
    if (!keepCharacters) {
      state.characters = [];
      $('#characterSelect').replaceChildren(new Option('Select an account first', ''));
      $('#characterSelect').disabled = true;
      $('#characterSummary').textContent = 'Characters are loaded from the configured realms.';
    } else {
      $('#characterSelect').disabled = state.characters.length === 0;
      $('#characterSummary').textContent = state.characters.length + ' characters found. Select the target character.';
    }
    state.ledgerRequest += 1;
    renderLedger([], 'Select a character to load its wallet history.');
    clearInventoryView('Select a character to inspect its inventory.');
    resetMailTarget(null);
    renderGmTarget();
    renderCodeClaimTarget();
    updateOverview();
    updateGrantButton();
  }

  async function loadCharacters(userKey, preserveKey = '') {
    const requestId = ++state.characterRequest;
    const account = state.accountsByKey.get(userKey);
    if (!account) return clearSelectedCharacter();
    $('#characterSelect').replaceChildren(new Option('Loading characters…', ''));
    $('#characterSelect').disabled = true;
    state.selectedCharacter = null;
    state.characters = [];
    clearInventoryView('Loading the selected account characters…');
    resetMailTarget(null);
    updateOverview();
    try {
      const result = await api('/api/admin/characters?userName=' + encodeURIComponent(account.userName));
      if (requestId !== state.characterRequest) return;
      state.characters = Array.isArray(result.characters) ? result.characters : [];
      fillOptions(
        $('#characterSelect'),
        state.characters,
        state.characters.length ? 'Select a character' : 'No character found',
        (character) => selectedKey(character),
        (character) => character.realmName + ' · ' + character.nickName + ' · Lv ' + character.grade + ' · ' + (jobNames.get(Number(character.job)) || 'Adventurer'),
      );
      $('#characterSelect').disabled = state.characters.length === 0;
      $('#characterSummary').textContent = state.characters.length + ' character' + (state.characters.length === 1 ? '' : 's') + ' found. Choose the realm-specific character to target.';
      const preserved = state.characters.find((character) => selectedKey(character) === preserveKey);
      const candidate = preserved || (state.characters.length === 1 ? state.characters[0] : null);
      if (candidate) {
        $('#characterSelect').value = selectedKey(candidate);
        await selectCharacter(candidate);
      } else {
        await clearSelectedCharacter({ keepCharacters: true });
      }
      setMessage($('#grantStatus'), state.characters.length ? 'Select a character, choose a grant, then review it before applying.' : 'This account has no character.', '');
    } catch (error) {
      if (requestId !== state.characterRequest) return;
      $('#characterSelect').replaceChildren(new Option('Could not load characters', ''));
      $('#characterSelect').disabled = true;
      $('#characterSummary').textContent = error.message;
      await clearSelectedCharacter();
      setMessage($('#grantStatus'), error.message, 'bad');
    }
    updateGrantButton();
  }

  async function selectCharacter(character) {
    state.selectedCharacter = character || null;
    resetMailTarget(character);
    $('#characterSummary').textContent = character
      ? 'Account UID ' + (character.accountUid || 'unavailable') + ' · Character UID ' + (character.characterUid || ('C' + character.characterId)) + ' · ' + character.realmName + ' · SQL wallet ' + formatNumber(character.adminCoins) + ' Admin Coins.'
      : 'Select a character.';
    updateOverview();
    renderGmTarget();
    renderCodeClaimTarget();
    updateGrantButton();
    if (character) await Promise.all([loadCoinLedger(character), loadInventory(character)]);
    else {
      state.ledgerRequest += 1;
      renderLedger([], 'Select a character to load its wallet history.');
      clearInventoryView('Select a character to inspect its inventory.');
      resetMailTarget(null);
    }
  }

  function renderLedger(entries, message) {
    const body = $('#coinLedgerBody');
    body.replaceChildren();
    if (!entries.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 5;
      cell.className = 'ledger-empty-row';
      cell.textContent = message || 'No Admin Coin activity yet.';
      row.append(cell);
      body.append(row);
      setMessage($('#ledgerStatus'), message || '', message && message.startsWith('Could not') ? 'bad' : '');
      return;
    }
    for (const entry of entries) {
      const row = document.createElement('tr');
      const time = document.createElement('td');
      const parsedTime = new Date(Number(entry.createdAt));
      time.textContent = Number.isFinite(parsedTime.getTime()) ? parsedTime.toLocaleString() : 'Unknown';
      const kind = document.createElement('td');
      kind.textContent = entry.kind === 'purchase' ? 'In-game purchase' : 'Admin grant';
      const detail = document.createElement('td');
      detail.textContent = entry.kind === 'purchase'
        ? formatNumber(entry.balensDelta) + ' Balens · $' + (Number(entry.usdCents || 0) / 100).toFixed(2) + (entry.productId ? ' · ' + entry.productId : '')
        : (entry.delta > 0 ? '+' : '') + formatNumber(Math.abs(entry.delta)) + ' Admin Coins';
      const delta = document.createElement('td');
      delta.className = entry.delta < 0 ? 'amount-negative' : 'amount-positive';
      delta.textContent = (entry.delta > 0 ? '+' : entry.delta < 0 ? '−' : '') + formatNumber(Math.abs(entry.delta));
      const balance = document.createElement('td');
      balance.textContent = formatNumber(entry.balanceAfter);
      row.append(time, kind, detail, delta, balance);
      body.append(row);
    }
    setMessage($('#ledgerStatus'), entries.length + ' recent ledger entr' + (entries.length === 1 ? 'y' : 'ies') + ' loaded.', 'ok');
  }

  async function loadCoinLedger(character = state.selectedCharacter) {
    const requestId = ++state.ledgerRequest;
    if (!character) {
      renderLedger([], 'Select a character to load its wallet history.');
      return;
    }
    setMessage($('#ledgerStatus'), 'Loading wallet ledger…');
    try {
      const result = await api('/api/admin/coin-ledger?accountId=' + encodeURIComponent(character.accountId)
        + '&realmId=' + encodeURIComponent(character.realmId));
      if (requestId !== state.ledgerRequest || selectedKey(state.selectedCharacter) !== selectedKey(character)) return;
      character.adminCoins = Math.max(0, Number(result.adminCoins) || 0);
      $('#walletBalance').textContent = formatNumber(character.adminCoins);
      $('#metricCoins').textContent = formatNumber(character.adminCoins);
      renderLedger(Array.isArray(result.entries) ? result.entries : [], 'No Admin Coin activity yet.');
    } catch (error) {
      if (requestId !== state.ledgerRequest) return;
      renderLedger([], 'Could not load ledger: ' + error.message);
    }
  }

  function clearInventoryView(message) {
    state.inventoryRequest += 1;
    $('#inventoryTarget').textContent = state.selectedCharacter
      ? state.selectedCharacter.nickName + ' · ' + state.selectedCharacter.realmName
      : 'Select a character in Player grants.';
    for (const id of ['inventoryGold', 'inventoryBalens', 'inventoryBoundBalens', 'inventoryCount']) {
      $('#' + id).textContent = '—';
    }
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.className = 'ledger-empty-row';
    cell.textContent = message || 'No character selected.';
    row.append(cell);
    $('#inventoryBody').replaceChildren(row);
    $('#mailboxCount').textContent = '—';
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Select a character to load recent mail.';
    $('#mailboxList').replaceChildren(empty);
    $('#btnRefreshInventory').disabled = !state.selectedCharacter;
    setMessage($('#inventoryStatus'), message || 'Select a character to inspect its inventory.');
  }

  function formatInventoryArea(bagType) {
    const value = Math.max(0, Math.floor(Number(bagType) || 0));
    return value === 0 ? 'Player bag' : 'Area ' + value;
  }

  async function loadInventory(character = state.selectedCharacter) {
    const requestId = ++state.inventoryRequest;
    if (!character) {
      clearInventoryView('Select a character to inspect its inventory.');
      return;
    }
    $('#inventoryTarget').textContent = character.nickName + ' · ' + character.realmName
      + ' · Account ' + character.accountId + ' · Character ' + character.characterId;
    $('#btnRefreshInventory').disabled = true;
    setMessage($('#inventoryStatus'), 'Loading saved inventory and recent mail…');
    try {
      const query = new URLSearchParams({
        accountId: String(character.accountId),
        characterId: String(character.characterId),
        realmId: String(character.realmId),
      });
      const result = await api('/api/admin/inventory?' + query.toString());
      if (requestId !== state.inventoryRequest || selectedKey(state.selectedCharacter) !== selectedKey(character)) return;
      const currencies = result.currencies || {};
      $('#inventoryGold').textContent = formatNumber(currencies.gold);
      $('#inventoryBalens').textContent = formatNumber(currencies.balens);
      $('#inventoryBoundBalens').textContent = formatNumber(currencies.boundBalens);
      const inventory = Array.isArray(result.inventory) ? result.inventory : [];
      $('#inventoryCount').textContent = formatNumber(inventory.length);
      const body = $('#inventoryBody');
      body.replaceChildren();
      if (!inventory.length) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 5;
        cell.className = 'ledger-empty-row';
        cell.textContent = 'No saved inventory entries.';
        row.append(cell);
        body.append(row);
      } else {
        for (const item of inventory) {
          const row = document.createElement('tr');
          const area = document.createElement('td');
          area.textContent = formatInventoryArea(item.bagType);
          const slot = document.createElement('td');
          slot.textContent = formatNumber(item.pos);
          const name = document.createElement('td');
          name.textContent = String(item.name || ('Item ' + item.templateId)) + ' · #' + item.templateId;
          const quantity = document.createElement('td');
          quantity.textContent = formatNumber(item.count);
          const details = document.createElement('td');
          details.textContent = [item.isBind ? 'Bound' : '', Number(item.strengthenGrade) > 0 ? 'Strengthen +' + item.strengthenGrade : '']
            .filter(Boolean).join(' · ') || '—';
          row.append(area, slot, name, quantity, details);
          body.append(row);
        }
      }
      const mailbox = Array.isArray(result.mailbox) ? result.mailbox : [];
      $('#mailboxCount').textContent = formatNumber(result.mailboxTotal) + ' total · ' + mailbox.length + ' shown';
      const mailboxList = $('#mailboxList');
      mailboxList.replaceChildren();
      if (!mailbox.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = 'No recent mail.';
        mailboxList.append(empty);
      } else {
        for (const mail of mailbox) {
          const card = document.createElement('article');
          card.className = 'mailbox-entry';
          const heading = document.createElement('div');
          heading.className = 'mailbox-entry-head';
          const title = document.createElement('strong');
          title.textContent = String(mail.title || 'Untitled mail');
          const date = document.createElement('span');
          date.textContent = String(mail.sendDate || '');
          heading.append(title, date);
          const contents = document.createElement('p');
          contents.textContent = String(mail.contents || '');
          card.append(heading, contents);
          const attachments = Array.isArray(mail.attachments) ? mail.attachments : [];
          if (attachments.length) {
            const list = document.createElement('ul');
            list.className = 'mailbox-attachments';
            for (const attachment of attachments) {
              const entry = document.createElement('li');
              entry.textContent = formatNumber(attachment.count) + ' × ' + String(attachment.name || ('Item ' + attachment.templateId))
                + (attachment.claimed ? ' · claimed' : ' · unclaimed');
              list.append(entry);
            }
            card.append(list);
          }
          mailboxList.append(card);
        }
      }
      setMessage($('#inventoryStatus'), inventory.length + ' saved inventory entr' + (inventory.length === 1 ? 'y' : 'ies')
        + ' loaded; recent mailbox contents are shown below.', 'ok');
    } catch (error) {
      if (requestId !== state.inventoryRequest) return;
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 5;
      cell.className = 'ledger-empty-row';
      cell.textContent = 'Could not load inventory: ' + error.message;
      row.append(cell);
      $('#inventoryBody').replaceChildren(row);
      setMessage($('#inventoryStatus'), error.message, 'bad');
    } finally {
      if (requestId === state.inventoryRequest) $('#btnRefreshInventory').disabled = !state.selectedCharacter;
    }
  }

  function clearMailReview() {
    state.mailPending = null;
    $('#mailReviewCard').hidden = true;
    $('#confirmMail').disabled = false;
    updateMailButtons();
  }

  function resetMailTarget(character) {
    const key = selectedKey(character);
    if (state.mailTargetKey !== key) {
      state.mailCart = [];
      clearMailReview();
      renderMailCart();
    }
    state.mailTargetKey = key;
    $('#mailTarget').textContent = character
      ? character.nickName + ' · ' + character.realmName + ' · Account ' + character.accountId + ' · Character ' + character.characterId
      : 'Select a character in Player grants.';
    updateMailButtons();
  }

  function updateMailButtons() {
    const noticeOnly = $('#mailNoticeOnly').checked;
    $('#mailAttachmentTools').hidden = noticeOnly;
    $('#mailCartCard').hidden = noticeOnly;
    const hasMessage = Boolean($('#mailTitle').value.trim() && $('#mailContents').value.trim());
    $('#reviewMail').disabled = !state.selectedCharacter || state.mailSending || !hasMessage
      || (!noticeOnly && state.mailCart.length === 0);
    $('#mailAddItem').disabled = noticeOnly || !state.mailItems.has(String($('#mailItemSelect').value)) || state.mailSending;
  }

  function renderMailItemPreview(item) {
    $('#mailItemPreview').textContent = item
      ? item.name + ' · Template ' + item.templateId + ' · Required level ' + item.requiredLevel + ' · Stack ' + item.maxStack
      : 'No item selected.';
    updateMailButtons();
  }

  async function searchMailItems(query) {
    const requestId = ++state.mailItemRequest;
    const text = String(query || '').trim();
    const select = $('#mailItemSelect');
    select.disabled = true;
    select.replaceChildren(new Option(text ? 'Searching…' : 'Loading featured items…', ''));
    try {
      const result = await api(text ? '/api/admin/items?q=' + encodeURIComponent(text) : '/api/admin/items');
      if (requestId !== state.mailItemRequest) return;
      const items = Array.isArray(result.items) ? result.items : [];
      state.mailItems = new Map(items.map((item) => [String(item.templateId), item]));
      fillOptions(select, items,
        items.length ? (text ? items.length + ' matching items' : 'Featured items') : (text ? 'No items found' : 'No featured items available'),
        (item) => item.templateId,
        (item) => (item.category ? item.category + ' · ' : '') + item.name + ' · #' + item.templateId);
      select.disabled = items.length === 0;
      renderMailItemPreview(null);
    } catch (error) {
      if (requestId !== state.mailItemRequest) return;
      select.replaceChildren(new Option('Search failed', ''));
      renderMailItemPreview(null);
      setMessage($('#mailStatus'), error.message, 'bad');
    }
  }

  function renderMailCart() {
    const cart = $('#mailCart');
    cart.replaceChildren();
    const itemCount = state.mailCart.reduce((total, item) => total + item.count, 0);
    const rowCount = state.mailCart.length;
    $('#mailCartCount').textContent = rowCount + ' stack' + (rowCount === 1 ? '' : 's') + ' · ' + formatNumber(itemCount) + ' items';
    if (!rowCount) {
      cart.classList.add('muted');
      cart.textContent = 'Add an item to prepare a delivery.';
      updateMailButtons();
      return;
    }
    cart.classList.remove('muted');
    for (const item of state.mailCart) {
      const entry = document.createElement('div');
      entry.className = 'mail-cart-row';
      const summary = document.createElement('span');
      summary.textContent = formatNumber(item.count) + ' × ' + item.name + ' · #' + item.templateId + (item.isBind ? ' · Bound' : '');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost ev-btn-sm';
      remove.dataset.removeTemplate = String(item.templateId) + ':' + (item.isBind ? '1' : '0');
      remove.textContent = 'Remove';
      entry.append(summary, remove);
      cart.append(entry);
    }
    updateMailButtons();
  }

  function addMailItem() {
    const item = state.mailItems.get(String($('#mailItemSelect').value));
    if (!item) throw new Error('Choose an item from the catalog first.');
    const count = Number($('#mailItemQuantity').value);
    if (!Number.isSafeInteger(count) || count <= 0 || count > 2147483647) {
      throw new Error('Item quantity must be a whole number from 1 to 2,147,483,647.');
    }
    const isBind = $('#mailItemBind').checked;
    const existing = state.mailCart.find((entry) => entry.templateId === Number(item.templateId) && entry.isBind === isBind);
    if (existing) {
      if (existing.count + count > 2147483647) throw new Error('Combined attachment quantity exceeds the supported maximum.');
      existing.count += count;
    } else {
      state.mailCart.push({ templateId: Number(item.templateId), name: String(item.name), count, isBind });
    }
    renderMailCart();
    setMessage($('#mailStatus'), 'Attachment added. Review the recipient and message before sending.', 'ok');
  }

  function prepareMail() {
    const character = state.selectedCharacter;
    if (!character) throw new Error('Choose a character first.');
    const title = $('#mailTitle').value.trim();
    const contents = $('#mailContents').value.trim();
    if (!title || title.length > 50) throw new Error('Subject must contain 1 to 50 characters.');
    if (!contents || contents.length > 1000) throw new Error('Message must contain 1 to 1,000 characters.');
    const noticeOnly = $('#mailNoticeOnly').checked;
    if (!noticeOnly && !state.mailCart.length) throw new Error('Add at least one item attachment.');
    return {
      noticeOnly,
      accountId: character.accountId,
      characterId: character.characterId,
      realmId: character.realmId,
      title,
      contents,
      items: noticeOnly ? [] : state.mailCart.map((item) => ({ templateId: item.templateId, count: item.count, isBind: item.isBind })),
    };
  }

  function reviewMail(body) {
    state.mailPending = body;
    const character = state.selectedCharacter;
    $('#mailReviewTarget').textContent = character.nickName + ' · ' + character.realmName + ' · Account ' + character.accountId;
    const details = [body.noticeOnly ? 'Notice only · no attachments' : 'Item delivery · ' + body.items.length + ' attachment stack(s)',
      'Subject: ' + body.title, 'Message: ' + body.contents];
    if (!body.noticeOnly) {
      for (const item of state.mailCart) details.push(formatNumber(item.count) + ' × ' + item.name + (item.isBind ? ' · Bound' : ''));
    }
    $('#mailReviewDetails').textContent = details.join('\n');
    $('#mailReviewCard').hidden = false;
    $('#confirmMail').textContent = body.noticeOnly ? 'Send notice' : 'Send mail';
    setMessage($('#mailStatus'), 'Check the recipient, subject, message, and attachments before sending.');
  }

  async function applyMail() {
    const body = state.mailPending;
    const character = state.selectedCharacter;
    if (!body || !character || state.mailSending) return;
    const targetKey = selectedKey(character);
    state.mailSending = true;
    $('#confirmMail').disabled = true;
    updateMailButtons();
    setMessage($('#mailStatus'), body.noticeOnly ? 'Sending the notice…' : 'Sending the item delivery…');
    try {
      const endpoint = body.noticeOnly ? '/api/admin/mail-notice' : '/api/admin/mail-batch';
      const result = await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
      const summary = body.noticeOnly
        ? 'Notice sent to ' + result.character.nickName + ' · ' + result.mailCount + ' message.'
        : formatNumber(result.itemCount) + ' attachment stack(s) sent in ' + result.mailCount + ' mail message(s) to ' + result.character.nickName + '.';
      state.mailPending = null;
      $('#mailReviewCard').hidden = true;
      state.mailCart = [];
      renderMailCart();
      setMessage($('#mailStatus'), summary, 'ok');
      if (selectedKey(state.selectedCharacter) === targetKey) await loadInventory(character);
    } catch (error) {
      setMessage($('#mailStatus'), error.message, 'bad');
    } finally {
      state.mailSending = false;
      $('#confirmMail').disabled = false;
      updateMailButtons();
    }
  }

  function renderItemPreview(item) {
    const preview = $('#itemPreview');
    preview.textContent = item
      ? item.name + ' · Template ' + item.templateId + ' · Required level ' + item.requiredLevel + ' · Stack ' + item.maxStack
      : 'No item selected.';
    $('#itemQuantity').disabled = !item;
  }

  async function searchItems(query) {
    const requestId = ++state.itemRequest;
    const text = String(query || '').trim();
    $('#itemSelect').disabled = true;
    $('#itemSelect').replaceChildren(new Option(text ? 'Searching…' : 'Loading featured items…', ''));
    try {
      const result = await api(text ? '/api/admin/items?q=' + encodeURIComponent(text) : '/api/admin/items');
      if (requestId !== state.itemRequest) return;
      const items = Array.isArray(result.items) ? result.items : [];
      state.items = new Map(items.map((item) => [String(item.templateId), item]));
      fillOptions(
        $('#itemSelect'),
        items,
        items.length ? (text ? items.length + ' matching items' : 'Featured items') : (text ? 'No items found' : 'No featured items available'),
        (item) => item.templateId,
        (item) => (item.category ? item.category + ' · ' : '') + item.name + ' · #' + item.templateId,
      );
      $('#itemSelect').disabled = items.length === 0;
      renderItemPreview(null);
      updateGrantButton();
    } catch (error) {
      if (requestId !== state.itemRequest) return;
      $('#itemSelect').replaceChildren(new Option('Search failed', ''));
      renderItemPreview(null);
      setMessage($('#grantStatus'), error.message, 'bad');
    }
  }

  function updateGrantButton() {
    const hasCurrency = [...document.querySelectorAll('[data-currency]')].some((input) => input.checked);
    const hasItem = Number($('#itemSelect').value) > 0;
    $('#reviewGrant').disabled = !(state.selectedCharacter && (hasCurrency || hasItem));
  }

  function cancelReview() {
    if (!state.pendingGrant) return;
    state.pendingGrant = null;
    $('#grantReviewCard').hidden = true;
    $('#confirmGrant').disabled = false;
  }

  function prepareGrant() {
    if (!state.selectedCharacter) throw new Error('Choose a character first.');
    const currencies = {};
    for (const checkbox of document.querySelectorAll('[data-currency]')) {
      if (!checkbox.checked) continue;
      const key = checkbox.dataset.currency;
      const amount = Number(document.querySelector('[data-amount="' + key + '"]').value);
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error(key + ' must be a positive whole number.');
      currencies[key] = amount;
    }
    const itemId = Number($('#itemSelect').value);
    let item;
    if (itemId > 0) {
      const count = Number($('#itemQuantity').value);
      if (!Number.isSafeInteger(count) || count <= 0) throw new Error('Item quantity must be a positive whole number.');
      item = { templateId: itemId, count };
    }
    if (!Object.keys(currencies).length && !item) throw new Error('Select a currency or an item to grant.');
    return {
      accountId: state.selectedCharacter.accountId,
      characterId: state.selectedCharacter.characterId,
      realmId: state.selectedCharacter.realmId,
      currencies,
      ...(item ? { item } : {}),
    };
  }

  function reviewGrant(body) {
    state.pendingGrant = body;
    const character = state.selectedCharacter;
    $('#reviewTarget').textContent = character.nickName + ' · ' + character.realmName + ' · Account ' + character.accountId;
    const detail = [];
    for (const [key, amount] of Object.entries(body.currencies)) {
      const label = ({ gold: 'Gold', balens: 'Balens', boundBalens: 'Bound Balens', adminCoins: 'Admin Coins' })[key] || key;
      detail.push(formatNumber(amount) + ' ' + label);
    }
    if (body.item) {
      const item = state.items.get(String(body.item.templateId));
      detail.push(body.item.count + ' × ' + (item ? item.name : ('Item #' + body.item.templateId)));
    }
    $('#reviewDetails').textContent = detail.join('\n');
    $('#grantReviewCard').hidden = false;
    setMessage($('#grantStatus'), 'Review the target and amounts, then confirm to apply the grant.');
  }

  async function applyGrant() {
    if (!state.pendingGrant || !state.selectedCharacter) return;
    const body = state.pendingGrant;
    const targetKey = selectedKey(state.selectedCharacter);
    $('#confirmGrant').disabled = true;
    setMessage($('#grantStatus'), 'Applying the grant to the selected character…');
    try {
      const result = await api('/api/admin/grants', { method: 'POST', body: JSON.stringify(body) });
      const pieces = [];
      for (const [key, amount] of Object.entries((result.grant && result.grant.currencies) || {})) {
        const label = ({ gold: 'Gold', balens: 'Balens', boundBalens: 'Bound Balens', adminCoins: 'Admin Coins' })[key] || key;
        pieces.push(formatNumber(amount) + ' ' + label);
      }
      if (result.grant && result.grant.item) {
        const granted = result.grant.item;
        const item = state.items.get(String(granted.itemId));
        const delivery = granted.delivery === 'mail' ? 'sent to mail #' + granted.mailId : 'added to bag';
        pieces.push(formatNumber(granted.count) + ' ' + (item ? item.name : ('Item #' + granted.itemId)) + ' ' + delivery);
      }
      if (result.rechargeCredited) pieces.push('Balens recorded as local recharge credit');
      state.pendingGrant = null;
      $('#grantReviewCard').hidden = true;
      const successMessage = 'Delivered to ' + result.character.nickName + ': ' + pieces.join(' · ') + '.';
      setMessage($('#grantStatus'), successMessage, 'ok');
      await loadCharacters($('#accountSelect').value, targetKey);
      setMessage($('#grantStatus'), successMessage, 'ok');
    } catch (error) {
      setMessage($('#grantStatus'), error.message, 'bad');
    } finally {
      $('#confirmGrant').disabled = false;
      updateGrantButton();
    }
  }

  for (const button of document.querySelectorAll('[data-nav]')) button.addEventListener('click', () => {
    showModule(button.dataset.nav);
  });
  for (const button of document.querySelectorAll('[data-goto]')) button.addEventListener('click', () => showModule(button.dataset.goto));
  $('#accountSelect').addEventListener('change', () => {
    cancelReview();
    loadCharacters($('#accountSelect').value);
  });
  $('#characterSelect').addEventListener('change', () => {
    cancelReview();
    const character = state.characters.find((entry) => selectedKey(entry) === $('#characterSelect').value) || null;
    selectCharacter(character);
  });
  for (const checkbox of document.querySelectorAll('[data-currency]')) checkbox.addEventListener('change', () => {
    const amount = document.querySelector('[data-amount="' + checkbox.dataset.currency + '"]');
    amount.disabled = !checkbox.checked;
    cancelReview();
    updateGrantButton();
  });
  $('#itemSearch').addEventListener('input', () => {
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => searchItems($('#itemSearch').value), 180);
  });
  $('#itemSelect').addEventListener('change', () => {
    cancelReview();
    renderItemPreview(state.items.get($('#itemSelect').value) || null);
    updateGrantButton();
  });
  $('#grantForm').addEventListener('input', cancelReview);
  $('#grantForm').addEventListener('submit', (event) => {
    event.preventDefault();
    try { reviewGrant(prepareGrant()); }
    catch (error) { setMessage($('#grantStatus'), error.message, 'bad'); }
  });
  $('#cancelGrant').addEventListener('click', () => {
    cancelReview();
    setMessage($('#grantStatus'), 'Grant cancelled.');
  });
  $('#confirmGrant').addEventListener('click', applyGrant);
  $('#btnRefreshInventory').addEventListener('click', () => loadInventory());
  $('#activityRealm').addEventListener('change', () => loadActivity());
  $('#btnRefreshActivity').addEventListener('click', () => loadActivity());
  $('#activityCategory').addEventListener('change', () => loadActivity());
  $('#activityCharacterId').addEventListener('change', () => loadActivity());
  $('#activitySearch').addEventListener('input', () => {
    clearTimeout(state.activitySearchTimer);
    state.activitySearchTimer = setTimeout(() => loadActivity(), 220);
  });
  $('#btnClearActivityFilters').addEventListener('click', () => {
    $('#activitySearch').value = '';
    $('#activityCategory').value = '';
    $('#activityCharacterId').value = '';
    loadActivity();
  });
  $('#btnRefreshCampaigns').addEventListener('click', () => loadCampaigns());
  $('#campaignForm').addEventListener('submit', createCampaign);
  $('#campaignFilter').addEventListener('change', () => loadCampaigns());
  $('#campaignRealm').addEventListener('change', () => loadCampaigns());
  $('#campaignTarget').addEventListener('change', () => {
    $('#campaignTargetHint').textContent = $('#campaignTarget').value === 'all'
      ? 'Sending to all characters is a realm-wide action. The panel requires a separate confirmation before delivery.'
      : 'Choose a character in Characters whose realm matches the selected campaign realm.';
  });
  $('#campaignBody').addEventListener('click', (event) => {
    const button = event.target.closest('[data-campaign-send], [data-campaign-cancel]');
    if (!button) return;
    runCampaignAction(button, button.dataset.campaignSend ? 'send' : 'cancel');
  });
  $('#campaignKind').addEventListener('change', () => {
    $('#campaignName').placeholder = $('#campaignKind').value === 'new-server' ? 'e.g. Server launch welcome' : 'e.g. Weekend celebration';
  });
  $('#calendarRealm').addEventListener('change', () => loadEventCalendar());
  $('#btnCalendarPrevious').addEventListener('click', () => {
    state.eventCalendarMonth = state.eventCalendarView === 'year'
      ? new Date(state.eventCalendarMonth.getFullYear() - 1, 0, 1)
      : new Date(state.eventCalendarMonth.getFullYear(), state.eventCalendarMonth.getMonth() - 1, 1);
    renderEventCalendar();
  });
  $('#btnCalendarNext').addEventListener('click', () => {
    state.eventCalendarMonth = state.eventCalendarView === 'year'
      ? new Date(state.eventCalendarMonth.getFullYear() + 1, 0, 1)
      : new Date(state.eventCalendarMonth.getFullYear(), state.eventCalendarMonth.getMonth() + 1, 1);
    renderEventCalendar();
  });
  $('#btnCalendarViewToggle').addEventListener('click', () => {
    state.eventCalendarView = state.eventCalendarView === 'year' ? 'month' : 'year';
    renderEventCalendar();
  });
  $('#btnCalendarDayOneView').addEventListener('click', () => {
    state.eventCalendarView = state.eventCalendarView === 'server-year' ? 'month' : 'server-year';
    renderEventCalendar();
  });
  $('#btnNewCalendarEvent').addEventListener('click', () => {
    resetEventCalendarForm();
    $('#eventCalendarName').focus();
  });
  $('#btnResetEventCalendar').addEventListener('click', () => resetEventCalendarForm());
  $('#eventCalendarScheduleMode').addEventListener('change', updateEventCalendarScheduleMode);
  $('#eventCalendarForm').addEventListener('submit', saveEventCalendar);
  $('#eventRewardType').addEventListener('change', () => {
    const item = $('#eventRewardType').value === 'item';
    $('#eventRewardTemplateField').hidden = !item;
    $('#eventRewardCountField').hidden = !item;
    $('#eventRewardBindField').hidden = !item;
    $('#eventRewardAmountField').hidden = item;
  });
  $('#btnAddEventReward').addEventListener('click', () => addEventCalendarReward());
  $('#eventCalendarRewardList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-event-reward-remove]');
    if (!button) return;
    state.calendarRewardsDraft.splice(Number(button.dataset.eventRewardRemove), 1);
    renderEventCalendarRewards();
    setMessage($('#eventCalendarStatus'), 'Reward removed. Save the event to keep this change.', 'ok');
  });
  $('#eventCalendarGrid').addEventListener('click', (event) => {
    const serverDayButton = event.target.closest('[data-calendar-server-day]');
    if (serverDayButton) {
      resetEventCalendarForm();
      $('#eventCalendarScheduleMode').value = 'server-day';
      $('#eventCalendarStartDay').value = String(serverDayButton.dataset.calendarServerDay);
      $('#eventCalendarDurationDays').value = '7';
      updateEventCalendarScheduleMode();
      $('#eventCalendarName').focus();
      return;
    }
    const monthButton = event.target.closest('[data-calendar-month]');
    if (monthButton) {
      const month = new Date(Number(monthButton.dataset.calendarMonth));
      state.eventCalendarMonth = new Date(month.getFullYear(), month.getMonth(), 1);
      state.eventCalendarView = 'month';
      renderEventCalendar();
      return;
    }
    const dateButton = event.target.closest('[data-calendar-date]');
    if (!dateButton) return;
    const date = new Date(Number(dateButton.dataset.calendarDate));
    state.eventCalendarMonth = new Date(date.getFullYear(), date.getMonth(), 1);
    state.eventCalendarView = 'month';
    renderEventCalendar();
    resetEventCalendarForm(date.getTime());
    $('#eventCalendarName').focus();
  });
  $('#eventCalendarBody').addEventListener('click', (event) => {
    const edit = event.target.closest('[data-event-calendar-edit]');
    const cancel = event.target.closest('[data-event-calendar-cancel]');
    if (edit) editEventCalendarEntry(edit.dataset.eventCalendarEdit);
    else if (cancel) cancelEventCalendar(cancel.dataset.eventCalendarCancel);
  });
  $('#eventCalendarGrid').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-event-calendar-edit]');
    if (chip) editEventCalendarEntry(chip.dataset.eventCalendarEdit);
  });
  $('#eventReleaseRosterBody').addEventListener('click', (event) => {
    const button = event.target.closest('[data-event-release-manage]');
    if (button) manageReleaseHotEvent(button.dataset.eventReleaseManage);
  });
  $('#btnRefreshEventCalendar').addEventListener('click', () => loadEventCalendar());
  $('#eventCalendarActivityFilter').addEventListener('change', renderEventReleaseRoster);
  $('#btnRefreshEventCatalog').addEventListener('click', () => loadCatalog('events'));
  $('#btnRefreshEventCatalogDetails').addEventListener('click', () => loadCatalog('events'));
  $('#eventRosterSearch').addEventListener('input', renderEventRoster);
  $('#eventRosterCategory').addEventListener('change', renderEventRoster);
  $('#eventRosterBody').addEventListener('click', (event) => {
    const manage = event.target.closest('[data-event-roster-manage]');
    const button = event.target.closest('[data-event-roster-draft]');
    if (manage) manageReleaseHotEvent(manage.dataset.eventRosterManage);
    else if (button) draftEventCampaign(button);
  });
  $('#btnRefreshCodes').addEventListener('click', () => loadCodes());
  $('#codeRealm').addEventListener('change', () => loadCodes());
  $('#codeForm').addEventListener('submit', createCode);
  $('#claimCodeForm').addEventListener('submit', claimCode);
  $('#codeBody').addEventListener('click', (event) => {
    const button = event.target.closest('[data-code-deactivate]');
    if (button) deactivateCode(button);
  });
  $('#gmForm').addEventListener('submit', sendGmNotice);
  $('#btnRefreshMonitoring').addEventListener('click', () => loadMonitoring());
  $('#btnRefreshStore').addEventListener('click', () => loadCatalog('store'));
  $('#storePurchaseProduct').addEventListener('change', updateStorePurchaseState);
  $('#storePurchaseForm').addEventListener('submit', simulateStoreProduct);
  $('#btnRefreshBenefits').addEventListener('click', () => loadCatalog('benefits'));
  $('#btnRefreshNewEvents').addEventListener('click', () => { loadCatalog('new-events'); loadCampaigns('new-server'); });
  $('#btnCreateNewServerCampaign').addEventListener('click', () => {
    showModule('events');
    $('#campaignKind').value = 'new-server';
    $('#campaignTarget').value = 'all';
    $('#campaignTargetHint').textContent = 'A new-server campaign targets every character in the selected realm and requires confirmation before delivery.';
    $('#campaignName').focus();
  });
  for (const button of document.querySelectorAll('[data-action="refresh-dashboard"]')) button.addEventListener('click', () => loadDashboard());
  $('#mailItemSearch').addEventListener('input', () => {
    clearTimeout(state.mailSearchTimer);
    state.mailSearchTimer = setTimeout(() => searchMailItems($('#mailItemSearch').value), 180);
  });
  $('#mailItemSelect').addEventListener('change', () => renderMailItemPreview(state.mailItems.get($('#mailItemSelect').value) || null));
  $('#mailAddItem').addEventListener('click', () => {
    try { addMailItem(); }
    catch (error) { setMessage($('#mailStatus'), error.message, 'bad'); }
  });
  $('#mailCart').addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-template]');
    if (!button) return;
    const [templateId, bindValue] = button.dataset.removeTemplate.split(':');
    state.mailCart = state.mailCart.filter((item) => !(String(item.templateId) === templateId && Number(item.isBind) === Number(bindValue)));
    renderMailCart();
  });
  $('#mailNoticeOnly').addEventListener('change', () => {
    clearMailReview();
    updateMailButtons();
  });
  $('#mailForm').addEventListener('input', () => {
    clearMailReview();
    updateMailButtons();
  });
  $('#mailForm').addEventListener('submit', (event) => {
    event.preventDefault();
    try { reviewMail(prepareMail()); }
    catch (error) { setMessage($('#mailStatus'), error.message, 'bad'); }
  });
  $('#cancelMail').addEventListener('click', () => {
    clearMailReview();
    setMessage($('#mailStatus'), 'Mail cancelled.');
  });
  $('#confirmMail').addEventListener('click', applyMail);
  $('#btnReloadLedger').addEventListener('click', () => loadCoinLedger());
  $('#simulationForm').addEventListener('submit', simulateTopup);
  $('#btnRefreshAll').addEventListener('click', async () => {
    await Promise.all([loadAccounts(), loadDashboard(), searchItems($('#itemSearch').value)]);
  });

  updateOverview();
  clearInventoryView('Select a character to inspect its inventory.');
  resetMailTarget(null);
  renderGmTarget();
  renderCodeClaimTarget();
  loadAccounts();
  searchItems('');
  searchMailItems('');
  loadDashboard();
})();
