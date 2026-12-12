import { describe, it, expect } from 'vitest';
import { CobrosService } from './cobros.service';

/**
 * «No procesados» (🔴) NO debe arrastrar churn viejo: un negocio suspendido hace
 * más de un mes ya no es una cuenta por cobrar (Javier, 2026-12-04). Antes el
 * panel sumaba el precio del plan de suspensiones de hace meses como dinero
 * pendiente, inflando la cifra con plata que no iba a entrar nunca.
 *
 * La regla se data por `suspendedAt` y vale IGUAL en la tarjeta (summary) y en
 * su lista (detail no-procesados), para que el conteo y la lista cuadren.
 */

const AHORA = new Date('2026-12-04T12:00:00Z');
const diasAntes = (n: number) => new Date(AHORA.getTime() - n * 24 * 60 * 60 * 1000);

// `val` respeta un `null` EXPLÍCITO (p. ej. suspendedAt: null para el caso
// legacy): con `?? default` un null se trataría como "ausente" y volvería al
// valor por defecto, que es justo la confusión que arruina estas pruebas.
const negocio = (p: Record<string, any> = {}) => {
  const val = (k: string, def: any) => (k in p ? p[k] : def);
  return {
    id: val('id', 't'),
    brandName: val('brandName', 'Negocio'),
    isCampaignHost: false,
    businessGroupId: null,
    deletedAt: null,
    whiteLabelId: val('whiteLabelId', null),
    status: val('status', 'SUSPENDED'),
    planPeriodicity: val('planPeriodicity', 'TRIMESTRAL'),
    subscriptionPriceUsd: val('subscriptionPriceUsd', null),
    currentPeriodEnd: val('currentPeriodEnd', diasAntes(5)),
    firstFailedAt: val('firstFailedAt', null),
    lastPaymentAttemptAt: val('lastPaymentAttemptAt', null),
    // lastChargeAt presente → estadoComercial = SUSPENDIDO (pagó alguna vez), no
    // SUSPENDIDO_TRIAL (que se descarta siempre).
    lastChargeAt: val('lastChargeAt', diasAntes(120)),
    failedPaymentCount: val('failedPaymentCount', 0),
    suspendedAt: val('suspendedAt', diasAntes(10)),
    canceledAt: val('canceledAt', null),
    trialEndsAt: val('trialEndsAt', null),
    manualPayment: val('manualPayment', false),
    stripeSubscriptionId: val('stripeSubscriptionId', null),
  };
};

function cumpleWhere(fila: any, where: any = {}): boolean {
  return Object.entries(where).every(([campo, valor]) => {
    if (valor !== null && typeof valor === 'object' && !(valor instanceof Date)) return true;
    return (fila[campo] ?? null) === valor;
  });
}

function prismaFalso(negocios: any[]) {
  return {
    setting: {
      findUnique: async ({ where }: any) =>
        where.key === 'billing.graceDays' ? { value: '5' } : null,
    },
    tenant: { findMany: async ({ where }: any = {}) => negocios.filter((t) => cumpleWhere(t, where)) },
    businessGroup: { findMany: async () => [] },
    incomeRecord: {
      aggregate: async () => ({ _count: { _all: 0 }, _sum: { grossUsd: 0 } }),
      // Lo lee `serieProcesados` para la chispa de la tarjeta. Estos casos no
      // miran el histórico, así que basta con que no haya ingresos.
      findMany: async () => [],
    },
  } as any;
}

const servicio = (negocios: any[]) => new CobrosService(prismaFalso(negocios));

describe('No procesados — las suspensiones de más de un mes salen del bucket', () => {
  it('tarjeta: un suspendido hace 40 días NO cuenta; uno de hace 10 sí', async () => {
    const viejo = await servicio([negocio({ id: 'v', suspendedAt: diasAntes(40) })]).summary(null, AHORA);
    expect(viejo.noProcesados.count).toBe(0);
    expect(viejo.noProcesados.amountUsd).toBe(0);

    const reciente = await servicio([negocio({ id: 'r', suspendedAt: diasAntes(10) })]).summary(null, AHORA);
    expect(reciente.noProcesados.count).toBe(1);
    expect(reciente.noProcesados.amountUsd).toBe(150);
  });

  it('lista: el suspendido viejo tampoco aparece, aunque su vencimiento sea reciente', async () => {
    // currentPeriodEnd reciente (dentro de la ventana) pero suspendido hace 40
    // días: solo la regla nueva por `suspendedAt` lo saca.
    const filas: any[] = await servicio([
      negocio({ id: 'v', brandName: 'Viejo', suspendedAt: diasAntes(40), currentPeriodEnd: diasAntes(3) }),
      negocio({ id: 'r', brandName: 'Reciente', suspendedAt: diasAntes(8), currentPeriodEnd: diasAntes(3) }),
    ]).detail(null, 'no-procesados', AHORA, { days: 36500 });
    expect(filas.map((f) => f.negocio)).toEqual(['Reciente']);
  });

  it('frontera: exactamente 30 días cuenta; 31 no', async () => {
    const treinta = await servicio([negocio({ suspendedAt: diasAntes(30) })]).summary(null, AHORA);
    expect(treinta.noProcesados.count).toBe(1);
    const treintaYuno = await servicio([negocio({ suspendedAt: diasAntes(31) })]).summary(null, AHORA);
    expect(treintaYuno.noProcesados.count).toBe(0);
  });

  it('EN_GRACIA (recién vencido, aún no suspendido) cuenta siempre, sin importar la antigüedad', async () => {
    // Activo, ciclo vencido hace 2 días, sin renovar → EN_GRACIA (día 2 de 5).
    const enGracia = negocio({
      id: 'g', brandName: 'En gracia', status: 'ACTIVE', suspendedAt: null,
      currentPeriodEnd: diasAntes(2), lastChargeAt: diasAntes(95),
    });
    const r = await servicio([enGracia]).summary(null, AHORA);
    expect(r.noProcesados.count).toBe(1);
  });

  it('legacy sin suspendedAt: se data por el vencimiento (currentPeriodEnd viejo → fuera)', async () => {
    const r = await servicio([
      negocio({ id: 'leg', suspendedAt: null, currentPeriodEnd: diasAntes(90), firstFailedAt: null }),
    ]).summary(null, AHORA);
    expect(r.noProcesados.count).toBe(0);
  });
});
