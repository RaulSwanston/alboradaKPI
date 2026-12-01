/**
 * @file configManager.controller.js
 * @description Controlador para la gestión de la configuración dinámica de la app.
 * Maneja la lógica de la matriz de permisos, el ordenamiento de la cascada de módulos
 * y la persistencia híbrida (Local + Firebase).
 */

import { appConfig } from '../../core/appConfig.js';
import { t } from '../../core/i18n.js';
import { isD1 } from '../../core/api.js';
import { uploadFileToR2, buildSystemImageKey, getAuthObjectURL, revokeAuthObjectURLs } from '../../core/r2.js';
import { compressImageFile } from '../../core/imageCompress.js';
import User from '../../models/User.js';
import AppConfig from '../../models/AppConfig.js';
import ExpenseAccount from '../../models/ExpenseAccount.js';

const MEMBERSHIP_ROLE_OPTIONS = [
    { id: 'owner', labelKey: 'configManager.roles.membershipOwner' },
    { id: 'admin', labelKey: 'configManager.roles.membershipAdmin' },
    { id: 'resident', labelKey: 'configManager.roles.membershipResident' },
    { id: 'guest', labelKey: 'configManager.roles.membershipGuest' },
    { id: 'security', labelKey: 'configManager.roles.membershipSecurity' }
];

const PLATFORM_ROLE_OPTIONS = [
    { id: 'support', labelKey: 'configManager.roles.platformSupport' },
    { id: 'admin', labelKey: 'configManager.roles.platformAdmin' }
];

const SYSTEM_ROLE_LABEL_KEYS = {
    admin: 'configManager.roles.roleAdmin',
    resident: 'configManager.roles.roleResident',
    security: 'configManager.roles.roleSecurity',
    guest: 'configManager.roles.roleGuest',
    pending: 'configManager.roles.rolePending',
    support: 'configManager.roles.roleSupport'
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
})[character]);

export default async function configManagerController(contexto) {
    console.log("Iniciando configManager con contexto:", contexto);

    let selectedFile = null; 
    let userPage = 1;
    let userPageCursors = [null]; // userPageCursors[n] = cursor que abre la página n+1
    let hasNextUserPage = false;
    let userQuerySequence = 0;
    const USERS_PER_PAGE = 8;
    let currentRoleFilter = 'all';
    let currentRoleScope = 'effective';
    let currentSearchTerm = '';
    let pendingUserUpdates = {}; // Almacena cambios separados por ámbito para guardado global
    const canManagePlatformRoles = contexto?.data?.userProfile?.platformAdminDenied !== true
        && contexto?.data?.permissions?.isPlatformAdmin === true;

    // --- REFERENCIAS AL DOM ---
    const languageSelect = document.getElementById('config-language');
    const appNameInput = document.getElementById('config-app-name');
    const receiptNextInput = document.getElementById('config-receipt-next');
    const matrixContainer = document.getElementById('roles-matrix-container');
    const accessControlEnforce = document.getElementById('access-control-enforce');
    const viewSelector = document.getElementById('config-view-selector');
    const cascadeList = document.getElementById('draggable-modules-list');
    const saveBtn = document.getElementById('saveConfigGlobal');
    const resetBtn = document.getElementById('resetConfigGlobal');

    // Referencias para Tabs
    const tabBtns = document.querySelectorAll('.tab-btn');
    const tabPanes = document.querySelectorAll('.tab-pane');

    // Referencias para el Logo
    const dropZone = document.getElementById('logo-drop-zone');
    const logoFileInput = document.getElementById('config-logo-file');
    const logoUrlInput = document.getElementById('config-logo-url');
    const logoPreview = document.getElementById('config-logo-preview');
    const btnUploadLogo = document.getElementById('btn-upload-logo');

    // Referencias para la Firma del Administrador
    const signatureDropZone = document.getElementById('signature-drop-zone');
    const signatureFileInput = document.getElementById('config-signature-file');
    const signatureUrlInput = document.getElementById('config-signature-url');
    const signaturePreview = document.getElementById('config-signature-preview');
    const btnUploadSignature = document.getElementById('btn-upload-signature');
    const signatureLinkedAdmin = document.getElementById('signature-linked-admin');

    // Referencias para el Catálogo de Cuentas de Gasto
    const eaForm = document.getElementById('expense-account-form');
    const eaCategory = document.getElementById('ea-category');
    const eaName = document.getElementById('ea-name');
    const eaOrder = document.getElementById('ea-order');
    const eaActive = document.getElementById('ea-active');
    const eaNewBtn = document.getElementById('expense-account-new');
    const eaSaveBtn = document.getElementById('ea-save');
    const eaCancelBtn = document.getElementById('ea-cancel');
    const eaTable = document.getElementById('expense-accounts-table');
    const eaTbody = document.getElementById('expense-accounts-tbody');
    const eaEmpty = document.getElementById('expense-accounts-empty');

    let expenseAccountList = [];
    let eaEditingId = null;
    let dragState = null;
    let selectedSignatureFile = null;

    // --- ESTADO LOCAL DE CONFIGURACIÓN ---
    let localConfig = JSON.parse(JSON.stringify(contexto.data.appConfig || appConfig));
    if (!localConfig.branding) localConfig.branding = JSON.parse(JSON.stringify(appConfig.branding));
    if (!localConfig.systemDefaults) localConfig.systemDefaults = JSON.parse(JSON.stringify(appConfig.systemDefaults));
    if (!localConfig.receipts) localConfig.receipts = { adminSignatureUrl: "", adminSignatureUid: "", adminSignatureEmail: "" };
    if (!localConfig.accessControl || typeof localConfig.accessControl !== 'object') {
        localConfig.accessControl = JSON.parse(JSON.stringify(appConfig.accessControl));
    }
    if (!Array.isArray(localConfig.accessControl.roleList)) {
        localConfig.accessControl.roleList = JSON.parse(JSON.stringify(appConfig.accessControl.roleList));
    }
    // `provider` fue un rol visual heredado que ya no representa una membresía.
    localConfig.accessControl.roleList = localConfig.accessControl.roleList
        .filter(role => !(role?.isSystem && role.id === 'provider'));
    if (!localConfig.accessControl.roles || typeof localConfig.accessControl.roles !== 'object') {
        localConfig.accessControl.roles = JSON.parse(JSON.stringify(appConfig.accessControl.roles));
    }
    delete localConfig.accessControl.roles.provider;
    if (!Array.isArray(localConfig.accessControl.modules) || localConfig.accessControl.modules.length === 0) {
        localConfig.accessControl.modules = JSON.parse(JSON.stringify(appConfig.accessControl.modules));
    }

    // --- LÓGICA DE PESTAÑAS (TABS) ---
    const initTabs = () => {
        tabBtns.forEach(btn => {
            btn.onclick = () => {
                const targetTab = btn.getAttribute('data-tab');
                tabBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                tabPanes.forEach(pane => {
                    pane.classList.toggle('active', pane.id === targetTab);
                });
            };
        });
    };

    // --- LÓGICA DEL LOGO ---
    const updateLogoState = (hasLogo) => {
        if (dropZone) dropZone.classList.toggle('has-logo', !!hasLogo);
    };

    const handleLogoFile = (file) => {
        if (!file.type.startsWith('image/')) {
            alert('Por favor, selecciona un archivo de imagen válido.');
            return;
        }
        selectedFile = file;
        const reader = new FileReader();
        reader.onload = (e) => {
            const base64Image = e.target.result;
            if (logoPreview) {
                logoPreview.src = base64Image;
                updateLogoState(true);
            }
            if (logoUrlInput) logoUrlInput.value = `LOCAL: ${file.name}`;
        };
        reader.readAsDataURL(file);
    };

    const uploadLogoToFirebase = async () => {
        if (!selectedFile) return null;
        try {
            const { blob, ext } = await compressImageFile(selectedFile, { maxDimension: 512, maxBytes: 200 * 1024 });
            const key = buildSystemImageKey('logo', ext);
            return await uploadFileToR2(blob, key);
        } catch (error) {
            console.error("❌ Error al subir logo:", error);
            return null;
        }
    };

    // --- LÓGICA DE LA FIRMA DEL ADMINISTRADOR ---
    const updateSignatureState = (hasSignature) => {
        if (signatureDropZone) signatureDropZone.classList.toggle('has-logo', !!hasSignature);
    };

    const handleSignatureFile = (file) => {
        if (!file.type.startsWith('image/')) {
            alert('Por favor, selecciona un archivo de imagen válido.');
            return;
        }
        selectedSignatureFile = file;
        const reader = new FileReader();
        reader.onload = (e) => {
            const base64Image = e.target.result;
            if (signaturePreview) {
                signaturePreview.src = base64Image;
                updateSignatureState(true);
            }
            if (signatureUrlInput) signatureUrlInput.value = `LOCAL: ${file.name}`;
        };
        reader.readAsDataURL(file);
    };

    const uploadSignatureToR2 = async () => {
        if (!selectedSignatureFile) return null;
        try {
            const { blob, ext } = await compressImageFile(selectedSignatureFile, { maxDimension: 800, maxBytes: 300 * 1024 });
            const key = buildSystemImageKey('admin_signature', ext);
            return await uploadFileToR2(blob, key);
        } catch (error) {
            console.error("❌ Error al subir firma:", error);
            return null;
        }
    };

    const initSignatureEvents = () => {
        if (!signatureDropZone || !signatureFileInput || !btnUploadSignature) return;
        btnUploadSignature.onclick = () => signatureFileInput.click();
        if (signaturePreview) signaturePreview.parentElement.onclick = () => signatureFileInput.click();
        signatureFileInput.onchange = (e) => { if (e.target.files.length > 0) handleSignatureFile(e.target.files[0]); };
        signatureDropZone.addEventListener('dragover', (e) => { e.preventDefault(); signatureDropZone.classList.add('drag-over'); });
        signatureDropZone.addEventListener('dragleave', () => signatureDropZone.classList.remove('drag-over'));
        signatureDropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            signatureDropZone.classList.remove('drag-over');
            if (e.dataTransfer.files.length > 0) handleSignatureFile(e.dataTransfer.files[0]);
        });
        if (signatureUrlInput) {
            signatureUrlInput.onchange = (e) => {
                if (e.target.value && !e.target.value.startsWith('LOCAL:')) {
                    signaturePreview.src = e.target.value;
                    localConfig.receipts.adminSignatureUrl = e.target.value;
                    updateSignatureState(true);
                } else if (!e.target.value) {
                    localConfig.receipts.adminSignatureUrl = '';
                    updateSignatureState(false);
                }
            };
        }
    };

    const initLogoEvents = () => {
        if (!dropZone || !logoFileInput || !btnUploadLogo) return;
        btnUploadLogo.onclick = () => logoFileInput.click();
        if (logoPreview) logoPreview.parentElement.onclick = () => logoFileInput.click();
        logoFileInput.onchange = (e) => { if (e.target.files.length > 0) handleLogoFile(e.target.files[0]); };
        dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); });
        dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
        dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            dropZone.classList.remove('drag-over');
            if (e.dataTransfer.files.length > 0) handleLogoFile(e.dataTransfer.files[0]);
        });
        if (logoUrlInput) {
            logoUrlInput.onchange = (e) => {
                if (e.target.value && !e.target.value.startsWith('LOCAL:')) {
                    logoPreview.src = e.target.value;
                    localConfig.branding.logoUrl = e.target.value;
                    updateLogoState(true);
                } else if (!e.target.value) {
                    localConfig.branding.logoUrl = '';
                    updateLogoState(false);
                }
            };
        }
    };

    // --- LÓGICA GENERAL ---
    /**
     * El contador real vive en `system/counters.rec` (último número usado).
     * `appConfig.counters.rec` solo es la semilla de arranque, por eso no basta
     * con leer `localConfig`: si el administrador ya emitió recibos, la semilla
     * se quedó atrás. Se lee el documento autoritativo (1 lectura, solo admin).
     */
    const loadReceiptCounter = async () => {
        if (!receiptNextInput) return;
        let lastUsed = Number(localConfig.counters?.rec) || 0;
        try {
            lastUsed = await AppConfig.getReceiptCounter();
        } catch (error) {
            console.warn("[ConfigManager] No se pudo leer el contador de recibo; se usa appConfig como respaldo:", error);
        }
        receiptNextInput.value = String(lastUsed + 1);
    };

    const initGeneralSettings = () => {
        const { systemDefaults, branding } = localConfig;
        if (languageSelect) languageSelect.value = systemDefaults.language;
        if (appNameInput) appNameInput.value = branding.appName;
        if (logoUrlInput) logoUrlInput.value = branding.logoUrl;
        if (logoPreview) {
            getAuthObjectURL(branding.logoUrl || '/src/img/alborada.svg').then((blobUrl) => {
                if (logoPreview) logoPreview.src = blobUrl;
            }).catch(() => {
                if (logoPreview) logoPreview.src = '/src/img/alborada.svg';
            });
            updateLogoState(!!branding.logoUrl);
        }
        // Inicializar firma
        if (signatureUrlInput) signatureUrlInput.value = localConfig.receipts?.adminSignatureUrl || '';
        if (signaturePreview) {
            getAuthObjectURL(localConfig.receipts?.adminSignatureUrl || '').then((blobUrl) => {
                if (signaturePreview && blobUrl) {
                    signaturePreview.src = blobUrl;
                    updateSignatureState(true);
                } else if (signaturePreview) {
                    updateSignatureState(false);
                }
            }).catch(() => {
                if (signaturePreview) updateSignatureState(false);
            });
        } else {
            updateSignatureState(!!(localConfig.receipts?.adminSignatureUrl));
        }
        // Mostrar info del admin vinculado
        if (signatureLinkedAdmin) {
            const email = localConfig.receipts?.adminSignatureEmail || '';
            const uid = localConfig.receipts?.adminSignatureUid || '';
            const text = email || uid || '—';
            signatureLinkedAdmin.innerHTML = `<!-- ::i18n.configManager.general.signatureLinkedTo -->: ${text}`;
        }
        if (appNameInput) appNameInput.oninput = (e) => localConfig.branding.appName = e.target.value;
        if (languageSelect) languageSelect.onchange = (e) => localConfig.systemDefaults.language = e.target.value;
        loadReceiptCounter();
    };

    // --- MATRIZ DE PERMISOS ---
    const renderPermissionsMatrix = () => {
        if (!matrixContainer) return;
        const { roleList, roles } = localConfig.accessControl;
        const { moduleRegistry } = localConfig;
        const moduleKeys = Array.isArray(localConfig.accessControl.modules) && localConfig.accessControl.modules.length
            ? localConfig.accessControl.modules
            : Object.keys(moduleRegistry || {});
        const roleLabel = (role) => role.isSystem && SYSTEM_ROLE_LABEL_KEYS[role.id]
            ? t(SYSTEM_ROLE_LABEL_KEYS[role.id])
            : role.label;

        let html = `<table class="matrix-table">
            <thead>
                <tr>
                    <th>${t('configManager.roles.moduleColumn')}</th>
                    ${roleList.map(role => `
                        <th>
                            <div class="role-header-content">
                                <span>${escapeHtml(roleLabel(role))}</span>
                                ${role.isSystem ? `<span class="role-badge-system">${t('configManager.roles.systemBadge')}</span>` : `
                                    <button class="btn-delete-role" data-id="${escapeHtml(role.id)}" title="${t('configManager.roles.deleteRole')}">
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                                    </button>
                                `}
                            </div>
                        </th>
                    `).join('')}
                </tr>
            </thead>
            <tbody>`;

        moduleKeys.forEach(moduleKey => {
            const moduleData = moduleRegistry[moduleKey] || { capabilities: [] };
            html += `<tr class="module-row" data-module="${moduleKey}">
                <td><span class="expand-icon">▶</span> <strong>${moduleKey}</strong></td>
                ${roleList.map(role => {
                    const roleAllowed = roles[role.id]?.allowedModules || [];
                    const hasFullAccess = roleAllowed.includes(moduleKey) || roleAllowed.includes('*');
                    return `<td><input type="checkbox" class="mod-access" data-role="${role.id}" data-module="${moduleKey}" ${hasFullAccess ? 'checked' : ''}></td>`;
                }).join('')}
            </tr>`;

            (moduleData.capabilities || []).forEach(cap => {
                html += `<tr class="capability-row" data-parent="${moduleKey}">
                    <td class="capability-name">${t(cap.labelKey)}</td>
                    ${roleList.map(role => {
                        const fullCapKey = `${moduleKey}.${cap.id}`;
                        const roleCaps = roles[role.id]?.capabilities || [];
                        const hasCap = roleCaps.includes(fullCapKey) || roleCaps.includes('*');
                        return `<td><input type="checkbox" class="cap-access" data-role="${role.id}" data-cap="${fullCapKey}" ${hasCap ? 'checked' : ''}></td>`;
                    }).join('')}
                </tr>`;
            });
        });
        html += `</tbody></table>`;
        matrixContainer.innerHTML = html;

        matrixContainer.querySelectorAll('.module-row').forEach(row => {
            row.onclick = (e) => {
                if (e.target.type === 'checkbox') return;
                row.classList.toggle('expanded');
                matrixContainer.querySelectorAll(`.capability-row[data-parent="${row.dataset.module}"]`).forEach(c => c.classList.toggle('show'));
            };
        });

        matrixContainer.querySelectorAll('.mod-access').forEach(cb => {
            cb.onchange = (e) => {
                const { role, module } = e.target.dataset;
                const roleData = localConfig.accessControl.roles[role];
                roleData.allowedModules = roleData.allowedModules || [];
                if (e.target.checked) { if (!roleData.allowedModules.includes(module)) roleData.allowedModules.push(module); }
                else { roleData.allowedModules = roleData.allowedModules.filter(m => m !== module); }
            };
        });

        matrixContainer.querySelectorAll('.cap-access').forEach(cb => {
            cb.onchange = (e) => {
                const { role, cap } = e.target.dataset;
                const roleData = localConfig.accessControl.roles[role];
                roleData.capabilities = roleData.capabilities || [];
                if (e.target.checked) { if (!roleData.capabilities.includes(cap)) roleData.capabilities.push(cap); }
                else { roleData.capabilities = roleData.capabilities.filter(c => c !== cap); }
            };
        });

        matrixContainer.querySelectorAll('.btn-delete-role').forEach(btn => {
            btn.onclick = () => {
                const roleId = btn.dataset.id;
                if (confirm(t('configManager.roles.deleteRoleConfirm', { role: roleId }))) {
                    localConfig.accessControl.roleList = localConfig.accessControl.roleList.filter(r => r.id !== roleId);
                    delete localConfig.accessControl.roles[roleId];
                    renderPermissionsMatrix();
                }
            };
        });
    };

    const initRoleActions = () => {
        if (accessControlEnforce) {
            accessControlEnforce.checked = localConfig.accessControl.enforce === true;
            accessControlEnforce.onchange = (event) => {
                localConfig.accessControl.enforce = event.target.checked;
            };
        }
        const addBtn = document.getElementById('add-role');
        if (addBtn) addBtn.onclick = () => {
            const name = prompt(t('configManager.roles.newRoleName'));
            if (!name) return;
            const id = name.toLowerCase().trim().replace(/\s+/g, '_');
            if (localConfig.accessControl.roles[id]) return alert(t('configManager.roles.roleExists'));
            localConfig.accessControl.roleList.push({ id, label: name, isSystem: false });
            localConfig.accessControl.roles[id] = { allowedModules: [], capabilities: [] };
            renderPermissionsMatrix();
        };
    };

    // --- GESTIÓN DE USUARIOS (Paginación y Filtros) ---
    const initUserManagement = () => {
        const searchInput = document.getElementById('user-search-input');
        const roleFilter = document.getElementById('user-role-filter');
        const pagination = document.getElementById('user-pagination');
        const resultsContainer = document.getElementById('user-list-results');

        if (searchInput) {
            searchInput.placeholder = t('configManager.roles.searchPlaceholder');
            searchInput.setAttribute('aria-label', t('configManager.roles.searchPlaceholder'));
        }
        if (roleFilter) roleFilter.setAttribute('aria-label', t('configManager.roles.roleFilterAria'));

        if (!searchInput || !roleFilter || !pagination || !resultsContainer) return;

        if (!isD1()) {
            searchInput.disabled = true;
            roleFilter.disabled = true;
            pagination.innerHTML = '';
            resultsContainer.innerHTML = `<p class="config-empty-state">${t('configManager.roles.d1Required')}</p>`;
            return;
        }

        roleFilter.innerHTML = `
            <option value="all">${t('configManager.roles.allUsers')}</option>
            <optgroup label="${t('configManager.roles.membershipScope')}">
                ${MEMBERSHIP_ROLE_OPTIONS.map(role => `<option value="membership:${role.id}">${t(role.labelKey)}</option>`).join('')}
                <option value="membership:none">${t('configManager.roles.noneMembership')}</option>
            </optgroup>
            <optgroup label="${t('configManager.roles.platformScope')}">
                ${PLATFORM_ROLE_OPTIONS.map(role => `<option value="platform:${role.id}">${t(role.labelKey)}</option>`).join('')}
                <option value="platform:denied">${t('configManager.roles.deniedPlatform')}</option>
                <option value="platform:none">${t('configManager.roles.nonePlatform')}</option>
            </optgroup>`;

        let debounceTimer;
        searchInput.oninput = (e) => {
            clearTimeout(debounceTimer);
            userQuerySequence++;
            currentSearchTerm = e.target.value.toLowerCase().trim();
            resetUserPagination();
            debounceTimer = setTimeout(() => {
                loadUsersPage(1);
            }, 500);
        };

        roleFilter.onchange = (e) => {
            clearTimeout(debounceTimer);
            const [scope, role] = e.target.value === 'all' ? ['effective', 'all'] : e.target.value.split(':', 2);
            currentRoleScope = scope;
            currentRoleFilter = role;
            resetUserPagination();
            loadUsersPage(1);
        };

        resetUserPagination();
        loadUsersPage(1);
    };

    const resetUserPagination = () => {
        userPage = 1;
        userPageCursors = [null];
        hasNextUserPage = false;
    };

    // Pie de paginación con el mismo lenguaje visual que la tabla de Transacciones.
    // El Worker pagina por cursor, así que solo son alcanzables las páginas ya
    // visitadas (más la siguiente si existe); no se inventan páginas futuras.
    const renderUserPagination = ({ busy = false, page = userPage } = {}) => {
        const pagination = document.getElementById('user-pagination');
        if (!pagination) return;

        const reachable = Math.max(1, userPageCursors.length);
        if (reachable <= 1 && !hasNextUserPage) {
            pagination.innerHTML = '';
            return;
        }

        const items = [];
        const push = (value) => { if (!items.includes(value)) items.push(value); };

        push(1);
        if (page > 3) items.push('ellipsis-start');
        for (let i = Math.max(2, page - 1); i <= Math.min(reachable - 1, page + 1); i++) push(i);
        if (page < reachable - 2) items.push('ellipsis-end');
        if (reachable > 1) push(reachable);

        const arrow = (dir) => dir === 'prev'
            ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>'
            : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>';

        const disabledPrev = busy || page <= 1;
        const disabledNext = busy || !hasNextUserPage;

        let html = `<button type="button" class="pg-btn ${disabledPrev ? 'disabled' : ''}" data-page="${page - 1}" ${disabledPrev ? 'disabled' : ''} aria-label="${t('configManager.roles.prevPage')}">${arrow('prev')}</button>`;

        items.forEach((item) => {
            if (typeof item === 'string') {
                html += `<span class="pg-ellipsis">...</span>`;
                return;
            }
            const active = item === page;
            html += `<button type="button" class="pg-btn ${active ? 'active' : ''} ${busy ? 'disabled' : ''}" data-page="${item}" ${busy ? 'disabled' : ''} aria-current="${active ? 'page' : 'false'}">${item}</button>`;
        });

        html += `<button type="button" class="pg-btn ${disabledNext ? 'disabled' : ''}" data-page="${page + 1}" ${disabledNext ? 'disabled' : ''} aria-label="${t('configManager.roles.nextPage')}">${arrow('next')}</button>`;

        pagination.innerHTML = html;
        pagination.querySelectorAll('.pg-btn:not(.disabled)').forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = parseInt(btn.dataset.page, 10);
                if (!Number.isFinite(target) || target === userPage) return;
                if (target < 1 || target > userPageCursors.length) return;
                loadUsersPage(target);
            });
        });
    };

    const loadUsersPage = async (page = 1) => {
        const resultsContainer = document.getElementById('user-list-results');
        const querySequence = ++userQuerySequence;
        const role = currentRoleFilter;
        const roleScope = currentRoleScope;
        const searchTerm = currentSearchTerm;
        const cursor = userPageCursors[page - 1] ?? null;

        resultsContainer.innerHTML = `<p class="config-empty-state">${t('configManager.roles.loading')}</p>`;
        renderUserPagination({ busy: true, page });

        try {
            const result = await User.queryUsers({
                role,
                roleScope,
                searchTerm,
                pageSize: USERS_PER_PAGE,
                lastDoc: cursor
            });

            if (querySequence !== userQuerySequence) return;

            userPage = page;
            const nextCursor = result.nextCursor ?? result.lastDoc ?? null;
            hasNextUserPage = Boolean(result.hasMore && nextCursor);
            if (hasNextUserPage) userPageCursors[page] = nextCursor;
            else userPageCursors.length = page;

            if (result.users.length === 0) {
                resultsContainer.innerHTML = `<p class="config-empty-state">${t('configManager.roles.noUsersFound')}</p>`;
            } else {
                renderUserResults(result.users);
            }
            renderUserPagination();
        } catch (error) {
            if (querySequence !== userQuerySequence) return;
            console.error("❌ Error cargando usuarios:", error);
            resultsContainer.innerHTML = `<p class="config-empty-state text-error">${t('configManager.roles.loadError')}</p>`;
            renderUserPagination();
        }
    };

    const renderUserResults = (users) => {
        const resultsContainer = document.getElementById('user-list-results');

        const html = users.map(user => {
            const pending = pendingUserUpdates[user.id] || {};
            const savedMembershipRole = ['active', 'suspended'].includes(user.membershipStatus) ? user.membershipRole : '';
            const membershipRole = pending.membershipRole ?? savedMembershipRole ?? '';
            const savedPlatformRole = user.platformAdminDenied && user.platformRole === 'admin'
                ? 'denied'
                : user.platformRole ?? (user.platformAdminDenied ? 'denied' : 'none');
            const platformRole = pending.platformRole ?? savedPlatformRole;
            const membershipStatus = {
                active: t('configManager.roles.membershipStatusActive'),
                invited: t('configManager.roles.membershipStatusInvited'),
                suspended: t('configManager.roles.membershipStatusSuspended')
            }[user.membershipStatus] || t('configManager.roles.membershipStatusNone');
            const lifecycleLocked = ['suspended', 'deleted'].includes(user.status);
            const isSelf = user.id === contexto?.data?.user?.uid;
            const accessEnabled = user.isAccessEnabled !== false && !lifecycleLocked;
            const accessStatus = lifecycleLocked
                ? (user.status === 'suspended' ? t('configManager.roles.accountSuspended') : t('configManager.roles.accountDeleted'))
                : (accessEnabled ? t('configManager.roles.accessEnabled') : t('configManager.roles.accessDisabled'));
            const canChangeAccess = canManagePlatformRoles && !lifecycleLocked && !isSelf;
            const accessActionLabel = lifecycleLocked
                ? t('configManager.roles.manageAccountStatus')
                : (accessEnabled ? t('configManager.roles.deactivateAccess') : t('configManager.roles.reactivateAccess'));
            const accessRestriction = isSelf
                ? t('configManager.roles.selfAccessRestriction')
                : (lifecycleLocked ? t('configManager.roles.lifecycleRestriction') : t('configManager.roles.platformOnlyRestriction'));
            const hasChange = Object.keys(pending).length > 0;
            const userId = escapeHtml(user.id);
            const photoUrl = escapeHtml(user.photoUrl || user.photoURL || '/src/img/person.svg');

            return `
                <div class="user-role-card ${hasChange ? 'has-pending-change' : ''}" data-uid="${userId}">
                    <div class="user-card-main-info">
                        <img src="${photoUrl}" class="user-avatar-mini" alt="">
                        <div class="user-info-text">
                            <span class="user-name-tag">${escapeHtml(user.displayName || t('configManager.roles.noName'))}</span>
                            <span class="user-email-tag">${escapeHtml(user.email || '')}</span>
                            <span class="user-email-tag">${t('configManager.roles.membershipLabel')}: ${escapeHtml(membershipStatus)}</span>
                        </div>
                    </div>
                    <div class="user-role-control">
                        <label class="user-role-label">${t('configManager.roles.membershipRoleLabel')}
                            <select class="user-role-select" data-uid="${userId}" data-scope="membership" ${isSelf ? 'disabled' : ''}>
                                ${membershipRole ? '' : `<option value="" disabled selected>${membershipStatus}</option>`}
                                ${MEMBERSHIP_ROLE_OPTIONS.map(role => `<option value="${role.id}" ${membershipRole === role.id ? 'selected' : ''}>${t(role.labelKey)}</option>`).join('')}
                            </select>
                            ${isSelf ? `<span class="user-role-note">${t('configManager.roles.selfRoleRestriction')}</span>` : ''}
                        </label>
                        <label class="user-role-label">${t('configManager.roles.platformRoleLabel')}
                            <select class="user-role-select" data-uid="${userId}" data-scope="platform" ${canManagePlatformRoles && !isSelf ? '' : 'disabled'}>
                                <option value="none" disabled ${platformRole === 'none' ? 'selected' : ''}>${t('configManager.roles.nonePlatform')}</option>
                                ${PLATFORM_ROLE_OPTIONS.map(role => `<option value="${role.id}" ${platformRole === role.id ? 'selected' : ''}>${t(role.labelKey)}</option>`).join('')}
                                <option value="denied" ${platformRole === 'denied' ? 'selected' : ''}>${t('configManager.roles.blockClaim')}</option>
                            </select>
                            ${user.platformAdminDenied ? `<span class="user-role-note">${t('configManager.roles.deniedClaimNote')}</span>` : ''}
                            ${isSelf ? `<span class="user-role-note">${t('configManager.roles.selfRoleRestriction')}</span>` : (canManagePlatformRoles ? '' : `<span class="user-role-note">${t('configManager.roles.platformOnlyNote')}</span>`)}
                        </label>
                    </div>
                    <div class="user-access-control">
                        <span class="user-access-status">${escapeHtml(accessStatus)}</span>
                        <button type="button" class="user-access-toggle" data-uid="${userId}" data-enabled="${!accessEnabled}" ${canChangeAccess ? '' : 'disabled'}>${escapeHtml(accessActionLabel)}</button>
                        ${canChangeAccess ? '' : `<span class="user-role-note">${escapeHtml(accessRestriction)}</span>`}
                    </div>
                </div>
            `;
        }).join('');

        resultsContainer.innerHTML = html;

        resultsContainer.querySelectorAll('.user-role-select').forEach(select => {
            select.onchange = (e) => {
                const uid = e.target.dataset.uid;
                const field = e.target.dataset.scope === 'membership' ? 'membershipRole' : 'platformRole';
                const card = e.target.closest('.user-role-card');
                pendingUserUpdates[uid] = { ...pendingUserUpdates[uid], [field]: e.target.value };
                card.classList.add('has-pending-change');
                console.log(`⏳ Cambio pendiente: Usuario ${uid} -> ${field} ${e.target.value}`);
            };
        });

        resultsContainer.querySelectorAll('.user-access-toggle').forEach(button => {
            button.onclick = async () => {
                const uid = button.dataset.uid;
                const enabled = button.dataset.enabled === 'true';
                const card = button.closest('.user-role-card');
                const name = card?.querySelector('.user-name-tag')?.textContent || uid;
                const confirmation = enabled
                    ? t('configManager.roles.reactivateConfirm', { name })
                    : t('configManager.roles.deactivateConfirm', { name });
                if (!confirm(confirmation)) return;

                button.disabled = true;
                try {
                    await User.setAccessEnabled(uid, enabled);
                    loadUsersPage(userPage);
                } catch (error) {
                    console.error('Error al cambiar el acceso de la cuenta:', error);
                    alert(error.message || t('configManager.roles.accessChangeError'));
                    button.disabled = false;
                }
            };
        });
    };

    // --- CASCADA DE MÓDULOS ---
    const renderModuleCascade = (viewKey) => {
        if (!cascadeList) return;
        const layoutData = localConfig.viewLayouts[viewKey];
        if (!layoutData) { cascadeList.innerHTML = `<p class="config-empty-state">${t('configManager.views.noModules')}</p>`; return; }
        const modules = Array.isArray(layoutData) ? layoutData : (layoutData.modules || []);
        cascadeList.innerHTML = [...modules].sort((a,b) => (a.order||0)-(b.order||0)).map(mod => `
            <div class="module-item" draggable="true" data-id="${mod.id}">
                <div class="drag-handle"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg></div>
                <div class="module-info"><span class="module-name">${mod.id}</span></div>
                <label class="toggle-switch">
                    <input type="checkbox" class="switch" ${mod.visible !== false ? 'checked' : ''}>
                    <span class="toggle-slider"></span>
                </label>
            </div>
        `).join('');
        initDragAndDrop(viewKey);
    };

    const initDragAndDrop = (viewKey) => {
        cascadeList.querySelectorAll('.module-item').forEach(item => {
            item.addEventListener('dragstart', () => item.classList.add('dragging'));
            item.addEventListener('dragend', () => { item.classList.remove('dragging'); updateCascadeOrder(viewKey); });
            item.querySelector('.switch').onchange = () => updateCascadeOrder(viewKey);
        });
        cascadeList.addEventListener('dragover', e => {
            e.preventDefault();
            const draggable = document.querySelector('.dragging');
            if (!draggable) return;
            const afterElement = ([...cascadeList.querySelectorAll('.module-item:not(.dragging)')]).reduce((closest, child) => {
                const box = child.getBoundingClientRect();
                const offset = e.clientY - box.top - box.height / 2;
                return (offset < 0 && offset > closest.offset) ? { offset, element: child } : closest;
            }, { offset: Number.NEGATIVE_INFINITY }).element;
            if (afterElement == null) cascadeList.appendChild(draggable);
            else cascadeList.insertBefore(draggable, afterElement);
        });
    };

    const updateCascadeOrder = (viewKey) => {
        const newOrder = [...cascadeList.querySelectorAll('.module-item')].map((el, i) => ({
            id: el.dataset.id, order: i + 1, visible: el.querySelector('.switch').checked
        }));
        if (Array.isArray(localConfig.viewLayouts[viewKey])) localConfig.viewLayouts[viewKey] = newOrder;
        else localConfig.viewLayouts[viewKey].modules = newOrder;
    };

    const initViewSelector = () => {
        if (!viewSelector) return;
        const views = Object.keys(localConfig.viewLayouts);
        viewSelector.innerHTML = views.map(v => `<option value="${v}">${v}</option>`).join('');
        viewSelector.onchange = (e) => renderModuleCascade(e.target.value);
        if (views.length > 0) renderModuleCascade(views[0]);
    };

    // --- CATÁLOGO DE CUENTAS DE GASTO ---
    const resetAccountForm = () => {
        eaEditingId = null;
        if (eaCategory) eaCategory.value = '';
        if (eaName) eaName.value = '';
        if (eaOrder) eaOrder.value = '0';
        if (eaActive) eaActive.value = 'true';
    };

    const toggleAccountForm = (visible, editing = false) => {
        if (!eaForm) return;
        eaForm.classList.toggle('hidden', !visible);
        if (eaNewBtn) eaNewBtn.classList.toggle('hidden', visible);
        if (visible && !editing) {
            resetAccountForm();
            eaForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    };

    const renderExpenseAccounts = () => {
        if (!eaTable || !eaEmpty) return;
        if (expenseAccountList.length === 0) {
            eaTable.classList.add('hidden');
            eaEmpty.classList.remove('hidden');
            return;
        }
        eaTable.classList.remove('hidden');
        eaEmpty.classList.add('hidden');

        eaTbody.innerHTML = expenseAccountList.map(acc => {
            const isActive = acc.active !== false;
            return `
                <tr data-id="${acc.id}">
                    <td class="expense-account-drag-handle"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg></td>
                    <td>${acc.category || '-'}</td>
                    <td>${acc.name || ''}</td>
                    <td class="ea-order-cell" style="text-align:center">${acc.order || 0}</td>
                    <td style="text-align:center">${isActive
                        ? `<span class="expense-account-badge active">${t('configManager.expenseAccounts.activeYes')}</span>`
                        : `<span class="expense-account-badge inactive">${t('configManager.expenseAccounts.activeNo')}</span>`}</td>
                    <td class="expense-account-row-actions">
                        <button class="expense-account-action ea-edit" type="button" data-id="${acc.id}">${t('configManager.expenseAccounts.edit')}</button>
                        <button class="expense-account-action expense-account-del ea-delete" type="button" data-id="${acc.id}">${t('configManager.expenseAccounts.delete')}</button>
                    </td>
                </tr>
            `;
        }).join('');
        initExpenseAccountsDrag();
    };

    // --- REORDENAR CUENTAS DE GASTO POR ARRASTRE (Pointer Events: ratón + táctil) ---
    const initExpenseAccountsDrag = () => {
        if (!eaTbody) return;
        eaTbody.querySelectorAll('.expense-account-drag-handle').forEach(handle => {
            handle.style.touchAction = 'none';
            handle.addEventListener('pointerdown', handleExpenseAccountPointerDown);
            handle.addEventListener('pointermove', handleExpenseAccountPointerMove);
            handle.addEventListener('pointerup', handleExpenseAccountPointerEnd);
            handle.addEventListener('pointercancel', handleExpenseAccountPointerEnd);
        });
    };

    const handleExpenseAccountPointerDown = (e) => {
        const row = e.currentTarget.closest('tr');
        if (!row || !row.dataset.id) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        dragState = {
            id: row.dataset.id,
            offsetY: e.clientY - rect.top,
            pointerId: e.pointerId
        };
        row.classList.add('dragging');
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) { /* noop */ }
    };

    const handleExpenseAccountPointerMove = (e) => {
        if (!dragState) return;
        e.preventDefault();
        const draggingRow = eaTbody.querySelector('tr.dragging');
        if (!draggingRow) return;
        const rows = [...eaTbody.querySelectorAll('tr:not(.dragging)')];
        const afterElement = rows.reduce((closest, child) => {
            const box = child.getBoundingClientRect();
            const offset = e.clientY - box.top - box.height / 2;
            return (offset < 0 && offset > closest.offset) ? { offset, element: child } : closest;
        }, { offset: Number.NEGATIVE_INFINITY }).element;
        if (afterElement == null) eaTbody.appendChild(draggingRow);
        else eaTbody.insertBefore(draggingRow, afterElement);
        updateOrderColumn();
        autoScrollExpenseAccountsDrag(e);
    };

    const updateOrderColumn = () => {
        eaTbody.querySelectorAll('tr[data-id]').forEach((row, index) => {
            const cell = row.querySelector('.ea-order-cell');
            if (cell) cell.textContent = String(index + 1);
        });
    };

    const handleExpenseAccountPointerEnd = () => {
        if (!dragState) return;
        const draggingRow = eaTbody.querySelector('tr.dragging');
        if (draggingRow) draggingRow.classList.remove('dragging');
        dragState = null;
        persistExpenseAccountOrder();
    };

    const autoScrollExpenseAccountsDrag = (e) => {
        const MARGIN = 80;
        if (e.clientY < MARGIN) window.scrollBy(0, -8);
        else if (e.clientY > window.innerHeight - MARGIN) window.scrollBy(0, 8);
    };

    const persistExpenseAccountOrder = async () => {
        const rows = [...eaTbody.querySelectorAll('tr[data-id]')];
        const updates = [];
        const newList = rows.reduce((list, row, index) => {
            const acc = expenseAccountList.find(a => a.id === row.dataset.id);
            if (!acc) return list;
            list.push(acc);
            const newOrder = index + 1;
            if (acc.order !== newOrder) {
                acc.order = newOrder;
                updates.push(ExpenseAccount.update(acc.id, { order: newOrder }));
            }
            return list;
        }, []);
        if (newList.length > 0) expenseAccountList = newList;
        if (updates.length === 0) return;
        const results = await Promise.allSettled(updates);
        if (results.some(r => r.status === 'rejected')) {
            console.error('[ConfigManager] Error al persistir el orden de cuentas:', results.filter(r => r.status === 'rejected'));
            alert(t('configManager.expenseAccounts.saveError') || 'Error al guardar la cuenta');
        }
        renderExpenseAccounts();
    };

    const loadExpenseAccounts = async () => {
        try {
            expenseAccountList = await ExpenseAccount.getAll();
        } catch (e) {
            console.warn('[ConfigManager] Error loading expense accounts:', e);
            expenseAccountList = [];
        }
        renderExpenseAccounts();
    };

    const initExpenseAccounts = () => {
        if (!eaForm || !eaTable) return;

        if (eaCategory) eaCategory.placeholder = t('configManager.expenseAccounts.categoryPlaceholder');
        if (eaName) eaName.placeholder = t('configManager.expenseAccounts.namePlaceholder');
        if (logoUrlInput) logoUrlInput.placeholder = t('configManager.general.logoUrlPlaceholder');

        loadExpenseAccounts();

        if (eaNewBtn) {
            eaNewBtn.onclick = () => toggleAccountForm(true);
        }
        if (eaCancelBtn) {
            eaCancelBtn.onclick = () => toggleAccountForm(false);
        }
        if (eaSaveBtn) {
            eaSaveBtn.onclick = async () => {
                const name = (eaName.value || '').trim();
                if (!name) {
                    alert(t('configManager.expenseAccounts.nameRequired') || 'El nombre es obligatorio');
                    return;
                }

                const data = {
                    name,
                    category: (eaCategory.value || '').trim(),
                    order: parseInt(eaOrder.value, 10) || 0,
                    active: eaActive.value === 'true'
                };

                try {
                    if (eaEditingId) {
                        await ExpenseAccount.update(eaEditingId, data);
                    } else {
                        await ExpenseAccount.create(data);
                    }
                    toggleAccountForm(false);
                    await loadExpenseAccounts();
                } catch (err) {
                    console.error('[ConfigManager] Error guardando cuenta de gasto:', err);
                    alert(t('configManager.expenseAccounts.saveError') || 'Error al guardar la cuenta');
                }
            };
        }
        if (eaTbody) {
            eaTbody.addEventListener('click', async (e) => {
                const editBtn = e.target.closest('.ea-edit');
                const delBtn = e.target.closest('.ea-delete');
                if (editBtn) {
                    const acc = expenseAccountList.find(a => a.id === editBtn.dataset.id);
                    if (!acc) return;
                    eaEditingId = acc.id;
                    eaCategory.value = acc.category || '';
                    eaName.value = acc.name || '';
                    eaOrder.value = acc.order || 0;
                    eaActive.value = acc.active === false ? 'false' : 'true';
                    toggleAccountForm(true, true);
                } else if (delBtn) {
                    const acc = expenseAccountList.find(a => a.id === delBtn.dataset.id);
                    if (!acc) return;
                    if (!confirm(`${t('configManager.expenseAccounts.deleteConfirm')} "${acc.name}"?`)) return;
                    try {
                        await ExpenseAccount.delete(delBtn.dataset.id);
                        await loadExpenseAccounts();
                    } catch (err) {
                        console.error('[ConfigManager] Error eliminando cuenta de gasto:', err);
                        alert(t('configManager.expenseAccounts.deleteError') || 'Error al eliminar la cuenta');
                    }
                }
            });
        }
    };

    // --- INICIALIZACIÓN ---
    initGeneralSettings();
    renderPermissionsMatrix();
    initRoleActions();
    initUserManagement();
    initViewSelector();
    initLogoEvents();
    initSignatureEvents();
    initExpenseAccounts();
    initTabs();

    if (resetBtn) {
        resetBtn.onclick = () => {
            if (confirm(t('configManager.actions.resetConfirm'))) {
                localStorage.removeItem('gph_app_config');
                window.location.reload();
            }
        };
    }

    if (saveBtn) {
        saveBtn.onclick = async () => {
            saveBtn.innerHTML = `<span>${t('configManager.actions.saving')}</span>`;
            saveBtn.disabled = true;
            try {
                // 1. Logo a Storage (Independiente)
                const remoteUrl = await uploadLogoToFirebase();
                if (remoteUrl) localConfig.branding.logoUrl = remoteUrl;
                else if (selectedFile) alert('No se pudo subir el logo; se mantendrá el actual.');
                selectedFile = null;

                // 1.1. Firma a Storage
                const remoteSignatureUrl = await uploadSignatureToR2();
                if (remoteSignatureUrl) {
                    localConfig.receipts.adminSignatureUrl = remoteSignatureUrl;
                    // Si no hay admin vinculado aún, guardamos info del usuario actual (admin)
                    if (!localConfig.receipts.adminSignatureUid && contexto?.data?.user) {
                        localConfig.receipts.adminSignatureUid = contexto.data.user.uid || '';
                        localConfig.receipts.adminSignatureEmail = contexto.data.user.email || '';
                    }
                } else if (selectedSignatureFile) {
                    alert('No se pudo subir la firma; se mantendrá la actual.');
                }
                selectedSignatureFile = null;

                // 2. Roles independientes del condominio y de plataforma.
                // allSettled permite conservar para reintento solo los cambios
                // que fallaron, en lugar de dejar un estado parcial silencioso.
                const pendingEntries = Object.entries(pendingUserUpdates);
                if (pendingEntries.length > 0) {
                    const results = await Promise.all(pendingEntries.map(async ([uid, updates]) => {
                        const operations = [];
                        if (Object.prototype.hasOwnProperty.call(updates, 'membershipRole')) {
                            operations.push(User.updateMembershipRole(uid, updates.membershipRole));
                        }
                        if (Object.prototype.hasOwnProperty.call(updates, 'platformRole')) {
                            const role = updates.platformRole === 'denied' ? null : updates.platformRole;
                            operations.push(User.updatePlatformRole(uid, role));
                        }
                        const settled = await Promise.allSettled(operations);
                        const failures = settled
                            .filter(result => result.status === 'rejected')
                            .map(result => result.reason?.message || String(result.reason));
                        return { uid, failures };
                    }));

                    const failedUpdates = results.filter(result => result.failures.length > 0);
                    for (const result of results) {
                        if (result.failures.length === 0) delete pendingUserUpdates[result.uid];
                    }
                    if (failedUpdates.length > 0) {
                        const detail = failedUpdates
                            .map(result => `${result.uid}: ${result.failures.join(' / ')}`)
                            .join('\n');
                        alert(t('configManager.roles.partialSaveError', { count: failedUpdates.length, detail }));
                        saveBtn.disabled = false;
                        saveBtn.innerHTML = `<span>${t('configManager.actions.save')}</span>`;
                        return;
                    }
                    console.log(`✅ ${pendingEntries.length} usuarios actualizados en sus ámbitos de rol.`);
                }

                // 3. Próximo número de recibo (si el admin lo cambió)
                // Se escribe en system/counters (autoritativo) y en appConfig como
                // semilla. Se impide bajar el contador para no reutilizar folios.
                const receiptNextRaw = receiptNextInput?.value;
                if (receiptNextRaw !== undefined && receiptNextRaw !== '') {
                    const receiptNext = Math.floor(Number(receiptNextRaw));
                    if (!Number.isFinite(receiptNext) || receiptNext < 1) {
                        alert(t('configManager.general.nextReceiptNumberError') || 'El próximo número de recibo debe ser un entero positivo.');
                        saveBtn.disabled = false;
                        saveBtn.innerHTML = `<span>${t('configManager.actions.save')}</span>`;
                        return;
                    }
                    try {
                        await AppConfig.setReceiptCounter(receiptNext);
                    } catch (counterError) {
                        alert(counterError.message || t('configManager.general.nextReceiptNumberError'));
                        saveBtn.disabled = false;
                        saveBtn.innerHTML = `<span>${t('configManager.actions.save')}</span>`;
                        return;
                    }
                    localConfig.counters = { ...(localConfig.counters || {}), rec: receiptNext - 1 };
                }

                // 4. Configuración Global (Uso del modelo AppConfig)
                await AppConfig.save(localConfig);
                
                localStorage.setItem('gph_app_config', JSON.stringify(localConfig));
                saveBtn.innerHTML = `<span>${t('configManager.actions.success')}</span>`;
                saveBtn.style.backgroundColor = 'var(--color-success)';
                setTimeout(() => window.location.reload(), 1000);
            } catch (error) {
                console.error("❌ Error en guardado global:", error);
                alert("Error al guardar.");
                saveBtn.disabled = false;
                saveBtn.innerHTML = `<span>${t('configManager.actions.save')}</span>`;
            }
        };
    }

    return () => {
        revokeAuthObjectURLs();
        console.log("Limpiando configManagerController");
    };
}
