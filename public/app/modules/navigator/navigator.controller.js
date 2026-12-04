import { router } from '/router.js';
import { db, collection, query, where, onSnapshot } from '../../core/firebase.js';
import { isD1, d1PendingCounts, d1UnreadNotificationCount } from '../../core/api.js';
import { getInternalPath, getFriendlyPath, t } from '../../core/i18n.js';
import { getAuthObjectURL } from '../../core/r2.js';
import { injectIcons } from '../../utils/icons.js';
import { isModuleAllowed, moduleForPath } from '../../core/accessControl.js';

export default async function navigator(contexto) {
  console.log("Ejecutando inicialización del 'navigator' dinámico.");
  const permissions = contexto.data.permissions;
  const user = contexto.data.user;
  const config = contexto.data.appConfig;

  // --- Clase Interna Modular para Notificaciones ---
  class NotificationManager {
    constructor() {
      this.watchers = new Map(); 
      this.counts = new Map();   
    }

    registerWatcher(name, firestoreQuery, callback) {
      if (this.watchers.has(name)) return;
      const unsubscribe = onSnapshot(firestoreQuery, (snapshot) => {
        this.counts.set(name, snapshot.size);
        callback(this.getTotal());
      }, (error) => {
        console.warn(`⚠️ Error en antena '${name}':`, error.message);
      });
      this.watchers.set(name, unsubscribe);
    }

    getTotal() {
      return Array.from(this.counts.values()).reduce((a, b) => a + b, 0);
    }

    destroy() {
      this.watchers.forEach(unsub => unsub());
      this.watchers.clear();
      this.counts.clear();
      if (this._d1Interval) {
        clearInterval(this._d1Interval);
        this._d1Interval = null;
      }
    }
  }

  const notifier = new NotificationManager();

  // --- Referencias a Elementos del DOM ---
  const navList = document.getElementById("nav-list");
  const buttonMenu = document.getElementById("button-menu");
  const navLogo = document.getElementById("nav-logo");
  const navAppName = document.getElementById("nav-app-name");

  if (!navList || !buttonMenu) {
      console.warn("Elementos del navegador no encontrados.");
      return;
  }

  /**
   * Renderiza el branding (Logo y Nombre)
   */
  const renderBranding = () => {
    if (!config.branding) return;
    const hasLogo = !!config.branding.logoUrl;
    const hasText = !!config.branding.appName;

    // Exclusión: imagen > texto > nada
    if (navLogo) navLogo.classList.toggle('hidden', !hasLogo);
    if (navAppName) navAppName.classList.toggle('hidden', hasLogo || !hasText);

    // Texto (solo si no hay imagen)
    if (hasText && !hasLogo && navAppName) {
      const nameParts = config.branding.appName.split(' ');
      navAppName.innerHTML = nameParts.length > 1
        ? `${nameParts[0]}<br>${nameParts.slice(1).join(' ')}`
        : config.branding.appName;
    }

    // Imagen
    if (hasLogo && navLogo) {
      navLogo.alt = config.branding.appName || "App Logo";
      getAuthObjectURL(config.branding.logoUrl).then((blobUrl) => {
        if (blobUrl && navLogo) navLogo.src = blobUrl;
      }).catch(() => {
        // Mantiene el logo por defecto ya cargado en el HTML
      });
    }
  };

  /**
   * Inyecta los iconos SVG mediante la utilidad centralizada con caché en memoria.
   */
  const handleIcons = async (container = document) => {
    await injectIcons(container);
  };

  /**
   * Renderiza el menú basado en la configuración y roles
   */
  const renderMenu = async () => {
    const sidebarConfig = config.navigation?.sidebar || [];
    const userRole = permissions.role;
    const accessControl = config.accessControl;

    let html = '';

    sidebarConfig.forEach(group => {
      // Verificar si el rol del usuario tiene permiso para este grupo
      if (group.roles && !group.roles.includes(userRole) && !permissions.isAdmin) return;

      // Filtrar los ítems por la matriz de módulos. Los grupos contenedores
      // (con ítems) no se ocultan por su propia ruta; se ocultan si quedan
      // vacíos, para no perder submenús como "Acceso".
      const items = (group.items || []).filter(item => {
        if (item.roles && !item.roles.includes(userRole) && !permissions.isAdmin) return false;
        return isModuleAllowed(accessControl, userRole, moduleForPath(item.path));
      });

      const hasItems = items.length > 0;
      const groupModuleAllowed = isModuleAllowed(accessControl, userRole, moduleForPath(group.path));
      if (!hasItems && !groupModuleAllowed) return;
      if ((group.items || []).length > 0 && !hasItems) return;
      // Si la ruta del grupo no es visible pero sí un submenú (p. ej. Seguridad
      // dentro de Servicios), el encabezado lleva al primer ítem permitido.
      const groupPath = groupModuleAllowed ? group.path : items[0].path;

      html += `
        <li class="menu-divider" id="${group.id}">
          <a href="${getFriendlyPath(groupPath)}" data-view="dashboard">
            <div class="icon-slot" data-icon="${group.icon}"></div>
            <span>${t(group.labelKey)}</span>
          </a>
        </li>
      `;

      if (hasItems) {
        html += `<div class="dropdown">`;
        items.forEach(item => {
          html += `
            <li class="menu-item">
              <a href="${getFriendlyPath(item.path)}" data-view="dashboard">
                <div class="icon-slot-sm" data-icon="${item.icon}"></div>
                <span>${t(item.labelKey)}</span>
              </a>
            </li>
          `;
        });
        html += `</div>`;
      }
    });

    navList.innerHTML = html;
    await handleIcons(navList);
    syncActiveRoute();
    attachEvents();
    initNotifiers();
  };

  const syncActiveRoute = () => {
    const currentInternalPath = getInternalPath(window.location.pathname);
    const dividers = navList.querySelectorAll(".menu-divider");
    const allLinks = navList.querySelectorAll("a[href]");
    const dropdownLinks = navList.querySelectorAll(".dropdown a");
    
    // Limpiar estados previos
    dividers.forEach(el => el.classList.remove("selected"));
    dropdownLinks.forEach(el => el.classList.remove("dropdown-selected"));

    allLinks.forEach(link => {
      const linkPath = getInternalPath(new URL(link.href).pathname);
      if (linkPath === currentInternalPath) {
        // 1. Resaltar el link específico si está en un dropdown
        if (link.closest('.dropdown')) {
          link.classList.add("dropdown-selected");
        }

        // 2. Resaltar (y abrir) el divisor padre
        const parentDivider = link.closest(".menu-divider") || 
                             link.closest(".dropdown")?.previousElementSibling;
        
        if (parentDivider && parentDivider.classList.contains("menu-divider")) {
          parentDivider.classList.add("selected");
        }
      }
    });
  };

  /**
   * Manejador de eventos para el cambio de ruta global
   */
  const onRouteChanged = () => {
    console.log("Navigator: Sincronizando ruta activa...");
    syncActiveRoute();
  };

  const handleDividerClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    
    const divider = e.currentTarget;
    const isDesktop = window.matchMedia("(min-width: 768px)");
    const link = divider.querySelector('a');
    
    if (isDesktop.matches) {
      // En escritorio, solo abrimos/cerramos el acordeón. El enlace es 'inerte'.
      divider.classList.toggle("selected");
      return;
    }

    // --- LÓGICA MÓVIL ---
    if (link && link.href) {
      const targetPath = new URL(link.href).pathname;
      const currentPath = window.location.pathname;

      // Evitamos navegar si ya estamos en el mismo sitio (evita parpadeos y recargas)
      if (getInternalPath(targetPath) === getInternalPath(currentPath)) {
        console.log("Navigator: Ya estamos en esta ruta, ignorando navegación.");
        return;
      }

      router.navigate(targetPath, link.dataset.view);
    }
  };

  /**
   * Cierra el menú desplegable en móvil
   */
  const closeMobileMenu = () => {
    if (buttonMenu.classList.contains('open')) {
      buttonMenu.classList.remove('open');
    }
  };

  const attachEvents = () => {
    const dividers = navList.querySelectorAll(".menu-divider");
    dividers.forEach((divider) => {
      divider.addEventListener("click", handleDividerClick);
    });

    // Auto-cierre al hacer clic en cualquier sub-item (Dropdown)
    const subLinks = navList.querySelectorAll(".menu-item a");
    subLinks.forEach(link => {
      link.addEventListener("click", () => {
        closeMobileMenu();
      });
    });

    // Escuchamos el evento global del router
    window.addEventListener('app:route-changed', onRouteChanged);
  };

  const initNotifiers = () => {
    const notificationElement = document.getElementById('nav-notifications');
    if (!notificationElement) return;

    const updateBadge = (total) => {
      notificationElement.classList.toggle('has-updates', total > 0);
    };

    if (!permissions.isAdmin) {
      if (isD1()) {
        // Residentes: punto rojo si hay notificaciones posteriores a su
        // ultima lectura. El admin conserva el conteo de pendientes por revisar.
        const poll = async () => {
          try {
            updateBadge(await d1UnreadNotificationCount());
          } catch (error) {
            console.warn('⚠️ Error al consultar notificaciones (D1):', error.message);
          }
        };
        poll();
        notifier._d1Interval = setInterval(poll, 60000);
      }
      return;
    }

    if (permissions.isAdmin) {
      if (isD1()) {
        // D1 no tiene onSnapshot: se usa polling. Cada minuto se consultan los
        // pendientes y se actualiza el badge. El intervalo se limpia en destroy().
        const poll = async () => {
          try {
            const c = await d1PendingCounts();
            updateBadge(c.memberships + c.services + c.payments);
          } catch (error) {
            console.warn('⚠️ Error al consultar pendientes (D1):', error.message);
          }
        };
        poll();
        notifier._d1Interval = setInterval(poll, 60000);
        return;
      }

      notifier.registerWatcher('memberships', query(
        collection(db, "membershipRequests"), 
        where("status", "==", "pending")
      ), updateBadge);
      
      notifier.registerWatcher('services', query(
        collection(db, "serviceRequests"), 
        where("status", "==", "pending_approval")
      ), updateBadge);

      // Reportes de pago esperando revisión: avisa al admin con el mismo
      // punto rojo que las vinculaciones y las solicitudes de servicio.
      notifier.registerWatcher('payments', query(
        collection(db, "paymentNotifications"),
        where("status", "==", "pending_verification")
      ), updateBadge);
    }
  };

  const handleMenuButtonClick = () => {
    buttonMenu.classList.toggle('open');
  };

  buttonMenu.addEventListener("click", handleMenuButtonClick);

  // Ejecutar render inicial
  renderBranding();
  await renderMenu();

  // --- Limpieza ---
  return () => {
    console.log("Limpiando listeners del 'navigator'.");
    notifier.destroy();
    window.removeEventListener('app:route-changed', onRouteChanged);
    buttonMenu.removeEventListener("click", handleMenuButtonClick);
    const dividers = navList.querySelectorAll(".menu-divider");
    dividers.forEach((divider) => {
      divider.removeEventListener("click", handleDividerClick);
    });
  };
}