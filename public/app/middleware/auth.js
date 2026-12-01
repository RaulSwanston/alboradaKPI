import { auth, db, doc, getDoc, signOut, waitForAuth } from '../core/firebase.js';
import { createUserProfile } from "../models/Profile.js";
import { getAuthMethod } from "../models/Authentication.js";
import Property from '../models/Property.js';
import AppConfig from "../models/AppConfig.js";
import { isD1, d1GetUserSession } from "../core/api.js";
import { appConfig } from '../core/appConfig.js';
import { loadTranslations } from '../core/i18n.js';

/**
 * sessionGuard (Middleware para el Router)
 * Orquesta el flujo de acceso: Auth -> Email -> isActive -> Rol
 */
export const sessionGuard = async (contexto) => {
  // --- Capa de Configuración Dinámica (Estrategia de Fusión) ---
  // Iniciamos con la configuración local por defecto como base sólida
  let currentConfig = { ...appConfig };

  try {
    if (isD1()) {
      const cloud = await AppConfig.get();
      if (cloud) {
        currentConfig = { ...currentConfig, ...cloud };
        localStorage.setItem('gph_app_config', JSON.stringify(currentConfig));
      } else {
        const cached = localStorage.getItem('gph_app_config');
        if (cached) currentConfig = JSON.parse(cached);
      }
    } else {
      const configDoc = await getDoc(doc(db, "appConfig", "app"));
      if (configDoc.exists()) {
        // FUSIONAMOS: La nube sobreescribe los campos que tenga (ej: stats)
        // pero preserva lo que no tenga (ej: navigation, accessControl)
        currentConfig = { ...currentConfig, ...configDoc.data() };
        localStorage.setItem('gph_app_config', JSON.stringify(currentConfig));
      } else {
        // Si no hay nube, intentamos recuperar del caché local
        const cached = localStorage.getItem('gph_app_config');
        if (cached) currentConfig = JSON.parse(cached);
      }
    }
  } catch (error) {
    // Modo offline: Usamos localStorage o nos quedamos con el default del archivo JS
    console.log("Modo offline: Cargando configuración desde caché.");
    const cached = localStorage.getItem('gph_app_config');
    if (cached) currentConfig = JSON.parse(cached);
  }

  contexto.data.appConfig = currentConfig;

  // Aseguramos que las traducciones estén cargadas
  const lang = contexto.data.appConfig.systemDefaults?.language || 'es';
  await loadTranslations(lang);

  const user = await waitForAuth();

  if (!user) {
    console.warn("No hay sesión activa. Redirigiendo a /login");
    window.location.href = '/login';
    return false;
  }

  // 1. Cargar Datos de Identidad
  const idTokenResult = await user.getIdTokenResult();
  let profile;
  if (isD1()) {
    try {
      profile = await d1GetUserSession(user);
    } catch (error) {
      if (error?.code === 'ACCOUNT_ACCESS_DISABLED') {
        await signOut(auth);
        localStorage.removeItem('gph_app_config');
        window.location.href = '/login?reason=access_disabled';
        return false;
      }
      throw error;
    }
  } else {
    const userDocRef = doc(db, "users", user.uid);
    let userDoc = await getDoc(userDocRef);

    // Si el usuario no tiene documento en Firestore, lo creamos
    if (!userDoc.exists()) {
      await createUserProfile(user);
      userDoc = await getDoc(userDocRef);
    }

    profile = userDoc.data();
  }

  // 2. Construir ficha de identidad con roles de plataforma y membresía separados.
  contexto.data.user = user;
  // En Firestore legacy no había separación de ámbitos: `role: admin` era el
  // único indicador. En D1 manda el claim o `platform_roles`.
  const legacyFirestoreAdmin = !isD1() && profile.role === 'admin';
  const isPlatformAdmin = profile.platformAdminDenied !== true
    && (!!idTokenResult.claims.admin || profile.platformRole === 'admin' || legacyFirestoreAdmin);
  const isCondominiumAdmin = profile.membershipStatus === 'active'
    && ['owner', 'admin'].includes(profile.membershipRole);
  // `isAdmin` es la capacidad de administrar el negocio (plataforma o
  // condominio). `isPlatformAdmin` queda separado para los controles globales.
  const isAdmin = isPlatformAdmin || isCondominiumAdmin;
  const effectiveRole = isAdmin ? 'admin' : (profile.role || 'pending');

  contexto.data.userProfile = {
    ...profile,
    role: effectiveRole,
    photoUrl: profile.photoUrl || profile.photoURL || user.photoURL // Normalización
  };
  // 2b. Método de autenticación (ficha de identidad): password / google.com
  const authMethod = getAuthMethod(user);
  contexto.data.permissions = {
    isEmailVerified: user.emailVerified,
    isActive: profile.isActive === true,
    isAdmin,
    isPlatformAdmin,
    isCondominiumAdmin,
    isResident: (profile.propertyIds && profile.propertyIds.length > 0),
    isSecurity: effectiveRole === 'security',
    role: effectiveRole,
    signInProviderIds: authMethod.providerIds,
    hasPasswordProvider: authMethod.hasPasswordProvider,
    hasGoogleProvider: authMethod.hasGoogleProvider,
    isGoogleOnlySignIn: authMethod.isGoogleOnlySignIn
  };

  // 3. Determinar la Unidad Activa
  // Fuente de verdad: profile.propertyIds (admin y residente). Unidad por defecto:
  // la guardada en localStorage si sigue siendo válida, si no la primera.
  const propertyIds = profile.propertyIds || [];
  const storedProperty = localStorage.getItem('gph_active_property');
  const activePropertyId = propertyIds.includes(storedProperty)
    ? storedProperty
    : (propertyIds[0] || null);
  contexto.data.activePropertyId = activePropertyId;

  if (activePropertyId) {
    try {
      const activeProperty = await Property.getById(activePropertyId);
      contexto.data.property = activeProperty;
    } catch (error) {
      console.error("[sessionGuard] Error al cargar unidad activa:", error);
      contexto.data.property = null;
    }
  } else {
    contexto.data.property = null;
  }

  // 4. Lógica de Redirección e Intercepción Dinámica
  const path = window.location.pathname;

  // --- Caso A: Email no verificado ---
  if (!user.emailVerified && path !== '/login' && path !== '/signup') {
    contexto.data.forcedView = 'auth/verify-email';
  } 
  // --- Caso B: Redirección Inteligente por Rol / Estado ---
  // Si está verificado pero NO es admin y NO tiene propiedad asignada, su lugar es 'Perfil'
  else if (!contexto.data.permissions.isAdmin && !contexto.data.permissions.isResident) {
    // El guardia de seguridad aterriza en su escáner de QR, no en el perfil.
    if (contexto.data.permissions.isSecurity && path.startsWith('/dashboard/') && !path.startsWith('/dashboard/profile')) {
      console.log("Guardia de seguridad: redirigiendo a /acceso.");
      window.location.href = '/acceso';
      return false;
    }
    // Si intenta entrar a cualquier ruta del dashboard financiero, lo mandamos al Perfil
    if (path.startsWith('/dashboard/resumen') || path.startsWith('/dashboard/transactions')) {
      console.log("Usuario sin propiedad asignada. Redirigiendo a Perfil.");
      window.location.href = '/dashboard/profile';
      return false;
    }
  }

  return true;
};

/**
 * initSessionUI
 * Inicializa la UI común basándose en los permisos ya cargados en el contexto.
 */
export async function initSessionUI(contexto) {
  const { user, permissions } = contexto.data;
  if (!user) return;

  const logoutButton = document.getElementById('logoutButton');
  if (logoutButton) {
    logoutButton.onclick = async () => {
      await signOut(auth);
      window.location.href = '/';
    };
  }

  const welcomeMessage = document.getElementById('welcome-message');
  if (welcomeMessage) {
    welcomeMessage.textContent = `Hola, ${user.displayName || user.email.split('@')[0]}`;
  }

  document.querySelectorAll('[data-role-required="admin"]')
    .forEach(el => el.classList.toggle('hidden', !permissions.isAdmin));
  const canManageConfig = permissions.isPlatformAdmin === true || permissions.isCondominiumAdmin === true;
  document.querySelectorAll('[data-role-required="config-admin"]')
    .forEach(el => el.classList.toggle('hidden', !canManageConfig));
  
  document.querySelectorAll('[data-role-required="resident"]')
    .forEach(el => el.classList.toggle('hidden', !permissions.isResident));

  document.querySelectorAll('[data-role-required="security"]')
    .forEach(el => el.classList.toggle('hidden', !permissions.isSecurity));
}

/**
 * adminGuard (Middleware para el Router)
 * Protege rutas de administración: permite el acceso solo a usuarios con
 * rol admin (basado en custom claim). Debe correr DESPUÉS de sessionGuard,
 * que es quien popula contexto.data.permissions.
 * @returns {boolean} false si el acceso es denegado (detiene la navegación).
 */
export const adminGuard = (contexto) => {
  const isAdmin = contexto?.data?.permissions?.isAdmin === true;
  if (!isAdmin) {
    console.warn("Acceso denegado: se requiere rol admin.");
    window.location.href = '/dashboard/resumen';
    return false;
  }
  return true;
};

export const configManagerGuard = (contexto) => {
  const permissions = contexto?.data?.permissions;
  const canManageConfig = permissions?.isPlatformAdmin === true || permissions?.isCondominiumAdmin === true;
  if (!canManageConfig) {
    console.warn('Acceso denegado: se requiere administración del condominio o de plataforma.');
    window.location.href = permissions?.isResident ? '/dashboard/resumen' : '/dashboard/profile';
    return false;
  }
  return true;
};

/**
 * accessGuard (Middleware para el Router)
 * Decide qué pantalla del módulo "Acceso" se renderiza según el rol.
 * Debe correr DESPUÉS de sessionGuard, que es quien popula contexto.data.permissions.
 *
 * - `security` (guardia): solo escanea QR -> vista de guardia.
 * - admin/owner/resident/guest: crean y administran pases -> vista de residente.
 *
 * Se apoya en el desvío dinámico del router (`contexto.data.forcedView`) para
 * cargar únicamente el módulo que corresponde. Así el guardia nunca descarga
 * el módulo de residente ni viceversa.
 * @returns {boolean} false si el acceso es denegado (detiene la navegación).
 */
export const accessGuard = (contexto) => {
  // Si sessionGuard ya forzó una vista (ej. verificación de email), se respeta.
  if (contexto?.data?.forcedView) return true;

  const permissions = contexto?.data?.permissions;
  const role = permissions?.role;

  if (role === 'security') {
    contexto.data.forcedView = 'dashboard/acceso-guardia';
    return true;
  }

  const canManagePasses = permissions?.isAdmin === true
    || role === 'owner'
    || role === 'resident'
    || role === 'guest';

  if (canManagePasses) return true;

  console.warn("Acceso denegado: el rol no tiene acceso al módulo de visitas.");
  window.location.href = '/dashboard/profile';
  return false;
};
