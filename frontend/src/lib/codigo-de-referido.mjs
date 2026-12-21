/**
 * El código de afiliado que el navegador recuerda (`clubify:ref`), con
 * vencimiento.
 *
 * Por qué vence: antes no vencía nunca. Bastaba con abrir UNA vez un enlace con
 * `?ref=CÓDIGO` para que todo enlace de pago sacado después desde la página
 * principal en ese navegador saliera con ese código en el `sck`. El 2026-12-21
 * Javier copió el enlace de la página principal para una venta de la compañía
 * (SEOUL) y Hotmart la devolvió a nombre de Nicolas Rojas, con comisión.
 *
 * 30 días desde la última vez que se abrió el enlace del afiliado: le guarda la
 * venta a quien la trajo si el cliente vuelve en esos días, y un código viejo
 * deja de pegarse a ventas que no son suyas. Un código guardado ANTES de este
 * cambio no tiene fecha: se trata como vencido.
 */
export const CLAVE_CODIGO = 'clubify:ref';
export const CLAVE_FECHA = 'clubify:ref:at';
export const VIGENCIA_MS = 30 * 24 * 60 * 60 * 1000;

/** Guarda el código (en mayúsculas) y desde cuándo. */
export function guardarCodigoDeReferido(storage, codigo, ahora = Date.now()) {
  const c = String(codigo ?? '').trim().toUpperCase();
  if (!c) return;
  storage.setItem(CLAVE_CODIGO, c);
  storage.setItem(CLAVE_FECHA, String(ahora));
}

/** El código guardado si sigue vigente; si venció, lo borra y devuelve null. */
export function codigoDeReferidoVigente(storage, ahora = Date.now()) {
  const c = storage.getItem(CLAVE_CODIGO);
  if (!c) return null;
  const desde = Number(storage.getItem(CLAVE_FECHA));
  if (!Number.isFinite(desde) || desde <= 0 || ahora - desde > VIGENCIA_MS) {
    olvidarCodigoDeReferido(storage);
    return null;
  }
  return c;
}

export function olvidarCodigoDeReferido(storage) {
  storage.removeItem(CLAVE_CODIGO);
  storage.removeItem(CLAVE_FECHA);
}
