/**
 * Quién puede entrar a Clubify Facturación (decidido por Javier y Jhon,
 * 2026-12-08).
 *
 * - PILOTO: solo Nudo Session, por su ID interno, y solo si su país registrado
 *   es Colombia. Ningún otro negocio la ve, tampoco los colombianos.
 * - LANZAMIENTO OFICIAL (apagado hasta que Jhon lo autorice; ver
 *   `scripts/facturacion-lanzamiento.cjs`): la ven los negocios con país CO
 *   CONFIRMADO. Los de otros países siguen solo con Fidelización.
 * - País sin confirmar: `Tenant.country` vale «CO» por defecto en la base, así
 *   que «CO» no prueba que el negocio sea colombiano. Hasta que el negocio lo
 *   confirme (en /activar o en el panel), conserva Fidelización y se le pide
 *   el país antes de abrir Facturación.
 *
 * Función pura a propósito: la misma regla decide en el servidor (endpoints y
 * la entrega del POS) y la prueban los tests sin base de datos.
 */
export const PILOTO_FACTURACION = {
  tenantId: '0fa98aa8-cd75-49a2-903b-114d584b53c1',
  nombre: 'Nudo Session',
} as const;

export const CLAVE_LANZAMIENTO_FACTURACION = 'facturacion.lanzamientoOficial';

export type MotivoFacturacion =
  | 'piloto'
  | 'lanzamiento'
  | 'fuera-del-piloto'
  | 'pais-sin-confirmar'
  | 'pais-no-colombia';

export type AccesoFacturacion = {
  /** Puede entrar a Facturación. */
  permitido: boolean;
  /** Se le enseña la opción en el selector (entrar, o confirmar el país). */
  visible: boolean;
  /** Antes de entrar tiene que confirmar el país del negocio. */
  pedirPais: boolean;
  motivo: MotivoFacturacion;
};

export function accesoFacturacion(n: {
  tenantId: string;
  /** `Tenant.country` (ISO alfa-2). */
  country: string | null | undefined;
  /** El negocio dijo en qué país está (fila en `PaisConfirmado`). */
  paisConfirmado: boolean;
  /** Interruptor global del lanzamiento oficial. */
  lanzamientoOficial: boolean;
}): AccesoFacturacion {
  const esColombia = (n.country ?? '').toUpperCase() === 'CO';

  if (n.tenantId === PILOTO_FACTURACION.tenantId) {
    return esColombia
      ? { permitido: true, visible: true, pedirPais: false, motivo: 'piloto' }
      : { permitido: false, visible: false, pedirPais: false, motivo: 'pais-no-colombia' };
  }
  if (!n.lanzamientoOficial) {
    return { permitido: false, visible: false, pedirPais: false, motivo: 'fuera-del-piloto' };
  }
  if (!n.paisConfirmado) {
    return { permitido: false, visible: true, pedirPais: true, motivo: 'pais-sin-confirmar' };
  }
  if (!esColombia) {
    return { permitido: false, visible: false, pedirPais: false, motivo: 'pais-no-colombia' };
  }
  return { permitido: true, visible: true, pedirPais: false, motivo: 'lanzamiento' };
}
