async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: options.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

export const api = {
  getState: () => requestJson('/api/state'),
  reconnectWhatsApp: () => requestJson('/api/whatsapp/reconnect', { method: 'POST' }),
  logoutWhatsApp: () => requestJson('/api/whatsapp/logout', { method: 'POST' }),
  getContacts: (refresh = false) =>
    requestJson(`/api/contacts${refresh ? '?refresh=1' : ''}`),
  refreshContacts: () => requestJson('/api/contacts/refresh', { method: 'POST' }),
  saveRecipients: (recipients) =>
    requestJson('/api/recipients', {
      method: 'PUT',
      body: JSON.stringify({ recipients }),
    }),
  uploadImage: (file) => {
    const form = new FormData();
    form.append('image', file);
    return requestJson('/api/upload', { method: 'POST', body: form });
  },
  setActiveUpload: (imageId) =>
    requestJson('/api/uploads/active', {
      method: 'PUT',
      body: JSON.stringify({ imageId }),
    }),
  deleteUpload: (imageId) => requestJson(`/api/uploads/${encodeURIComponent(imageId)}`, { method: 'DELETE' }),
  previewCaption: (caption) =>
    requestJson('/api/caption/preview', {
      method: 'POST',
      body: JSON.stringify({ caption }),
    }),
  sendNow: (payload) =>
    requestJson('/api/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelSend: () => requestJson('/api/send/cancel', { method: 'POST' }),
  createOneTimeSchedule: (payload) =>
    requestJson('/api/schedules/one-time', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelOneTimeSchedule: (id) =>
    requestJson(`/api/schedules/one-time/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteOneTimeSchedule: (id) =>
    requestJson(`/api/schedules/one-time/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  saveDailySchedule: (payload) =>
    requestJson('/api/schedules/daily', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  runDailyNow: () => requestJson('/api/schedules/daily/run-now', { method: 'POST' }),
  getLogs: (status = 'all') =>
    requestJson(`/api/logs?status=${encodeURIComponent(status)}&limit=200`),
  clearLogs: () => requestJson('/api/logs', { method: 'DELETE' }),
  saveSettings: (payload) =>
    requestJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
};
