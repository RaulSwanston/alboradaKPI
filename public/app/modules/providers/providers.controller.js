import Vendor from "../../models/Vendor.js";

/**
 * providers.controller.js
 *
 * Directorio de proveedores del condominio: a quién le paga la administración
 * (seguridad, corte de hierba, internet...). No es el catálogo de servicios que
 * se cobra a los residentes (eso vive en `services`).
 *
 * El admin crea y edita la ficha; los gastos pueden referenciar al proveedor,
 * pero nunca es obligatorio (ver transactions-detail).
 */

const money = (value) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(Number(value) || 0));

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));

const initials = (name) => {
  const parts = String(name || "?").trim().split(/\s+/);
  return ((parts[0]?.[0] || "?") + (parts[1]?.[0] || "")).toUpperCase();
};

/** Fecha epoch ms -> `YYYY-MM-DD` para <input type="date"> (sin mover el día). */
const toDateInput = (ms) => {
  if (ms == null) return "";
  const d = new Date(Number(ms));
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
};

/** `YYYY-MM-DD` -> epoch ms (UTC, mismo día que eligió el usuario). */
const fromDateInput = (value) => {
  if (!value) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
};

/** Contrato legible: "01/2026 – 12/2026", "desde 01/2026" o "hasta 12/2026". */
const formatContract = (start, end) => {
  const fmt = (ms) => {
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
  };
  if (start != null && end != null) return `${fmt(start)} – ${fmt(end)}`;
  if (start != null) return `desde ${fmt(start)}`;
  if (end != null) return `hasta ${fmt(end)}`;
  return "";
};

export default async function providersController(contexto) {
  // La ruta ya está protegida por el router, pero el módulo también se defiende
  // (navegación programática o caché del router).
  if (contexto?.data?.permissions?.isAdmin !== true) {
    console.warn("[Providers] Acceso denegado: se requiere rol admin.");
    if (window.router?.navigate) window.router.navigate("/dashboard/resumen", "dashboard");
    else window.location.href = "/dashboard/resumen";
    return;
  }

  const listContainer = document.getElementById("providers-list-container");
  const countEl = document.getElementById("providers-count");
  const activeCountEl = document.getElementById("providers-active-count");
  const toastEl = document.getElementById("providers-toast");
  if (!listContainer) return;

  // Modal de alta/edición
  const overlay = document.getElementById("provider-modal-overlay");
  const modalTitle = document.getElementById("provider-modal-title");
  const form = document.getElementById("provider-form");
  const formError = document.getElementById("provider-form-error");
  const saveBtn = document.getElementById("provider-save");
  const fields = {
    id: document.getElementById("provider-id"),
    name: document.getElementById("provider-name"),
    service: document.getElementById("provider-service"),
    amount: document.getElementById("provider-amount"),
    contactName: document.getElementById("provider-contact"),
    phone: document.getElementById("provider-phone"),
    email: document.getElementById("provider-email"),
    contractStart: document.getElementById("provider-start"),
    contractEnd: document.getElementById("provider-end"),
    notes: document.getElementById("provider-notes")
  };

  // Modal de desactivación
  const deleteOverlay = document.getElementById("provider-delete-overlay");
  const deleteName = document.getElementById("provider-delete-name");
  const deleteConfirm = document.getElementById("provider-delete-confirm");

  let allVendors = [];
  let searchQuery = "";
  let editingId = null;
  let pendingDeleteId = null;
  let toastTimer = null;
  let saving = false;

  const showToast = (message) => {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200);
  };

  const render = () => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? allVendors.filter((v) =>
          [v.name, v.service, v.contactName, v.phone, v.email]
            .some((field) => String(field || "").toLowerCase().includes(q))
        )
      : allVendors;

    if (countEl) countEl.textContent = String(allVendors.length);
    if (activeCountEl) activeCountEl.textContent = String(allVendors.filter((v) => v.active).length);

    if (allVendors.length === 0) {
      listContainer.innerHTML = `
        <div class="providers-empty">
          <p class="providers-empty-title">Aún no hay proveedores registrados.</p>
          <p class="providers-empty-text">Registra aquí a quién le paga el condominio: seguridad, corte de hierba, internet, reparaciones…</p>
          <button type="button" class="btn-new-provider" data-action="new">Nuevo proveedor</button>
        </div>`;
      return;
    }

    if (filtered.length === 0) {
      listContainer.innerHTML = `
        <div class="providers-empty">
          <p class="providers-empty-title">No se encontraron proveedores.</p>
          <p class="providers-empty-text">Prueba con otro nombre, servicio o teléfono.</p>
        </div>`;
      return;
    }

    listContainer.innerHTML = filtered.map((v) => {
      const contract = formatContract(v.contractStart, v.contractEnd);
      const chips = [
        v.amount != null ? money(v.amount) : "",
        v.phone || "",
        v.email || ""
      ].filter(Boolean);

      return `
        <article class="provider-card ${v.active ? "" : "is-inactive"}" data-id="${escapeHtml(v.id)}">
          <div class="provider-avatar">${escapeHtml(initials(v.name))}</div>
          <div class="provider-info">
            <div class="provider-title-row">
              <h3>${escapeHtml(v.name)}</h3>
              ${v.active ? "" : '<span class="provider-badge-inactive">Inactivo</span>'}
            </div>
            ${v.service ? `<p class="provider-service">${escapeHtml(v.service)}</p>` : ""}
            ${chips.length ? `<div class="provider-meta">${chips.map((c) => `<span class="provider-chip">${escapeHtml(c)}</span>`).join("")}</div>` : ""}
            ${contract ? `<p class="provider-contract">Contrato: ${escapeHtml(contract)}</p>` : ""}
            <p class="provider-paid">Pagado: ${money(v.paid)}</p>
          </div>
          <div class="provider-actions">
            <button type="button" class="provider-action" data-action="edit" title="Editar" aria-label="Editar ${escapeHtml(v.name)}">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>
            </button>
            ${v.active
              ? `<button type="button" class="provider-action danger" data-action="deactivate" title="Desactivar" aria-label="Desactivar ${escapeHtml(v.name)}">
                   <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                 </button>`
              : `<button type="button" class="provider-action" data-action="reactivate" title="Reactivar" aria-label="Reactivar ${escapeHtml(v.name)}">
                   <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                 </button>`}
          </div>
        </article>`;
    }).join("");
  };

  const load = async () => {
    try {
      listContainer.innerHTML = '<div class="loading-text" style="grid-column: 1/-1;">Cargando proveedores...</div>';
      allVendors = await Vendor.getAll();
      render();
    } catch (error) {
      console.error("[Providers] Error al cargar:", error);
      listContainer.innerHTML = '<div class="providers-empty"><p class="providers-empty-title">Error al cargar los proveedores.</p></div>';
    }
  };

  // --- Alta / edición -------------------------------------------------------

  const openForm = (vendor = null) => {
    editingId = vendor?.id ?? null;
    if (modalTitle) modalTitle.textContent = vendor ? "Editar proveedor" : "Nuevo proveedor";
    if (formError) formError.classList.add("hidden");
    form?.reset();

    fields.id.value = vendor?.id ?? "";
    fields.name.value = vendor?.name ?? "";
    fields.service.value = vendor?.service ?? "";
    fields.amount.value = vendor?.amount != null ? Number(vendor.amount).toFixed(2) : "";
    fields.contactName.value = vendor?.contactName ?? "";
    fields.phone.value = vendor?.phone ?? "";
    fields.email.value = vendor?.email ?? "";
    fields.contractStart.value = toDateInput(vendor?.contractStart);
    fields.contractEnd.value = toDateInput(vendor?.contractEnd);
    fields.notes.value = vendor?.notes ?? "";

    overlay?.classList.remove("hidden");
    document.body.classList.add("provider-modal-open");
    fields.name?.focus();
  };

  const closeForm = () => {
    overlay?.classList.add("hidden");
    document.body.classList.remove("provider-modal-open");
    editingId = null;
  };

  const submitForm = async (event) => {
    event.preventDefault();
    if (saving) return;

    const name = fields.name.value.trim();
    if (!name) {
      if (formError) {
        formError.textContent = "El nombre es obligatorio.";
        formError.classList.remove("hidden");
      }
      fields.name.focus();
      return;
    }

    const contractStart = fromDateInput(fields.contractStart.value);
    const contractEnd = fromDateInput(fields.contractEnd.value);
    if (contractStart != null && contractEnd != null && contractEnd < contractStart) {
      if (formError) {
        formError.textContent = "La fecha de fin no puede ser anterior al inicio.";
        formError.classList.remove("hidden");
      }
      return;
    }

    const amountRaw = fields.amount.value.trim();
    const payload = {
      name,
      service: fields.service.value.trim() || null,
      amountCents: amountRaw ? Math.round(Number(amountRaw) * 100) : null,
      contactName: fields.contactName.value.trim() || null,
      phone: fields.phone.value.trim() || null,
      email: fields.email.value.trim() || null,
      contractStart,
      contractEnd,
      notes: fields.notes.value.trim() || null
    };

    saving = true;
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "Guardando..."; }
    try {
      if (editingId) {
        await Vendor.update(editingId, payload);
        showToast("Proveedor actualizado correctamente.");
      } else {
        await Vendor.create(payload);
        showToast("Proveedor registrado correctamente.");
      }
      closeForm();
      await load();
    } catch (error) {
      console.error("[Providers] Error al guardar:", error);
      if (formError) {
        formError.textContent = error?.message || "No se pudo guardar el proveedor.";
        formError.classList.remove("hidden");
      }
    } finally {
      saving = false;
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = "Guardar"; }
    }
  };

  // --- Desactivar / reactivar ----------------------------------------------

  const openDelete = (vendor) => {
    pendingDeleteId = vendor.id;
    if (deleteName) deleteName.textContent = vendor.name;
    deleteOverlay?.classList.remove("hidden");
    document.body.classList.add("provider-modal-open");
    deleteConfirm?.focus();
  };

  const closeDelete = () => {
    deleteOverlay?.classList.add("hidden");
    if (!overlay || overlay.classList.contains("hidden")) document.body.classList.remove("provider-modal-open");
    pendingDeleteId = null;
  };

  const confirmDelete = async () => {
    if (!pendingDeleteId) return;
    const id = pendingDeleteId;
    deleteConfirm.disabled = true;
    try {
      await Vendor.deactivate(id);
      closeDelete();
      await load();
      showToast("Proveedor desactivado. Sus gastos históricos se conservan.");
    } catch (error) {
      console.error("[Providers] Error al desactivar:", error);
      showToast("No se pudo desactivar el proveedor.");
    } finally {
      deleteConfirm.disabled = false;
    }
  };

  const reactivate = async (vendor) => {
    try {
      await Vendor.update(vendor.id, { active: true });
      await load();
      showToast("Proveedor reactivado.");
    } catch (error) {
      console.error("[Providers] Error al reactivar:", error);
      showToast("No se pudo reactivar el proveedor.");
    }
  };

  // --- Eventos --------------------------------------------------------------

  const onSearch = (event) => {
    searchQuery = event.detail?.query || "";
    render();
  };

  const onKeyDown = (event) => {
    if (event.key !== "Escape") return;
    if (overlay && !overlay.classList.contains("hidden")) closeForm();
    if (deleteOverlay && !deleteOverlay.classList.contains("hidden")) closeDelete();
  };

  const onListClick = (event) => {
    const actionBtn = event.target.closest("[data-action]");
    if (!actionBtn) return;
    const action = actionBtn.dataset.action;
    if (action === "new") { openForm(); return; }

    const card = actionBtn.closest(".provider-card");
    const vendor = allVendors.find((v) => v.id === card?.dataset.id);
    if (!vendor) return;

    if (action === "edit") openForm(vendor);
    else if (action === "deactivate") openDelete(vendor);
    else if (action === "reactivate") reactivate(vendor);
  };

  const onOverlayClick = (event) => {
    if (event.target === overlay) closeForm();
    if (event.target === deleteOverlay) closeDelete();
  };

  document.addEventListener("app:search", onSearch);
  document.addEventListener("keydown", onKeyDown);
  document.getElementById("btn-new-provider")?.addEventListener("click", () => openForm());
  document.getElementById("provider-modal-close")?.addEventListener("click", closeForm);
  document.getElementById("provider-cancel")?.addEventListener("click", closeForm);
  document.getElementById("provider-delete-close")?.addEventListener("click", closeDelete);
  document.getElementById("provider-delete-cancel")?.addEventListener("click", closeDelete);
  deleteConfirm?.addEventListener("click", confirmDelete);
  form?.addEventListener("submit", submitForm);
  overlay?.addEventListener("click", onOverlayClick);
  deleteOverlay?.addEventListener("click", onOverlayClick);
  listContainer.addEventListener("click", onListClick);

  await load();

  return () => {
    document.removeEventListener("app:search", onSearch);
    document.removeEventListener("keydown", onKeyDown);
    listContainer.removeEventListener("click", onListClick);
    overlay?.removeEventListener("click", onOverlayClick);
    deleteOverlay?.removeEventListener("click", onOverlayClick);
    document.body.classList.remove("provider-modal-open");
    clearTimeout(toastTimer);
  };
}
