import Property from '../../models/Property.js';
import MembershipRequest from '../../models/MembershipRequest.js';
import Membership from '../../models/Membership.js';

/**
 * Controlador para el módulo de Solicitud de Residencia.
 * Gestiona el buscador de propiedades y el envío de múltiples peticiones.
 */
export default async function residencyRequestController(contexto) {
  const user = contexto.data.user;
  const permissions = contexto.data.permissions;

  if (!user) return;

  // --- Referencias al DOM ---
  const residencyCard = document.getElementById('residency-request-card');
  const residencyForm = document.getElementById('residency-form');
  const searchInput = document.getElementById('property-search-input');
  const suggestionsList = document.getElementById('property-suggestions');
  const selectedContainer = document.getElementById('selected-properties-container');
  const selectedList = document.getElementById('selected-properties-list');
  const requestFormContainer = document.getElementById('request-form-container');
  const requestStatusContainer = document.getElementById('request-status-container');
  const requestStatusList = document.getElementById('request-status-list');
  const btnShowSearch = document.getElementById('btn-show-search');
  const currentLinkContainer = document.getElementById('current-link-container');
  const currentLinkList = document.getElementById('current-link-list');

  let selectedProperties = new Map();
  let requestedPropertyIds = new Set();
  let currentUnitIds = new Set();
  let pendingUnlink = null;
  let searchTimer = null;
  let searchSequence = 0;

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);

  const showSearchMessage = (message) => {
    const item = document.createElement('div');
    item.className = 'suggestion-item';
    item.textContent = message;
    suggestionsList.replaceChildren(item);
    suggestionsList.classList.remove('hidden');
  };

  const renderSuggestions = (properties) => {
    const available = properties.filter((property) => {
      if (selectedProperties.has(property.id)) return false;
      return !requestedPropertyIds.has(property.id);
    }).slice(0, 5);

    if (available.length === 0) {
      showSearchMessage('No se encontraron más unidades');
      return;
    }

    const fragment = document.createDocumentFragment();
    available.forEach((property) => {
      const item = document.createElement('div');
      item.className = 'suggestion-item';
      item.dataset.id = String(property.id);
      item.dataset.name = String(property.name ?? property.id);
      item.innerHTML = `
        <div style="display:flex; flex-direction:column">
          <span class="unit-name"></span>
          <span class="unit-street"></span>
        </div>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
      `;
      item.querySelector('.unit-name').textContent = property.name ?? property.id;
      item.querySelector('.unit-street').textContent = property.address?.street || 'Sin dirección';
      fragment.appendChild(item);
    });
    suggestionsList.replaceChildren(fragment);
    suggestionsList.classList.remove('hidden');
  };

  const btnSubmit = document.getElementById('btn-submit-residency');
  if (permissions.isAdmin) {
    btnSubmit.textContent = 'Vincularme';
  }

  // --- Helpers de animación para requestFormContainer ---
  const hideFormContainer = () => {
    requestFormContainer.classList.add('form-exit');
    requestFormContainer.addEventListener('transitionend', () => {
      requestFormContainer.classList.add('hidden');
      requestFormContainer.classList.remove('form-exit');
    }, { once: true });
  };

  const showFormContainer = () => {
    requestFormContainer.classList.remove('hidden');
  };

  // --- Lógica Inicial ---
  residencyCard.classList.remove('hidden');

  /**
   * Vínculo vigente: rol y unidades activas. Un vínculo directo (sin
   * solicitud) también debe poder desvincularse, por eso se pinta aparte de
   * las solicitudes.
   */
  const renderCurrentLinks = async () => {
    if (!currentLinkContainer || !currentLinkList) return;
    try {
      const { units } = await Membership.getMine();
      currentUnitIds = new Set(units.map((unit) => unit.unitId));

      if (units.length === 0) {
        currentLinkContainer.classList.add('hidden');
        currentLinkList.innerHTML = '';
        return;
      }

      currentLinkList.innerHTML = units.map((unit, index) => {
        const name = unit.name || `Unidad ${unit.unitId}`;
        const since = unit.validFrom instanceof Date && !Number.isNaN(unit.validFrom.getTime())
          ? `Desde ${unit.validFrom.toLocaleDateString()}`
          : '';
        return `
          <div class="mc-card" style="animation-delay:${index * 0.06}s">
            <div class="mc-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
            </div>
            <div class="mc-info">
              <span class="mc-title">${escapeHtml(name)}</span>
              <span class="mc-sub"${since ? ` title="${escapeHtml(since)}"` : ''}>${escapeHtml(unit.relationship || 'Residente')}</span>
            </div>
            <button type="button" class="btn-unlink-mc" data-unit-id="${escapeHtml(unit.unitId)}" data-unit-name="${escapeHtml(name)}">Desvincularse</button>
            <div class="mc-actions">
              <span class="mc-badge mc-badge-approved">Vinculado</span>
            </div>
          </div>
        `;
      }).join('');

      currentLinkContainer.classList.remove('hidden');
    } catch (error) {
      console.warn('⚠️ No se pudo cargar el vínculo actual:', error.message);
      currentLinkContainer.classList.add('hidden');
    }
  };

  const checkStatus = async () => {
    // 1. Buscar solicitudes existentes del usuario mediante el modelo
    try {
      const requests = await MembershipRequest.getByUserId(user.uid);
      // Una solicitud aprobada de una unidad todavía vinculada duplicaría la
      // tarjeta de "Vínculo actual": se omite.
      const visibleRequests = requests
        .filter(r => r.visibleToUser !== false)
        .filter(r => !(r.status === 'approved' && currentUnitIds.has(r.requestedPropertyId)));

      // Poblar Set de propiedades con solicitud o vínculo activo
      requestedPropertyIds = new Set([
        ...currentUnitIds,
        ...visibleRequests.map(r => r.requestedPropertyId)
      ]);

      if (visibleRequests.length > 0) {
        const statusMap = {
          'pending': { label: 'Pendiente', class: 'mc-badge-pending' },
          'approved': { label: 'Aprobada', class: 'mc-badge-approved' },
          'rejected': { label: 'Rechazada', class: 'mc-badge-rejected' }
        };

        requestStatusList.innerHTML = `<div class="membership-cards">${
          visibleRequests.map(data => {
            const status = statusMap[data.status] || { label: data.status, class: '' };
            const relLabel = data.relationship || 'Residente';
            const dismissBtn = data.status === 'rejected'
              ? `<button type="button" class="btn-dismiss-mc" data-id="${escapeHtml(data.id)}" data-property-id="${escapeHtml(data.requestedPropertyId)}">Descartar</button>`
              : '';
            const createdAt = data.createdAt?.toDate?.() ?? data.createdAt;
            const dateStr = createdAt instanceof Date ? createdAt.toLocaleDateString() : '';
            return `
              <div class="mc-card" style="animation-delay:${visibleRequests.indexOf(data) * 0.06}s">
                <div class="mc-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
                </div>
                <div class="mc-info">
                  <span class="mc-title">${escapeHtml(data.requestedPropertyName || 'Unidad')}</span>
                  <span class="mc-sub">${escapeHtml(relLabel)} · ${escapeHtml(dateStr)}</span>
                </div>
                <div class="mc-actions">
                  <span class="mc-badge ${escapeHtml(status.class)}">${escapeHtml(status.label)}</span>
                  ${dismissBtn}
                </div>
              </div>
            `;
          }).join('')
        }</div>`;
        
        requestStatusContainer.classList.remove('hidden');
        hideFormContainer();
      }
    } catch (error) {
      console.warn("⚠️ Error al verificar solicitudes previas:", error.message);
    }

  };

  await renderCurrentLinks();
  await checkStatus();

  // --- Gestión de Chips (Manipulación Quirúrgica) ---
  const updateUIState = () => {
    const hasSelection = selectedProperties.size > 0;
    residencyForm.classList.toggle('hidden', !hasSelection);
  };

  const addPropertyChip = (id, name) => {
    if (selectedList.querySelector(`[data-id="${id}"]`)) return;

    const chip = document.createElement('div');
    chip.className = 'property-selection-chip';
    chip.dataset.id = id;
    chip.innerHTML = `
      <div class="chip-content">
        <span class="chip-unit-name">${escapeHtml(name)}</span>
        <select class="relationship-select" data-id="${escapeHtml(id)}">
          <option value="Propietario">Propietario</option>
          <option value="Inquilino">Inquilino</option>
          <option value="Familiar">Familiar</option>
          <option value="Administrador">Admin. Externo</option>
        </select>
      </div>
      <button type="button" class="btn-remove-chip" data-id="${escapeHtml(id)}">×</button>
    `;
    
    // Escuchar cambios en el selector de relación
    const select = chip.querySelector('.relationship-select');
    select.addEventListener('change', (e) => {
      const current = selectedProperties.get(id);
      selectedProperties.set(id, { ...current, relationship: e.target.value });
    });

    selectedList.appendChild(chip);
    updateUIState();
  };

  const removePropertyChip = (id) => {
    const chip = selectedList.querySelector(`[data-id="${id}"]`);
    if (chip) {
      chip.classList.add('fade-out');
      
      chip.addEventListener('transitionend', () => {
        chip.remove();
        selectedProperties.delete(id);
        updateUIState();
      }, { once: true });
    }
  };

  // --- Eventos ---
  
  const handleInput = (e) => {
    const term = e.target.value.trim();
    searchSequence++;
    const currentSequence = searchSequence;
    clearTimeout(searchTimer);

    if (term.length === 0) {
      suggestionsList.classList.add('hidden');
      return;
    }
    if (term.length < 3) {
      showSearchMessage('Escribe al menos 3 caracteres para buscar');
      return;
    }

    showSearchMessage('Buscando unidades...');
    searchTimer = setTimeout(async () => {
      try {
        const properties = await Property.searchForMembership(term);
        if (currentSequence !== searchSequence) return;
        renderSuggestions(properties);
      } catch (error) {
        if (currentSequence !== searchSequence) return;
        console.error('Error al buscar unidades:', error);
        showSearchMessage('No se pudo completar la búsqueda. Intenta de nuevo.');
      }
    }, 250);
  };

  const handleSuggestionClick = (e) => {
    const item = e.target.closest('.suggestion-item');
    if (!item || !item.dataset.id) return;

    const { id, name } = item.dataset;
    searchSequence++;
    clearTimeout(searchTimer);
    selectedProperties.set(id, { name, relationship: 'Propietario' });
    searchInput.value = '';
    suggestionsList.classList.add('hidden');
    addPropertyChip(id, name);
    searchInput.focus();
  };

  const handleChipRemove = (e) => {
    const btn = e.target.closest('.btn-remove-chip');
    if (!btn) return;
    removePropertyChip(btn.dataset.id);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (selectedProperties.size === 0) return;

    const btnSubmit = document.getElementById('btn-submit-residency');
    const originalText = btnSubmit.textContent;
    btnSubmit.disabled = true;
    btnSubmit.textContent = 'Enviando...';

    try {
      if (permissions.isAdmin) {
        await MembershipRequest.linkDirectly(user, selectedProperties);
        alert(`Vinculación directa completada para ${selectedProperties.size} unidad(es).`);
      } else {
        await MembershipRequest.createMany(user, selectedProperties);
        alert(`Se han enviado ${selectedProperties.size} solicitudes correctamente.`);
      }
      
      selectedProperties.clear();
      selectedList.innerHTML = '';
      updateUIState();

      await renderCurrentLinks();
      await checkStatus();
      hideFormContainer();
    } catch (error) {
      console.error("Error al enviar solicitudes:", error);
      alert("Error al procesar las solicitudes.");
    } finally {
      btnSubmit.disabled = false;
      btnSubmit.textContent = originalText;
    }
  };

  // --- Dismiss de solicitudes rechazadas ---
  const handleDismiss = async (e) => {
    const btn = e.target.closest('.btn-dismiss-mc');
    if (!btn) return;

    const requestId = btn.dataset.id;
    const card = btn.closest('.mc-card');

    try {
      await MembershipRequest.dismiss(requestId, user.uid);
      // Remover propiedad del Set para permitir re-solicitud
      const propertyId = btn.dataset.propertyId;
      // No quitar del set una unidad que sigue vinculada: solo deja de contar
      // como solicitud, no como vínculo vigente.
      if (propertyId && !currentUnitIds.has(propertyId)) requestedPropertyIds.delete(propertyId);

      card.style.opacity = '0';
      card.style.transform = 'scale(0.95)';
      card.style.transition = 'all 0.3s ease';
      setTimeout(() => {
        card.remove();
        const cardsContainer = requestStatusList.querySelector('.membership-cards');
        if (!cardsContainer || cardsContainer.children.length === 0) {
          requestStatusContainer.classList.add('hidden');
          showFormContainer();
        }
      }, 300);
    } catch (error) {
      console.error("Error al descartar solicitud:", error);
    }
  };

  // --- Desvinculación (autoservicio) ---
  const unlinkOverlay = document.getElementById('residency-unlink-overlay');
  const unlinkText = document.getElementById('residency-unlink-text');
  const unlinkWarning = document.getElementById('residency-unlink-warning');
  const unlinkConfirm = document.getElementById('residency-unlink-confirm');
  const unlinkCancel = document.getElementById('residency-unlink-cancel');
  const unlinkClose = document.getElementById('residency-unlink-close');

  const closeUnlinkModal = () => {
    if (!unlinkOverlay) return;
    unlinkOverlay.hidden = true;
    document.body.classList.remove('modal-open');
    pendingUnlink = null;
  };

  const openUnlinkModal = (unitId, unitName) => {
    if (!unlinkOverlay) return;
    pendingUnlink = { unitId, unitName };
    unlinkText.textContent = `¿Deseas desvincularte de ${unitName}?`;

    const isLast = currentUnitIds.size <= 1;
    unlinkWarning.textContent = isLast
      ? 'Es tu última unidad vinculada: también perderás la membresía del condominio. Podrás solicitar la vinculación de nuevo cuando quieras.'
      : '';
    unlinkWarning.hidden = !isLast;

    unlinkConfirm.disabled = false;
    unlinkConfirm.textContent = 'Desvincularme';
    unlinkOverlay.hidden = false;
    document.body.classList.add('modal-open');
  };

  const onEscape = (event) => {
    if (event.key === 'Escape' && unlinkOverlay && !unlinkOverlay.hidden) closeUnlinkModal();
  };
  document.addEventListener('keydown', onEscape);

  unlinkClose?.addEventListener('click', closeUnlinkModal);
  unlinkCancel?.addEventListener('click', closeUnlinkModal);
  unlinkOverlay?.addEventListener('click', (event) => {
    if (event.target === unlinkOverlay) closeUnlinkModal();
  });

  unlinkConfirm?.addEventListener('click', async () => {
    if (!pendingUnlink) return;
    const { unitId } = pendingUnlink;
    unlinkConfirm.disabled = true;
    unlinkCancel.disabled = true;
    unlinkConfirm.textContent = 'Desvinculando...';

    try {
      await Membership.unlinkUnit(unitId);
      // Recarga completa: sessionGuard recalcula propertyIds, la unidad activa
      // y isResident (si era la última, cae al perfil).
      window.location.reload();
    } catch (error) {
      console.error('Error al desvincular:', error);
      alert(
        error?.code === 'LAST_PROPERTY_ADMIN'
          ? 'El condominio debe conservar al menos un administrador.'
          : (error?.message || 'No se pudo desvincular.')
      );
      unlinkConfirm.disabled = false;
      unlinkCancel.disabled = false;
      unlinkConfirm.textContent = 'Desvincularme';
    }
  });

  const handleUnlinkClick = (event) => {
    const btn = event.target.closest('.btn-unlink-mc');
    if (!btn) return;
    openUnlinkModal(btn.dataset.unitId, btn.dataset.unitName || 'esta unidad');
  };

  // --- Cancelar búsqueda ---
  const handleCancelSearch = () => {
    searchSequence++;
    clearTimeout(searchTimer);
    selectedProperties.clear();
    selectedList.innerHTML = '';
    searchInput.value = '';
    suggestionsList.classList.add('hidden');
    residencyForm.classList.add('hidden');
    if (requestStatusContainer.classList.contains('hidden')) {
      requestFormContainer.classList.remove('hidden');
    } else {
      hideFormContainer();
    }
  };

  // --- Listeners ---
  searchInput?.addEventListener('input', handleInput);
  suggestionsList?.addEventListener('click', handleSuggestionClick);
  selectedList?.addEventListener('click', handleChipRemove);
  residencyForm?.addEventListener('submit', handleSubmit);
  requestStatusList?.addEventListener('click', handleDismiss);
  currentLinkList?.addEventListener('click', handleUnlinkClick);
  document.getElementById('btn-cancel-search')?.addEventListener('click', handleCancelSearch);
  btnShowSearch?.addEventListener('click', () => {
    showFormContainer();
  });

  // --- Limpieza ---
  return () => {
    searchSequence++;
    clearTimeout(searchTimer);
    searchInput?.removeEventListener('input', handleInput);
    suggestionsList?.removeEventListener('click', handleSuggestionClick);
    selectedList?.removeEventListener('click', handleChipRemove);
    residencyForm?.removeEventListener('submit', handleSubmit);
    requestStatusList?.removeEventListener('click', handleDismiss);
    currentLinkList?.removeEventListener('click', handleUnlinkClick);
    document.removeEventListener('keydown', onEscape);
    document.getElementById('btn-cancel-search')?.removeEventListener('click', handleCancelSearch);
  };
}
