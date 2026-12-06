/**
 * phone — formato y máscara de teléfonos.
 *
 * Por qué existe: el alta (signup) y la edición del perfil deben formatear el
 * número exactamente igual. Antes la lógica vivía solo en
 * `modules/profile/profile.controller.js`; al añadir el teléfono al registro se
 * extrajo aquí para que no haya dos formateadores que puedan divergir.
 *
 * El patrón de cada país es un array con los segmentos de dígitos separados por
 * guion: `[4, 4]` → "XXXX-XXXX", `[3, 3, 4]` → "XXX-XXX-XXXX". Panamá usa 4-4
 * para móvil y 3-4 para fijo.
 *
 * El número se guarda en D1 como E.164 (`+50761234567`); el guion es solo
 * presentación y `stripPhoneFormatting()` lo elimina antes de persistir.
 */

export const PHONE_PATTERNS = {
  '+507': { mobile: [4, 4], landline: [3, 4] },
  '+1': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+52': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+54': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+57': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+51': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+56': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+34': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+593': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+591': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+595': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+598': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  '+58': { mobile: [3, 3, 4], landline: [3, 3, 4] },
  _default: { mobile: [3, 3, 4], landline: [3, 3, 4] }
};

/** Devuelve solo los dígitos de un teléfono (quita guiones, espacios, "+"). */
export const stripPhoneFormatting = (str) => String(str ?? '').replace(/\D/g, '');

/**
 * Formatea dígitos según el patrón del país. Recorta al largo total del patrón,
 * así que pegar un número más largo no deja cola.
 *
 * Si se pega el número con el código del país delante ("+507 6123-4567"), se
 * descarta el prefijo. Solo se hace cuando el largo coincide exactamente, para
 * que teclear no provoque saltos raros al llegar al noveno dígito.
 */
export function formatPhoneNumber(digits, countryCode, phoneType = 'mobile') {
  const patterns = PHONE_PATTERNS[countryCode] || PHONE_PATTERNS._default;
  const pattern = patterns[phoneType] || patterns.mobile;
  const totalLength = pattern.reduce((sum, len) => sum + len, 0);

  let raw = stripPhoneFormatting(digits);
  const prefix = stripPhoneFormatting(countryCode);
  if (prefix && raw.length === totalLength + prefix.length && raw.startsWith(prefix)) {
    raw = raw.slice(prefix.length);
  }

  const truncated = raw.slice(0, totalLength);
  let result = '';
  let pos = 0;
  for (let i = 0; i < pattern.length; i++) {
    const segment = truncated.slice(pos, pos + pattern[i]);
    if (!segment) break;
    if (i > 0) result += '-';
    result += segment;
    pos += pattern[i];
  }
  return result;
}

/**
 * Aplica la máscara mientras se escribe: los guiones se insertan solos y
 * cualquier carácter que no sea dígito desaparece.
 *
 * Conserva el cursor detrás del mismo dígito en el que estaba, para que editar
 * en medio del número no lo mande al final. Si el cursor estaba justo después
 * de un guion, se queda después del guion recalculado.
 *
 * @param {HTMLInputElement} input
 * @param {() => string} getCountryCode  Código vigente (el selector puede cambiar).
 * @param {'mobile'|'landline'} phoneType
 */
export function attachPhoneMask(input, getCountryCode = () => '+507', phoneType = 'mobile') {
  input.addEventListener('input', () => {
    const caret = input.selectionStart ?? input.value.length;
    const rawBefore = input.value.slice(0, caret);
    const digitsBefore = stripPhoneFormatting(rawBefore).length;
    const afterSeparator = rawBefore.endsWith('-');

    const formatted = formatPhoneNumber(input.value, getCountryCode(), phoneType);
    if (formatted === input.value) return;

    input.value = formatted;

    let pos = 0;
    let seen = 0;
    while (pos < formatted.length && seen < digitsBefore) {
      if (/\d/.test(formatted[pos])) seen += 1;
      pos += 1;
    }
    if (afterSeparator && formatted[pos] === '-') pos += 1;

    input.setSelectionRange(pos, pos);
  });
}
