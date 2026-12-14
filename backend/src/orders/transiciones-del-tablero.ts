/**
 * Reglas del tablero de pedidos al mover un pedido de columna.
 *
 * Hasta el 2026-12-14 solo se podía avanzar un paso (Nuevo → Confirmado →
 * Listo → Entregado) y nada volvía atrás: si en la caja soltaban el pedido en
 * la columna equivocada, quedaba ahí. Javier pidió poder arrastrarlo a
 * cualquier columna. Lo delicado no es el movimiento sino lo que dispara: cada
 * estado avisa al cliente (SMS, correo), corre automatizaciones, da el sello al
 * entregar y avisa a la empresa de domicilios. Por eso:
 *
 *  - Cualquier columna, en cualquier sentido. CANCELLED sigue siendo final:
 *    cancelar revierte sellos y cancela el domicilio, y eso no se reabre limpio.
 *  - La hora de cada paso se guarda la PRIMERA vez y no se pisa. Al saltar
 *    pasos, los saltados quedan con la misma hora (los reportes de tiempos no
 *    tienen huecos).
 *  - Los efectos hacia afuera salen solo la primera vez que el pedido llega a
 *    ese paso. Devolverlo y volverlo a avanzar no le escribe dos veces al
 *    cliente ni le da dos sellos.
 */
import type { OrderStatus } from '@prisma/client';

type Horas = {
  status: OrderStatus;
  confirmedAt?: Date | null;
  readyAt?: Date | null;
  deliveredAt?: Date | null;
};

const COLUMNAS: OrderStatus[] = ['PENDING', 'CONFIRMED', 'READY', 'DELIVERED'];

export function transicionPermitida(desde: OrderStatus, hacia: OrderStatus): boolean {
  if (desde === hacia) return false;
  if (desde === 'CANCELLED') return false;
  // Cancelar sigue siendo solo para lo que no se ha entregado: un pedido
  // entregado que se cancela le quitaría al cliente un sello ya ganado.
  if (hacia === 'CANCELLED') return desde !== 'DELIVERED';
  return COLUMNAS.includes(desde) && COLUMNAS.includes(hacia);
}

/** Horas a escribir al pasar a `hacia`: solo las que faltan. */
export function horasDelCambio(o: Horas, hacia: OrderStatus, ahora: Date): Record<string, Date> {
  if (hacia === 'CANCELLED') return { cancelledAt: ahora };
  const h: Record<string, Date> = {};
  const alcanza = (paso: OrderStatus) => COLUMNAS.indexOf(hacia) >= COLUMNAS.indexOf(paso);
  if (alcanza('CONFIRMED') && !o.confirmedAt) h.confirmedAt = ahora;
  if (alcanza('READY') && !o.readyAt) h.readyAt = ahora;
  if (alcanza('DELIVERED') && !o.deliveredAt) h.deliveredAt = ahora;
  return h;
}

/**
 * ¿Es la primera vez que el pedido llega a `hacia`? Si no, el cambio es
 * «silencioso»: se mueve la tarjeta y queda en el historial, sin avisos.
 * Volver a «Nuevo» nunca avisa nada (no tiene efectos propios).
 */
export function primeraVezEn(o: Horas, hacia: OrderStatus): boolean {
  switch (hacia) {
    case 'CONFIRMED':
      return !o.confirmedAt;
    case 'READY':
      return !o.readyAt;
    case 'DELIVERED':
      return !o.deliveredAt;
    case 'CANCELLED':
      return true;
    default:
      return false;
  }
}
