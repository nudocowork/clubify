/**
 * PAGO VIGENTE: otro pago del negocio cuyo ciclo cubre HOY.
 *
 * Caso real (la burguesía, 2026-12-12): pagó por transferencia el 27-nov
 * (ciclo cubierto 27-nov → 27-dic). Hotmart le cobró además dos veces el 5-dic
 * y Clubify reembolsó esos dos cobros. Sin esta regla, el reembolso del cobro
 * «actual» (el último de Hotmart) la CANCELABA y la desconectaba en el acto, le
 * mandaba el SMS y el correo de cierre y daba al referido por perdido, con el
 * mes pagado por transferencia. La contadora: «se hizo la devolución de dos
 * pagos, sí, pero hay un pago manual que quedó activo; entonces me guío por eso
 * y dejo la plataforma activa. Diferente sería si se hiciera la devolución de
 * todos los pagos y no quedara ninguno».
 *
 * Esto NO es el «pago sustituto» de `revertir-devolucion.ts`: el sustituto
 * paga EL MISMO período que el cobro devuelto (±3 días, mismo monto) y por eso
 * hereda sus comisiones. Un pago vigente paga SU propio ciclo y ya tiene su
 * propia comisión: si heredara la del cobro devuelto, el colaborador cobraría
 * dos veces por el mismo mes. Aquí solo se decide si el negocio sigue con
 * servicio; las comisiones del cobro devuelto se revierten igual que siempre.
 *
 * Qué cuenta como vigente:
 *  · un ManualPayment cuyo ciclo guardado (`periodStart` → `periodEnd`, el
 *    mismo que la ficha muestra como «Ciclo cubierto») incluye hoy, salvo que
 *    su ingreso en Contabilidad (MANUAL, `externalTxId` = id del pago) ya no
 *    esté PAGADO —se devolvió también—;
 *  · un cobro de pasarela PAGADO (otra transacción) cuyo ciclo —fecha del cobro
 *    más la periodicidad del plan, con la misma regla de `resolveManualPaymentPeriod`—
 *    incluye hoy. Se excluye la categoría OTRO (no es plan).
 */
import { resolveManualPaymentPeriod } from '../common/manual-payment-period';

export type PagoVigente = {
  fuente: 'PAGO_MANUAL' | 'COBRO';
  /** ManualPayment.id o IncomeRecord.id. */
  id: string;
  /** La transacción con que figura en Contabilidad (el id del pago manual, si es manual). */
  externalTxId: string;
  gateway: string;
  desde: Date;
  hasta: Date;
};

type PagoManual = { id: string; periodStart: Date; periodEnd: Date };
type Cobro = {
  id: string;
  externalTxId: string;
  gateway: string;
  saleDate: Date;
  grossUsd: unknown;
  status: string;
  category?: string | null;
  planPeriodicity?: string | null;
};

const NO_CUBRE_CICLO = new Set(['OTRO']);

/** Ciclo que paga un cobro de pasarela: misma regla que un pago manual. */
export function cicloDeUnCobro(saleDate: Date, periodicidad: string | null | undefined): { desde: Date; hasta: Date } {
  const p = resolveManualPaymentPeriod(saleDate, null, periodicidad);
  return { desde: p.periodStart, hasta: p.periodEnd };
}

/**
 * Elige, entre los pagos que cubren `hoy`, el que llega más lejos. Pura: sin
 * base, para poder probarla.
 */
export function elegirPagoVigente(
  hoy: Date,
  args: {
    manuales: PagoManual[];
    /** Ids de pagos manuales cuyo ingreso ya no está PAGADO (devueltos). */
    manualesDevueltos?: Iterable<string>;
    cobros: Cobro[];
    /** La transacción que se está devolviendo: nunca cuenta. */
    excluirTx?: string | null;
    /** Periodicidad del negocio, si el cobro no guardó la suya. */
    periodicidadDelNegocio?: string | null;
    soloManual?: boolean;
  },
): PagoVigente | null {
  const t = hoy.getTime();
  const devueltos = new Set(args.manualesDevueltos ?? []);
  const candidatos: PagoVigente[] = [];
  for (const m of args.manuales) {
    if (m.id === args.excluirTx || devueltos.has(m.id)) continue;
    if (m.periodStart.getTime() <= t && t < m.periodEnd.getTime()) {
      candidatos.push({
        fuente: 'PAGO_MANUAL',
        id: m.id,
        externalTxId: m.id,
        gateway: 'MANUAL',
        desde: m.periodStart,
        hasta: m.periodEnd,
      });
    }
  }
  if (!args.soloManual) {
    for (const c of args.cobros) {
      if (c.externalTxId === args.excluirTx) continue;
      // Los manuales ya se miraron arriba, con su ciclo guardado.
      if (c.gateway === 'MANUAL') continue;
      if (c.status !== 'PAGADO') continue;
      if (NO_CUBRE_CICLO.has(String(c.category ?? ''))) continue;
      if (!(Number(c.grossUsd) > 0)) continue;
      const ciclo = cicloDeUnCobro(c.saleDate, c.planPeriodicity ?? args.periodicidadDelNegocio);
      if (ciclo.desde.getTime() <= t && t < ciclo.hasta.getTime()) {
        candidatos.push({ fuente: 'COBRO', id: c.id, externalTxId: c.externalTxId, gateway: c.gateway, ...ciclo });
      }
    }
  }
  candidatos.sort((a, b) => b.hasta.getTime() - a.hasta.getTime());
  return candidatos[0] ?? null;
}

type Db = any;

/** El cobro más largo es anual: más atrás no puede cubrir hoy. */
const VENTANA_MS = 13 * 31 * 86_400_000;

/**
 * Busca en la base el pago vigente del negocio. Nunca lanza: ante un fallo de
 * lectura devuelve null y el que llama sigue con la regla de siempre (la
 * devolución del cobro actual cancela), que es lo conservador.
 */
export async function buscarPagoVigente(
  db: Db,
  args: {
    tenantId: string;
    hoy: Date;
    excluirTx?: string | null;
    periodicidadDelNegocio?: string | null;
    soloManual?: boolean;
  },
): Promise<PagoVigente | null> {
  const leer = async <T>(f: () => Promise<T>, vacio: T): Promise<T> => {
    try {
      return (await f()) ?? vacio;
    } catch {
      return vacio;
    }
  };
  const manuales: PagoManual[] = await leer(
    () =>
      db.manualPayment.findMany({
        where: { tenantId: args.tenantId, periodStart: { lte: args.hoy }, periodEnd: { gt: args.hoy } },
        select: { id: true, periodStart: true, periodEnd: true },
      }),
    [],
  );
  const devueltos: Array<{ externalTxId: string }> = manuales.length
    ? await leer(
        () =>
          db.incomeRecord.findMany({
            where: {
              gateway: 'MANUAL',
              externalTxId: { in: manuales.map((m) => m.id) },
              status: { not: 'PAGADO' },
            },
            select: { externalTxId: true },
          }),
        [],
      )
    : [];
  const cobros: Cobro[] = args.soloManual
    ? []
    : await leer(
        () =>
          db.incomeRecord.findMany({
            where: {
              tenantId: args.tenantId,
              status: 'PAGADO',
              gateway: { not: 'MANUAL' },
              saleDate: { gte: new Date(args.hoy.getTime() - VENTANA_MS), lte: args.hoy },
            },
            select: {
              id: true,
              externalTxId: true,
              gateway: true,
              saleDate: true,
              grossUsd: true,
              status: true,
              category: true,
              planPeriodicity: true,
            },
          }),
        [],
      );
  return elegirPagoVigente(args.hoy, {
    manuales,
    manualesDevueltos: devueltos.map((d) => d.externalTxId),
    cobros,
    excluirTx: args.excluirTx ?? null,
    periodicidadDelNegocio: args.periodicidadDelNegocio ?? null,
    soloManual: args.soloManual,
  });
}

/** Margen para decidir si el cobro devuelto era el que fijó `currentPeriodEnd`. */
export const MARGEN_FIN_DE_PERIODO_MS = 3 * 86_400_000;

/**
 * ¿Hay que devolver `currentPeriodEnd` a lo que cubre el pago vigente?
 *
 * Solo si (1) el período actual va MÁS LEJOS que el pago vigente y (2) quien
 * lo llevó hasta ahí fue el cobro devuelto (su ciclo termina en esa fecha, con
 * margen). Si el período lo puso otra cosa —días regalados a mano por el
 * equipo, otro pago— no se toca: no hay cómo saber que sobra.
 */
export function periodoAjustado(args: {
  currentPeriodEnd: Date | null | undefined;
  finDelCobroDevuelto: Date | null | undefined;
  vigente: Pick<PagoVigente, 'hasta'>;
}): Date | null {
  const actual = args.currentPeriodEnd;
  const fin = args.finDelCobroDevuelto;
  if (!actual || !fin) return null;
  if (args.vigente.hasta.getTime() >= actual.getTime()) return null;
  if (fin.getTime() < actual.getTime() - MARGEN_FIN_DE_PERIODO_MS) return null;
  return args.vigente.hasta;
}
