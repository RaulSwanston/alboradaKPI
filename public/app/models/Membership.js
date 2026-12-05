import { isD1, d1GetMyMembership, d1UnlinkMyUnit, d1UnlinkMyMembership } from "../core/api.js";

/**
 * Vínculo del usuario con el condominio (autoservicio).
 *
 * La fuente de verdad es el Worker: `memberships` (rol por condominio) y
 * `unit_residents` / `unit_owners` (unidades vigentes). En el backend legacy
 * de Firestore esta operación no existe; la vista lo deshabilita con aviso.
 */
export default class Membership {
  /**
   * Rol y unidades vigentes del usuario actual.
   * @returns {Promise<{membership: Object|null, units: Array}>}
   */
  static async getMine() {
    if (!isD1()) return { membership: null, units: [] };
    try {
      return await d1GetMyMembership();
    } catch (error) {
      console.error("[Membership] Error D1 al leer el vínculo:", error);
      throw error;
    }
  }

  /**
   * Cierra el vínculo con UNA unidad. Si era la última, el Worker también
   * elimina la membresía del condominio.
   */
  static async unlinkUnit(unitId) {
    if (!isD1()) throw new Error("La desvinculación requiere el backend D1.");
    try {
      return await d1UnlinkMyUnit(unitId);
    } catch (error) {
      console.error(`[Membership] Error D1 al desvincular la unidad ${unitId}:`, error);
      throw error;
    }
  }

  /** Cierra todas las unidades y elimina la membresía del condominio. */
  static async unlinkAll() {
    if (!isD1()) throw new Error("La desvinculación requiere el backend D1.");
    try {
      return await d1UnlinkMyMembership();
    } catch (error) {
      console.error("[Membership] Error D1 al desvincular del condominio:", error);
      throw error;
    }
  }
}
