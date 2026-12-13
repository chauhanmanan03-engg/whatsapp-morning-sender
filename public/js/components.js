export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function renderUploadsStrip(container, uploads, onSelect, onDelete) {
  if (!uploads?.items?.length) {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  container.classList.remove('hidden');
  container.innerHTML = uploads.items
    .map((item) => {
      const active = item.id === uploads.activeImageId ? 'active' : '';
      return `
        <div class="upload-thumb ${active}" data-id="${escapeHtml(item.id)}" title="${escapeHtml(item.originalName)}">
          <img src="/api/uploads/${encodeURIComponent(item.id)}/file" alt="${escapeHtml(item.originalName)}" />
          <button class="upload-thumb-del" type="button" data-delete-id="${escapeHtml(item.id)}" title="Delete image">&times;</button>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.upload-thumb').forEach((el) => {
    el.addEventListener('click', (e) => {
      const delId = e.target?.dataset?.deleteId;
      if (delId) {
        e.stopPropagation();
        onDelete(delId);
        return;
      }
      onSelect(el.dataset.id);
    });
  });
}

export function renderContactsList(container, items, selectedIds, onToggle) {
  if (!items.length) {
    container.innerHTML = '<div class="muted small" style="padding: 16px;">No matching contacts or groups found.</div>';
    return;
  }

  container.innerHTML = items
    .map((item) => {
      const checked = selectedIds.has(item.id) ? 'checked' : '';
      const typeBadge = item.isGroup
        ? '<span class="badge badge-info">Group</span>'
        : '<span class="badge badge-neutral">Contact</span>';
      const sub = item.isGroup ? 'WhatsApp Group' : item.number || item.pushname || item.id;
      const displayName = item.name || item.id;
      const initials = displayName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() || '')
        .join('') || '?';
      return `
        <label class="contact-row">
          <input type="checkbox" data-contact-id="${escapeHtml(item.id)}" ${checked} />
          <div class="contact-avatar" aria-hidden="true">${escapeHtml(initials)}</div>
          <div class="contact-info">
            <div class="contact-name">${escapeHtml(displayName)}</div>
            <div class="contact-sub">${escapeHtml(sub)}</div>
          </div>
          ${typeBadge}
        </label>
      `;
    })
    .join('');

  container.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', () => {
      onToggle(cb.dataset.contactId, cb.checked);
    });
  });
}

export function renderOneTimeSchedules(container, jobs, onCancel, onDelete) {
  if (!jobs?.length) {
    container.innerHTML = '<p class="muted small">No one-time schedules created yet.</p>';
    return;
  }

  container.innerHTML = jobs
    .slice(0, 10)
    .map((job) => {
      const statusBadgeClass =
        job.status === 'completed'
          ? 'badge-success'
          : job.status === 'failed' || job.status === 'missed'
            ? 'badge-danger'
            : job.status === 'pending'
              ? 'badge-info'
              : 'badge-neutral';
      const count = job.recipientsSnapshot?.length || 0;
      const actionBtn =
        job.status === 'pending'
          ? `<button class="btn btn-secondary btn-sm" data-cancel-id="${escapeHtml(job.id)}" type="button">Cancel</button>`
          : `<button class="btn btn-secondary btn-sm" data-delete-id="${escapeHtml(job.id)}" type="button">Remove</button>`;

      return `
        <div class="schedule-item">
          <div>
            <div><strong>${escapeHtml(formatDateTime(job.runAt))}</strong> &bull; ${escapeHtml(job.imageName)} (${count} recipients)</div>
            <div class="muted small">${escapeHtml(job.error || job.caption || 'No caption')}</div>
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            <span class="badge ${statusBadgeClass}">${escapeHtml(job.status)}</span>
            ${actionBtn}
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-cancel-id]').forEach((btn) => {
    btn.addEventListener('click', () => onCancel(btn.dataset.cancelId));
  });
  container.querySelectorAll('[data-delete-id]').forEach((btn) => {
    btn.addEventListener('click', () => onDelete(btn.dataset.deleteId));
  });
}

export function renderLogsTable(tbody, entries) {
  if (!entries?.length) {
    tbody.innerHTML =
      '<tr><td colspan="4" class="muted" style="text-align:center; padding:18px;">No delivery logs recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = entries
    .map((entry) => {
      const badgeClass = entry.status === 'Sent' ? 'badge-success' : 'badge-danger';
      const detailText =
        entry.status === 'Sent'
          ? `${entry.imageName}${entry.attempts > 1 ? ` (attempt ${entry.attempts})` : ''}`
          : entry.error || 'Delivery failed';
      return `
        <tr>
          <td class="small">${escapeHtml(formatDateTime(entry.timestamp))}</td>
          <td>
            <div><strong>${escapeHtml(entry.recipientName)}</strong></div>
            <div class="muted small">${entry.isGroup ? 'Group' : 'Contact'} &bull; ${escapeHtml(entry.triggerType)}</div>
          </td>
          <td><span class="badge ${badgeClass}">${escapeHtml(entry.status)}</span></td>
          <td class="small">${escapeHtml(detailText)}</td>
        </tr>
      `;
    })
    .join('');
}
