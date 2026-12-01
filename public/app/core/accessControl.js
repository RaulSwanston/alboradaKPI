/**
 * accessControl.js
 *
 * Aplica la matriz de visibilidad de módulos de `appConfig.accessControl`.
 * Es solo presentación: la autorización efectiva de cada operación sigue en el
 * Worker. Si la matriz no define un rol o está desactivada (`enforce: false`),
 * se conserva el comportamiento anterior.
 */

/** Rutas de navegación -> módulo visual. */
const ROUTE_MODULES = {
  '/dashboard/resumen': 'financialSummary',
  '/dashboard/gastos-generales': 'generalExpenses',
  '/dashboard/transactions': 'transactions',
  '/dashboard/events': 'calendar',
  '/dashboard/properties': 'properties',
  '/dashboard/profile': 'profile',
  '/dashboard/requests': 'services',
  '/services': 'services',
  '/services-new': 'services',
  '/residents': 'residents',
  '/import-residents': 'residents',
  '/import-properties': 'properties',
  '/dashboard/providers': 'providers',
  '/dashboard/notifications': 'notificationsFeed',
  '/dashboard/payments/report': 'paymentReport',
  '/dashboard/payments/history': 'paymentHistory',
  '/dashboard/payments/pending': 'paymentApproval',
  '/dashboard/estado-cuenta': 'financialSummary',
  '/acceso': 'acceso',
  '/dashboard/config': 'configManager',
  '/docs': 'docs'
};

/** Módulos de flujo de acceso que nunca deben ocultarse por la matriz. */
const ALWAYS_ALLOWED_MODULES = new Set(['login', 'signup', 'recovery', 'emailVerification', '404']);

/** Carpeta del controlador -> módulo visual. */
const FOLDER_MODULES = {
  financialSummary: 'financialSummary',
  summary: 'financialSummary',
  generalExpenses: 'generalExpenses',
  transactions: 'transactions',
  'transactions-detail': 'transactions',
  calendar: 'calendar',
  properties: 'properties',
  propertyDetail: 'financialSummary',
  profile: 'profile',
  residencyRequest: 'profile',
  services: 'services',
  servicesDetail: 'services',
  servicesNew: 'services',
  serviceApproval: 'services',
  residents: 'residents',
  newResidents: 'residents',
  importResidents: 'residents',
  adminMembership: 'residents',
  providers: 'providers',
  notificationsFeed: 'notificationsFeed',
  paymentReport: 'paymentReport',
  paymentHistory: 'paymentHistory',
  paymentApproval: 'paymentApproval',
  accesoResidente: 'acceso',
  accesoGuardia: 'acceso',
  configManager: 'configManager',
  navigator: 'navigator',
  topbar: 'topbar',
  breadcrumbs: 'breadcrumbs',
  hero: 'hero',
  quickActions: 'quickActions',
  recentActivity: 'recentActivity',
  apexCharts: 'apexCharts',
  docs: 'docs'
};

function normalizePath(path) {
  const clean = String(path || '').split('?')[0].split('#')[0].replace(/\/+$/, '');
  return clean || '/';
}

export function moduleForPath(path) {
  const clean = normalizePath(path);
  if (ROUTE_MODULES[clean]) return ROUTE_MODULES[clean];
  const match = Object.keys(ROUTE_MODULES)
    .filter((route) => clean === route || clean.startsWith(`${route}/`))
    .sort((a, b) => b.length - a.length)[0];
  return match ? ROUTE_MODULES[match] : null;
}

export function moduleForControllerPath(path) {
  const match = /\/modules\/([^/]+)\//.exec(String(path || ''));
  if (!match) return null;
  return FOLDER_MODULES[match[1]] ?? match[1];
}

/**
 * @param {object|null} accessControl - appConfig.accessControl
 * @param {string} role - rol efectivo de la SPA
 * @param {string|null} moduleKey - módulo a comprobar
 * @returns {boolean} true si el módulo puede mostrarse
 */
export function isModuleAllowed(accessControl, role, moduleKey) {
  if (!moduleKey) return true;
  if (ALWAYS_ALLOWED_MODULES.has(moduleKey)) return true;
  if (!accessControl || typeof accessControl !== 'object') return true;
  // Solo se aplica cuando la matriz lo pide explícitamente. Una configuración
  // antigua sin `enforce` conserva la visibilidad anterior.
  if (accessControl.enforce !== true) return true;

  const roleConfig = accessControl.roles?.[role];
  // Sin configuración para el rol se mantiene la visibilidad anterior.
  if (!roleConfig) return true;

  const allowed = roleConfig.allowedModules;
  if (!Array.isArray(allowed)) return true;
  if (allowed.includes('*')) return true;
  return allowed.includes(moduleKey);
}
