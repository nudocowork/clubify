import { describe, it, expect, vi } from 'vitest';
import {
  porcentajeDeDescuentoDelNombre,
  precioDelCobroConDescuento,
  usdDelCobro,
} from './oferta-con-descuento';
import { HotmartService } from './hotmart.service';
import { ConciliadorDeIngresosService } from '../finance/conciliador-de-ingresos.service';
import { vigilarBaseContraContabilidad } from '../referrals/base-contra-contabilidad';

/**
 * OFERTA DE DESCUENTO (2026-12-12, la contadora: «que no vuelva a pasar»).
 *
 * TABÚ CLUB (HP1803643937) y Alaska (HP0694628738) compraron el trimestral con
 * la oferta `lbzv79oc` «Clubify Plan Trimestral 50% Off» (~75 USD). La comisión
 * de TAFMPWK5 (10 %) nació sobre 150 → 15 en vez de 7,50, y Contabilidad tuvo
 * que corregirse a mano a 75. Los payloads son los de producción, recortados.
 */

const COMPRA_ALASKA = {
  offer: { code: 'lbzv79oc', name: 'Plan trimestral 50% off', coupon_code: 'Plan trimestral 50% off', description: '50% off' },
  price: { value: 273933.82, currency_value: 'COP' },
  full_price: { value: 276617, currency_value: 'COP' },
  original_offer_price: { value: 78.36, currency_value: 'USD' },
  transaction: 'HP0694628738',
  recurrence_number: 1,
};
const PLAN_ALASKA = 'Clubify Plan Trimestral 50% Off';

/** Lo que el webhook le pregunta a la regla con un payload de Hotmart. */
const precioDe = (compra: any, plan: string | null, canonicoUsd: number) =>
  precioDelCobroConDescuento({
    codigoDeOferta: compra.offer?.code,
    nombreDelPlan: plan,
    nombreDeLaOferta: compra.offer?.name,
    cupon: compra.offer?.coupon_code,
    canonicoUsd,
    usdCobrado: usdDelCobro(compra),
  });

describe('regla única: el precio del plan de un cobro con oferta de descuento', () => {
  it('lbzv79oc (Alaska, TABÚ) → 75, aunque Hotmart cobre 273.933 COP', () => {
    expect(precioDe(COMPRA_ALASKA, PLAN_ALASKA, 150)?.precioUsd).toBe(75);
  });

  it('trimestral normal 04u23bz7 → no es descuento (manda el canónico 150)', () => {
    const compra = { offer: { code: '04u23bz7' }, price: { value: 541498, currency_value: 'COP' }, original_offer_price: { value: 156.2, currency_value: 'USD' } };
    expect(precioDe(compra, 'Plan Trimestral 150 USD', 150)).toBeNull();
  });

  it('legacy mensual vkfveas1 → no es descuento (manda el precio del negocio, 50)', () => {
    const compra = { offer: { code: 'vkfveas1' }, original_offer_price: { value: 52.3, currency_value: 'USD' } };
    expect(precioDe(compra, 'Clubify - Tarjeta de fidelización', 68)).toBeNull();
  });

  it('los planes con abono NO son descuento, aunque traigan cupón (comisión sobre el plan completo)', () => {
    const trimestral = { offer: { code: 'iqbgp4fq', name: 'PAGO130', coupon_code: 'PAGO130' }, original_offer_price: { value: 135.82, currency_value: 'USD' } };
    const mensual = { offer: { code: 'n8e031ty', name: '48 USD', coupon_code: '48 USD' }, original_offer_price: { value: 50.14, currency_value: 'USD' } };
    expect(precioDe(trimestral, 'Plan Trimestral 150 USD', 150)).toBeNull();
    expect(precioDe(mensual, 'Plan Mensual 68 USD', 68)).toBeNull();
  });

  it('renovación de la oferta cobrada al precio LLENO → no es descuento (150)', () => {
    const renovacion = { ...COMPRA_ALASKA, recurrence_number: 2, original_offer_price: { value: 156.7, currency_value: 'USD' } };
    expect(precioDe(renovacion, PLAN_ALASKA, 150)).toBeNull();
  });

  it('renovación de la oferta cobrada CON descuento → sigue en 75', () => {
    const renovacion = { ...COMPRA_ALASKA, recurrence_number: 2, transaction: 'HP-R2' };
    expect(precioDe(renovacion, PLAN_ALASKA, 150)?.precioUsd).toBe(75);
  });

  it('sin USD en el payload manda el nombre (nunca el value en moneda local)', () => {
    const sinUsd = { offer: COMPRA_ALASKA.offer, price: COMPRA_ALASKA.price };
    expect(usdDelCobro(sinUsd)).toBeNull();
    expect(precioDe(sinUsd, PLAN_ALASKA, 150)?.precioUsd).toBe(75);
  });

  it('una oferta nueva de descuento se reconoce por el nombre, sobre el canónico de su periodicidad', () => {
    const compra = { offer: { code: 'nueva123', name: 'Plan mensual 30% off' }, original_offer_price: { value: 49.9, currency_value: 'USD' } };
    expect(precioDe(compra, 'Plan Mensual 30% Off', 68)?.precioUsd).toBe(47.6);
  });

  it('el nombre: «50% Off» sí; «150 USD», «PAGO130», «48 USD» no', () => {
    expect(porcentajeDeDescuentoDelNombre('Clubify Plan Trimestral 50% Off')).toBe(50);
    expect(porcentajeDeDescuentoDelNombre('Plan 20 % de descuento')).toBe(20);
    expect(porcentajeDeDescuentoDelNombre('Plan Trimestral 150 USD', 'PAGO130', '48 USD')).toBeNull();
    expect(porcentajeDeDescuentoDelNombre('Plan Anual fraccionado 470 USD')).toBeNull();
  });
});

// ── La comisión ─────────────────────────────────────────────────────────────

const NICOLAS = { id: 'nicolas', code: 'TAFMPWK5', role: 'AMBASSADOR', commissionPercent: 10, fixedCommissionUsd: null, parentCode: null };

function webhook(opts: { precioDelNegocio: number | null; periodicidad: string; canonico: number; ingreso?: { grossUsd: number } | null }) {
  const svc = Object.create(HotmartService.prototype) as any;
  svc.logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  svc.prisma = {
    tenant: {
      findUnique: vi.fn(async () => ({
        lastChargeAt: new Date('2026-11-29T15:00:00.000Z'),
        subscriptionPriceUsd: opts.precioDelNegocio,
        planPeriodicity: opts.periodicidad,
        whiteLabelId: null,
      })),
    },
    setting: { findUnique: vi.fn(async () => null) },
    referralUse: {
      findMany: vi.fn(async () => [
        { id: 'use-nicolas', referralCodeId: 'nicolas', status: 'PAYING', createdAt: new Date('2026-11-20'), referralCode: NICOLAS, commissions: [] },
      ]),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: any) => ({ id: 'nuevo', ...data })),
      update: vi.fn(async () => ({})),
    },
    commission: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => data),
    },
    incomeRecord: {
      findFirst: vi.fn(async () =>
        opts.ingreso ? { grossUsd: opts.ingreso.grossUsd, tenantId: 'alaska', businessGroupId: null, status: 'PAGADO' } : null,
      ),
    },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  svc.referralsService = {
    slugForWhiteLabelId: vi.fn(async () => 'clubify'),
    getBrandCommissionMode: vi.fn(async () => 'PERCENT_RECURRING'),
    ventaParaReglas: vi.fn(async () => null),
    ajustesDeReglas: vi.fn(async () => ({ pct: {}, fijos: {}, reglas: {} })),
  };
  svc.commissionExceptions = { resolvePercent: vi.fn(async (_t: string, _c: string, fb: number) => fb) };
  svc.getCanonicalBundlePrice = vi.fn(async () => opts.canonico);
  svc.generateSocioCommission = vi.fn(async () => undefined);
  return svc;
}

const directa = (svc: any) => {
  const d = svc.prisma.commission.create.mock.calls[0]?.[0]?.data;
  return d ? { monto: d.amount, base: Number(d.baseAmountUsd) } : null;
};

describe('la comisión nace sobre la misma cifra que Contabilidad', () => {
  it('Alaska: oferta lbzv79oc → base 75, comisión 7,50 al 10 % (antes 15 sobre 150)', async () => {
    const svc = webhook({ precioDelNegocio: null, periodicidad: 'TRIMESTRAL', canonico: 150 });
    await svc.generateReferralCommission({ tenantId: 'alaska', paidAmount: null, transactionId: 'HP0694628738', baseDelCobroUsd: 75 });
    expect(directa(svc)).toEqual({ monto: 7.5, base: 75 });
    // El 10 % del socio, si lo hay, también sobre 75.
    expect(svc.generateSocioCommission.mock.calls[0][1]).toBe(75);
  });

  it('trimestral normal 04u23bz7 → base 150, comisión 15', async () => {
    const svc = webhook({ precioDelNegocio: null, periodicidad: 'TRIMESTRAL', canonico: 150 });
    await svc.generateReferralCommission({ tenantId: 't', paidAmount: null, transactionId: 'HP-N', baseDelCobroUsd: null });
    expect(directa(svc)).toEqual({ monto: 15, base: 150 });
  });

  it('legacy mensual vkfveas1 (negocio a 50) → base 50, comisión 5', async () => {
    const svc = webhook({ precioDelNegocio: 50, periodicidad: 'MENSUAL', canonico: 68 });
    await svc.generateReferralCommission({ tenantId: 't', paidAmount: null, transactionId: 'HP-L' });
    expect(directa(svc)).toEqual({ monto: 5, base: 50 });
  });

  it('abono iqbgp4fq: la comisión sigue sobre el plan completo (150), y no es «monto distinto» contra 130', async () => {
    const svc = webhook({ precioDelNegocio: null, periodicidad: 'TRIMESTRAL', canonico: 150, ingreso: { grossUsd: 130 } });
    await svc.generateReferralCommission({ tenantId: 'alaska', paidAmount: null, transactionId: 'HP-A', baseDelCobroUsd: null });
    expect(directa(svc)).toEqual({ monto: 15, base: 150 });
    expect(svc.prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('defensa: si Contabilidad ya tiene el cobro con otra cifra, queda en el AuditLog y en el log', async () => {
    const svc = webhook({ precioDelNegocio: null, periodicidad: 'TRIMESTRAL', canonico: 150, ingreso: { grossUsd: 75 } });
    await svc.generateReferralCommission({ tenantId: 'alaska', paidAmount: null, transactionId: 'HP0694628738' });
    expect(svc.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(svc.prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'COMMISSION_BASE_MISMATCH',
      metadata: { tx: 'HP0694628738', baseUsd: 150, ingresoUsd: 75 },
    });
    expect(svc.logger.warn).toHaveBeenCalled();
  });

  it('el reparto del vendedor recibe el mismo precio del cobro', async () => {
    const svc = Object.create(HotmartService.prototype) as any;
    svc.logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    svc.prisma = { tenant: { findUnique: vi.fn(async () => ({ whiteLabelId: null })) } };
    svc.referralsService = {
      getAttributionChain: vi.fn(async () => ({ vendor: { id: 'v' }, embajador: { id: 'e' }, influencer: null, sourceCodeId: 'v' })),
      getBrandCommissionModeByWhiteLabelId: vi.fn(async () => 'PERCENT_RECURRING'),
      generateCommissionsForPayment: vi.fn(async () => ({ generated: 2, skipped: 0 })),
    };
    await svc.generarComisionesDeCobro({ tenantId: 'x', transaccionId: 'HP-V', montoCanonicoUsd: 150, baseDelCobroUsd: 75 });
    expect(svc.referralsService.generateCommissionsForPayment.mock.calls[0][0]).toMatchObject({ baseUsd: 75 });
  });
});

describe('Contabilidad: el conciliador usa la misma regla', () => {
  it('un cobro de lbzv79oc sin fila en el libro entra a 75, no a 150', async () => {
    const svc = Object.create(ConciliadorDeIngresosService.prototype) as any;
    svc.prisma = { setting: { findUnique: vi.fn(async () => null) } };
    const payload = { data: { purchase: COMPRA_ALASKA, subscription: { plan: { name: PLAN_ALASKA } } } };
    const importe = await svc.importeDeHotmart(COMPRA_ALASKA, payload, { planPeriodicity: 'TRIMESTRAL', subscriptionPriceUsd: null });
    expect(importe).toBe(75);
  });
});

describe('vigilarBaseContraContabilidad', () => {
  const prisma = (fila: any) => ({
    incomeRecord: { findFirst: vi.fn(async () => fila) },
    auditLog: { create: vi.fn(async () => ({})) },
  });
  const logger = { warn: vi.fn() };

  it('misma cifra → nada', async () => {
    const p = prisma({ grossUsd: 75, tenantId: 't', businessGroupId: null, status: 'PAGADO' });
    expect((await vigilarBaseContraContabilidad(p, logger, { tenantId: 't', transaccionId: 'HP', baseUsd: 75, origen: 'x' })).distinto).toBe(false);
    expect(p.auditLog.create).not.toHaveBeenCalled();
  });

  it('cobro de un grupo o de otro negocio → no se compara', async () => {
    const grupo = prisma({ grossUsd: 150, tenantId: null, businessGroupId: 'g', status: 'PAGADO' });
    const otro = prisma({ grossUsd: 150, tenantId: 'otro', businessGroupId: null, status: 'PAGADO' });
    expect((await vigilarBaseContraContabilidad(grupo, logger, { tenantId: 't', transaccionId: 'HP', baseUsd: 68, origen: 'x' })).distinto).toBe(false);
    expect((await vigilarBaseContraContabilidad(otro, logger, { tenantId: 't', transaccionId: 'HP', baseUsd: 68, origen: 'x' })).distinto).toBe(false);
  });

  it('sin transacción o si la base de datos falla → nunca lanza', async () => {
    const roto = { incomeRecord: { findFirst: vi.fn(async () => { throw new Error('caída'); }) } };
    await expect(vigilarBaseContraContabilidad(roto, logger, { tenantId: 't', transaccionId: 'HP', baseUsd: 75, origen: 'x' })).resolves.toMatchObject({ distinto: false });
    await expect(vigilarBaseContraContabilidad(roto, logger, { tenantId: 't', transaccionId: null, baseUsd: 75, origen: 'x' })).resolves.toMatchObject({ distinto: false });
  });
});
