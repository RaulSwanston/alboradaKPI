import Transaction, { sortTransactionsByDateDesc } from "../../models/Transaction.js";
import { t } from '../../core/i18n.js';
import { getAuthObjectURL } from '../../core/r2.js';
import { buildPhysicalReceiptHtml } from '../../core/receipt.js';

/**
 * transactions.controller.js
 * 
 * Controlador con Paginación Local y Filtros Contextuales Dinámicos.
 * Rediseñado con Look & Feel de Tabla/Globos y Acciones Rápidas.
 */
export default async function transactionsController(contexto) {
    const els = {
        list: document.getElementById('transactions-list'),
        search: document.getElementById('transactions-search'),
        datePreset: document.getElementById('date-preset-select'),
        customContainer: document.getElementById('custom-date-container'),
        start: document.getElementById('date-start'),
        end: document.getElementById('date-end'),
        btnApply: document.getElementById('btn-apply-dates'),
        sumNet: document.getElementById('sum-total-net'),
        filtersContainer: document.getElementById('transaction-filters'),
        pagination: document.getElementById('pagination-controls')
    };

    if (!els.list) return;

    // --- Identidad y alcance (rol / propiedades) ---
    // Consume el perfil ya preparado por el middleware (role claim-aware).
    const userProfile = contexto?.data?.userProfile || null;
    const isAdmin = contexto?.data?.permissions?.isAdmin === true || userProfile?.role === 'admin';
    const isResident = userProfile?.role === 'resident';
    const myPropertyIds = userProfile?.propertyIds || [];

    // Carga todas las transacciones de las unidades del residente (rule-compliant:
    // filtra por propertyId). El filtrado por fecha/tipo lo hace render() en memoria.
    const loadResidentTransactions = async () => {
        if (myPropertyIds.length === 0) return [];
        const lists = await Promise.all(myPropertyIds.map(pid => Transaction.getByPropertyId(pid)));
        return sortTransactionsByDateDesc(lists.flat());
    };

    els.search.placeholder = t('modules.transactions.searchPlaceholder');

    // --- ESTADO ---
    let allData = [];
    let expandedRows = new Set();
    let conciliationDataCache = new Map();
    // Ids cuya asignación pago↔cargo ya se consultó (evita repetir la llamada
    // en cada repintado de la misma página).
    let hydratedLinks = new Set();
    let refsHydrating = false;
    // Caché de documentos vinculados (id -> {voucherNumber, description, type})
    // para resolver chips FAC/REC sin lecturas repetidas a Firestore.
    let linkCache = new Map();
    let state = {
        query: '',
        selectedTypes: [],
        range: { start: null, end: null },
        pagination: { current: 1, perPage: 20 },
        smartFilter: true
    };

    const currency = (val) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(val);

    const getPeriodKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

    /**
     * Filtro inteligente: oculta facturas (cargos) de meses FUTUROS que aún
     * no han sido pagadas. Los residentes que pagan el año adelantado generan
     * facturas de 2027; esas no deben ensuciar el feed del mes en curso.
     * Solo aplica a cargos (amount < 0) con periodo > mes actual y pendingAmount > 0.
     */
    const applySmartFilter = (list) => {
        const now = new Date();
        const currentPeriod = getPeriodKey(now);
        return list.filter(t => {
            if (t.amount >= 0) return true;
            const pending = t.pendingAmount !== undefined ? t.pendingAmount : Math.abs(t.amount || 0);
            if (pending > 0 && t.period && t.period > currentPeriod) return false;
            return true;
        });
    };

    const toTimestamp = (val) => {
        if (!val) return null;
        let d;
        if (val.toDate) d = val.toDate();
        else if (typeof val === 'string') d = new Date(val.includes('T') ? val : val + 'T00:00:00');
        else d = new Date(val);
        if (isNaN(d.getTime())) return null;
        return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    };

    // Etiquetas i18n de los tipos de transacción (compartidas por los chips de
    // filtro y la columna "Tipo" de la tabla).
    const typeLabels = {
        'PAYMENT': t('modules.transactions.typePayment'),
        'FEE': t('modules.transactions.typeFee'),
        'EXPENSE': t('modules.transactions.typeExpense'),
        'FINE': t('modules.transactions.typeFine'),
        'OTHER_INCOME': t('modules.transactions.typeOtherIncome'),
        'CREDIT_NOTE': t('modules.transactions.typeCreditNote'),
        'OTHER': t('modules.transactions.typeOther')
    };

    /**
     * Texto de la columna "Unidad". Los movimientos de la administración no
     * tienen unidad: se describe el tipo para que la fila no parezca un error.
     */
    const getPropertyLabel = (tx) => {
        // Los gastos y apuntes administrativos nunca pertenecen a una unidad:
        // se etiquetan por tipo aunque un dato antiguo conserve un propertyId
        // que en realidad era una categoría (ej. "PAGOS" o "NAVIDAD").
        if (tx.type === 'EXPENSE') return t('modules.transactions.propertyCommunityExpense');
        if (tx.type === 'OTHER') return t('modules.transactions.propertyAdminMovement');
        if (tx.type === 'OTHER_INCOME') return t('modules.transactions.propertyAdminIncome');
        if (tx.propertyId) return `${t('modules.transactions.propertyPrefix')} ${tx.propertyId}`;
        return t('modules.transactions.propertyNa');
    };

    /**
     * Genera los Chips de Filtro dinámicamente basados en los datos filtrados por fecha
     */
    const updateDynamicFilters = (dataByDate) => {
        const typesFound = new Set();
        let hasUnidentified = false;

        dataByDate.forEach(t => {
            if (t.status === 'unidentified') hasUnidentified = true;
            if (t.type) typesFound.add(t.type);
        });

        let html = '';
        typesFound.forEach(type => {
            const isChecked = state.selectedTypes.includes(type);
            html += `
                <label class="filter-card">
                    <input type="checkbox" name="trans-type" value="${type}" ${isChecked ? 'checked' : ''}>
                    <div class="card-content">${typeLabels[type] || type}</div>
                </label>
            `;
        });

        if (hasUnidentified) {
            const isChecked = state.selectedTypes.includes('unidentified');
            html += `
                <label class="filter-card">
                    <input type="checkbox" name="trans-type" value="unidentified" ${isChecked ? 'checked' : ''}>
                    <div class="card-content">${t('modules.transactions.statusUnidentified')}</div>
                </label>
            `;
        }

        els.filtersContainer.innerHTML = html;

        els.filtersContainer.querySelectorAll('input[name="trans-type"]').forEach(cb => {
            cb.addEventListener('change', () => {
                state.selectedTypes = Array.from(els.filtersContainer.querySelectorAll('input[name="trans-type"]:checked')).map(i => i.value);
                state.pagination.current = 1;
                render();
            });
        });
    };

    /**
     * Resuelve las referencias (FAC/REC) de los documentos vinculados via
     * appliedTo (PAYMENT -> FEE) o paidBy (FEE -> PAYMENT). Las transacciones
     * ya cargadas cubren la mayoría de vínculos; los faltantes se buscan en
     * lote y se cachean para no repetir lecturas a Firestore.
     * Transacciones sin appliedTo/paidBy (revisión manual) simplemente no
     * muestran chips.
     */
    const resolveRefs = async () => {
        const byId = new Map(allData.map(t => [t.id, t]));
        const missing = new Set();
        allData.forEach(t => {
            const linkIds = t.type === 'PAYMENT'
                ? (t.appliedTo || [])
                : (t.type === 'FEE' || t.type === 'FINE' ? (t.paidBy || []) : []);
            linkIds.forEach(link => {
                const id = typeof link === 'string' ? link : (link.transactionId || link.paymentId);
                if (id && !byId.has(id) && !linkCache.has(id)) missing.add(id);
            });
        });
        if (missing.size === 0) return;

        const ids = Array.from(missing);
        const snaps = await Promise.all(ids.map(id => Transaction.getById(id).catch(() => null)));
        snaps.forEach((doc, i) => {
            linkCache.set(ids[i], doc);
        });
        render();
    };

    /**
     * Hidrata los chips FAC/REC de la página visible (solo admin).
     *
     * El listado de admin (`/movements`) usa la vista delgada y no trae
     * asignaciones, así que `appliedTo`/`paidBy` llegan vacíos. Se piden una
     * sola vez por página (≤45 ids) al endpoint ligero, se parchea `allData` y
     * se guardan los folios en `linkCache` para no resolver cada chip aparte.
     */
    const hydrateVisibleRefs = async (pageItems) => {
        if (!isAdmin || refsHydrating) return;
        const needsLinks = (t) =>
            (t.type === 'PAYMENT' || t.type === 'FEE' || t.type === 'FINE') &&
            !hydratedLinks.has(t.id) &&
            ((t.type === 'PAYMENT' ? (t.appliedTo || []) : (t.paidBy || [])).length === 0);

        const pending = pageItems.filter(needsLinks);
        if (pending.length === 0) return;

        const ids = pending.map(t => t.id).slice(0, 45);
        ids.forEach(id => hydratedLinks.add(id)); // marca antes: evita duplicados
        refsHydrating = true;

        try {
            const links = await Transaction.getMovementLinks(ids);
            if (links.length === 0) return;

            const byId = new Map(allData.map(t => [t.id, t]));
            for (const link of links) {
                const charge = byId.get(link.chargeId);
                if (charge) {
                    const arr = Array.isArray(charge.paidBy) ? charge.paidBy : [];
                    if (!arr.some(p => p && p.paymentId === link.paymentId)) {
                        charge.paidBy = [...arr, { paymentId: link.paymentId, amount: link.amount }];
                    }
                }
                const payment = byId.get(link.paymentId);
                if (payment) {
                    const arr = Array.isArray(payment.appliedTo) ? payment.appliedTo : [];
                    if (!arr.some(a => a && a.transactionId === link.chargeId)) {
                        payment.appliedTo = [...arr, { transactionId: link.chargeId, amount: link.amount }];
                    }
                }
                // Folios para el chip (sin lecturas extra en resolveRefs).
                if (link.chargeId && link.chargeNumber && !linkCache.has(link.chargeId)) {
                    linkCache.set(link.chargeId, { id: link.chargeId, voucherNumber: link.chargeNumber, type: 'FEE' });
                }
                if (link.paymentId && link.paymentNumber && !linkCache.has(link.paymentId)) {
                    linkCache.set(link.paymentId, { id: link.paymentId, voucherNumber: link.paymentNumber, type: 'PAYMENT' });
                }
            }

            refsHydrating = false;
            render(true);
        } catch (e) {
            console.warn('[TX] No se pudieron cargar los vínculos de la página:', e);
        } finally {
            refsHydrating = false;
        }
    };

    /**
     * Referencias de una transacción: PAYMENT -> facturas (FAC) en appliedTo,
     * FEE/FINE -> recibos (REC) en paidBy. El label visible es el voucherNumber
     * (fallback description / id). Vacío si no hay vínculos.
     */
    const refsFor = (tx, byId) => {
        const refs = [];
        if (tx.type === 'PAYMENT') {
            // Número de recibo propio del pago (píldora verde). El número de
            // factura (FAC) sigue saliendo de `appliedTo` más abajo.
            const receiptNumber = tx.receiptNumber !== undefined ? tx.receiptNumber : tx.voucherNumber;
            if (receiptNumber) {
                refs.push({ id: tx.id, label: receiptNumber, chipClass: 'rec' });
            }
        }
        const links = tx.type === 'PAYMENT'
            ? (tx.appliedTo || [])
            : (tx.type === 'FEE' || tx.type === 'FINE' ? (tx.paidBy || []) : []);
        const chipClass = tx.type === 'PAYMENT' ? 'fac' : 'rec';
        links.forEach(link => {
            const id = typeof link === 'string' ? link : (link.transactionId || link.paymentId);
            if (!id) return;
            const r = linkCache.get(id) || byId.get(id);
            if (r) refs.push({ id, label: r.voucherNumber || r.description || id, chipClass });
        });
        return refs;
    };

    /**
     * Render principal
     */
    const render = (skipFilterUpdate = false) => {
        let dataByDate = state.smartFilter ? applySmartFilter(allData) : [...allData];
        if (state.range.start || state.range.end) {
            // Se filtra sobre `dataByDate`, no sobre `allData`: si se parte de
            // `allData` se descarta el smart filter recien aplicado y las
            // facturas de periodos futuros emitidas con fecha pasada se cuelan
            // en la lista.
            dataByDate = dataByDate.filter(t => {
                const tTime = toTimestamp(t.effectiveDate || t.createdAt);
                // El rango ya lo aplica el Worker; esto es una red de
                // seguridad (el rol residente recibe el ledger completo de su
                // unidad). Una fila sin fecha válida NO se descarta: antes se
                // descartaba en silencio y una fecha mal mapeada vaciaba el
                // módulo entero sin ningún error en consola.
                if (!tTime) {
                    console.warn('[TX] Fila sin fecha válida, se conserva:', t.id, t.type, t.effectiveDate);
                    return true;
                }
                if (state.range.start && tTime < state.range.start) return false;
                if (state.range.end && tTime > state.range.end) return false;
                return true;
            });
        }

        if (!skipFilterUpdate) {
            updateDynamicFilters(dataByDate);
        }

        let filtered = dataByDate;

        if (state.selectedTypes.length > 0) {
            filtered = filtered.filter(t => {
                if (state.selectedTypes.includes('unidentified') && t.status === 'unidentified') return true;
                return state.selectedTypes.includes(t.type);
            });
        }

        if (state.query) {
            const q = state.query.toLowerCase();
            filtered = filtered.filter(t => 
                (t.propertyId || '').toLowerCase().includes(q) || 
                (t.description || '').toLowerCase().includes(q)
            );
        }

        // 3. Balance Neto Inteligente
        const hasRange = state.range.start || state.range.end || state.query || state.selectedTypes.length > 0;
        if (els.sumNet) {
            const label = els.sumNet.previousElementSibling;
            if (!hasRange && allData.length <= 100) {
                els.sumNet.textContent = '--';
                els.sumNet.className = 'summary-value';
                if (label) label.textContent = t('modules.transactions.selectPeriodHint');
            } else {
                const net = filtered.reduce((acc, t) => acc + (Number(t.amount) || 0), 0);
                els.sumNet.textContent = currency(net);
                els.sumNet.className = `summary-value ${net >= 0 ? 'positive' : 'negative'}`;
                if (label) label.textContent = t('modules.transactions.netBalance');
            }
        }

        const startIndex = (state.pagination.current - 1) * state.pagination.perPage;
        const pageItems = filtered.slice(startIndex, startIndex + state.pagination.perPage);

        if (pageItems.length === 0) {
            els.list.innerHTML = `<div style="grid-column: 1/-1; padding: 4rem; text-align: center; color: var(--color-text-secondary);">
                <p>${t('modules.transactions.emptyFilters')}</p>
            </div>`;
            renderPagination(0);
            return;
        }

        const isExpanded = (id) => expandedRows.has(id);

        const byId = new Map(allData.map(t => [t.id, t]));

        els.list.innerHTML = pageItems.map(tx => {
            const isPos = tx.amount > 0;
            const dateObj = new Date(toTimestamp(tx.effectiveDate || tx.createdAt));
            const statusLabel = tx.status === 'unidentified' ? t('modules.transactions.statusPending') : t('modules.transactions.statusVerified');
            const statusClass = tx.status === 'unidentified' ? 'dot-pending' : 'dot-verified';
            const expanded = isExpanded(tx.id);
            const refs = refsFor(tx, byId);

            return `
                <div class="transaction-row-wrapper" data-id="${tx.id}">
                    <div class="transaction-row">
                        <div class="col-date">${dateObj.toLocaleDateString()}</div>
                        <div class="col-desc">
                            <h3>${tx.description || t('modules.transactions.defaultDescription')}</h3>
                            ${tx.type === 'CREDIT_NOTE' && tx.voucherNumber ? `<span class="credit-note-voucher">${tx.voucherNumber}</span>` : ''}
                            <div class="col-status">
                                <span class="status-dot ${statusClass}">● ${statusLabel}</span>
                            </div>
                            ${refs.length ? `
                            <div class="col-refs">
                                ${refs.map(r => `<button type="button" class="ref-chip ${r.chipClass}" data-ref-id="${r.id}" title="${r.label}">${r.label}</button>`).join('')}
                            </div>` : ''}
                        </div>
                        <div class="col-type">
                            <span class="badge badge-${(tx.type || 'fee').toLowerCase()}">${typeLabels[tx.type] || tx.type || t('modules.transactions.typeOther')}</span>
                        </div>
                        <div class="col-prop">${getPropertyLabel(tx)}</div>
                        <div class="col-amount ${isPos ? 'amount-pos' : 'amount-neg'}">
                            ${isPos ? '+' : ''}${currency(tx.amount)}
                        </div>
                        <div class="col-actions">
                            ${!isResident ? `
                            <button class="btn-action btn-receipt" title="Ver Comprobante" data-id="${tx.id}" ${tx.voucherNumber && tx.type !== 'CREDIT_NOTE' ? '' : 'style="display:none"'}>
                                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 24 24">
                                    <path d="M9 12h6m-6 4h6m2 5H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5.586a1 1 0 0 1 .707.293l5.414 5.414a1 1 0 0 1 .293.707V19a2 2 0 0 1-2 2z"/>
                                </svg>
                            </button>` : `
                            <button class="btn-receipt btn-receipt-pill" title="Ver Comprobante" data-id="${tx.id}" ${tx.voucherNumber && tx.type !== 'CREDIT_NOTE' ? '' : 'style="display:none"'}>
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                                    <circle cx="12" cy="12" r="3"/>
                                </svg>
                                ${t('modules.transactions.receiptViewLabel')}
                            </button>`}
                            <button class="btn-action btn-conciliate" title="Conciliar con cargos" data-id="${tx.id}" ${isAdmin && tx.type === 'PAYMENT' && tx.propertyId ? '' : 'style="display:none"'}>
                                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 24 24">
                                    <path d="M21 6H3a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1zm-1 10H4V8h16v8z"/>
                                    <circle cx="12" cy="12" r="2"/>
                                </svg>
                            </button>
                            ${isAdmin && tx.type !== 'CREDIT_NOTE' ? `
                            <button class="btn-action btn-edit" title="Editar" data-id="${tx.id}">
                                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 16 16">
                                    <path d="m13.498.795.149-.149a1.207 1.207 0 1 1 1.707 1.708l-.149.148a1.5 1.5 0 0 1-.059 2.059L4.854 14.854a.5.5 0 0 1-.233.131l-4 1a.5.5 0 0 1-.606-.606l1-4a.5.5 0 0 1 .131-.232l9.642-9.642a.5.5 0 0 0-.642.056L6.854 4.854a.5.5 0 1 1-.708-.708L9.44.854A1.5 1.5 0 0 1 11.5.796a1.5 1.5 0 0 1 1.998-.001"/>
                                </svg>
                            </button>` : ''}
                            ${isAdmin ? `
                            <button class="btn-action btn-delete" title="Eliminar" data-id="${tx.id}">
                                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 16 16">
                                    <path d="M2.5 1a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1H3v9a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V4h.5a1 1 0 0 0 1-1V2a1 1 0 0 0-1-1H10a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1zm3 4a.5.5 0 0 1 .5.5v7a.5.5 0 0 1-1 0v-7a.5.5 0 0 1 .5-.5M8 5a.5.5 0 0 1 .5.5v7a.5.5 0 0 1-1 0v-7A.5.5 0 0 1 8 5m3 .5v7a.5.5 0 0 1-1 0v-7a.5.5 0 0 1 1 0"/>
                                </svg>
                            </button>` : ''}
                        </div>
                    </div>
                    <div class="conciliation-panel ${expanded ? '' : 'hidden'}" data-property-id="${tx.propertyId || ''}">
                        <div class="conciliation-panel-inner">
                            <div class="conciliation-header">
                                <span class="conciliation-title">Conciliar Pago — Unidad ${tx.propertyId || ''}</span>
                                <span class="conciliation-subtitle">Seleccione los cargos que este recibo está pagando</span>
                            </div>
                            <div class="conciliation-debts" data-payment-id="${tx.id}">
                                <p class="conciliation-loading">Cargando deudas pendientes...</p>
                            </div>
                            <div class="conciliation-actions ${expanded ? '' : 'hidden'}">
                                <button class="btn-save-conciliation button principal" data-id="${tx.id}">Guardar Conciliación</button>
                                <button class="btn-cancel-conciliation button secondary" data-id="${tx.id}">Cancelar</button>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        // Botón "Ver Recibo"
        els.list.querySelectorAll('.btn-receipt').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = e.currentTarget.dataset.id;
                let tx = allData.find(item => item.id === id);
                if (tx) showReceiptModal(tx);
                // La fila del listado es una vista delgada sin adjuntos. Si el
                // recibo no trae comprobante, pedimos la ficha completa (1
                // lectura) para que "Ver Recibo" muestre el vínculo al archivo.
                if (tx && !tx.metadata?.receiptURL) {
                    try {
                        const full = await Transaction.getById(id);
                        if (full) showReceiptModal(full);
                    } catch (err) {
                        console.warn('[Transactions] No se pudo cargar la ficha completa del comprobante', err);
                    }
                }
            });
        });

        // Chips de documentos vinculados (FAC/REC): abren el comprobante de la
        // transacción referenciada, igual que el botón "Ver Comprobante".
        els.list.querySelectorAll('.ref-chip').forEach(chip => {
            chip.addEventListener('click', async (e) => {
                e.stopPropagation();
                const refId = chip.dataset.refId;
                let refTx = allData.find(item => item.id === refId) || linkCache.get(refId);
                // Los chips hidratados solo traen id/folio (sin monto ni fecha):
                // el comprobante necesita la transacción completa.
                if (refTx && refTx.type && refTx.amount === undefined) {
                    try {
                        const full = await Transaction.getById(refId);
                        if (full) {
                            linkCache.set(refId, full);
                            refTx = full;
                        }
                    } catch (err) {
                        console.warn('[TX] No se pudo cargar el comprobante vinculado:', refId, err);
                    }
                }
                if (refTx && refTx.type) showReceiptModal(refTx);
            });
        });

        // Botón "Conciliar"
        els.list.querySelectorAll('.btn-conciliate').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = e.currentTarget.dataset.id;
                toggleConciliation(id);
            });
        });

        // Botón "Guardar Conciliación"
        els.list.querySelectorAll('.btn-save-conciliation').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = e.currentTarget.dataset.id;
                saveConciliation(id);
            });
        });

        // Botón "Cancelar" dentro del panel
        els.list.querySelectorAll('.btn-cancel-conciliation').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = e.currentTarget.dataset.id;
                closeConciliation(id);
            });
        });

        // Re-asignar eventos de acción
        els.list.querySelectorAll('.btn-edit').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = e.currentTarget.dataset.id;
                window.router.navigate(`/dashboard/transactions/${id}`, 'dashboard');
            });
        });

        els.list.querySelectorAll('.btn-delete').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const id = e.currentTarget.dataset.id;
                if (confirm(t('modules.transactions.deleteConfirm'))) {
                    try {
                        await Transaction.delete(id);
                        allData = allData.filter(item => item.id !== id);
                        render(true);
                    } catch (err) {
                        alert(t('modules.transactions.deleteError') + err.message);
                    }
                }
            });
        });

        // Cargar deudas en paneles ya expandidos (después de render)
        expandedRows.forEach(id => {
            const wrapper = els.list.querySelector(`.transaction-row-wrapper[data-id="${id}"]`);
            if (wrapper) loadDebtsForPanel(wrapper, id);
        });

        renderPagination(filtered.length);

        // Chips FAC/REC: la vista de admin no recibe las asignaciones en el
        // listado, así que se piden aparte solo para esta página.
        hydrateVisibleRefs(pageItems);
    };

    const renderPagination = (totalItems) => {
        const totalPages = Math.ceil(totalItems / state.pagination.perPage);
        if (totalPages <= 1) { els.pagination.innerHTML = ''; return; }

        let html = `
            <button class="pg-btn ${state.pagination.current === 1 ? 'disabled' : ''}" data-page="${state.pagination.current - 1}" ${state.pagination.current === 1 ? 'disabled' : ''}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
            </button>
        `;

        html += `<button class="pg-btn ${state.pagination.current === 1 ? 'active' : ''}" data-page="1">1</button>`;
        
        if (state.pagination.current > 3) {
            html += `<span style="color: var(--color-gurkha-300); display: flex; align-items: center; padding: 0 0.25rem;">...</span>`;
        }

        for (let i = Math.max(2, state.pagination.current - 1); i <= Math.min(totalPages - 1, state.pagination.current + 1); i++) {
            html += `<button class="pg-btn ${state.pagination.current === i ? 'active' : ''}" data-page="${i}">${i}</button>`;
        }

        if (state.pagination.current < totalPages - 2) {
            html += `<span style="color: var(--color-gurkha-300); display: flex; align-items: center; padding: 0 0.25rem;">...</span>`;
        }

        if (totalPages > 1) {
            html += `<button class="pg-btn ${state.pagination.current === totalPages ? 'active' : ''}" data-page="${totalPages}">${totalPages}</button>`;
        }

        html += `
            <button class="pg-btn ${state.pagination.current === totalPages ? 'disabled' : ''}" data-page="${state.pagination.current + 1}" ${state.pagination.current === totalPages ? 'disabled' : ''}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
            </button>
        `;

        els.pagination.innerHTML = html;
        els.pagination.querySelectorAll('.pg-btn:not(.disabled)').forEach(btn => btn.addEventListener('click', (e) => {
            state.pagination.current = parseInt(e.currentTarget.dataset.page);
            render(true);
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }));
    };

    // =============================================
    //  CONCILIATION (cross-reference PAYMENT ↔ charges)
    // =============================================

    const toggleConciliation = (id) => {
        const wrapper = els.list.querySelector(`.transaction-row-wrapper[data-id="${id}"]`);
        if (!wrapper) return;

        if (expandedRows.has(id)) {
            closeConciliation(id);
        } else {
            expandedRows.add(id);
            wrapper.classList.add('expanded');
            const panel = wrapper.querySelector('.conciliation-panel');
            panel.classList.remove('hidden');
            const actions = panel.querySelector('.conciliation-actions');
            if (actions) actions.classList.remove('hidden');
            loadDebtsForPanel(wrapper, id);
        }
    };

    // Deja el panel como recién creado: sin tarjetas, sin token de carga previo
    // y sin el `appliedTo` del pago en memoria. Así, al reabrir, siempre se
    // consulta el ledger de nuevo en vez de reusar el estado del guardado.
    const resetDebtsPanel = (container) => {
        if (!container) return;
        container._loadToken = (container._loadToken || 0) + 1; // invalida fetch en vuelo
        container._knownDebtIds = null;
        container.innerHTML = '';
    };

    const closeConciliation = (id) => {
        expandedRows.delete(id);
        const wrapper = els.list.querySelector(`.transaction-row-wrapper[data-id="${id}"]`);
        if (!wrapper) return;
        wrapper.classList.remove('expanded');
        const panel = wrapper.querySelector('.conciliation-panel');
        if (panel) {
            panel.classList.add('hidden');
            const actions = panel.querySelector('.conciliation-actions');
            if (actions) actions.classList.add('hidden');
            resetDebtsPanel(panel.querySelector('.conciliation-debts'));
        }
        const tx = allData.find(item => item.id === id);
        if (tx) delete tx.appliedTo;
    };

    const loadDebtsForPanel = async (wrapper, paymentId) => {
        const tx = allData.find(item => item.id === paymentId);
        if (!tx || !tx.propertyId) return;

        const panel = wrapper.querySelector('.conciliation-panel');
        const debtsContainer = panel?.querySelector('.conciliation-debts');
        if (!debtsContainer) return;

        debtsContainer.innerHTML = '<p class="conciliation-loading">Cargando deudas pendientes...</p>';
        debtsContainer._knownDebtIds = new Set();
        const loadToken = (debtsContainer._loadToken || 0) + 1;
        debtsContainer._loadToken = loadToken;

        try {
            // En D1 el listado no trae `appliedTo`; se recupera junto con los
            // cargos desde el ledger. Se guarda en `tx` para que el guardado
            // (saveConciliation) sepa cuáles vínculos ya existían.
            const { debts, appliedTo, voucherByPayment } = await Transaction.getPaymentReconciliation(tx.propertyId, tx.id);
            if (loadToken !== debtsContainer._loadToken) return;
            tx.appliedTo = appliedTo;
            renderDebtsInPanel(debtsContainer, debts, tx, voucherByPayment);
        } catch (e) {
            if (loadToken !== debtsContainer._loadToken) return;
            console.error('[TX] Error loading debts for conciliation:', e);
            debtsContainer.innerHTML = '<p class="conciliation-empty">Error al cargar deudas</p>';
        }
    };

    const renderDebtsInPanel = (container, debts, paymentTx, voucherByPayment = {}) => {
        const paymentAmount = Math.abs(Number(paymentTx.amount) || 0);
        const appliedById = new Map(
            (paymentTx.appliedTo || [])
                .filter(a => a && a.transactionId)
                .map(a => [a.transactionId, a])
        );
        const partialOf = t('modules.conciliation.partialOf');

        // Normaliza cada cargo: monto pendiente real + lo que este pago ya le aplicó.
        // `fullAmount` es lo que el cargo consume si se selecciona por completo.
        const items = debts.map(debt => {
            // `getPendingDebts` ya devuelve el pendiente cruzando `paidBy` con el
            // `appliedTo` de los pagos; usar `pendingAmount` aquí resucitaría un
            // residual fantasma cuando ese caché quedó viejo.
            const paidSum = (debt.paidBy || []).reduce((sum, p) => sum + (Number(p?.amount) || 0), 0);
            const basePending = debt.pending != null
                ? Math.abs(Number(debt.pending) || 0)
                : (debt.pendingAmount != null
                    ? Math.abs(Number(debt.pendingAmount) || 0)
                    : Math.max(0, Math.abs(Number(debt.amount) || 0) - paidSum));
            const applied = appliedById.get(debt.id);
            let linkedAmount = applied ? Math.abs(Number(applied.amount) || 0) : 0;

            // Compatibilidad con vínculos antiguos sin `amount`: se recupera de
            // `paidBy` y, como último recurso, del propio cargo.
            if (applied && linkedAmount <= 0) {
                const paidBy = (debt.paidBy || []).find(p => p && p.paymentId === paymentTx.id);
                linkedAmount = Math.abs(Number(paidBy?.amount) || 0);
            }
            if (applied && linkedAmount <= 0) {
                linkedAmount = Math.min(basePending || Math.abs(Number(debt.amount) || 0), paymentAmount);
            }

            // Pagos de OTROS recibos que también cubren esta factura: señal de
            // sobre-aplicación (error humano). Se muestran como píldora.
            const otherPaid = (debt.paidBy || [])
                .filter(p => p && p.paymentId && p.paymentId !== paymentTx.id)
                .map(p => ({ paymentId: p.paymentId, amount: Math.abs(Number(p.amount) || 0) }));
            const otherTotal = otherPaid.reduce((sum, p) => sum + p.amount, 0);
            const invoiceTotal = Math.abs(Number(debt.amount) || 0);

            return {
                id: debt.id,
                description: debt.description || 'Cargo sin descripción',
                voucherNumber: debt.voucherNumber || `Cargo ${debt.id.slice(0, 6)}`,
                basePending,
                fullAmount: basePending + linkedAmount,
                selected: !!applied,
                amount: applied ? linkedAmount : 0,
                otherPaid,
                otherTotal,
                invoiceTotal
            };
        });

        const totalSelected = () => items
            .filter(item => item.selected)
            .reduce((sum, item) => sum + item.amount, 0);

        // Todos los cargos que conoce el panel (visibles o no en este momento).
        // Permite distinguir un vínculo desmarcado de un vínculo huérfano al guardar.
        container._knownDebtIds = new Set(items.map(item => item.id));

        // La consulta ya se hizo al abrir el panel. A partir de aquí las tarjetas
        // se construyen UNA vez y solo se ocultan/muestran al marcar cargos: así
        // las transiciones CSS pueden animar entrada y salida sin recrear el DOM
        // ni volver a consultar Firestore.
        container.innerHTML = '';

        const emptyEl = document.createElement('p');
        emptyEl.className = 'conciliation-empty';
        emptyEl.textContent = 'La unidad no tiene cargos pendientes';
        emptyEl.hidden = items.length > 0;
        container.appendChild(emptyEl);

        if (items.length === 0) return;

        const cardById = new Map();

        const update = () => {
            const remaining = Math.max(0, paymentAmount - totalSelected());
            let anyVisible = false;

            items.forEach(item => {
                const card = cardById.get(item.id);
                if (!card) return;

                // Mientras quede saldo se muestran todos los cargos por conciliar;
                // si el pago quedó totalmente asignado, solo los ya vinculados.
                const show = item.selected || remaining > 0;
                const isPartial = item.selected && item.amount < item.fullAmount - 0.005;

                // Si otros pagos ya cubren esta factura, el monto se desglosa para
                // evidenciar la sobre-aplicación: "$13.00 + $15.00 de $15.00".
                const amountLabel = item.otherTotal > 0
                    ? `$${item.amount.toFixed(2)} + $${item.otherTotal.toFixed(2)} ${partialOf} $${item.invoiceTotal.toFixed(2)}`
                    : (isPartial
                        ? `$${item.amount.toFixed(2)} ${partialOf} $${item.fullAmount.toFixed(2)}`
                        : `$${item.fullAmount.toFixed(2)}`);
                const dataAmount = item.selected ? item.amount : item.fullAmount;

                card.classList.toggle('selected', item.selected);
                card.dataset.amount = dataAmount.toFixed(2);
                card.querySelector('.conciliation-debt-amount').textContent = amountLabel;
                card.querySelector('input[type="checkbox"]').checked = item.selected;

                // Píldora de sobre-aplicación: recibo(s) que ya pagan esta factura.
                const flagEl = card.querySelector('.conciliation-debt-flag');
                if (flagEl) {
                    if (item.otherTotal > 0) {
                        const pills = item.otherPaid.map(p => {
                            const num = voucherByPayment[p.paymentId] || String(p.paymentId).split('_').pop();
                            return `REC #${num} +$${p.amount.toFixed(2)}`;
                        }).join('  ·  ');
                        // Solo es SOBRE-pago si la suma supera la factura. Si entre
                        // dos recibos la cubren justa (p. ej. $13 + $2 de $15), es
                        // un pago compartido: no hay nada que corregir.
                        const totalAppliedNow = item.amount + item.otherTotal;
                        const overpaid = totalAppliedNow > item.invoiceTotal + 0.005;
                        flagEl.textContent = `${overpaid ? 'Sobrepagada' : 'También la paga'} — ${pills}`;
                        flagEl.classList.toggle('shared', !overpaid);
                        flagEl.hidden = false;
                    } else {
                        flagEl.hidden = true;
                        flagEl.classList.remove('shared');
                    }
                }

                card.hidden = !show;
                if (show) anyVisible = true;
            });

            emptyEl.hidden = anyVisible;
        };

        items.forEach(item => {
            const card = document.createElement('div');
            card.className = 'conciliation-debt-card';
            card.dataset.transactionId = item.id;
            card.innerHTML = `
                <div class="conciliation-debt-check">
                    <input type="checkbox">
                    <span class="check-indicator">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12"></polyline>
                        </svg>
                    </span>
                </div>
                <div class="conciliation-debt-info">
                    <span class="conciliation-debt-title">${item.description}</span>
                    <span class="conciliation-debt-flag" hidden></span>
                    <span class="conciliation-debt-voucher">${item.voucherNumber}</span>
                </div>
                <span class="conciliation-debt-amount"></span>
            `;

            card.addEventListener('click', (e) => {
                e.preventDefault();
                if (item.selected) {
                    item.selected = false;
                    item.amount = 0;
                } else {
                    const available = Math.max(0, paymentAmount - totalSelected());
                    if (available <= 0) return;
                    // Si el cargo supera el saldo disponible se aplica un abono
                    // parcial; el resto queda pendiente para otro pago.
                    item.selected = true;
                    item.amount = Math.min(item.fullAmount, available);
                }
                update();
            });

            cardById.set(item.id, card);
            container.appendChild(card);
        });

        update();
    };

    const showPanelError = (container, message) => {
        if (!container) return;
        let el = container.querySelector('.conciliation-error');
        if (!el) {
            el = document.createElement('p');
            el.className = 'conciliation-error';
            container.prepend(el);
        }
        el.textContent = message;
    };

    const saveConciliation = async (paymentId) => {
        const tx = allData.find(item => item.id === paymentId);
        if (!tx) return;

        const wrapper = els.list.querySelector(`.transaction-row-wrapper[data-id="${paymentId}"]`);
        if (!wrapper) return;

        const panel = wrapper.querySelector('.conciliation-panel');
        const debtsContainer = panel?.querySelector('.conciliation-debts');
        if (!debtsContainer) return;

        const selected = Array.from(debtsContainer.querySelectorAll('.conciliation-debt-card.selected')).map(card => ({
            transactionId: card.dataset.transactionId,
            amount: parseFloat(card.dataset.amount || '0'),
            description: card.querySelector('.conciliation-debt-title')?.textContent || ''
        }));

        // El panel conoce todos los cargos de la unidad (aunque algunos queden
        // ocultos al no quedar saldo). Los vínculos a cargos conocidos que el
        // usuario desmarcó se liberan; los huérfanos (cargo eliminado o de otra
        // unidad) se preservan por id para no perderlos al guardar.
        const knownIds = debtsContainer._knownDebtIds instanceof Set
            ? debtsContainer._knownDebtIds
            : new Set(
                Array.from(debtsContainer.querySelectorAll('.conciliation-debt-card')).map(c => c.dataset.transactionId)
            );
        const oldAppliedTo = tx.appliedTo || [];
        const preserved = oldAppliedTo.filter(a => a && a.transactionId && !knownIds.has(a.transactionId));
        const newAppliedTo = [...preserved, ...selected];

        const newIds = new Set(newAppliedTo.map(a => a.transactionId).filter(Boolean));
        const releaseIds = oldAppliedTo.map(a => a.transactionId).filter(id => id && !newIds.has(id));

        try {
            // Reconciliación AUTO-REPARABLE (modelo): hace `upsert` por `paymentId` y
            // deriva `pendingAmount` de `paidBy`. Re-guardar repara cargos que
            // quedaron sin `paidBy`, aunque el `appliedTo` ya los listara.
            await Transaction.reconcileCharges({
                paymentId,
                propertyId: tx.propertyId,
                links: newAppliedTo,
                releaseIds,
                appliedTo: newAppliedTo
            });

            // Cerrar limpia el panel (y borra `tx.appliedTo`): se repone con lo
            // guardado antes de repintar.
            closeConciliation(paymentId);
            tx.appliedTo = newAppliedTo;
            hydratedLinks.clear(); // los vínculos cambiaron: rehidratar la página
            render(true);
            showToast('Conciliación guardada correctamente', 'success');

            // Refresco real desde el servidor (1 lectura): los chips y montos de
            // la fila no quedan viejos hasta recargar la página.
            try {
                const { debts, appliedTo } = await Transaction.getPaymentReconciliation(tx.propertyId, tx.id);
                tx.appliedTo = appliedTo;
                const byId = new Map(allData.map(item => [item.id, item]));
                for (const debt of debts) {
                    const charge = byId.get(debt.id);
                    if (!charge) continue;
                    if (debt.pendingAmount !== undefined) charge.pendingAmount = debt.pendingAmount;
                    if (Array.isArray(debt.paidBy)) charge.paidBy = debt.paidBy;
                }
                render(true);
            } catch (refreshErr) {
                console.warn('[TX] No se pudo refrescar la fila tras conciliar:', refreshErr);
            }
        } catch (err) {
            console.error('[TX] Error saving conciliation:', err);
            showPanelError(debtsContainer, 'Error al guardar conciliación: ' + err.message);
            showToast('Error al guardar conciliación: ' + err.message, 'error');
        }
    };

    const showToast = (message, type = 'success') => {
        let container = document.getElementById('toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'toast-container';
            document.body.appendChild(container);
        }
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.textContent = message;
        container.appendChild(toast);
        setTimeout(() => { toast.remove(); }, 5000);
    };

    const setPreset = async (val) => {
        const now = new Date();
        const nowMs = now.getTime();
        const y = now.getFullYear();
        const m = now.getMonth();
        const startOfToday = new Date(y, m, now.getDate()).getTime();

        // Todos los presets son rangos de FECHA (cuando ocurrio el movimiento),
        // no de periodo facturado: el filtro dice "transacciones hechas entre
        // estas fechas". El corte superior siempre es el instante actual, para
        // no arrastrar facturas de periodos futuros.
        let start = null;
        let end = nowMs;

        switch (val) {
            case 'today': start = startOfToday; break;
            case 'yesterday': start = startOfToday - 86400000; end = startOfToday - 1; break;
            case 'last7days': start = startOfToday - (7 * 86400000); break;
            case 'last30days': start = startOfToday - (30 * 86400000); break;
            case 'thisMonth': start = new Date(y, m, 1).getTime(); break;
            case 'lastMonth':
                start = new Date(y, m - 1, 1).getTime();
                end = new Date(y, m, 0, 23, 59, 59, 999).getTime();
                break;
            case 'last3months': start = new Date(y, m - 3, 1).getTime(); break;
            case 'last6months': start = new Date(y, m - 6, 1).getTime(); break;
            case 'thisYear': start = new Date(y, 0, 1).getTime(); break;
            case 'lastYear':
                start = new Date(y - 1, 0, 1).getTime();
                end = new Date(y - 1, 11, 31, 23, 59, 59, 999).getTime();
                break;
            case 'all': start = null; end = nowMs; break;
            default: return;
        }

        state.range = { start, end };

        expandedRows.clear();
        conciliationDataCache.clear();
        hydratedLinks.clear(); // `allData` se recarga: los vínculos se piden otra vez

        state.smartFilter = val !== 'all';

        els.list.innerHTML = `<div style="text-align: center; padding: 4rem;">${t('modules.transactions.loadingDb')}</div>`;
        allData = isAdmin
            ? await Transaction.getByDateRange(state.range.start, state.range.end)
            : await loadResidentTransactions();

        state.pagination.current = 1;
        state.selectedTypes = []; 
        render();
        resolveRefs();
    };

    els.search?.addEventListener('input', (e) => { 
        state.query = e.target.value; 
        state.pagination.current = 1;
        render(true);
    });

    els.datePreset?.addEventListener('change', (e) => {
        if (e.target.value === 'custom') els.customContainer.classList.remove('hidden');
        else { els.customContainer.classList.add('hidden'); setPreset(e.target.value); }
    });

    els.btnApply?.addEventListener('click', async () => {
        if (!els.start?.value || !els.end?.value) return;
        state.range.start = toTimestamp(els.start.value);
        state.range.end = toTimestamp(els.end.value);
        els.list.innerHTML = `<div style="text-align: center; padding: 4rem;">${t('modules.transactions.loadingDb')}</div>`;
        expandedRows.clear();
        conciliationDataCache.clear();
        hydratedLinks.clear();
        state.smartFilter = false;
        allData = isAdmin ? await Transaction.getByDateRange(state.range.start, state.range.end) : await loadResidentTransactions();
        state.pagination.current = 1;
        state.selectedTypes = [];
        render();
        resolveRefs();
    });

    try {
        els.list.innerHTML = `<div style="text-align: center; padding: 4rem;">${t('modules.transactions.loadingDb')}</div>`;
        const now = new Date();
        // Vista inicial por rol.
        //
        // Admin: del inicio del mes anterior hasta ahora. Tiene sentido porque
        // el ledger del condominio son ~13.000 asientos y "todo" multiplica las
        // peticiones al Worker.
        //
        // Residente: historial COMPLETO de su unidad. `loadResidentTransactions()`
        // ya trae el ledger entero (unos cientos de filas) y filtra en memoria,
        // asi que recortar por fecha solo esconde sus propios movimientos: un
        // residente que no paga desde julio veia unicamente las facturas de
        // octubre y noviembre, sin un solo pago, y parecia que el modulo estaba
        // roto. El selector arranca en "Todas" para que el rango visible sea el
        // que de verdad se esta aplicando.
        state.range = isAdmin
            ? {
                start: new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(),
                end: now.getTime()
            }
            : { start: null, end: now.getTime() };
        hydratedLinks.clear();
        if (isAdmin) {
            allData = await Transaction.getByDateRange(state.range.start, state.range.end);
        } else {
            allData = await loadResidentTransactions();
            if (els.datePreset) els.datePreset.value = 'all';
        }
        render();
        resolveRefs();
    } catch (err) {
        console.error(err);
        els.list.innerHTML = `<div>${t('modules.transactions.loadError')}</div>`;
    }

    // --- RECEIPT MODAL ---
    const receiptModal = document.getElementById('receipt-modal');
    const receiptBody = document.getElementById('receipt-body');
    const receiptPhysical = document.getElementById('receipt-physical-body');
    const receiptModalContent = receiptModal?.querySelector('.receipt-modal-content');
    const receiptClose = document.getElementById('receipt-modal-close');
    const btnPrint = document.getElementById('btn-print-receipt');

    // Cambia de pestaña y aplica el modo "recibo físico" (proporción más ancha que alta)
    const setReceiptTab = (tabName) => {
        receiptModal.querySelectorAll('.receipt-tab').forEach(tb => tb.classList.toggle('active', tb.dataset.tab === tabName));
        receiptModal.querySelectorAll('.receipt-panel').forEach(panel => panel.classList.toggle('active', panel.dataset.panel === tabName));
        if (receiptModalContent) receiptModalContent.classList.toggle('physical-mode', tabName === 'physical');
    };

    // El modal vive anidado en el wrapper del módulo; para imprimir correctamente
    // (la regla @media print usa body > *:not(#receipt-modal)) se teleporta a body
    // mientras está abierto. position:fixed mantiene su posición visual intacta.
    let receiptModalParent = null;
    const teleportReceiptModal = () => {
        if (!receiptModal || receiptModalParent || receiptModal.parentElement === document.body) return;
        receiptModalParent = receiptModal.parentElement;
        document.body.appendChild(receiptModal);
    };
    const restoreReceiptModal = () => {
        if (!receiptModal || !receiptModalParent) return;
        receiptModalParent.appendChild(receiptModal);
        receiptModalParent = null;
    };

    /**
     * Sección de documentos vinculados en el comprobante:
     * PAYMENT -> facturas cubiertas (appliedTo); FEE/FINE -> recibos que lo pagaron (paidBy).
     * Resuelve el voucherNumber en lote vía linkCache/allData o getDoc on-demand.
     * Sin vínculos (pago sin conciliar) no se renderiza sección.
     */
    const buildAppliedSection = async (tx) => {
        const links = tx.type === 'PAYMENT'
            ? (tx.appliedTo || [])
            : (tx.type === 'FEE' || tx.type === 'FINE' ? (tx.paidBy || []) : []);
        if (!links.length) return '';

        const byId = new Map(allData.map(item => [item.id, item]));
        const missing = [];
        links.forEach(link => {
            const id = typeof link === 'string' ? link : (link.transactionId || link.paymentId);
            if (id && !byId.has(id) && !linkCache.has(id)) missing.push(id);
        });
        if (missing.length) {
            const snaps = await Promise.all(missing.map(id => Transaction.getById(id).catch(() => null)));
            snaps.forEach((doc, i) => {
                linkCache.set(missing[i], doc);
            });
        }

        const title = tx.type === 'PAYMENT'
            ? t('modules.transactions.receiptAppliedTitle')
            : t('modules.transactions.receiptPaidByTitle');

        const rows = links.map(link => {
            const id = typeof link === 'string' ? link : (link.transactionId || link.paymentId);
            const r = linkCache.get(id) || byId.get(id);
            const label = (r && (r.voucherNumber || r.description))
                || (typeof link === 'object' && (link.voucherNumber || link.description))
                || id
                || '';
            const amount = (typeof link === 'object' && Number(link.amount))
                || (r ? Math.abs(Number(r.amount) || 0) : 0);
            const desc = (typeof link === 'object' && link.description) || (r ? r.description : '') || '';
            return `
                <div class="receipt-applied-row">
                    <div class="receipt-applied-info">
                        <span class="receipt-applied-voucher">${label}</span>
                        ${desc ? `<span class="receipt-applied-desc">${desc}</span>` : ''}
                    </div>
                    <span class="receipt-applied-amount">$${amount.toFixed(2)}</span>
                </div>
            `;
        }).join('');

        return `
            <div class="receipt-applied">
                <div class="receipt-applied-title">${title}</div>
                ${rows}
            </div>
        `;
    };

    /**
     * Recibo con formato físico (solo pagos). Se delega en core/receipt.js para
     * que residentes y administradores vean la MISMA información de la transacción.
     */
    const buildPhysicalReceipt = (tx, absAmount) =>
        buildPhysicalReceiptHtml({ tx, appConfig: contexto?.data?.appConfig || {} });

    const showReceiptModal = async (tx) => {
        if (!receiptModal || !receiptBody) return;
        const isCharge = (tx.amount || 0) < 0;
        const absAmount = Math.abs(tx.amount || 0);
        const dateObj = tx.effectiveDate?.toDate?.() || new Date(tx.effectiveDate || tx.createdAt?.toDate?.());
        const voucherTypeLabel = tx.voucherType === 'FAC' ? t('modules.transactions.receiptFactura') : tx.voucherType === 'REC' ? t('modules.transactions.receiptRecibo') : t('modules.transactions.receiptVoucher');

        const appliedSection = await buildAppliedSection(tx);
        const receiptURL = tx.metadata?.receiptURL || tx.metadata?.receiptUrl;

        receiptBody.innerHTML = `
            <div class="receipt-title-area">
                <h3>${voucherTypeLabel}</h3>
                <div class="receipt-subtitle">${tx.metadata?.bankReference || tx.voucherNumber || ''}</div>
            </div>
            <div class="receipt-row">
                <span class="receipt-label">${t('modules.transactions.receiptDate')}</span>
                <span class="receipt-value">${dateObj.toLocaleDateString()}</span>
            </div>
            <div class="receipt-row">
                <span class="receipt-label">${t('modules.transactions.receiptUnit')}</span>
                <span class="receipt-value">${getPropertyLabel(tx)}</span>
            </div>
            <div class="receipt-row">
                <span class="receipt-label">${t('modules.transactions.receiptConcept')}</span>
                <span class="receipt-value">${tx.description || ''}</span>
            </div>
            <div class="receipt-row">
                <span class="receipt-label">${t('modules.transactions.receiptType')}</span>
                <span class="receipt-value">${typeLabels[tx.type] || tx.type || ''}</span>
            </div>
            <div class="receipt-row">
                <span class="receipt-label">${t('modules.transactions.receiptStatus')}</span>
                <span class="receipt-value">${tx.status === 'verified' ? t('modules.transactions.statusVerified') : t('modules.transactions.statusPending')}</span>
            </div>
            <div class="receipt-amount-large ${isCharge ? 'negative' : 'positive'}">
                ${isCharge ? '-' : '+'}$${absAmount.toFixed(2)}
            </div>
            ${tx.period ? `<div class="receipt-row"><span class="receipt-label">${t('modules.transactions.receiptPeriod')}</span><span class="receipt-value">${tx.period}</span></div>` : ''}
            ${tx.pendingAmount ? `<div class="receipt-row"><span class="receipt-label">${t('modules.transactions.receiptPending')}</span><span class="receipt-value">$${Math.abs(tx.pendingAmount).toFixed(2)}</span></div>` : ''}
            ${appliedSection}
            ${receiptURL ? `
            <div class="receipt-attachment">
                <div class="receipt-attachment-title">${t('modules.transactions.receiptAttachment')}</div>
                <div class="receipt-attachment-content">
                    <div class="receipt-no-attachment">${t('modules.transactions.receiptNoAttachment')}</div>
                </div>
            </div>` : `
            <div class="receipt-no-attachment">${t('modules.transactions.receiptNoAttachment')}</div>`}
        `;

        // Comprobante adjunto (imagen/PDF del pago)
        const receiptAttachment = receiptBody.querySelector('.receipt-attachment-content');
        if (receiptAttachment && receiptURL) {
            const isPdf = /\.pdf$/i.test(decodeURIComponent(receiptURL).split('?')[0]);
            if (isPdf) {
                receiptAttachment.innerHTML = `
                    <button type="button" class="receipt-pdf-link">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                            <circle cx="12" cy="12" r="3"/>
                        </svg>
                        ${t('modules.transactions.receiptOpenPdf')}
                    </button>`;
                receiptAttachment.querySelector('.receipt-pdf-link').addEventListener('click', () => {
                    const win = window.open('', '_blank');
                    if (!win) return;
                    getAuthObjectURL(receiptURL).then((blobUrl) => {
                        win.location = blobUrl;
                    }).catch((err) => {
                        win.close();
                        console.error('Error al cargar comprobante', err);
                        receiptAttachment.innerHTML = `<div class="receipt-no-attachment">${t('modules.transactions.receiptAttachmentError')}</div>`;
                    });
                });
            } else {
                const img = document.createElement('img');
                getAuthObjectURL(receiptURL).then((blobUrl) => {
                    receiptAttachment.innerHTML = '';
                    img.src = blobUrl;
                    receiptAttachment.appendChild(img);
                }).catch((err) => {
                    console.error('Error al cargar comprobante', err);
                    receiptAttachment.innerHTML = `<div class="receipt-no-attachment">${t('modules.transactions.receiptAttachmentError')}</div>`;
                });
            }
        }

        // Panel "Formato físico": solo pagos (recibo de pago)
        const isPayment = tx.type === 'PAYMENT';
        const physicalTab = receiptModal.querySelector('.receipt-tab[data-tab="physical"]');
        if (physicalTab) physicalTab.classList.toggle('hidden', !isPayment);
        if (receiptPhysical) {
            receiptPhysical.innerHTML = isPayment ? await buildPhysicalReceipt(tx, absAmount) : '';
        }

        // Restablecer a la pestaña "Comprobante"
        setReceiptTab('current');

        receiptModal.classList.remove('hidden');
        teleportReceiptModal();
    };

    receiptModal?.querySelectorAll('.receipt-tab').forEach(tab => {
        tab.addEventListener('click', () => setReceiptTab(tab.dataset.tab));
    });

    const closeReceiptModal = () => {
        receiptModal.classList.add('hidden');
        restoreReceiptModal();
    };

    receiptClose?.addEventListener('click', closeReceiptModal);
    receiptModal?.addEventListener('click', (e) => { if (e.target === receiptModal) closeReceiptModal(); });
    btnPrint?.addEventListener('click', () => window.print());

    // Cerrar el comprobante al navegar: así el modal no "traba" la vista de
    // transacciones. Captura para ejecutarse antes del router y cerrar de inmediato.
    const closeOnNavigate = (e) => {
        if (e.target.closest && e.target.closest('[data-view]')) closeReceiptModal();
    };
    const onKeydown = (e) => { if (e.key === 'Escape') closeReceiptModal(); };
    document.addEventListener('click', closeOnNavigate, true);
    document.addEventListener('keydown', onKeydown);

    return () => {
        document.removeEventListener('click', closeOnNavigate, true);
        document.removeEventListener('keydown', onKeydown);
        restoreReceiptModal();
    };
}
