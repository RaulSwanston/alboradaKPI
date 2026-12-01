import { handleGoogleAuthentication, handleSignInWithEmailAndPassword } from "../../models/Authentication.js";
import { waitForAuth } from "../../core/firebase.js";
import { t } from "../../core/i18n.js";

export default async function login(params) { // MODIFICADO: Ahora es un export default y acepta 'params'
  await initLoginModule();
}

async function initLoginModule() {
  let errorMessageElement = document.getElementById("error-message");
  let user = await waitForAuth();
  if (user) { window.location.href = '/dashboard/resumen'; return; }

  // El sessionGuard cierra la sesión y vuelve aquí cuando el Worker bloquea
  // la cuenta; mostramos el motivo en lugar de una pantalla vacía.
  const reason = new URLSearchParams(window.location.search).get('reason');
  if (reason === 'access_disabled' && errorMessageElement) {
    errorMessageElement.textContent = t('login.accessDisabled');
  }

  // --- Event Listener para el botón de Google ---
  const googleSignInButton = document.getElementById("googleSignInButton");
  if (googleSignInButton) { // Añadir una comprobación de existencia
    googleSignInButton.addEventListener("click", async () =>{
      errorMessageElement.textContent = '';
      const result = await handleGoogleAuthentication();
      if (result.success) { window.location.href = '/dashboard/resumen';
        // showToast('¡Inicio de sesión exitoso!');
      }
      else { errorMessageElement.textContent = `Error al iniciar sesión con Google: ${result.error.message}`; }
    });
  }

  // --- Event Listener para el formulario de login ---
  const loginForm = document.getElementById("loginForm");
  if (loginForm) { // Añadir una comprobación de existencia
    loginForm.addEventListener("submit", async function (e) {
      errorMessageElement.textContent = '';
      e.preventDefault();
      // Se recorta el correo: al pegar desde el portapapeles es fácil que
      // arrastre espacios y Firebase los rechaza como credencial inválida.
      const email = (e.target["email"].value || '').trim();
      const result = await handleSignInWithEmailAndPassword(email, e.target["password"].value);
      if (result.success) { window.location.href = '/dashboard/resumen';
        // showToast('¡Inicio de sesión exitoso!');
      }
      else { errorMessageElement.textContent = `Error al iniciar sesión: ${result.error.message}`; }
      e.target.reset();
    });
  }
}