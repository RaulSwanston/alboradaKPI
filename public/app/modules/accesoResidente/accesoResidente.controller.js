import { t, getCurrentLang } from '../../core/i18n.js';
import { injectIcons } from '../../utils/icons.js';
import { d1AccessVisits, d1CreateAccessVisit, d1AccessFrequentVisitors, d1SaveAccessFrequentVisitor, d1DeleteAccessFrequentVisitor, d1CancelAccessVisit, d1RenewAccessVisit, d1DeleteAccessVisit } from '../../core/api.js';

const QR_LIB_URL = '/src/libs/qrcode/qrcode.min.js';
let qrLibPromise = null;

function loadQrLib() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  if (!qrLibPromise) {
    qrLibPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = QR_LIB_URL;
      script.async = true;
      script.onload = () => resolve(window.qrcode);
      script.onerror = () => {
        qrLibPromise = null;
        reject(new Error('No se pudo cargar la librería QR'));
      };
      document.head.appendChild(script);
    });
  }
  return qrLibPromise;
}

/**
 * Dibuja el QR en el canvas sin depender del tamaño de la vista.
 * qrcode-generator devuelve una matriz de módulos; la pintamos con un
 * margen de 4 módulos para que sea legible por cualquier lector.
 */
function drawQrOnCanvas(canvas, qr, targetSize = 240) {
  const count = qr.getModuleCount();
  const margin = 4;
  const total = count + margin * 2;
  const cell = Math.max(1, Math.floor(targetSize / total));
  const size = cell * total;

  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas no disponible');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000000';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) {
        ctx.fillRect((col + margin) * cell, (row + margin) * cell, cell, cell);
      }
    }
  }
}

export default async function accesoResidenteController(contexto) {
  const user = contexto?.data?.user;
  if (!user) return;

  const root = document.querySelector('.acceso-residente-wrapper');
  if (!root) return;
  await injectIcons(root);

  const ac = new AbortController();
  const { signal } = ac;

  const formEl = document.getElementById('acceso-pass-form');
  const listEl = document.getElementById('acceso-list');
  const emptyEl = document.getElementById('acceso-empty');
  const createdEl = document.getElementById('acceso-created');
  const createdVisitorEl = document.getElementById('acceso-created-visitor');
  const createdCountdownEl = document.getElementById('acceso-created-countdown');
  const createdExpiredEl = document.getElementById('acceso-created-expired');
  const qrCanvas = document.getElementById('acceso-qr-canvas');
  const qrFallbackEl = document.getElementById('acceso-qr-fallback');
  const errorEl = document.getElementById('acceso-form-error');
  const submitBtn = document.getElementById('acceso-submit');
  const unitField = document.getElementById('acceso-unit-field');
  const unitSelect = document.getElementById('acceso-unit');
  const frequentSelect = document.getElementById('acceso-frequent');
  const removeFrequentBtn = document.getElementById('acceso-remove-frequent');
  const copyBtn = document.getElementById('acceso-copy-code');
  const shareBtn = document.getElementById('acceso-share');
  const listTitleEl = document.getElementById('acceso-list-title');
  const listToolbar = document.getElementById('acceso-list-toolbar');
  const filterAllBtn = document.getElementById('acceso-filter-all');
  const filterMineBtn = document.getElementById('acceso-filter-mine');

  const permissions = contexto?.data?.permissions || {};
  const role = permissions.role;
  const isStaff = permissions.isAdmin === true
    || role === 'owner'
    || role === 'admin'
    || role === 'security';

  const field = (name) => formEl?.querySelector(`[name="${name}"]`);

  /**
   * Mosaic no procesa directivas i18n dentro de atributos (el DOMParser
   * escapa `<`/`>` y el comentario deja de coincidir). Por eso los
   * placeholder/aria-label se traducen aquí, por id, con `t()`.
   */
  const setI18nAttr = (id, attr, key) => {
    const el = document.getElementById(id);
    if (el) el.setAttribute(attr, t(key));
  };

  setI18nAttr('acceso-back', 'aria-label', 'acceso.back');
  setI18nAttr('acceso-visitor-name', 'placeholder', 'acceso.resident.visitorPlaceholder');
  setI18nAttr('acceso-purpose', 'placeholder', 'acceso.resident.purposePlaceholder');
  setI18nAttr('acceso-qr-canvas', 'aria-label', 'acceso.resident.createdTitle');
  setI18nAttr('acceso-list-toolbar', 'aria-label', 'acceso.resident.filterLabel');

  // El staff (admin/owner) ve todos los pases del condominio; el residente
  // solo los suyos. El título y el filtro reflejan ese alcance.
  if (listTitleEl) {
    listTitleEl.textContent = t(isStaff ? 'acceso.resident.allPasses' : 'acceso.resident.myPasses');
  }
  if (listToolbar) listToolbar.classList.toggle('hidden', !isStaff);

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));

  const formatDateTime = (ms) => {
    const date = new Date(Number(ms));
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString(getCurrentLang() || 'es', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  };

  // Cuenta regresiva compacta: "5 h 23 min 07 s", "23 min 10 s", "10 s".
  const formatCountdown = (ms) => {
    const total = Math.max(0, Math.floor(Number(ms) / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = String(total % 60).padStart(2, '0');
    if (hours > 0) return `${hours} h ${String(minutes).padStart(2, '0')} min ${seconds} s`;
    if (minutes > 0) return `${minutes} min ${seconds} s`;
    return `${Number(seconds)} s`;
  };

  const effectiveStatus = (visit) => {
    if (visit.status === 'pending' && !visit.neverExpires && Number(visit.expiresAt) <= Date.now()) {
      return 'expired';
    }
    return visit.status;
  };

  const statusLabel = (status) => {
    const key = {
      pending: 'statusPending',
      used: 'statusUsed',
      expired: 'statusExpired',
      cancelled: 'statusCancelled'
    }[status] || 'statusPending';
    return t(`acceso.resident.${key}`);
  };

  const showFormError = (message) => {
    if (!errorEl) return;
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
  };

  const clearFormError = () => {
    if (!errorEl) return;
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  };

  /* --- Unidades del residente (solo las suyas) --- */
  const propertyIds = contexto?.data?.userProfile?.propertyIds || [];
  const activePropertyId = contexto?.data?.activePropertyId;
  const activePropertyName = contexto?.data?.property?.name || null;
  let defaultUnitId = null;

  if (propertyIds.length === 0) {
    unitField?.classList.add('hidden');
  } else if (unitSelect) {
    unitSelect.innerHTML = propertyIds.map((id) => {
      const label = id === activePropertyId && activePropertyName ? activePropertyName : id;
      return `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`;
    }).join('');
    defaultUnitId = propertyIds.includes(activePropertyId) ? activePropertyId : propertyIds[0];
    unitSelect.value = defaultUnitId;
  }

  let visits = [];
  let frequent = [];
  let currentCreated = null;
  let onlyMine = false;

  const renderFrequent = () => {
    if (!frequentSelect) return;
    frequentSelect.innerHTML = `<option value="">${escapeHtml(t('acceso.resident.choose'))}</option>` +
      frequent.map((visitor) => {
        const label = visitor.purpose
          ? `${visitor.visitorName} · ${visitor.purpose}`
          : visitor.visitorName;
        return `<option value="${escapeHtml(visitor.id)}">${escapeHtml(label)}</option>`;
      }).join('');
    removeFrequentBtn?.classList.add('hidden');
  };

  const renderList = () => {
    if (!listEl) return;

    if (visits.length === 0) {
      const placeholder = emptyEl?.querySelector('.acceso-placeholder');
      if (placeholder) {
        placeholder.textContent = t(isStaff && !onlyMine
          ? 'acceso.resident.emptyAll'
          : 'acceso.resident.empty');
      }
      listEl.innerHTML = '';
      listEl.classList.add('hidden');
      emptyEl?.classList.remove('hidden');
      return;
    }

    emptyEl?.classList.add('hidden');
    listEl.classList.remove('hidden');

    listEl.innerHTML = visits.map((visit) => {
      const status = effectiveStatus(visit);
      const canViewQr = status === 'pending' && !!visit.qrPayload;
      const canCancel = status === 'pending';
      const canRenew = status === 'used' || status === 'expired' || status === 'cancelled';

      const meta = [];
      if (isStaff && visit.residentName) {
        meta.push(`<div><dt>${escapeHtml(t('acceso.resident.resident'))}</dt><dd>${escapeHtml(visit.residentName)}</dd></div>`);
      }
      if (visit.unitId) {
        meta.push(`<div><dt>${escapeHtml(t('acceso.resident.unit'))}</dt><dd>${escapeHtml(visit.unitId)}</dd></div>`);
      }
      if (visit.neverExpires) {
        meta.push(`<div><dt>${escapeHtml(t('acceso.resident.expires'))}</dt><dd>${escapeHtml(t('acceso.resident.neverExpires'))}</dd></div>`);
      } else if (status === 'pending') {
        meta.push(`<div><dt>${escapeHtml(t('acceso.resident.expires'))}</dt><dd><span class="acceso-countdown" data-countdown-until="${Number(visit.expiresAt)}">${escapeHtml(formatCountdown(Number(visit.expiresAt) - Date.now()))}</span></dd></div>`);
      } else {
        meta.push(`<div><dt>${escapeHtml(t('acceso.resident.expires'))}</dt><dd>${escapeHtml(formatDateTime(visit.expiresAt))}</dd></div>`);
      }
      if (Number(visit.visitorCount) > 1) {
        meta.push(`<div><dt>${escapeHtml(t('acceso.resident.count'))}</dt><dd>${Number(visit.visitorCount)}</dd></div>`);
      }
      if (visit.vehiclePlate) {
        meta.push(`<div><dt>${escapeHtml(t('acceso.resident.plate'))}</dt><dd>${escapeHtml(visit.vehiclePlate)}</dd></div>`);
      }

      return `
        <article class="acceso-pass" data-id="${escapeHtml(visit.id)}">
          <div class="acceso-pass-top">
            <div>
              <h3 class="acceso-pass-name">${escapeHtml(visit.visitorName)}</h3>
              <p class="acceso-pass-purpose">${escapeHtml(visit.purpose)}</p>
            </div>
            <span class="acceso-status acceso-status-${escapeHtml(status)}">${escapeHtml(statusLabel(status))}</span>
          </div>
          <dl class="acceso-pass-meta">${meta.join('')}</dl>
          <div class="acceso-pass-actions">
            ${canViewQr ? `<button type="button" class="acceso-btn acceso-btn-ghost" data-action="qr" data-id="${escapeHtml(visit.id)}">${escapeHtml(t('acceso.resident.viewQr'))}</button>` : ''}
            ${canCancel ? `<button type="button" class="acceso-btn acceso-btn-danger" data-action="cancel" data-id="${escapeHtml(visit.id)}">${escapeHtml(t('acceso.resident.cancelPass'))}</button>` : ''}
            ${canRenew ? `<button type="button" class="acceso-btn acceso-btn-primary" data-action="renew" data-id="${escapeHtml(visit.id)}">${escapeHtml(t('acceso.resident.renew'))}</button>` : ''}
            <button type="button" class="acceso-btn acceso-btn-ghost acceso-btn-eliminar" data-action="delete" data-id="${escapeHtml(visit.id)}" title="${escapeHtml(t('acceso.resident.deletePass'))}">
              <span class="acceso-btn-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg></span>
              <span>${escapeHtml(t('acceso.resident.deletePass'))}</span>
            </button>
          </div>
        </article>
      `;
    }).join('');

    injectIcons(listEl);
  };

  const renderQr = async (payload) => {
    if (!qrCanvas) return false;
    try {
      const qrcode = await loadQrLib();
      const qr = qrcode(0, 'M');
      qr.addData(payload);
      qr.make();
      drawQrOnCanvas(qrCanvas, qr, 240);
      return true;
    } catch (error) {
      console.error('[acceso] No se pudo generar el QR:', error);
      return false;
    }
  };

  const markCreatedExpired = () => {
    if (!createdEl || createdEl.classList.contains('is-expired')) return;
    createdEl.classList.add('is-expired');
    if (createdCountdownEl) createdCountdownEl.textContent = t('acceso.resident.expiredNow');
    createdExpiredEl?.classList.remove('hidden');
  };

  const showCreated = async (visit) => {
    if (!visit) return;
    currentCreated = visit;
    createdEl?.classList.remove('hidden', 'is-expired');
    formEl?.classList.add('hidden');
    createdExpiredEl?.classList.add('hidden');
    if (createdVisitorEl) {
      createdVisitorEl.textContent = visit.neverExpires
        ? `${visit.visitorName} · ${t('acceso.resident.neverExpires')}`
        : `${visit.visitorName} · ${formatDateTime(visit.expiresAt)}`;
    }
    if (createdCountdownEl) {
      if (visit.neverExpires) {
        createdCountdownEl.textContent = t('acceso.resident.neverExpires');
        delete createdCountdownEl.dataset.countdownUntil;
      } else {
        createdCountdownEl.textContent = t('acceso.resident.expiresIn', {
          time: formatCountdown(Number(visit.expiresAt) - Date.now())
        });
        createdCountdownEl.dataset.countdownUntil = String(visit.expiresAt);
        if (Number(visit.expiresAt) <= Date.now()) markCreatedExpired();
      }
    }
    if (qrFallbackEl) {
      qrFallbackEl.textContent = '';
      qrFallbackEl.classList.add('hidden');
    }
    const ok = visit.qrPayload ? await renderQr(visit.qrPayload) : false;
    if (!ok && qrFallbackEl) {
      qrFallbackEl.textContent = `${t('acceso.resident.qrUnavailable')} ${visit.qrPayload || ''}`;
      qrFallbackEl.classList.remove('hidden');
    }
    createdEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const resetFormDefaults = () => {
    if (!formEl) return;
    formEl.reset();
    if (unitSelect && defaultUnitId) unitSelect.value = defaultUnitId;
    const expiry = field('expiresInHours');
    if (expiry) expiry.value = '24';
    if (frequentSelect) frequentSelect.value = '';
    removeFrequentBtn?.classList.add('hidden');
    clearFormError();
  };

  const buildPayload = () => {
    const visitorName = field('visitorName')?.value.trim() || '';
    const purpose = field('purpose')?.value.trim() || '';

    if (!visitorName) {
      showFormError(t('acceso.resident.visitorRequired'));
      return null;
    }
    if (!purpose) {
      showFormError(t('acceso.resident.purposeRequired'));
      return null;
    }

    const expiryValue = field('expiresInHours')?.value;
    const expiresInHours = expiryValue === '0'
      ? 0
      : ([6, 12, 24].includes(Number(expiryValue)) ? Number(expiryValue) : 24);
    const payload = {
      visitorName,
      purpose,
      visitorCount: Number(field('visitorCount')?.value) || 1,
      expiresInHours
    };

    const optional = {
      unitId: field('unitId')?.value,
      visitorPhone: field('visitorPhone')?.value.trim(),
      visitorIdType: field('visitorIdType')?.value,
      visitorIdNumber: field('visitorIdNumber')?.value.trim(),
      vehiclePlate: field('vehiclePlate')?.value.trim(),
      notes: field('notes')?.value.trim()
    };

    Object.entries(optional).forEach(([key, value]) => {
      if (value) payload[key] = value;
    });

    return payload;
  };

  const saveFrequent = (payload) => {
    d1SaveAccessFrequentVisitor({
      visitorName: payload.visitorName,
      visitorPhone: payload.visitorPhone,
      visitorIdType: payload.visitorIdType,
      visitorIdNumber: payload.visitorIdNumber,
      purpose: payload.purpose,
      vehiclePlate: payload.vehiclePlate,
      visitorCount: payload.visitorCount
    }).catch((error) => {
      console.warn('[acceso] No se pudo guardar el visitante frecuente:', error);
    });
  };

  formEl?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFormError();

    const payload = buildPayload();
    if (!payload) return;

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = t('acceso.resident.creating');
    }

    try {
      const visit = await d1CreateAccessVisit(payload);
      if (!visit) throw new Error(t('acceso.resident.errorCreate'));
      visits.unshift(visit);
      renderList();
      await showCreated(visit);
      saveFrequent(payload);
      resetFormDefaults();
    } catch (error) {
      showFormError(error?.message || t('acceso.resident.errorCreate'));
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = t('acceso.resident.create');
      }
    }
  }, { signal });

  document.getElementById('acceso-new-pass')?.addEventListener('click', () => {
    createdEl?.classList.add('hidden');
    formEl?.classList.remove('hidden');
    clearFormError();
    formEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, { signal });

  document.getElementById('acceso-cancel-form')?.addEventListener('click', () => {
    formEl?.classList.add('hidden');
    clearFormError();
  }, { signal });

  frequentSelect?.addEventListener('change', () => {
    const selected = frequent.find((visitor) => visitor.id === frequentSelect.value);
    if (!selected) {
      removeFrequentBtn?.classList.add('hidden');
      return;
    }

    const values = {
      visitorName: selected.visitorName,
      purpose: selected.purpose,
      visitorPhone: selected.visitorPhone,
      visitorIdType: selected.visitorIdType,
      visitorIdNumber: selected.visitorIdNumber,
      vehiclePlate: selected.vehiclePlate,
      visitorCount: selected.visitorCount || 1
    };

    Object.entries(values).forEach(([name, value]) => {
      const input = field(name);
      if (input) input.value = value ?? '';
    });

    removeFrequentBtn?.classList.remove('hidden');
  }, { signal });

  removeFrequentBtn?.addEventListener('click', async () => {
    const id = frequentSelect?.value;
    if (!id) return;
    removeFrequentBtn.disabled = true;
    try {
      await d1DeleteAccessFrequentVisitor(id);
      frequent = frequent.filter((visitor) => visitor.id !== id);
      renderFrequent();
    } catch (error) {
      showFormError(error?.message || t('acceso.resident.errorLoad'));
    } finally {
      removeFrequentBtn.disabled = false;
    }
  }, { signal });

  listEl?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;

    const action = button.dataset.action;
    const id = button.dataset.id;
    const visit = visits.find((item) => item.id === id);
    if (!visit) return;

    if (action === 'qr') {
      await showCreated(visit);
      return;
    }

    if (action === 'cancel') {
      if (!window.confirm(t('acceso.resident.confirmCancel'))) return;
      button.disabled = true;
      try {
        await d1CancelAccessVisit(id);
        visit.status = 'cancelled';
        visit.cancelledAt = Date.now();
        renderList();
      } catch (error) {
        window.alert(error?.message || t('acceso.resident.errorCancel'));
        button.disabled = false;
      }
      return;
    }

    if (action === 'delete') {
      if (!window.confirm(t('acceso.resident.confirmDelete', { name: visit.visitorName }))) return;
      button.disabled = true;
      try {
        await d1DeleteAccessVisit(id);
        const index = visits.findIndex((item) => item.id === id);
        if (index >= 0) visits.splice(index, 1);
        renderList();
      } catch (error) {
        window.alert(error?.message || t('acceso.resident.errorDelete'));
        button.disabled = false;
      }
      return;
    }

    if (action === 'renew') {
      button.disabled = true;
      try {
        // Sin body: el Worker conserva la duracion original del pase.
        const renewed = await d1RenewAccessVisit(id);
        if (!renewed) throw new Error(t('acceso.resident.errorRenew'));
        visits.unshift(renewed);
        renderList();
        await showCreated(renewed);
      } catch (error) {
        window.alert(error?.message || t('acceso.resident.errorRenew'));
        button.disabled = false;
      }
    }
  }, { signal });

  copyBtn?.addEventListener('click', async () => {
    const payload = currentCreated?.qrPayload;
    if (!payload) return;
    try {
      await navigator.clipboard.writeText(payload);
      copyBtn.textContent = t('acceso.resident.copied');
      setTimeout(() => { copyBtn.textContent = t('acceso.resident.copyCode'); }, 2000);
    } catch {
      window.prompt(t('acceso.resident.copyCode'), payload);
    }
  }, { signal });

  shareBtn?.addEventListener('click', async () => {
    const visit = currentCreated;
    if (!visit?.qrPayload) return;

    const text = `${t('acceso.resident.shareText', { name: visit.visitorName })}\n${visit.qrPayload}`;
    const title = t('acceso.resident.shareTitle');

    const blob = qrCanvas
      ? await new Promise((resolve) => qrCanvas.toBlob(resolve, 'image/png'))
      : null;
    const file = blob
      ? new File([blob], `pase-${visit.id}.png`, { type: 'image/png' })
      : null;

    // 1) Compartir el QR como imagen (móviles y navegadores compatibles).
    if (file && navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ title, text, files: [file] });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }

    // 2) Compartir solo texto si el navegador lo permite.
    if (navigator.share) {
      try {
        await navigator.share({ title, text });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }

    // 3) Fallback de escritorio: descargar la imagen del QR.
    if (file) {
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }

    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  }, { signal });

  // Un solo intervalo para todas las tarjetas visibles y el QR abierto.
  // Cuando un pase pendiente cruza su vencimiento, se marca como vencido y
  // se vuelve a pintar la lista para que aparezca "Renovar".
  let countdownTimer = null;
  const tickCountdown = () => {
    const nowMs = Date.now();
    let changed = false;
    visits.forEach((visit) => {
      if (visit.status === 'pending' && !visit.neverExpires && Number(visit.expiresAt) <= nowMs) {
        visit.status = 'expired';
        changed = true;
      }
    });
    if (changed) renderList();

    listEl?.querySelectorAll('.acceso-countdown[data-countdown-until]').forEach((el) => {
      const until = Number(el.dataset.countdownUntil);
      if (!Number.isFinite(until)) return;
      const remaining = until - nowMs;
      el.textContent = remaining <= 0
        ? t('acceso.resident.expiredNow')
        : formatCountdown(remaining);
    });

    if (createdCountdownEl?.dataset.countdownUntil) {
      const remaining = Number(createdCountdownEl.dataset.countdownUntil) - nowMs;
      if (remaining <= 0) {
        createdCountdownEl.textContent = t('acceso.resident.expiredNow');
        markCreatedExpired();
      } else {
        createdCountdownEl.textContent = t('acceso.resident.expiresIn', {
          time: formatCountdown(remaining)
        });
      }
    }
  };
  countdownTimer = setInterval(tickCountdown, 1000);

  const loadVisits = async () => {
    try {
      visits = await d1AccessVisits({ limit: 100, mine: isStaff && onlyMine });
      renderList();
    } catch (error) {
      if (listEl) {
        listEl.innerHTML = `<p class="acceso-error">${escapeHtml(t('acceso.resident.errorLoad'))}</p>`;
      }
    }
  };

  const setFilter = async (mine) => {
    if (!isStaff || onlyMine === mine) return;
    onlyMine = mine;
    filterAllBtn?.classList.toggle('is-active', !mine);
    filterMineBtn?.classList.toggle('is-active', mine);
    await loadVisits();
  };

  filterAllBtn?.addEventListener('click', () => { setFilter(false); }, { signal });
  filterMineBtn?.addEventListener('click', () => { setFilter(true); }, { signal });

  const [, frequentResult] = await Promise.allSettled([
    loadVisits(),
    d1AccessFrequentVisitors()
  ]);

  if (frequentResult.status === 'fulfilled') {
    frequent = frequentResult.value;
    renderFrequent();
  }

  return () => {
    clearInterval(countdownTimer);
    ac.abort();
  };
}
