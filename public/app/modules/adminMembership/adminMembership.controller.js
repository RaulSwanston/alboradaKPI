import MembershipRequest from '../../models/MembershipRequest.js';

/**
 * Controlador para la gestión administrativa de membresías.
 * Permite aprobar o rechazar solicitudes de vinculación de residentes.
 */
export default async function adminMembershipController(contexto) {
  const permissions = contexto.data.permissions;
  const container = document.getElementById('requests-list-container');
  
  // Seguridad: Solo mostrar si es admin
  if (!permissions.isAdmin) {
    document.querySelector('.admin-membership-module')?.classList.add('hidden');
    return;
  }

  if (!container) return;

  // Selección única de tarjeta: el borde verde se mantiene hasta seleccionar
  // otra o volver a pulsar la misma. Los botones de acción no seleccionan.
  container.addEventListener('click', (event) => {
    const card = event.target.closest('.request-card');
    if (!card || event.target.closest('button')) return;

    const wasSelected = card.classList.contains('is-selected');
    container.querySelectorAll('.request-card.is-selected')
      .forEach((el) => el.classList.remove('is-selected'));
    if (!wasSelected) card.classList.add('is-selected');
  });

  /**
   * Confirmación visual reutilizando el contenedor global de toasts.
   */
  const showToast = (message, type = 'success') => {
    let toastContainer = document.getElementById('toast-container');
    if (!toastContainer) {
      toastContainer = document.createElement('div');
      toastContainer.id = 'toast-container';
      document.body.appendChild(toastContainer);
    }
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    toastContainer.appendChild(toast);
    setTimeout(() => { toast.remove(); }, 5000);
  };

  /**
   * Carga las solicitudes pendientes desde Firestore
   */
  const loadRequests = async () => {
    container.innerHTML = '<div class="loading-state">Cargando solicitudes...</div>';
    
    try {
      const requests = await MembershipRequest.getByStatus('pending');

      if (requests.length === 0) {
        container.innerHTML = '<div class="empty-state">No hay solicitudes pendientes de revisión.</div>';
        return;
      }

      container.innerHTML = '';
      const template = document.getElementById('request-card-template');

      requests.forEach(data => {
        const clone = template.content.cloneNode(true);
        const card = clone.querySelector('.request-card');
        
        card.querySelector('.user-name').textContent = data.userName;
        card.querySelector('.user-email').textContent = data.userEmail;
        card.querySelector('.property-name').textContent = data.requestedPropertyName;

        // Avatar: foto real si existe; si no, queda el skeleton con shimmer.
        const avatar = card.querySelector('.request-avatar');
        const avatarImg = card.querySelector('.request-avatar-img');
        if (avatarImg && data.userPhotoUrl) {
          avatarImg.src = data.userPhotoUrl;
          avatarImg.alt = data.userName ? `Foto de ${data.userName}` : 'Foto de perfil';
          avatarImg.hidden = false;
          avatar.classList.add('has-photo');
          // Si la URL falla, se vuelve al skeleton.
          avatarImg.addEventListener('error', () => {
            avatarImg.hidden = true;
            avatarImg.removeAttribute('src');
            avatar.classList.remove('has-photo');
          }, { once: true });
        }

        const createdAt = data.createdAt?.toDate?.() ?? data.createdAt;
        card.querySelector('.request-date').textContent = createdAt
          ? new Date(createdAt).toLocaleString()
          : 'Fecha no disponible';

        // Botones de acción
        const btnApprove = card.querySelector('.btn-approve');
        const btnReject = card.querySelector('.btn-reject');

        btnApprove.addEventListener('click', () => handleAction(data.id, data, 'approved', btnApprove));
        btnReject.addEventListener('click', () => handleAction(data.id, data, 'rejected', btnReject));

        container.appendChild(clone);
      });

    } catch (error) {
      console.error("Error al cargar solicitudes:", error);
      container.innerHTML = '<div class="empty-state">Error al cargar los datos.</div>';
    }
  };

  /**
   * Procesa la aprobación o rechazo de una solicitud
   */
  const handleAction = async (requestId, requestData, newStatus, btnElement) => {
    const originalText = btnElement.textContent;
    btnElement.disabled = true;
    btnElement.textContent = 'Procesando...';

    try {
      // Uso del modelo para procesamiento atómico
      await MembershipRequest.process(requestId, requestData, newStatus);

      showToast(
        newStatus === 'approved'
          ? 'Solicitud aprobada correctamente.'
          : 'Solicitud rechazada.',
        'success'
      );

      // Remover la tarjeta de la UI con una pequeña animación
      const card = btnElement.closest('.request-card');
      card.style.opacity = '0';
      card.style.transform = 'scale(0.9)';
      setTimeout(() => {
        card.remove();
        if (container.children.length === 0) {
          container.innerHTML = '<div class="empty-state">No hay solicitudes pendientes de revisión.</div>';
        }
      }, 300);

    } catch (error) {
      console.error(`Error al procesar ${newStatus}:`, error);
      alert(`No se pudo procesar la solicitud: ${error.message}`);
      btnElement.disabled = false;
      btnElement.textContent = originalText;
    }
  };

  await loadRequests();
}
