/**
 * Qué servicios hace cada profesional de las citas.
 *
 * En la base, `serviceIds = []` significa «hace todos» (así también le llegan
 * los servicios nuevos sin tener que asignarlos). Esa convención rompía la
 * pantalla: al desmarcar el último servicio la lista quedaba vacía y volvía a
 * ser «todos», y con un solo servicio el chip no hacía nada. PRIMOR BARBER
 * SHOP (2026-12-15) creyó que no se podían asignar servicios.
 *
 * Toda la regla vive aquí para que la pestaña Profesionales y la pestaña
 * Servicios no la reescriban cada una a su manera.
 */

/**
 * Servicios que hace de verdad. Descarta ids de servicios que ya no existen:
 * si no, un profesional con solo un servicio borrado quedaría sin ninguno y
 * desaparecería de la página de reservas sin aviso.
 *
 * @param {string[]} serviceIds lo guardado en el profesional
 * @param {string[]} todos ids de los servicios del negocio
 * @returns {string[]}
 */
export function serviciosQueHace(serviceIds, todos) {
  const vigentes = (serviceIds ?? []).filter((id) => todos.includes(id));
  return vigentes.length === 0 ? [...todos] : vigentes;
}

/** @returns {boolean} */
export function haceTodos(serviceIds, todos) {
  return serviciosQueHace(serviceIds, todos).length >= todos.length;
}

/** @returns {boolean} */
export function haceElServicio(serviceIds, servicioId, todos) {
  return serviciosQueHace(serviceIds, todos).includes(servicioId);
}

/**
 * Marca o desmarca un servicio y devuelve lo que hay que guardar.
 *
 * - Si termina haciendo todos, guarda `[]` (así recibe los servicios nuevos).
 * - No deja a un profesional sin servicios: `[]` sería «todos», justo lo
 *   contrario de lo que se pidió. En ese caso devuelve `{ error }` y no se
 *   guarda nada.
 *
 * @param {string[]} serviceIds
 * @param {string} servicioId
 * @param {string[]} todos
 * @returns {{ serviceIds: string[] } | { error: 'unicoServicio' | 'minimoUno' }}
 */
export function alternarServicio(serviceIds, servicioId, todos) {
  const actuales = serviciosQueHace(serviceIds, todos);
  const siguiente = actuales.includes(servicioId)
    ? actuales.filter((id) => id !== servicioId)
    : [...actuales, servicioId];
  if (siguiente.length === 0) {
    return { error: todos.length <= 1 ? 'unicoServicio' : 'minimoUno' };
  }
  if (todos.every((id) => siguiente.includes(id))) return { serviceIds: [] };
  // En el orden de la lista de servicios, para que el guardado sea estable.
  return { serviceIds: todos.filter((id) => siguiente.includes(id)) };
}

/**
 * Lo que se guarda al crear un profesional con los servicios elegidos.
 * Ninguno o todos → `[]` («todos»).
 *
 * @param {string[]} elegidos
 * @param {string[]} todos
 * @returns {string[]}
 */
export function serviciosAlCrear(elegidos, todos) {
  const vigentes = todos.filter((id) => elegidos.includes(id));
  return vigentes.length === 0 || vigentes.length === todos.length ? [] : vigentes;
}
