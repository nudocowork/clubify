import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BillingService } from './billing.service';
import { HotmartService } from './hotmart.service';
import { elegirPagoVigente, periodoAjustado } from './pago-vigente';

/**
 * Devolución o cancelación con OTRO PAGO VIGENTE (la burguesía, 2026-12-12).
 *
 * Pagó el mes por transferencia el 27-nov (ciclo 27-nov → 27-dic). Hotmart le
 * cobró además dos veces el 5-dic (sub L5OJ250G) y una 2.ª suscripción falló el
 * 12-dic (failedPaymentCount = 1). Clubify reembolsa los dos cobros y cancela
 * las suscripciones. La contadora: el pago manual sigue vigente → la plataforma
 * sigue activa, y al cliente no se le avisa de ninguna suspensión.
 *
 * Se prueba de punta a punta: el aviso de Hotmart entra por `HotmartService` y
 * la lógica corre en el `BillingService` real, sobre una base falsa.
 */

const AHORA = new Date('2026-12-12T15:00:00.000Z');
const TENANT = 'be71eacb-4202-427b-b5f1-333c96ded9bd';

function cumple(fila: Record<string, any>, where: Record<string, any> = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR' || k === 'AND') return true;
    const x = fila[k];
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v && x === v.not) return false;
      if ('in' in v && !v.in.includes(x)) return false;
      if ('notIn' in v && v.notIn.includes(x)) return false;
      if ('gte' in v && !(x >= v.gte)) return false;
      if ('gt' in v && !(x > v.gt)) return false;
      if ('lte' in v && !(x <= v.lte)) return false;
      if ('lt' in v && !(x < v.lt)) return false;
      return true;
    }
    return x === v;
  });
}

function montar(opts: { conPagoManual: boolean }) {
  const t: Record<string, any> = {
    id: TENANT,
    brandName: 'la burguesia',
    status: 'ACTIVE',
    trialEndsAt: null,
    planPeriodicity: 'MENSUAL',
    // El cobro de Hotmart del 5-dic lo corrió al 5-ene.
    currentPeriodEnd: new Date('2027-01-05T12:00:00.000Z'),
    failedPaymentCount: 1,
    firstFailedAt: new Date('2026-12-12T10:00:00.000Z'),
    canceledAt: null,
    cancelSource: null,
    cancelReason: null,
    suspendReason: null,
    suspendedAt: null,
    cancelNoticeSentAt: null,
    cancelNoticeTemplate: null,
    hotmartSubscriberCode: 'L5OJ250G',
    hotmartTransactionId: 'HP1459528689',
    stripeSubscriptionId: null,
    manualPayment: false,
  };
  const manuales = opts.conPagoManual
    ? [
        {
          id: 'mp-27nov',
          tenantId: TENANT,
          periodStart: new Date('2026-11-27T15:00:00.000Z'),
          periodEnd: new Date('2026-12-27T15:00:00.000Z'),
        },
      ]
    : [];
  const ingresos: Array<Record<string, any>> = [
    ...(opts.conPagoManual
      ? [
          {
            id: 'b40065cb',
            tenantId: TENANT,
            gateway: 'MANUAL',
            externalTxId: 'mp-27nov',
            saleDate: new Date('2026-11-27T15:00:00.000Z'),
            grossUsd: 68,
            status: 'PAGADO',
            category: 'RENOVACION',
            planPeriodicity: 'MENSUAL',
          },
        ]
      : []),
    {
      id: 'ing-hp1',
      tenantId: TENANT,
      gateway: 'HOTMART',
      externalTxId: 'HP4277799058',
      saleDate: new Date('2026-12-05T14:00:00.000Z'),
      grossUsd: 68,
      status: 'PAGADO',
      category: 'RENOVACION',
      planPeriodicity: 'MENSUAL',
    },
    {
      id: 'ing-hp2',
      tenantId: TENANT,
      gateway: 'HOTMART',
      externalTxId: 'HP1459528689',
      saleDate: new Date('2026-12-05T14:05:00.000Z'),
      grossUsd: 68,
      status: 'PAGADO',
      category: 'RENOVACION',
      planPeriodicity: 'MENSUAL',
    },
  ];
  const comisiones: Array<Record<string, any>> = [
    { id: 'com-hp1', externalTxId: 'HP4277799058', hotmartTransactionId: null },
    { id: 'com-hp2', externalTxId: 'HP1459528689', hotmartTransactionId: null },
    // La comisión del pago manual: tiene que quedar intacta (y ser la única).
    { id: 'com-manual', externalTxId: 'mp-27nov', hotmartTransactionId: null },
  ].map((c) => ({
    amount: 13.6,
    status: 'PENDING',
    paymentStatus: 'PENDING',
    amountPaid: 0,
    payoutBatchId: null,
    notes: null,
    recipientCodeId: 'rc-closer',
    referralUseId: 'ru-1',
    businessGroupId: null,
    businessDate: null,
    createdAt: new Date('2026-12-05T14:00:00.000Z'),
    payoutItem: null,
    ...c,
  }));

  const sms: Array<{ phone: string; body: string; ctx: any }> = [];
  const alertasEquipo: string[] = [];
  const auditado: any[] = [];
  const prisma: any = {
    tenant: {
      findUnique: async () => ({ ...t }),
      findFirst: async () => ({ ...t }),
      update: async ({ data }: any) => Object.assign(t, data),
      updateMany: async ({ where, data }: any) => {
        for (const k of ['cancelNoticeSentAt', 'cancelNoticeTemplate'] as const) {
          if (k in where && (where[k] ?? null) !== (t[k] ?? null)) return { count: 0 };
        }
        Object.assign(t, data);
        return { count: 1 };
      },
    },
    manualPayment: { findMany: async ({ where }: any) => manuales.filter((m) => cumple(m, where)) },
    incomeRecord: {
      findFirst: async ({ where }: any) => ingresos.find((i) => cumple(i, where)) ?? null,
      findMany: async ({ where }: any) => ingresos.filter((i) => cumple(i, where)),
      count: async () => 0,
    },
    commission: {
      findMany: async ({ where }: any) =>
        comisiones.filter(
          (c) =>
            c.status !== 'REJECTED' &&
            (where?.OR ?? []).some(
              (o: any) =>
                (o.externalTxId && o.externalTxId === c.externalTxId) ||
                (o.hotmartTransactionId && o.hotmartTransactionId === c.hotmartTransactionId),
            ),
        ),
      findFirst: async () => null,
      updateMany: async ({ where, data }: any) => {
        const c = comisiones.find((x) => x.id === where.id);
        if (!c) return { count: 0 };
        Object.assign(c, data);
        return { count: 1 };
      },
      create: async () => null,
    },
    payoutBatch: { findMany: async () => [] },
    user: { findFirst: async () => ({ fullName: 'Dueño Burguesía' }) },
    setting: { findUnique: async () => null },
    whiteLabel: { findFirst: async () => ({ id: 'wl-clubify' }), findUnique: async () => null },
  };
  const income: any = {
    marcarDevuelto: vi.fn(async (gateway: string, tx: string, estado: string) => {
      const i = ingresos.find((x) => x.gateway === gateway && x.externalTxId === tx && x.status === 'PAGADO');
      if (!i) return false;
      i.status = estado;
      return true;
    }),
  };
  const billing = new BillingService(
    prisma,
    {
      sendSmsWithCreds: async (_c: unknown, phone: string, body: string, ctx: unknown) => {
        sms.push({ phone, body, ctx });
        return { ok: true };
      },
    } as any,
    { render: async (id: string) => `[${id}]` } as any,
    {} as any,
    { log: (x: unknown) => auditado.push(x) } as any,
    { sendInternalAlert: async (_p: string, body: string) => (alertasEquipo.push(body), { ok: true }) } as any,
    { estaConfigurada: () => false } as any,
    income,
  );
  vi.spyOn(billing, 'resolveBillingTarget').mockImplementation(async () => ({
    creds: { locationId: 'loc', apiKey: 'k', switchNumber: null },
    phone: '+573000000000',
  }) as any);
  vi.spyOn(billing, 'releaseBrandCreditOnSuspend').mockImplementation(async () => false);

  const brandEmail: any = { sendTemplate: vi.fn(async () => null) };
  const hotmart = new HotmartService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    billing,
    {} as any,
    {} as any,
    {} as any,
    { render: vi.fn(async () => 'texto') } as any,
    brandEmail,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  const churn = vi.spyOn(hotmart as any, 'churnReferral').mockImplementation(async () => null);
  vi.spyOn(hotmart as any, 'notifyReferralChain').mockImplementation(async () => null);
  vi.spyOn(hotmart as any, 'maybeSendAdminNotice').mockImplementation(async () => false);
  const aviso = (event: string, tx?: string) =>
    (hotmart as any).runEventLogic(
      event,
      {
        id: t.id,
        brandName: t.brandName,
        status: t.status,
        hotmartSubscriberCode: t.hotmartSubscriberCode,
        hotmartTransactionId: t.hotmartTransactionId,
        currentPeriodEnd: t.currentPeriodEnd,
        firstFailedAt: t.firstFailedAt,
        failedPaymentCount: t.failedPaymentCount,
        manualPayment: t.manualPayment,
      },
      { event, data: { purchase: { transaction: tx, approved_date: Date.UTC(2026, 11, 5, 14, 0, 0) } } },
    );
  return { billing, hotmart, t, ingresos, comisiones, sms, alertasEquipo, auditado, brandEmail, churn, aviso, income };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AHORA);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('(a) reembolso del cobro actual con un pago manual vigente', () => {
  it('el negocio sigue ACTIVO, sin cancelación, sin SMS ni correo al cliente y sin referido perdido', async () => {
    const m = montar({ conPagoManual: true });
    // Primero el cobro «viejo» (no es el hotmartTransactionId) y luego el actual.
    await m.aviso('PURCHASE_REFUNDED', 'HP4277799058');
    const r = await m.aviso('PURCHASE_REFUNDED', 'HP1459528689');

    expect(r.action).toBe('refund_with_active_payment');
    expect(m.t.status).toBe('ACTIVE');
    expect(m.t.canceledAt).toBeNull();
    expect(m.t.suspendReason).toBeNull();
    expect(m.sms).toHaveLength(0);
    expect(m.brandEmail.sendTemplate).not.toHaveBeenCalled();
    expect(m.churn).not.toHaveBeenCalled();
  });

  it('los dos ingresos de Hotmart quedan REEMBOLSADOS y sus comisiones anuladas; la del pago manual, intacta', async () => {
    const m = montar({ conPagoManual: true });
    await m.aviso('PURCHASE_REFUNDED', 'HP4277799058');
    await m.aviso('PURCHASE_REFUNDED', 'HP1459528689');
    const estado = Object.fromEntries(m.ingresos.map((i) => [i.externalTxId, i.status]));
    expect(estado).toEqual({ 'mp-27nov': 'PAGADO', HP4277799058: 'REEMBOLSADO', HP1459528689: 'REEMBOLSADO' });
    const com = Object.fromEntries(m.comisiones.map((c) => [c.id, c.status]));
    expect(com).toEqual({ 'com-hp1': 'REJECTED', 'com-hp2': 'REJECTED', 'com-manual': 'PENDING' });
  });

  it('el período vuelve a lo que cubre el pago manual (27-dic), en cualquier orden de reembolso', async () => {
    for (const orden of [
      ['HP4277799058', 'HP1459528689'],
      ['HP1459528689', 'HP4277799058'],
    ]) {
      const m = montar({ conPagoManual: true });
      for (const tx of orden) await m.aviso('PURCHASE_REFUNDED', tx);
      expect(m.t.currentPeriodEnd.toISOString()).toBe('2026-12-27T15:00:00.000Z');
    }
  });

  it('al equipo le llega el aviso informativo de que sigue activo', async () => {
    // (El primero de los dos cobros dobles tiene al otro como «pago sustituto»
    // —mismo día, mismo monto—: eso no cambia. El que decide es el segundo.)
    const m = montar({ conPagoManual: true });
    await m.aviso('PURCHASE_REFUNDED', 'HP4277799058');
    await m.aviso('PURCHASE_REFUNDED', 'HP1459528689');
    const ultima = m.alertasEquipo[m.alertasEquipo.length - 1];
    expect(ultima).toContain('SIGUE ACTIVO');
    expect(ultima).toContain('HP1459528689');
    expect(ultima).toContain('27 de dic');
  });
});

describe('(b) reembolso sin ningún otro pago: como siempre', () => {
  it('el reembolso del cobro actual cancela y desconecta, con SMS, correo de cierre y referido perdido', async () => {
    const m = montar({ conPagoManual: false });
    await m.aviso('PURCHASE_REFUNDED', 'HP4277799058');
    const r = await m.aviso('PURCHASE_REFUNDED', 'HP1459528689');
    expect(r.action).toBe('suspended');
    expect(m.t.status).toBe('SUSPENDED');
    expect(m.t.suspendReason).toBe('DEVOLUCION');
    expect(m.t.cancelSource).toBe('REEMBOLSO');
    expect(m.sms.map((s) => s.ctx.templateId)).toEqual(['cancel_aviso_reembolso']);
    expect(m.brandEmail.sendTemplate).toHaveBeenCalledWith({ templateId: 'email_refunded', tenantId: TENANT });
    expect(m.churn).toHaveBeenCalled();
    expect(m.comisiones.find((c) => c.id === 'com-hp2')!.status).toBe('REJECTED');
  });
});

describe('(c) cancelación de la suscripción con un cobro fallido y un pago manual vigente', () => {
  it('Hotmart avisa la cancelación: no se cancela, no se desconecta y no se le avisa al cliente', async () => {
    const m = montar({ conPagoManual: true });
    await m.aviso('PURCHASE_REFUNDED', 'HP4277799058');
    await m.aviso('PURCHASE_REFUNDED', 'HP1459528689');
    const r = await m.aviso('SUBSCRIPTION_CANCELLATION');
    expect(r.action).toBe('ignorado_pago_manual_vigente');
    expect(m.t.status).toBe('ACTIVE');
    expect(m.t.canceledAt).toBeNull();
    expect(m.sms).toHaveLength(0);
    expect(m.brandEmail.sendTemplate).not.toHaveBeenCalled();
    expect(m.churn).not.toHaveBeenCalled();
  });

  it('sin pago manual, la misma cancelación con cobro fallido sí desconecta (regla de siempre)', async () => {
    const m = montar({ conPagoManual: false });
    m.ingresos.forEach((i) => (i.status = 'REEMBOLSADO'));
    await m.aviso('SUBSCRIPTION_CANCELLATION');
    expect(m.t.status).toBe('SUSPENDED');
    expect(m.churn).toHaveBeenCalled();
  });

  it('cualquier cancelación «según lo pagado» respeta los días que cubre un pago vigente', async () => {
    const m = montar({ conPagoManual: true });
    const r = await m.billing.registrarCancelacion(TENANT, {
      origen: 'CLIENTE_PANEL',
      desconectar: 'segun_lo_pagado',
    });
    expect(r.desconectadoAhora).toBe(false);
    expect(m.t.status).toBe('ACTIVE');
  });
});

describe('elegirPagoVigente / periodoAjustado', () => {
  const manual = {
    id: 'mp',
    periodStart: new Date('2026-11-27T00:00:00Z'),
    periodEnd: new Date('2026-12-27T00:00:00Z'),
  };

  it('un pago manual devuelto no cuenta', () => {
    expect(elegirPagoVigente(AHORA, { manuales: [manual], cobros: [] })?.id).toBe('mp');
    expect(elegirPagoVigente(AHORA, { manuales: [manual], manualesDevueltos: ['mp'], cobros: [] })).toBeNull();
  });

  it('un pago manual cuyo ciclo ya terminó no cuenta', () => {
    expect(elegirPagoVigente(new Date('2026-12-28T00:00:00Z'), { manuales: [manual], cobros: [] })).toBeNull();
  });

  it('la transacción que se devuelve nunca es su propio pago vigente', () => {
    const cobro = {
      id: 'i',
      externalTxId: 'HP1',
      gateway: 'HOTMART',
      saleDate: new Date('2026-12-05T00:00:00Z'),
      grossUsd: 68,
      status: 'PAGADO',
    };
    expect(elegirPagoVigente(AHORA, { manuales: [], cobros: [cobro] })?.externalTxId).toBe('HP1');
    expect(elegirPagoVigente(AHORA, { manuales: [], cobros: [cobro], excluirTx: 'HP1' })).toBeNull();
    expect(elegirPagoVigente(AHORA, { manuales: [], cobros: [cobro], soloManual: true })).toBeNull();
  });

  it('no recorta un período que el cobro devuelto no fijó (días puestos a mano)', () => {
    const vigente = { hasta: new Date('2026-12-27T00:00:00Z') };
    expect(
      periodoAjustado({
        currentPeriodEnd: new Date('2027-01-05T00:00:00Z'),
        finDelCobroDevuelto: new Date('2027-01-05T00:00:00Z'),
        vigente,
      })?.toISOString(),
    ).toBe('2026-12-27T00:00:00.000Z');
    expect(
      periodoAjustado({
        currentPeriodEnd: new Date('2027-02-01T00:00:00Z'),
        finDelCobroDevuelto: new Date('2027-01-05T00:00:00Z'),
        vigente,
      }),
    ).toBeNull();
    expect(
      periodoAjustado({
        currentPeriodEnd: new Date('2026-12-20T00:00:00Z'),
        finDelCobroDevuelto: new Date('2027-01-05T00:00:00Z'),
        vigente,
      }),
    ).toBeNull();
  });
});
