'use strict';

const accountSelect = document.querySelector('#account-select');
const characterSelect = document.querySelector('#character-select');
const characterNote = document.querySelector('#character-note');
const itemSearch = document.querySelector('#item-search');
const itemSelect = document.querySelector('#item-select');
const itemSearchHint = document.querySelector('.search-hint');
const itemQuantity = document.querySelector('#item-quantity');
const itemPreview = document.querySelector('#item-preview');
const statusNode = document.querySelector('#status');
const sendButton = document.querySelector('#send-button');
const form = document.querySelector('#grant-form');
const coinLedger = document.querySelector('#coin-ledger');
const talentSummary = document.querySelector('#talent-summary');
const talentList = document.querySelector('#talent-list');
const talentStatus = document.querySelector('#talent-status');
const talentBranchNames = new Map([[1001, 'Vigor'], [1002, 'Perseverança'], [1003, 'Foco']]);
let talentState = null;
const selectedItems = new Map();
let searchTimer = 0;
let selectedCharacter = null;
let accountsByKey = new Map();
const jobNames = new Map([[1, 'Knight'], [2, 'Archer'], [3, 'Mage']]);

async function api(path, options = {}) {
  const adminToken = new URLSearchParams(location.search).get('adminToken') || '';
  const url = adminToken
    ? path + (path.includes('?') ? '&' : '?') + 'adminToken=' + encodeURIComponent(adminToken)
    : path;
  const response = await fetch(url, {
    cache: 'no-store',
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  let data;
  try { data = await response.json(); }
  catch { throw new Error(`Local server returned HTTP ${response.status}.`); }
  if (!response.ok) throw new Error(data.error || `Local server returned HTTP ${response.status}.`);
  return data;
}

function setStatus(message, kind = '') {
  statusNode.textContent = message;
  statusNode.className = `status${kind ? ` ${kind}` : ''}`;
}

function updateSendButton() {
  const account = accountsByKey.get(accountSelect.value);
  const accountReady = Boolean(account);
  const characterReady = Boolean(selectedCharacter
    && selectedCharacter.userName.toLocaleLowerCase() === account?.userName.toLocaleLowerCase());
  const currencyReady = [...document.querySelectorAll('[data-currency]')]
    .some((checkbox) => checkbox.checked);
  const itemReady = Number(itemSelect.value) > 0;
  sendButton.disabled = !(accountReady && characterReady && (currencyReady || itemReady));
}

function renderCoinLedger(entries) {
  coinLedger.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('span');
    empty.className = 'ledger-empty';
    empty.textContent = 'No Admin Coin activity for this character yet.';
    coinLedger.append(empty);
    return;
  }
  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'ledger-row';
    const label = document.createElement('span');
    label.className = 'ledger-kind';
    label.textContent = entry.kind === 'purchase' ? 'Recharge purchase' : 'Admin grant';
    const detail = document.createElement('span');
    detail.className = 'ledger-detail';
    if (entry.kind === 'purchase') {
      detail.textContent = `${entry.balensDelta.toLocaleString()} Balens · $${(entry.usdCents / 100).toFixed(2)}`;
    } else {
      detail.textContent = `${entry.delta > 0 ? '+' : ''}${entry.delta.toLocaleString()} Admin Coins`;
    }
    const balance = document.createElement('span');
    balance.className = `ledger-delta${entry.delta < 0 ? ' spent' : ''}`;
    balance.textContent = `${entry.delta > 0 ? '+' : ''}${entry.delta.toLocaleString()} · ${entry.balanceAfter.toLocaleString()} left`;
    row.append(label, detail, balance);
    coinLedger.append(row);
  }
}

async function loadCoinLedger(accountId, realmId = '') {
  if (!accountId) {
    renderCoinLedger([]);
    return;
  }
  try {
    const { entries } = await api(`/api/admin/coin-ledger?accountId=${encodeURIComponent(accountId)}&realmId=${encodeURIComponent(realmId)}`);
    renderCoinLedger(entries);
  } catch (error) {
    coinLedger.replaceChildren();
    const failed = document.createElement('span');
    failed.className = 'ledger-empty';
    failed.textContent = error.message;
    coinLedger.append(failed);
  }
}

function renderTalents(data) {
  talentState = data || null;
  talentList.replaceChildren();
  if (!data) {
    talentSummary.textContent = 'Choose a character to view talents.';
    const empty = document.createElement('span');
    empty.className = 'ledger-empty';
    empty.textContent = 'Choose a character to view talents.';
    talentList.append(empty);
    return;
  }
  talentSummary.textContent = `Talent grade ${data.talentGrade} · ${data.talentPoint} Talent Points left`;
  const byBranch = new Map();
  for (const node of data.nodes || []) {
    if (!byBranch.has(node.branch)) byBranch.set(node.branch, []);
    byBranch.get(node.branch).push(node);
  }
  for (const [branch, nodes] of [...byBranch.entries()].sort((a, b) => a[0] - b[0])) {
    const group = document.createElement('div');
    group.className = 'talent-branch';
    const title = document.createElement('div');
    title.className = 'talent-branch-title';
    title.textContent = talentBranchNames.get(branch) || `Branch ${branch}`;
    group.append(title);
    for (const node of nodes) {
      const row = document.createElement('div');
      row.className = 'talent-row';
      const name = document.createElement('span');
      name.textContent = node.label;
      const grade = document.createElement('span');
      grade.className = 'talent-grade';
      grade.textContent = `${node.currentGrade}/${node.maxGrade}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'talent-upgrade';
      button.textContent = node.currentGrade >= node.maxGrade ? 'Max' : 'Upar';
      button.disabled = !node.nextTemplateId || node.currentGrade >= node.maxGrade || data.talentPoint <= 0;
      button.addEventListener('click', () => upgradeTalent(node));
      row.append(name, grade, button);
      group.append(row);
    }
    talentList.append(group);
  }
}

async function loadTalents(accountId, realmId = '') {
  if (!accountId || !selectedCharacter) {
    renderTalents(null);
    return;
  }
  try {
    const data = await api(`/api/admin/talents?accountId=${encodeURIComponent(accountId)}&characterId=${encodeURIComponent(selectedCharacter.characterId)}&realmId=${encodeURIComponent(realmId)}`);
    renderTalents(data);
  } catch (error) {
    renderTalents(null);
    talentStatus.textContent = error.message;
  }
}

async function upgradeTalent(node) {
  if (!selectedCharacter || !node.nextTemplateId) return;
  talentStatus.textContent = `Upgrading ${node.label}…`;
  try {
    const result = await api('/api/admin/talents/upgrade', {
      method: 'POST',
      body: JSON.stringify({
        accountId: selectedCharacter.accountId,
        characterId: selectedCharacter.characterId,
        realmId: selectedCharacter.realmId,
        skillTempId: node.nextTemplateId,
      }),
    });
    talentStatus.textContent = `${node.label} upgraded. ${result.talentPoint} Talent Points left.`;
    renderTalents(result.talents);
  } catch (error) {
    talentStatus.textContent = `Could not upgrade ${node.label}: ${error.message}`;
  }
}

function fillSelect(select, options, placeholder) {
  select.replaceChildren(new Option(placeholder, ''));
  for (const option of options) select.add(new Option(option.label, String(option.value)));
}

async function loadAccounts() {
  try {
    const { accounts } = await api('/api/admin/accounts');
    accountsByKey = new Map(accounts.map((account) => [account.userName.toLocaleLowerCase(), account]));
    fillSelect(accountSelect, accounts.map((account) => ({
      value: account.userName.toLocaleLowerCase(),
      label: `${account.userName}  ·  Account UID ${account.accountUid || 'unavailable'}`,
    })), accounts.length ? 'Select an account' : 'No local accounts yet');
    accountSelect.disabled = accounts.length === 0;
    setStatus(accounts.length ? 'Select an account to see its characters across all realms.' : 'Create an account in the game first.');
  } catch (error) {
    fillSelect(accountSelect, [], 'Could not load accounts');
    setStatus(error.message, 'error');
  }
  updateSendButton();
}

async function loadCharacters(accountId, preserveCharacterKey = '') {
  fillSelect(characterSelect, [], accountId ? 'Loading character…' : 'Select an account first');
  characterSelect.disabled = true;
  selectedCharacter = null;
  if (!accountId) {
    characterNote.textContent = 'Characters are grouped by account and shown across all configured realms.';
    renderCoinLedger([]);
    renderTalents(null);
    updateSendButton();
    return;
  }
  try {
    const account = accountsByKey.get(accountId);
    if (!account) throw new Error('Choose an account first.');
    const { characters } = await api(`/api/admin/characters?userName=${encodeURIComponent(account.userName)}`);
    fillSelect(characterSelect, characters.map((character) => ({
      value: `${character.realmId}:${character.characterId}`,
      label: `${character.realmName}  ·  ${character.nickName}  ·  Lv ${character.grade}  ·  ${jobNames.get(Number(character.job)) || 'Adventurer'}  ·  ${character.characterUid || `C${character.characterId}`}`,
    })), characters.length ? 'Select a character' : 'No character found');
    characterSelect.disabled = characters.length === 0;
    characterNote.textContent = `${characters.length} character${characters.length === 1 ? '' : 's'} found across configured realms. Account UID ${account.accountUid || 'unavailable'}.`;
    const preservedCharacter = preserveCharacterKey
      ? characters.find((character) => `${character.realmId}:${character.characterId}` === preserveCharacterKey)
      : null;
    if (preservedCharacter) {
      characterSelect.value = preserveCharacterKey;
      selectedCharacter = preservedCharacter;
    } else if (characters.length === 1) {
      characterSelect.value = `${characters[0].realmId}:${characters[0].characterId}`;
      selectedCharacter = characters[0];
    }
    setStatus(characters.length ? 'Select a character to view its realm and prepare a delivery to that character.' : 'This account has no character.');
    if (selectedCharacter) {
      await loadCoinLedger(selectedCharacter.accountId, selectedCharacter.realmId);
      await loadTalents(selectedCharacter.accountId, selectedCharacter.realmId);
    } else {
      renderCoinLedger([]);
      renderTalents(null);
    }
  } catch (error) {
    fillSelect(characterSelect, [], 'Could not load character');
    characterNote.textContent = error.message;
    setStatus(error.message, 'error');
  }
  updateSendButton();
}

async function searchItems(query) {
  const text = query.trim();
  itemSelect.disabled = true;
  fillSelect(itemSelect, [], text ? 'Searching…' : 'Loading featured items…');
  if (!text) {
    selectedItems.clear();
    renderItemPreview(null);
  }
  try {
    const url = text ? `/api/admin/items?q=${encodeURIComponent(text)}` : '/api/admin/items';
    const { items } = await api(url);
    selectedItems.clear();
    for (const item of items) selectedItems.set(String(item.templateId), item);
    fillSelect(itemSelect, items.map((item) => ({
      value: item.templateId,
      label: `${item.category ? `${item.category}  ·  ` : ''}${item.name}  ·  #${item.templateId}`,
    })), items.length
      ? (text ? `${items.length} matching item${items.length === 1 ? '' : 's'}` : 'Featured consumables, pets, and mounts')
      : (text ? 'No items found' : 'No featured items available'));
    itemSelect.disabled = items.length === 0;
    if (itemSearchHint) itemSearchHint.textContent = text
      ? 'Showing matches from the bundled release item catalog.'
      : 'Featured picks are shown below. Type to search the full bundled catalog.';
    if (text) setStatus(items.length
      ? 'Choose an item result or select currencies to send.'
      : 'No bundled items match that search.');
  } catch (error) {
    fillSelect(itemSelect, [], 'Search failed');
    setStatus(error.message, 'error');
  }
  renderItemPreview(selectedItems.get(itemSelect.value) || null);
  updateSendButton();
}

function renderItemPreview(item) {
  itemPreview.classList.toggle('selected', Boolean(item));
  itemPreview.classList.toggle('empty-preview', !item);
  itemPreview.replaceChildren();
  const glyph = document.createElement('span');
  glyph.className = 'item-glyph';
  glyph.setAttribute('aria-hidden', 'true');
  glyph.textContent = item ? '✧' : '✦';
  const text = document.createElement('div');
  const name = document.createElement('strong');
  const detail = document.createElement('small');
  if (item) {
    name.textContent = item.name;
    detail.textContent = `Template ${item.templateId}  ·  required level ${item.requiredLevel}  ·  stack limit ${item.maxStack}`;
  } else {
    name.textContent = 'No item selected';
    detail.textContent = 'Choose a result to set its quantity.';
  }
  text.append(name, detail);
  itemPreview.append(glyph, text);
  itemQuantity.disabled = !item;
  if (!item) itemQuantity.value = '1';
}

accountSelect.addEventListener('change', () => loadCharacters(accountSelect.value));
characterSelect.addEventListener('change', async () => {
  try {
    const account = accountsByKey.get(accountSelect.value);
    const { characters } = await api(`/api/admin/characters?userName=${encodeURIComponent(account.userName)}`);
    selectedCharacter = characters.find((character) => `${character.realmId}:${character.characterId}` === characterSelect.value) || null;
    characterNote.textContent = selectedCharacter
      ? `Account UID ${selectedCharacter.accountUid || 'unavailable'} · Character UID ${selectedCharacter.characterUid || `C${selectedCharacter.characterId}`} · ${selectedCharacter.realmName} · Lv ${selectedCharacter.grade} · SQL wallet ${Number(selectedCharacter.adminCoins || 0).toLocaleString()} Admin Coins.`
      : 'Select a character.';
    if (selectedCharacter) {
      await loadCoinLedger(selectedCharacter.accountId, selectedCharacter.realmId);
      await loadTalents(selectedCharacter.accountId, selectedCharacter.realmId);
    } else {
      renderCoinLedger([]);
      renderTalents(null);
    }
  } catch (error) {
    selectedCharacter = null;
  }
  updateSendButton();
});
document.querySelectorAll('[data-currency]').forEach((checkbox) => {
  checkbox.addEventListener('change', () => {
    const amount = document.querySelector(`#${checkbox.id.replace('-enabled', '-amount')}`);
    amount.disabled = !checkbox.checked;
    updateSendButton();
  });
});
itemSearch.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchItems(itemSearch.value), 180);
});
itemSelect.addEventListener('change', () => {
  renderItemPreview(selectedItems.get(itemSelect.value) || null);
  updateSendButton();
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const currencies = {};
  for (const checkbox of document.querySelectorAll('[data-currency]')) {
    if (!checkbox.checked) continue;
    const field = checkbox.dataset.currency;
    const amountInput = document.querySelector(`#${checkbox.id.replace('-enabled', '-amount')}`);
    const amount = Number(amountInput.value);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setStatus(`${field} quantity must be a positive whole number.`, 'error');
      amountInput.focus();
      return;
    }
    currencies[field] = amount;
  }
  const item = Number(itemSelect.value) > 0 ? {
    templateId: Number(itemSelect.value),
    count: Number(itemQuantity.value),
  } : undefined;
  if (item && (!Number.isSafeInteger(item.count) || item.count <= 0)) {
    setStatus('Item quantity must be a positive whole number.', 'error');
    itemQuantity.focus();
    return;
  }

  sendButton.disabled = true;
  sendButton.querySelector('span').textContent = 'Sending…';
  setStatus('Applying the grant to the selected character…');
  try {
    const result = await api('/api/admin/grants', {
      method: 'POST',
      body: JSON.stringify({
        accountId: selectedCharacter.accountId,
        characterId: selectedCharacter.characterId,
        realmId: selectedCharacter.realmId,
        currencies,
        ...(item ? { item } : {}),
      }),
    });
    const pieces = [];
    for (const [key, amount] of Object.entries(result.grant.currencies || {})) {
      const label = ({ gold: 'Gold', balens: 'Balens', boundBalens: 'Bound Balens', adminCoins: 'Admin Coins' })[key] || key;
      pieces.push(`${amount.toLocaleString()} ${label}`);
    }
    if (result.grant.item) {
      const name = selectedItems.get(String(result.grant.item.itemId))?.name || `Item #${result.grant.item.itemId}`;
      const delivery = result.grant.item.delivery === 'mail'
        ? `sent to mailbox (mail #${result.grant.item.mailId})`
        : 'added to bag';
      pieces.push(`${result.grant.item.count.toLocaleString()} ${name} ${delivery}`);
    }
    if (result.rechargeCredited) pieces.push('Balens recorded as recharge credit');
    setStatus(`Delivered to ${result.character.nickName}: ${pieces.join(' · ')}.`, 'success');
    await loadCharacters(accountSelect.value, `${selectedCharacter.realmId}:${selectedCharacter.characterId}`);
  } catch (error) {
    setStatus(error.message, 'error');
  } finally {
    sendButton.querySelector('span').textContent = 'Send delivery';
    updateSendButton();
  }
});

loadAccounts();
searchItems('');

