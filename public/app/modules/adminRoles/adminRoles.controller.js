import User from '../../models/User.js';
import { isD1 } from '../../core/api.js';
import { t } from '../../core/i18n.js';

/**
 * Asignación del rol de membresía desde la vista de Residentes.
 *
 * Solo se administra el ámbito condominio (`memberships`). Los roles de
 * plataforma y el estado de acceso de la cuenta son globales y viven en
 * Configuración. El guardado es por fila: no depende del botón global de
 * Configuración.
 */

const PAGE_SIZE = 10;

const ROLE_OPTIONS = [
  { id: 'owner', labelKey: 'configManager.roles.membershipOwner' },
  { id: 'admin', labelKey: 'configManager.roles.membershipAdmin' },
  { id: 'resident', labelKey: 'configManager.roles.membershipResident' },
  { id: 'guest', labelKey: 'configManager.roles.membershipGuest' },
  { id: 'security', labelKey: 'configManager.roles.membershipSecurity' }
];

const STATUS_LABELS = {
  active: 'adminRoles.statusActive',
  invited: 'adminRoles.statusInvited',
  suspended: 'adminRoles.statusSuspended'
};

const STATUS_MODIFIERS = {
  active: 'is-active',
  invited: 'is-invited',
  suspended: 'is-suspended'
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

export default async function adminRolesController(contexto) {
  const root = document.querySelector('.admin-roles-module');
  if (!root) return;

  // Defensa en profundidad: la ruta ya exige admin, pero el módulo no debe
  // renderizar controles de administración si el guard no corrió.
  if (contexto?.data?.permissions?.isAdmin !== true) {
    root.classList.add('hidden');
    return;
  }

  const searchInput = document.getElementById('admin-roles-search');
  const filterSelect = document.getElementById('admin-roles-filter');
  const listContainer = document.getElementById('admin-roles-list');
  const pagination = document.getElementById('admin-roles-pagination');
  const feedback = document.getElementById('admin-roles-feedback');

  if (!searchInput || !filterSelect || !listContainer || !pagination) {
    return;
  }

  searchInput.placeholder = t('adminRoles.searchPlaceholder');
  searchInput.setAttribute('aria-label', t('adminRoles.searchPlaceholder'));
  filterSelect.setAttribute('aria-label', t('adminRoles.filterLabel'));

  if (!isD1()) {
    searchInput.disabled = true;
    filterSelect.disabled = true;
    listContainer.innerHTML = `<p class="admin-roles-state">${escapeHtml(t('adminRoles.d1Required'))}</p>`;
    pagination.innerHTML = '';
    return;
  }

  let page = 1;
  const cursors = [null]; // cursors[n] = cursor que abre la página n+1
  let hasMore = false;
  let roleFilter = 'all';
  let searchTerm = '';
  let sequence = 0;
  let debounceTimer = null;
  let feedbackTimer = null;
  // Selección única: se conserva el uid aunque la lista se re-renderice al
  // buscar, filtrar o cambiar de página.
  let selectedUid = null;
  // Personas de la página actual, para abrir el modal de desvinculación con
  // sus unidades sin volver a pedir el directorio.
  let usersByUid = new Map();

  const showFeedback = (message, isError = false) => {
    if (!feedback) return;
    feedback.textContent = message;
    feedback.classList.toggle('is-error', isError);
    feedback.hidden = false;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 4000);
  };

  filterSelect.innerHTML = [
    `<option value="all">${escapeHtml(t('adminRoles.allRoles'))}</option>`,
    ...ROLE_OPTIONS.map((role) => `<option value="membership:${role.id}">${escapeHtml(t(role.labelKey))}</option>`),
    `<option value="membership:none">${escapeHtml(t('configManager.roles.noneMembership'))}</option>`
  ].join('');

  const renderState = (message, isError = false) => {
    listContainer.innerHTML = `<p class="admin-roles-state ${isError ? 'is-error' : ''}">${escapeHtml(message)}</p>`;
  };

  const statusBadge = (status) => {
    const labelKey = STATUS_LABELS[status] ?? 'adminRoles.statusNone';
    const modifier = STATUS_MODIFIERS[status] ?? '';
    return `<span class="admin-roles-status ${modifier}" data-status-badge>${escapeHtml(t(labelKey))}</span>`;
  };

  const renderUsers = (users) => {
    if (!users.length) {
      renderState(t('adminRoles.empty'));
      return;
    }

    const currentUid = contexto?.data?.user?.uid;
    usersByUid = new Map(users.map((user) => [user.id, user]));

    listContainer.innerHTML = users.map((user) => {
      const uid = escapeHtml(user.id);
      const isSelf = user.id === currentUid;
      const status = user.membershipStatus || 'none';
      const units = Array.isArray(user.units)
        ? user.units
        : (user.propertyIds ?? []).map((id) => ({ id, name: `Unidad ${id}` }));
      const unitsLine = units.length
        ? `<span class="admin-roles-units">${units.map((unit) => escapeHtml(unit.name || `Unidad ${unit.id}`)).join(' · ')}</span>`
        : '';
      const canUnlink = !isSelf && (status !== 'none' || units.length > 0);
      const unlinkButton = canUnlink
        ? `<button type="button" class="admin-roles-unlink" data-unlink>${escapeHtml(t('adminRoles.unlink'))}</button>`
        : '';
      // Un membership `invited` todavía no tiene rol asignado: elegir uno lo activa.
      const savedRole = ['active', 'suspended'].includes(status) ? (user.membershipRole || '') : '';
      const placeholder = savedRole
        ? ''
        : `<option value="" disabled selected>${escapeHtml(t('adminRoles.rolePlaceholder'))}</option>`;
      const options = ROLE_OPTIONS.map((role) => `
        <option value="${role.id}" ${savedRole === role.id ? 'selected' : ''}>${escapeHtml(t(role.labelKey))}</option>
      `).join('');
      const photoUrl = escapeHtml(user.photoUrl || user.photoURL || '/src/img/person.svg');

      return `
        <div class="admin-roles-card" data-uid="${uid}" data-status="${escapeHtml(status)}" data-saved-role="${escapeHtml(savedRole)}">
          <div class="admin-roles-person">
            <img src="${photoUrl}" class="admin-roles-avatar" alt="">
            <div class="admin-roles-info">
              <span class="admin-roles-name">${escapeHtml(user.displayName || t('configManager.roles.noName'))}</span>
              <span class="admin-roles-email">${escapeHtml(user.email || '')}</span>
              ${unitsLine}
              <div class="admin-roles-meta">
                ${statusBadge(status)}
                ${unlinkButton}
              </div>
            </div>
          </div>
          <div class="admin-roles-control">
            <label class="admin-roles-field">
              <span>${escapeHtml(t('adminRoles.roleLabel'))}</span>
              <select class="admin-roles-role-select" data-role-select ${isSelf ? 'disabled' : ''}>
                ${placeholder}${options}
              </select>
            </label>
            <button type="button" class="admin-roles-save" data-save disabled>${escapeHtml(t('adminRoles.save'))}</button>
          </div>
          ${isSelf ? `<span class="admin-roles-note">${escapeHtml(t('adminRoles.selfRoleRestriction'))}</span>` : ''}
        </div>
      `;
    }).join('');

    // Restaura la selección si la tarjeta seleccionada está en esta página.
    if (selectedUid) {
      const selectedCard = listContainer.querySelector(`.admin-roles-card[data-uid="${CSS.escape(selectedUid)}"]`);
      if (selectedCard) selectedCard.classList.add('is-selected');
    }
  };

  const renderPagination = () => {
    // Páginas alcanzables: la actual, la siguiente si hay más datos, y las ya
    // visitadas (sus cursores siguen en `cursors`).
    const maxReachable = hasMore ? Math.max(page + 1, cursors.length) : page;
    if (maxReachable <= 1) {
      pagination.innerHTML = '';
      return;
    }

    const arrow = (target, disabled, direction) => `
      <button class="pg-btn ${disabled ? 'disabled' : ''}" data-page="${target}" ${disabled ? 'disabled' : ''} aria-label="${direction === 'prev' ? 'Anterior' : 'Siguiente'}">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="${direction === 'prev' ? '15 18 9 12 15 6' : '9 18 15 12 9 6'}"></polyline></svg>
      </button>
    `;

    let html = arrow(page - 1, page === 1, 'prev');
    html += `<button class="pg-btn ${page === 1 ? 'active' : ''}" data-page="1">1</button>`;

    if (page > 3) html += '<span class="pg-ellipsis">...</span>';

    for (let i = Math.max(2, page - 1); i <= Math.min(maxReachable - 1, page + 1); i++) {
      html += `<button class="pg-btn ${page === i ? 'active' : ''}" data-page="${i}">${i}</button>`;
    }

    if (page < maxReachable - 2) html += '<span class="pg-ellipsis">...</span>';

    if (maxReachable > 1) {
      html += `<button class="pg-btn ${page === maxReachable ? 'active' : ''}" data-page="${maxReachable}">${maxReachable}</button>`;
    }

    html += arrow(page + 1, !hasMore, 'next');
    pagination.innerHTML = html;
  };

  const load = async (targetPage = 1) => {
    const currentSequence = ++sequence;
    const cursor = cursors[targetPage - 1] ?? null;

    renderState(t('adminRoles.loading'));
    pagination.innerHTML = '';

    try {
      const [scope, role] = roleFilter === 'all' ? ['membership', 'all'] : roleFilter.split(':', 2);
      const result = await User.queryUsers({
        role,
        roleScope: scope,
        searchTerm,
        pageSize: PAGE_SIZE,
        lastDoc: cursor
      });

      if (currentSequence !== sequence) return;

      page = targetPage;
      const nextCursor = result.nextCursor ?? null;
      hasMore = Boolean(result.hasMore && nextCursor);
      if (hasMore) cursors[page] = nextCursor;
      else cursors.length = page;

      renderUsers(result.users);
      renderPagination();
    } catch (error) {
      if (currentSequence !== sequence) return;
      console.error('[adminRoles] Error cargando el directorio:', error);
      renderState(t('adminRoles.loadError'), true);
      pagination.innerHTML = '';
    }
  };

  // --- Eventos de la lista (delegación) ---

  // Selección única de tarjeta: el borde verde se mantiene hasta seleccionar
  // otra o volver a pulsar la misma. El select, el botón Guardar y su etiqueta
  // no seleccionan.
  listContainer.addEventListener('click', (event) => {
    const card = event.target.closest('.admin-roles-card');
    if (!card) return;
    if (event.target.closest('select, button, input, label, a')) return;

    const wasSelected = card.classList.contains('is-selected');
    selectedUid = wasSelected ? null : card.dataset.uid;
    listContainer.querySelectorAll('.admin-roles-card.is-selected')
      .forEach((el) => el.classList.remove('is-selected'));
    if (selectedUid) card.classList.add('is-selected');
  });

  listContainer.addEventListener('change', (event) => {
    const select = event.target.closest('[data-role-select]');
    if (!select) return;
    const card = select.closest('.admin-roles-card');
    const saveButton = card?.querySelector('[data-save]');
    if (!saveButton) return;

    const savedRole = card.dataset.savedRole || '';
    saveButton.disabled = !select.value || select.value === savedRole;
    saveButton.classList.remove('is-saved');
    saveButton.textContent = t('adminRoles.save');
  });

  listContainer.addEventListener('click', async (event) => {
    const saveButton = event.target.closest('[data-save]');
    if (!saveButton) return;

    const card = saveButton.closest('.admin-roles-card');
    const select = card?.querySelector('[data-role-select]');
    const uid = card?.dataset.uid;
    if (!card || !select || !uid) return;

    const role = select.value;
    if (!role || role === card.dataset.savedRole) return;

    const originalLabel = saveButton.textContent;
    saveButton.disabled = true;
    select.disabled = true;
    saveButton.textContent = t('adminRoles.saving');

    try {
      await User.updateMembershipRole(uid, role);

      // El Worker conserva `suspended`; en cualquier otro caso el rol activa
      // la membresía (incluido `invited`).
      const nextStatus = card.dataset.status === 'suspended' ? 'suspended' : 'active';
      card.dataset.savedRole = role;
      card.dataset.status = nextStatus;

      const badge = card.querySelector('[data-status-badge]');
      if (badge) badge.outerHTML = statusBadge(nextStatus);

      saveButton.classList.add('is-saved');
      saveButton.textContent = t('adminRoles.saved');
      setTimeout(() => {
        saveButton.classList.remove('is-saved');
        saveButton.textContent = t('adminRoles.save');
      }, 2000);
    } catch (error) {
      console.error('[adminRoles] Error guardando el rol:', error);
      alert(error?.status === 404 ? t('adminRoles.noMembership') : (error?.message || t('adminRoles.saveError')));
      select.value = card.dataset.savedRole || '';
      saveButton.textContent = originalLabel;
      saveButton.disabled = true;
    } finally {
      select.disabled = false;
    }
  });

  listContainer.addEventListener('click', (event) => {
    const unlinkButton = event.target.closest('[data-unlink]');
    if (!unlinkButton) return;
    const card = unlinkButton.closest('.admin-roles-card');
    const user = card ? usersByUid.get(card.dataset.uid) : null;
    if (user) openUnlinkModal(user);
  });

  // --- Desvinculación (modal con selector de unidad) ---

  const unlinkOverlay = document.getElementById('unlink-modal-overlay');
  const unlinkTitle = document.getElementById('unlink-modal-title');
  const unlinkSubtitle = document.getElementById('unlink-modal-subtitle');
  const unlinkList = document.getElementById('unlink-modal-list');
  const unlinkWarning = document.getElementById('unlink-modal-warning');
  const unlinkConfirm = document.getElementById('unlink-modal-confirm');
  const unlinkCancel = document.getElementById('unlink-modal-cancel');
  const unlinkClose = document.getElementById('unlink-modal-close');
  let unlinkTarget = null;

  const closeUnlinkModal = () => {
    if (!unlinkOverlay) return;
    unlinkOverlay.hidden = true;
    document.body.classList.remove('modal-open');
    unlinkTarget = null;
  };

  const openUnlinkModal = (user) => {
    if (!unlinkOverlay || !user) return;
    unlinkTarget = user;
    const units = Array.isArray(user.units)
      ? user.units
      : (user.propertyIds ?? []).map((id) => ({ id, name: `Unidad ${id}` }));
    const person = user.displayName || user.email || t('configManager.roles.noName');

    unlinkTitle.textContent = t('adminRoles.unlinkTitle');
    unlinkSubtitle.textContent = t('adminRoles.unlinkSubtitle', { name: person });
    unlinkList.innerHTML = units.length
      ? units.map((unit) => `
          <label class="unlink-modal-item">
            <input type="radio" name="unlink-target" value="${escapeHtml(unit.id)}">
            <span class="unlink-modal-item-name">${escapeHtml(unit.name || `Unidad ${unit.id}`)}</span>
            <span class="unlink-modal-item-arrow" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </span>
          </label>
        `).join('')
      : `<p class="unlink-modal-empty">${escapeHtml(t('adminRoles.unlinkNoUnits'))}</p>`;

    unlinkWarning.hidden = true;
    unlinkWarning.textContent = '';
    if (user.membershipRole === 'owner' || user.membershipRole === 'admin') {
      unlinkWarning.textContent = t('adminRoles.unlinkAdminWarning');
      unlinkWarning.hidden = false;
    }

    const allRadio = unlinkOverlay.querySelector('input[value="__all__"]');
    if (allRadio) allRadio.checked = false;
    unlinkConfirm.disabled = true;
    unlinkConfirm.textContent = t('adminRoles.unlinkConfirm');

    unlinkOverlay.hidden = false;
    document.body.classList.add('modal-open');
  };

  const updateUnlinkButton = () => {
    const checked = unlinkOverlay?.querySelector('input[name="unlink-target"]:checked');
    if (!unlinkConfirm) return;
    unlinkConfirm.disabled = !checked;
    unlinkConfirm.textContent = t(
      checked?.value === '__all__' ? 'adminRoles.unlinkAllConfirm' : 'adminRoles.unlinkConfirm'
    );
  };

  unlinkOverlay?.addEventListener('change', (event) => {
    if (event.target.closest('input[name="unlink-target"]')) updateUnlinkButton();
  });
  unlinkClose?.addEventListener('click', closeUnlinkModal);
  unlinkCancel?.addEventListener('click', closeUnlinkModal);
  unlinkOverlay?.addEventListener('click', (event) => {
    if (event.target === unlinkOverlay) closeUnlinkModal();
  });
  const onEscape = (event) => {
    if (event.key === 'Escape' && unlinkOverlay && !unlinkOverlay.hidden) closeUnlinkModal();
  };
  document.addEventListener('keydown', onEscape);

  unlinkConfirm?.addEventListener('click', async () => {
    if (!unlinkTarget) return;
    const checked = unlinkOverlay?.querySelector('input[name="unlink-target"]:checked');
    if (!checked) return;

    const target = unlinkTarget;
    const isAll = checked.value === '__all__';
    const originalLabel = unlinkConfirm.textContent;

    unlinkConfirm.disabled = true;
    unlinkCancel.disabled = true;
    unlinkConfirm.textContent = t('adminRoles.unlinking');

    try {
      if (isAll) await User.unlinkMembership(target.id);
      else await User.unlinkUnit(target.id, checked.value);

      closeUnlinkModal();
      showFeedback(t(
        isAll ? 'adminRoles.unlinkAllDone' : 'adminRoles.unlinkDone',
        { name: target.displayName || target.email || '' }
      ));
      await load(page);
    } catch (error) {
      console.error('[adminRoles] Error al desvincular:', error);
      alert(
        error?.code === 'LAST_PROPERTY_ADMIN'
          ? t('adminRoles.lastAdminError')
          : (error?.message || t('adminRoles.unlinkError'))
      );
      unlinkConfirm.textContent = originalLabel;
      unlinkConfirm.disabled = false;
    } finally {
      unlinkCancel.disabled = false;
    }
  });

  // --- Búsqueda, filtro y paginación ---

  searchInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    sequence++; // invalida una consulta en vuelo antes del debounce
    debounceTimer = setTimeout(() => {
      searchTerm = searchInput.value.trim().toLowerCase();
      cursors.length = 1;
      load(1);
    }, 400);
  });

  filterSelect.addEventListener('change', () => {
    roleFilter = filterSelect.value;
    cursors.length = 1;
    load(1);
  });

  // Paginación numerada (mismo comportamiento que Transacciones/Configuración).
  pagination.addEventListener('click', (event) => {
    const btn = event.target.closest('.pg-btn');
    if (!btn || btn.disabled || btn.classList.contains('disabled')) return;

    const target = Number.parseInt(btn.dataset.page, 10);
    if (Number.isInteger(target) && target >= 1 && target !== page) load(target);
  });

  await load(1);

  return () => {
    clearTimeout(debounceTimer);
    clearTimeout(feedbackTimer);
    document.removeEventListener('keydown', onEscape);
  };
}
