import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import {
  deriveRenewalState,
  type RenewalConfig,
  type RenewalState,
} from '../billing/dunning';
import {
  getCanonicalBundlePrice,
  CANONICAL_BUNDLE_PRICES,
} from '../common/plan-pricing';
import { normalizePlanPeriod } from '../common/plan-period';
import { estadoComercial } from '../common/estado-comercial';
import { SOLO_LO_COBRADO } from '../finance/categorias-de-ingreso';

/**
 * Dashboard de cobros (Fase 5) — FUENTE ÚNICA de las 3 tarjetas 🔴🟢🟡 y sus
 * vistas de detalle. Clasifica cada negocio/grupo con `deriveRenewalState` (la
 * MISMA regla que suspende, de la Fase 1/2), así el dashboard, el panel y el
 * motor de dinero nunca se contradicen.
 *
 *   🔴 Próximos cobros   = COBRO_PROXIMO (currentPeriodEnd dentro de la ventana)
 *   🟢 Pagos procesados  = IncomeRecord del rango (dinero REALMENTE cobrado)
 *   🟡 No procesados      = EN_GRACIA + SUSPENDIDO (fallaron / siguen pendientes)
 *   ⚫ Canceladas         = canceló la suscripción. Sale de las otras tarjetas:
 *      no se le va a cobrar, así que ni es un cobro próximo ni un pago fallido.
 *
 * El trial vencido (SUSPENDIDO_TRIAL) no sale en ninguna: nunca hubo un cobro
 * que pudiera fallar. `deriveRenewalState` lo ve como SUSPENDIDO y sumaba el
 * precio de un plan que jamás contrató.
 *
 * Un SUSPENDIDO de hace más de un mes tampoco sale de "No procesados": ya es
 * churn y no una cuenta por cobrar (Javier, 2026-12-04). Ver
 * `suspensionOlvidada`; la MISMA regla en la tarjeta y en su lista.
 *
 * Todo respeta el aislamiento por marca (wlId): null = Clubify/global.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (x: unknown) => (x == null ? 0 : Number(x));

const MS_POR_SEMANA = 7 * 24 * 60 * 60 * 1000;
/** 12 semanas: suficiente para ver una racha sin que la chispa se vuelva ruido. */
const SEMANAS_DE_HISTORIAL = 12;

/**
 * Cambio porcentual de la última semana contra la anterior.
 * Null cuando no hay base contra la que comparar (semana anterior en 0) o
 * cuando la serie es demasiado corta: mejor no pintar delta que pintar uno
 * que no significa nada.
 */
function deltaSemanal(serie: SemanaProcesados[]): number | null {
  if (serie.length < 2) return null;
  const actual = serie[serie.length - 1].amountUsd;
  const previa = serie[serie.length - 2].amountUsd;
  if (previa === 0) return null;
  return round2(((actual - previa) / previa) * 100);
}

/**
 * Un negocio suspendido hace más de un mes ya es churn, no una cuenta por
 * cobrar: sale del bucket "No procesados" (Javier, 2026-12-04). Antes el panel
 * sumaba el precio del plan de suspensiones de hace meses como si fueran dinero
 * pendiente, inflando una cifra que no iba a entrar nunca.
 *
 * Se data por `suspendedAt` (lo escriben el cron de trials y la cancelación);
 * si falta —datos legacy— cae al vencimiento/fallo para no quedar sin fecha.
 */
const DIAS_PARA_OLVIDAR_SUSPENSION = 30;
function fechaDeSuspension(t: {
  suspendedAt: Date | null;
  firstFailedAt?: Date | null;
  currentPeriodEnd: Date | null;
}): Date | null {
  return t.suspendedAt ?? t.firstFailedAt ?? t.currentPeriodEnd ?? null;
}
function suspensionOlvidada(ref: Date | null, now: Date): boolean {
  return (
    ref != null &&
    now.getTime() - ref.getTime() > DIAS_PARA_OLVIDAR_SUSPENSION * 24 * 60 * 60 * 1000
  );
}

export type CobrosBucket = 'proximos' | 'procesados' | 'no-procesados' | 'canceladas';

/** Un punto de la serie semanal: la ventana [semanaDesde, +7 días). */
export interface SemanaProcesados {
  semanaDesde: Date;
  count: number;
  amountUsd: number;
}

export interface CobrosSummary {
  proximos: { count: number; amountUsd: number };
  procesados: { count: number; amountUsd: number };
  noProcesados: { count: number; amountUsd: number };
  canceladas: { count: number; amountUsd: number };
  /**
   * Historial semanal de "Pagos procesados" para la sparkline de la tarjeta.
   *
   * Solo esta tarjeta lo tiene, y no por capricho: `procesados` sale de
   * IncomeRecord, que son hechos con fecha, así que la semana 7 se puede
   * recalcular hoy. Las otras tres se derivan del estado ACTUAL de los
   * negocios (deriveRenewalState) — no hay forma de saber cuántos estaban
   * "en gracia" hace siete semanas sin una tabla de snapshots que no existe.
   * Inventarles una línea sería dibujar datos que nadie midió.
   */
  procesadosSerie: SemanaProcesados[];
  /**
   * Cambio de la última semana contra la anterior, en %. Null cuando la semana
   * anterior fue 0: dividir por cero da "+∞ %", que no informa de nada.
   */
  procesadosDeltaPct: number | null;
  generatedAt: Date;
}

export interface CobroProximoRow {
  tenantId: string | null;
  groupId: string | null;
  negocio: string;
  esGrupo: boolean;
  fechaCobro: Date | null;
  plan: string;
  periodicidad: string;
  montoUsd: number;
  metodo: string; // 'Hotmart' | 'Stripe' | 'Pago por fuera'
  ultimoPago: Date | null;
  estado: RenewalState;
}

export interface CobroProcesadoRow {
  tenantId: string | null;
  negocio: string;
  tipo: 'Primer pago' | 'Recurrencia';
  plan: string;
  periodicidad: string;
  montoUsd: number;
  metodo: string;
  pasarela: string;
  idTx: string;
  fecha: Date;
}

export interface CobroFallidoRow {
  tenantId: string | null;
  groupId: string | null;
  negocio: string;
  esGrupo: boolean;
  fechaPrevista: Date | null;
  diasVencidos: number;
  estado: RenewalState;
  graceLabel: string | null;
  graceDaysLeft: number | null;
  fechaSuspension: Date | null;
  plan: string;
  periodicidad: string;
  montoUsd: number;
  metodo: string;
  ultimoIntento: Date | null;
}

export interface CobroCanceladoRow {
  tenantId: string;
  negocio: string;
  fechaCancelacion: Date | null;
  /** Hasta cuándo tiene lo que ya pagó. */
  servicioHasta: Date | null;
  sigueActivo: boolean;
  plan: string;
  periodicidad: string;
  montoUsd: number;
  metodo: string;
}

@Injectable()
export class CobrosService {
  constructor(private prisma: PrismaService) {}

  private async graceDays(): Promise<number> {
    const row = await this.prisma.setting
      .findUnique({ where: { key: 'billing.graceDays' } })
      .catch(() => null);
    const n = row?.value != null ? parseInt(row.value, 10) : NaN;
    return Number.isFinite(n) && n >= 1 && n <= 30 ? n : 5;
  }

  private cfg(graceDays: number, proximoCobroDays = 7): RenewalConfig {
    return {
      graceDays,
      reminderDay: 1,
      noticeDay: 2,
      staleCapDays: 60,
      proximoCobroDays,
    };
  }

  /** Mapa periodicidad → precio canónico (con override del panel de landing). */
  private async canonicalPrices(): Promise<Record<string, number>> {
    const periods = Object.keys(CANONICAL_BUNDLE_PRICES);
    const out: Record<string, number> = {};
    for (const p of periods) {
      out[p] = await getCanonicalBundlePrice(this.prisma, p);
    }
    return out;
  }

  /** Monto del ciclo de un negocio: precio pactado (override) ?? canónico. */
  private amountForTenant(
    t: { subscriptionPriceUsd: unknown; planPeriodicity: string | null },
    canonical: Record<string, number>,
  ): number {
    const real = num(t.subscriptionPriceUsd);
    if (real > 0) return real;
    return canonical[normalizePlanPeriod(t.planPeriodicity)] ?? 0;
  }

  private amountForGroup(
    g: { priceUsd: unknown; planPeriodicity: string | null },
    canonical: Record<string, number>,
  ): number {
    const real = num(g.priceUsd);
    if (real > 0) return real;
    return canonical[normalizePlanPeriod(g.planPeriodicity)] ?? 0;
  }

  private metodoTenant(t: {
    manualPayment: boolean;
    whiteLabelSlug?: string | null;
    stripeSubscriptionId?: string | null;
  }): string {
    if (t.manualPayment) return 'Pago por fuera';
    if (t.stripeSubscriptionId) return 'Stripe';
    return 'Hotmart';
  }

  // ── Carga común: tenants (excluye miembros de grupo) + grupos ──────────────
  private tenantWhere(wlId: string | null) {
    return {
      isCampaignHost: false,
      businessGroupId: null,
      deletedAt: null,
      ...(wlId ? { whiteLabelId: wlId } : {}),
    };
  }

  private tenantSelect() {
    return {
      id: true,
      brandName: true,
      status: true,
      planPeriodicity: true,
      subscriptionPriceUsd: true,
      currentPeriodEnd: true,
      firstFailedAt: true,
      lastPaymentAttemptAt: true,
      lastChargeAt: true,
      failedPaymentCount: true,
      suspendedAt: true,
      canceledAt: true,
      trialEndsAt: true,
      manualPayment: true,
      stripeSubscriptionId: true,
    } as const;
  }

  /**
   * Serie semanal del dinero realmente cobrado, de la más antigua a la más
   * reciente. El último punto cubre [now-7d, now), que es exactamente la
   * ventana que muestra la tarjeta: así la chispa termina en la cifra grande
   * en vez de contar otra historia.
   *
   * Se agrupa en memoria y no con SQL crudo a propósito: son 12 semanas de
   * ingresos (decenas de filas, con índice por [whiteLabelId, saleDate]), y
   * un date_trunc nos ataría a Postgres y a su zona horaria.
   */
  async serieProcesados(
    wlId: string | null,
    now: Date,
    semanas = SEMANAS_DE_HISTORIAL,
  ): Promise<SemanaProcesados[]> {
    const desde = new Date(now.getTime() - semanas * MS_POR_SEMANA);

    const filas = await this.prisma.incomeRecord.findMany({
      where: {
        ...SOLO_LO_COBRADO,
        saleDate: { gte: desde },
        ...(wlId ? { whiteLabelId: wlId } : {}),
      },
      select: { saleDate: true, grossUsd: true },
    });

    const buckets: SemanaProcesados[] = Array.from({ length: semanas }, (_, i) => ({
      semanaDesde: new Date(desde.getTime() + i * MS_POR_SEMANA),
      count: 0,
      amountUsd: 0,
    }));

    for (const f of filas) {
      const i = Math.floor((f.saleDate.getTime() - desde.getTime()) / MS_POR_SEMANA);
      // Un ingreso fechado justo en `now` (o con reloj adelantado) cae en el
      // índice `semanas`, fuera del array: lo acercamos al último bucket en vez
      // de perderlo, que es dinero cobrado de verdad.
      const b = buckets[Math.min(Math.max(i, 0), semanas - 1)];
      b.count++;
      b.amountUsd += num(f.grossUsd);
    }

    return buckets.map((b) => ({ ...b, amountUsd: round2(b.amountUsd) }));
  }

  // ── Resumen (las 3 tarjetas) ───────────────────────────────────────────────
  async summary(wlId: string | null, now: Date): Promise<CobrosSummary> {
    const graceDays = await this.graceDays();
    const cfg = this.cfg(graceDays);
    const canonical = await this.canonicalPrices();
    const since7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [tenants, groups, income, procesadosSerie] = await Promise.all([
      this.prisma.tenant.findMany({
        where: this.tenantWhere(wlId),
        select: this.tenantSelect(),
      }),
      this.prisma.businessGroup.findMany({
        where: { deletedAt: null, ...(wlId ? { whiteLabelId: wlId } : {}) },
        select: {
          id: true,
          name: true,
          status: true,
          planPeriodicity: true,
          priceUsd: true,
          currentPeriodEnd: true,
          failedPaymentCount: true,
          suspendedAt: true,
          lastChargeAt: true,
        },
      }),
      this.prisma.incomeRecord.aggregate({
        where: { ...SOLO_LO_COBRADO, saleDate: { gte: since7 }, ...(wlId ? { whiteLabelId: wlId } : {}) },
        _count: { _all: true },
        _sum: { grossUsd: true },
      }),
      this.serieProcesados(wlId, now),
    ]);

    let proxCount = 0;
    let proxAmt = 0;
    let failCount = 0;
    let failAmt = 0;
    let cancCount = 0;
    let cancAmt = 0;

    for (const t of tenants) {
      const estado = estadoComercial(t);
      if (estado === 'CANCELADO') {
        cancCount++;
        cancAmt += this.amountForTenant(t, canonical);
        continue;
      }
      if (estado === 'SUSPENDIDO_TRIAL') continue;
      const r = deriveRenewalState(t, now, cfg);
      if (r.state === 'COBRO_PROXIMO') {
        proxCount++;
        proxAmt += this.amountForTenant(t, canonical);
      } else if (r.state === 'EN_GRACIA' || r.state === 'SUSPENDIDO') {
        if (r.state === 'SUSPENDIDO' && suspensionOlvidada(fechaDeSuspension(t), now)) continue;
        failCount++;
        failAmt += this.amountForTenant(t, canonical);
      }
    }
    for (const g of groups) {
      const r = deriveRenewalState(
        {
          status: g.status,
          suspendedAt: g.suspendedAt,
          failedPaymentCount: g.failedPaymentCount,
          firstFailedAt: null,
          lastPaymentAttemptAt: null,
          currentPeriodEnd: g.currentPeriodEnd,
          lastChargeAt: g.lastChargeAt,
        },
        now,
        cfg,
      );
      if (r.state === 'COBRO_PROXIMO') {
        proxCount++;
        proxAmt += this.amountForGroup(g, canonical);
      } else if (r.state === 'EN_GRACIA' || r.state === 'SUSPENDIDO') {
        if (r.state === 'SUSPENDIDO' && suspensionOlvidada(g.suspendedAt ?? g.currentPeriodEnd, now)) continue;
        failCount++;
        failAmt += this.amountForGroup(g, canonical);
      }
    }

    return {
      proximos: { count: proxCount, amountUsd: round2(proxAmt) },
      procesados: {
        count: income._count._all,
        amountUsd: round2(num(income._sum.grossUsd)),
      },
      noProcesados: { count: failCount, amountUsd: round2(failAmt) },
      canceladas: { count: cancCount, amountUsd: round2(cancAmt) },
      procesadosSerie,
      procesadosDeltaPct: deltaSemanal(procesadosSerie),
      generatedAt: now,
    };
  }

  // ── Detalle de cada bucket ─────────────────────────────────────────────────
  async detail(
    wlId: string | null,
    bucket: CobrosBucket,
    now: Date,
    opts: { days?: number } = {},
  ) {
    if (bucket === 'proximos') return this.detailProximos(wlId, now, opts.days ?? 7);
    if (bucket === 'procesados') return this.detailProcesados(wlId, now, opts.days ?? 7);
    if (bucket === 'canceladas') return this.detailCanceladas(wlId, now, opts.days ?? 36500);
    return this.detailNoProcesados(wlId, now, opts.days ?? 30);
  }

  private async detailProximos(
    wlId: string | null,
    now: Date,
    days: number,
  ): Promise<CobroProximoRow[]> {
    const graceDays = await this.graceDays();
    const cfg = this.cfg(graceDays, days);
    const canonical = await this.canonicalPrices();
    const [tenants, groups] = await Promise.all([
      this.prisma.tenant.findMany({
        where: this.tenantWhere(wlId),
        select: this.tenantSelect(),
      }),
      this.prisma.businessGroup.findMany({
        where: { deletedAt: null, ...(wlId ? { whiteLabelId: wlId } : {}) },
        select: {
          id: true,
          name: true,
          status: true,
          planPeriodicity: true,
          priceUsd: true,
          currentPeriodEnd: true,
          failedPaymentCount: true,
          suspendedAt: true,
          lastChargeAt: true,
        },
      }),
    ]);
    const rows: CobroProximoRow[] = [];
    for (const t of tenants) {
      if (estadoComercial(t) === 'CANCELADO') continue;
      const r = deriveRenewalState(t, now, cfg);
      if (r.state !== 'COBRO_PROXIMO') continue;
      rows.push({
        tenantId: t.id,
        groupId: null,
        negocio: t.brandName,
        esGrupo: false,
        fechaCobro: t.currentPeriodEnd,
        plan: normalizePlanPeriod(t.planPeriodicity),
        periodicidad: normalizePlanPeriod(t.planPeriodicity),
        montoUsd: round2(this.amountForTenant(t, canonical)),
        metodo: this.metodoTenant(t),
        ultimoPago: t.lastChargeAt,
        estado: r.state,
      });
    }
    for (const g of groups) {
      const r = deriveRenewalState(
        {
          status: g.status,
          suspendedAt: g.suspendedAt,
          failedPaymentCount: g.failedPaymentCount,
          firstFailedAt: null,
          lastPaymentAttemptAt: null,
          currentPeriodEnd: g.currentPeriodEnd,
          lastChargeAt: g.lastChargeAt,
        },
        now,
        cfg,
      );
      if (r.state !== 'COBRO_PROXIMO') continue;
      rows.push({
        tenantId: null,
        groupId: g.id,
        negocio: g.name,
        esGrupo: true,
        fechaCobro: g.currentPeriodEnd,
        plan: normalizePlanPeriod(g.planPeriodicity),
        periodicidad: normalizePlanPeriod(g.planPeriodicity),
        montoUsd: round2(this.amountForGroup(g, canonical)),
        metodo: 'Hotmart',
        ultimoPago: g.lastChargeAt,
        estado: r.state,
      });
    }
    rows.sort(
      (a, b) => (a.fechaCobro?.getTime() ?? 0) - (b.fechaCobro?.getTime() ?? 0),
    );
    return rows;
  }

  private async detailProcesados(
    wlId: string | null,
    now: Date,
    days: number,
  ): Promise<CobroProcesadoRow[]> {
    const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const recs = await this.prisma.incomeRecord.findMany({
      where: { ...SOLO_LO_COBRADO, saleDate: { gte: since }, ...(wlId ? { whiteLabelId: wlId } : {}) },
      orderBy: { saleDate: 'desc' },
      take: 500,
      select: {
        tenantId: true,
        brandName: true,
        planPeriodicity: true,
        productName: true,
        grossUsd: true,
        isFirstPayment: true,
        gateway: true,
        externalTxId: true,
        saleDate: true,
      },
    });
    return recs.map((r) => ({
      tenantId: r.tenantId,
      negocio: r.brandName ?? '—',
      tipo: r.isFirstPayment ? ('Primer pago' as const) : ('Recurrencia' as const),
      plan: r.productName ?? normalizePlanPeriod(r.planPeriodicity),
      periodicidad: normalizePlanPeriod(r.planPeriodicity),
      montoUsd: round2(num(r.grossUsd)),
      metodo: r.gateway === 'MANUAL' ? 'Pago por fuera' : 'Tarjeta',
      pasarela: r.gateway,
      idTx: r.externalTxId,
      fecha: r.saleDate,
    }));
  }

  private async detailNoProcesados(
    wlId: string | null,
    now: Date,
    days: number,
  ): Promise<CobroFallidoRow[]> {
    const graceDays = await this.graceDays();
    const cfg = this.cfg(graceDays);
    const canonical = await this.canonicalPrices();
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const [tenants, groups] = await Promise.all([
      this.prisma.tenant.findMany({
        where: this.tenantWhere(wlId),
        select: this.tenantSelect(),
      }),
      this.prisma.businessGroup.findMany({
        where: { deletedAt: null, ...(wlId ? { whiteLabelId: wlId } : {}) },
        select: {
          id: true,
          name: true,
          status: true,
          planPeriodicity: true,
          priceUsd: true,
          currentPeriodEnd: true,
          failedPaymentCount: true,
          suspendedAt: true,
          lastChargeAt: true,
        },
      }),
    ]);
    const rows: CobroFallidoRow[] = [];
    const pushIf = (
      r: ReturnType<typeof deriveRenewalState>,
      base: Omit<
        CobroFallidoRow,
        'diasVencidos' | 'estado' | 'graceLabel' | 'graceDaysLeft' | 'fechaSuspension'
      >,
      suspendedAt: Date | null,
    ) => {
      if (r.state !== 'EN_GRACIA' && r.state !== 'SUSPENDIDO') return;
      if (r.state === 'SUSPENDIDO') {
        // Regla de negocio (Javier, 2026-12-04): un suspendido de hace más de
        // un mes ya es churn, no cuenta por cobrar — fuera del bucket. Misma
        // regla que la tarjeta, así el conteo y la lista cuadran.
        if (suspensionOlvidada(suspendedAt ?? base.fechaPrevista, now)) return;
        // Filtro de ventana de la UI: los SUSPENDIDO fuera de la ventana no saturan.
        if (base.fechaPrevista && base.fechaPrevista.getTime() < cutoff.getTime()) return;
      }
      rows.push({
        ...base,
        diasVencidos: r.daysOverdue,
        estado: r.state,
        graceLabel: r.graceLabel,
        graceDaysLeft: r.graceDaysLeft,
        fechaSuspension: r.pauseDate,
      });
    };
    for (const t of tenants) {
      const estado = estadoComercial(t);
      if (estado === 'CANCELADO' || estado === 'SUSPENDIDO_TRIAL') continue;
      const r = deriveRenewalState(t, now, cfg);
      pushIf(r, {
        tenantId: t.id,
        groupId: null,
        negocio: t.brandName,
        esGrupo: false,
        fechaPrevista: t.firstFailedAt ?? t.currentPeriodEnd,
        plan: normalizePlanPeriod(t.planPeriodicity),
        periodicidad: normalizePlanPeriod(t.planPeriodicity),
        montoUsd: round2(this.amountForTenant(t, canonical)),
        metodo: this.metodoTenant(t),
        ultimoIntento: t.lastPaymentAttemptAt ?? t.currentPeriodEnd,
      }, t.suspendedAt);
    }
    for (const g of groups) {
      const r = deriveRenewalState(
        {
          status: g.status,
          suspendedAt: g.suspendedAt,
          failedPaymentCount: g.failedPaymentCount,
          firstFailedAt: null,
          lastPaymentAttemptAt: null,
          currentPeriodEnd: g.currentPeriodEnd,
          lastChargeAt: g.lastChargeAt,
        },
        now,
        cfg,
      );
      pushIf(r, {
        tenantId: null,
        groupId: g.id,
        negocio: g.name,
        esGrupo: true,
        fechaPrevista: g.currentPeriodEnd,
        plan: normalizePlanPeriod(g.planPeriodicity),
        periodicidad: normalizePlanPeriod(g.planPeriodicity),
        montoUsd: round2(this.amountForGroup(g, canonical)),
        metodo: 'Hotmart',
        ultimoIntento: g.currentPeriodEnd,
      }, g.suspendedAt);
    }
    // Más urgentes primero: más días vencidos arriba.
    rows.sort((a, b) => b.diasVencidos - a.diasVencidos);
    return rows;
  }

  private async detailCanceladas(
    wlId: string | null,
    now: Date,
    days: number,
  ): Promise<CobroCanceladoRow[]> {
    const canonical = await this.canonicalPrices();
    const desde = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const tenants = await this.prisma.tenant.findMany({
      where: { ...this.tenantWhere(wlId), canceledAt: { gte: desde } },
      select: this.tenantSelect(),
      orderBy: { canceledAt: 'desc' },
    });
    return tenants.map((t) => ({
      tenantId: t.id,
      negocio: t.brandName,
      fechaCancelacion: t.canceledAt,
      servicioHasta: t.currentPeriodEnd,
      sigueActivo: t.status === 'ACTIVE',
      plan: normalizePlanPeriod(t.planPeriodicity),
      periodicidad: normalizePlanPeriod(t.planPeriodicity),
      montoUsd: round2(this.amountForTenant(t, canonical)),
      metodo: this.metodoTenant(t),
    }));
  }
}
