# Arquitectura y Flujos de Operación

## Modelo de Funcionamiento
La aplicación es una plataforma de servicios con dos interfaces:
- **Admin Panel:** Gestión total (conceptos, aprobación, reportes).
- **Portal Residente:** Autogestión (estado de cuenta, catálogo de servicios, pagos).
- **Perfil Híbrido:** Un usuario puede ser residente y proveedor.

## Flujos Clave
- **Solicitud de Servicio:** Configuración -> Solicitud -> Registro -> Aprobación -> Generación de cargo.
- **Generación de Cuota Mensual:** Automatizada mediante Cloud Function (ejecución mensual).

## Configuración Dinámica (appConfig)
- **Fuente de Verdad:** Firestore (`appConfig/app`).
- **Prioridad de Carga:** `localStorage` -> objeto por defecto en `appConfig.js`.
- **Estrategia:** Inyección de configuración en `contexto.data` para acceso síncrono.

## Sincronización Global y Cierre Financiero
- **Proceso `recalculateAllBalances`:** Método manual de cierre contable.
    - Concilia saldos de todas las unidades.
    - Actualiza caché global (`stats`) en Firestore.
- **Eficiencia:** Lectura única masiva, procesamiento en memoria del navegador.

## Gestión de Usuarios y Roles
- Los roles de membresía del condominio son `owner`, `admin`, `resident`, `guest` y `security`; `invited` y `suspended` son estados, no roles.
- Los roles globales `admin` y `support` viven en `platform_roles` y se asignan por un flujo distinto; los perfiles de proveedor no son membresías.
- `platform_admin_denials` permite al Worker bloquear claims globales `admin` revocados sin cambiar el Custom Claim de Firebase; un rol `support` no eleva privilegios. No modifica reglas de Firestore que autoricen directamente ese claim.
- El directorio de `configManager` consulta `GET /api/v1/users`, paginado y filtrado en el Worker sobre `DB_APP.users`. Un administrador del condominio solo ve personas con membresía en su condominio; el directorio completo queda reservado al administrador de plataforma.
- `DB_APP.users` es el espejo local que el Worker actualiza durante la sincronización de sesión (`POST /api/v1/users/session`); no representa todas las identidades de Firebase Authentication. Las cuentas que nunca se hayan sincronizado no aparecerán.
- Ningún administrador puede cambiar su propio rol ni dejar la plataforma o el condominio sin al menos otro administrador (`SELF_ROLE_CHANGE`, `LAST_PLATFORM_ADMIN`, `LAST_PROPERTY_ADMIN`).
- `accessControl` se guarda en la configuración tenant para presentación de módulos en la SPA. Con `enforce: true` (por defecto), `RenderView`, `navigator` y `quickActions` ocultan los módulos no permitidos por rol; con `enforce: false` queda solo como referencia. Nunca sustituye la autorización de cada operación en el Worker.
- La desactivación de una cuenta (`access_disabled_at`) bloquea las rutas del Worker con `ACCOUNT_ACCESS_DISABLED` y la SPA cierra la sesión. No revoca Custom Claims de Firebase ni cambia reglas de Firestore; si alguna ruta leyera Firestore directamente, el bloqueo no aplicaría. La SPA debe seguir leyendo a través del Worker.
- Un usuario `pending` sin unidad asignada entra a `/dashboard/profile`, donde completa el vínculo de residencia (`residencyRequest`); no se le debe redirigir al dashboard financiero.
