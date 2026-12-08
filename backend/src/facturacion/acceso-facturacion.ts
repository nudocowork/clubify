/**
 * Quién puede entrar a Clubify Facturación (regla de Jhon, 2026-12-08,
 * `pos-prototipo/ESPECIFICACION.md` §13).
 *
 * - Facturación se activa A MANO, negocio por negocio, desde Master Admin
 *   (ficha del negocio → interruptor «Clubify Facturación»). Queda en
 *   `PosNegocio.activo`. Va sobre la MISMA cuenta de Fidelización: nunca se
 *   crea otro negocio, usuario ni cliente.
 * - Solo Colombia: el interruptor no enciende si el país del negocio no es CO,
 *   y si después el país cambia, deja de entrar aunque siga encendido.
 *
 * Reemplaza al «piloto solo Nudo Session» y al interruptor global de
 * lanzamiento: ahora quien decide es Master Admin, negocio por negocio.
 *
 * Función pura a propósito: la misma regla decide en el servidor (endpoints y
 * la entrega del POS) y la prueban los tests sin base de datos.
 */

export type MotivoFacturacion = 'activada' | 'sin-activar' | 'pais-no-colombia';

export type AccesoFacturacion = {
  /** Puede entrar a Facturación. */
  permitido: boolean;
  /** Se le enseña el interruptor Fidelización | Facturación en el panel. */
  visible: boolean;
  /** Ya no se usa (el país lo confirma Master Admin al activar); se deja en
   *  false para no romper al panel, que todavía lo lee. */
  pedirPais: boolean;
  motivo: MotivoFacturacion;
};

export function esColombia(country: string | null | undefined): boolean {
  return (country ?? '').trim().toUpperCase() === 'CO';
}

export function accesoFacturacion(n: {
  /** `Tenant.country` (ISO alfa-2). */
  country: string | null | undefined;
  /** Interruptor de Master Admin (`PosNegocio.activo`). */
  activada: boolean;
}): AccesoFacturacion {
  if (!n.activada) return { permitido: false, visible: false, pedirPais: false, motivo: 'sin-activar' };
  if (!esColombia(n.country)) return { permitido: false, visible: false, pedirPais: false, motivo: 'pais-no-colombia' };
  return { permitido: true, visible: true, pedirPais: false, motivo: 'activada' };
}
