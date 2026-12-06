import { isD1, d1Vendors, d1CreateVendor, d1UpdateVendor, d1DeactivateVendor } from "../core/api.js";

/**
 * Vendor — proveedores del condominio (a quién le paga la administración).
 *
 * No confundir con `ChargeConcept`: el catálogo de servicios es lo que el
 * condominio COBRA a las unidades; un proveedor es a quién LE PAGA (seguridad,
 * corte de hierba, internet...). El modelo vive en D1 (tabla `vendors`); no
 * hay colección en Firestore porque este dominio es nuevo y el Worker es la
 * única puerta de escritura.
 */
export default class Vendor {
  static async getAll() {
    if (!isD1()) {
      throw new Error("[Vendor] Los proveedores del condominio requieren el backend D1.");
    }
    return d1Vendors();
  }

  static async create(data) {
    if (!isD1()) {
      throw new Error("[Vendor] Los proveedores del condominio requieren el backend D1.");
    }
    const result = await d1CreateVendor(data);
    return result.id;
  }

  static async update(id, data) {
    if (!isD1()) {
      throw new Error("[Vendor] Los proveedores del condominio requieren el backend D1.");
    }
    return d1UpdateVendor(id, data);
  }

  static async deactivate(id) {
    if (!isD1()) {
      throw new Error("[Vendor] Los proveedores del condominio requieren el backend D1.");
    }
    return d1DeactivateVendor(id);
  }
}
