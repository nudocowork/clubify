/**
 * En qué punto de la relación comercial está un negocio.
 *
 * `Tenant.status` solo tiene ACTIVE, TRIAL y SUSPENDED, y debajo de SUSPENDED
 * caben tres historias que no se gestionan igual: el que dejó de pagar (hay que
 * cobrarle), el que canceló (se fue por decisión propia) y el que probó gratis
 * y nunca pagó (es un lead). Revueltas, «Pagos no procesados» reclamaba dinero
 * a quien ya no debía nada y el filtro de Suspendidos no servía para trabajar
 * (revisión del panel, 2026-10-30).
 *
 * Es una lectura: no sustituye a `status`, que sigue mandando sobre el acceso.
 * Por eso quien canceló y aún tiene período pagado sale aquí como CANCELADO
 * aunque siga con servicio: va a dejar de pagar, y eso es lo que importa al
 * mirar los cobros.
 */
export type EstadoComercial =
  | 'ACTIVO'
  | 'TRIAL'
  | 'SUSPENDIDO'
  | 'SUSPENDIDO_TRIAL'
  | 'CANCELADO';

export interface DatosDeEstadoComercial {
  status: string;
  canceledAt: Date | null;
  trialEndsAt: Date | null;
  lastChargeAt: Date | null;
  currentPeriodEnd: Date | null;
}

export function estadoComercial(t: DatosDeEstadoComercial): EstadoComercial {
  if (t.canceledAt) return 'CANCELADO';
  if (t.status === 'ACTIVE') return 'ACTIVO';
  if (t.status === 'TRIAL') return 'TRIAL';
  // Suspendido que NUNCA pagó = prueba que terminó, sea cual sea la puerta
  // por la que entró (Javier, 2026-12-02: «si no llegó por Hotmart o se
  // registró manual debe ser trial, es obvio»).
  //
  // La señal es `lastChargeAt`: la escriben todos los caminos de un cobro real
  // (Hotmart, Stripe, Cross, Whop, pago manual, «marcar activo»). Ni
  // `currentPeriodEnd` ni `trialEndsAt` sirven: el alta del Onboarding pone un
  // período sin que haya cobro (Limorada, Cucuruccio, Inoxalum salían como
  // suspendidos normales) y hay altas sin fecha de prueba. Medido el
  // 2026-12-02: de los 20 suspendidos sin `lastChargeAt`, ninguno tiene un
  // cobro registrado.
  return t.lastChargeAt ? 'SUSPENDIDO' : 'SUSPENDIDO_TRIAL';
}
