/**
 * Roles del equipo en Clubify Facturación (decisión de Jhon, 2026-12-08).
 *
 * En Equipo cada persona tiene DOS roles: el de Fidelización (`User.role`, el
 * de siempre) y el de Facturación (tabla `PosUsuario`). Son los mismos
 * usuarios de Clubify: no se crea ninguno (ESPECIFICACION §13).
 *
 * - Sin fila en `PosUsuario` = sin acceso al POS.
 * - El dueño (TENANT_OWNER) es siempre gerente: no se le puede bajar, porque
 *   un negocio sin gerente en el POS no tendría quién cierre la caja.
 */
export const ROLES_FACTURACION = ['mesero', 'administrador', 'gerente'] as const;
export type RolFacturacion = (typeof ROLES_FACTURACION)[number];

export function esRolFacturacion(v: unknown): v is RolFacturacion {
  return typeof v === 'string' && (ROLES_FACTURACION as readonly string[]).includes(v);
}

/** El rol que vale para una persona: el dueño siempre es gerente. */
export function rolEfectivo(userRole: string, asignado: string | null | undefined): RolFacturacion | null {
  if (userRole === 'TENANT_OWNER') return 'gerente';
  return esRolFacturacion(asignado) ? asignado : null;
}
