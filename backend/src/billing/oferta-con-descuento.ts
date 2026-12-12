/**
 * Planes vendidos con una OFERTA DE DESCUENTO de Hotmart («Clubify Plan
 * Trimestral 50% Off», oferta `lbzv79oc`).
 *
 * EL FALLO (2026-12-12, la contadora: «que no vuelva a pasar»)
 * ------------------------------------------------------------
 * TABÚ CLUB (HP1803643937) y Alaska (HP0694628738) compraron el trimestral con
 * esa oferta: unos 75 USD. El webhook no la reconocía y contaba el trimestral
 * lleno: ingreso de 150 y comisión de TAFMPWK5 de 15 en vez de 7,50. El ingreso
 * se corrigió a mano a 75 el 2026-12-02 y la comisión no, así que la revisión
 * diaria avisó «Inconsistencia de monto». La de TABÚ ya se había pagado.
 *
 * LA REGLA (una sola, para Contabilidad y para la comisión)
 * ---------------------------------------------------------
 * El precio sale del NOMBRE del plan o de la oferta, nunca de lo cobrado
 * (regla de Javier, 2026-11-03): `purchase.price.value` llega en moneda local
 * (256.766 COP) y tomarlo como base es el bug del «49». Lo cobrado en USD solo
 * se usa como PRUEBA de si el descuento se aplicó en ESTE cobro:
 *
 *  - Hotmart manda el USD en `original_offer_price` (78,36 en las dos compras
 *    de `lbzv79oc`; un trimestral normal llega entre 142 y 177).
 *  - Si esa cifra está más cerca del precio lleno que del rebajado, este cobro
 *    se hizo al precio lleno: es la RENOVACIÓN de una oferta cuyo descuento era
 *    solo para el primer cobro, y entra por el camino normal (150).
 *  - Sin cifra en USD, manda el nombre.
 *
 * Así la renovación de la oferta sigue lo que Hotmart cobre de verdad (75 si
 * renueva con descuento, 150 si no), y Contabilidad y la comisión salen de la
 * MISMA llamada: no puede volver a haber dos cifras para un cobro.
 *
 * Lo que NO es una oferta de descuento: los planes con abono (`abono-hotmart.ts`,
 * su comisión va sobre el plan completo a propósito), los planes de precio propio
 * del enlace de venta (`precioEsElDelPlan`) y las cohortes legacy de 50/135, que
 * viven en el `subscriptionPriceUsd` del negocio. Ninguno lleva «% off» en el
 * nombre.
 */
import { ofertaConAbono } from './abono-hotmart';

export interface OfertaConDescuento {
  nombre: string;
  periodicidad: 'MENSUAL' | 'TRIMESTRAL' | 'SEMESTRAL' | 'ANUAL';
  /** El plan sin descuento. */
  precioDelPlanUsd: number;
  /** Lo que vale el plan con el descuento: lo que se contabiliza y comisiona. */
  precioConDescuentoUsd: number;
}

/**
 * Las ofertas conocidas. El nombre ya basta para reconocerlas; estar aquí fija
 * el precio aunque alguien renombre la oferta en Hotmart.
 */
export const OFERTAS_CON_DESCUENTO: Readonly<Record<string, OfertaConDescuento>> = {
  lbzv79oc: {
    nombre: 'Clubify Plan Trimestral 50% Off',
    periodicidad: 'TRIMESTRAL',
    precioDelPlanUsd: 150,
    precioConDescuentoUsd: 75,
  },
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * El % de descuento que declara un nombre: «50% Off», «30 % de descuento»,
 * «20% dto». Null si no declara ninguno. «Plan Trimestral 150 USD» o «48 USD»
 * (los de abono) no son un descuento.
 */
export function porcentajeDeDescuentoDelNombre(
  ...nombres: Array<string | null | undefined>
): number | null {
  for (const n of nombres) {
    const m = /(\d{1,2}(?:[.,]\d+)?)\s*%\s*(?:off\b|de\s+descuento|descuento|dto\b|desc\b)/i.exec(n ?? '');
    if (!m) continue;
    const pct = Number(m[1].replace(',', '.'));
    if (Number.isFinite(pct) && pct > 0 && pct < 100) return pct;
  }
  return null;
}

/** Lo que Hotmart dice en USD de este cobro, si lo dice. */
export function usdDelCobro(compra: {
  price?: { value?: unknown; currency_code?: string; currency_value?: string } | null;
  original_offer_price?: { value?: unknown; currency_code?: string; currency_value?: string } | null;
} | null | undefined): number | null {
  const enUsd = (p?: { value?: unknown; currency_code?: string; currency_value?: string } | null) => {
    const ccy = (p?.currency_value || p?.currency_code || '').toUpperCase();
    const v = Number(p?.value);
    return ccy === 'USD' && Number.isFinite(v) && v > 0 ? v : null;
  };
  return enUsd(compra?.price) ?? enUsd(compra?.original_offer_price);
}

export interface CobroConDescuento {
  precioUsd: number;
  precioDelPlanUsd: number;
  porcentaje: number;
  origen: 'oferta' | 'nombre';
}

/**
 * El precio del plan para ESTE cobro cuando se vendió con una oferta de
 * descuento. Null si no es una oferta de descuento o si este cobro se hizo al
 * precio lleno: entonces manda el camino de siempre (precio del negocio o
 * canónico).
 *
 * @param canonicoUsd el precio lleno de la periodicidad del cobro (68/150/…),
 *        para las ofertas que solo se reconocen por el nombre.
 */
export function precioDelCobroConDescuento(args: {
  codigoDeOferta?: string | null;
  nombreDelPlan?: string | null;
  nombreDeLaOferta?: string | null;
  cupon?: string | null;
  canonicoUsd?: number | null;
  /** `usdDelCobro(purchase)`. */
  usdCobrado?: number | null;
}): CobroConDescuento | null {
  // Un plan con abono no es un descuento: su comisión va sobre el plan completo.
  if (ofertaConAbono(args.codigoDeOferta)) return null;

  const conocida = OFERTAS_CON_DESCUENTO[(args.codigoDeOferta ?? '').trim().toLowerCase()];
  let lleno: number;
  let rebajado: number;
  let porcentaje: number;
  let origen: CobroConDescuento['origen'];
  if (conocida) {
    lleno = conocida.precioDelPlanUsd;
    rebajado = conocida.precioConDescuentoUsd;
    porcentaje = round2((1 - rebajado / lleno) * 100);
    origen = 'oferta';
  } else {
    const pct = porcentajeDeDescuentoDelNombre(args.nombreDelPlan, args.nombreDeLaOferta, args.cupon);
    const canonico = Number(args.canonicoUsd);
    if (pct == null || !Number.isFinite(canonico) || canonico <= 0) return null;
    lleno = canonico;
    rebajado = round2(canonico * (1 - pct / 100));
    porcentaje = pct;
    origen = 'nombre';
  }
  if (!(rebajado > 0) || rebajado >= lleno) return null;

  // ¿Se aplicó el descuento en ESTE cobro? Lo cobrado en USD trae comisiones de
  // Hotmart y cambio (un trimestral de 150 llega entre 142 y 177), así que se
  // compara contra el punto medio, no contra el precio exacto.
  const cobrado = Number(args.usdCobrado);
  if (Number.isFinite(cobrado) && cobrado > 0 && cobrado > (rebajado + lleno) / 2) return null;

  return { precioUsd: rebajado, precioDelPlanUsd: lleno, porcentaje, origen };
}
