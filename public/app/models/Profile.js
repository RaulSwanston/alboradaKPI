import { db, doc, setDoc, serverTimestamp } from "../core/firebase.js";
import { isD1, d1GetUserSession, d1UpdateUserProfile } from "../core/api.js";

export async function createUserProfile(user, name, phone = null) {
  const email = user.email || '';
  const fallbackName = email ? email.split('@')[0] : '';
  const displayName = (name || user.displayName || fallbackName || '').trim();

  if (isD1()) {
    // El perfil vive en D1. Se envía el nombre explícito porque acaba de
    // crearse la cuenta y `user.displayName` puede no reflejarlo todavía.
    // Es best-effort: si el Worker no responde, el sessionGuard reintenta.
    try {
      await d1GetUserSession(user, { displayName });
      // `POST /users/session` no acepta teléfono: se guarda con el PATCH del
      // perfil, que el Worker permite sobre el propio registro. Es opcional,
      // así que un fallo aquí no debe impedir el registro.
      if (phone) await d1UpdateUserProfile(user.uid, { phone });
    } catch (error) {
      console.error('[Profile] No se pudo sincronizar el perfil en D1:', error);
    }
    return;
  }

  const userDocRef = doc(db, "users", user.uid);
  await setDoc(userDocRef, {
    uid: user.uid,
    email: user.email,
    displayName: displayName || null,
    phone: phone || null,
    role: 'pending', // Estado inicial: Pendiente de verificar email
    isActive: true,  // Activo para explorar; el admin solo lo pondrá en false para banear
    propertyIds: [], // Array vacío para soportar múltiples residencias
    createdAt: serverTimestamp()
  });
}