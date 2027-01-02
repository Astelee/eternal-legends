'use strict';

// Painel ADM — Eternal Legends (pt-BR, pensado para o celular).
// Eventos: liga/desliga Hot Events (via calendário do Admin) e eventos de
// servidor novo (via flags). Contas: busca por nome ou ID e mostra o
// personagem, o nível e o poder. O token vem da URL (?adminToken=...),
// igual ao /admin e ao /admin-ultra.

const realmSelect = document.querySelector('#realm-select');
const statusNode = document.querySelector('#status');
const eventsList = document.querySelector('#events-list');
const refreshEventsBtn = document.querySelector('#refresh-events');
const accountSearchInput = document.querySelector('#account-search');
const searchButton = document.querySelector('#search-button');
const accountResults = document.querySelector('#account-results');
const schedulePanel = document.querySelector('#schedule-panel');
const scheduleForm = document.querySelector('#schedule-form');
const scheduleSubtitle = document.querySelector('#schedule-subtitle');
const scheduleSourceId = document.querySelector('#schedule-source-id');
const scheduleName = document.querySelector('#schedule-name');
const scheduleStartDay = document.querySelector('#schedule-start-day');
const scheduleDuration = document.querySelector('#schedule-duration');
const scheduleDescription = document.querySelector('#schedule-description');
const scheduleCancel = document.querySelector('#schedule-cancel');

const jobNames = new Map([[1, 'Cavaleiro'], [2, 'Arqueiro'], [3, 'Mago']]);
let currentRealmId = '';
let releaseEvents = [];

function adminToken() {
  return new URLSearchParams(location.search).get('adminToken') || '';
}

async function api(path, options = {}) {
  const token = adminToken();
  const url = token
    ? path + (path.includes('?') ? '&' : '?') + 'adminToken=' + encodeURIComponent(token)
    : path;
  const response = await fetch(url, {
    cache: 'no-store',
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  let data;
  try { data = await response.json(); }
  catch { throw new Error(`O servidor respondeu HTTP ${response.status}.`); }
  if (!response.ok) throw new Error(data.error || `O servidor respondeu HTTP ${response.status}.`);
  return data;
}

function setStatus(message, kind = '') {
  statusNode.textContent = message;
  statusNode.className = `status${kind ? ` ${kind}` : ''}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function formatPower(value) {
  return Number(value || 0).toLocaleString('pt-BR');
}

async function loadRealms() {
  try {
    const data = await api('/api/admin/realms/list');
    const realms = Array.isArray(data.realms) ? data.realms : [];
    realmSelect.replaceChildren();
    for (const realm of realms) {
      realmSelect.add(new Option(realm.name, String(realm.id)));
    }
    currentRealmId = String(data.currentRealmId || (realms[0] && realms[0].id) || '');
    if (currentRealmId) realmSelect.value = currentRealmId;
    realmSelect.disabled = realms.length === 0;
    return currentRealmId;
  } catch (error) {
    realmSelect.replaceChildren(new Option('Não foi possível carregar os reinos', ''));
    realmSelect.disabled = true;
    throw error;
  }
}

function eventIsOn(event) {
  // New-server events: the flag decides (status comes from the roster).
  if (event.eventKey) return event.status === 'active';
  // Hot Events: a calendar line with status scheduled/active means on.
  // 'cancelled' / 'ended' / 'inactive' means off.
  return event.status === 'active' || event.status === 'scheduled';
}

function eventToggleLabel(event) {
  return eventIsOn(event) ? 'Desligar' : 'Ligar';
}

function renderEvents() {
  eventsList.replaceChildren();
  if (!releaseEvents.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Nenhum evento encontrado neste reino.';
    eventsList.append(empty);
    return;
  }
  // Group: Servidor Novo first, then Hot Events, then the rest.
  const order = { 'Servidor Novo': 0, 'Hot Events': 1, 'New Active': 2 };
  const groups = new Map();
  for (const event of releaseEvents) {
    const category = String(event.category || 'Eventos');
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(event);
  }
  const categories = [...groups.keys()].sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9) || a.localeCompare(b));
  for (const category of categories) {
    const heading = document.createElement('h3');
    heading.className = 'events-group-title';
    heading.textContent = category;
    eventsList.append(heading);
    for (const event of groups.get(category)) {
      const row = document.createElement('div');
      row.className = 'event-row';
      const on = eventIsOn(event);
      const statusClass = on ? 'on' : 'off';
      const statusText = on ? 'Ligado' : 'Desligado';
      // A toggle button only exists when the event has a real on/off
      // mechanism (an admin flag or a calendar line). Clicking it flips the
      // event right away and never asks for dates; scheduling is a separate
      // action (the "Agendar" button below).
      const hasToggle = Boolean(event.eventKey || event.calendarEventId);
      row.innerHTML = `
        <div class="event-info">
          <strong>${escapeHtml(event.name)}</strong>
          <span class="event-detail">${escapeHtml(event.schedule || '')}</span>
          <span class="event-detail muted">${escapeHtml(event.statusLabel || event.status || '')}</span>
        </div>
        <div class="event-actions">
          <span class="event-status ${statusClass}">${statusText}</span>
          ${hasToggle ? `<button type="button" class="toggle-btn ${on ? 'off' : 'on'}" data-event-id="${escapeHtml(event.id)}">${eventToggleLabel(event)}</button>` : ''}
        </div>`;
      if (hasToggle) {
        const toggleBtn = row.querySelector('.toggle-btn');
        toggleBtn.addEventListener('click', () => toggleEvent(event, toggleBtn));
      }
      // Unscheduled Hot Event: offer to create a schedule instead of a blind toggle.
      if (!event.eventKey && !event.calendarEventId && !on) {
        const scheduleBtn = document.createElement('button');
        scheduleBtn.type = 'button';
        scheduleBtn.className = 'ghost-btn small';
        scheduleBtn.textContent = 'Agendar';
        scheduleBtn.addEventListener('click', () => openScheduleForm(event));
        row.querySelector('.event-actions').append(scheduleBtn);
      }
      eventsList.append(row);
    }
  }
}

async function loadEvents() {
  eventsList.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'muted';
  loading.textContent = 'Carregando eventos…';
  eventsList.append(loading);
  try {
    const realmId = currentRealmId || realmSelect.value || '';
    const data = await api(`/api/admin/event-calendar?realmId=${encodeURIComponent(realmId)}`);
    releaseEvents = Array.isArray(data.releaseEvents) ? data.releaseEvents : [];
    // Only show events the panel can manage: Hot Events (including the
    // official ones), New Active and the new-server events. Reference-only
    // rows stay out. Memory Flips is removed from the game (Diego, Jan 2),
    // so it must not show a "Ligar" button that would re-enable it.
    releaseEvents = releaseEvents.filter((event) => {
      if (String(event.sourceActiveId || '') === 'local-memory-card-v1') return false;
      if (String(event.id || '').startsWith('new-server:')) return true;
      if (String(event.category || '') === 'Hot Events') return true;
      if (String(event.category || '') === 'Official Hot Events') return true;
      if (String(event.category || '') === 'New Active') return true;
      return false;
    });
    renderEvents();
    setStatus(`${releaseEvents.length} eventos no reino ${realmSelect.selectedOptions[0] ? realmSelect.selectedOptions[0].textContent : ''}.`);
  } catch (error) {
    eventsList.replaceChildren();
    const failed = document.createElement('p');
    failed.className = 'muted';
    failed.textContent = `Não foi possível carregar os eventos: ${error.message}`;
    eventsList.append(failed);
    setStatus(error.message, 'error');
  }
}

async function toggleEvent(event, button) {
  const on = eventIsOn(event);
  button.disabled = true;
  button.textContent = on ? 'Desligando…' : 'Ligando…';
  try {
    if (event.eventKey) {
      // New-server event: flip the admin flag.
      const result = await api('/api/admin/event-flags/set', {
        method: 'POST',
        body: JSON.stringify({ eventKey: event.eventKey, enabled: !on }),
      });
      setStatus(`${event.name}: ${result.enabled ? 'ligado' : 'desligado'}.`, result.enabled ? '' : 'error');
    } else if (event.calendarEventId) {
      if (on) {
        // Turn off: cancel the calendar line.
        await api('/api/admin/event-calendar/cancel', {
          method: 'POST',
          body: JSON.stringify({ id: Number(event.calendarEventId), realmId: currentRealmId }),
        });
        setStatus(`${event.name}: desligado.`, 'error');
      } else {
        // Turn on: flip the cancelled calendar line back to scheduled.
        // (A full re-save would re-validate the window and reject
        // repeating lines, so the panel uses the reactivate endpoint.)
        await api('/api/admin/event-calendar/reactivate', {
          method: 'POST',
          body: JSON.stringify({ id: Number(event.calendarEventId), realmId: currentRealmId }),
        });
        setStatus(`${event.name}: ligado.`);
      }
    } else {
      // No on/off mechanism for this event (no flag, no calendar line).
      // Scheduling is a separate action — use the "Agendar" button on the
      // event row. Never open the schedule form from a toggle click.
      setStatus(`"${event.name}" não tem como ligar/desligar direto — use o botão Agendar na linha dele para criar uma janela.`, 'error');
      button.disabled = false;
      button.textContent = eventToggleLabel(event);
      return;
    }
    await loadEvents();
  } catch (error) {
    setStatus(`Não foi possível ${on ? 'desligar' : 'ligar'} ${event.name}: ${error.message}`, 'error');
    button.disabled = false;
    button.textContent = eventToggleLabel(event);
  }
}

function openScheduleForm(event) {
  schedulePanel.hidden = false;
  scheduleSourceId.value = String(event.sourceActiveId || '');
  scheduleName.value = String(event.name || '');
  scheduleDescription.value = '';
  scheduleSubtitle.textContent = `Crie a janela de "${event.name}". Você decide as datas.`;
  schedulePanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  scheduleName.focus();
}

scheduleCancel.addEventListener('click', () => {
  schedulePanel.hidden = true;
  scheduleForm.reset();
});

scheduleForm.addEventListener('submit', async (submitEvent) => {
  submitEvent.preventDefault();
  const submitButton = scheduleForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  try {
    const startDay = Math.max(1, Math.floor(Number(scheduleStartDay.value) || 1));
    const durationDays = Math.max(1, Math.floor(Number(scheduleDuration.value) || 1));
    const result = await api('/api/admin/event-calendar/save', {
      method: 'POST',
      body: JSON.stringify({
        name: scheduleName.value.trim(),
        description: scheduleDescription.value.trim(),
        sourceActiveId: scheduleSourceId.value.trim(),
        scheduleMode: 'server-day',
        startDay,
        durationDays,
        repeatEveryDays: 0,
        repeatCount: 1,
        minGrade: 0,
        maxGrade: 0,
        rewards: [],
        realmId: currentRealmId,
      }),
    });
    setStatus(`"${result.event.name}" agendado (dia ${startDay}, ${durationDays} dias).`);
    schedulePanel.hidden = true;
    scheduleForm.reset();
    await loadEvents();
  } catch (error) {
    setStatus(`Não foi possível agendar: ${error.message}`, 'error');
  } finally {
    submitButton.disabled = false;
  }
});

function renderAccountResults(accounts, query) {
  accountResults.replaceChildren();
  if (!accounts.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = `Nenhuma conta encontrada para "${query}". Confira o nome ou o ID.`;
    accountResults.append(empty);
    return;
  }
  for (const account of accounts) {
    const card = document.createElement('div');
    card.className = 'account-card';
    const characters = Array.isArray(account.characters) ? account.characters : [];
    const characterLines = characters.length
      ? characters.map((character) => `
        <div class="character-line">
          <strong>${escapeHtml(character.nickName || 'Sem personagem')}</strong>
          <span>Nv ${Number(character.grade) || 0} · ${jobNames.get(Number(character.job)) || 'Aventureiro'} · Poder ${formatPower(character.battlePower)}</span>
          <span class="muted">${escapeHtml(character.realmName || '')} · Personagem ${escapeHtml(character.characterUid || `C${character.characterId}`)}</span>
        </div>`).join('')
      : '<p class="muted">Sem personagem criado.</p>';
    card.innerHTML = `
      <div class="account-head">
        <strong>${escapeHtml(account.userName)}</strong>
        <span class="muted">Conta ${Number(account.accountId) || '?'}${account.accountUid ? ` · ${escapeHtml(account.accountUid)}` : ''}</span>
      </div>
      ${characterLines}`;
    accountResults.append(card);
  }
}

async function searchAccounts() {
  const query = accountSearchInput.value.trim();
  if (!query) {
    setStatus('Digite o nome da conta ou o ID.', 'error');
    accountSearchInput.focus();
    return;
  }
  searchButton.disabled = true;
  searchButton.textContent = 'Buscando…';
  accountResults.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'muted';
  loading.textContent = 'Buscando…';
  accountResults.append(loading);
  try {
    const data = await api(`/api/admin/accounts/search?q=${encodeURIComponent(query)}`);
    renderAccountResults(Array.isArray(data.accounts) ? data.accounts : [], query);
    setStatus(data.accounts && data.accounts.length
      ? `${data.accounts.length} conta(s) encontrada(s) para "${query}".`
      : `Nenhuma conta para "${query}".`);
  } catch (error) {
    accountResults.replaceChildren();
    const failed = document.createElement('p');
    failed.className = 'muted';
    failed.textContent = `A busca falhou: ${error.message}`;
    accountResults.append(failed);
    setStatus(error.message, 'error');
  } finally {
    searchButton.disabled = false;
    searchButton.textContent = 'Buscar';
  }
}

searchButton.addEventListener('click', searchAccounts);
accountSearchInput.addEventListener('keydown', (keyboardEvent) => {
  if (keyboardEvent.key === 'Enter') {
    keyboardEvent.preventDefault();
    searchAccounts();
  }
});
accountResults.addEventListener('click', (clickEvent) => {
  const example = clickEvent.target.closest('[data-search-example]');
  if (!example) return;
  accountSearchInput.value = String(example.dataset.searchExample || '');
  searchAccounts();
});
refreshEventsBtn.addEventListener('click', loadEvents);
realmSelect.addEventListener('change', () => {
  currentRealmId = realmSelect.value || '';
  loadEvents();
});

(async function init() {
  try {
    await loadRealms();
    await loadEvents();
  } catch (error) {
    setStatus(`Não foi possível carregar o painel: ${error.message}`, 'error');
  }
})();
