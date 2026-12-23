import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { estadoComercial } from '../common/estado-comercial';
import { telefonoConIndicativo } from '../common/telefono-con-indicativo';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../common/prisma/prisma.service';
import { GrowBusinessService } from '../integrations/grow-business.service';
import { brandGrowCreds, BRAND_GROW_SELECT } from '../integrations/brand-sms-creds.util';
import { SmsTemplatesService } from './sms-templates.service';
import { fmtSmsDate } from './sms-templates';
import { BrandEmailService } from '../email/brand-email.service';
import { fmtEmailDate } from '../email/brand-email-templates';
import { addPlanPeriod } from '../common/plan-period';
import { pagoConFechaVieja } from './pago-con-fecha-vieja';
import { cycleCreditCostForTenant } from '../common/business-types';
import { AuditService } from '../audit/audit.service';
import { PreregAlertsService } from '../auth/prereg-alerts.service';
import { quienRecibeMensajesDeCobro } from './quien-recibe-cobros';
import {
  decideDunning,
  esMoraFantasma,
  pauseDateFor,
  deriveRenewalState,
  type RenewalStateResult,
} from './dunning';
import { diasDeFechaTardia } from './fecha-de-cobro';
import { desconectaAlCancelar, esCodigoHotmartReal } from './cancelacion';
import {
  PLANTILLA_DEL_AVISO,
  esOrigenDeDevolucion,
  nombreDeLaPasarela,
  notaDelEstado,
  origenQueManda,
  tocaAvisar,
  type OrigenDeCancelacion,
} from './estado-del-negocio';
import {
  revertirComisionesDeDevolucion,
  resumenDeDevolucion,
  type ResultadoDeDevolucion,
  type TipoDeDevolucion,
} from './revertir-devolucion';
import { MARCA_DE_ANULACION, motivoDeAnulacion } from './anular-comisiones-de-reembolso';
import { PREFIJO_AJUSTE } from './revertir-devolucion';
import { buscarPagoVigente, cicloDeUnCobro, periodoAjustado, type PagoVigente } from './pago-vigente';
import { IncomeRecordService } from '../finance/income-record.service';
import { HotmartApiService } from './hotmart-api.service';
import { invalidateTenantStatusCache } from '../common/guards/tenant-status.guard';
import { horaLocal, fechaLocal } from '../automations/hora-local';
import {
  CLAVE_ULTIMA_PASADA,
  CLAVE_VENTANA,
  dentroDeLaVentana,
  leerVentana,
  normalizarVentana,
  type VentanaDeEnvio,
} from './ventana-de-envio';
import {
  CLAVE_DATOS_DE_PAGO,
  TEMPLATE_DATOS_DE_PAGO,
  debeEnviarDatosDePago,
  leerDatosDePago,
  normalizarDatosDePago,
  type DatosDePagoManual,
} from './datos-de-pago-manual';

// Fase 3 (2026-08-31): alertas internas de cobro al equipo. Se envían por la
// subcuenta GB del equipo (sendInternalAlert) — la misma probada con el SMS de
// pagos. La spec pedía enviar DESDE +573167689240, pero ese número no está en el
// sistema; cuando su subcuenta exista, se cambia solo el remitente ahí.
const BILLING_ALERT_PHONES = [
  '+573135618300',
  '+573181666999',
  '+573248088401',
];

export type MotivoDeBaja = 'cancelacion' | 'reembolso' | 'contracargo' | 'disputa';

/**
 * El SMS al equipo cuando un negocio se va. Hasta el 15-09-2026 una
 * cancelación no le avisaba a nadie de dentro. Dice si ya se desconectó o
 * hasta cuándo sigue, que es lo primero que se pregunta al leerlo.
 */
export function textoDeCancelacion(
  brandName: string,
  motivo: MotivoDeBaja,
  estado: { desconectado: boolean; hasta: Date | null },
): string {
  const que =
    motivo === 'reembolso'
      ? '💸 REEMBOLSO'
      : motivo === 'contracargo'
        ? '💸 CONTRACARGO'
        : motivo === 'disputa'
          ? '💸 DISPUTA del pago'
          : '🚫 CANCELÓ la suscripción';
  const cuando = estado.desconectado
    ? ' Servicio desconectado.'
    : estado.hasta
      ? ` Pagó hasta el ${estado.hasta.toLocaleDateString('es-CO', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          timeZone: 'America/Bogota',
        })}: ese día se desconecta solo.`
      : '';
  return `${que}: ${brandName}.${cuando} (Clubify)`;
}

// Secuencia de mora (PDF 2026-07-01, P4). Día 0 = 1er cobro fallido o fecha
// de cobro vencida (lo que ocurra). El cron diario cuenta días calendario:
//   D+1 → recordatorio · D+2 → último aviso "mañana se pausa".
// 2026-08-31: la gracia por defecto pasó de 3 a 5 días (decisión del dueño).
// La gracia cubre los días 1..N; al día N+1 se auto-suspende (con N=5 → día 6).
const OVERDUE_REMINDER_DAY = 1;  // D+1 recordatorio
const OVERDUE_NOTICE_DAY = 2;    // D+2 aviso de pausa
const PAUSE_DAYS = 5;            // gracia por defecto (1..5) → día 6 suspende
// Más allá de este umbral asumimos data legacy (currentPeriodEnd viejo que
// nunca avanzó) y NO auto-suspendemos por la vía de "fecha vencida", para no
// pausar en masa cuentas antiguas al desplegar. La vía de cobro fallido
// (failedPaymentCount>0) no tiene este tope: es señal explícita de Hotmart.
const STALE_OVERDUE_CAP_DAYS = 60;
// Fase 2: un cobro dentro de estos días cuenta como "próximo" (dashboard 🔴).
const PROXIMO_COBRO_DAYS = 7;

export type TrialStatus = {
  status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELED';
  trialEndsAt: Date | null;
  daysLeftInTrial: number | null;
  currentPeriodEnd: Date | null;
  isActiveAccess: boolean;
  // Gracia post-trial: si trialEndsAt ya pasó pero queda gracia, el dueño
  // sigue con acceso. Estos campos permiten al frontend mostrar un banner
  // específico "trial vencido — X días de gracia restantes".
  gracePeriodDays: number;
  inGracePeriod: boolean;
  graceDaysLeft: number | null;
  // Prueba PAGA (tarjeta anclada, ej. enlace de 7 días de Sellea): el negocio
  // está en TRIAL pero ya tiene suscripción de Stripe y el cobro es automático
  // al terminar la prueba. Distinto de la prueba GRATIS (sin tarjeta), que sí
  // pide "completar el pago". El frontend usa esto para el copy correcto.
  paidTrial: boolean;
  // Fase 2: estado del ciclo de RENOVACIÓN/cobro (mora de dinero), derivado con
  // la MISMA regla que suspende (decideDunning). Distinto de la gracia de prueba
  // de arriba. Alimenta el panel del negocio y el dashboard de cobros.
  renewal: RenewalStateResult;
  /**
   * El dueño CANCELÓ la renovación y todavía le quedan días pagados.
   *
   * Cancelar ya no desconecta en el acto —eso se arregló el 2026-09-23, caso
   * LICORES EL AMANECER, que perdió tres días que había pagado—, pero el panel
   * no se enteraba: `getStatus` no devolvía nada de la cancelación, así que el
   * negocio cancelaba, seguía viendo todo normal y no tenía forma de saber
   * hasta cuándo. Con esto se puede pintar el aviso.
   *
   * `canceladaHasta` es el último día con acceso. Null = no ha cancelado.
   */
  canceledAt: Date | null;
  canceladaHasta: Date | null;
};

const TRIAL_DAYS = 10;

@Injectable()
export class BillingService {
  private logger = new Logger(BillingService.name);

  constructor(
    private prisma: PrismaService,
    private growBusiness: GrowBusinessService,
    private smsTemplates: SmsTemplatesService,
    private brandEmail: BrandEmailService,
    private audit: AuditService,
    private prereg: PreregAlertsService,
    private hotmartApi: HotmartApiService,
    // Para marcar el cobro como devuelto en Contabilidad en el mismo instante de
    // la devolución (antes esperaba a la conciliación de las 4:00, y mientras
    // tanto la comisión de la PM seguía contándolo).
    private incomeRecord?: IncomeRecordService,
  ) {}

  /**
   * Fase 3 — alerta interna de cobro al equipo (los 3 números). `kind`:
   * 'renovacion_fallida' (1er cobro fallido), 'suspendido' (auto-suspensión),
   * 'cancelado' (canceló, reembolso o contracargo; ver `textoDeCancelacion`).
   * Best-effort, no bloquea. Enviado por la subcuenta del equipo.
   */
  async notifyBillingTeam(
    kind:
      | 'renovacion_fallida'
      | 'suspendido'
      | 'pago_procesado'
      | 'autoreactivado'
      | 'cancelado'
      | 'sigue_activo'
      | 'disputa_ganada',
    brandName: string,
    opts?: {
      amountUsd?: number | null;
      renewal?: boolean;
      dias?: number;
      /** Solo en 'cancelado': por qué se va. */
      motivo?: MotivoDeBaja;
      /** Solo en 'cancelado': ya quedó desconectado (ahora o antes). */
      desconectado?: boolean;
      /** Solo en 'cancelado': hasta cuándo sigue activo, si no se desconectó. */
      hasta?: Date | null;
      /** Solo en 'sigue_activo': qué pasó (reembolso, cancelación en la pasarela…). */
      detalle?: string;
    },
  ): Promise<void> {
    const body =
      kind === 'disputa_ganada'
        ? `🟢 ${brandName}: Hotmart confirmó el cobro ${opts?.detalle ?? ''} que estaba en disputa. ` +
          `El negocio se REACTIVÓ y el ingreso volvió a Contabilidad. Revisar a mano las comisiones de ese cobro: se habían anulado. (Clubify)`
        : kind === 'sigue_activo'
        ? `ℹ️ ${brandName}: ${opts?.detalle ?? 'movimiento en la pasarela'}. Tiene un pago vigente` +
          `${opts?.hasta ? ` hasta el ${fmtSmsDate(opts.hasta)}` : ''}: el negocio SIGUE ACTIVO y no se le avisó nada al cliente. (Clubify)`
        : kind === 'cancelado'
        ? textoDeCancelacion(brandName, opts?.motivo ?? 'cancelacion', {
            desconectado: opts?.desconectado ?? false,
            hasta: opts?.hasta ?? null,
          })
        : kind === 'renovacion_fallida'
        ? `⚠️ Cobro FALLIDO: ${brandName}. Entró en gracia (5 días). Revisar en Clubify.`
        : kind === 'suspendido'
          ? `🔴 SUSPENDIDO por falta de pago: ${brandName}. Revisar en Clubify.`
          : kind === 'autoreactivado'
            ? `🟡 ${brandName} se reactivó SOLO por ${opts?.dias ?? 3} días para ir a pagar. Si no paga, vuelve a pausarse. (Clubify)`
            : `✅ Pago procesado${opts?.renewal ? ' (renovación)' : ''}: ${brandName}. (Clubify)`;
    await Promise.all(
      BILLING_ALERT_PHONES.map((phone) =>
        this.prereg
          .sendInternalAlert(phone, body)
          .catch((e) =>
            this.logger.warn(
              `notifyBillingTeam a ${phone} falló: ${(e as Error).message}`,
            ),
          ),
      ),
    );
  }

  /** Fase 3 — envío de PRUEBA de la alerta de cobro a los 3 números. */
  async testBillingTeamAlert(): Promise<{ ok: boolean; phones: string[] }> {
    const results = await Promise.all(
      BILLING_ALERT_PHONES.map((phone) =>
        this.prereg
          .sendInternalAlert(
            phone,
            '🧪 Prueba · alertas internas de cobro (cobro fallido / suspensión) activas. (Clubify)',
          )
          .then((r) => r.ok)
          .catch(() => false),
      ),
    );
    return { ok: results.some(Boolean), phones: BILLING_ALERT_PHONES };
  }

  // ── PDF 1256 §2/§8: gracia configurable, liberación de crédito, auditoría ──

  /** Días de gracia antes de suspender por mora. Configurable desde el panel
   *  (Setting `billing.graceDays`). Default 5. Rango 1..30. La gracia cubre los
   *  días 1..N; al día N+1 se suspende (ver processOverdueAccounts). */
  async getGraceDays(): Promise<number> {
    const row = await this.prisma.setting
      .findUnique({ where: { key: 'billing.graceDays' } })
      .catch(() => null);
    const n = row?.value != null ? parseInt(row.value, 10) : NaN;
    return Number.isFinite(n) && n >= 1 && n <= 30 ? n : PAUSE_DAYS;
  }

  async setGraceDays(days: number): Promise<number> {
    const n = Math.max(1, Math.min(30, Math.round(days)));
    await this.prisma.setting.upsert({
      where: { key: 'billing.graceDays' },
      update: { value: String(n) },
      create: { key: 'billing.graceDays', value: String(n) },
    });
    return n;
  }

  /** Auditoría best-effort de un evento del ciclo de suscripción (PDF 1256 §8). */
  async auditLifecycle(
    action: string,
    tenantId: string | null,
    metadata: Record<string, unknown> = {},
  ) {
    await this.audit
      .log({ tenantId: tenantId ?? undefined, action, resource: 'subscription', metadata })
      .catch(() => null);
  }

  /**
   * PDF 1256 §2: al suspender un negocio de MARCA BLANCA que había consumido un
   * crédito, se devuelve 1 crédito al inventario de la marca. Idempotente
   * (creditReleasedAt): nunca libera 2 veces el mismo ciclo. NO aplica a Clubify
   * (paga directo, sin crédito) ni a marcas ilimitadas. Auditado.
   */
  async releaseBrandCreditOnSuspend(tenantId: string, reason: string): Promise<boolean> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        brandName: true,
        creditReleasedAt: true,
        whiteLabelId: true,
        businessType: true,
        infolinkTier: true,
        planPeriodicity: true,
        whiteLabel: { select: { id: true, slug: true, creditsUnlimited: true } },
      },
    });
    if (!t || t.creditReleasedAt) return false; // ya liberado este ciclo
    const wl = t.whiteLabel;
    if (!wl || wl.slug === 'clubify' || wl.creditsUnlimited) return false; // no aplica
    // Evidencia de que se consumió un crédito por este negocio (si nunca se
    // consumió, no hay nada que devolver).
    const consumed = await this.prisma.creditTransaction.findFirst({
      where: { whiteLabelId: wl.id, tenantId: t.id, type: 'CONSUME' },
      select: { id: true },
    });
    if (!consumed) return false;
    // Se libera el costo del ciclo según el tipo de negocio × periodicidad
    // (mismo valor que se cobró al activar/renovar: InfoLink mensual = 0.1).
    const cost = cycleCreditCostForTenant(t.businessType, t.infolinkTier, t.planPeriodicity);
    // Devolver el crédito + registrar en el ledger + auditar. Marca idempotente.
    await this.prisma.$transaction([
      this.prisma.whiteLabel.update({
        where: { id: wl.id },
        data: { creditsAvailable: { increment: cost } },
      }),
      this.prisma.creditTransaction.create({
        data: {
          whiteLabelId: wl.id,
          tenantId: t.id,
          type: 'REFUND',
          amount: cost,
          note: `Crédito liberado por suspensión (${reason})`,
        },
      }),
      this.prisma.tenant.update({
        where: { id: t.id },
        data: { creditReleasedAt: new Date() },
      }),
    ]);
    await this.auditLifecycle('subscription.credit_released', t.id, {
      whiteLabelId: wl.id,
      reason,
    });
    this.logger.log(`Crédito liberado a marca ${wl.slug} por suspensión de ${t.brandName} (${reason})`);
    return true;
  }

  /** Limpia la marca de liberación al reactivar/renovar (permite liberar en un
   *  ciclo futuro). Best-effort. */
  async clearCreditRelease(tenantId: string) {
    await this.prisma.tenant
      .update({ where: { id: tenantId }, data: { creditReleasedAt: null } })
      .catch(() => null);
  }

  /**
   * Helper: encontrar el celular del dueño para SMS. Prioridad:
   *   1. user.phone (TENANT_OWNER)
   *   2. tenant.whatsappPhone
   *   3. tenant.phone
   * Devuelve null si no hay ninguno → silently skip el SMS.
   */
  private async ownerPhone(tenantId: string): Promise<string | null> {
    const owner = await this.prisma.user.findFirst({
      where: { tenantId, role: 'TENANT_OWNER', isActive: true },
      select: { phone: true },
      orderBy: { createdAt: 'asc' },
    });
    if (owner?.phone?.trim()) return owner.phone;
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { whatsappPhone: true, phone: true },
    });
    // `||` y no `??`: el panel guardaba el campo vacío como '' y `'' ?? phone`
    // es ''. Así Hydor, Dolce vita, Cocoa Beauty y La Gloriosa se quedaban sin
    // un solo SMS de cobro teniendo un número bueno justo al lado.
    return t?.whatsappPhone?.trim() || t?.phone?.trim() || null;
  }

  /**
   * Resuelve credenciales + teléfono destino para enviar un SMS de
   * billing al tenant. Centraliza la lógica para que billing.service y
   * hotmart.service consuman desde aquí.
   *
   * Retorna null cuando: alertas apagadas explícitamente, sin creds
   * disponibles (ni subcuenta global ni propias del tenant), o sin
   * teléfono destino.
   *
   * Prioridades:
   *  - Creds:  billingAlertsAccountId (subcuenta global)  >  growBusiness* del tenant
   *  - Teléfono: billingAlertsPhone (override)  >  cascada ownerPhone()
   */
  async resolveBillingTarget(tenantId: string): Promise<{
    creds: { locationId: string; apiKey: string; switchNumber: number | null };
    phone: string;
  } | null> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        country: true,
        billingAlertsEnabled: true,
        billingAlertsPhone: true,
        billingAlertsAccountId: true,
        growBusinessLocationId: true,
        growBusinessApiKey: true,
        growBusinessSwitchNumber: true,
        whiteLabel: {
          select: {
            ...BRAND_GROW_SELECT,
            // P6 (PDF245): la subcuenta de la MARCA solo se usa si tiene el
            // módulo GROW_BUSINESS_SMS activo.
            modules: {
              where: { module: 'GROW_BUSINESS_SMS' },
              select: { enabled: true },
            },
          },
        },
      },
    });
    // Estas dos salidas son SILENCIOSAS a propósito: no hay nada que arreglar.
    // `billingAlertsEnabled=false` es una decisión del negocio, y avisarlo en
    // cada cobro sería ruido que tapa los casos que sí importan.
    if (!tenant || !tenant.billingAlertsEnabled) return null;

    let creds: {
      locationId: string;
      apiKey: string;
      switchNumber: number | null;
    } | null = null;
    if (tenant.billingAlertsAccountId) {
      const acc = await this.prisma.growBusinessAccount.findFirst({
        where: { id: tenant.billingAlertsAccountId, deletedAt: null },
        select: { locationId: true, apiKey: true, switchNumber: true },
      });
      if (acc) {
        creds = {
          locationId: acc.locationId,
          apiKey: acc.apiKey,
          switchNumber: acc.switchNumber,
        };
      }
    }
    if (!creds && tenant.growBusinessLocationId && tenant.growBusinessApiKey) {
      creds = {
        locationId: tenant.growBusinessLocationId,
        apiKey: tenant.growBusinessApiKey,
        switchNumber: tenant.growBusinessSwitchNumber,
      };
    }
    // Capa MARCA (P6 PDF245): la subcuenta GHL de la marca blanca solo se usa si
    // la marca tiene el módulo GROW_BUSINESS_SMS ACTIVO (nunca la de Clubify).
    // Las creds propias del negocio y la subcuenta global asignada no dependen
    // del módulo (ya se resolvieron arriba).
    if (!creds) {
      const smsModuleOn =
        tenant.whiteLabel?.modules?.some((m) => m.enabled) ?? false;
      if (smsModuleOn) creds = brandGrowCreds(tenant.whiteLabel);
    }
    // A partir de acá SÍ es mala configuración, y hasta ahora se iba en
    // silencio: los tres notifyOwner (Hotmart/Stripe/Cross) hacen
    // `if (!target) return;` sin log, así que un negocio con los avisos
    // ENCENDIDOS pero sin subcuenta o sin teléfono no recibía el SMS de su
    // cobro y no quedaba rastro de por qué. Se avisa acá, que es el único sitio
    // que conoce el motivo, y las tres pasarelas lo heredan.
    if (!creds) {
      this.logger.warn(
        `[AVISOS-COBRO] tenant ${tenantId}: los avisos están ENCENDIDOS pero no ` +
          `hay por dónde enviar (sin subcuenta asignada, sin credenciales propias, ` +
          `y la marca no tiene GROW_BUSINESS_SMS activo). No se envió el SMS.`,
      );
      return null;
    }

    // Con el indicativo del país del negocio: «3225998240» salía como
    // «+3225998240» (Bélgica). Ver `telefono-con-indicativo.ts`.
    const phone = telefonoConIndicativo(
      tenant.billingAlertsPhone?.trim() || (await this.ownerPhone(tenantId)),
      tenant.country,
    );
    if (!phone) {
      this.logger.warn(
        `[AVISOS-COBRO] tenant ${tenantId}: hay por dónde enviar pero no A QUIÉN ` +
          `(sin billingAlertsPhone y sin teléfono del dueño). No se envió el SMS.`,
      );
      return null;
    }

    return { creds, phone };
  }

  /**
   * El dueño cancela desde su panel (`POST /billing/cancel`).
   *
   * EL FALLO (LICORES EL AMANECER, 2026-09-23): esto suspendía EN EL ACTO. El
   * negocio había pagado su trimestre hasta el 26, recibió a las 14:00 el SMS
   * de «te cobramos en 3 días», entró a cancelar la renovación a las 14:08… y
   * perdió los tres días que ya tenía pagados. La función incluso calculaba
   * `accessUntil` con la fecha correcta, se la devolvía a la pantalla, y
   * suspendía igual.
   *
   * La regla correcta ya existía y es la misma que aplica el webhook de la
   * pasarela: `desconectaAlCancelar`. Cancelar avisa de que NO se renueve; no
   * renuncia a lo pagado. Las dos puertas deciden ahora con el mismo criterio.
   *
   * Tampoco marcaba `canceledAt`, así que el cron de cobro seguía tratando al
   * negocio como si fuera a renovar, y no dejaba rastro en la auditoría: la
   * suspensión aparecía de la nada y no había forma de saber quién la hizo.
   */
  async cancelSubscription(tenantId: string, reason?: string) {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        brandName: true,
        status: true,
        trialEndsAt: true,
        currentPeriodEnd: true,
        failedPaymentCount: true,
        hotmartSubscriberCode: true,
      },
    });
    if (!t) throw new Error('Tenant not found');

    // La misma puerta que el colaborador y las devoluciones: marca la
    // cancelación con su ORIGEN (el cliente, desde el panel), desconecta solo
    // si no le quedan días pagados, y le manda el SMS de «verifica también en
    // Hotmart» — una vez por proceso, aunque pulse el botón tres veces.
    const r = await this.registrarCancelacion(tenantId, {
      origen: 'CLIENTE_PANEL',
      motivo: reason?.trim() || null,
      desconectar: 'segun_lo_pagado',
      auditar: false,
    });
    const desconectarYa = r.desconectadoAhora;

    const accessUntil = t.currentPeriodEnd ?? t.trialEndsAt;
    this.audit.log({
      actorId: null,
      tenantId,
      action: 'billing.canceled_by_owner',
      resource: `tenant:${tenantId}`,
      metadata: {
        brandName: t.brandName,
        reason: reason?.trim() || null,
        previousStatus: t.status,
        suspendedNow: desconectarYa,
        accessUntil: accessUntil?.toISOString() ?? null,
        aviso: r.aviso,
      },
    });
    this.logger.log(
      `Tenant ${tenantId} canceló su suscripción. ` +
        (desconectarYa
          ? 'Sin días pagados por delante: desconectado.'
          : `Sigue activo hasta ${accessUntil?.toISOString() ?? '—'}.`) +
        ` Motivo: ${reason ?? '—'}`,
    );

    // También en HOTMART (Javier, 2026-09-30). Cancelar solo de nuestro lado
    // dejaba la suscripción viva allá: Hotmart cobraba el ciclo siguiente y
    // el webhook re-activaba al negocio como «arrepentido» — el cliente que
    // canceló seguía pagando. Best-effort A PROPÓSITO: la cancelación local
    // de arriba ya quedó escrita pase lo que pase con la API; si Hotmart no
    // responde, se audita y el equipo lo termina a mano.
    // `send_mail: false`: el correo que ve el cliente es el de SU marca, que
    // sale por nuestro propio webhook de cancelación.
    let canceladaEnPasarela = false;
    if (
      esCodigoHotmartReal(t.hotmartSubscriberCode) &&
      this.hotmartApi.estaConfigurada()
    ) {
      const r = await this.hotmartApi.cancelarSuscripcion(
        t.hotmartSubscriberCode!,
        { mandarCorreo: false },
      );
      canceladaEnPasarela = r.ok;
      this.audit.log({
        actorId: null,
        tenantId,
        action: r.ok
          ? 'billing.gateway_cancel_ok'
          : 'billing.gateway_cancel_failed',
        resource: `tenant:${tenantId}`,
        metadata: {
          subscriberCode: t.hotmartSubscriberCode,
          ...(r.ok ? { status: r.status } : { motivo: r.motivo }),
        },
      });
      if (!r.ok) {
        this.logger.warn(
          `Cancelación en Hotmart pendiente para ${t.brandName} (${t.hotmartSubscriberCode}): ${r.motivo}. Hay que cancelarla a mano en el panel de Hotmart.`,
        );
      }
    }
    return {
      ok: true,
      accessUntil,
      suspendedNow: desconectarYa,
      canceladaEnPasarela,
      // Para que el panel pueda decir «te enviamos un SMS…» o no.
      avisoEnviado: r.aviso.resultado === 'enviado',
    };
  }

  /**
   * LA puerta de toda cancelación: el cliente desde su panel, el cliente en la
   * pasarela, un colaborador, un reembolso, un contracargo o una disputa.
   *
   * Qué hace, siempre igual:
   *  1. Marca `canceledAt` (la primera fecha se conserva) con su ORIGEN y su
   *     MOTIVO. Una devolución pisa el origen de una cancelación anterior; al
   *     revés, no (ver `origenQueManda`).
   *  2. Desconecta según `desconectar`:
   *       · 'ya'             → en el acto (devolución del período actual).
   *       · 'segun_lo_pagado'→ solo si no le quedan días pagados
   *                            (`desconectaAlCancelar`): quien canceló hoy y
   *                            pagó el trimestre sigue hasta el final del
   *                            trimestre, y el cron lo desconecta ese día.
   *  3. Audita el cambio (`billing.cancelacion`) con origen, motivo y quién.
   *  4. Manda el SMS de «verifica que también quede cancelada en la pasarela»
   *     de la plantilla de su situación, una vez por proceso (`tocaAvisar`).
   *
   * Nunca lanza por el aviso: la cancelación ya quedó escrita.
   */
  async registrarCancelacion(
    tenantId: string,
    opts: {
      origen: OrigenDeCancelacion;
      motivo?: string | null;
      desconectar: 'ya' | 'segun_lo_pagado';
      actorId?: string | null;
      /** false si quien llama ya deja su propia auditoría (el panel del dueño). */
      auditar?: boolean;
      /** false para no mandar SMS (p. ej. una devolución de un cobro viejo). */
      avisar?: boolean;
    },
  ): Promise<ResultadoDeCancelacion> {
    const t: any = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        brandName: true,
        status: true,
        trialEndsAt: true,
        currentPeriodEnd: true,
        failedPaymentCount: true,
        canceledAt: true,
        cancelSource: true,
        cancelReason: true,
        cancelNoticeSentAt: true,
        cancelNoticeTemplate: true,
      },
    });
    if (!t) throw new Error('Tenant not found');
    const now = new Date();
    const origen = t.canceledAt ? origenQueManda(t.cancelSource, opts.origen) : opts.origen;
    const manda = origen === opts.origen;
    let desconectar =
      t.status !== 'SUSPENDED' &&
      (opts.desconectar === 'ya' || desconectaAlCancelar(t, now));
    // `desconectaAlCancelar` lee «cobro fallido» como «no le quedan días
    // pagados». No es cierto si otro pago cubre hoy (la burguesía, 2026-12-12:
    // falló una 2.ª suscripción de Hotmart con el mes pagado por
    // transferencia). Con días pagados, la cancelación respeta lo pagado.
    if (desconectar && opts.desconectar === 'segun_lo_pagado') {
      const vigente = await this.pagoVigente(tenantId, { hoy: now }).catch(() => null);
      if (vigente) desconectar = false;
    }
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: {
        canceledAt: t.canceledAt ?? now,
        cancelSource: origen,
        cancelReason: manda ? (opts.motivo?.trim() || null) : (t.cancelReason ?? null),
        ...(desconectar
          ? {
              status: 'SUSPENDED' as const,
              suspendedAt: now,
              suspendReason: esOrigenDeDevolucion(opts.origen) ? 'DEVOLUCION' : 'FIN_DEL_PERIODO_CANCELADO',
            }
          : {}),
      },
    });
    invalidateTenantStatusCache(tenantId);
    if (desconectar) {
      await this.releaseBrandCreditOnSuspend(tenantId, `cancelacion_${opts.origen.toLowerCase()}`).catch(() => false);
    }
    if (opts.auditar !== false) {
      this.audit.log({
        actorId: opts.actorId ?? null,
        tenantId,
        action: 'billing.cancelacion',
        resource: `tenant:${tenantId}`,
        metadata: {
          brandName: t.brandName,
          origen: opts.origen,
          origenQueQueda: origen,
          motivo: opts.motivo ?? null,
          estadoAnterior: t.status,
          canceladoAntes: t.canceledAt?.toISOString?.() ?? null,
          desconectadoAhora: desconectar,
          accesoHasta: !desconectar && t.status === 'ACTIVE' ? (t.currentPeriodEnd?.toISOString?.() ?? null) : null,
        },
      });
    }
    const aviso =
      opts.avisar === false
        ? ({ resultado: 'no_aplica', detalle: 'aviso desactivado para este caso' } as AvisoDeCancelacion)
        : await this.avisarCancelacion(tenantId, opts.origen, t).catch(
            (e) => ({ resultado: 'fallido', detalle: (e as Error).message }) as AvisoDeCancelacion,
          );
    return { desconectadoAhora: desconectar, origen, aviso };
  }

  /**
   * El SMS de «verifica que tu suscripción también quede cancelada en la
   * pasarela». Va al teléfono de cobros del negocio (el mismo de los
   * recordatorios de renovación: `billingAlertsPhone` → el del dueño), por la
   * subcuenta de su marca, y queda en el historial de mensajes del negocio
   * (MessageLog con su `tenantId`) con su resultado.
   *
   * UNA VEZ por proceso: el aviso se «reclama» con un UPDATE condicional sobre
   * lo que había (dos cancelaciones simultáneas: solo una gana) y, si el envío
   * falla, se devuelve el reclamo para que un intento posterior pueda avisar.
   * El resultado —enviado, fallido, sin destino, apagado— queda en la
   * auditoría: es la constancia de que se le informó.
   */
  async avisarCancelacion(
    tenantId: string,
    origen: OrigenDeCancelacion,
    previo?: { cancelNoticeSentAt: Date | null; cancelNoticeTemplate: string | null },
  ): Promise<AvisoDeCancelacion> {
    const plantilla = PLANTILLA_DEL_AVISO[origen];
    if (!plantilla) return { resultado: 'no_aplica', detalle: 'esta situación no lleva aviso' };
    const antes =
      previo ??
      (await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { cancelNoticeSentAt: true, cancelNoticeTemplate: true },
      }));
    const ya = {
      cancelNoticeSentAt: antes?.cancelNoticeSentAt ?? null,
      cancelNoticeTemplate: antes?.cancelNoticeTemplate ?? null,
    };
    if (!tocaAvisar(ya, plantilla)) {
      return { resultado: 'ya_avisado', detalle: `ya se avisó (${ya.cancelNoticeTemplate}) el ${ya.cancelNoticeSentAt?.toISOString?.()}`, plantilla };
    }
    const reclamo = await this.prisma.tenant.updateMany({
      where: { id: tenantId, cancelNoticeSentAt: ya.cancelNoticeSentAt, cancelNoticeTemplate: ya.cancelNoticeTemplate },
      data: { cancelNoticeSentAt: new Date(), cancelNoticeTemplate: plantilla },
    });
    if (reclamo.count === 0) {
      return { resultado: 'ya_avisado', detalle: 'otro proceso acaba de avisar', plantilla };
    }
    const devolverReclamo = () =>
      this.prisma.tenant
        .updateMany({
          where: { id: tenantId, cancelNoticeTemplate: plantilla },
          data: { cancelNoticeSentAt: ya.cancelNoticeSentAt, cancelNoticeTemplate: ya.cancelNoticeTemplate },
        })
        .catch(() => null);

    let aviso: AvisoDeCancelacion;
    const target = await this.resolveBillingTarget(tenantId);
    if (!target) {
      aviso = {
        resultado: 'sin_destino',
        detalle: 'sin canal de SMS o sin teléfono (revisar los avisos de cobro del negocio)',
        plantilla,
      };
    } else {
      const negocio = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { brandName: true, hotmartSubscriberCode: true, stripeSubscriptionId: true },
      });
      const brandName = negocio?.brandName ?? '';
      const ownerName = (await this.ownerFirstName(tenantId)) || brandName;
      const texto = await this.smsTemplates.render(
        plantilla,
        { brandName, ownerName, pasarela: nombreDeLaPasarela(negocio ?? {}) },
        tenantId,
      );
      if (!texto.trim()) {
        aviso = { resultado: 'apagado', detalle: 'la plantilla está apagada en Automatizaciones', plantilla, telefono: target.phone };
      } else {
        const r: any = await this.growBusiness.sendSmsWithCreds(target.creds, target.phone, texto, {
          tenantId,
          templateId: plantilla,
          feature: 'billing',
        });
        aviso = r?.ok
          ? { resultado: 'enviado', detalle: 'SMS enviado', plantilla, telefono: target.phone }
          : { resultado: 'fallido', detalle: r?.message ?? 'el proveedor no confirmó el envío', plantilla, telefono: target.phone };
      }
    }
    if (aviso.resultado !== 'enviado') await devolverReclamo();
    this.audit.log({
      actorId: null,
      tenantId,
      action: 'billing.aviso_cancelacion',
      resource: `tenant:${tenantId}`,
      metadata: { origen, ...aviso },
    });
    if (aviso.resultado !== 'enviado') {
      this.logger.warn(`Aviso de cancelación a ${tenantId} (${plantilla}) NO enviado: ${aviso.resultado} — ${aviso.detalle}`);
    }
    return aviso;
  }

  /**
   * Un COLABORADOR cancela la suscripción desde el panel de administración.
   *
   * Hasta hoy el equipo solo tenía «Suspender», que dejaba al negocio como si
   * no hubiera pagado. Esto lo deja CANCELADO, con el motivo que escribió el
   * colaborador y quién lo hizo, cancela también en Hotmart por la API (lo
   * mismo que el botón del dueño) y le manda al dueño el SMS de «verifica que
   * quede cancelada en Hotmart» (Javier, 2026-11-23: que el colaborador cancele
   * en Clubify no garantiza que Hotmart deje de cobrar).
   *
   * Respeta lo pagado salvo que se pida desconectar ya: cancelar hoy un
   * trimestre pagado deja el servicio hasta el final del trimestre.
   */
  async cancelarPorColaborador(
    tenantId: string,
    actorId: string | null,
    body: { motivo: string; desconectarYa?: boolean },
  ) {
    // findFirst: pasa por el aislamiento por marca del middleware.
    const t = await this.prisma.tenant.findFirst({
      where: { id: tenantId },
      select: { id: true, brandName: true, status: true, currentPeriodEnd: true, hotmartSubscriberCode: true },
    });
    if (!t) throw new NotFoundException('Negocio no encontrado');
    const motivo = body.motivo?.trim();
    if (!motivo) throw new BadRequestException('Escribe el motivo de la cancelación.');

    const r = await this.registrarCancelacion(tenantId, {
      origen: 'COLABORADOR',
      motivo,
      desconectar: body.desconectarYa ? 'ya' : 'segun_lo_pagado',
      actorId,
    });

    let pasarela: { intentada: boolean; ok: boolean; motivo?: string } = { intentada: false, ok: false };
    if (esCodigoHotmartReal(t.hotmartSubscriberCode) && this.hotmartApi.estaConfigurada()) {
      const c = await this.hotmartApi.cancelarSuscripcion(t.hotmartSubscriberCode!, { mandarCorreo: false });
      pasarela = c.ok ? { intentada: true, ok: true } : { intentada: true, ok: false, motivo: c.motivo };
      this.audit.log({
        actorId,
        tenantId,
        action: c.ok ? 'billing.gateway_cancel_ok' : 'billing.gateway_cancel_failed',
        resource: `tenant:${tenantId}`,
        metadata: { subscriberCode: t.hotmartSubscriberCode, por: 'colaborador', ...(c.ok ? { status: c.status } : { motivo: c.motivo }) },
      });
    }
    await this.notifyBillingTeam('cancelado', `${t.brandName} (por un colaborador)`, {
      motivo: 'cancelacion',
      desconectado: r.desconectadoAhora || t.status === 'SUSPENDED',
      hasta: !r.desconectadoAhora && t.status === 'ACTIVE' ? (t.currentPeriodEnd ?? null) : null,
    }).catch(() => null);
    return { ok: true as const, ...r, pasarela };
  }

  /**
   * Un COLABORADOR registra que un cobro de este negocio se devolvió (lo
   * reembolsó él en la pasarela, o le llegó el contracargo por otra vía).
   *
   * Hace EXACTAMENTE lo mismo que el aviso de Hotmart (`aplicarDevolucion`), y
   * por eso da igual el orden: si después llega el aviso de Hotmart del mismo
   * cobro, no se revierte nada dos veces ni se manda un segundo SMS.
   *
   * NO devuelve el dinero en Hotmart: eso se hace en Hotmart. Esto registra
   * en Clubify lo que ya pasó allí.
   */
  async devolucionPorColaborador(
    tenantId: string,
    actorId: string | null,
    body: { externalTxId: string; tipo: 'REEMBOLSO' | 'CONTRACARGO'; nota?: string },
  ) {
    const t = await this.prisma.tenant.findFirst({
      where: { id: tenantId },
      select: { id: true, brandName: true },
    });
    if (!t) throw new NotFoundException('Negocio no encontrado');
    const tx = body.externalTxId?.trim();
    const ingreso = await this.prisma.incomeRecord.findFirst({
      where: { tenantId, externalTxId: tx },
      select: { id: true, gateway: true, saleDate: true, status: true, grossUsd: true },
    });
    if (!ingreso) {
      throw new BadRequestException('Ese cobro no aparece en Contabilidad para este negocio. Revisa la transacción.');
    }
    // ¿Es el cobro del período en curso? El más reciente de sus cobros de plan.
    // Devolver uno viejo no le quita el período que pagó después.
    const ultimo = await this.prisma.incomeRecord.findFirst({
      where: { tenantId, category: { not: 'OTRO' } },
      orderBy: { saleDate: 'desc' },
      select: { id: true },
    });
    const pedidoComoActual = !ultimo || ultimo.id === ingreso.id;
    const r = await this.aplicarDevolucion({
      tenantId,
      tx,
      tipo: body.tipo,
      gateway: ingreso.gateway as any,
      fechaDelCobro: ingreso.saleDate,
      actorId,
      nota: body.nota ?? null,
      esDelPeriodoActual: pedidoComoActual,
    });
    // Lo que se decidió de verdad: un pago sustituto lo vuelve «cobro viejo».
    const esDelPeriodoActual = r.esDelPeriodoActual;
    if (r.pagoVigente) {
      await this.notifyBillingTeam('sigue_activo', t.brandName, {
        detalle: `${body.tipo === 'CONTRACARGO' ? 'contracargo' : 'reembolso'} del cobro ${tx} (registrado por un colaborador)`,
        hasta: r.pagoVigente.hasta,
      }).catch(() => null);
    } else {
      await this.notifyBillingTeam(
        'cancelado',
        esDelPeriodoActual
          ? `${t.brandName} (registrada por un colaborador)`
          : `${t.brandName} (cobro ANTERIOR ${tx}; el negocio sigue activo, solo se revirtió el dinero)`,
        {
          motivo: body.tipo === 'CONTRACARGO' ? 'contracargo' : 'reembolso',
          desconectado: !!r.cancelacion?.desconectadoAhora,
          hasta: null,
        },
      ).catch(() => null);
    }
    return {
      ok: true as const,
      esDelPeriodoActual,
      ingresoMarcado: r.ingresoMarcado,
      estadoAnteriorDelIngreso: ingreso.status,
      comisionesAnuladas: r.comisiones?.anulacion.anuladas ?? 0,
      comisionesYaPagadas: r.comisiones?.anulacion.yaPagadas ?? 0,
      ajustes: r.comisiones?.ajustes ?? [],
      equipo: r.comisiones?.equipo ?? null,
      socio: r.comisiones?.socio ?? null,
      cancelacion: r.cancelacion,
    };
  }

  /**
   * Todo lo que explica en qué está el negocio, para la ficha del admin:
   * estado comercial con su nota (por qué está cancelado o suspendido), los
   * avisos de cancelación con su resultado, sus cobros con el estado en
   * Contabilidad, y lo que se revirtió de cada devolución.
   */
  async estadoDelNegocio(tenantId: string) {
    const t: any = await this.prisma.tenant.findFirst({
      where: { id: tenantId },
      select: {
        id: true,
        brandName: true,
        status: true,
        canceledAt: true,
        cancelSource: true,
        cancelReason: true,
        suspendReason: true,
        suspendedAt: true,
        currentPeriodEnd: true,
        trialEndsAt: true,
        lastChargeAt: true,
        cancelNoticeSentAt: true,
        cancelNoticeTemplate: true,
      },
    });
    if (!t) throw new NotFoundException('Negocio no encontrado');
    const [historial, mensajes, ingresos] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: {
          tenantId,
          action: {
            in: [
              'billing.cancelacion',
              'billing.devolucion',
              'billing.aviso_cancelacion',
              'billing.canceled_by_owner',
              'billing.gateway_cancel_ok',
              'billing.gateway_cancel_failed',
              'tenant.status_changed',
              'subscription.suspended',
              'subscription.canceled',
            ],
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 40,
        select: { id: true, createdAt: true, action: true, actorId: true, metadata: true },
      }),
      this.prisma.messageLog.findMany({
        where: { tenantId, templateId: { startsWith: 'cancel_aviso_' } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, createdAt: true, status: true, toPhone: true, templateId: true, error: true, preview: true },
      }),
      this.prisma.incomeRecord.findMany({
        where: { tenantId },
        orderBy: { saleDate: 'desc' },
        take: 15,
        select: {
          id: true,
          externalTxId: true,
          gateway: true,
          grossUsd: true,
          status: true,
          category: true,
          saleDate: true,
          refundedAt: true,
        },
      }),
    ]);
    const txs = ingresos.map((i: any) => i.externalTxId).filter(Boolean);
    const comisiones = txs.length
      ? await this.prisma.commission.findMany({
          where: {
            OR: [
              // Los ajustes por recuperar de sus devoluciones…
              { periodKey: { startsWith: PREFIJO_AJUSTE }, externalTxId: { in: txs } },
              // …y lo que se anuló por ellas.
              {
                status: 'REJECTED',
                notes: { contains: MARCA_DE_ANULACION },
                OR: [{ externalTxId: { in: txs } }, { hotmartTransactionId: { in: txs } }],
              },
            ],
          },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            amount: true,
            amountPaid: true,
            status: true,
            paymentStatus: true,
            externalTxId: true,
            hotmartTransactionId: true,
            periodKey: true,
            notes: true,
            createdAt: true,
            recipientCode: { select: { code: true, ownerName: true } },
          },
        })
      : [];
    return {
      id: t.id,
      brandName: t.brandName,
      status: t.status,
      estadoComercial: estadoComercial(t),
      nota: notaDelEstado(t),
      canceledAt: t.canceledAt,
      cancelSource: t.cancelSource,
      cancelReason: t.cancelReason,
      suspendReason: t.suspendReason,
      suspendedAt: t.suspendedAt,
      currentPeriodEnd: t.currentPeriodEnd,
      avisoDeCancelacion: t.cancelNoticeSentAt
        ? { enviadoEl: t.cancelNoticeSentAt, plantilla: t.cancelNoticeTemplate }
        : null,
      mensajes,
      ingresos: ingresos.map((i: any) => ({ ...i, grossUsd: Number(i.grossUsd) })),
      reversiones: comisiones.map((c: any) => ({
        id: c.id,
        tipo: c.periodKey?.startsWith(PREFIJO_AJUSTE) ? 'AJUSTE_POR_RECUPERAR' : 'ANULADA',
        montoUsd: Number(c.amount),
        // En un ajuste: cuánto ya se descontó en un corte (negativo).
        aplicadoUsd: Number(c.amountPaid),
        estado: c.status,
        pago: c.paymentStatus,
        tx: c.externalTxId ?? c.hotmartTransactionId,
        colaborador: c.recipientCode?.ownerName ?? c.recipientCode?.code ?? '—',
        nota: c.notes,
        creada: c.createdAt,
      })),
      historial,
    };
  }

  /**
   * DEVOLUCIÓN de un cobro: reembolso, contracargo o disputa. Misma lógica
   * venga de un aviso de Hotmart o de un colaborador que la registra a mano.
   *
   *  1. Contabilidad: el cobro deja de contar (REEMBOLSADO, o EN_DISPUTA
   *     mientras la disputa no se resuelve). No se borra.
   *  2. Comisiones: se revierten todas las de ese cobro —anuladas si no se
   *     pagaron, ajuste por recuperar si sí— (`revertir-devolucion.ts`).
   *  3. El negocio: si el cobro devuelto es el del PERÍODO ACTUAL, pierde el
   *     derecho al servicio → CANCELADO y desconectado en el acto. Si es de un
   *     ciclo anterior (ya consumido), el negocio sigue y solo se revierte lo
   *     financiero; el equipo lo ve en la auditoría.
   *
   * Idempotente de punta a punta: el ingreso solo cambia desde PAGADO, las
   * comisiones se revierten una vez por transacción, y el SMS sale una vez.
   */
  async aplicarDevolucion(args: {
    tenantId: string | null;
    tx: string;
    tipo: TipoDeDevolucion;
    gateway: 'HOTMART' | 'MANUAL' | 'STRIPE' | 'CROSS' | 'WHOP';
    /** `approved_date` del cobro devuelto, si se conoce. */
    fechaDelCobro?: Date | null;
    /** Quién la registró, si fue un colaborador. */
    actorId?: string | null;
    /** Lo que escribió el colaborador. */
    nota?: string | null;
    /** El cobro es el del período en curso (o no se sabe). Por defecto, sí. */
    esDelPeriodoActual?: boolean;
  }): Promise<{
    ingresoMarcado: boolean;
    comisiones: ResultadoDeDevolucion | null;
    cancelacion: ResultadoDeCancelacion | null;
    /** Lo que se decidió al final (falso si un pago sustituto o vigente cubre el período). */
    esDelPeriodoActual: boolean;
    /** Otro pago que cubre hoy: por él el negocio sigue activo. */
    pagoVigente: PagoVigente | null;
    /** A qué fecha volvió `currentPeriodEnd`, si el cobro devuelto la había corrido. */
    periodoDevueltoA: Date | null;
  }> {
    const ahora = new Date();
    const evento =
      args.tipo === 'CONTRACARGO' ? 'PURCHASE_CHARGEBACK' : args.tipo === 'DISPUTA' ? 'PURCHASE_PROTEST' : 'PURCHASE_REFUNDED';

    // 1) Contabilidad, ANTES que las comisiones: la de la PM y la del socio se
    //    recalculan sobre lo cobrado, y el cobro tiene que haber dejado de
    //    contar para que su próxima pasada lo saque.
    const ingresoMarcado = this.incomeRecord
      ? await this.incomeRecord
          .marcarDevuelto(args.gateway as any, args.tx, args.tipo === 'DISPUTA' ? 'EN_DISPUTA' : 'REEMBOLSADO', ahora)
          .catch((e) => {
            this.logger.warn(`Marcar devuelto ${args.tx} falló: ${(e as Error).message}`);
            return false;
          })
      : false;

    // 2) Comisiones.
    const comisiones = await revertirComisionesDeDevolucion(this.prisma, {
      tx: args.tx,
      tipo: args.tipo,
      motivo: motivoDeAnulacion(evento, args.tx, ahora),
      tenantId: args.tenantId,
      fechaDelCobro: args.fechaDelCobro ?? null,
      cuando: ahora,
    }).catch((e) => {
      this.logger.error(`Revertir comisiones de ${args.tx} falló: ${(e as Error).message}`);
      return null;
    });
    if (comisiones) this.logger.log(resumenDeDevolucion(args.tx, comisiones));

    // 3) El negocio. Con un pago sustituto el período sigue PAGADO: no se
    //    cancela ni se le manda el SMS, aunque el que llamó creyera que era el
    //    cobro actual. Drive Pizza (2026-11-24): ya no tiene transacción de
    //    Hotmart porque paga a mano, y el webhook toma «sin transacción» como
    //    «es el actual»; un aviso tardío de su cobro reembolsado la habría
    //    cancelado con el año pagado.
    //
    //    Con un PAGO VIGENTE tampoco (la burguesía, 2026-12-12): pagó el mes
    //    por transferencia y Hotmart le cobró aparte; devolver los cobros de
    //    Hotmart no le quita el mes que pagó. El ingreso y las comisiones de
    //    ESTE cobro ya se revirtieron arriba; el pago vigente conserva la suya
    //    (no es sustituto: no hereda nada, ver `pago-vigente.ts`).
    const pagoVigente =
      args.tenantId && !comisiones?.sustituto
        ? await this.pagoVigente(args.tenantId, { excluirTx: args.tx, hoy: ahora }).catch(() => null)
        : null;
    const actual = args.esDelPeriodoActual !== false && !comisiones?.sustituto && !pagoVigente;
    let cancelacion: ResultadoDeCancelacion | null = null;
    let periodoDevueltoA: Date | null = null;
    if (args.tenantId) {
      if (pagoVigente) {
        periodoDevueltoA = await this.devolverPeriodoAlPagoVigente(args.tenantId, {
          tx: args.tx,
          gateway: args.gateway,
          fechaDelCobro: args.fechaDelCobro ?? null,
          vigente: pagoVigente,
        }).catch((e) => {
          this.logger.warn(`Ajustar el período de ${args.tenantId} tras devolver ${args.tx} falló: ${(e as Error).message}`);
          return null;
        });
      } else if (actual) {
        cancelacion = await this.registrarCancelacion(args.tenantId, {
          origen: args.tipo,
          motivo: `tx ${args.tx}${args.nota?.trim() ? ` · ${args.nota.trim()}` : ''}`,
          desconectar: 'ya',
          actorId: args.actorId ?? null,
        });
      }
    }

    this.audit.log({
      actorId: args.actorId ?? null,
      tenantId: args.tenantId ?? undefined,
      action: 'billing.devolucion',
      resource: args.tenantId ? `tenant:${args.tenantId}` : `tx:${args.tx}`,
      metadata: {
        tx: args.tx,
        tipo: args.tipo,
        gateway: args.gateway,
        nota: args.nota ?? null,
        registradaPor: args.actorId ? 'colaborador' : 'pasarela',
        esDelPeriodoActual: actual,
        pagoSustituto: comisiones?.sustituto?.externalTxId ?? null,
        comisionesTraspasadas: comisiones?.traspasadas ?? [],
        descuentosAnulados: comisiones?.ajustesAnulados ?? [],
        ingresoMarcado,
        comisionesAnuladas: comisiones?.anulacion.detalle.filter((d) => d.que === 'anulada').map((d) => ({ id: d.id, monto: d.monto })) ?? [],
        comisionesYaPagadas: comisiones?.anulacion.detalle.filter((d) => d.que === 'pagada').map((d) => ({ id: d.id, pagado: d.pagado ?? d.monto })) ?? [],
        ajustes: comisiones?.ajustes ?? [],
        equipo: comisiones?.equipo ?? null,
        socio: comisiones?.socio ?? null,
        negocioCancelado: !!cancelacion,
        desconectado: cancelacion?.desconectadoAhora ?? false,
        aviso: cancelacion?.aviso ?? null,
        pagoVigente: pagoVigente
          ? {
              fuente: pagoVigente.fuente,
              tx: pagoVigente.externalTxId,
              desde: pagoVigente.desde.toISOString(),
              hasta: pagoVigente.hasta.toISOString(),
            }
          : null,
        periodoDevueltoA: periodoDevueltoA?.toISOString() ?? null,
      },
    });
    return { ingresoMarcado, comisiones, cancelacion, esDelPeriodoActual: actual, pagoVigente, periodoDevueltoA };
  }

  /**
   * El pago del negocio, distinto de `excluirTx`, cuyo ciclo cubre hoy (pago
   * manual o cobro de pasarela). Ver `pago-vigente.ts`.
   */
  async pagoVigente(
    tenantId: string,
    opts: { excluirTx?: string | null; hoy?: Date; soloManual?: boolean } = {},
  ): Promise<PagoVigente | null> {
    const t = await this.prisma.tenant
      .findUnique({ where: { id: tenantId }, select: { planPeriodicity: true } })
      .catch(() => null);
    return buscarPagoVigente(this.prisma, {
      tenantId,
      hoy: opts.hoy ?? new Date(),
      excluirTx: opts.excluirTx ?? null,
      periodicidadDelNegocio: (t as any)?.planPeriodicity ?? null,
      soloManual: opts.soloManual,
    });
  }

  /**
   * Tras devolver un cobro con un pago vigente detrás: si ese cobro era el que
   * había corrido `currentPeriodEnd` (la burguesía: el cobro de Hotmart del
   * 5-dic lo llevó al 5-ene), el período vuelve a lo que cubre el pago vigente
   * (27-dic). Sin esto el negocio tendría 9 días de servicio que nadie pagó y
   * los recordatorios de renovación saldrían para una fecha falsa.
   *
   * No toca un período que el cobro devuelto no fijó (días puestos a mano por
   * el equipo): `periodoAjustado` lo exige. Solo un negocio ACTIVO.
   */
  private async devolverPeriodoAlPagoVigente(
    tenantId: string,
    args: { tx: string; gateway: string; fechaDelCobro: Date | null; vigente: PagoVigente },
  ): Promise<Date | null> {
    const t: any = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, currentPeriodEnd: true, planPeriodicity: true },
    });
    if (!t || t.status !== 'ACTIVE') return null;
    const ingreso: any = await this.prisma.incomeRecord
      .findFirst({
        where: { gateway: args.gateway as any, externalTxId: args.tx },
        select: { saleDate: true, planPeriodicity: true },
      })
      .catch(() => null);
    const fecha: Date | null = ingreso?.saleDate ?? args.fechaDelCobro;
    if (!fecha) return null;
    const nuevo = periodoAjustado({
      currentPeriodEnd: t.currentPeriodEnd,
      finDelCobroDevuelto: cicloDeUnCobro(fecha, ingreso?.planPeriodicity ?? t.planPeriodicity).hasta,
      vigente: args.vigente,
    });
    if (!nuevo) return null;
    await this.prisma.tenant.update({ where: { id: tenantId }, data: { currentPeriodEnd: nuevo } });
    invalidateTenantStatusCache(tenantId);
    return nuevo;
  }

  /**
   * Un negocio suspendido YA NO puede reactivarse solo: la única salida es
   * pagar (al confirmarse el pago la cuenta se activa sola).
   *
   * Antes había un botón «reactivar 3 días para completar el pago». Se quitó
   * el 2026-11-25 por decisión de Javier tras el caso Limorada: su prueba de 3
   * meses venció el 10-nov, se suspendió el 16 y el 23 el dueño pulsó el botón
   * y volvió a tener 3 días gratis sin pagar. El botón no distinguía un cobro
   * fallido de una prueba vencida que nunca pagó, y en la práctica servía para
   * alargar la prueba.
   *
   * El endpoint se mantiene y contesta con el motivo: el frontend viejo (hasta
   * que se despliegue el nuevo) todavía lo llama, y un 404 no le diría al
   * negocio qué hacer.
   */
  async reactivate(_tenantId: string): Promise<never> {
    throw new BadRequestException(
      'Tu cuenta está suspendida. Para volver a usarla completa el pago: ' +
        'en cuanto se confirme, tu cuenta se activa sola.',
    );
  }

  async startTrial(tenantId: string) {
    const now = new Date();
    const ends = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
    return this.prisma.tenant.update({
      where: { id: tenantId },
      data: {
        status: 'TRIAL',
        trialStartedAt: now,
        trialEndsAt: ends,
        suspendedAt: null,
      },
    });
  }

  async getStatus(tenantId: string): Promise<TrialStatus> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        status: true,
        trialEndsAt: true,
        currentPeriodEnd: true,
        suspendedAt: true,
        canceledAt: true,
        failedPaymentCount: true,
        gracePeriodDays: true,
        // Fase 2: campos del ciclo de renovación para deriveRenewalState.
        firstFailedAt: true,
        lastPaymentAttemptAt: true,
        lastChargeAt: true,
        // Distinguir prueba PAGA (con suscripción) de la GRATIS (sin tarjeta).
        stripeSubscriptionId: true,
      },
    });
    const graceDays = await this.getGraceDays();
    if (!t) {
      return {
        status: 'EXPIRED',
        trialEndsAt: null,
        daysLeftInTrial: null,
        currentPeriodEnd: null,
        isActiveAccess: false,
        gracePeriodDays: 0,
        inGracePeriod: false,
        graceDaysLeft: null,
        paidTrial: false,
        renewal: {
          state: 'CANCELADO',
          byFailure: false,
          daysOverdue: 0,
          graceDays,
          graceDaysLeft: null,
          graceLabel: null,
          nextChargeAt: null,
          pauseDate: null,
        },
        canceledAt: null,
        canceladaHasta: null,
      };
    }

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    // Fase 2: estado del ciclo de renovación (mora de dinero) con la misma regla
    // que suspende. reminder/notice/staleCap coinciden con processOverdueAccounts.
    const renewal = deriveRenewalState(t, new Date(now), {
      graceDays,
      reminderDay: OVERDUE_REMINDER_DAY,
      noticeDay: OVERDUE_NOTICE_DAY,
      staleCapDays: STALE_OVERDUE_CAP_DAYS,
      proximoCobroDays: PROXIMO_COBRO_DAYS,
    });
    let daysLeft: number | null = null;
    // 2026-06-06: solo calculamos el contador de trial si el tenant
    // todavía está en TRIAL. Si ya pagó (status ACTIVE/PAST_DUE/SUSPENDED)
    // el contador no aplica aunque trialEndsAt tenga un valor histórico.
    if (t.status === 'TRIAL' && t.trialEndsAt) {
      daysLeft = Math.max(
        0,
        Math.ceil((t.trialEndsAt.getTime() - now) / dayMs),
      );
    }

    // Ventana de gracia = [trialEndsAt, trialEndsAt + gracePeriodDays).
    const grace = t.gracePeriodDays ?? 0;
    let inGracePeriod = false;
    let graceDaysLeft: number | null = null;
    if (
      t.status === 'TRIAL' &&
      !t.suspendedAt &&
      t.trialEndsAt &&
      t.trialEndsAt.getTime() < now &&
      grace > 0
    ) {
      const graceEnd = t.trialEndsAt.getTime() + grace * dayMs;
      if (graceEnd > now) {
        inGracePeriod = true;
        graceDaysLeft = Math.max(0, Math.ceil((graceEnd - now) / dayMs));
      }
    }

    let derived: TrialStatus['status'] = t.status as any;
    if (t.suspendedAt) derived = 'SUSPENDED';
    else if (
      t.status === 'TRIAL' &&
      t.trialEndsAt &&
      t.trialEndsAt.getTime() < now &&
      !inGracePeriod
    ) {
      derived = 'EXPIRED';
    } else if (t.status === 'ACTIVE' && (t.failedPaymentCount ?? 0) > 0) {
      derived = 'PAST_DUE';
    }

    // Durante la gracia mantenemos acceso (el cron tampoco lo suspende todavía).
    const isActiveAccess =
      derived === 'TRIAL' ||
      derived === 'ACTIVE' ||
      derived === 'PAST_DUE' ||
      inGracePeriod;

    // CANCELADA CON DÍAS POR DELANTE. Solo se informa mientras QUEDE acceso: una
    // vez vencido el período, el negocio ya está suspendido y el aviso correcto
    // es el de la suspensión, no «te queda hasta…» hablando del pasado.
    const canceladaHasta =
      t.canceledAt && isActiveAccess
        ? (t.currentPeriodEnd ?? t.trialEndsAt ?? null)
        : null;

    return {
      status: derived,
      trialEndsAt: t.trialEndsAt,
      daysLeftInTrial: daysLeft,
      currentPeriodEnd: t.currentPeriodEnd,
      isActiveAccess,
      gracePeriodDays: grace,
      inGracePeriod,
      canceledAt: t.canceledAt ?? null,
      canceladaHasta,
      graceDaysLeft,
      // Prueba paga = está en TRIAL Y ya ancló tarjeta (tiene suscripción). El
      // cobro llega solo al día 7; no hay que pedirle "completar el pago".
      paidTrial: derived === 'TRIAL' && !!t.stripeSubscriptionId,
      renewal,
    };
  }

  /**
   * El ciclo de cobro: UNA pasada al día, dentro de la ventana configurada.
   *
   * ANTES: `@Cron(CronExpression.EVERY_DAY_AT_3AM)`. El servidor va en UTC, así
   * que «las 3 de la mañana» eran **las 22:00 de Bogotá**: a los dueños de
   * negocio les llegaban los recordatorios de cobro a las 10 de la noche, y la
   * pasada se estiraba hasta cerca de las 11. Verificado en los envíos reales,
   * no solo en el código. Ver `ventana-de-envio.ts`.
   *
   * AHORA corre cada hora y solo actúa dentro de la ventana, una vez al día.
   *
   * ⚠ AL DESPLEGAR ESTE CAMBIO — LEER. El candado de abajo solo coordina
   * procesos que corran ESTE código; no ve al cron viejo. Si en un mismo día
   * natural corren el viejo (03:00 UTC) y el nuevo (la ventana), los avisos
   * salen DOS veces a todo el mundo. Con la ventana por defecto (9-13 Bogotá =
   * 14:00-18:00 UTC), la franja segura para desplegar es **entre las 18:01 y
   * las 02:50 UTC**: después de que el nuevo ya pasó y antes de que el viejo
   * dispare. Un rollback no duplica, PIERDE el día.
   */
  @Cron('0 * * * *')
  async dailyCron(ahora: Date = new Date()) {
    const ventana = await this.getVentanaDeEnvio();
    const hora = horaLocal(ahora, ventana.zona);
    if (!dentroDeLaVentana(hora, ventana)) return;

    // El día se reclama ANTES de trabajar: si dos procesos coinciden (durante
    // un despliegue Railway mantiene vivo el viejo hasta que el nuevo pasa el
    // healthcheck), solo uno se lo lleva. `count` es lo que lo decide, no una
    // lectura previa — leer y luego escribir es justo la carrera que queremos
    // evitar.
    if (!(await this.reclamarElDia(fechaLocal(ahora, ventana.zona)))) return;

    const r = await this.runDailyCheck();
    if (r.suspendedCount > 0 || r.autoPausedCount > 0 || r.overdueReminderCount > 0) {
      this.logger.log(
        `Daily cron: trial-suspended=${r.suspendedCount} auto-paused=${r.autoPausedCount} reminders-precharge=${r.reminderCount} overdue-reminders=${r.overdueReminderCount} pause-notices=${r.pauseNoticeCount}`,
      );
    }
  }

  /** La ventana configurada, o la de fábrica si no hay nada guardado. */
  async getVentanaDeEnvio(): Promise<VentanaDeEnvio> {
    const row = await this.prisma.setting
      .findUnique({ where: { key: CLAVE_VENTANA } })
      .catch(() => null);
    return leerVentana(row?.value);
  }

  /** Guarda la ventana ya saneada y devuelve lo que quedó guardado. */
  async setVentanaDeEnvio(entrada: unknown): Promise<VentanaDeEnvio> {
    const v = normalizarVentana(entrada);
    const value = JSON.stringify(v);
    await this.prisma.setting.upsert({
      where: { key: CLAVE_VENTANA },
      update: { value },
      create: { key: CLAVE_VENTANA, value },
    });
    return v;
  }

  /** Datos de pago de los cobros manuales, o los de fábrica si no hay fila. */
  async getDatosDePagoManual(): Promise<DatosDePagoManual> {
    const row = await this.prisma.setting
      .findUnique({ where: { key: CLAVE_DATOS_DE_PAGO } })
      .catch(() => null);
    return leerDatosDePago(row?.value);
  }

  /**
   * Guarda los datos de pago ya saneados y devuelve lo que QUEDÓ guardado.
   * Se mezcla con lo actual: el panel puede mandar solo el interruptor sin
   * pisar el mensaje ni la imagen.
   */
  async setDatosDePagoManual(entrada: Partial<DatosDePagoManual>): Promise<DatosDePagoManual> {
    const actual = await this.getDatosDePagoManual();
    const v = normalizarDatosDePago({ ...actual, ...(entrada ?? {}) });
    const value = JSON.stringify(v);
    await this.prisma.setting.upsert({
      where: { key: CLAVE_DATOS_DE_PAGO },
      update: { value },
      create: { key: CLAVE_DATOS_DE_PAGO, value },
    });
    return v;
  }

  /**
   * Segundo mensaje, justo después de un aviso de cobro, con la imagen de las
   * cuentas y la indicación de consultar la tasa del día. Ver
   * `datos-de-pago-manual.ts` para el porqué y la regla de a quién va.
   *
   * Un solo helper para los seis avisos (D-7, D-3, D-1, día del cobro y mora)
   * porque la regla tiene tres condiciones y copiarla seis veces es la forma
   * segura de que un aviso acabe mandando las cuentas a quien paga con tarjeta.
   *
   * BEST-EFFORT: nunca lanza. El aviso de cobro ya salió y su marca de
   * idempotencia depende SOLO de él; si esto fallara y lanzara, el ciclo no se
   * marcaría y mañana el negocio recibiría el aviso repetido.
   */
  private async enviarDatosDePagoManual(
    t: { id: string; brandName: string; manualPayment?: boolean | null },
    target: { creds: { locationId: string; apiKey: string; switchNumber: number | null }; phone: string },
    avisoDeCobro: { ok: boolean },
    etapa: string,
  ): Promise<boolean> {
    // Corte barato primero: casi nadie paga por fuera, y así no se toca la
    // base por cada negocio de Hotmart.
    if (t.manualPayment !== true || !avisoDeCobro.ok) return false;
    try {
      const [config, tenant] = await Promise.all([
        this.getDatosDePagoManual(),
        this.prisma.tenant.findUnique({
          where: { id: t.id },
          select: { whiteLabelId: true, whiteLabel: { select: { slug: true } } },
        }),
      ]);
      const esPlataforma = !tenant?.whiteLabelId || tenant?.whiteLabel?.slug === 'clubify';
      if (
        !debeEnviarDatosDePago({
          manualPayment: t.manualPayment,
          esPlataforma,
          config,
          avisoDeCobroSalio: avisoDeCobro.ok,
        })
      ) {
        return false;
      }
      const r = await this.growBusiness.sendSmsWithCreds(
        target.creds,
        target.phone,
        config.mensaje,
        { tenantId: t.id, templateId: TEMPLATE_DATOS_DE_PAGO, feature: 'billing' },
        { attachments: [config.imagenUrl] },
      );
      if (r.ok) {
        this.logger.log(`Datos de pago (${etapa}) → ${t.brandName} (${target.phone})`);
      } else {
        this.logger.warn(
          `Datos de pago (${etapa}) no salieron para ${t.brandName}: ${('message' in r && r.message) || 'error'}`,
        );
      }
      return r.ok;
    } catch (e: any) {
      this.logger.warn(
        `Datos de pago (${etapa}) fallaron para ${t.brandName}: ${e?.message ?? e}`,
      );
      return false;
    }
  }

  /**
   * Reclama el día para esta pasada. Devuelve true solo si ES ESTA corrida la
   * que se lo lleva.
   *
   * El candado vive en la BASE y no en memoria porque en memoria no sobrevive
   * a lo que de verdad pasa: durante cada despliegue hay dos procesos con el
   * cron armado, cada uno con su propia memoria, y si el solape cruza un tick
   * de la ventana el ciclo entero sale doble —recordatorios, avisos de mora y
   * de pausa a todos los negocios—.
   *
   * El `upsert` previo es necesario porque `updateMany` no crea filas: sin él,
   * el primer día después de desplegar no correría nunca.
   */
  private async reclamarElDia(diaLocal: string): Promise<boolean> {
    await this.prisma.setting
      .upsert({
        where: { key: CLAVE_ULTIMA_PASADA },
        update: {},
        create: { key: CLAVE_ULTIMA_PASADA, value: '' },
      })
      .catch(() => null);
    const claim = await this.prisma.setting.updateMany({
      where: { key: CLAVE_ULTIMA_PASADA, value: { not: diaLocal } },
      data: { value: diaLocal },
    });
    return claim.count === 1;
  }

  /**
   * Suspende a quien canceló y ya se le acabó el período que pagó.
   *
   * Es la otra mitad de la decisión del 2026-09-10: la cancelación NO corta el
   * servicio en el acto —el cliente pagó hasta una fecha y hasta esa fecha
   * tiene derecho a usarlo— así que alguien tiene que apagarlo cuando llegue.
   * Ese alguien es esto.
   *
   * Sin este método, no suspender al recibir el aviso significaría que un
   * negocio que canceló se queda ACTIVO para siempre. Es exactamente el hueco
   * que abriría hacer solo la mitad del cambio.
   *
   * `updateMany` condicional sobre `status: 'ACTIVE'`: si otro camino ya lo
   * suspendió (mora, reembolso), esto no lo toca ni lo cuenta.
   */
  private async suspendCanceledAtPeriodEnd(now: Date) {
    const vencidos = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        canceledAt: { not: null },
        // Venció lo pagado, o el último cobro falló: en los dos casos no queda
        // nada que respetar. Lo segundo pasa cuando Hotmart avisa del cobro
        // fallido junto a la cancelación (VALMONT BARBERIA, 15-09-2026).
        OR: [{ currentPeriodEnd: { lte: now } }, { failedPaymentCount: { gt: 0 } }],
      },
      select: { id: true, brandName: true, currentPeriodEnd: true },
    });
    let n = 0;
    for (const t of vencidos) {
      const r = await this.prisma.tenant.updateMany({
        where: { id: t.id, status: 'ACTIVE' },
        data: { status: 'SUSPENDED', suspendedAt: now, suspendReason: 'FIN_DEL_PERIODO_CANCELADO' },
      });
      if (r.count === 0) continue;
      n++;
      // El crédito de la marca se libera AQUÍ, que es cuando el negocio deja
      // de ocupar plaza de verdad — no cuando avisó de que se iba.
      await this.releaseBrandCreditOnSuspend(t.id, 'cancelacion_fin_de_periodo').catch(
        () => null,
      );
      await this.auditLifecycle('subscription.suspended', t.id, {
        reason: 'canceled_period_ended',
        periodEnd: t.currentPeriodEnd?.toISOString() ?? null,
      }).catch(() => null);
      this.logger.log(
        `Cancelación vencida: ${t.brandName} suspendido (pagó hasta ${t.currentPeriodEnd?.toISOString().slice(0, 10)}).`,
      );
    }
    return n;
  }

  /** Bloquea tenants con trial expirado (respetando gracePeriodDays) + secuencia SMS. */
  async runDailyCheck() {
    const now = new Date();
    const dayMs = 24 * 60 * 60 * 1000;
    const candidates = await this.prisma.tenant.findMany({
      where: {
        status: 'TRIAL',
        trialEndsAt: { lt: now },
        currentPeriodEnd: null,
      },
      select: {
        id: true,
        brandName: true,
        trialEndsAt: true,
        gracePeriodDays: true,
        manualPayment: true,
      },
    });
    // Solo suspendemos si trialEndsAt + gracePeriodDays ya pasó. La gracia 0
    // mantiene el comportamiento anterior (corte duro al vencer trial).
    const expiredTrials = candidates.filter((t) => {
      if (!t.trialEndsAt) return false;
      const cutoff = t.trialEndsAt.getTime() + (t.gracePeriodDays ?? 0) * dayMs;
      return cutoff < now.getTime();
    });

    let trialSuspendedCount = 0;
    for (const t of expiredTrials) {
      // Gate pago-por-fuera: puede haber pagado en efectivo/Nequi y que el
      // registro del pago venga con días de retraso — suspender a un cliente
      // que sí pagó es peor que dejarle unos días de más a uno que no. Queda
      // visible en la lista de revisión (GET /tenants/manual-payments/review).
      if (t.manualPayment) {
        this.logger.warn(
          `Tenant ${t.brandName} (${t.id}) con trial vencido pero paga POR FUERA (manualPayment) — NO auto-suspendido; aparece en la lista de revisión.`,
        );
        continue;
      }
      await this.prisma.tenant.update({
        where: { id: t.id },
        data: { status: 'SUSPENDED', suspendedAt: now, suspendReason: 'PRUEBA_VENCIDA' },
      });
      trialSuspendedCount++;
      this.logger.warn(`Tenant ${t.brandName} (${t.id}) suspended: trial expired`);
    }

    // ────── Serie pre-cobro (PDF734): 7 días antes · 1 día antes · mismo día ──────
    const canceladosVencidos = await this.suspendCanceledAtPeriodEnd(now);
    const reminder7dCount = await this.sendPreChargeReminder7d(now);
    const reminder3dCount = await this.sendPreChargeReminder3d(now); // D-3 (PDF 1256)
    const reminderCount = await this.sendPaymentReminders(now); // D-1
    const reminderTodayCount = await this.sendPreChargeReminderToday(now); // día del cobro
    // Secuencia de mora D+1/D+2/D+3 (recordatorio → "no procesado" → suspensión).
    const dunning = await this.processOverdueAccounts(now);
    // Solo deja constancia (no toca datos): fechas de cobro que van por delante
    // del ciclo real y que, calladas, dejan al negocio sin un solo aviso previo.
    const fechasTardias = await this.avisarFechasDeCobroTardias();

    return {
      suspendedCount: trialSuspendedCount,
      fechasTardiasCount: fechasTardias,
      // Los que cancelaron y se les acabó el período que pagaron.
      canceledEndedCount: canceladosVencidos,
      reminderCount:
        reminder7dCount + reminder3dCount + reminderCount + reminderTodayCount,
      overdueReminderCount: dunning.reminders,
      pauseNoticeCount: dunning.notices,
      autoPausedCount: dunning.suspended,
    };
  }

  /**
   * Blindaje anti-desincronización (BUG PDF734 — Quipao Bubble Tea).
   * ¿El ciclo actual ya está pagado aunque los campos de billing hayan
   * quedado desincronizados? Señales:
   *   - lastChargeAt >= currentPeriodEnd → el cobro ya ocurrió en/después de
   *     la fecha registrada como "próximo cobro" → esa fecha quedó vieja.
   *   - currentPeriodEnd está ANTES de un período completo después del último
   *     cobro exitoso → Hotmart cobró pero no avanzó la fecha (margen 2 días
   *     por drift de fechas de la pasarela).
   * En ambos casos el pago YA entró: no hay que recordar ni mandar mora.
   *
   * OJO, es DELIBERADAMENTE ASIMÉTRICO: solo mira el desfase hacia ATRÁS. Una
   * fecha que va por DELANTE del ciclo real no entra acá ni debe entrar — ver
   * `avisarFechasDeCobroTardias`, que explica por qué sanarla haría daño.
   */
  private paidButStale(t: {
    lastChargeAt: Date | null;
    currentPeriodEnd: Date | null;
    planPeriodicity: string | null;
    hotmartSubscriberCode?: string | null;
    manualPayment?: boolean | null;
  }): boolean {
    // Regla en `pago-con-fecha-vieja.ts`: con Hotmart, un pago TARDÍO no es
    // una fecha vieja (caso La Burguesía, 2026-10-29: le regalaba un mes y le
    // borraba la mora).
    return pagoConFechaVieja(t);
  }

  /**
   * El caso SIMÉTRICO de `paidButStale`: negocios cuya fecha de cobro apunta
   * DESPUÉS del ciclo real. Solo AVISA; no toca un solo dato. Esa es la
   * decisión importante de este método.
   *
   * Sanarlo por el camino de `paidButStale` habría hecho daño: `healStaleCharge`
   * limpia `failedPaymentCount` y `firstFailedAt`, así que a Café Macondo —que
   * tiene DOS cobros fallidos de verdad— le habría borrado la mora y lo habría
   * dejado figurando al día. Es exactamente el fallo de MYKOZ que documenta
   * `esMoraFantasma` en dunning.ts. Y `nextChargeAfterPayment` tampoco lo
   * arreglaría: parte de `currentPeriodEnd`, que acá es justo el dato malo.
   *
   * Corregir la fecha se decide negocio por negocio (moverla al pasado los
   * vuelve morosos de golpe y el cron los suspendería pagando bien), y para eso
   * está `scripts/corregir-fecha-de-cobro.cjs`. El cron solo deja constancia:
   * sin esto el desfase no aparece en ningún sitio hasta que el cobro ya falló,
   * que es como se descubrió el caso Macondo.
   */
  private async avisarFechasDeCobroTardias() {
    const candidatos = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        // El mismo universo que los avisos de pre-cobro (regla única en
        // billing/quien-recibe-cobros.ts): un InfoLink gratis con fecha rara
        // tampoco es un problema de cobro que amerite sonar aquí.
        ...quienRecibeMensajesDeCobro(),
        deletedAt: null,
        currentPeriodEnd: { not: null },
        lastChargeAt: { not: null },
      },
      select: {
        id: true,
        brandName: true,
        currentPeriodEnd: true,
        lastChargeAt: true,
        planPeriodicity: true,
      },
    });
    // UNA línea al día, no una por negocio: esto corre a diario y los que
    // quedan sin corregir (Birria León necesita decisión manual) sonarían para
    // siempre. Un resumen se lee; 18 líneas repetidas se aprenden a ignorar.
    const tardias: string[] = [];
    for (const t of candidatos) {
      const dias = diasDeFechaTardia(t);
      if (dias == null) continue;
      tardias.push(`${t.brandName} (+${dias}d)`);
    }
    if (tardias.length) {
      this.logger.warn(
        `[FECHA-DE-COBRO] ${tardias.length} negocio(s) con el cobro apuntado DESPUÉS ` +
          `del ciclo real: los avisos previos saldrían tarde o no saldrían. ` +
          `Corregir con scripts/corregir-fecha-de-cobro.cjs → ${tardias.join(', ')}`,
      );
    }
    return tardias.length;
  }

  /**
   * Auto-sana un ciclo ya pagado con fecha vieja: avanza currentPeriodEnd a
   * (último cobro + período del plan), limpia el contador de fallos y resetea
   * los flags de recordatorio/pausa. Deja el estado consistente para el
   * próximo cron y para el dashboard, y frena los SMS erróneos.
   */
  private async healStaleCharge(
    now: Date,
    t: {
      id: string;
      brandName: string;
      currentPeriodEnd: Date | null;
      lastChargeAt: Date | null;
      planPeriodicity: string | null;
    },
  ) {
    if (!t.lastChargeAt) return;
    const nextCharge = this.nextChargeAfterPayment(now, t);
    await this.prisma.tenant.update({
      where: { id: t.id },
      data: {
        currentPeriodEnd: nextCharge,
        failedPaymentCount: 0,
        // El pago ya estaba recibido → limpiar el ancla de mora del ciclo.
        firstFailedAt: null,
        lastPaymentAttemptAt: t.lastChargeAt,
        paymentReminderSentFor: null,
        pausePendingNoticeSentAt: null,
      },
    });
    this.logger.warn(
      `Billing self-heal ${t.brandName} (${t.id}): pago ya recibido (lastChargeAt=${t.lastChargeAt.toISOString()}) con currentPeriodEnd viejo → avanzado a ${nextCharge.toISOString()}; mora/recordatorios reseteados.`,
    );
  }

  /**
   * Próximo cobro para un ciclo YA pagado con fecha vieja. Preserva el día de
   * cobro original: parte de currentPeriodEnd (o del último pago) y avanza por
   * períodos COMPLETOS hasta que la fecha sea un ciclo real DESPUÉS del último
   * pago (no re-cobra el ciclo recién pagado) y quede en el futuro.
   * Ej. Quipao: pago 04/07, currentPeriodEnd viejo 09/07 (mensual) → 09/08.
   */
  private nextChargeAfterPayment(
    now: Date,
    t: {
      currentPeriodEnd: Date | null;
      lastChargeAt: Date | null;
      planPeriodicity: string | null;
    },
  ): Date {
    const dayMs = 24 * 60 * 60 * 1000;
    const period = t.planPeriodicity;
    const expectedNext = t.lastChargeAt
      ? addPlanPeriod(t.lastChargeAt, period)
      : addPlanPeriod(now, period);
    let next = new Date(t.currentPeriodEnd ?? expectedNext);
    let guard = 0;
    // Un ciclo real después del último pago (mismo umbral que paidButStale).
    while (
      next.getTime() < expectedNext.getTime() - 2 * dayMs &&
      guard++ < 120
    ) {
      next = addPlanPeriod(next, period);
    }
    // Salvaguarda para data legacy muy vieja: empujar al futuro.
    while (next.getTime() <= now.getTime() && guard++ < 240) {
      next = addPlanPeriod(next, period);
    }
    return next;
  }

  /** Nombre de pila del dueño (TENANT_OWNER) para los SMS de tono personal. */
  private async ownerFirstName(tenantId: string): Promise<string> {
    const owner = await this.prisma.user.findFirst({
      where: { tenantId, role: 'TENANT_OWNER', isActive: true },
      select: { fullName: true },
      orderBy: { createdAt: 'asc' },
    });
    const full = (owner?.fullName || '').trim();
    return full ? full.split(/\s+/)[0] : '';
  }

  /**
   * D-7: aviso amable 7 días antes de la renovación (solo Clubify).
   * Idempotencia por ciclo con preReminder7dSentFor === currentPeriodEnd.
   */
  private async sendPreChargeReminder7d(now: Date) {
    const dayMs = 24 * 60 * 60 * 1000;
    const from = new Date(now.getTime() + 7 * dayMs);
    const to = new Date(now.getTime() + 8 * dayMs);
    const candidates = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        // Regla única de audiencia (marcas Stripe sí, cancelados no, INFOLINK
        // gratis JAMÁS — el caso Corks Arts): billing/quien-recibe-cobros.ts.
        ...quienRecibeMensajesDeCobro(),
        // Quien ya está en mora recibe los avisos de mora, no «pronto renovamos».
        // Mezclarlos le contaba a La burguesía que el cobro era «mañana» dos
        // días después de decirle que había fallado (septiembre de 2026).
        failedPaymentCount: 0,
        currentPeriodEnd: { gte: from, lt: to },
      },
      select: {
        id: true,
        brandName: true,
        currentPeriodEnd: true,
        lastChargeAt: true,
        planPeriodicity: true,
        hotmartSubscriberCode: true,
        preReminder7dSentFor: true,
        manualPayment: true,
      },
    });
    let sent = 0;
    for (const t of candidates) {
      if (!t.currentPeriodEnd) continue;
      if (this.paidButStale(t)) {
        await this.healStaleCharge(now, t);
        continue;
      }
      if (
        t.preReminder7dSentFor &&
        t.preReminder7dSentFor.getTime() === t.currentPeriodEnd.getTime()
      ) {
        continue;
      }
      let notified = false;
      const target = await this.resolveBillingTarget(t.id);
      if (target) {
        const ownerName = await this.ownerFirstName(t.id);
        const message = await this.smsTemplates.render(
          'payment_reminder_7d',
          { ownerName },
          t.id,
        );
        const r = await this.growBusiness.sendSmsWithCreds(
          target.creds,
          target.phone,
          message,
          { tenantId: t.id, templateId: 'payment_reminder_7d', feature: 'billing' },
        );
        if (r.ok) {
          notified = true;
          this.logger.log(`SMS D-7 → ${t.brandName} (${target.phone})`);
        }
        await this.enviarDatosDePagoManual(t, target, r, 'D-7');
      }
      if (
        await this.mailReminder(t, 'email_payment_reminder_7d', 'D-7', {
          chargeDate: fmtEmailDate(t.currentPeriodEnd),
        })
      ) {
        notified = true;
      }
      if (notified) {
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { preReminder7dSentFor: t.currentPeriodEnd },
        });
        sent++;
      }
    }
    return sent;
  }

  /**
   * ¿Ya se avisó hoy? Los avisos de mora se disparan por `daysOverdue === N`,
   * que es cierto durante todo el día: sin esto, cada corrida extra del cron
   * (o del endpoint manual /billing/run-daily-check) le repite al cliente el
   * mismo correo y el mismo SMS.
   */
  private avisadoHoy(marca: Date | null | undefined, now: Date): boolean {
    if (!marca) return false;
    return marca.toDateString() === now.toDateString();
  }

  /**
   * Correo de un aviso de cobro. Canal INDEPENDIENTE del SMS: sale aunque el
   * negocio no tenga teléfono ni credenciales de SMS. El gate real lo pone
   * BrandEmailService (una marca sin remitente ni cuenta propios no envía).
   * Devuelve true solo si el correo salió de verdad, para que el dedup por
   * ciclo se marque únicamente cuando algún canal llegó.
   */
  private async mailReminder(
    t: { id: string; brandName: string },
    templateId: string,
    tag: string,
    vars: Record<string, string>,
  ): Promise<boolean> {
    const r = await this.brandEmail
      .sendTemplate({ templateId, tenantId: t.id, vars })
      .catch(() => ({ sent: false }));
    if (r.sent) this.logger.log(`Correo ${tag} → ${t.brandName}`);
    return r.sent;
  }

  /** PDF 1256 §4: recordatorio "3 días antes" del próximo cobro. Mismo patrón
   *  que el de 7 días. Clubify + marcas Stripe. */
  private async sendPreChargeReminder3d(now: Date) {
    const dayMs = 24 * 60 * 60 * 1000;
    const from = new Date(now.getTime() + 3 * dayMs);
    const to = new Date(now.getTime() + 4 * dayMs);
    const candidates = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        // Regla única de audiencia: billing/quien-recibe-cobros.ts.
        ...quienRecibeMensajesDeCobro(),
        // Quien ya está en mora recibe los avisos de mora, no «pronto renovamos».
        // Mezclarlos le contaba a La burguesía que el cobro era «mañana» dos
        // días después de decirle que había fallado (septiembre de 2026).
        failedPaymentCount: 0,
        currentPeriodEnd: { gte: from, lt: to },
      },
      select: {
        id: true,
        brandName: true,
        currentPeriodEnd: true,
        lastChargeAt: true,
        planPeriodicity: true,
        hotmartSubscriberCode: true,
        preReminder3dSentFor: true,
        manualPayment: true,
      },
    });
    let sent = 0;
    for (const t of candidates) {
      if (!t.currentPeriodEnd) continue;
      if (this.paidButStale(t)) {
        await this.healStaleCharge(now, t);
        continue;
      }
      if (
        t.preReminder3dSentFor &&
        t.preReminder3dSentFor.getTime() === t.currentPeriodEnd.getTime()
      ) {
        continue;
      }
      let notified = false;
      const target = await this.resolveBillingTarget(t.id);
      if (target) {
        const ownerName = await this.ownerFirstName(t.id);
        const message = await this.smsTemplates.render(
          'payment_reminder_3d',
          { ownerName },
          t.id,
        );
        const r = await this.growBusiness.sendSmsWithCreds(
          target.creds,
          target.phone,
          message,
          { tenantId: t.id, templateId: 'payment_reminder_3d', feature: 'billing' },
        );
        if (r.ok) {
          notified = true;
          this.logger.log(`SMS D-3 → ${t.brandName} (${target.phone})`);
        }
        await this.enviarDatosDePagoManual(t, target, r, 'D-3');
      }
      if (
        await this.mailReminder(t, 'email_payment_reminder_3d', 'D-3', {
          chargeDate: fmtEmailDate(t.currentPeriodEnd),
        })
      ) {
        notified = true;
      }
      if (notified) {
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { preReminder3dSentFor: t.currentPeriodEnd },
        });
        sent++;
      }
    }
    return sent;
  }

  /**
   * D-0: aviso el mismo día en que se procesa la renovación (solo Clubify).
   * Idempotencia por ciclo con preReminderTodaySentFor === currentPeriodEnd.
   */
  private async sendPreChargeReminderToday(now: Date) {
    const dayMs = 24 * 60 * 60 * 1000;
    // La ventana arranca a las 00:00 de HOY, no en `now`. El cron corre a las
    // 3AM: con `gte: now` un negocio cuyo cobro cae entre las 00:00 y las 03:00
    // quedaba fuera y nunca recibía el aviso de "hoy renovamos" — pasaba
    // directo a la vía de mora al día siguiente.
    const desde = new Date(now);
    desde.setHours(0, 0, 0, 0);
    const to = new Date(desde.getTime() + dayMs);
    const candidates = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        // Regla única de audiencia: billing/quien-recibe-cobros.ts.
        ...quienRecibeMensajesDeCobro(),
        // Quien ya está en mora recibe los avisos de mora, no «pronto renovamos».
        // Mezclarlos le contaba a La burguesía que el cobro era «mañana» dos
        // días después de decirle que había fallado (septiembre de 2026).
        failedPaymentCount: 0,
        currentPeriodEnd: { gte: desde, lt: to },
      },
      select: {
        id: true,
        brandName: true,
        currentPeriodEnd: true,
        lastChargeAt: true,
        planPeriodicity: true,
        hotmartSubscriberCode: true,
        preReminderTodaySentFor: true,
        manualPayment: true,
      },
    });
    let sent = 0;
    for (const t of candidates) {
      if (!t.currentPeriodEnd) continue;
      if (this.paidButStale(t)) {
        await this.healStaleCharge(now, t);
        continue;
      }
      if (
        t.preReminderTodaySentFor &&
        t.preReminderTodaySentFor.getTime() === t.currentPeriodEnd.getTime()
      ) {
        continue;
      }
      let notified = false;
      const target = await this.resolveBillingTarget(t.id);
      if (target) {
        const ownerName = await this.ownerFirstName(t.id);
        const message = await this.smsTemplates.render(
          'payment_due_today',
          { ownerName },
          t.id,
        );
        const r = await this.growBusiness.sendSmsWithCreds(
          target.creds,
          target.phone,
          message,
          { tenantId: t.id, templateId: 'payment_due_today', feature: 'billing' },
        );
        if (r.ok) {
          notified = true;
          this.logger.log(
            `SMS día-de-cobro → ${t.brandName} (${target.phone})`,
          );
        }
        await this.enviarDatosDePagoManual(t, target, r, 'D-0');
      }
      if (
        await this.mailReminder(t, 'email_payment_due_today', 'D-0', {
          chargeDate: fmtEmailDate(t.currentPeriodEnd),
        })
      ) {
        notified = true;
      }
      if (notified) {
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { preReminderTodaySentFor: t.currentPeriodEnd },
        });
        sent++;
      }
    }
    return sent;
  }

  /**
   * D-1: tenants ACTIVE con currentPeriodEnd entre [now+24h, now+48h] que
   * no hayan recibido SMS de recordatorio para este ciclo.
   */
  private async sendPaymentReminders(now: Date) {
    const inOneDay = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const inTwoDays = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    const candidates = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        // Regla única de audiencia: billing/quien-recibe-cobros.ts.
        ...quienRecibeMensajesDeCobro(),
        // Quien ya está en mora recibe los avisos de mora, no «pronto renovamos».
        // Mezclarlos le contaba a La burguesía que el cobro era «mañana» dos
        // días después de decirle que había fallado (septiembre de 2026).
        failedPaymentCount: 0,
        currentPeriodEnd: { gte: inOneDay, lt: inTwoDays },
      },
      select: {
        id: true,
        brandName: true,
        currentPeriodEnd: true,
        lastChargeAt: true,
        planPeriodicity: true,
        hotmartSubscriberCode: true,
        paymentReminderSentFor: true,
        manualPayment: true,
      },
    });

    let sent = 0;
    for (const t of candidates) {
      if (!t.currentPeriodEnd) continue;
      // Blindaje anti-desincronización (PDF734): si el ciclo ya está pagado
      // (Hotmart cobró pero la fecha quedó vieja), sanamos y no recordamos.
      if (this.paidButStale(t)) {
        await this.healStaleCharge(now, t);
        continue;
      }
      if (
        t.paymentReminderSentFor &&
        t.paymentReminderSentFor.getTime() === t.currentPeriodEnd.getTime()
      ) {
        continue; // ya enviado para este ciclo
      }
      let notified = false;
      const target = await this.resolveBillingTarget(t.id);
      if (target) {
        const ownerName = await this.ownerFirstName(t.id);
        const message = await this.smsTemplates.render('payment_reminder_tomorrow', {
          ownerName,
          brandName: t.brandName,
          chargeDate: fmtSmsDate(t.currentPeriodEnd),
        }, t.id);
        const r = await this.growBusiness.sendSmsWithCreds(
          target.creds,
          target.phone,
          message,
          { tenantId: t.id, templateId: 'payment_reminder_tomorrow', feature: 'billing' },
        );
        if (r.ok) {
          notified = true;
          this.logger.log(`SMS D-1 enviado a ${t.brandName} (${target.phone})`);
        } else {
          this.logger.warn(
            `SMS D-1 falló para ${t.brandName}: ${r.message ?? 'unknown'}`,
          );
        }
        await this.enviarDatosDePagoManual(t, target, r, 'D-1');
      }
      if (
        await this.mailReminder(t, 'email_payment_reminder_tomorrow', 'D-1', {
          chargeDate: fmtEmailDate(t.currentPeriodEnd),
        })
      ) {
        notified = true;
      }
      if (notified) {
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { paymentReminderSentFor: t.currentPeriodEnd },
        });
        sent++;
      }
    }
    return sent;
  }

  /**
   * Secuencia de mora D+1/D+2/D+3 (P4 PDF 2026-07-01). Corre a diario.
   * Un negocio está en mora si:
   *   (a) tiene cobros fallidos (failedPaymentCount>0) — señal de Hotmart, o
   *   (b) su fecha de cobro programada (currentPeriodEnd) ya pasó sin un pago
   *       nuevo que la renueve. Este chequeo (b) NO depende de recibir el
   *       webhook de falla de Hotmart — era la causa raíz del caso que quedó
   *       4 días sin pausar (Hotmart no envió el evento de cobro fallido).
   * dueSince = inicio de la mora; daysOverdue en días CALENDARIO:
   *   D+1 → recordatorio · D+2 → aviso "mañana se pausa" · D+3 → suspender.
   * Solo negocios Clubify/Hotmart; las marcas blancas se renuevan con créditos
   * (cron de renovaciones) y tienen su propia suspensión.
   */
  private async processOverdueAccounts(now: Date) {
    // Regla única de audiencia: billing/quien-recibe-cobros.ts. Su AND se
    // compone con el OR propio de la mora (fallo de cobro o fecha vencida).
    const audiencia = quienRecibeMensajesDeCobro();
    const candidates = await this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        ...audiencia,
        AND: [
          ...audiencia.AND,
          {
            OR: [
              { failedPaymentCount: { gt: 0 } },
              { currentPeriodEnd: { lt: now } },
            ],
          },
        ],
      },
      select: {
        id: true,
        brandName: true,
        failedPaymentCount: true,
        firstFailedAt: true,
        lastPaymentAttemptAt: true,
        currentPeriodEnd: true,
        lastChargeAt: true,
        planPeriodicity: true,
        hotmartSubscriberCode: true,
        paymentFailureNoticeSentAt: true,
        pausePendingNoticeSentAt: true,
        graceNoticeSentAt: true,
        manualPayment: true,
      },
    });

    let reminders = 0;
    let notices = 0;
    let suspended = 0;
    // PDF 1256 §2: días de gracia antes de pausar, configurables desde el panel
    // (Setting billing.graceDays). Default = PAUSE_DAYS (3).
    const graceDays = await this.getGraceDays();

    for (const t of candidates) {
      // Blindaje anti-desincronización (PDF734): si el pago ya entró pero la
      // fecha/contador quedaron viejos, sanamos y NO mandamos mora. Esto
      // distingue "pagó pero la fecha no avanzó" (skip) de "mora real" (dun).
      if (this.paidButStale(t)) {
        await this.healStaleCharge(now, t);
        continue;
      }
      // FIX PDF123 (mora fantasma a suscriptor activo): un `failedPaymentCount`
      // viejo (desincronización) con el ciclo AÚN vigente (currentPeriodEnd en el
      // futuro) NO es mora — la cuenta está al día. Antes la vía "byFailure"
      // dunneaba igual y le mandaba "pago pendiente / cobro mañana" a quien ya
      // pagó (Quipao). Limpiamos el contador stale y saltamos.
      // La regla vive en `dunning.ts` (`esMoraFantasma`) y ya NO es «ciclo
      // vigente = fantasma»: eso le borró a MYKOZ un PURCHASE_DELAYED real y lo
      // dejó sin un solo aviso durante semanas. Lo que distingue el fantasma es
      // haber PAGADO DESPUÉS del fallo.
      if (esMoraFantasma(t, now)) {
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { failedPaymentCount: 0, firstFailedAt: null },
        });
        continue;
      }
      // Regla ÚNICA de mora (pura y testeable): billing/dunning.ts. Misma regla
      // para Hotmart, Stripe y pago por fuera — cambia el ancla, no la regla.
      const { dueSince, byFailure, daysOverdue, action } = decideDunning(t, now, {
        graceDays,
        reminderDay: OVERDUE_REMINDER_DAY,
        noticeDay: OVERDUE_NOTICE_DAY,
        staleCapDays: STALE_OVERDUE_CAP_DAYS,
      });
      if (action === 'none' || !dueSince) continue;

      // Tope de seguridad legacy: fecha vencida MUY vieja (currentPeriodEnd que
      // nunca avanzó) — no la auto-suspendemos para no pausar en masa al
      // desplegar. Solo aplica a la vía "fecha vencida", no a cobro fallido.
      if (action === 'stale-skip') {
        this.logger.warn(
          `Tenant ${t.brandName} (${t.id}) vencido hace ${daysOverdue}d por fecha (posible data legacy) — NO auto-pausado. Revisar manual.`,
        );
        continue;
      }

      // El día en que se suspenderá = día (graceDays + 1); la gracia cubre 1..N.
      const pauseDate = pauseDateFor(dueSince, graceDays, byFailure);

      if (action === 'suspend') {
        // 2026-08-31 (decisión del dueño): el pago POR FUERA (manualPayment) YA
        // NO se exime — 5 días de gracia y suspensión al día 6, igual que
        // Hotmart. Su ancla es la FECHA de vencimiento (currentPeriodEnd =
        // último ManualPayment + periodicidad). Sigue en /manual-payments/review.
        await this.prisma.tenant.update({
          where: { id: t.id },
          // SUSPENDIDO, no cancelado: es la única vía que de verdad es «falta
          // de pago» (Javier, 2026-11-23).
          data: { status: 'SUSPENDED', suspendedAt: now, suspendReason: 'FALTA_DE_PAGO' },
        });
        suspended++;
        // Fase 3: alerta interna al equipo (los 3 números).
        await this.notifyBillingTeam('suspendido', t.brandName).catch(() => null);
        // §8 auditoría + §2 liberar crédito a la marca (no-op para Clubify).
        await this.auditLifecycle('subscription.suspended', t.id, {
          reason: byFailure ? 'payment_failed' : 'overdue',
          daysOverdue,
        });
        await this.releaseBrandCreditOnSuspend(t.id, 'dunning').catch(() => null);
        // Correo "cuenta pausada" — independiente del SMS.
        this.brandEmail
          .sendTemplate({ templateId: 'email_account_paused', tenantId: t.id })
          .catch(() => null);
        const target = await this.resolveBillingTarget(t.id);
        if (target) {
          const message = await this.smsTemplates.render('account_paused', {
            brandName: t.brandName,
          }, t.id);
          this.growBusiness
            .sendSmsWithCreds(target.creds, target.phone, message, {
              tenantId: t.id,
              templateId: 'account_paused',
              feature: 'billing',
            })
            .catch((e) =>
              this.logger.warn(
                `SMS "pausada" falló para ${t.brandName}: ${e?.message ?? e}`,
              ),
            );
        }
        this.logger.warn(
          `Tenant ${t.brandName} (${t.id}) auto-pausado: pago no resuelto en ${daysOverdue} día(s)` +
            `${byFailure ? ' (cobro fallido)' : ' (fecha vencida)'}.`,
        );
      } else if (action === 'notice') {
        // Ya se avisó hoy: no repetimos el aviso al cliente.
        if (this.avisadoHoy(t.pausePendingNoticeSentAt, now)) continue;
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { pausePendingNoticeSentAt: now },
        });
        // Correo "tu cuenta está por pausarse" — independiente del SMS.
        this.brandEmail
          .sendTemplate({
            templateId: 'email_account_will_pause',
            tenantId: t.id,
          })
          .catch(() => null);
        const target = await this.resolveBillingTarget(t.id);
        if (!target) continue;
        // PDF734: D+2 usa el mensaje personal "pago no procesado" (antes era
        // el aviso corto account_will_pause).
        const ownerName = await this.ownerFirstName(t.id);
        const message = await this.smsTemplates.render(
          'payment_not_processed_2d',
          { ownerName },
          t.id,
        );
        const r = await this.growBusiness.sendSmsWithCreds(
          target.creds,
          target.phone,
          message,
          { tenantId: t.id, templateId: 'payment_not_processed_2d', feature: 'billing' },
        );
        if (r.ok) {
          notices++;
          this.logger.log(`SMS D+2 "no procesado" → ${t.brandName}`);
        }
        await this.enviarDatosDePagoManual(t, target, r, 'D+2');
      } else if (action === 'grace' || action === 'last-call') {
        // Los dias 3, 4 y el ultimo de la gracia.
        //
        // Antes eran silencio: el negocio pasaba del «no se pudo procesar» del
        // dia 2 directamente a encontrarse la cuenta pausada, sin nada en
        // medio. Justo los dias en los que todavia puede recargar la tarjeta y
        // arreglarlo, no le deciamos nada.
        //
        // Una sola marca para los tres: lo unico que hay que saber es si ya se
        // aviso HOY.
        if (this.avisadoHoy(t.graceNoticeSentAt, now)) continue;
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { graceNoticeSentAt: now },
        });
        // El correo va SIEMPRE, aunque no haya telefono o el SMS falle. Es el
        // canal de respaldo: el SMS a segun que paises no llega —el caso de
        // Jean, con numero venezolano— y quedarse sin avisar por eso seria
        // suspenderle la cuenta a alguien que nunca supo que debia pagar.
        this.brandEmail
          .sendTemplate({
            templateId:
              action === 'last-call'
                ? 'email_payment_pause_tomorrow'
                : 'email_payment_overdue_grace',
            tenantId: t.id,
            vars: { pauseDate: fmtEmailDate(pauseDate) },
          })
          .catch(() => null);
        const target = await this.resolveBillingTarget(t.id);
        if (!target) continue;
        const ownerName = await this.ownerFirstName(t.id);
        // El ultimo dia lleva mensaje propio: «manana se pausa» es lo que de
        // verdad hace reaccionar, y decirlo el dia 3 seria mentira.
        const plantilla =
          action === 'last-call'
            ? 'payment_pause_tomorrow'
            : 'payment_overdue_grace';
        const message = await this.smsTemplates.render(
          plantilla,
          { ownerName, pauseDate: fmtSmsDate(pauseDate) },
          t.id,
        );
        const r = await this.growBusiness.sendSmsWithCreds(
          target.creds,
          target.phone,
          message,
          { tenantId: t.id, templateId: plantilla, feature: 'billing' },
        );
        if (r.ok) {
          notices++;
          this.logger.log(
            `SMS D+${daysOverdue} ${action === 'last-call' ? '"manana se pausa"' : 'gracia'} -> ${t.brandName}`,
          );
        }
        // También en la gracia: son los días en que todavía puede pagar y
        // evitar la pausa, y a quien paga por fuera es lo que le falta saber.
        await this.enviarDatosDePagoManual(t, target, r, `D+${daysOverdue}`);
      } else if (action === 'reminder') {
        // Ya se avisó hoy: no repetimos el aviso al cliente.
        if (this.avisadoHoy(t.paymentFailureNoticeSentAt, now)) continue;
        await this.prisma.tenant.update({
          where: { id: t.id },
          data: { paymentFailureNoticeSentAt: now },
        });
        // Correo "pago vencido" — independiente del SMS.
        this.brandEmail
          .sendTemplate({
            templateId: 'email_payment_overdue',
            tenantId: t.id,
            vars: { pauseDate: fmtEmailDate(pauseDate) },
          })
          .catch(() => null);
        const target = await this.resolveBillingTarget(t.id);
        if (!target) continue;
        const message = await this.smsTemplates.render(
          'payment_overdue_reminder',
          { brandName: t.brandName, pauseDate: fmtSmsDate(pauseDate) },
          t.id,
        );
        const r = await this.growBusiness.sendSmsWithCreds(
          target.creds,
          target.phone,
          message,
          { tenantId: t.id, templateId: 'payment_overdue_reminder', feature: 'billing' },
        );
        if (r.ok) {
          reminders++;
          this.logger.log(`SMS D+1 recordatorio → ${t.brandName}`);
        }
        await this.enviarDatosDePagoManual(t, target, r, 'D+1');
      }
    }

    return { reminders, notices, suspended };
  }
}

/** Qué pasó con el SMS de «verifica la cancelación en la pasarela». */
export type AvisoDeCancelacion = {
  resultado: 'enviado' | 'fallido' | 'sin_destino' | 'apagado' | 'ya_avisado' | 'no_aplica';
  detalle: string;
  plantilla?: string;
  telefono?: string;
};

/** Lo que devuelve `registrarCancelacion`. */
export type ResultadoDeCancelacion = {
  desconectadoAhora: boolean;
  origen: OrigenDeCancelacion;
  aviso: AvisoDeCancelacion;
};
