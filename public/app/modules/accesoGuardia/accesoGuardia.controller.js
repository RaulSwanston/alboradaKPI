import { t, getCurrentLang } from '../../core/i18n.js';
import { injectIcons } from '../../utils/icons.js';
import { d1ScanAccessVisit, d1AccessVisits } from '../../core/api.js';

const JSQR_URL = '/src/libs/jsqr/jsQR.min.js';
let jsqrPromise = null;

function loadJsQr() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!jsqrPromise) {
    jsqrPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = JSQR_URL;
      script.async = true;
      script.onload = () => resolve(window.jsQR);
      script.onerror = () => {
        jsqrPromise = null;
        reject(new Error('No se pudo cargar el lector QR'));
      };
      document.head.appendChild(script);
    });
  }
  return jsqrPromise;
}

export default async function accesoGuardiaController(contexto) {
  const user = contexto?.data?.user;
  if (!user) return;

  const root = document.querySelector('.acceso-guardia-wrapper');
  if (!root) return;
  await injectIcons(root);

  const ac = new AbortController();
  const { signal } = ac;

  const scanBtn = document.getElementById('guardia-scan');
  const manualToggle = document.getElementById('guardia-manual-toggle');
  const manualForm = document.getElementById('guardia-manual-form');
  const manualInput = document.getElementById('guardia-manual-input');
  const errorEl = document.getElementById('guardia-error');
  const cameraEl = document.getElementById('guardia-camera');
  const video = document.getElementById('guardia-video');
  const canvas = document.getElementById('guardia-canvas');
  const cameraStatus = document.getElementById('guardia-camera-status');
  const cameraClose = document.getElementById('guardia-camera-close');
  const resultEl = document.getElementById('guardia-result');
  const historyEl = document.getElementById('guardia-history');

  const setI18nAttr = (id, attr, key) => {
    const el = document.getElementById(id);
    if (el) el.setAttribute(attr, t(key));
  };

  setI18nAttr('guardia-manual-input', 'placeholder', 'acceso.guard.manualPlaceholder');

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

  const formatTime = (ms) => {
    const date = new Date(Number(ms));
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleTimeString(getCurrentLang() || 'es', {
      hour: '2-digit', minute: '2-digit'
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

  const statusLabel = (status) => {
    const key = {
      pending: 'statusPending',
      used: 'statusUsed',
      expired: 'statusExpired',
      cancelled: 'statusCancelled'
    }[status] || 'statusPending';
    return t(`acceso.guard.${key}`);
  };

  const idTypeLabel = (type) => {
    const key = {
      cedula: 'acceso.resident.cedula',
      pasaporte: 'acceso.resident.pasaporte',
      otro: 'acceso.resident.otro'
    }[type];
    return key ? t(key) : '';
  };

  const reasonMessage = (reason) => {
    const key = {
      used: 'alreadyUsed',
      cancelled: 'cancelled',
      expired: 'expired'
    }[reason];
    return key ? t(`acceso.guard.${key}`) : '';
  };

  const showError = (message) => {
    if (!errorEl) return;
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
  };

  const clearError = () => {
    if (!errorEl) return;
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  };

  let currentToken = null;
  let currentVisit = null;
  let currentCanEnter = false;
  let currentReason = null;

  let history = [];
  let stream = null;
  let rafId = null;
  let countdownTimer = null;
  let scanning = false;
  let lastFrameAt = 0;

  /* ------------------------------------------------------------------ */
  /* Resultado del pase                                                  */
  /* ------------------------------------------------------------------ */

  const metaRow = (label, value) => (
    `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`
  );

  // Igual que metaRow, pero el valor ya viene como HTML seguro (cuenta regresiva).
  const metaRowHtml = (label, html) => (
    `<div><dt>${escapeHtml(label)}</dt><dd>${html}</dd></div>`
  );

  function stopCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function startCountdown(visit) {
    stopCountdown();
    if (!visit || visit.neverExpires || visit.status !== 'pending') return;
    const until = Number(visit.expiresAt);
    if (!Number.isFinite(until) || until <= Date.now()) return;
    countdownTimer = setInterval(() => {
      const el = resultEl?.querySelector('[data-guardia-countdown]');
      if (!el) {
        stopCountdown();
        return;
      }
      const remaining = until - Date.now();
      if (remaining <= 0) {
        stopCountdown();
        currentCanEnter = false;
        currentReason = 'expired';
        renderResult({
          visit: { ...currentVisit, status: 'expired' },
          canEnter: false,
          reason: 'expired'
        });
        return;
      }
      el.textContent = formatCountdown(remaining);
    }, 1000);
  }

  const renderResult = (result) => {
    if (!resultEl) return;

    const { visit, canEnter = false, reason = null, committed = false } = result || {};

    if (!visit) {
      stopCountdown();
      resultEl.innerHTML = '';
      resultEl.classList.add('hidden');
      return;
    }

    const status = committed ? 'used' : (visit.status || 'pending');
    const bad = !committed && !canEnter;
    const meta = [];

    if (visit.unitId) meta.push(metaRow(t('acceso.guard.unit'), visit.unitId));
    if (visit.residentName) meta.push(metaRow(t('acceso.guard.resident'), visit.residentName));
    if (visit.neverExpires) {
      meta.push(metaRow(t('acceso.guard.validity'), t('acceso.guard.neverExpires')));
    } else if (!committed && status === 'pending' && Number(visit.expiresAt) > Date.now()) {
      meta.push(metaRowHtml(
        t('acceso.guard.validity'),
        `<span class="guardia-countdown" data-guardia-countdown="${Number(visit.expiresAt)}">${escapeHtml(formatCountdown(Number(visit.expiresAt) - Date.now()))}</span>`
      ));
    } else {
      meta.push(metaRow(t('acceso.guard.validity'), formatDateTime(visit.expiresAt)));
    }
    if (Number(visit.visitorCount) > 1) {
      meta.push(metaRow(t('acceso.guard.people'), Number(visit.visitorCount)));
    }
    if (visit.vehiclePlate) meta.push(metaRow(t('acceso.guard.plate'), visit.vehiclePlate));
    if (visit.visitorPhone) meta.push(metaRow(t('acceso.guard.phone'), visit.visitorPhone));
    if (visit.visitorIdNumber) {
      const type = idTypeLabel(visit.visitorIdType);
      meta.push(metaRow(t('acceso.guard.document'), `${type} ${visit.visitorIdNumber}`.trim()));
    }
    if (visit.usedAt) meta.push(metaRow(t('acceso.guard.usedAt'), formatDateTime(visit.usedAt)));
    if (visit.usedByName) meta.push(metaRow(t('acceso.guard.usedBy'), visit.usedByName));

    const note = committed
      ? `<p class="guardia-pass-note guardia-pass-note-ok">${escapeHtml(t('acceso.guard.registeredAt', { time: formatTime(visit.usedAt || Date.now()) }))}</p>`
      : canEnter
        ? `<p class="guardia-pass-note guardia-pass-note-ok">${escapeHtml(t('acceso.guard.passValid'))}</p>`
        : `<p class="guardia-pass-note guardia-pass-note-bad">${escapeHtml(reasonMessage(reason))}</p>`;

    const actions = canEnter && !committed
      ? `<div class="guardia-pass-actions">
           <button type="button" class="acceso-btn acceso-btn-primary" data-action="commit">
             ${escapeHtml(t('acceso.guard.commit'))}
           </button>
         </div>`
      : `<div class="guardia-pass-actions">
           <button type="button" class="acceso-btn acceso-btn-ghost" data-action="again">
             ${escapeHtml(t('acceso.guard.scanAnother'))}
           </button>
         </div>`;

    resultEl.innerHTML = `
      <article class="guardia-pass ${committed ? 'guardia-pass-done' : bad ? 'guardia-pass-bad' : 'guardia-pass-ok'}">
        <div class="guardia-pass-top">
          <div>
            <h2 class="guardia-pass-name">${escapeHtml(visit.visitorName || t('acceso.guard.unknownVisitor'))}</h2>
            <p class="guardia-pass-purpose">${escapeHtml(visit.purpose || '')}</p>
          </div>
          <span class="acceso-status acceso-status-${escapeHtml(status)}">${escapeHtml(statusLabel(status))}</span>
        </div>
        <dl class="guardia-pass-meta">${meta.join('')}</dl>
        ${note}
        ${actions}
      </article>
    `;
    resultEl.classList.remove('hidden');
    resultEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (committed) stopCountdown();
    else startCountdown(visit);
  };

  /* ------------------------------------------------------------------ */
  /* Previsualizar y registrar                                           */
  /* ------------------------------------------------------------------ */

  const refreshPreview = async () => {
    if (!currentToken) return;
    try {
      const response = await d1ScanAccessVisit(currentToken, { preview: true });
      currentVisit = response.visit || currentVisit;
      currentCanEnter = response.canEnter === true;
      currentReason = response.reason || null;
      renderResult({ visit: currentVisit, canEnter: currentCanEnter, reason: currentReason });
    } catch {
      /* Se conserva la tarjeta actual si falla el refresco. */
    }
  };

  const previewToken = async (raw) => {
    const code = String(raw ?? '').trim();
    if (!code) {
      showError(t('acceso.guard.codeRequired'));
      return;
    }

    clearError();
    try {
      const response = await d1ScanAccessVisit(code, { preview: true });
      const visit = response.visit || null;
      if (!visit) {
        showError(t('acceso.guard.notFound'));
        return;
      }
      currentToken = code;
      currentVisit = visit;
      currentCanEnter = response.canEnter === true;
      currentReason = response.reason || null;
      renderResult({ visit, canEnter: currentCanEnter, reason: currentReason });
    } catch (error) {
      currentToken = null;
      currentVisit = null;
      currentCanEnter = false;
      currentReason = null;
      renderResult(null);
      showError(error?.message || t('acceso.guard.previewError'));
    }
  };

  const commitEntry = async () => {
    if (!currentToken) return;

    const button = resultEl?.querySelector('[data-action="commit"]');
    if (button) {
      button.disabled = true;
      button.textContent = t('acceso.guard.committing');
    }

    clearError();
    try {
      const response = await d1ScanAccessVisit(currentToken, { preview: false });
      const visit = response.visit || {
        ...currentVisit,
        status: 'used',
        usedAt: Date.now()
      };
      currentVisit = visit;
      currentCanEnter = false;
      currentReason = 'used';
      renderResult({ visit, canEnter: false, reason: 'used', committed: true });
      await loadHistory();
    } catch (error) {
      showError(error?.message || t('acceso.guard.commitError'));
      await refreshPreview();
    }
  };

  /* ------------------------------------------------------------------ */
  /* Historial del día                                                   */
  /* ------------------------------------------------------------------ */

  const renderHistory = () => {
    if (!historyEl) return;

    if (history.length === 0) {
      historyEl.innerHTML = `<p class="acceso-placeholder">${escapeHtml(t('acceso.guard.todayEmpty'))}</p>`;
      return;
    }

    historyEl.innerHTML = history.map((visit) => {
      const detail = [visit.unitId, visit.purpose].filter(Boolean).join(' · ');
      return `
        <div class="guardia-history-item">
          <div class="guardia-history-main">
            <div class="guardia-history-name">${escapeHtml(visit.visitorName)}</div>
            ${detail ? `<div class="guardia-history-detail">${escapeHtml(detail)}</div>` : ''}
          </div>
          <div class="guardia-history-time">${escapeHtml(formatTime(visit.usedAt))}</div>
        </div>
      `;
    }).join('');
  };

  const loadHistory = async () => {
    if (!historyEl) return;
    try {
      const visits = await d1AccessVisits({ status: 'used', limit: 100 });
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const startMs = start.getTime();
      history = visits
        .filter((visit) => visit.usedAt && Number(visit.usedAt) >= startMs)
        .sort((a, b) => Number(b.usedAt) - Number(a.usedAt));
      renderHistory();
    } catch {
      historyEl.innerHTML = `<p class="acceso-placeholder">${escapeHtml(t('acceso.guard.historyError'))}</p>`;
    }
  };

  /* ------------------------------------------------------------------ */
  /* Cámara + lector QR                                                  */
  /* ------------------------------------------------------------------ */

  const setCameraStatus = (message) => {
    if (cameraStatus) cameraStatus.textContent = message;
  };

  const stopCamera = () => {
    scanning = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    cameraEl?.classList.add('hidden');
    if (scanBtn) scanBtn.disabled = false;
  };

  const scanFrame = (now) => {
    if (!scanning) return;

    // Procesar ~6 fotogramas por segundo es suficiente para un QR en mano.
    if (now - lastFrameAt < 160) {
      rafId = requestAnimationFrame(scanFrame);
      return;
    }
    lastFrameAt = now;

    if (video && canvas && video.readyState >= 2) {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (vw && vh) {
        const scale = Math.min(1, 640 / vw);
        const width = Math.round(vw * scale);
        const height = Math.round(vh * scale);

        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, width, height);
          const image = ctx.getImageData(0, 0, width, height);
          const jsQR = window.jsQR;
          if (jsQR) {
            const code = jsQR(image.data, width, height, { inversionAttempts: 'dontInvert' });
            if (code?.data) {
              stopCamera();
              previewToken(code.data);
              return;
            }
          }
        }
      }
    }

    rafId = requestAnimationFrame(scanFrame);
  };

  const startCamera = async () => {
    clearError();

    if (!navigator.mediaDevices?.getUserMedia) {
      showError(t('acceso.guard.cameraUnsupported'));
      manualForm?.classList.remove('hidden');
      manualInput?.focus();
      return;
    }

    stopCamera();
    cameraEl?.classList.remove('hidden');
    setCameraStatus(t('acceso.guard.cameraStarting'));
    if (scanBtn) scanBtn.disabled = true;

    try {
      const jsQR = await loadJsQr();
      if (!jsQR) throw new Error(t('acceso.guard.cameraUnsupported'));

      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });

      if (!video) throw new Error('Video no disponible');
      video.srcObject = stream;
      await video.play();

      setCameraStatus(t('acceso.guard.cameraScanning'));
      scanning = true;
      lastFrameAt = 0;
      rafId = requestAnimationFrame(scanFrame);
    } catch (error) {
      stopCamera();
      const name = error?.name;
      const message = name === 'NotAllowedError' || name === 'SecurityError'
        ? t('acceso.guard.cameraDenied')
        : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? t('acceso.guard.cameraNotFound')
          : (error?.message || t('acceso.guard.cameraError'));
      showError(message);
      manualForm?.classList.remove('hidden');
      manualInput?.focus();
    }
  };

  /* ------------------------------------------------------------------ */
  /* Eventos                                                             */
  /* ------------------------------------------------------------------ */

  scanBtn?.addEventListener('click', () => {
    startCamera();
  }, { signal });

  cameraClose?.addEventListener('click', () => {
    stopCamera();
  }, { signal });

  manualToggle?.addEventListener('click', () => {
    manualForm?.classList.toggle('hidden');
    if (!manualForm?.classList.contains('hidden')) manualInput?.focus();
  }, { signal });

  manualForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    previewToken(manualInput?.value);
  }, { signal });

  resultEl?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;

    if (button.dataset.action === 'commit') {
      commitEntry();
      return;
    }

    if (button.dataset.action === 'again') {
      renderResult(null);
      currentToken = null;
      currentVisit = null;
      currentCanEnter = false;
      currentReason = null;
      if (manualInput) manualInput.value = '';
      startCamera();
    }
  }, { signal });

  await loadHistory();

  return () => {
    stopCountdown();
    ac.abort();
    stopCamera();
  };
}
