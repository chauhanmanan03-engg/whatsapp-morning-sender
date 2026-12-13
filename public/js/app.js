import { api } from './api.js';
import {
  escapeHtml,
  formatBytes,
  formatDateTime,
  renderContactsList,
  renderLogsTable,
  renderOneTimeSchedules,
  renderUploadsStrip,
} from './components.js';

const state = {
  whatsapp: { status: 'disconnected', qrDataUrl: null, accountInfo: null, lastError: null },
  uploads: { activeImageId: null, items: [] },
  contacts: [],
  contactsSyncedAt: null,
  selectedIds: new Set(),
  savedIds: new Set(),
  filterMode: 'all',
  searchQuery: '',
  schedules: { oneTime: [], daily: {} },
  settings: {},
  logs: [],
  logStatusFilter: 'all',
  activeJob: null,
};

let countdownInterval = null;
let captionPreviewTimeout = null;

// --- DOM References ---
const el = {
  waStatusBadge: document.getElementById('waStatusBadge'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  themeIconSun: document.getElementById('themeIconSun'),
  themeIconMoon: document.getElementById('themeIconMoon'),
  heroGreeting: document.getElementById('heroGreeting'),
  statRecipients: document.getElementById('statRecipients'),
  statUploads: document.getElementById('statUploads'),
  statDaily: document.getElementById('statDaily'),
  reconnectBtn: document.getElementById('reconnectBtn'),
  logoutBtn: document.getElementById('logoutBtn'),
  qrPanel: document.getElementById('qrPanel'),
  qrImage: document.getElementById('qrImage'),
  progressPanel: document.getElementById('progressPanel'),
  progressTitle: document.getElementById('progressTitle'),
  progressSubtitle: document.getElementById('progressSubtitle'),
  progressBarFill: document.getElementById('progressBarFill'),
  progressCounts: document.getElementById('progressCounts'),
  progressCountdown: document.getElementById('progressCountdown'),
  cancelSendBtn: document.getElementById('cancelSendBtn'),
  toastArea: document.getElementById('toastArea'),
  dropzone: document.getElementById('dropzone'),
  imageFileInput: document.getElementById('imageFileInput'),
  dropzoneEmpty: document.getElementById('dropzoneEmpty'),
  activeImagePreview: document.getElementById('activeImagePreview'),
  previewImg: document.getElementById('previewImg'),
  previewFileName: document.getElementById('previewFileName'),
  previewFileMeta: document.getElementById('previewFileMeta'),
  changeImageBtn: document.getElementById('changeImageBtn'),
  recentUploadsStrip: document.getElementById('recentUploadsStrip'),
  captionInput: document.getElementById('captionInput'),
  insertNameBtn: document.getElementById('insertNameBtn'),
  previewNamed: document.getElementById('previewNamed'),
  previewUnnamed: document.getElementById('previewUnnamed'),
  previewGroup: document.getElementById('previewGroup'),
  selectedSummaryBadge: document.getElementById('selectedSummaryBadge'),
  sendNowBtn: document.getElementById('sendNowBtn'),
  oneTimeInput: document.getElementById('oneTimeInput'),
  scheduleOneTimeBtn: document.getElementById('scheduleOneTimeBtn'),
  oneTimeList: document.getElementById('oneTimeList'),
  dailyEnabledInput: document.getElementById('dailyEnabledInput'),
  dailyTimeInput: document.getElementById('dailyTimeInput'),
  dailyImageSelect: document.getElementById('dailyImageSelect'),
  dailyCaptionInput: document.getElementById('dailyCaptionInput'),
  dailyStatusText: document.getElementById('dailyStatusText'),
  saveDailyBtn: document.getElementById('saveDailyBtn'),
  runDailyNowBtn: document.getElementById('runDailyNowBtn'),
  minDelayInput: document.getElementById('minDelayInput'),
  maxDelayInput: document.getElementById('maxDelayInput'),
  batchMinInput: document.getElementById('batchMinInput'),
  batchMaxInput: document.getElementById('batchMaxInput'),
  batchPauseMinInput: document.getElementById('batchPauseMinInput'),
  batchPauseMaxInput: document.getElementById('batchPauseMaxInput'),
  retriesInput: document.getElementById('retriesInput'),
  fallbackModeSelect: document.getElementById('fallbackModeSelect'),
  customFallbackInput: document.getElementById('customFallbackInput'),
  useGroupNameInput: document.getElementById('useGroupNameInput'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  contactsSyncMeta: document.getElementById('contactsSyncMeta'),
  refreshContactsBtn: document.getElementById('refreshContactsBtn'),
  contactSearchInput: document.getElementById('contactSearchInput'),
  selectVisibleBtn: document.getElementById('selectVisibleBtn'),
  clearSelectionBtn: document.getElementById('clearSelectionBtn'),
  saveRecipientsBtn: document.getElementById('saveRecipientsBtn'),
  contactsList: document.getElementById('contactsList'),
  logStatusFilter: document.getElementById('logStatusFilter'),
  clearLogsBtn: document.getElementById('clearLogsBtn'),
  logsTableBody: document.getElementById('logsTableBody'),
};

function showToast(message, type = 'info') {
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = message;
  el.toastArea.appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

// --- Renderers ---

function setBadgeText(badge, text) {
  const label = badge.querySelector('.badge-text');
  if (label) label.textContent = text;
  else badge.textContent = text;
}

function updateHeroMetrics() {
  const hour = new Date().getHours();
  const timeGreeting =
    hour < 12 ? 'Good Morning' : hour < 17 ? 'Good Afternoon' : 'Good Evening';
  const name = state.whatsapp?.accountInfo?.pushname;
  el.heroGreeting.textContent = name
    ? `${timeGreeting}, ${name} — ready to broadcast`
    : `${timeGreeting} — ready for your morning broadcast`;
  el.statRecipients.textContent = String(state.savedIds.size);
  el.statUploads.textContent = String(state.uploads.items?.length || 0);
  el.statDaily.textContent = state.schedules.daily?.enabled
    ? state.schedules.daily.timeOfDay || 'On'
    : 'Off';
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('morningpulse_theme', next);
  el.themeIconSun.classList.toggle('hidden', next === 'light');
  el.themeIconMoon.classList.toggle('hidden', next === 'dark');
}

function updateWhatsAppUI() {
  const { status, qrDataUrl, accountInfo, lastError, contactsSyncing, loadingPercent } = state.whatsapp;
  const badge = el.waStatusBadge;
  badge.className = 'badge';

  if (status === 'ready') {
    badge.classList.add('badge-success');
    const name = accountInfo?.pushname || accountInfo?.wid || 'Connected';
    setBadgeText(badge, contactsSyncing ? `Connected (${name}) • Syncing...` : `Connected: ${name}`);
    el.qrPanel.classList.add('hidden');
  } else if (status === 'qr') {
    badge.classList.add('badge-warning');
    setBadgeText(badge, 'Scan QR Code');
    if (qrDataUrl) {
      el.qrImage.src = qrDataUrl;
      el.qrPanel.classList.remove('hidden');
    }
  } else if (status === 'initializing' || status === 'authenticated') {
    badge.classList.add('badge-info');
    const pct = loadingPercent != null ? ` (${loadingPercent}%)` : '';
    setBadgeText(
      badge,
      status === 'authenticated'
        ? `Authenticated • Loading chats${pct}...`
        : `Starting WhatsApp Web${pct}...`
    );
    el.qrPanel.classList.add('hidden');
  } else {
    badge.classList.add('badge-danger');
    setBadgeText(badge, lastError ? `Offline: ${lastError}` : 'Disconnected');
    el.qrPanel.classList.add('hidden');
  }
  updateHeroMetrics();
}

function updateUploadsUI() {
  const active = state.uploads.items.find((i) => i.id === state.uploads.activeImageId);
  if (active) {
    el.dropzoneEmpty.classList.add('hidden');
    el.activeImagePreview.classList.remove('hidden');
    el.previewImg.src = `/api/uploads/${encodeURIComponent(active.id)}/file`;
    el.previewFileName.textContent = active.originalName;
    el.previewFileMeta.textContent = `${formatBytes(active.sizeBytes)} • Uploaded ${formatDateTime(active.uploadedAt)}`;
  } else {
    el.dropzoneEmpty.classList.remove('hidden');
    el.activeImagePreview.classList.add('hidden');
    el.previewImg.removeAttribute('src');
  }

  renderUploadsStrip(
    el.recentUploadsStrip,
    state.uploads,
    async (imageId) => {
      state.uploads = await api.setActiveUpload(imageId);
      updateUploadsUI();
    },
    async (imageId) => {
      state.uploads = await api.deleteUpload(imageId);
      updateUploadsUI();
      updateDailyImageOptions();
    }
  );
  updateDailyImageOptions();
  updateHeroMetrics();
}

function updateDailyImageOptions() {
  const currentVal = state.schedules.daily?.imageId || '';
  const options = ['<option value="">Use currently active uploaded image</option>'];
  for (const item of state.uploads.items || []) {
    options.push(
      `<option value="${escapeHtml(item.id)}">${escapeHtml(item.originalName)}</option>`
    );
  }
  el.dailyImageSelect.innerHTML = options.join('');
  el.dailyImageSelect.value = currentVal;
}

function getFilteredContacts() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.contacts.filter((item) => {
    if (state.filterMode === 'contacts' && item.isGroup) return false;
    if (state.filterMode === 'groups' && !item.isGroup) return false;
    if (state.filterMode === 'selected' && !state.selectedIds.has(item.id)) return false;

    if (!q) return true;
    const haystack = `${item.name || ''} ${item.savedName || ''} ${item.pushname || ''} ${item.number || ''}`.toLowerCase();
    return haystack.includes(q);
  });
}

function hasUnsavedRecipientChanges() {
  if (state.selectedIds.size !== state.savedIds.size) return true;
  for (const id of state.selectedIds) {
    if (!state.savedIds.has(id)) return true;
  }
  return false;
}

function updateContactsUI() {
  const visible = getFilteredContacts();
  renderContactsList(el.contactsList, visible, state.selectedIds, (id, checked) => {
    if (checked) state.selectedIds.add(id);
    else state.selectedIds.delete(id);
    updateSelectionSummary();
    if (state.filterMode === 'selected') updateContactsUI();
  });

  const syncText = state.contactsSyncedAt
    ? `${state.contacts.length} chats/contacts loaded • Synced ${formatDateTime(state.contactsSyncedAt)}`
    : 'Contacts will appear after scanning the QR code.';
  el.contactsSyncMeta.textContent = syncText;
  updateSelectionSummary();
}

function updateSelectionSummary() {
  const count = state.selectedIds.size;
  const dirty = hasUnsavedRecipientChanges();
  el.selectedSummaryBadge.textContent = `${count} selected${dirty ? ' (unsaved)' : ''}`;
  el.saveRecipientsBtn.textContent = dirty
    ? `Save Recipient List (${count})*`
    : `Saved (${count})`;
}

function updateSchedulesUI() {
  renderOneTimeSchedules(
    el.oneTimeList,
    state.schedules.oneTime,
    async (id) => {
      state.schedules = await api.cancelOneTimeSchedule(id);
      updateSchedulesUI();
      showToast('One-time schedule cancelled.');
    },
    async (id) => {
      state.schedules = await api.deleteOneTimeSchedule(id);
      updateSchedulesUI();
    }
  );

  const d = state.schedules.daily || {};
  el.dailyEnabledInput.checked = Boolean(d.enabled);
  el.dailyTimeInput.value = d.timeOfDay || '07:30';
  el.dailyCaptionInput.value = d.caption ?? '';
  updateDailyImageOptions();
  el.dailyStatusText.textContent = d.lastRunDate
    ? `Last run: ${d.lastRunDate} — ${d.lastRunStatus || 'Completed'}`
    : 'Daily schedule has not run yet.';
  updateHeroMetrics();
}

function updateSettingsUI() {
  const s = state.settings;
  el.minDelayInput.value = s.minDelaySec ?? 15;
  el.maxDelayInput.value = s.maxDelaySec ?? 45;
  el.batchMinInput.value = s.batchMinSize ?? 8;
  el.batchMaxInput.value = s.batchMaxSize ?? 12;
  el.batchPauseMinInput.value = s.batchPauseMinSec ?? 60;
  el.batchPauseMaxInput.value = s.batchPauseMaxSec ?? 120;
  el.retriesInput.value = s.maxTransientRetries ?? 1;
  el.fallbackModeSelect.value = s.nameFallbackMode || 'omit';
  el.customFallbackInput.value = s.customNameFallback || 'friend';
  el.useGroupNameInput.checked = s.useGroupSubjectForName !== false;
}

function updateProgressUI() {
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }

  const job = state.activeJob;
  if (!job) {
    el.progressPanel.classList.add('hidden');
    el.sendNowBtn.disabled = false;
    return;
  }

  el.progressPanel.classList.remove('hidden');
  el.sendNowBtn.disabled = true;

  const pct = job.total > 0 ? Math.round((job.completed / job.total) * 100) : 0;
  el.progressBarFill.style.width = `${pct}%`;
  el.progressCounts.textContent = `${job.completed} / ${job.total} processed (${job.sentCount} Sent, ${job.failedCount} Failed)`;

  const phaseLabels = {
    starting: 'Preparing delivery queue...',
    sending: `Sending to ${job.currentRecipient || 'recipient'}...`,
    waiting: `Anti-ban delay before ${job.currentRecipient || 'next recipient'}`,
    batch_pause: `Batch cool-down pause before ${job.currentRecipient || 'next batch'}`,
    retrying: `Retrying ${job.currentRecipient || 'recipient'}`,
  };
  el.progressTitle.textContent = `${job.imageName} (${job.triggerType})`;
  el.progressSubtitle.textContent = phaseLabels[job.phase] || job.phase;

  const updateCountdown = () => {
    if (!job.nextActionAt) {
      el.progressCountdown.textContent = '';
      return;
    }
    const secLeft = Math.max(0, Math.ceil((Date.parse(job.nextActionAt) - Date.now()) / 1000));
    el.progressCountdown.textContent = secLeft > 0 ? `Next send in ${secLeft}s` : 'Sending...';
  };
  updateCountdown();
  if (job.nextActionAt) {
    countdownInterval = setInterval(updateCountdown, 500);
  }
}

async function refreshCaptionPreview() {
  try {
    const previews = await api.previewCaption(el.captionInput.value);
    el.previewNamed.textContent = previews.namedContact || '(no caption)';
    el.previewUnnamed.textContent = previews.unnamedContact || '(no caption)';
    el.previewGroup.textContent = previews.groupChat || '(no caption)';
  } catch {
    // Ignore transient preview errors
  }
}

async function refreshLogs() {
  const data = await api.getLogs(state.logStatusFilter);
  state.logs = data.entries || [];
  renderLogsTable(el.logsTableBody, state.logs);
}

// --- Event Wiring ---

function wireEvents() {
  el.themeToggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  el.reconnectBtn.addEventListener('click', async () => {
    await api.reconnectWhatsApp();
    showToast('WhatsApp client reconnection triggered.');
  });

  el.logoutBtn.addEventListener('click', async () => {
    if (!confirm('Unlink this WhatsApp Web session and generate a new QR code?')) return;
    await api.logoutWhatsApp();
    showToast('Device unlinked. Scan the new QR code when it appears.');
  });

  el.cancelSendBtn.addEventListener('click', async () => {
    await api.cancelSend();
    showToast('Stopping delivery queue...');
  });

  // Upload dropzone
  const handleFileUpload = async (file) => {
    if (!file) return;
    try {
      const res = await api.uploadImage(file);
      state.uploads = res.uploads;
      updateUploadsUI();
      showToast(`Uploaded "${res.upload.originalName}".`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  el.dropzone.addEventListener('click', (e) => {
    if (e.target === el.changeImageBtn) return;
    el.imageFileInput.click();
  });
  el.changeImageBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    el.imageFileInput.click();
  });
  el.imageFileInput.addEventListener('change', () => {
    const file = el.imageFileInput.files?.[0];
    el.imageFileInput.value = '';
    handleFileUpload(file);
  });
  el.dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.dropzone.classList.add('dragover');
  });
  el.dropzone.addEventListener('dragleave', () => el.dropzone.classList.remove('dragover'));
  el.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.dropzone.classList.remove('dragover');
    handleFileUpload(e.dataTransfer?.files?.[0]);
  });

  // Caption helper
  el.insertNameBtn.addEventListener('click', () => {
    const input = el.captionInput;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = `${input.value.slice(0, start)}{name}${input.value.slice(end)}`;
    input.focus();
    refreshCaptionPreview();
  });

  el.captionInput.addEventListener('input', () => {
    clearTimeout(captionPreviewTimeout);
    captionPreviewTimeout = setTimeout(refreshCaptionPreview, 180);
  });

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // Send Now
  el.sendNowBtn.addEventListener('click', async () => {
    try {
      const recipientIds = Array.from(state.selectedIds);
      const res = await api.sendNow({
        imageId: state.uploads.activeImageId,
        caption: el.captionInput.value,
        recipientIds,
      });
      showToast(res.message, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // One-Time Schedule
  el.scheduleOneTimeBtn.addEventListener('click', async () => {
    try {
      if (!el.oneTimeInput.value) {
        showToast('Please select a date and time.', 'error');
        return;
      }
      const isoRunAt = new Date(el.oneTimeInput.value).toISOString();
      const res = await api.createOneTimeSchedule({
        runAt: isoRunAt,
        imageId: state.uploads.activeImageId,
        caption: el.captionInput.value,
        recipientIds: Array.from(state.selectedIds),
      });
      state.schedules = res.schedules;
      updateSchedulesUI();
      showToast('One-time Good Morning send scheduled.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Daily Schedule
  el.saveDailyBtn.addEventListener('click', async () => {
    try {
      const res = await api.saveDailySchedule({
        enabled: el.dailyEnabledInput.checked,
        timeOfDay: el.dailyTimeInput.value,
        imageId: el.dailyImageSelect.value || null,
        caption: el.dailyCaptionInput.value,
      });
      state.schedules = res.schedules;
      updateSchedulesUI();
      showToast('Daily schedule saved.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  el.runDailyNowBtn.addEventListener('click', async () => {
    try {
      const res = await api.runDailyNow();
      showToast(res.message, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Settings
  el.saveSettingsBtn.addEventListener('click', async () => {
    try {
      const res = await api.saveSettings({
        minDelaySec: Number(el.minDelayInput.value),
        maxDelaySec: Number(el.maxDelayInput.value),
        batchMinSize: Number(el.batchMinInput.value),
        batchMaxSize: Number(el.batchMaxInput.value),
        batchPauseMinSec: Number(el.batchPauseMinInput.value),
        batchPauseMaxSec: Number(el.batchPauseMaxInput.value),
        maxTransientRetries: Number(el.retriesInput.value),
        nameFallbackMode: el.fallbackModeSelect.value,
        customNameFallback: el.customFallbackInput.value,
        useGroupSubjectForName: el.useGroupNameInput.checked,
      });
      state.settings = res.settings;
      updateSettingsUI();
      refreshCaptionPreview();
      showToast('Safety & caption settings saved (floors enforced).', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Contacts toolbar
  el.refreshContactsBtn.addEventListener('click', async () => {
    try {
      const cache = await api.refreshContacts();
      state.contacts = cache.items || [];
      state.contactsSyncedAt = cache.syncedAt;
      updateContactsUI();
      showToast(`Synced ${state.contacts.length} contacts and groups.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  el.contactSearchInput.addEventListener('input', () => {
    state.searchQuery = el.contactSearchInput.value;
    updateContactsUI();
  });

  document.querySelectorAll('.pill[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pill[data-filter]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filterMode = btn.dataset.filter;
      updateContactsUI();
    });
  });

  el.selectVisibleBtn.addEventListener('click', () => {
    for (const item of getFilteredContacts()) {
      state.selectedIds.add(item.id);
    }
    updateContactsUI();
  });

  el.clearSelectionBtn.addEventListener('click', () => {
    state.selectedIds.clear();
    updateContactsUI();
  });

  el.saveRecipientsBtn.addEventListener('click', async () => {
    try {
      const byId = new Map(state.contacts.map((c) => [c.id, c]));
      const recipients = Array.from(state.selectedIds).map(
        (id) => byId.get(id) || { id, name: id, isGroup: id.endsWith('@g.us') }
      );
      const saved = await api.saveRecipients(recipients);
      state.savedIds = new Set(saved.recipients.map((r) => r.id));
      updateSelectionSummary();
      updateHeroMetrics();
      showToast(`Saved ${saved.recipients.length} recipient(s) for future sends.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Logs
  el.logStatusFilter.addEventListener('change', () => {
    state.logStatusFilter = el.logStatusFilter.value;
    refreshLogs();
  });

  el.clearLogsBtn.addEventListener('click', async () => {
    if (!confirm('Clear all saved delivery logs?')) return;
    await api.clearLogs();
    await refreshLogs();
    showToast('Logs cleared.');
  });
}

function connectSSE() {
  const events = new EventSource('/api/events');

  events.addEventListener('whatsapp_state', (ev) => {
    state.whatsapp = JSON.parse(ev.data);
    updateWhatsAppUI();
  });

  events.addEventListener('contacts_updated', async () => {
    const cache = await api.getContacts(false);
    state.contacts = cache.items || [];
    state.contactsSyncedAt = cache.syncedAt;
    updateContactsUI();
  });

  events.addEventListener('job_progress', (ev) => {
    state.activeJob = JSON.parse(ev.data);
    updateProgressUI();
  });

  events.addEventListener('log_entry', (ev) => {
    const entry = JSON.parse(ev.data);
    if (state.logStatusFilter === 'all' || state.logStatusFilter === entry.status) {
      state.logs = [entry, ...state.logs].slice(0, 200);
      renderLogsTable(el.logsTableBody, state.logs);
    }
  });

  events.addEventListener('job_complete', (ev) => {
    const summary = JSON.parse(ev.data);
    showToast(
      `Run ${summary.phase}: ${summary.sentCount}/${summary.total} sent, ${summary.failedCount} failed.`,
      summary.failedCount > 0 ? 'info' : 'success'
    );
    api.getState().then((s) => {
      state.schedules = s.schedules;
      updateSchedulesUI();
    });
  });

  events.addEventListener('schedules_updated', (ev) => {
    state.schedules = JSON.parse(ev.data);
    updateSchedulesUI();
  });
}

async function init() {
  applyTheme(localStorage.getItem('morningpulse_theme') || 'light');
  wireEvents();
  connectSSE();

  const [initialState, contactsCache] = await Promise.all([
    api.getState(),
    api.getContacts(false),
  ]);

  state.whatsapp = initialState.whatsapp;
  state.uploads = initialState.uploads;
  state.schedules = initialState.schedules;
  state.settings = initialState.settings;
  state.activeJob = initialState.activeJob;
  state.contacts = contactsCache.items || [];
  state.contactsSyncedAt = contactsCache.syncedAt;

  const savedRecipients = initialState.savedRecipients?.recipients || [];
  state.savedIds = new Set(savedRecipients.map((r) => r.id));
  state.selectedIds = new Set(state.savedIds);

  // Merge any saved recipients missing from the cache so they remain visible
  const knownIds = new Set(state.contacts.map((c) => c.id));
  for (const r of savedRecipients) {
    if (!knownIds.has(r.id)) {
      state.contacts.push(r);
    }
  }

  // Default datetime-local input to 10 minutes from now
  const soon = new Date(Date.now() + 10 * 60 * 1000);
  soon.setMinutes(soon.getMinutes() - soon.getTimezoneOffset());
  el.oneTimeInput.value = soon.toISOString().slice(0, 16);

  el.captionInput.value = 'Good Morning, {name}!';

  updateWhatsAppUI();
  updateUploadsUI();
  updateContactsUI();
  updateSchedulesUI();
  updateSettingsUI();
  updateProgressUI();
  await Promise.all([refreshCaptionPreview(), refreshLogs()]);
}

init().catch((err) => {
  console.error(err);
  showToast(`Failed to load dashboard: ${err.message}`, 'error');
});
