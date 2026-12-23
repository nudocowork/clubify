import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../common/prisma/prisma.service';
import { GrowBusinessService } from '../integrations/grow-business.service';
import { BillingService } from './billing.service';
import { fechaDelCobroDeHotmart } from './anular-comisiones-de-reembolso';
import { CANCELACION_DESHECHA } from './estado-del-negocio';
import { PendingActivationService } from './pending-activation.service';
import { ReferralsService } from '../referrals/referrals.service';
import {
  cadenaDelCodigo,
  elegirUsoQueVendio,
  esVentaDirectaDelInfluencer,
  pctDePartidaDelInfluencer,
  repartoDeComision,
} from '../referrals/reparto-de-comision';
import { PreregAlertsService } from '../auth/prereg-alerts.service';
import { CommissionExceptionsService } from '../admin/commission-exceptions.service';
import { monthKey } from '../common/period-key';
import { claveDelPeriodo } from '../referrals/clave-del-periodo';
import { COMMISSION_DEFAULTS } from '../common/commission-defaults';
import { parsePlanPeriodLabel } from '../common/plan-period';
import {
  CLAVE_ENLACES_DE_VENTA,
  normalizarEnlaces,
  periodicidadDeLaOferta,
  precioPactadoDeLaOferta,
} from '../settings/enlaces-de-venta';
import { getCanonicalBundlePrice } from '../common/plan-pricing';
import { SmsTemplatesService } from './sms-templates.service';
import { BrandEmailService } from '../email/brand-email.service';
import { fmtEmailDate } from '../email/brand-email-templates';
import { isBrandTemplateSendEnabled } from '../integrations/brand-message-templates';
import {
  codigosDeOrigenDelPago,
  parseWlIdFromSrc,
  parseAffiliateRawFromSrc,
} from './hotmart-src';
import { precioDePackUsd } from './precio-de-pack';
import {
  primerCobroSinFechaDeLaPasarela,
  fechaDePagoAprobado,
} from './fecha-de-cobro';
import { ModuleRef } from '@nestjs/core';
import { MembershipBillingService } from '../cuponera/membership-billing.service';
import { WhiteLabelNotificationsService } from '../white-label-notifications/white-label-notifications.service';
import {
  BusinessGroupsService,
  type GrupoDelEvento,
} from '../business-groups/business-groups.service';
import {
  abreEpisodio,
  condicionDelAvisoDeFallo,
  etiquetaDelGrupo,
  inicioDelEpisodio,
} from './avisos-de-fallo';
import { OnboardingWebhookService } from '../onboarding-sync/onboarding-webhook.service';
import { fmtSmsDate } from './sms-templates';
import { IncomeRecordService } from '../finance/income-record.service';
import { marcaClubify } from '../finance/alcance-de-marca';
import { desconectaAlCancelar } from './cancelacion';
import { decryptSecret } from '../common/crypto/secret-box';
import { esPruebaGratisHotmart } from './prueba-gratis-hotmart';
import { esCambioDePlanHotmart } from './cambio-de-plan-hotmart';
import { ingresoDelPagoConAbono } from './abono-hotmart';
import { precioDelCobroConDescuento, usdDelCobro } from './oferta-con-descuento';
import { esCobroYaVisto } from './cobro-ya-visto';
import { cerrarDisputaAFavor, type PrismaParaDisputa } from './disputa-ganada';
import { vigilarBaseContraContabilidad } from '../referrals/base-contra-contabilidad';
import {
  CLAVE_OFERTAS_ADICIONALES,
  codigosDeOfertasAdicionales,
  esOfertaAdicional,
  nombreDelServicio,
} from './servicio-adicional-hotmart';

const round2 = (n: number) => Math.round(n * 100) / 100;

// availableAt (hold) = cobro + 15d, SIEMPRE anclado a la fecha real del cobro
// (lastChargeAt). FIX 2026-08-31: se quitó el clamp que re-anclaba a HOY los
// cobros >2d viejos — hacía que una renovación creada tarde desbloqueara ~40-50
// días tarde y cayera en el corte equivocado (Motilart/Quipao). El clamp
// protegía una heurística de FECHA hoy obsoleta (businessDate ya es durable).
// Espejo del helper de referrals.service.
function holdReleaseFrom(charge: Date | null | undefined): Date {
  const c = charge ? new Date(charge).getTime() : Date.now();
  return new Date(c + 15 * 86400000);
}

/** Aislamiento por marca para la búsqueda del tenant en el webhook.
 *  includeNull=true incluye tenants sin marca (whiteLabelId null = histórico
 *  Clubify); las marcas blancas usan false (estricto a su id). */
type TenantScope = { whiteLabelId: string; includeNull: boolean };

/**
 * Tipos de evento que Hotmart envía vía webhook.
 * Solo procesamos los críticos para el ciclo de vida de la suscripción.
 */
export type HotmartEventType =
  | 'PURCHASE_APPROVED'
  | 'PURCHASE_COMPLETE'
  | 'SUBSCRIPTION_CANCELLATION'
  | 'PURCHASE_REFUNDED'
  | 'PURCHASE_CHARGEBACK'
  | 'PURCHASE_DELAYED'
  | 'PURCHASE_BILLET_PRINTED'
  | 'PURCHASE_PROTEST'
  | 'SWITCH_PLAN'
  | 'UPDATE_SUBSCRIPTION_CHARGE_DATE';

export type HotmartWebhookPayload = {
  id?: string;
  event?: HotmartEventType;
  hottok?: string;
  data?: {
    buyer?: {
      email?: string;
      name?: string;
      /** V2 manda el teléfono del checkout partido en dos campos. Se usa
       *  para dar de alta beneficiarios de cuponera (§24), que se buscan
       *  por teléfono; si no viene, se cae al email. */
      checkout_phone?: string;
      phone?: string;
      phone_number?: string;
      phone_local_code?: string;
    };
    /**
     * SOLO en `SUBSCRIPTION_CANCELLATION`: ahí Hotmart NO manda `buyer` ni
     * `purchase`, y pone al suscriptor colgando de `data` directamente.
     * Comprobado con el payload real de Veterinaria Con Sentido (2026-09-10).
     */
    subscriber?: { code?: string; name?: string; email?: string };
    subscription?: {
      subscriber?: { code?: string };
      /** Plan REAL contratado, ej. "Plan Trimestral 150 USD". Es la fuente
       *  autoritativa de la periodicidad — ver parsePlanPeriodLabel. */
      plan?: { id?: number; name?: string };
      date_next_charge?: number;
      status?: string;
    };
    purchase?: {
      transaction?: string;
      status?: string;
      approved_date?: number;
      // OJO (2026-08-18): en los payloads REALES de compra Hotmart manda
      // `date_next_charge` ACÁ, dentro de purchase — NO en subscription (donde
      // en PURCHASE_APPROVED solo llegan plan/status/subscriber). Leerlo solo
      // de subscription hacía que la fecha oficial de Hotmart se descartara en
      // todas las altas y cayéramos siempre al fallback local. El evento
      // UPDATE_SUBSCRIPTION_CHARGE_DATE sí la manda en subscription, así que
      // hay que mirar ambas: usar nextChargeFromPayload().
      date_next_charge?: number;
      // Hotmart manda el monto pagado en USD aquí. Lo usamos para calcular
      // la comisión del referido. Si no viene, caemos a plan.priceMonthly.
      // OJO: Hotmart manda la moneda como `currency_value` (ej. "PAB", "COP",
      // "USD"), y a veces `currency_code`. Revisamos ambos.
      price?: { value?: number; currency_code?: string; currency_value?: string };
      // Precio de la oferta. Cuando el comprador paga en moneda local (PAB/COP…),
      // `price` viene en esa moneda pero Hotmart suele mandar el USD acá. Lo usamos
      // como fallback en USD para CONTABILIDAD/SMS (no para la comisión, que va por
      // el canónico). Confirmado en payloads reales (Hydor: original_offer_price en USD).
      original_offer_price?: { value?: number; currency_code?: string; currency_value?: string };
      // Oferta específica del checkout. Varias ofertas pueden compartir el mismo
      // productId (ej. packs de 1/10/20 créditos) → el offer.code distingue cuál.
      // `name` y `coupon_code` los trae una oferta de descuento («Plan trimestral
      // 50% off», `lbzv79oc`). Ver oferta-con-descuento.ts.
      offer?: { code?: string; description?: string; name?: string; coupon_code?: string };
      // Origen del checkout. OJO: el comentario que había aquí decía «confirmado
      // contra payloads reales: la ubicación es data.purchase.tracking», y era
      // falso: 0 de 353 avisos de producción traían `tracking`. En un checkout
      // Hotmart rastrea con `sck` y lo devuelve en `origin`. Para leerlo, usar
      // SIEMPRE `codigoDeOrigenDelPago` (hotmart-src.ts), que mira todas las rutas.
      origin?: { sck?: string; src?: string; xcod?: string };
      sckPaymentLink?: string;
      tracking?: {
        source?: string;
        source_sck?: string;
        sck?: string;
        external_code?: string;
      };
    };
    product?: { id?: number; name?: string };
  };
};

/**
 * Fecha del próximo cobro según Hotmart, mirando las DOS rutas del payload.
 *
 * FIX 2026-08-18: los payloads de compra la traen en `data.purchase`; el código
 * solo leía `data.subscription`, que en PURCHASE_APPROVED ni siquiera existe
 * (subscription trae plan/status/subscriber y nada más). Resultado: la fecha
 * oficial se descartaba en todas las altas. El evento
 * UPDATE_SUBSCRIPTION_CHARGE_DATE sí la manda en subscription, así que hay que
 * soportar ambas rutas.
 */
/**
 * El correo del comprador, mire donde mire Hotmart.
 *
 * En las compras va en `data.buyer.email`. En `SUBSCRIPTION_CANCELLATION` NO
 * hay `buyer`: el correo cuelga de `data.subscriber.email`. Leer solo el
 * primero es la razón de que las cancelaciones no reconocieran a nadie —
 * el negocio se quedaba ACTIVE y seguía recibiendo recordatorios de cobro.
 */
export function correoDelComprador(
  payload: HotmartWebhookPayload,
): string | undefined {
  const e = payload.data?.buyer?.email ?? payload.data?.subscriber?.email;
  return e ? e.toLowerCase() : undefined;
}

/**
 * El código de suscriptor, en las dos formas que manda Hotmart.
 *
 * Compras: `data.subscription.subscriber.code`.
 * Cancelación: `data.subscriber.code` — y ahí `data.subscription` existe pero
 * solo trae el id y el plan, sin suscriptor dentro.
 */
export function codigoDeSuscriptor(
  payload: HotmartWebhookPayload,
): string | undefined {
  return (
    payload.data?.subscription?.subscriber?.code ??
    payload.data?.subscriber?.code ??
    undefined
  );
}

function nextChargeFromPayload(payload: HotmartWebhookPayload): Date | null {
  const raw =
    payload.data?.purchase?.date_next_charge ??
    payload.data?.subscription?.date_next_charge;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Teléfono del comprador en un payload de Hotmart. V2 lo manda partido
 * (phone_local_code = indicativo, phone_number = resto) y a veces entero en
 * checkout_phone. Solo lo usa la cuponera (§24), donde el beneficiario se
 * identifica por teléfono; para los negocios la clave es el email.
 * Devuelve '' si no vino: enrollMember cae al email en ese caso.
 */
function hotmartBuyerPhone(payload: HotmartWebhookPayload): string {
  const b = payload.data?.buyer;
  if (!b) return '';
  const entero = (b.checkout_phone || b.phone || '').trim();
  if (entero) return entero;
  const code = (b.phone_local_code || '').trim();
  const num = (b.phone_number || '').trim();
  if (!num) return '';
  return code ? `+${code.replace(/^\+/, '')}${num}` : num;
}

@Injectable()
export class HotmartService {
  private logger = new Logger(HotmartService.name);

  /**
   * MembershipBillingService se resuelve TARDE y por el contenedor, no por
   * inyección: importar CuponeraModule desde acá cierra el ciclo
   * Billing → Cuponera → Locations → Tenants → Billing. Con ModuleRef no hay
   * arista en el grafo de módulos.
   *
   * Si el módulo de cuponera no está montado (un deploy sin él), devuelve null y
   * el webhook sigue su curso normal en vez de romperse — que es justo lo que
   * queremos del camino de dinero de la plataforma.
   */
  private cuponeraBillingRef: MembershipBillingService | null | undefined;

  private cuponeraBilling(): MembershipBillingService | null {
    if (this.cuponeraBillingRef === undefined) {
      try {
        this.cuponeraBillingRef = this.moduleRef.get(MembershipBillingService, {
          strict: false,
        });
      } catch {
        this.logger.warn(
          'CuponeraModule no está montado: los webhooks no darán de alta membresías de cuponera.',
        );
        this.cuponeraBillingRef = null;
      }
    }
    return this.cuponeraBillingRef ?? null;
  }

  /**
   * Un grupo empresarial paga UNA suscripción de Hotmart por varios negocios.
   * El código de suscriptor vive en uno solo, así que el webhook movía su
   * fecha y dejaba a los hermanos con la del ciclo anterior: se quedaban a un
   * día de que el cron los marcara en mora estando al día.
   *
   * Pasó tres veces seguidas con el grupo Aldehir (Mistíka) y hubo que
   * corregirlo a mano cada vez.
   *
   * Propaga la fecha del ciclo a los hermanos ACTIVOS y limpia sus SEIS
   * campos de deduplicación — sin eso no reciben ningún aviso del ciclo
   * nuevo. Ver [[clubify-cobros-trampas]].
   *
   * No toca `hotmartSubscriberCode` de nadie: el código pertenece a quien
   * paga, y duplicarlo haría que el próximo webhook casara con varios.
   */
  private async propagarCicloAlGrupo(tenantId: string, hasta: Date) {
    const yo = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessGroupId: true },
    });
    if (!yo?.businessGroupId) return;

    const r = await this.prisma.tenant.updateMany({
      where: {
        businessGroupId: yo.businessGroupId,
        id: { not: tenantId },
        // Un negocio dado de baja del grupo no revive por un cobro ajeno.
        status: { in: ['ACTIVE', 'TRIAL'] },
      },
      data: {
        currentPeriodEnd: hasta,
        status: 'ACTIVE',
        trialEndsAt: null,
        failedPaymentCount: 0,
        suspendedAt: null,
        paymentReminderSentFor: null,
        paymentFailureNoticeSentAt: null,
        pausePendingNoticeSentAt: null,
        preReminder7dSentFor: null,
        preReminder3dSentFor: null,
        preReminderTodaySentFor: null,
      },
    });
    if (r.count) {
      this.logger.log(
        `Ciclo propagado al grupo ${yo.businessGroupId}: ${r.count} negocio(s) hasta ${hasta.toISOString().slice(0, 10)}`,
      );
    }
  }

  /**
   * Respaldo de la periodicidad: el código de oferta del pago contra los
   * enlaces de venta (los 4 planes y los añadidos en /admin/branding). Ver
   * `periodicidadDeLaOferta`. Best-effort: si falla la lectura, null.
   */
  private async periodicidadPorOferta(codigo: string | null | undefined) {
    if (!codigo) return null;
    const enlaces = await this.enlacesConfigurados();
    return enlaces ? periodicidadDeLaOferta(codigo, enlaces) : null;
  }

  /**
   * Precio del plan declarado en el enlace de venta de la oferta
   * (`precioEsElDelPlan`). Ver `precioPactadoDeLaOferta`. Best-effort.
   */
  private async precioPactadoPorOferta(codigo: string | null | undefined) {
    if (!codigo) return null;
    const enlaces = await this.enlacesConfigurados();
    return enlaces ? precioPactadoDeLaOferta(codigo, enlaces) : null;
  }

  /** El nombre del enlace de venta de una oferta («Mensualidad básica»). */
  private async nombreDelPlanPorOferta(codigo: string | null | undefined): Promise<string | null> {
    if (!codigo) return null;
    const enlaces = await this.enlacesConfigurados();
    const e = enlaces?.find((x) => {
      try {
        return new URL(x.url).searchParams.get('off')?.toLowerCase() === codigo.toLowerCase();
      } catch {
        return false;
      }
    });
    return e?.nombre ?? null;
  }

  /** Los 4 planes y los enlaces añadidos en /admin/branding. Null si falla. */
  private async enlacesConfigurados(): Promise<
    Array<{ url: string; periodicidad: string | null; nombre?: string; precioUsd?: number | null; precioEsElDelPlan?: boolean }> | null
  > {
    try {
      const filas = await this.prisma.setting.findMany({
        where: {
          key: {
            in: [
              CLAVE_ENLACES_DE_VENTA,
              'landing.plans.mensual.checkoutUrl',
              'landing.plans.trimestral.checkoutUrl',
              'landing.plans.semestral.checkoutUrl',
              'landing.plans.anual.checkoutUrl',
            ],
          },
        },
        select: { key: true, value: true },
      });
      const enlaces: Array<{ url: string; periodicidad: string | null; nombre?: string; precioUsd?: number | null; precioEsElDelPlan?: boolean }> = [];
      for (const f of filas) {
        if (f.key === CLAVE_ENLACES_DE_VENTA) {
          enlaces.push(...normalizarEnlaces(f.value));
        } else {
          const plan = f.key.split('.')[2];
          if (plan && f.value) enlaces.push({ url: f.value, periodicidad: plan.toUpperCase(), nombre: `Plan ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` });
        }
      }
      return enlaces;
    } catch {
      return null;
    }
  }

  constructor(
    private prisma: PrismaService,
    private moduleRef: ModuleRef,
    private growBusiness: GrowBusinessService,
    private pendingActivation: PendingActivationService,
    private billing: BillingService,
    private referralsService: ReferralsService,
    private alerts: PreregAlertsService,
    private commissionExceptions: CommissionExceptionsService,
    private smsTemplates: SmsTemplatesService,
    private brandEmail: BrandEmailService,
    private wlNotifications: WhiteLabelNotificationsService,
    private businessGroups: BusinessGroupsService,
    private onboardingWebhook: OnboardingWebhookService,
    // CONTABILIDAD Fase 1: histórico de ingreso real por cobro. Best-effort.
    private incomeRecord: IncomeRecordService,
  ) {}

  /** Precio canónico del bundle en USD (68/150/278/500) según periodicidad,
   *  con override por Setting `landing.plans.<period>.price`. Delegado a
   *  common/plan-pricing (misma verdad que el importe sugerido de los pagos
   *  manuales). Se pasa prisma directo — sin acoplar servicios (evita ciclos
   *  de DI, igual que la réplica que había antes). */
  private async getCanonicalBundlePrice(
    periodicity: string | null,
  ): Promise<number> {
    return getCanonicalBundlePrice(this.prisma, periodicity);
  }

  /**
   * Bug #10 (currency Hotmart): extrae el monto pagado en USD del payload,
   * validándolo contra el precio canónico del plan.
   *
   * Hotmart manda `purchase.price.value` en la MONEDA del producto/oferta y
   * en producción NO está enviando `currency_code` — así que el value puede
   * venir en USD (148.55 ≈ 150) o en moneda local (541498 COP ≈ 150 USD,
   * o ~2700 MXN, ~750 BRL). Tratarlo siempre como USD infla
   * `subscriptionPriceUsd` y la base de comisiones (caso real: comisión de
   * $54k sobre 541498).
   *
   * Política:
   *  - currency_code explícito != USD → no es base USD (null).
   *  - sin ancla canónica → guarda absoluta (ningún plan supera ~600 USD).
   *  - con ancla canónica → aceptamos el value como USD solo si cae en una
   *    banda razonable [0.3x, 1.6x] del canónico (cupón abajo / fees arriba).
   *    Fuera de banda = moneda local → null (el caller usa el canónico).
   */
  private resolvePaidUsd(
    payload: HotmartWebhookPayload,
    ctx: string,
    canonicalUsd: number,
  ): number | null {
    const price = payload?.data?.purchase?.price;
    const value = price?.value;
    if (typeof value !== 'number' || value <= 0) return null;

    // FIX 2026-07-07 (ALTIERI): Hotmart manda la moneda como `currency_value`
    // (no `currency_code`). ALTIERI pagó 291.15 PAB → sin este check se tomaba
    // como USD e inflaba la comisión ($29.12 vs $27.80). La regla del negocio:
    // SIEMPRE el precio pactado (canónico) sin importar en qué moneda pagó.
    const ccy = (
      price?.currency_code ||
      price?.currency_value ||
      ''
    ).toUpperCase();
    if (ccy && ccy !== 'USD') {
      this.logger.warn(
        `Hotmart ${ctx}: value=${value} en ${ccy} (no USD) — uso canónico ${canonicalUsd}.`,
      );
      return null;
    }

    if (canonicalUsd > 0) {
      const lo = canonicalUsd * 0.3;
      const hi = canonicalUsd * 1.6;
      if (value < lo || value > hi) {
        this.logger.warn(
          `Hotmart ${ctx}: value=${value} fuera de banda USD [${lo.toFixed(0)},${hi.toFixed(0)}] del plan ${canonicalUsd} — probable moneda local, uso canónico.`,
        );
        return null;
      }
      return value;
    }

    // Sin ancla: ningún plan legítimo supera ~600 USD.
    if (value > 600) {
      this.logger.warn(
        `Hotmart ${ctx}: value=${value} > 600 sin ancla canónica — probable moneda local, ignoro.`,
      );
      return null;
    }
    return value;
  }

  /** Best-effort: manda SMS al dueño, no falla el webhook si no se puede.
   *  Usa el mismo resolver de billing (subcuenta global > creds tenant +
   *  override de teléfono + toggle billingAlertsEnabled). Si el owner
   *  apagó alertas o no hay creds/teléfono → silent skip. */
  private async notifyOwner(tenantId: string, brandName: string, message: string) {
    const target = await this.billing.resolveBillingTarget(tenantId);
    if (!target) return;
    const r = await this.growBusiness
      .sendSmsWithCreds(target.creds, target.phone, message)
      .catch((e) => ({ ok: false as const, message: e?.message }));
    if (r.ok) {
      this.logger.log(`SMS Hotmart enviado a ${brandName} (${target.phone})`);
    } else {
      this.logger.warn(
        `SMS Hotmart falló para ${brandName}: ${r.message ?? 'unknown'}`,
      );
    }
  }

  /**
   * Stage 4 (PDF734): envía (best-effort) una plantilla administrativa (admin_*)
   * al dueño SOLO si la marca la activó en el panel de Automatizaciones. OFF por
   * defecto. Aislada por marca — notifyOwner usa las creds propias/subcuenta de
   * la marca, nunca las de Clubify. Devuelve true si se envió.
   */
  private async maybeSendAdminNotice(
    tenant: { id: string; brandName: string },
    templateId: string,
  ): Promise<boolean> {
    try {
      const row = await this.prisma.tenant.findUnique({
        where: { id: tenant.id },
        select: { whiteLabelId: true },
      });
      const enabled = await isBrandTemplateSendEnabled(
        this.prisma,
        templateId,
        row?.whiteLabelId ?? null,
      );
      if (!enabled) return false;
      const msg = await this.smsTemplates.render(
        templateId,
        { brandName: tenant.brandName },
        tenant.id,
      );
      if (!msg) return false;
      await this.notifyOwner(tenant.id, tenant.brandName, msg);
      return true;
    } catch (e) {
      this.logger.warn(
        `maybeSendAdminNotice(${templateId}) falló: ${(e as Error).message}`,
      );
      return false;
    }
  }

  /** Verifica el HOTTOK contra el env, requerido en cada webhook real. */
  verifyHottok(hottok?: string): boolean {
    const expected = process.env.HOTMART_HOTTOK;
    if (!expected) {
      // En dev sin HOTTOK configurado, dejamos pasar para poder probar.
      return process.env.NODE_ENV !== 'production';
    }
    return hottok === expected;
  }

  /**
   * Verifica el HOTTOK contra el webhookSecret CIFRADO de una marca (ruta
   * brand-aware /webhooks/hotmart/:slug). La marca debe estar ACTIVE y tener
   * paymentGateway=HOTMART con un webhookSecret cargado. Devuelve el
   * whiteLabelId si valida, o null. NO cae al env: cada marca usa su secreto.
   */
  async verifyHottokForBrand(
    slug: string,
    hottok?: string,
  ): Promise<{ whiteLabelId: string } | null> {
    const s = (slug ?? '').trim().toLowerCase();
    if (!s) return null;
    const wl = await this.prisma.whiteLabel.findFirst({
      where: { slug: s, status: 'ACTIVE' },
      select: { id: true, paymentGateway: true, paymentConfig: true },
    });
    if (!wl || wl.paymentGateway !== 'HOTMART') return null;
    const cfg = (wl.paymentConfig as Record<string, any>) || {};
    const enc = cfg.webhookSecret as string | undefined;
    if (!enc) return null;
    let secret: string;
    try {
      secret = decryptSecret(enc);
    } catch {
      return null;
    }
    return hottok && hottok === secret ? { whiteLabelId: wl.id } : null;
  }

  /** Scope del webhook legacy (/webhooks/hotmart = Clubify): tenants de la
   *  marca clubify O sin marca (whiteLabelId null = histórico Clubify).
   *  Excluye tenants de OTRAS marcas. Si no existe el registro clubify,
   *  devuelve undefined → comportamiento global (no rompe nada). */
  async clubifyScope(): Promise<TenantScope | undefined> {
    const wl = await this.prisma.whiteLabel.findFirst({
      where: { slug: 'clubify' },
      select: { id: true },
    });
    return wl ? { whiteLabelId: wl.id, includeNull: true } : undefined;
  }

  /**
   * Procesa el payload del webhook. Devuelve `{ ok, action }` describiendo
   * qué se hizo. NO lanza errores al caller; loggea y persiste para debugging
   * porque Hotmart reintenta agresivamente y queremos 200 idempotente.
   *
   * `scope` aísla la búsqueda del tenant a una marca: la ruta /:slug pasa el
   * whiteLabelId de la marca (estricto); la legacy pasa el scope de Clubify
   * (id clubify + null). Un pago de una marca NUNCA activa el tenant de otra.
   */
  async handleEvent(payload: HotmartWebhookPayload, scope?: TenantScope) {
    const event = payload.event;
    const buyerEmail = correoDelComprador(payload);
    const subscriberCode = codigoDeSuscriptor(payload);
    const transactionId = payload.data?.purchase?.transaction;

    this.logger.log(
      `Hotmart event=${event} buyer=${buyerEmail} subscriber=${subscriberCode} tx=${transactionId}`,
    );

    if (!event) return { ok: true, action: 'no_event' };

    // E (2026-06-12): event-level idempotency. Hotmart reintenta
    // agresivamente — el mismo webhook puede llegar 3-5 veces. Antes la
    // dedup era por externalTxId en Commission y por window de 25 días.
    // Ahora persistimos el id del evento y rechazamos los retries.
    //
    // FIX 2026-06-12 (race condition): el patrón anterior era
    // check→run→mark, lo que permitía que dos retries simultáneos
    // pasaran ambos el check, corrieran activatePurchase dos veces y
    // crearan commissions/SMS duplicados. Ahora reclamamos el eventId
    // ANTES de correr la lógica (atomic INSERT + catch P2002). Si la
    // lógica falla después, el evento queda marcado igualmente y los
    // retries de Hotmart no re-disparan side effects — la falla
    // requiere intervención manual (igual que antes, porque el caller
    // siempre devolvía 200).
    const eventId = this.computeEventId(payload);
    const claimed = await this.claimEvent(eventId, event, payload);
    if (!claimed) {
      this.logger.log(
        `Hotmart event ${eventId} (${event}) ya procesado — skip duplicate`,
      );
      return { ok: true, action: 'duplicate_event' };
    }

    // Master Admin: si el productId del payload matchea un HotmartCreditLink,
    // es un pack de créditos (no una suscripción de negocio). Lo manejamos
    // ACÁ, antes de findTenant, porque las marcas blancas no tienen tenant.
    if (event === 'PURCHASE_APPROVED' || event === 'PURCHASE_COMPLETE') {
      const creditHandled = await this.tryHandleCreditPurchase(payload).catch((e) => {
        this.logger.error(`tryHandleCreditPurchase falló: ${(e as Error)?.message}`);
        return null;
      });
      if (creditHandled) {
        return { ok: true, action: creditHandled };
      }
    }

    // Cuponera (spec §24-25): si el producto está mapeado a un plan de membresía,
    // la compra NO es de un negocio ni de un pack de créditos — es una persona
    // comprando su Living Card. Va ACÁ, antes de findTenant, por la misma razón
    // que los créditos: el comprador no tiene tenant, y sin este corte caería en
    // storePendingPayment y le mandaríamos un correo diciéndole que cree un
    // negocio, que es justo lo que NO compró.
    const cuponeraAction = await this.tryHandleCuponeraMembership(payload).catch((e) => {
      this.logger.error(`tryHandleCuponeraMembership falló: ${(e as Error)?.message}`);
      return null;
    });
    if (cuponeraAction) {
      return { ok: true, action: cuponeraAction };
    }

    // Servicio adicional (Paquete de Alianzas, Automatización de WhatsApp):
    // ingreso de la marca, nunca un cobro del plan. Va antes de findTenant
    // porque más abajo cualquier compra del producto mueve el ciclo del
    // negocio y le reescribe el código de suscriptor (caso ALTIERI). Ver
    // servicio-adicional-hotmart.ts.
    const adicional = await this.tryHandleServicioAdicional(event, payload, scope).catch((e) => {
      this.logger.error(`tryHandleServicioAdicional falló: ${(e as Error)?.message}`);
      return null;
    });
    if (adicional) {
      return { ok: true, action: adicional };
    }

    // Master Admin: refund/chargeback de pack de créditos. Si el
    // transactionId matchea una HotmartCreditPurchase ASSIGNED, revertimos
    // los créditos a la marca y marcamos la compra como REFUNDED.
    if (event === 'PURCHASE_REFUNDED' || event === 'PURCHASE_CHARGEBACK') {
      const refundHandled = await this.tryHandleCreditRefund(payload).catch((e) => {
        this.logger.error(`tryHandleCreditRefund falló: ${(e as Error)?.message}`);
        return null;
      });
      if (refundHandled) {
        return { ok: true, action: refundHandled };
      }
    }

    // Grupo Empresarial: si el subscriberCode (o el email del responsable en el
    // primer pago) matchea un grupo, el cobro es del GRUPO → activamos/suspendemos
    // el grupo y cascadea a TODOS sus negocios. No hay un tenant único.
    // Foto del grupo ANTES del evento: después de aplicarlo ya no se sabe quién
    // estaba pausado ni si el período cambió, y eso decide qué aviso toca.
    const grupoAntes =
      event === 'PURCHASE_APPROVED' ||
      event === 'PURCHASE_DELAYED' ||
      event === 'PURCHASE_PROTEST'
        ? await this.businessGroups
            .buscarGrupoDelEvento(subscriberCode, buyerEmail)
            .catch((e) => {
              // El cobro se aplica igual; lo que se pierde son los avisos del
              // grupo, y eso tiene que quedar escrito en algún sitio.
              this.logger.error(
                `foto del grupo para ${event} falló — sin avisos de grupo: ${(e as Error)?.message}`,
              );
              return null;
            })
        : null;
    const groupAction = await this.businessGroups
      .tryHandleHotmartEvent({
        event,
        subscriberCode,
        buyerEmail,
        nextChargeDate: nextChargeFromPayload(payload),
      })
      .catch((e) => {
        this.logger.error(`group hotmart handler falló: ${(e as Error)?.message}`);
        return null;
      });
    if (groupAction) {
      this.logger.log(`Hotmart event ${event} → grupo: ${groupAction}`);
      // Punto 2 (2026-07-01): al activarse el cobro del grupo, generamos SU
      // comisión (1 por el bruto del grupo) al recipiente elegido. Best-effort.
      if (groupAction.startsWith('group_activated:')) {
        const groupId = groupAction.slice('group_activated:'.length);
        await this.referralsService
          .generateGroupCommission({
            groupId,
            hotmartTransactionId: transactionId ?? subscriberCode ?? null,
            fechaDelCobro: fechaDePagoAprobado(payload.data?.purchase?.approved_date),
          })
          .catch((e) =>
            this.logger.error(`group commission falló: ${(e as Error)?.message}`),
          );
      }
      await this.avisosDelCobroDeGrupo(event, groupAction, grupoAntes).catch((e) =>
        this.logger.error(`avisos del cobro de grupo fallaron: ${(e as Error)?.message}`),
      );
      return { ok: true, action: groupAction };
    }

    // Un reembolso o contracargo cierra el «pago sin activar» de esa misma
    // transacción. Sin esto el pago devuelto seguía en la lista (Angelica
    // Barrantes, 2026-11-09) y, si el comprador creaba la cuenta, /activar lo
    // consumía y activaba un negocio con un dinero que ya se le devolvió.
    if ((event === 'PURCHASE_REFUNDED' || event === 'PURCHASE_CHARGEBACK') && transactionId) {
      const cerrados = await this.prisma.pendingHotmartPayment
        .updateMany({
          where: { transactionId, consumedAt: null },
          data: { consumedAt: new Date() },
        })
        .catch(() => ({ count: 0 }));
      if (cerrados.count > 0) {
        this.logger.log(
          `Hotmart ${event} tx=${transactionId}: ${cerrados.count} pago(s) sin activar cerrado(s) por devolución`,
        );
      }
    }

    // Localizar tenant por email del buyer (caso primer pago) o por subscriberCode (renovaciones).
    // Scopeado a la marca: nunca matchea tenants de otra marca.
    const tenant = await this.findTenant({ buyerEmail, subscriberCode, scope });
    if (!tenant) {
      // Flujo "pago → datos" (referido): el cliente puede pagar ANTES de
      // crear la cuenta. Si es un pago aprobado y todavía no hay tenant,
      // NO perdemos el pago: lo guardamos como PendingHotmartPayment para
      // que /auth/signup lo consuma al crear la cuenta (match por email) y
      // active el tenant al instante. Para el resto de eventos sin tenant
      // (cancelación/refund/etc.) seguimos ignorando.
      if (
        (event === 'PURCHASE_APPROVED' || event === 'PURCHASE_COMPLETE') &&
        buyerEmail
      ) {
        await this.storePendingPayment({
          event,
          buyerEmail,
          subscriberCode,
          transactionId,
          payload,
          // Marca del webhook (ruta /:slug): el aviso al comprador, el
          // reenvío y los recordatorios salen con su identidad.
          whiteLabelId: scope?.whiteLabelId ?? null,
        }).catch((e) =>
          this.logger.warn(
            `storePendingPayment falló para ${buyerEmail}: ${(e as Error).message}`,
          ),
        );
        return { ok: true, action: 'pending_stored' };
      }
      this.logger.warn(
        `Hotmart event ${event}: no tenant matched (email=${buyerEmail} subscriber=${subscriberCode})`,
      );
      return { ok: true, action: 'tenant_not_found' };
    }

    // Actualizar tenantId en el evento ya reclamado (mejor traceability).
    await this.prisma.hotmartWebhookEvent
      .update({ where: { eventId }, data: { tenantId: tenant.id } })
      .catch(() => null);

    return this.runEventLogic(event, tenant, payload);
  }

  /** Computa un eventId determinístico para event-level idempotency.
   *  FIX 2026-06-12 (colisión): el fallback antes era
   *  `derived:EVENT:TX:SUB`. Si Hotmart NO mandaba `id`, `transaction`
   *  ni `subscriber.code` (primer pago de dos clientes distintos del
   *  mismo producto), el fallback se reducía a `derived:EVENT::` para
   *  ambos → el segundo cliente quedaba marcado como duplicado y sin
   *  activarse. Ahora incluimos buyerEmail + approved_date como
   *  desambiguadores estables. */
  private computeEventId(payload: HotmartWebhookPayload): string {
    const raw = (payload as any).id;
    if (typeof raw === 'string' && raw.length > 0) return raw;
    const event = payload.event ?? 'unknown';
    const tx = payload.data?.purchase?.transaction ?? '';
    const sub = payload.data?.subscription?.subscriber?.code ?? '';
    const buyer = payload.data?.buyer?.email?.toLowerCase() ?? '';
    const approved = payload.data?.purchase?.approved_date ?? '';
    return `derived:${event}:${tx}:${sub}:${buyer}:${approved}`;
  }

  /** Atomically claim el eventId antes de correr lógica. Retorna true si
   *  ganamos el INSERT (procesar), false si ya estaba (duplicate).
   *  El UNIQUE(eventId) garantiza que solo un retry pase aunque dos
   *  webhooks lleguen al mismo tiempo. */
  private async claimEvent(
    eventId: string,
    eventType: string,
    payload: HotmartWebhookPayload,
  ): Promise<boolean> {
    try {
      await this.prisma.hotmartWebhookEvent.create({
        data: {
          eventId,
          eventType,
          payload: payload as any,
        },
      });
      return true;
    } catch (e) {
      if ((e as any)?.code === 'P2002') return false;
      // Otro error de DB — loggeamos pero dejamos pasar para que la
      // lógica corra (preferimos un dup raro sobre perder un pago).
      this.logger.error(
        `claimEvent falló para ${eventId}: ${(e as Error)?.message}`,
      );
      return true;
    }
  }

  /**
   * Master Admin (2026-06-14): si el productId del payload matchea un
   * HotmartCreditLink registrado, acreditamos automáticamente los créditos
   * a la marca blanca correspondiente.
   *
   * Estrategia de matching de marca: por orden de precedencia
   *   1) buyer.email coincide (insensitive) con `WhiteLabel.adminEmail`
   *   2) buyer.email coincide con un User PLATFORM_OWNER (compra hecha
   *      por el operador de la plataforma → asignar a alguna marca via
   *      reasignación manual; por ahora queda UNASSIGNED)
   *   3) Sin match → guarda UNASSIGNED para reasignación desde
   *      /superadmin/creditos.
   *
   * Idempotency: transactionId UNIQUE en HotmartCreditPurchase. Si ya
   * existe → devuelve 'credit_purchase_duplicate' (no duplica créditos).
   *
   * Devuelve string con la acción si la compra fue tratada como pack de
   * créditos, o null si NO matchea ningún productId (sigue al flujo
   * normal de suscripción de tenant).
   */
  /** Extrae el whiteLabelId de un token de tracking del checkout Hotmart.
   *  Formato esperado: "wl_<uuid>" (lo que inyecta el Master Admin en ?src=).
   *  Acepta separador _ o -, y tolera un uuid pelado. null si no parece token. */
  private parseWlToken(raw: string | null | undefined): string | null {
    // Delega en el helper puro (testeado). Encuentra `wl_<uuid>` aunque venga
    // combinado con el código de afiliado (src=`<CODE>-wl_<uuid>`).
    return parseWlIdFromSrc(raw);
  }

  /**
   * PDF Soft(9): atribución ROBUSTA server-side de un negocio a su afiliado.
   * Si el tenant NO tiene un ReferralUse de afiliado (INFLUENCER/AMBASSADOR/
   * VENDOR), intenta recuperarlo del `src` que el checkout del afiliado envía a
   * Hotmart (`?src=<CODE>`). Cubre los casos donde el ref se perdió en el cliente
   * (otro dispositivo / incógnito / localStorage borrado) o donde el código
   * estaba INACTIVO y el signup lo descartó silenciosamente (quedaba "landing").
   * Registra la atribución AUNQUE el código esté inactivo (no la perdemos); la
   * decisión de pagar/anular la comisión sigue el flujo/moderación normal.
   * Idempotente: no hace nada si ya hay atribución (findFirst antes de crear;
   * no hay unique compuesto en ReferralUse).
   */
  private async ensureAffiliateAttributionFromSrc(
    tenantId: string,
    payload: HotmartWebhookPayload,
  ): Promise<void> {
    const existing = await this.prisma.referralUse.findFirst({
      where: {
        tenantId,
        referralCode: { role: { in: ['INFLUENCER', 'AMBASSADOR', 'VENDOR'] } },
      },
      select: { id: true },
    });
    if (existing) return; // ya atribuido — no tocar

    // Si al negocio se le QUITÓ el afiliado a propósito, no se le vuelve a
    // poner. Hotmart repite el `sck` de la compra original en cada renovación:
    // a SEOUL (2026-12-21, venta de la compañía con un código viejo del
    // navegador) el cobro de enero le habría devuelto a Nicolas Rojas, con
    // comisión. Solo ese caso: un negocio sin afiliado que nunca lo tuvo sigue
    // pudiendo recuperarlo en la renovación, como siempre.
    const quitadoAProposito = await this.prisma.auditLog.findFirst({
      where: { tenantId, action: 'commission.attribution_removed' },
      select: { id: true },
    });
    if (quitadoAProposito) return;

    // De TODAS las rutas donde Hotmart puede devolverlo (solo mirar `tracking`
    // dejó esta red de seguridad sin atribuir una sola venta en su vida), y
    // probando CADA candidato: uno ajeno (el `xcod` de Hotmart) no puede tapar
    // el nuestro.
    let rawSrc = '';
    let ref: { id: string; isActive: boolean; ownerName: string; role: string } | null = null;
    for (const candidato of codigosDeOrigenDelPago(payload)) {
      // FIX 2026-08-18: el `src` puede traer AFILIADO Y MARCA combinados
      // (`<CODE>-wl_<uuid>`). Extraemos SOLO la parte de afiliado. Si era solo
      // marca (wl_<uuid>) → affRaw null → este candidato no es de afiliado.
      const affRaw = parseAffiliateRawFromSrc(candidato);
      if (!affRaw) continue;
      // El src del afiliado es su CODE (ej "CB2026"). Fallback: resolver por slug.
      const code = affRaw.toUpperCase();
      ref = /^[A-Z0-9]{4,20}$/.test(code)
        ? await this.prisma.referralCode.findUnique({
            where: { code },
            select: { id: true, isActive: true, ownerName: true, role: true },
          })
        : null;
      if (!ref) {
        ref = await this.prisma.referralCode.findFirst({
          where: { slug: affRaw.toLowerCase() },
          select: { id: true, isActive: true, ownerName: true, role: true },
        });
      }
      if (ref) {
        rawSrc = candidato;
        break;
      }
    }
    if (!ref) return; // ningún candidato es un afiliado → queda sin atribuir

    try {
      await this.prisma.referralUse.create({
        data: {
          referralCodeId: ref.id,
          tenantId,
          status: 'PAYING',
          utmSource: 'hotmart-src',
        },
      });
      this.logger.log(
        `[ATTR] atribución server-side desde src="${rawSrc}" → ${ref.ownerName} ` +
          `(${ref.role})${ref.isActive ? '' : ' [código INACTIVO]'} · tenant ${tenantId}`,
      );
    } catch (e) {
      this.logger.warn(
        `[ATTR] no se pudo crear ReferralUse desde src: ${(e as Error).message}`,
      );
    }
  }

  /**
   * CONTABILIDAD — el dinero de los packs de "servicios adicionales".
   *
   * Javier decidió el 2026-09-09 que este cobro SÍ es ingreso. No genera
   * comisión, no tiene influencer y no crea ningún negocio: por eso el
   * `IncomeRecord` va con `tenantId: null` y solo lleva la marca que compró.
   * Eso lo deja fuera del desglose por plan y dentro del total cobrado.
   *
   * Reemplaza la decisión contraria del 2026-09-05 (ver `IncomeRecordService`).
   *
   * Best-effort, como el resto de la contabilidad: si falla, el webhook sigue
   * acreditando los créditos igual. Idempotente por transactionId.
   */
  private async registrarIngresoDePack(args: {
    transactionId: string;
    payload: HotmartWebhookPayload;
    pack?: { price?: unknown; currency?: string | null } | null;
    whiteLabelId: string | null;
    etiqueta: string;
  }) {
    const compra = args.payload.data?.purchase;
    const precio = precioDePackUsd(compra, args.pack ?? null);
    if (precio.usd == null) {
      this.logger.warn(
        `[CREDITOS] tx=${args.transactionId} sin importe en USD (${precio.motivo}) — ` +
          `NO se registra ingreso. Poné el precio del pack en USD en /superadmin/creditos.`,
      );
      return;
    }
    const aprobado = compra?.approved_date;
    // El dinero lo COBRA la plataforma; la marca que compró es quien lo PAGÓ.
    // Antes se guardaba a nombre de la marca compradora y los créditos de
    // Sellea no contaban como ingreso de Clubify (Sara, 2026-10-03: «la compra
    // de créditos suma a los ingresos de Clubify»).
    const clubify = await marcaClubify(this.prisma);
    const pagadora = args.whiteLabelId && args.whiteLabelId !== clubify ? args.whiteLabelId : null;
    void this.incomeRecord.record({
      gateway: 'HOTMART',
      externalTxId: args.transactionId,
      // Sin negocio a propósito: nadie se da de alta con esta compra.
      tenantId: null,
      whiteLabelId: clubify ?? args.whiteLabelId,
      payerWhiteLabelId: pagadora,
      productName: args.etiqueta,
      currency: 'USD',
      grossUsd: precio.usd,
      saleDate: aprobado ? new Date(aprobado) : new Date(),
    });
    this.logger.log(
      `[CREDITOS] ingreso $${precio.usd} (por ${precio.fuente}) tx=${args.transactionId} ` +
        `marca=${args.whiteLabelId ?? 'sin asignar'}`,
    );
  }

  /**
   * Un evento de un servicio adicional: registra el ingreso a nombre del
   * negocio que lo compró y no toca nada más del negocio (ni fecha, ni código
   * de suscriptor, ni estado, ni comisión del closer). Null si no lo es.
   *
   * Los eventos de esa suscripción que no traen oferta (una cancelación, por
   * ejemplo) se reconocen porque el código de suscriptor ya llegó antes con
   * una oferta adicional: si no, la cancelación del paquete podría apagar el
   * negocio entero.
   */
  private async tryHandleServicioAdicional(
    event: string,
    payload: HotmartWebhookPayload,
    scope?: TenantScope,
  ): Promise<string | null> {
    const ajuste = await this.prisma.setting
      .findUnique({ where: { key: CLAVE_OFERTAS_ADICIONALES }, select: { value: true } })
      .catch(() => null);
    const codigos = codigosDeOfertasAdicionales(ajuste?.value);
    const oferta = payload.data?.purchase?.offer?.code ?? null;
    const subscriberCode = codigoDeSuscriptor(payload);
    let esAdicional = esOfertaAdicional(oferta, codigos);
    if (!esAdicional && !oferta && subscriberCode) {
      const previos = await this.prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM "HotmartWebhookEvent"
         WHERE payload->'data'->'subscription'->'subscriber'->>'code' = ${subscriberCode}
           AND lower(payload->'data'->'purchase'->'offer'->>'code') = ANY(${codigos})`;
      esAdicional = (previos[0]?.n ?? 0) > 0;
    }
    if (!esAdicional) return null;

    const tx = payload.data?.purchase?.transaction ?? null;
    const servicio = nombreDelServicio(payload);
    if (event === 'PURCHASE_APPROVED' || event === 'PURCHASE_COMPLETE') {
      const compra = payload.data?.purchase;
      const precio = precioDePackUsd(compra, null);
      const buyerEmail = correoDelComprador(payload);
      // Solo por correo: por código de suscriptor encontraría el negocio cuyo
      // código ya se pisó con el del paquete.
      const negocio = buyerEmail ? await this.findTenant({ buyerEmail, scope }) : null;
      const ficha = negocio
        ? await this.prisma.tenant.findUnique({
            where: { id: negocio.id },
            select: { whiteLabelId: true, brandName: true },
          })
        : null;
      if (!tx || precio.usd == null) {
        this.logger.warn(
          `[ADICIONAL] ${servicio} tx=${tx ?? '-'} sin importe en USD (${precio.motivo ?? 'sin transacción'}) — no se registra ingreso`,
        );
      } else {
        const aprobado = compra?.approved_date;
        void this.incomeRecord.record({
          gateway: 'HOTMART',
          externalTxId: tx,
          tenantId: negocio?.id ?? null,
          whiteLabelId: ficha?.whiteLabelId ?? scope?.whiteLabelId ?? (await marcaClubify(this.prisma)),
          brandName: ficha?.brandName ?? null,
          productName: servicio,
          categoria: 'OTRO',
          currency: 'USD',
          grossUsd: precio.usd,
          isFirstPayment: false,
          saleDate: aprobado ? new Date(aprobado) : new Date(),
        });
      }
      this.logger.log(
        `[ADICIONAL] ${event} «${servicio}» oferta=${oferta ?? '-'} tx=${tx ?? '-'} USD=${precio.usd ?? '-'} negocio=${negocio?.brandName ?? 'sin negocio'} — ciclo del negocio intacto`,
      );
      return `servicio_adicional:${event}`;
    }
    if ((event === 'PURCHASE_REFUNDED' || event === 'PURCHASE_CHARGEBACK') && tx) {
      await this.incomeRecord.marcarDevuelto('HOTMART', tx, 'REEMBOLSADO', new Date());
    }
    // Cobro fallido, cancelación o cualquier otro aviso del paquete: es del
    // servicio, no de la suscripción del negocio. No se toca el negocio.
    this.logger.log(
      `[ADICIONAL] ${event} «${servicio}» sub=${subscriberCode ?? '-'} tx=${tx ?? '-'} — sin efecto sobre el negocio`,
    );
    return `servicio_adicional:${event}`;
  }

  async tryHandleCreditPurchase(
    payload: HotmartWebhookPayload,
    dryRun = false,
  ): Promise<string | null> {
    const productIdRaw = payload.data?.product?.id;
    if (productIdRaw === undefined || productIdRaw === null) return null;
    const productId = String(productIdRaw);
    const offerCode = payload.data?.purchase?.offer?.code?.trim() || null;
    const buyerEmail = correoDelComprador(payload);
    const transactionId =
      payload.data?.purchase?.transaction ?? `derived:${productId}:${buyerEmail ?? '?'}`;

    // Todos los links ACTIVOS de este producto. Varias ofertas (1/10/20) pueden
    // compartir productId → desambiguamos por offer.code.
    const productLinks = await this.prisma.hotmartCreditLink.findMany({
      where: { hotmartProductId: productId, isActive: true },
    });
    if (productLinks.length === 0) return null; // no es pack de créditos

    // Una oferta de PLAN que vive en el producto de servicios adicionales.
    // La «Mensualidad básica» de USD 25 se vende con una oferta de ese
    // producto («Implementacion Oferta 25 USD», ui48vhsp), y aquí se tomaba
    // por un pack de créditos sin dueño: ni negocio, ni enlace de activación,
    // ni aviso. 27 Grados Licores pagó el 2026-10-25 y nadie se enteró. Si la
    // oferta no es de ningún pack y SÍ es de un plan configurado en los enlaces
    // de venta, sigue el camino de cualquier suscripción.
    if (
      offerCode &&
      !productLinks.some((l) => l.hotmartOfferCode === offerCode) &&
      (await this.periodicidadPorOferta(offerCode))
    ) {
      this.logger.log(
        `[CREDITOS] oferta ${offerCode} del producto ${productId} es un PLAN, no un pack — sigue como suscripción`,
      );
      return null;
    }

    this.logger.log(
      `[CREDITOS] WEBHOOK RECIBIDO · tx=${transactionId} producto=${productId} ` +
        `offer=${offerCode ?? '-'} buyer=${buyerEmail ?? '-'} ` +
        `links_del_producto=${productLinks.length}`,
    );

    // Selección del link: 1) match exacto por offerCode; 2) si hay UN solo link
    // del producto, usarlo (producto de oferta única); 3) ambiguo (varios links,
    // sin match de oferta) → ERROR + UNASSIGNED, NO acreditar cantidad al azar.
    let creditLink = offerCode
      ? productLinks.find((l) => l.hotmartOfferCode === offerCode) ?? null
      : null;
    if (!creditLink) {
      if (productLinks.length === 1) {
        creditLink = productLinks[0];
      } else {
        this.logger.error(
          `[CREDITOS] ERROR: producto ${productId} tiene ${productLinks.length} links y la ` +
            `oferta '${offerCode ?? '(sin offer en payload)'}' no matchea ninguno. ` +
            `No se puede determinar la cantidad → registro UNASSIGNED. ` +
            `Asigná hotmartOfferCode a cada HotmartCreditLink.`,
        );
        await this.prisma.hotmartCreditPurchase
          .create({
            data: {
              transactionId,
              hotmartProductId: productId,
              creditLinkId: productLinks[0].id,
              credits: 0,
              buyerEmail: buyerEmail ?? '',
              status: 'UNASSIGNED',
              rawPayload: payload as any,
            },
          })
          .catch(() => null);
        // El dinero entró aunque no sepamos qué pack era: 14 de las 18 compras
        // del histórico son de una oferta sin link ("Descuento de
        // Implementación") y caen justo aquí. Sin esto, la contabilidad se
        // perdería el grueso de este producto.
        void this.registrarIngresoDePack({
          transactionId,
          payload,
          whiteLabelId: null,
          etiqueta: payload.data?.purchase?.offer?.description?.trim() || 'Servicios adicionales',
        });
        return 'credit_purchase_offer_ambiguous';
      }
    }
    this.logger.log(
      `[CREDITOS] PRODUCTO IDENTIFICADO · link="${creditLink.label}" ` +
        `créditos=${creditLink.credits} offerCode=${creditLink.hotmartOfferCode ?? '-'}`,
    );

    // Idempotency vía transactionId UNIQUE.
    const existing = await this.prisma.hotmartCreditPurchase.findUnique({
      where: { transactionId },
    });
    if (existing) {
      this.logger.log(
        `[CREDITOS] tx=${transactionId} ya procesada (status=${existing.status}) — skip duplicate`,
      );
      return 'credit_purchase_duplicate';
    }

    // ── Identificación de la MARCA (Modelo B — token en el checkout) ──
    // Precedencia:
    //   1) token del checkout: src=wl_<whiteLabelId> (o sck/external_code) →
    //      marca EXACTA, sin importar con qué correo se pagó. Es lo robusto
    //      cuando las 3 ofertas (1/10/20) son COMPARTIDAS entre marcas.
    //   2) relación directa del link (ofertas PROPIAS de una marca, Modelo A).
    //   3) correo del comprador = adminEmail de una marca (último recurso).
    //   4) sin match → UNASSIGNED (NUNCA acreditar a la marca equivocada).
    // Mismo arreglo que la atribución de afiliados: el token de marca viaja por
    // `sck` en el checkout, Hotmart no lo devuelve en `tracking`, y se prueba
    // cada candidato hasta que uno sea una marca que existe.
    let whiteLabelId: string | null = null;
    let resolvedBy: 'token' | 'link' | 'email' | 'none' = 'none';
    // El token que resolvió (o el último probado): los logs y el simulador lo
    // enseñan para poder reconstruir por qué una compra cayó donde cayó.
    let rawToken = '';

    for (const candidato of codigosDeOrigenDelPago(payload)) {
      rawToken = candidato;
      const tokenWlId = this.parseWlToken(candidato);
      if (!tokenWlId) continue;
      const wl = await this.prisma.whiteLabel.findUnique({
        where: { id: tokenWlId },
        select: { id: true },
      });
      if (wl) {
        whiteLabelId = wl.id;
        resolvedBy = 'token';
        break;
      }
      this.logger.warn(
        `[CREDITOS] token src="${candidato}" no matchea ninguna marca — pruebo el siguiente`,
      );
    }
    if (!whiteLabelId && creditLink.whiteLabelId) {
      whiteLabelId = creditLink.whiteLabelId;
      resolvedBy = 'link';
    }
    if (!whiteLabelId && buyerEmail) {
      const byEmail = await this.prisma.whiteLabel.findFirst({
        where: { adminEmail: { equals: buyerEmail, mode: 'insensitive' } },
        select: { id: true },
      });
      if (byEmail) {
        whiteLabelId = byEmail.id;
        resolvedBy = 'email';
      }
    }

    // Carga la marca resuelta + su flag ilimitado (descarta ids colgados).
    let creditsUnlimited = false;
    if (whiteLabelId) {
      const wl = await this.prisma.whiteLabel.findUnique({
        where: { id: whiteLabelId },
        select: { id: true, creditsUnlimited: true },
      });
      if (!wl) {
        whiteLabelId = null; // marca borrada → UNASSIGNED
        resolvedBy = 'none';
      } else {
        creditsUnlimited = wl.creditsUnlimited;
      }
    }

    // GUARD Modelo B: si la compra cayó a una marca ILIMITADA (típicamente
    // Clubify, dueña de las ofertas COMPARTIDAS) y NO fue por token, es casi
    // seguro una compra de OTRA marca que olvidó el token → UNASSIGNED, para no
    // absorberla en silencio. Una marca ilimitada nunca necesita comprar.
    if (whiteLabelId && creditsUnlimited && resolvedBy !== 'token') {
      this.logger.warn(
        `[CREDITOS] compra sin token cayó a marca ILIMITADA por '${resolvedBy}' → UNASSIGNED ` +
          `(evita absorber la compra de otra marca)`,
      );
      whiteLabelId = null;
      resolvedBy = 'none';
    }

    this.logger.log(
      `[CREDITOS] MARCA IDENTIFICADA por=${resolvedBy} · ` +
        `whiteLabelId=${whiteLabelId ?? 'NINGUNA (→ UNASSIGNED)'} unlimited=${creditsUnlimited} ` +
        `token='${rawToken || '-'}' buyer(informativo)=${buyerEmail ?? '-'}`,
    );

    // Modo simulación (dryRun): resolvimos marca + cantidad SIN escribir nada.
    // Sirve para verificar el ruteo por token desde el simulador sin tocar los
    // créditos reales ni la idempotencia.
    if (dryRun) {
      return (
        `DRYRUN · resolvedBy=${resolvedBy} · whiteLabelId=${whiteLabelId ?? 'UNASSIGNED'} · ` +
        `credits=${creditLink.credits} · unlimited=${creditsUnlimited} · token='${rawToken || '-'}'`
      );
    }

    if (!whiteLabelId) {
      // Sin match — guardamos UNASSIGNED para reasignación manual.
      await this.prisma.hotmartCreditPurchase.create({
        data: {
          transactionId,
          hotmartProductId: productId,
          creditLinkId: creditLink.id,
          credits: creditLink.credits,
          buyerEmail: buyerEmail ?? '',
          status: 'UNASSIGNED',
          rawPayload: payload as any,
        },
      });
      this.logger.warn(
        `[CREDITOS] ERROR: tx=${transactionId} sin marca — el link (product=${productId} ` +
          `offer=${offerCode ?? '-'}) no tiene whiteLabelId y no existe la marca Clubify. ` +
          `→ UNASSIGNED. Asigná la marca al link o la compra desde /superadmin/creditos.`,
      );
      // Sin marca, pero con dinero: el ingreso se registra sin atribuir. Cuenta
      // en el total de la plataforma y en ninguna marca — que es la verdad.
      void this.registrarIngresoDePack({
        transactionId,
        payload,
        pack: creditLink,
        whiteLabelId: null,
        etiqueta: creditLink.label,
      });
      return 'credit_purchase_unassigned';
    }

    // Match: registra la compra como ASSIGNED. Si la marca tiene
    // créditos ilimitados, NO incrementamos creditsAvailable ni creamos
    // CreditTransaction — la marca sigue sin caducar.
    if (creditsUnlimited) {
      await this.prisma.hotmartCreditPurchase.create({
        data: {
          transactionId,
          hotmartProductId: productId,
          creditLinkId: creditLink.id,
          credits: creditLink.credits,
          buyerEmail: buyerEmail ?? '',
          whiteLabelId,
          status: 'ASSIGNED',
          assignedAt: new Date(),
          rawPayload: payload as any,
        },
      });
      this.logger.log(
        `Hotmart credit purchase ${transactionId}: marca ${whiteLabelId} es ilimitada, compra registrada sin incrementar`,
      );
      // Ilimitada no quiere decir gratis: pagó igual y el ingreso es real.
      void this.registrarIngresoDePack({
        transactionId,
        payload,
        pack: creditLink,
        whiteLabelId,
        etiqueta: creditLink.label,
      });
      return 'credit_purchase_unlimited';
    }
    // CRÉDITOS ANTES (para log + trazabilidad).
    const beforeWl = await this.prisma.whiteLabel.findUnique({
      where: { id: whiteLabelId },
      select: { creditsAvailable: true },
    });
    this.logger.log(
      `[CREDITOS] CRÉDITOS A ACREDITAR=${creditLink.credits} · CRÉDITOS ANTES=${beforeWl?.creditsAvailable ?? '?'}`,
    );
    const [, updatedWl] = await this.prisma.$transaction([
      this.prisma.hotmartCreditPurchase.create({
        data: {
          transactionId,
          hotmartProductId: productId,
          creditLinkId: creditLink.id,
          credits: creditLink.credits,
          buyerEmail: buyerEmail ?? '',
          whiteLabelId,
          status: 'ASSIGNED',
          assignedAt: new Date(),
          rawPayload: payload as any,
        },
      }),
      this.prisma.whiteLabel.update({
        where: { id: whiteLabelId },
        data: { creditsAvailable: { increment: creditLink.credits } },
        select: { creditsAvailable: true },
      }),
      this.prisma.creditTransaction.create({
        data: {
          whiteLabelId,
          type: 'PURCHASE',
          amount: creditLink.credits,
          note: `Compra Hotmart · ${creditLink.label} · tx=${transactionId} · marca por=${resolvedBy}`,
        },
      }),
    ]);

    this.logger.log(
      `[CREDITOS] ✅ ACREDITADO · tx=${transactionId} · ${creditLink.credits} créditos → marca ${whiteLabelId} · ` +
        `CRÉDITOS DESPUÉS=${updatedWl.creditsAvailable}`,
    );
    void this.registrarIngresoDePack({
      transactionId,
      payload,
      pack: creditLink,
      whiteLabelId,
      etiqueta: creditLink.label,
    });
    // SMS a la marca: créditos acreditados (+ reset de dedups de avisos).
    const fresh = { creditsAvailable: updatedWl.creditsAvailable };
    await this.wlNotifications
      .onCreditsPurchased(whiteLabelId, creditLink.credits, fresh?.creditsAvailable ?? creditLink.credits)
      .catch(() => null);
    return 'credit_purchase_assigned';
  }

  /**
   * Master Admin (2026-06-14): refund/chargeback de pack de créditos.
   * Si el transactionId del payload matchea una HotmartCreditPurchase
   * previamente registrada, revertimos los créditos a la marca y marcamos
   * la compra como REFUNDED.
   *
   * Devuelve string con la acción, o null si:
   *  - La transacción no corresponde a un pack de créditos
   *  - La compra ya estaba REFUNDED (idempotency)
   */
  /**
   * Compra/baja de una membresía de cuponera por Hotmart (spec §24-25).
   * Devuelve null si el producto NO está mapeado a ningún plan — o sea, si esto
   * es una compra normal de la plataforma y tiene que seguir su curso.
   */
  private async tryHandleCuponeraMembership(
    payload: HotmartWebhookPayload,
  ): Promise<string | null> {
    const svc = this.cuponeraBilling();
    if (!svc) return null;

    const event = payload.event;
    if (!event) return null;

    const productId = payload.data?.product?.id;
    const offerCode = payload.data?.purchase?.offer?.code;
    const buyerEmail = correoDelComprador(payload) ?? null;
    const subscriberCode = codigoDeSuscriptor(payload) ?? null;
    const transaction = payload.data?.purchase?.transaction ?? null;

    const ALTA = event === 'PURCHASE_APPROVED' || event === 'PURCHASE_COMPLETE';
    const BAJA =
      event === 'PURCHASE_REFUNDED' ||
      event === 'PURCHASE_CHARGEBACK' ||
      event === 'SUBSCRIPTION_CANCELLATION';
    const FALLIDO = event === 'PURCHASE_DELAYED' || event === 'PURCHASE_PROTEST';
    if (!ALTA && !BAJA && !FALLIDO) return null;

    // En baja/fallido el payload no siempre trae producto; se resuelve por la
    // referencia de suscripción. Si no hay membresía con esa referencia, esto no
    // era una cuponera y devolvemos null para no comernos el evento.
    if (!ALTA) {
      const ref = subscriberCode ?? transaction;
      const membership = ref
        ? await this.prisma.livingMembership.findFirst({
            where: { provider: 'HOTMART', OR: [{ providerRef: ref }] },
            select: { id: true },
          })
        : null;
      if (!membership) return null;
      return FALLIDO
        ? svc.paymentFailed({
            provider: 'HOTMART',
            ref,
            email: buyerEmail,
            reason: event,
          })
        : svc.deactivate({
            provider: 'HOTMART',
            ref,
            email: buyerEmail,
            reason: event,
          });
    }

    const match = await svc.matchHotmartPlan(
      productId === undefined || productId === null ? null : String(productId),
      offerCode,
    );
    if (!match) return null;
    if (match === 'ambiguous') return 'cuponera_membership_offer_ambiguous';

    if (!buyerEmail) {
      this.logger.error(
        `[CUPONERA-PAGOS] compra Hotmart sin email de comprador (tx=${transaction ?? '-'}). ` +
          `No hay a quién dar de alta.`,
      );
      return 'cuponera_membership_no_email';
    }

    // Una renovación reusa el mismo subscriberCode: si ya hay membresía con esa
    // referencia, se corre el vencimiento en vez de dar de alta de nuevo.
    if (subscriberCode) {
      const yaEs = await this.prisma.livingMembership.findFirst({
        where: { providerRef: subscriberCode },
        select: { id: true },
      });
      if (yaEs) {
        return svc.renew({
          provider: 'HOTMART',
          ref: subscriberCode,
          email: buyerEmail,
          until: nextChargeFromPayload(payload),
          transactionRef: transaction,
          amountCents: null,
          currency: match.plan.currency,
        });
      }
    }

    return svc.activate({
      match,
      provider: 'HOTMART',
      transactionRef: transaction ?? `hotmart:${subscriberCode ?? buyerEmail}`,
      subscriptionRef: subscriberCode,
      email: buyerEmail,
      fullName: payload.data?.buyer?.name ?? null,
      phone: hotmartBuyerPhone(payload),
      expiresAt: nextChargeFromPayload(payload),
      raw: { event, transaction, subscriberCode },
    });
  }

  async tryHandleCreditRefund(payload: HotmartWebhookPayload): Promise<string | null> {
    const transactionId = payload.data?.purchase?.transaction;
    if (!transactionId) return null;

    const purchase = await this.prisma.hotmartCreditPurchase.findUnique({
      where: { transactionId },
      include: { whiteLabel: { select: { creditsUnlimited: true, name: true } } },
    });
    if (!purchase) return null; // no es un pack de créditos
    if (purchase.status === 'REFUNDED') {
      this.logger.log(
        `Hotmart credit refund ${transactionId} ya procesado — skip duplicate`,
      );
      return 'credit_refund_duplicate';
    }

    // Si nunca llegó a estar ASSIGNED (UNASSIGNED legacy o que nunca se
    // matcheó), solo marcamos como REFUNDED sin reversar nada.
    if (purchase.status !== 'ASSIGNED' || !purchase.whiteLabelId) {
      await this.prisma.hotmartCreditPurchase.update({
        where: { id: purchase.id },
        data: { status: 'REFUNDED' },
      });
      this.logger.log(
        `Hotmart credit refund ${transactionId}: compra estaba ${purchase.status}, sin reversar créditos`,
      );
      return 'credit_refund_no_op';
    }

    // Marcas ilimitadas: solo marcamos REFUNDED. No hubo incremento original.
    if (purchase.whiteLabel?.creditsUnlimited) {
      await this.prisma.hotmartCreditPurchase.update({
        where: { id: purchase.id },
        data: { status: 'REFUNDED' },
      });
      this.logger.log(
        `Hotmart credit refund ${transactionId}: marca ${purchase.whiteLabel.name} es ilimitada, solo marcamos REFUNDED`,
      );
      return 'credit_refund_unlimited';
    }

    // Reverso real: decremento creditsAvailable + creditsUsed -= credits + CreditTransaction REFUND.
    await this.prisma.$transaction([
      this.prisma.hotmartCreditPurchase.update({
        where: { id: purchase.id },
        data: { status: 'REFUNDED' },
      }),
      this.prisma.whiteLabel.update({
        where: { id: purchase.whiteLabelId },
        data: {
          creditsAvailable: { decrement: purchase.credits },
        },
      }),
      this.prisma.creditTransaction.create({
        data: {
          whiteLabelId: purchase.whiteLabelId,
          type: 'REFUND',
          amount: -purchase.credits,
          note: `Refund/chargeback Hotmart · tx=${transactionId}`,
        },
      }),
    ]);

    this.logger.log(
      `Hotmart credit refund ${transactionId}: -${purchase.credits} créditos a marca ${purchase.whiteLabelId}`,
    );
    return 'credit_refund_processed';
  }

  /** Switch principal — extraído para que handleEvent pueda
   *  wrappear con el markEventProcessed. */
  /**
   * Un cobro fallido de un negocio: lo pone en mora y avisa al dueño UNA vez por
   * episodio (ver `avisos-de-fallo.ts`).
   *
   * Vive aparte porque la ruta de GRUPO lo reutiliza para cada negocio del
   * grupo. Hasta el 2026-09-17 esa ruta solo marcaba el grupo como PAST_DUE: ni
   * SMS ni correo a nadie, y sus negocios se suspendían al día 6 sin haber
   * sabido nunca que el cobro falló (Grupo Aldehir, cobro del 17-09).
   */
  private async registrarFalloDeCobro(
    tenant: {
      id: string;
      brandName: string;
      failedPaymentCount: number | null;
      firstFailedAt: Date | null;
    },
    event: 'PURCHASE_DELAYED' | 'PURCHASE_PROTEST',
    opts: { avisarEquipo: boolean; avisarCadena: boolean },
  ): Promise<{ episodioNuevo: boolean; avisado: boolean }> {
    // No tocamos `status` (el enum solo tiene ACTIVE/TRIAL/SUSPENDED).
    // El derivado PAST_DUE lo calcula billing.service.getStatus()
    // basándose en failedPaymentCount > 0.
    const now = new Date();
    const episodioNuevo = abreEpisodio(tenant);
    const episodio = inicioDelEpisodio(tenant, now);
    await this.prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        failedPaymentCount: { increment: 1 },
        lastPaymentAttemptAt: now,
        // Ancla INMUTABLE de la gracia dentro del episodio. Antes el reloj se
        // anclaba en lastPaymentAttemptAt, que esta misma línea pisa a `now` en
        // CADA reintento de Hotmart → la mora volvía a 0 días y nunca llegaba al
        // día 6. Y un `firstFailedAt` que sobrevivió a un pago NO se hereda: con
        // él, la gracia se contaría desde un fallo ya resuelto.
        firstFailedAt: episodio,
      },
    });
    await this.billing
      .auditLifecycle('subscription.payment_failed', tenant.id, { gateway: 'HOTMART', event })
      .catch(() => null);
    // Alerta interna al equipo SOLO al abrir el episodio, no en cada reintento.
    if (episodioNuevo && opts.avisarEquipo) {
      await this.billing
        .notifyBillingTeam('renovacion_fallida', tenant.brandName)
        .catch(() => null);
    }

    const reclamo = await this.prisma.tenant.updateMany({
      where: condicionDelAvisoDeFallo(tenant.id, episodio),
      data: { paymentFailureNoticeSentAt: now },
    });
    if (reclamo.count === 0) {
      this.logger.log(
        `Cobro fallido de ${tenant.brandName}: ya se avisó en este episodio o la cuenta está pausada — no se repite el aviso.`,
      );
      return { episodioNuevo, avisado: false };
    }

    // SMS aviso de falla (best-effort). Si es PROTEST y la marca activó
    // "Pago en disputa" (admin_protest), se envía ese texto en su lugar.
    const sentProtest =
      event === 'PURCHASE_PROTEST'
        ? await this.maybeSendAdminNotice(tenant, 'admin_protest')
        : false;
    if (!sentProtest) {
      this.smsTemplates
        .render('payment_failed', { brandName: tenant.brandName }, tenant.id)
        .then((msg) => this.notifyOwner(tenant.id, tenant.brandName, msg))
        .catch(() => null);
    }
    // Correo del evento. Una disputa NO es un cobro fallido: el dinero se
    // cobró y el banco lo está discutiendo, así que va su propio texto.
    this.brandEmail
      .sendTemplate({
        templateId:
          event === 'PURCHASE_PROTEST' ? 'email_dispute' : 'email_payment_failed',
        tenantId: tenant.id,
      })
      .catch(() => null);
    // Aviso a la cadena de atribución (embajador → influencer → admin)
    // si el dueño activó las notificaciones de pago fallido.
    if (opts.avisarCadena) {
      this.notifyReferralChain(tenant.id, tenant.brandName, 'PAYMENT_FAILED').catch(
        () => null,
      );
    }
    return { episodioNuevo, avisado: true };
  }

  /**
   * Avisos de un cobro de GRUPO. `BusinessGroupsService` cambia los estados pero
   * no manda nada: no tiene plantillas, ni SMS, ni correo.
   *
   * - Fallo: cada negocio queda en mora y su dueño recibe su aviso, igual que un
   *   negocio suelto. Cada negocio del grupo tiene su propio administrador y a
   *   cada uno le toca enterarse. Al equipo, UN aviso por el grupo, no uno por
   *   negocio.
   * - Aprobado: cada dueño recibe «pago recibido» (o «cuenta reactivada» si
   *   estaba pausado), y el equipo un «pago procesado». Solo en
   *   `PURCHASE_APPROVED`: `PURCHASE_COMPLETE` es Hotmart cerrando la garantía
   *   de ese mismo pago, no un pago nuevo. Y solo si el período avanzó (o había
   *   alguien pausado), que es lo que distingue un cobro nuevo de un reenvío.
   */
  private async avisosDelCobroDeGrupo(
    event: string,
    action: string,
    grupo: GrupoDelEvento | null,
  ) {
    if (!grupo) return;

    if (
      action.startsWith('group_past_due:') &&
      (event === 'PURCHASE_DELAYED' || event === 'PURCHASE_PROTEST')
    ) {
      let abreEpisodioEnAlguno = false;
      for (const negocio of grupo.negocios) {
        if (negocio.status === 'SUSPENDED') continue;
        const r = await this.registrarFalloDeCobro(negocio, event, {
          avisarEquipo: false,
          avisarCadena: false,
        }).catch((e) => {
          this.logger.error(
            `fallo de grupo ${grupo.name} → ${negocio.brandName}: ${(e as Error)?.message}`,
          );
          return null;
        });
        if (r?.episodioNuevo) abreEpisodioEnAlguno = true;
      }
      if (abreEpisodioEnAlguno) {
        await this.billing
          .notifyBillingTeam('renovacion_fallida', etiquetaDelGrupo(grupo))
          .catch(() => null);
      }
      return;
    }

    if (action.startsWith('group_activated:') && event === 'PURCHASE_APPROVED') {
      const despues = await this.prisma.businessGroup.findUnique({
        where: { id: grupo.id },
        select: { currentPeriodEnd: true },
      });
      const nextCharge = despues?.currentPeriodEnd ?? null;
      const avanzo =
        !grupo.currentPeriodEnd ||
        !nextCharge ||
        nextCharge.getTime() !== grupo.currentPeriodEnd.getTime();
      const algunoPausado = grupo.negocios.some((n) => n.status === 'SUSPENDED');
      // Un pago de recuperación puede llegar sin `date_next_charge` y dejar la
      // misma fecha: sin esto la mora quedaba limpia y nadie se enteraba. Un
      // reenvío posterior ya no entra, porque `applyStatus` puso el contador a 0.
      const algunoEnMora = grupo.negocios.some((n) => (n.failedPaymentCount ?? 0) > 0);
      if (!avanzo && !algunoPausado && !algunoEnMora) {
        this.logger.log(
          `Cobro de grupo ${grupo.name}: el período no cambió — reenvío del mismo pago, sin avisos.`,
        );
        return;
      }
      const nextChargeInfo = nextCharge ? ` Próximo cobro: ${fmtSmsDate(nextCharge)}.` : '';
      for (const negocio of grupo.negocios) {
        const estabaPausado = negocio.status === 'SUSPENDED';
        this.smsTemplates
          .render(
            estabaPausado ? 'account_reactivated' : 'payment_confirmed',
            { brandName: negocio.brandName, nextChargeInfo },
            negocio.id,
          )
          .then((msg) => this.notifyOwner(negocio.id, negocio.brandName, msg))
          .catch(() => null);
        this.brandEmail
          .sendTemplate({
            templateId: estabaPausado
              ? 'email_account_reactivated'
              : 'email_payment_confirmed',
            tenantId: negocio.id,
            vars: { nextChargeDate: nextCharge ? fmtEmailDate(nextCharge) : '' },
          })
          .catch(() => null);
      }
      await this.billing
        .notifyBillingTeam('pago_procesado', etiquetaDelGrupo(grupo), {
          amountUsd: grupo.priceUsd,
          renewal: true,
        })
        .catch(() => null);
    }
  }

  private async runEventLogic(
    event: HotmartEventType,
    tenant: Awaited<ReturnType<typeof this.findTenant>>,
    payload: HotmartWebhookPayload,
  ) {
    if (!tenant) return { ok: true, action: 'tenant_not_found' as const };
    // Un negocio que pasó a pagar POR FUERA (Motilart, 2026-11-07) puede seguir
    // teniendo viva la suscripción vieja en Hotmart, y el negocio se sigue
    // encontrando por el código o por el correo del comprador. Hotmart reintenta
    // el cobro, avisa del atraso y acaba cancelando: sin esto, cada uno de esos
    // avisos le marcaba mora, le ponía `canceledAt` (que corta los recordatorios)
    // o lo suspendía, aunque ya hubiera pagado por Nequi o transferencia. Los
    // reembolsos y contracargos SÍ siguen actuando: ahí el dinero volvió.
    if (
      event === 'PURCHASE_DELAYED' ||
      event === 'PURCHASE_PROTEST' ||
      event === 'PURCHASE_BILLET_PRINTED' ||
      event === 'SUBSCRIPTION_CANCELLATION'
    ) {
      if (tenant.manualPayment) {
        this.logger.log(
          `Hotmart ${event} ignorado para ${tenant.brandName} (${tenant.id}): el negocio paga por fuera.`,
        );
        return { ok: true, action: 'ignorado_paga_por_fuera' as const };
      }
    }
    // Lo mismo sin la marca: un negocio con un PAGO MANUAL cuyo ciclo cubre hoy
    // ya pagó este período por transferencia, aunque siga con la suscripción de
    // Hotmart viva (la burguesía, dic-2026: pagó por transferencia el 27-nov y
    // Hotmart siguió cobrando). Sin esto, el atraso de Hotmart le sumaba mora y
    // le mandaba «tu pago falló», y al día 6 la cuenta se suspendía con el mes
    // pagado. Solo el pago MANUAL cuenta: un cobro de Hotmart anterior que
    // todavía cubra hoy no prueba nada sobre el que está fallando ahora. Cuando
    // ese ciclo manual termine, el siguiente atraso vuelve a contar normal.
    if (event === 'PURCHASE_DELAYED') {
      const vigente = await this.billing
        .pagoVigente(tenant.id, { soloManual: true })
        .catch(() => null);
      if (vigente) {
        this.logger.log(
          `Hotmart ${event} ignorado para ${tenant.brandName} (${tenant.id}): tiene un pago manual vigente hasta ${vigente.hasta.toISOString()}.`,
        );
        await this.billing
          .auditLifecycle('subscription.payment_failed_ignored', tenant.id, {
            gateway: 'HOTMART',
            event,
            motivo: 'pago_manual_vigente',
            pagoManualId: vigente.id,
            hasta: vigente.hasta.toISOString(),
          })
          .catch(() => null);
        return { ok: true, action: 'ignorado_pago_manual_vigente' as const };
      }
    }
    switch (event) {
      case 'PURCHASE_APPROVED':
      case 'PURCHASE_COMPLETE':
        return this.activatePurchase(tenant, payload);

      case 'PURCHASE_BILLET_PRINTED': {
        // HOTFIX 2026-06-05 (bug Q): imprimir un boleto bancario (BR) NO
        // es un fallo de pago — es modo de pago pendiente. Antes caía
        // junto con DELAYED/PROTEST y disparaba failedPaymentCount + SMS
        // "tu pago falló" al cliente que en realidad sí va a pagar.
        // Ahora solo registra el intento sin marcar PAST_DUE.
        await this.prisma.tenant.update({
          where: { id: tenant.id },
          data: { lastPaymentAttemptAt: new Date() },
        });
        return { ok: true, action: 'billet_printed' };
      }

      case 'PURCHASE_DELAYED': {
        await this.registrarFalloDeCobro(tenant, event, {
          avisarEquipo: true,
          avisarCadena: true,
        });
        return { ok: true, action: 'past_due' };
      }

      case 'PURCHASE_REFUNDED':
      case 'PURCHASE_CHARGEBACK':
      case 'PURCHASE_PROTEST': {
        // DEVOLUCIÓN: el dinero volvió (reembolso), lo retiró el banco
        // (contracargo) o el cliente lo está disputando (disputa). Para
        // Clubify las tres tienen el mismo tratamiento (Javier, 2026-11-23):
        // el cobro deja de contar, sus comisiones se revierten y, si es el
        // cobro del período actual, el negocio queda CANCELADO —no suspendido
        // por mora— y desconectado en el acto.
        //
        // La disputa iba antes por el camino del «cobro fallido»: le mandaba al
        // cliente «tu pago falló», lo dejaba activo y no tocaba ni el ingreso
        // ni las comisiones. Protein Station, 2026-11-23: canceló el 21, abrió
        // la disputa del trimestre el 23, siguió usando el sistema, y la
        // comisión de ese cobro se pagó el mismo día.
        const transactionId = payload.data?.purchase?.transaction;
        const tipo =
          event === 'PURCHASE_CHARGEBACK' ? 'CONTRACARGO' : event === 'PURCHASE_PROTEST' ? 'DISPUTA' : 'REEMBOLSO';
        // ¿Es el cobro del período en curso? `hotmartTransactionId` es el
        // último que se aplicó al negocio. Devolver un cobro VIEJO (de un
        // ciclo ya consumido) no le quita el período que pagó después.
        const pedidoComoActual =
          !transactionId || !tenant.hotmartTransactionId || transactionId === tenant.hotmartTransactionId;
        const r = transactionId
          ? await this.billing
              .aplicarDevolucion({
                tenantId: tenant.id,
                tx: transactionId,
                tipo,
                gateway: 'HOTMART',
                fechaDelCobro: fechaDelCobroDeHotmart(payload.data?.purchase?.approved_date),
                esDelPeriodoActual: pedidoComoActual,
              })
              .catch((e) => {
                this.logger.error(`Devolución ${transactionId} de ${tenant.brandName} falló: ${(e as Error).message}`);
                return null;
              })
          : null;
        // La decisión final es la de `aplicarDevolucion`: si otro pago sustituyó
        // a este cobro (Drive Pizza: reembolsado y pagado de nuevo a mano), el
        // período sigue pagado. Sin esto, el negocio no se cancelaba pero sí se
        // le marcaba el referido como perdido y le llegaba el correo de cierre.
        //
        // Lo mismo con un PAGO VIGENTE (la burguesía, 2026-12-12: mes pagado
        // por transferencia y dos cobros de Hotmart reembolsados): el negocio
        // sigue activo, sin referido perdido y sin avisarle nada al cliente.
        // Al equipo sí le llega, como informativo.
        const pagoVigente = transactionId
          ? (r?.pagoVigente ?? null)
          : await this.billing.pagoVigente(tenant.id).catch(() => null);
        const esDelPeriodoActual = !pagoVigente && (r?.esDelPeriodoActual ?? pedidoComoActual);
        if (!transactionId && !pagoVigente) {
          // Sin transacción no hay qué revertir, pero el negocio sí perdió el
          // servicio: se cancela igual.
          await this.billing
            .registrarCancelacion(tenant.id, { origen: tipo, motivo: 'aviso de Hotmart sin transacción', desconectar: 'ya' })
            .catch(() => null);
        }
        const desconectado = !!r?.cancelacion?.desconectadoAhora || tenant.status === 'SUSPENDED';
        if (pagoVigente) {
          await this.billing
            .auditLifecycle('subscription.refund_with_active_payment', tenant.id, {
              gateway: 'HOTMART',
              reason: event,
              tx: transactionId ?? null,
              pagoVigente: pagoVigente.externalTxId,
              cubreHasta: pagoVigente.hasta.toISOString(),
            })
            .catch(() => null);
          await this.billing
            .notifyBillingTeam('sigue_activo', tenant.brandName, {
              detalle: `${tipo === 'CONTRACARGO' ? 'contracargo' : tipo === 'DISPUTA' ? 'disputa' : 'reembolso'} del cobro ${transactionId ?? '(sin transacción)'} de Hotmart; sus comisiones se revirtieron`,
              hasta: pagoVigente.hasta,
            })
            .catch(() => null);
          return { ok: true, action: 'refund_with_active_payment' as const };
        }
        await this.billing
          .auditLifecycle(
            esDelPeriodoActual ? 'subscription.suspended' : 'subscription.refund_of_old_charge',
            tenant.id,
            { gateway: 'HOTMART', reason: event, tx: transactionId ?? null },
          )
          .catch(() => null);
        // Aviso al EQUIPO (los 3 números).
        await this.billing
          .notifyBillingTeam(
            'cancelado',
            esDelPeriodoActual
              ? tenant.brandName
              : `${tenant.brandName} (cobro ANTERIOR ${transactionId}; el negocio sigue activo, solo se revirtió el dinero)`,
            {
              motivo: tipo === 'CONTRACARGO' ? 'contracargo' : tipo === 'DISPUTA' ? 'disputa' : 'reembolso',
              desconectado,
              hasta: null,
            },
          )
          .catch(() => null);
        if (esDelPeriodoActual) {
          // CHURNED frena nuevas comisiones recurrentes. Las de ESTE pago ya
          // las revirtió `aplicarDevolucion`, por transacción.
          await this.churnReferral({ tenantId: tenant.id }).catch((e) =>
            this.logger.warn(`churnReferral falló: ${(e as Error).message}`),
          );
          this.notifyReferralChain(tenant.id, tenant.brandName, 'CHURNED').catch(() => null);
          // Correo del cierre. El SMS ya salió dentro de `registrarCancelacion`
          // (plantilla «verifica la cancelación en la pasarela» de su caso):
          // por eso ya no se manda aquí `admin_refunded`/`admin_chargeback`,
          // que serían dos SMS por la misma noticia.
          this.brandEmail
            .sendTemplate({
              templateId:
                tipo === 'REEMBOLSO' ? 'email_refunded' : tipo === 'CONTRACARGO' ? 'email_chargeback' : 'email_dispute',
              tenantId: tenant.id,
            })
            .catch(() => null);
        }
        return { ok: true, action: esDelPeriodoActual ? ('suspended' as const) : ('refund_of_old_charge' as const) };
      }

      case 'SUBSCRIPTION_CANCELLATION': {
        // El cliente canceló EN Hotmart (o lo hicimos nosotros por la API al
        // cancelar desde el panel). Una cancelación no corta el servicio: el
        // negocio sigue hasta el fin del período que ya pagó y el cron lo
        // desconecta entonces (Javier, 2026-09-10). Si no le queda ningún día
        // pagado —el último cobro falló o el período venció— desconecta ya
        // (`desconectaAlCancelar`, VALMONT BARBERIA, 15-09-2026).
        //
        // Con un PAGO MANUAL vigente la suscripción de Hotmart no es la que
        // paga: es el mismo caso que `manualPayment` (filtro de arriba), solo
        // que nadie marcó la casilla. La burguesía (2026-12-12): Clubify canceló
        // sus suscripciones de Hotmart tras reembolsarlas, con el mes pagado
        // por transferencia; sin esto quedaba CANCELADA, desconectada (por el
        // cobro fallido de la 2.ª suscripción) y avisada de un cierre que no
        // era. Solo el pago MANUAL: un cobro de Hotmart vigente es de esta misma
        // suscripción, y cancelarla sí es una baja (respeta lo pagado).
        const manualVigente = await this.billing.pagoVigente(tenant.id, { soloManual: true }).catch(() => null);
        if (manualVigente) {
          await this.billing
            .auditLifecycle('subscription.canceled_with_active_manual_payment', tenant.id, {
              gateway: 'HOTMART',
              reason: event,
              pagoManual: manualVigente.id,
              cubreHasta: manualVigente.hasta.toISOString(),
            })
            .catch(() => null);
          await this.billing
            .notifyBillingTeam('sigue_activo', tenant.brandName, {
              detalle: 'Hotmart avisó la cancelación de la suscripción',
              hasta: manualVigente.hasta,
            })
            .catch(() => null);
          return { ok: true, action: 'ignorado_pago_manual_vigente' as const };
        }
        const c = await this.billing.registrarCancelacion(tenant.id, {
          origen: 'CLIENTE_PASARELA',
          motivo: 'Hotmart avisó la cancelación de la suscripción',
          desconectar: 'segun_lo_pagado',
        });
        const desconectarYa = c.desconectadoAhora;
        await this.billing
          .auditLifecycle(
            desconectarYa ? 'subscription.suspended' : 'subscription.canceled',
            tenant.id,
            { gateway: 'HOTMART', reason: event },
          )
          .catch(() => null);
        // Aviso al EQUIPO (los 3 números). Hasta el 15-09-2026 una cancelación
        // no le avisaba a nadie de dentro: había que verla en el correo de
        // Hotmart. Dice si ya se desconectó o hasta cuándo sigue.
        await this.billing
          .notifyBillingTeam('cancelado', tenant.brandName, {
            motivo: 'cancelacion',
            desconectado: desconectarYa || tenant.status === 'SUSPENDED',
            // Solo un negocio activo «sigue hasta» una fecha: el cron de
            // cancelados no toca los que están en prueba.
            hasta: tenant.status === 'ACTIVE' ? (tenant.currentPeriodEnd ?? null) : null,
          })
          .catch(() => null);
        await this.churnReferral({ tenantId: tenant.id }).catch((e) =>
          this.logger.warn(`churnReferral falló: ${(e as Error).message}`),
        );
        this.notifyReferralChain(tenant.id, tenant.brandName, 'CHURNED').catch(
          () => null,
        );
        // Aviso admin al dueño si la marca lo activó (OFF por defecto).
        this.maybeSendAdminNotice(tenant, 'admin_cancellation').catch(() => null);
        // Correo del cierre del ciclo, ON por defecto.
        this.brandEmail
          .sendTemplate({ templateId: 'email_cancellation', tenantId: tenant.id })
          .catch(() => null);
        return { ok: true, action: 'suspended' };
      }

      case 'UPDATE_SUBSCRIPTION_CHARGE_DATE': {
        const next = nextChargeFromPayload(payload);
        if (next) {
          await this.prisma.tenant.update({
            where: { id: tenant.id },
            data: { currentPeriodEnd: next },
          });
        }
        // Stage 4: aviso "Mover próximo cobro" si la marca lo activó.
        this.maybeSendAdminNotice(tenant, 'admin_charge_date_moved').catch(
          () => null,
        );
        // Solo si de verdad hay fecha nueva. Sin ella el correo diría "tu
        // nueva fecha es el <la vieja>" — o dejaría el hueco a la vista.
        if (next) {
          this.brandEmail
            .sendTemplate({
              templateId: 'email_charge_date_moved',
              tenantId: tenant.id,
              vars: { nextChargeDate: fmtEmailDate(next) },
            })
            .catch(() => null);
        }
        return { ok: true, action: 'updated_next_charge' };
      }

      case 'SWITCH_PLAN': {
        const planName = payload.data?.subscription?.plan?.name;
        if (planName) {
          const plan = await this.prisma.plan.findFirst({
            where: { name: { equals: planName, mode: 'insensitive' } },
          });
          if (plan) {
            await this.prisma.tenant.update({
              where: { id: tenant.id },
              data: { planId: plan.id },
            });
          }
        }
        return { ok: true, action: 'plan_switched' };
      }

      default:
        return { ok: true, action: 'unhandled' };
    }
  }

  /**
   * Activa un tenant tras un pago aprobado (PURCHASE_APPROVED/COMPLETE):
   * pone status=ACTIVE, fija el próximo cobro, genera la comisión del
   * referido y dispara el fan-out comercial. Es el corazón del webhook
   * extraído a método propio para poder re-usarlo desde /auth/signup
   * cuando el cliente pagó ANTES de crear la cuenta (PendingHotmartPayment).
   */
  private async activatePurchase(
    tenant: {
      id: string;
      brandName: string;
      status?: string;
      hotmartSubscriberCode: string | null;
      hotmartTransactionId: string | null;
      currentPeriodEnd?: Date | null;
    },
    payload: HotmartWebhookPayload,
  ) {
    const wasSuspended = tenant.status === 'SUSPENDED';
    // La alerta "🎉 Nueva compra Clubify" (equipo de onboarding) va SOLO en la
    // PRIMERA compra Hotmart del tenant. Señal robusta: no tenía transacción
    // Hotmart previa (hotmartTransactionId null). Un re-envío/reintento de
    // Hotmart o una renovación ya traen el tx seteado → se omite.
    //
    // FIX 2026-07-06: antes usábamos status==='ACTIVE' como "renovación", pero
    // los negocios que se crean ACTIVE (activación por créditos) ANTES de su
    // primer cobro quedaban marcados como renovación y la alerta de la venta
    // nueva NO se enviaba. hotmartTransactionId sí distingue bien.
    //
    // FIX 2026-09-15: una recurrencia 2+ nunca es primera compra, tenga o no
    // transacción guardada. Ver `esPrimeraCompraHotmart` (Essentrix).
    const isFirstHotmartPurchase = esPrimeraCompraHotmart(payload, tenant);
    // Prueba gratis (precio 0): activa el negocio, pero no es venta. Sin
    // ingreso, sin comisión y sin «pago confirmado». Ver prueba-gratis-hotmart.ts.
    const esPrueba = esPruebaGratisHotmart(payload);
    const subscriberCode = codigoDeSuscriptor(payload);
    const transactionId = payload.data?.purchase?.transaction;
    // FIX PDF123 (cobro duplicado): Hotmart dispara PURCHASE_APPROVED y — días
    // después, al cerrar la ventana de garantía — PURCHASE_COMPLETE para la MISMA
    // transacción. Ambos entran acá con eventIds distintos (pasan el claimEvent) y
    // mandaban "Pago recibido" DOS veces. Si esta transacción ya es la que el
    // tenant tiene guardada, es un re-aviso del mismo pago: reactivamos igual
    // (idempotente) pero NO reenviamos el SMS. Una renovación real trae otro
    // transaction → sí notifica. Ojo: la guardada es la del ÚLTIMO cobro; con
    // dos cobros seguidos el COMPLETE del primero no coincide, por eso
    // `esCobroYaVisto` también mira si la transacción ya está en Contabilidad.
    const alreadyConfirmedTx = await esCobroYaVisto(
      this.prisma,
      transactionId,
      tenant.hotmartTransactionId,
    );
    // Hotmart confirma un cobro que estaba EN DISPUTA → la disputa se cerró a
    // favor: el ingreso vuelve a contar. La reactivación del negocio la hace el
    // update de abajo, igual que con cualquier pago. Ver disputa-ganada.ts.
    const disputaGanada = await cerrarDisputaAFavor(
      this.prisma as unknown as PrismaParaDisputa,
      transactionId,
      esPrueba,
    ).catch((e) => {
      this.logger.warn(`cerrarDisputaAFavor tx=${transactionId}: ${(e as Error).message}`);
      return false;
    });
    // E (2026-06-12): Hotmart es la fuente oficial de fechas. Si
    // date_next_charge NO viene en una RENOVACIÓN, NO inventamos +30
    // días — preservamos currentPeriodEnd existente. Antes el +30 local
    // pisaba renovaciones legítimas con fechas incorrectas.
    //
    // FIX 2026-06-12 (primer pago): si es PRIMER pago (no hay
    // currentPeriodEnd existente) y Hotmart tampoco lo envía, sí
    // hacemos fallback a +30 días — sino el tenant queda sin fecha de
    // próximo cobro PERMANENTEMENTE y el cron de billing nunca le manda
    // recordatorios. El usuario puede ajustar a mano después.
    // Periodicidad del plan — necesaria para calcular el próximo cobro real
    // (bug #1) y para validar el monto USD (bug #10).
    const planForBase = await this.prisma.tenant.findUnique({
      where: { id: tenant.id },
      select: { planPeriodicity: true, purchasedAt: true, subscriptionPriceUsd: true },
    });
    // FIX 2026-08-18 (caso El Arrayán express): la periodicidad la escribía SOLO
    // el form de /activar (dto.planPeriodicity). Si el comprador no entraba por
    // el link de recuperación con ?email=, quedaba null y TODO el sistema lo
    // leía como MENSUAL: próximo cobro a +1 mes sobre un plan trimestral (y la
    // suspensión automática 3 días después de esa fecha falsa, con el cliente
    // al día), comisión sobre el canónico mensual, y MRR sub-contado.
    // Hotmart manda el plan REAL en subscription.plan.name ("Plan Trimestral
    // 150 USD") → fuente autoritativa. Solo lo escribimos cuando falta: un
    // valor ya cargado (o corregido a mano por un admin) NO se pisa.
    const codigoDeOferta = payload.data?.purchase?.offer?.code;
    const periodoDelPago =
      parsePlanPeriodLabel(payload.data?.subscription?.plan?.name) ??
      (await this.periodicidadPorOferta(codigoDeOferta));
    // Cambio de plan con suscripción nueva (El Tiros, la burguesía): el plan
    // del pago manda sobre el que había. Ver cambio-de-plan-hotmart.ts.
    const precioPactadoDelPago = await this.precioPactadoPorOferta(codigoDeOferta);
    const cambioDePlan = esCambioDePlanHotmart({
      codigoNuevo: subscriberCode,
      codigoAnterior: tenant.hotmartSubscriberCode,
      recurrencia: (payload.data?.purchase as { recurrence_number?: unknown } | undefined)?.recurrence_number,
      periodicidadActual: planForBase?.planPeriodicity ?? null,
      periodicidadDelPago: periodoDelPago,
      precioActual: planForBase?.subscriptionPriceUsd != null ? Number(planForBase.subscriptionPriceUsd) : null,
      precioDeLaOferta: precioPactadoDelPago,
      periodicidadDelNombreDelPlan: !!parsePlanPeriodLabel(payload.data?.subscription?.plan?.name),
    });
    let effectivePeriod = planForBase?.planPeriodicity ?? null;
    const periodFromHotmart = !effectivePeriod || cambioDePlan ? periodoDelPago : null;
    if (periodFromHotmart) {
      this.logger.log(
        `activatePurchase tenant=${tenant.id}: ${cambioDePlan ? `CAMBIO DE PLAN ${effectivePeriod} → ${periodFromHotmart} (suscripción nueva ${subscriberCode}, antes ${tenant.hotmartSubscriberCode})` : 'planPeriodicity ausente'} — derivada de Hotmart ("${payload.data?.subscription?.plan?.name}", oferta ${codigoDeOferta ?? '-'}) = ${periodFromHotmart}`,
      );
      effectivePeriod = periodFromHotmart;
    }
    // lastChargeAt — timestamp del pago aprobado real (no calculado). Se calcula
    // ANTES que `nextCharge` a propósito: es su ancla. Ver el fallback de abajo.
    // `fechaDePagoAprobado` descarta el epoch en SEGUNDOS (daría 1970) y el
    // número en STRING (daría Invalid Date, y el toISOString() del log de abajo
    // reventaría): los dos acabarían escritos en lastChargeAt y purchasedAt.
    const pagoAprobado = fechaDePagoAprobado(
      payload.data?.purchase?.approved_date,
    );
    const lastChargeAt = pagoAprobado ?? new Date();
    let nextCharge = nextChargeFromPayload(payload);
    if (!nextCharge && !tenant.currentPeriodEnd) {
      // Esto es el CINTURÓN, no la raíz. La raíz del desfase de Macondo se
      // arregló el 2026-08-18 (f8b067df): desde entonces `nextChargeFromPayload`
      // lee `purchase.date_next_charge`, que viene en los 46/46 payloads de
      // compra de producción, así que este fallback casi nunca entra. Los 18
      // negocios desalineados medidos el 16-09 se procesaron entre el 24-06 y el
      // 16-08, todos anteriores a aquel arreglo, y se reparan con
      // `scripts/corregir-fecha-de-cobro.cjs`.
      //
      // Cuando SÍ entra, dos reglas que costaron un cliente:
      //  1. Respetar la periodicidad real (Trimestral = +3 meses, no 30 días).
      //  2. Contar desde el PAGO, no desde el día del webhook. Hotmart manda
      //     PURCHASE_COMPLETE al cerrar la garantía, días después de la compra:
      //     Macondo compró el 16-06, el webhook llegó el 24-06 y «hoy + 3
      //     meses» dejó el cobro escrito el 24-09 cuando Hotmart cobraba el
      //     16-09. De esa fecha cuelgan los avisos, así que el D-7, el D-3 y el
      //     D-0 quedaron DESPUÉS del cobro real y no recibió ninguno.
      const primer = primerCobroSinFechaDeLaPasarela(
        pagoAprobado,
        new Date(),
        effectivePeriod,
      );
      nextCharge = primer.fecha;
      this.logger.warn(
        `activatePurchase tenant=${tenant.id}: primer pago sin date_next_charge — fallback por periodicidad ${effectivePeriod ?? 'MENSUAL'} anclado en ${primer.ancla === 'pago' ? `el pago aprobado (${lastChargeAt.toISOString()})` : 'HOY (approved_date ausente o no fiable)'}${primer.ciclosAdelantados > 0 ? `, adelantado ${primer.ciclosAdelantados} ciclo(s) para que no naciera vencido` : ''} = ${nextCharge.toISOString()}`,
      );
    } else if (!nextCharge) {
      this.logger.warn(
        `activatePurchase tenant=${tenant.id}: Hotmart no envió date_next_charge en renovación — preservamos currentPeriodEnd=${tenant.currentPeriodEnd?.toISOString()}`,
      );
    }
    // Ancla canónica para validar el monto. Usa `effectivePeriod`, NO
    // planForBase.planPeriodicity: cuando la DB tiene la periodicidad en null
    // (caso El Arrayán) esa variable ya trae la derivada de Hotmart. Con null,
    // getCanonicalBundlePrice cae a MENSUAL=$68 y resolvePaidUsd valida en banda
    // [0.3x,1.6x]=[20,109]: un trimestral real de $150 quedaría FUERA de banda,
    // se descartaría como moneda local y el pago se registraría como $68.
    const canonicalUsd = await this.getCanonicalBundlePrice(effectivePeriod);
    // El monto REAL pagado (USD), validado contra el canónico para descartar
    // moneda local (Hotmart no manda currency_code). Va a AUDITORÍA
    // (lastPaymentAmountUsd), NUNCA a la base de comisiones: la comisión se
    // calcula sobre el precio PACTADO canónico. Solo se persiste si vino > 0
    // (no pisamos con 0/undefined en eventos que no traen price).
    const realPriceUsd = this.resolvePaidUsd(
      payload,
      'activatePurchase',
      canonicalUsd,
    );
    // Monto en USD para CONTABILIDAD = PRECIO DE PLAN, NO lo que pagó el cliente.
    // El dueño lo confirmó (2026-09-03): la contabilidad refleja el PLAN que
    // adquirió el negocio, no el monto pagado — que varía por FX (moneda local:
    // COP/CLP/MXN/PEN/PAB) y desalinea el reporte (ej. un trimestral de $150 se
    // veía como $156-164). Precio de plan = override `subscriptionPriceUsd` (los
    // planes "Plus"/legacy: Mensual Plus $50, Trimestral Plus $135, Semestral
    // Plus $250) → si no hay override, el canónico por periodicidad (Mensual $68,
    // Trimestral $150, Semestral $278, Anual $500). Es la MISMA base que la
    // comisión. `realPriceUsd` (lo realmente pagado) YA NO alimenta el ingreso;
    // sigue yendo SOLO a auditoría en `lastPaymentAmountUsd` (más abajo).
    // Plan de precio propio (Mensualidad básica, USD 25): su enlace de venta
    // declara que ese precio ES el del plan. Se fija como `subscriptionPriceUsd`
    // la primera vez —sin pisar un override puesto a mano— y así la comisión y
    // la contabilidad salen sobre 25 y no sobre el mensual canónico de 68.
    // En un cambio de plan el precio viejo deja de valer: manda el de la
    // oferta nueva o, si no declara precio, el canónico de la periodicidad nueva.
    const precioVigente = cambioDePlan ? null : planForBase?.subscriptionPriceUsd ?? null;
    const precioDeLaOferta = precioVigente == null ? precioPactadoDelPago : null;
    const incomeGrossUsd =
      precioVigente != null
        ? Number(precioVigente)
        : precioDeLaOferta != null
          ? precioDeLaOferta
          : canonicalUsd > 0
            ? canonicalUsd
            : null;
    // Oferta de descuento («Clubify Plan Trimestral 50% Off» = 75): el precio de
    // ESTE cobro es el rebajado, para Contabilidad y para la comisión a la vez.
    // Antes Contabilidad y comisión contaban el trimestral lleno (150) y la
    // comisión de TAFMPWK5 salió de 15 en vez de 7,50 (TABÚ, Alaska). No toca el
    // precio del negocio: la renovación decide la suya con su propio cobro.
    const cobroConDescuento = esPrueba
      ? null
      : precioDelCobroConDescuento({
          codigoDeOferta,
          nombreDelPlan: payload.data?.subscription?.plan?.name,
          nombreDeLaOferta: payload.data?.purchase?.offer?.name,
          cupon: payload.data?.purchase?.offer?.coupon_code,
          canonicoUsd: canonicalUsd,
          usdCobrado: usdDelCobro(payload.data?.purchase),
        });
    if (cobroConDescuento) {
      this.logger.log(
        `activatePurchase tenant=${tenant.id} tx=${transactionId}: oferta de descuento ${codigoDeOferta ?? '-'} (${cobroConDescuento.porcentaje}% sobre ${cobroConDescuento.precioDelPlanUsd}) → ingreso y comisión sobre ${cobroConDescuento.precioUsd}`,
      );
    }
    const baseDelCobroUsd = cobroConDescuento?.precioUsd ?? null;

    // El primer cobro DE VERDAD tras una prueba gratis es la venta nueva, aunque
    // el negocio ya tenga currentPeriodEnd (se lo puso la prueba). Sin esto
    // entraba como RENOVACION y la venta no aparecía en ningún sitio.
    const primerCobroTrasPrueba =
      !esPrueba && !!tenant.currentPeriodEnd
        ? await this.vieneDePruebaGratis(tenant.id, subscriberCode ?? tenant.hotmartSubscriberCode ?? null)
        : false;

    // CONTABILIDAD (Fase 1): registrar el ingreso de Hotmart con su desglose
    // (bruto/fee/impuesto/neto). El servicio deduplica por transactionId y salta
    // si el monto es <= 0. Best-effort, aditivo.
    // Una prueba gratis no entra: `incomeGrossUsd` es el precio del PLAN, no lo
    // pagado, y la prueba salía como venta de 500 / 68 USD.
    if (esPrueba) {
      this.logger.log(
        `activatePurchase tenant=${tenant.id} tx=${transactionId}: prueba gratis (precio 0) — sin ingreso ni comisión`,
      );
    } else {
      // Con `await` (antes era `void`): la comisión de abajo compara su base
      // contra esta fila. `record` no lanza, así que esperarla no frena el cobro.
      await this.incomeRecord.record({
      gateway: 'HOTMART',
      externalTxId: transactionId ?? tenant.hotmartTransactionId,
      tenantId: tenant.id,
      // Si es el código de un GRUPO, el cobro es del grupo (y con su precio),
      // no de este negocio. Ver `IncomeRecordService.delGrupo`.
      subscriberCode: subscriberCode ?? tenant.hotmartSubscriberCode ?? null,
      whiteLabelId: (tenant as { whiteLabelId?: string | null }).whiteLabelId ?? null,
      brandName: tenant.brandName,
      planPeriodicity: periodFromHotmart ?? null,
      currency: 'USD',
      // Primer pago de un plan con abono: entra el restante (130), porque los
      // 20 del abono ya están contados. Ver abono-hotmart.ts.
      grossUsd:
        ingresoDelPagoConAbono(
          codigoDeOferta,
          (payload.data?.purchase as { recurrence_number?: unknown } | undefined)?.recurrence_number,
        ) ??
        baseDelCobroUsd ??
        incomeGrossUsd,
      isFirstPayment: !tenant.currentPeriodEnd || primerCobroTrasPrueba,
      saleDate: lastChargeAt ?? new Date(),
      });
    }
    // PRUEBA GRATIS = TRIAL, no cliente que paga (auditoría 2026-12-02).
    // Antes la compra de $0 marcaba el negocio ACTIVE, con fecha de cobro y
    // período, y le BORRABA la prueba: FLAME BURGER, Licorera 27° y Clínica del
    // Celular salían como clientes activos sin haber pagado nunca, y cuando el
    // primer cobro real falló seguían activos. Ahora queda en TRIAL hasta el
    // cobro de verdad, sin `lastChargeAt` ni `currentPeriodEnd` (el cron de
    // pruebas vencidas solo mira las que no tienen período). Si Hotmart cobra,
    // el siguiente aviso lo activa por el camino normal; si no, el cron lo
    // suspende como prueba vencida. Un día de margen sobre la fecha de Hotmart
    // para que el cron no le gane al aviso del cobro.
    const finDePrueba = esPrueba
      ? new Date((nextCharge ?? new Date(Date.now() + 30 * 86_400_000)).getTime() + 86_400_000)
      : null;
    await this.prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        status: esPrueba ? 'TRIAL' : 'ACTIVE',
        // Periodicidad derivada del plan de Hotmart cuando el alta la dejó en
        // null (ver comentario arriba). Va en el mismo update que el resto para
        // que la fecha de cobro y el canónico de la comisión queden coherentes
        // de una. Como el canónico del plan ES la base de comisión cuando no
        // hay override manual, sin esto un trimestral cobraba sobre $68.
        ...(periodFromHotmart ? { planPeriodicity: periodFromHotmart } : {}),
        ...(precioDeLaOferta != null
          ? { subscriptionPriceUsd: precioDeLaOferta }
          : cambioDePlan
            ? { subscriptionPriceUsd: null }
            : {}),
        // 2026-07-31: el monto crudo (FX) va a auditoría, NO a la base de
        // comisiones. subscriptionPriceUsd es override MANUAL only; si está
        // vacío las comisiones usan el canónico del plan. Antes se pisaba acá
        // con el monto FX → comisiones sub-estimadas (7.43 en vez de 7.50).
        ...(realPriceUsd != null
          ? { lastPaymentAmountUsd: realPriceUsd }
          : {}),
        // Solo update si Hotmart mandó la fecha O si es primer pago
        // (fallback) — en renovaciones sin date_next_charge preservamos.
        ...(esPrueba
          ? { currentPeriodEnd: null }
          : nextCharge
            ? { currentPeriodEnd: nextCharge }
            : {}),
        // La prueba no es un cobro: sin fecha de cobro (la regla de
        // «suspendido trial» la usa para saber que nunca pagó).
        ...(esPrueba ? {} : { lastChargeAt }),
        // PDF Soft 10 + FIX 2026-08-14 (R1/Fable): fecha REAL de compra — se
        // fija UNA sola vez y SOLO en la 1ª compra real. Usa la fecha aprobada
        // de Hotmart (lastChargeAt = approved_date). Es la base de la 1ª
        // comisión (purchasedAt ?? createdAt).
        //   BUG que corrige: antes era `purchasedAt ? {} : {purchasedAt:
        //   lastChargeAt}` — set-once-cuando-null. En negocios LEGACY
        //   (purchasedAt null pero YA con ciclos de cobro) eso estampaba la
        //   fecha de la RENOVACIÓN como si fuera la de compra la próxima vez
        //   que renovaban. Ahora exigimos que sea primer pago (sin
        //   currentPeriodEnd previo = misma señal que el fallback de arriba);
        //   en renovaciones de legacy dejamos purchasedAt en null para que el
        //   backfill le ponga la fecha correcta, en vez de corromperla.
        ...(esPrueba || planForBase?.purchasedAt || tenant.currentPeriodEnd
          ? {}
          : { purchasedAt: lastChargeAt }),
        hotmartSubscriberCode: subscriberCode ?? tenant.hotmartSubscriberCode,
        hotmartTransactionId: transactionId ?? tenant.hotmartTransactionId,
        failedPaymentCount: 0,
        // Pago confirmado → se limpia el ancla de mora para el próximo ciclo.
        firstFailedAt: null,
        lastPaymentAttemptAt: new Date(),
        suspendedAt: null,
        // La suspensión era por la devolución que ya no existe.
        ...(disputaGanada ? { suspendReason: null } : {}),
        // Un pago NUEVO deshace una cancelación anterior: quien vuelve a pagar
        // ya no está cancelado. Sin esto seguía fuera de los recordatorios y el
        // cron de cancelados lo apagaba con el primer cobro fallido, sin gracia.
        // El re-aviso del MISMO pago (PURCHASE_COMPLETE) no la deshace
        // (Fable, 15-09-2026).
        ...(alreadyConfirmedTx ? {} : CANCELACION_DESHECHA),
        // 2026-06-06: el trial termina cuando hay pago confirmado. Limpiamos
        // trialEndsAt para que el dashboard no muestre "Trial: X días
        // restantes" junto con el plan pagado. trialStartedAt y trialSource
        // se preservan para analytics de conversión. En la prueba gratis es al
        // revés: ahí empieza la prueba.
        ...(esPrueba
          ? { trialEndsAt: finDePrueba, ...(alreadyConfirmedTx ? {} : { trialStartedAt: new Date() }) }
          : { trialEndsAt: null }),
        // Reset de tracking de notificaciones para el nuevo ciclo.
        //
        // Tienen que ser los SEIS. Faltaban los tres pre-avisos, así que un
        // negocio que renovaba no volvía a recibir el aviso de 7 días, ni el
        // de 3, ni el del día — y nadie se enteraba, porque el fallo es mudo:
        // el cron los ve marcados como ya enviados para siempre.
        paymentReminderSentFor: null,
        paymentFailureNoticeSentAt: null,
        pausePendingNoticeSentAt: null,
        preReminder7dSentFor: null,
        preReminder3dSentFor: null,
        preReminderTodaySentFor: null,
      },
    });

    // Grupo empresarial: una sola suscripción de Hotmart paga por VARIOS
    // negocios, pero el webhook solo movía al que lleva el código. Los
    // hermanos se quedaban con la fecha vieja y había que corregirlos a mano
    // (grupo Aldehir, 3 cobros seguidos). Ahora avanzan juntos.
    if (nextCharge && !esPrueba) {
      await this.propagarCicloAlGrupo(tenant.id, nextCharge).catch((e) =>
        this.logger.warn(
          `propagarCicloAlGrupo tenant=${tenant.id}: ${(e as Error).message}`,
        ),
      );
    }
    // Fase D: primer pago (TRIAL/nuevo) o reactivación (SUSPENDED) → webhook
    // business.activated. Las renovaciones (ya ACTIVE) NO disparan. tenant.status
    // acá es el estado PREVIO (se cargó antes del update).
    if (tenant.status !== 'ACTIVE') {
      void this.onboardingWebhook.emitBusinessActivated(tenant.id);
    }
    // PDF 1256 §8: auditar + limpiar la marca de liberación de crédito (para
    // permitir liberar de nuevo si el negocio se suspende en un ciclo futuro).
    await this.billing.clearCreditRelease(tenant.id).catch(() => null);
    await this.billing
      .auditLifecycle(
        wasSuspended ? 'subscription.reactivated' : 'subscription.payment_succeeded',
        tenant.id,
        { gateway: 'HOTMART', renewal: !isFirstHotmartPurchase },
      )
      .catch(() => null);
    if (disputaGanada) {
      await this.billing
        .auditLifecycle('billing.disputa_ganada', tenant.id, { gateway: 'HOTMART', tx: transactionId ?? null })
        .catch(() => null);
      void this.billing
        .notifyBillingTeam('disputa_ganada', tenant.brandName, { detalle: transactionId ?? '' })
        .catch(() => null);
    }
    // PDF Soft(9): ATRIBUCIÓN ROBUSTA server-side. Si el negocio no tiene
    // afiliado (el ref se perdió en el cliente — otro dispositivo/incógnito — o
    // el código estaba INACTIVO y el signup lo descartó silenciosamente → quedó
    // como "landing"), lo recuperamos del `src` que el checkout del afiliado
    // manda a Hotmart. Corre ANTES de generar la comisión para que los
    // generadores encuentren el ReferralUse recién creado.
    await this.ensureAffiliateAttributionFromSrc(tenant.id, payload).catch((e) =>
      this.logger.warn(
        `[ATTR] fallo atribución server-side: ${(e as Error).message}`,
      ),
    );

    // Comisiones del cobro. La lógica vive en un metodo aparte porque la
    // comparten las tres pasarelas — ver generarComisionesDeCobro.
    //
    // NO se devenga dos veces por el MISMO cobro. `PURCHASE_APPROVED` y
    // `PURCHASE_COMPLETE` comparten `case` (arriba, en runEventLogic), pero el
    // segundo no es un pago nuevo: es Hotmart avisando de que se cerró la
    // ventana de garantía de 7 días de esa misma compra. Llega con otro
    // eventId, así que pasa el claimEvent y volvía a generar el par de
    // comisiones (caso real: Drive Pizza, 24-ago cobrado y 1-sep re-anunciado).
    // `alreadyConfirmedTx` compara contra la transacción que el tenant ya tenía
    // guardada ANTES de este update, así que una renovación de verdad —que trae
    // otra transacción— sigue devengando con normalidad.
    if (alreadyConfirmedTx) {
      this.logger.log(
        `Comisiones: skip re-anuncio del mismo cobro tenant=${tenant.id} tx=${transactionId}`,
      );
    } else if (esPrueba) {
      // La comisión nace con el primer cobro real, al terminar la prueba.
      this.logger.log(`Comisiones: skip prueba gratis tenant=${tenant.id} tx=${transactionId}`);
    } else {
      await this.generarComisionesDeCobro({
        tenantId: tenant.id,
        montoCanonicoUsd: canonicalUsd,
        transaccionId: transactionId ?? null,
        // La misma cifra que acaba de ir a Contabilidad (oferta de descuento).
        baseDelCobroUsd,
      });
    }

    // SMS al dueño (best-effort): si la cuenta venía SUSPENDED, "cuenta
    // reactivada"; si no, "pago confirmado" (con info del próximo cobro).
    if (wasSuspended) {
      this.smsTemplates
        .render('account_reactivated', { brandName: tenant.brandName }, tenant.id)
        .then((msg) => this.notifyOwner(tenant.id, tenant.brandName, msg))
        .catch(() => null);
    } else if (!alreadyConfirmedTx && !esPrueba) {
      const nextChargeInfo = nextCharge
        ? ` Próximo cobro: ${fmtSmsDate(nextCharge)}.`
        : '';
      this.smsTemplates
        .render('payment_confirmed', {
          brandName: tenant.brandName,
          nextChargeInfo,
        }, tenant.id)
        .then((msg) => this.notifyOwner(tenant.id, tenant.brandName, msg))
        .catch(() => null);
    }
    // Aviso al EQUIPO (los 3 números) de que un cobro SÍ se procesó — simétrico al
    // aviso de cobro fallido. Solo una vez por cobro REAL (no en el re-webhook
    // PURCHASE_COMPLETE del mismo pago); cubre 1er pago, renovación y reactivación.
    if (!alreadyConfirmedTx && !esPrueba) {
      void this.billing
        .notifyBillingTeam('pago_procesado', tenant.brandName, {
          // Mismo monto USD que Contabilidad: si pagó en moneda local, realPriceUsd
          // es null y el SMS salía sin monto. incomeGrossUsd cae a la oferta/canónico.
          amountUsd: incomeGrossUsd,
          renewal: !isFirstHotmartPurchase,
        })
        .catch((e) =>
          this.logger.warn(
            `notifyBillingTeam(pago_procesado) falló: ${(e as Error).message}`,
          ),
        );
    }
    // CORREO del mismo hecho: primera compra → "panel listo"; cuenta que
    // revivió → "reactivada"; renovación → "pago confirmado".
    if (wasSuspended || !alreadyConfirmedTx) {
      this.brandEmail
        .sendTemplate({
          templateId: wasSuspended
            ? 'email_account_reactivated'
            : isFirstHotmartPurchase
              ? 'email_panel_ready'
              : 'email_payment_confirmed',
          tenantId: tenant.id,
          vars: { nextChargeDate: nextCharge ? fmtEmailDate(nextCharge) : '' },
        })
        .catch(() => null);
    }

    // Fan-out post-activación (C2 sprint): alerta al equipo comercial,
    // creación de CrmContact en el pipeline del afiliado atribuido y
    // event audit row. Todos fire-and-forget — si fallan no rompen el
    // webhook (Hotmart reintenta agresivamente y queremos 200 idempotente).
    await this.postPurchaseFanOut({
      tenantId: tenant.id,
      brandName: tenant.brandName,
      // Si Hotmart no mandó date_next_charge, pasamos el currentPeriodEnd
      // preservado (puede ser null en casos edge — el fan-out maneja eso).
      nextCharge: nextCharge ?? tenant.currentPeriodEnd ?? new Date(),
      transactionId,
      // Solo "Nueva compra" en la 1ra compra Hotmart. Renovación/re-webhook
      // (tenant con tx previa) → se omite la alerta.
      isRenewal: !isFirstHotmartPurchase,
    }).catch((e) =>
      this.logger.warn(`postPurchaseFanOut falló: ${(e as Error).message}`),
    );

    return { ok: true, action: 'activated' };
  }

  /**
   * ¿Este negocio empezó con una prueba gratis y todavía no tiene su venta?
   * Sí cuando su suscripción tuvo una compra a precio 0 y en Contabilidad no
   * hay ningún NUEVA pagado del negocio. Lo segundo evita que, si un día se
   * reutiliza el código de suscriptor, un cobro posterior vuelva a ser «nuevo».
   */
  private async vieneDePruebaGratis(tenantId: string, subscriberCode: string | null): Promise<boolean> {
    if (!subscriberCode) return false;
    const yaVendido = await this.prisma.incomeRecord.count({
      where: { tenantId, category: 'NUEVA', status: 'PAGADO' },
    });
    if (yaVendido > 0) return false;
    const r = await this.prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM "HotmartWebhookEvent"
        WHERE payload->'data'->'subscription'->'subscriber'->>'code' = $1
          AND payload->>'event' IN ('PURCHASE_APPROVED','PURCHASE_COMPLETE')
          AND payload->'data'->'purchase'->'price'->>'value' IN ('0', '0.0', '0.00')`,
      subscriberCode,
    );
    return (r[0]?.n ?? 0) > 0;
  }

  /**
   * Activa un tenant ya conocido por id (flujo "pago → datos"): lo usa
   * /auth/signup al consumir un PendingHotmartPayment. NO pasa por
   * findTenant (no re-guarda pending) — la cuenta acaba de crearse.
   */
  async activatePurchaseForTenant(
    tenantId: string,
    payload: HotmartWebhookPayload,
  ) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        brandName: true,
        status: true,
        hotmartSubscriberCode: true,
        hotmartTransactionId: true,
        currentPeriodEnd: true,
      },
    });
    if (!tenant) return { ok: true, action: 'tenant_not_found' };
    return this.activatePurchase(tenant, payload);
  }

  /**
   * Guarda un pago de Hotmart que llegó SIN cuenta (flujo "pago → datos").
   * Dedup por email + transacción para tolerar los reintentos de Hotmart.
   * Dispara recuperación (email al comprador + SMS al equipo) la primera vez.
   */
  private async storePendingPayment(args: {
    event: HotmartEventType;
    buyerEmail: string;
    subscriberCode?: string;
    transactionId?: string;
    payload: HotmartWebhookPayload;
    whiteLabelId?: string | null;
  }) {
    const email = args.buyerEmail.toLowerCase();
    const existing = await this.prisma.pendingHotmartPayment.findFirst({
      where: {
        email,
        consumedAt: null,
        ...(args.transactionId ? { transactionId: args.transactionId } : {}),
      },
    });
    if (existing) {
      this.logger.log(
        `PendingHotmartPayment ya existe para ${email} (tx=${args.transactionId ?? '—'}) — skip`,
      );
      return;
    }
    await this.prisma.pendingHotmartPayment.create({
      data: {
        email,
        subscriberCode: args.subscriberCode ?? null,
        transactionId: args.transactionId ?? null,
        event: args.event,
        rawPayload: args.payload as any,
        // Sin la marca, el reenvío manual y los recordatorios salían con la
        // identidad de Clubify aunque el pago fuera de otra marca.
        whiteLabelId: args.whiteLabelId ?? null,
      },
    });
    this.logger.log(
      `Pago Hotmart sin cuenta — guardado PendingHotmartPayment para ${email} (tx=${args.transactionId ?? '—'})`,
    );
    const buyerAny = args.payload.data?.buyer as any;
    await this.notifyPendingRecovery({
      email,
      name: args.payload.data?.buyer?.name ?? null,
      phone: buyerAny?.checkout_phone ?? buyerAny?.phone ?? null,
      whiteLabelId: args.whiteLabelId ?? null,
    }).catch(() => null);
  }

  /**
   * Recuperación de pago "huérfano": correo + WhatsApp/SMS al COMPRADOR con el
   * link a /activar (pre-llenado por email), y SMS al equipo comercial. Marca
   * recoveryNotifiedAt para no re-enviar en reintentos del webhook.
   *
   * Fix 2026-08-21: delega en PendingActivationService. El correo anterior
   * salía por EmailService, que sin RESEND_API_KEY en producción escribe en el
   * log y no llega a nadie — por eso se acumularon compradores que pagaron y
   * nunca supieron que debían crear su cuenta. Ahora sale por la subcuenta de
   * Grow Business de la marca (plantilla `email_buyer_activation`, editable
   * desde Automatizaciones) y el WhatsApp/SMS también sale con la identidad de
   * la marca del comprador.
   */
  private async notifyPendingRecovery(opts: {
    email: string;
    name: string | null;
    phone: string | null;
    /** null = plataforma. Las filas anteriores al 2026-09-22 no guardan la
     *  marca: su reenvío manual sale como Clubify. */
    whiteLabelId?: string | null;
  }) {
    // QUIEN YA TIENE CUENTA NO NECESITA ACTIVARLA.
    //
    // Este aviso es para el comprador que pago y todavia no ha creado su
    // cuenta. Pero por el MISMO producto de Hotmart se cobran otras cosas
    // —subproductos, servicios sueltos—, y esos pagos no casan con ningun
    // negocio: caen aqui como si fueran huerfanos. Resultado: a alguien que ya
    // tiene su cuenta —y varias— le llega «recibimos tu pago, activa tu cuenta
    // en 30 segundos» cada vez que compra algo. Reportado el 2026-09-07: ocho
    // compras en cuatro meses, ocho avisos equivocados.
    //
    // Si el correo ya tiene usuario, el pago se guarda igual (el dinero entro y
    // hay que conciliarlo) pero al comprador no se le escribe: no hay nada que
    // active. Lo mira el equipo, que para eso recibe su propio aviso.
    const yaTieneCuenta = await this.prisma.user.findFirst({
      where: { email: opts.email.trim().toLowerCase() },
      select: { id: true },
    });
    if (yaTieneCuenta) {
      this.logger.log(
        `Pago huerfano de ${opts.email}: ya tiene cuenta, no se le manda el ` +
          'aviso de activacion. Se guarda para conciliar.',
      );
      return;
    }

    const r = await this.pendingActivation.notifyBuyer({
      gateway: 'HOTMART',
      whiteLabelId: opts.whiteLabelId ?? null,
      email: opts.email,
      name: opts.name,
      phone: opts.phone,
    });
    // Solo marcamos si ALGO le llegó al comprador: si los dos canales fallaron
    // (caída de GHL, sin teléfono válido), dar el aviso por hecho dejaría al
    // comprador en el limbo sin que ningún reintento vuelva a intentarlo.
    if (r.emailSent || r.channel !== 'none') {
      await this.prisma.pendingHotmartPayment
        .updateMany({
          where: { email: opts.email, consumedAt: null, recoveryNotifiedAt: null },
          data: { recoveryNotifiedAt: new Date() },
        })
        .catch(() => null);
    }
  }

  /**
   * PDF Soft 10: reenvía el link de activación a un comprador Hotmart con pago
   * pendiente que aún no creó su cuenta. Reusa notifyPendingRecovery. Público
   * para el panel admin de "pagos sin activar".
   */
  async resendPendingRecovery(
    email: string,
  ): Promise<{ ok: boolean; found: boolean }> {
    const e = (email ?? '').trim().toLowerCase();
    if (!e) return { ok: false, found: false };
    const pending = await this.prisma.pendingHotmartPayment.findFirst({
      where: { email: e, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!pending) return { ok: false, found: false };
    const buyerAny = (pending.rawPayload as any)?.data?.buyer ?? {};
    await this.notifyPendingRecovery({
      email: pending.email,
      name: buyerAny?.name ?? null,
      phone: buyerAny?.checkout_phone ?? buyerAny?.phone ?? null,
      whiteLabelId: pending.whiteLabelId,
    }).catch(() => null);
    return { ok: true, found: true };
  }

  /**
   * PDF Soft 10: lista unificada de compras PAGADAS pero SIN cuenta activada
   * (los 3 Pending*Payment sin consumir). Para el panel admin: datos del
   * comprador (nombre/correo/teléfono/monto/fecha real) + link de activación
   * para reenviar. Solo lectura.
   */
  /**
   * `alcance`: WHERE de marca (`brandWhiteLabelWhere`). Cada marca ve los pagos
   * de SU pasarela. Sin él salían en el panel de Clubify los pagos de Stripe de
   * Sellea (Javier, 2026-10-25).
   */
  async listPendingPayments(alcance: Record<string, unknown> = {}) {
    const appUrl = process.env.APP_URL ?? 'https://soyclubify.com';
    const link = (email: string) =>
      `${appUrl}/activar?email=${encodeURIComponent(email)}`;
    const now = Date.now();
    const ageHours = (d: Date) =>
      Math.max(0, Math.round((now - new Date(d).getTime()) / 3600000));

    const [hot, stripe, cross] = await Promise.all([
      this.prisma.pendingHotmartPayment.findMany({
        where: { consumedAt: null, ...alcance },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      this.prisma.pendingStripePayment.findMany({
        where: { consumedAt: null, ...alcance },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      this.prisma.pendingCrossPayment.findMany({
        where: { consumedAt: null, ...alcance },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    ]);

    // Pagos que Hotmart ya devolvió: no son «sin activar», son dinero que no
    // está. Los anteriores al cierre automático del webhook se esconden aquí.
    const devueltas = await this.transaccionesDevueltas(
      hot.map((p) => p.transactionId).filter((t): t is string => !!t),
    );
    // Correos que son de un ADMIN de marca blanca: lo que paga Humberto
    // (Sellea) es la marca pagándole a la plataforma, no un negocio nuevo.
    const marcaDelCorreo = await this.marcasPagadoras(hot.map((p) => p.email));

    type Row = {
      /** id de la fila en SU tabla Pending* — lo necesita «Asignar a negocio». */
      id: string;
      gateway: 'HOTMART' | 'STRIPE' | 'CROSS';
      email: string;
      name: string | null;
      phone: string | null;
      /** Precio PACTADO del plan en USD (68/150/278/500). Es el que manda. */
      amountUsd: number | null;
      /** Lo que Hotmart dijo, tal cual, con su moneda. Solo informativo. */
      paidRaw: number | null;
      paidCurrency: string | null;
      /** MENSUAL|TRIMESTRAL|… deducida del plan del pago, si vino. */
      periodicity: string | null;
      purchaseDate: string | null;
      activationLink: string;
      createdAt: Date;
      ageHours: number;
      /** La marca blanca cuyo admin hizo el pago; null si no es de una marca. */
      marcaPagadora?: { id: string; name: string } | null;
    };
    const out: Row[] = [];

    for (const p of hot) {
      if (p.transactionId && devueltas.has(p.transactionId)) continue;
      const raw = (p.rawPayload as any) ?? {};
      const buyer = raw?.data?.buyer ?? {};
      const approved = raw?.data?.purchase?.approved_date;
      // El monto se mostraba en CRUDO como si fuera USD, y Hotmart manda el
      // valor en la moneda del producto: salían cifras como $501.764,21, que
      // son pesos. La regla del negocio es la misma que ya usa el cálculo de
      // comisiones (`resolvePaidUsd`): manda el precio PACTADO del plan, no lo
      // que diga el payload. Ojo, la moneda viene en `currency_value`, no en
      // `currency_code` — mirar solo el segundo fue el bug original.
      const precio = raw?.data?.purchase?.price ?? {};
      const priceVal = typeof precio.value === 'number' ? precio.value : null;
      const moneda = String(
        precio.currency_code || precio.currency_value || '',
      ).toUpperCase() || null;
      const periodicity = parsePlanPeriodLabel(
        raw?.data?.subscription?.plan?.name ?? '',
      );
      // Plan de precio propio (Mensualidad básica): su precio, no el canónico.
      const pactadoOferta = await this.precioPactadoPorOferta(raw?.data?.purchase?.offer?.code);
      const canonico = pactadoOferta ?? (await this.getCanonicalBundlePrice(periodicity));
      // Se acepta el valor del payload solo si dice USD y cae en la banda del
      // plan; si no, se muestra el pactado. Nunca una cifra inventada.
      const enBanda =
        priceVal != null &&
        canonico > 0 &&
        priceVal >= canonico * 0.3 &&
        priceVal <= canonico * 1.6;
      const amountUsd =
        priceVal != null && (!moneda || moneda === 'USD') && enBanda
          ? priceVal
          : canonico > 0
            ? canonico
            : null;
      out.push({
        id: p.id,
        gateway: 'HOTMART',
        email: p.email,
        name: buyer?.name ?? null,
        phone: buyer?.checkout_phone ?? buyer?.phone ?? null,
        amountUsd,
        paidRaw: priceVal,
        paidCurrency: moneda,
        periodicity,
        purchaseDate:
          typeof approved === 'number'
            ? new Date(approved).toISOString()
            : null,
        activationLink: link(p.email),
        createdAt: p.createdAt,
        ageHours: ageHours(p.createdAt),
        marcaPagadora: marcaDelCorreo.get(p.email.toLowerCase()) ?? null,
      });
    }
    for (const p of stripe) {
      const obj = (p.rawPayload as any)?.data?.object ?? {};
      const cd = obj?.customer_details ?? {};
      const created = (p.rawPayload as any)?.created;
      const amt =
        typeof obj?.amount_total === 'number' ? obj.amount_total / 100 : null;
      out.push({
        id: p.id,
        gateway: 'STRIPE',
        email: p.email,
        name: cd?.name ?? null,
        phone: cd?.phone ?? null,
        // Stripe sí manda la moneda fiable, así que se respeta: si no es USD,
        // el monto en dólares queda en null en vez de mentir.
        amountUsd: obj?.currency === 'usd' ? amt : null,
        paidRaw: amt,
        paidCurrency: obj?.currency ? String(obj.currency).toUpperCase() : null,
        periodicity: null,
        purchaseDate:
          typeof created === 'number'
            ? new Date(created * 1000).toISOString()
            : p.createdAt.toISOString(),
        activationLink: link(p.email),
        createdAt: p.createdAt,
        ageHours: ageHours(p.createdAt),
      });
    }
    for (const p of cross) {
      const cust =
        (p.rawPayload as any)?.customer ??
        (p.rawPayload as any)?.data?.customer ??
        {};
      out.push({
        id: p.id,
        gateway: 'CROSS',
        email: p.email,
        name: cust?.name ?? null,
        phone: cust?.phone ?? null,
        // Cross guarda el importe ya en USD en su propia columna.
        amountUsd: p.amountUsd != null ? Number(p.amountUsd) : null,
        paidRaw: p.amountUsd != null ? Number(p.amountUsd) : null,
        paidCurrency: 'USD',
        periodicity: null,
        purchaseDate: p.createdAt.toISOString(),
        activationLink: link(p.email),
        createdAt: p.createdAt,
        ageHours: ageHours(p.createdAt),
      });
    }
    out.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    return out;
  }

  /** Transacciones de la lista que Hotmart reembolsó o contracargó: por el
   *  aviso que llegó, o porque el libro ya las tiene como REEMBOLSADO. */
  private async transaccionesDevueltas(txs: string[]): Promise<Set<string>> {
    if (txs.length === 0) return new Set();
    const [eventos, libro] = await Promise.all([
      this.prisma
        .$queryRaw<Array<{ tx: string }>>`
          SELECT DISTINCT payload->'data'->'purchase'->>'transaction' AS tx
            FROM "HotmartWebhookEvent"
           WHERE "eventType" IN ('PURCHASE_REFUNDED', 'PURCHASE_CHARGEBACK')
             AND payload->'data'->'purchase'->>'transaction' = ANY(${txs})`
        .catch(() => [] as Array<{ tx: string }>),
      this.prisma.incomeRecord
        .findMany({
          where: { gateway: 'HOTMART', externalTxId: { in: txs }, status: 'REEMBOLSADO' },
          select: { externalTxId: true },
        })
        .catch(() => [] as Array<{ externalTxId: string }>),
    ]);
    return new Set([...eventos.map((e) => e.tx), ...libro.map((l) => l.externalTxId)]);
  }

  /** correo → marca blanca, para los correos que son de un admin de marca. */
  private async marcasPagadoras(correos: string[]) {
    const mapa = new Map<string, { id: string; name: string }>();
    const unicos = [...new Set(correos.map((c) => c.toLowerCase()))];
    if (unicos.length === 0) return mapa;
    const clubify = await marcaClubify(this.prisma);
    const admins = await this.prisma.user
      .findMany({
        where: {
          email: { in: unicos, mode: 'insensitive' },
          role: 'SUPER_ADMIN',
          whiteLabelId: clubify ? { not: clubify } : { not: null },
        },
        select: { email: true, whiteLabel: { select: { id: true, name: true } } },
      })
      .catch(() => []);
    for (const a of admins) {
      if (a.whiteLabel) mapa.set(a.email.toLowerCase(), a.whiteLabel);
    }
    return mapa;
  }

  /**
   * Consume un PendingHotmartPayment para un email recién registrado.
   * Lo invoca /auth/signup (vía AuthService) tras crear la cuenta. Match
   * tolerante al `+alias` que Hotmart strippea. Devuelve true si activó.
   */
  async consumePendingForTenant(
    tenantId: string,
    signupEmail: string,
  ): Promise<boolean> {
    const email = signupEmail.toLowerCase();
    const stripPlus = (e: string) => e.replace(/\+[^@]*@/, '@').toLowerCase();
    let pending = await this.prisma.pendingHotmartPayment.findFirst({
      where: { email, consumedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (!pending) {
      // Fallback tolerante al +alias: escaneo acotado de pendientes.
      const candidates = await this.prisma.pendingHotmartPayment.findMany({
        where: { consumedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      pending =
        candidates.find((p) => {
          const pe = p.email.toLowerCase();
          return (
            pe === email ||
            stripPlus(pe) === email ||
            pe === stripPlus(email) ||
            stripPlus(pe) === stripPlus(email)
          );
        }) ?? null;
    }
    if (!pending) return false;
    // Marcar consumido ANTES de activar (idempotencia ante reintentos del
    // signup) y activar el tenant recién creado. Si activate falla,
    // revertimos consumedAt para que un retry posterior pueda recuperarlo
    // (sino el cliente queda PAGÓ-pero-NO-ACTIVO sin forma de recovery).
    await this.prisma.pendingHotmartPayment.update({
      where: { id: pending.id },
      data: { consumedAt: new Date() },
    });
    try {
      await this.activatePurchaseForTenant(
        tenantId,
        pending.rawPayload as unknown as HotmartWebhookPayload,
      );
    } catch (err) {
      await this.prisma.pendingHotmartPayment
        .update({ where: { id: pending.id }, data: { consumedAt: null } })
        .catch(() => undefined);
      throw err;
    }
    this.logger.log(
      `PendingHotmartPayment consumido para tenant=${tenantId} (email=${email})`,
    );
    return true;
  }

  private async findTenant({
    buyerEmail,
    subscriberCode,
    scope,
  }: {
    buyerEmail?: string;
    subscriberCode?: string;
    scope?: TenantScope;
  }) {
    // Filtro de aislamiento por marca. Sin scope → global (legado). Con scope:
    // estricto al whiteLabelId, o id + null (Clubify histórico) si includeNull.
    const brandFilter = scope
      ? scope.includeNull
        ? { OR: [{ whiteLabelId: scope.whiteLabelId }, { whiteLabelId: null }] }
        : { whiteLabelId: scope.whiteLabelId }
      : undefined;
    const tenantRelation = brandFilter ? { tenant: brandFilter } : {};
    if (subscriberCode) {
      const t = await this.prisma.tenant.findFirst({
        where: { hotmartSubscriberCode: subscriberCode, ...(brandFilter ?? {}) },
        select: {
          id: true,
          brandName: true,
          status: true,
          hotmartSubscriberCode: true,
          hotmartTransactionId: true,
          currentPeriodEnd: true,
          firstFailedAt: true,
          failedPaymentCount: true,
          manualPayment: true,
        },
      });
      if (t) return t;
    }
    if (buyerEmail) {
      let user = await this.prisma.user.findFirst({
        where: { email: buyerEmail, role: 'TENANT_OWNER', tenantId: { not: null }, ...tenantRelation },
        select: { tenantId: true },
      });
      // Fallback: Hotmart a veces strippea el sufijo `+alias` del email del
      // comprador (ej. signup con `juan+test1@gmail.com` → buyer queda como
      // `juantest1@gmail.com`). Si no hubo match exacto y el buyer no tiene
      // `+`, buscamos un owner cuya parte local sin `+...` coincida.
      if (!user && !buyerEmail.includes('+')) {
        const at = buyerEmail.indexOf('@');
        if (at > 0) {
          const local = buyerEmail.slice(0, at);
          const domain = buyerEmail.slice(at);
          // Match `<algo>+<algo>@dominio` donde <algo>+<algo> sin `+` sea local
          const candidates = await this.prisma.user.findMany({
            where: {
              role: 'TENANT_OWNER',
              tenantId: { not: null },
              email: { endsWith: domain, contains: '+', mode: 'insensitive' },
              ...tenantRelation,
            },
            select: { email: true, tenantId: true },
            take: 50,
          });
          const stripPlus = (e: string) =>
            e.replace(/\+[^@]*@/, '@').toLowerCase();
          const match = candidates.find((c) => stripPlus(c.email) === buyerEmail);
          if (match) {
            this.logger.log(
              `Hotmart email match via +alias strip: buyer=${buyerEmail} matched user=${match.email}`,
            );
            user = { tenantId: match.tenantId };
          }
        }
      }
      if (user?.tenantId) {
        return this.prisma.tenant.findUnique({
          where: { id: user.tenantId },
          select: {
            id: true,
            brandName: true,
            status: true,
            hotmartSubscriberCode: true,
            hotmartTransactionId: true,
            currentPeriodEnd: true,
            firstFailedAt: true,
            failedPaymentCount: true,
            manualPayment: true,
          },
        });
      }
    }
    return null;
  }

  /**
   * Construye la URL de checkout. Las env vars son:
   *   HOTMART_PRODUCT_ID_ELITE  → producto del plan Elite ($50)
   *   HOTMART_PRODUCT_ID        → fallback genérico
   *   HOTMART_OFFER_CODE_ELITE  → opcional, `off=` para offer específica
   *   HOTMART_BID_ELITE         → opcional, `bid=` para tracking de oferta
   */
  /**
   * Construye la URL de checkout. Soporta 2 modos de descuento:
   *
   *   A) Offer pre-configurada — env var HOTMART_OFFER_CODE_<PLAN> +
   *      HOTMART_BID_<PLAN>. La offer ya tiene el descuento aplicado en
   *      Hotmart; el cliente paga el precio reducido sin tipear nada.
   *
   *   B) Coupon manual — Setting key `billing.hotmartCouponCode` (o el
   *      override `couponCode` del caller). Se agrega `?couponCode=X` al
   *      query y Hotmart aplica el descuento al cargar el checkout.
   *      Setting global por ahora (todos los tenants reciben el mismo
   *      coupon); si en el futuro queremos cupones por campaña se mueve
   *      a Tenant.
   *
   * Ambos modos son compatibles entre sí — pueden coexistir si la offer
   * ya tiene precio rebajado Y el coupon agrega más descuento.
   */
  async buildCheckoutUrl(opts: {
    email?: string;
    planName?: string;
    couponCode?: string;
  }) {
    const productId = this.resolveProductId(opts.planName);
    if (!productId) return null;
    const offerCode = this.resolveOfferCode(opts.planName);
    const bid = this.resolveBid(opts.planName);
    const coupon = opts.couponCode ?? (await this.resolveGlobalCoupon());
    const base = `https://pay.hotmart.com/${productId}`;
    const params = new URLSearchParams();
    if (offerCode) params.set('off', offerCode);
    if (bid) params.set('bid', bid);
    if (opts.email) params.set('email', opts.email);
    if (coupon) params.set('couponCode', coupon);
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }

  /** Busca un coupon global configurado en Settings. Cualquier admin
   *  puede setearlo desde /admin/billing — se aplica a TODOS los
   *  checkouts. Usar string vacío para limpiar (= sin coupon). */
  private async resolveGlobalCoupon(): Promise<string | undefined> {
    const s = await this.prisma.setting.findUnique({
      where: { key: 'billing.hotmartCouponCode' },
    });
    const v = s?.value?.trim();
    return v ? v : undefined;
  }

  private resolveProductId(planName?: string): string | undefined {
    const key = this.planKey(planName);
    if (key) {
      const specific = process.env[`HOTMART_PRODUCT_ID_${key}`];
      if (specific) return specific;
    }
    return process.env.HOTMART_PRODUCT_ID;
  }

  private resolveOfferCode(planName?: string): string | undefined {
    const key = this.planKey(planName);
    if (key) {
      const specific = process.env[`HOTMART_OFFER_CODE_${key}`];
      if (specific) return specific;
    }
    return process.env.HOTMART_OFFER_CODE;
  }

  private resolveBid(planName?: string): string | undefined {
    const key = this.planKey(planName);
    if (key) {
      const specific = process.env[`HOTMART_BID_${key}`];
      if (specific) return specific;
    }
    return process.env.HOTMART_BID;
  }

  /** Único plan vivo es Elite. Cualquier otro nombre cae al fallback. */
  private planKey(planName?: string): string | undefined {
    if (!planName) return undefined;
    const n = planName.toLowerCase().trim();
    if (n === 'elite') return 'ELITE';
    return undefined;
  }

  isConfigured(): boolean {
    const hasAnyProduct =
      !!process.env.HOTMART_PRODUCT_ID ||
      !!process.env.HOTMART_PRODUCT_ID_ELITE;
    return hasAnyProduct && !!process.env.HOTMART_HOTTOK;
  }

  // ============================================================
  //   Comisiones de referidos — automatización (Fase 1)
  // ============================================================

  /**
   * Genera la(s) Commission asociadas a un pago confirmado de Hotmart,
   * con conciencia de roles (Fase 2):
   *
   * - DIRECTA: el código usado (influencer 30% por default, embajador 25%).
   * - INDIRECTA: si el código es de un EMBAJADOR, su `parentCode`
   *   (el INFLUENCER dueño de la campaña) recibe 5%.
   * - SOCIO: 10% global de TODA venta. Tenant sin referido también
   *   genera esta. El socio se identifica por Setting key
   *   `referrals.socioCodeId`.
   *
   * Idempotente por ReferralUse: si la última comisión del use es
   * < 25 días, skipea (mismo ciclo).
   *
   * Si tenant no tiene ReferralUse, igual generamos la del SOCIO sobre un
   * "use sintético" — para no perder la atribución global. Lo modelamos
   * creando un ReferralUse para el código del socio con tenantId del cliente.
   */
  /**
   * Genera las comisiones de un COBRO CONFIRMADO. Agnóstica de pasarela.
   *
   * Vive en este archivo por historia — nació dentro del webhook de Hotmart —
   * pero no depende de Hotmart: la base de la comisión sale del override
   * manual del tenant o del precio canónico del plan según su periodicidad,
   * NUNCA del monto crudo que mandó la pasarela (que llega con FX aplicado).
   *
   * Por eso la llaman también **Stripe y Cross**: sin esto, una marca que
   * cobra por Stripe (Sellea) podía tener afiliados, enlaces y atribución
   * funcionando y no generar NI UNA comisión — el panel se veía bien hasta
   * que tocaba pagar.
   *
   * Idempotente: dedup por transacción y por período (25 días).
   *
   * @param transaccionId id de la transacción en la pasarela, si lo hay. Es la
   *        clave de deduplicación; sin él manda el dedup por período.
   */
  async generarComisionesDeCobro(opts: {
    tenantId: string;
    montoCanonicoUsd?: number | null;
    transaccionId?: string | null;
    /**
     * Precio del plan para ESTE cobro cuando no es el del negocio: hoy, una
     * oferta de descuento (`precioDelCobroConDescuento`). Es la misma cifra que
     * va a Contabilidad. Sin él, manda el precio del negocio o el canónico.
     */
    baseDelCobroUsd?: number | null;
  }) {
    const { tenantId, transaccionId } = opts;
    const montoCanonicoUsd = opts.montoCanonicoUsd ?? null;
    const baseDelCobroUsd =
      opts.baseDelCobroUsd != null && Number(opts.baseDelCobroUsd) > 0 ? Number(opts.baseDelCobroUsd) : null;
    // Generar la comisión recurrente del referido. Idempotente por
    // tx/período: si ya creamos una comisión para esta misma transacción
    // o en los últimos 25 días, skipea.
    //
    // FASE FOUNDATION 2026-06-05: si el tenant fue traído por un
    // ReferralCode con role=VENDOR, usamos el nuevo 3-way generator
    // que crea hasta 3 commission rows (influencer + embajador +
    // vendor) con dedup por hotmartTransactionId + recipientCodeId.
    // Para sales sin vendor en la chain (legacy INFLUENCER/AMBASSADOR
    // directos), seguimos con el flujo histórico de generateReferralCommission.
    try {
      // HOTFIX 2026-06-05 (bug #6 CRÍTICO): si un tenant fue
      // reasignado a otro afiliado, el findFirst sin orderBy podía
      // devolver el VENDOR viejo (no convertido) y generar 3-way
      // commissions a alguien que ya no atrae al cliente. Ahora:
      //  1) Filtramos por status PAYING/ACTIVE (atribución viva).
      //  2) Ordenamos por createdAt desc para tomar la atribución
      //     más reciente.
      //
      // 2026-10-16: la decisión «¿hay vendedor?» la toma la MISMA cadena que
      // luego reparte (`getAttributionChain`), no una consulta aparte. La de
      // antes solo miraba registros PAYING/ACTIVE, y el de un vendedor nace
      // SIGNED_UP al registrarse el negocio por su enlace y nadie lo convertía:
      // el primer cobro caía al flujo legacy, que no conoce vendedores, y el
      // vendedor se quedaba sin comisión. La cadena sí ve SIGNED_UP, ya ordena
      // por rol y ya excluye CHURNED (el bug #6 de arriba).
      const cadena = await this.referralsService.getAttributionChain(tenantId);
      if (cadena.vendor) {
        // Defensa FIXED_ONCE (Sellea): una marca en modo fijo paga monto
        // ÚNICO por el flujo legacy (generateReferralCommission), NUNCA el 3-way
        // de porcentaje. Sellea no tiene vendors, pero blindamos por si un code
        // cross-brand se colara al tenant. El check solo corre cuando hay
        // vendorUse (raro) → no pesa en el hot path del caso común.
        const tFixed = await this.prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { whiteLabelId: true },
        });
        const isFixedOnce =
          (await this.referralsService.getBrandCommissionModeByWhiteLabelId(
            tFixed?.whiteLabelId ?? null,
          )) === 'FIXED_ONCE';
        if (isFixedOnce) {
          await this.generateReferralCommission({
            tenantId,
            paidAmount: null,
            transactionId: transaccionId ?? undefined,
          });
        } else {
          // 2026-07-31: la base la resuelve el generador (override manual del
          // tenant o canónico del plan), NUNCA el monto crudo pagado (FX). No le
          // pasamos el monto de Hotmart; paymentAmountUsd queda como compat.
          await this.referralsService.generateCommissionsForPayment({
            tenantId: tenantId,
            // `paymentAmountUsd` es compat: el generador resuelve la base por su
            // cuenta. Cuando la pasarela no manda monto (Stripe/Cross) va 0.
            paymentAmountUsd: montoCanonicoUsd ?? 0,
            hotmartTransactionId: transaccionId ?? null,
            baseUsd: baseDelCobroUsd,
          });
        }
      } else {
        // La base se resuelve dentro (override manual → canónico). No pasamos
        // el monto crudo de Hotmart.
        await this.generateReferralCommission({
          tenantId: tenantId,
          paidAmount: null,
          transactionId: transaccionId ?? undefined,
          baseDelCobroUsd,
        });
      }
    } catch (e) {
      this.logger.warn(
        `generación de comisión falló: ${(e as Error).message}`,
      );
    }
  }

  private async generateReferralCommission(opts: {
    tenantId: string;
    paidAmount: number | null;
    transactionId?: string;
    /** Ver `generarComisionesDeCobro`: precio del plan de ESTE cobro. */
    baseDelCobroUsd?: number | null;
  }) {
    // Resolver precio original del plan + monto efectivamente pagado.
    // Hotmart envía el monto cobrado en `purchase.price.value` (ya con
    // descuento si aplicó cupón). El precio original lo sacamos del plan.
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: opts.tenantId },
      select: {
        lastChargeAt: true,
        subscriptionPriceUsd: true,
        planPeriodicity: true,
        whiteLabelId: true,
      },
    });
    // COMISIÓN FIJA (EXCLUSIVO Sellea): si la marca de la venta está en modo
    // FIXED_ONCE, la comisión directa es un MONTO FIJO pagado UNA sola vez
    // (nunca %, nunca recurrente, sin indirecta, sin socio). Clubify y demás
    // marcas → false → todo el flujo histórico queda intacto.
    const saleBrandSlug = await this.referralsService.slugForWhiteLabelId(
      tenant?.whiteLabelId ?? null,
    );
    const fixedOnceBrand =
      (await this.referralsService.getBrandCommissionMode(saleBrandSlug)) ===
      'FIXED_ONCE';
    // 2026-07-31: la base de comisión es SIEMPRE el override manual del tenant
    // (subscriptionPriceUsd, si está seteado >0) o el canónico del plan por
    // periodicidad — NUNCA el monto crudo (FX) pagado en Hotmart (opts.paidAmount
    // ya no se usa como base). Así 5% de un trimestral = 5% de 150 = 7.50, no
    // 5% de 148.65 = 7.43.
    const canonicalBase = await this.getCanonicalBundlePrice(
      tenant?.planPeriodicity ?? null,
    );
    const manualOverride =
      tenant?.subscriptionPriceUsd != null &&
      Number(tenant.subscriptionPriceUsd) > 0
        ? Number(tenant.subscriptionPriceUsd)
        : null;
    // Una oferta de descuento manda sobre el precio del negocio: es lo que
    // valió ESTE cobro y lo que Contabilidad apuntó (TABÚ, Alaska: 75, no 150).
    const commissionBase =
      (opts.baseDelCobroUsd != null && opts.baseDelCobroUsd > 0 ? opts.baseDelCobroUsd : null) ??
      manualOverride ??
      canonicalBase;
    if (!commissionBase || commissionBase <= 0) {
      this.logger.warn(`Skip comisión: sin base canónica para tenant=${opts.tenantId}`);
      return;
    }
    // Defensa: si Contabilidad ya tiene ESTE cobro con otra cifra, que quede
    // dicho ahora y no días después en la revisión diaria. Solo avisa. Una
    // marca de monto fijo no comisiona sobre ninguna base: no aplica.
    if (!fixedOnceBrand) await vigilarBaseContraContabilidad(this.prisma, this.logger, {
      tenantId: opts.tenantId,
      transaccionId: opts.transactionId ?? null,
      baseUsd: commissionBase,
      origen: 'hotmart.generateReferralCommission',
    });
    // P3 2026-07-02: la comisión se desbloquea 15 días DESPUÉS del pago real en
    // Hotmart (Tenant.lastChargeAt, seteado por activatePurchase antes de esto).
    // GUARD B6/R4: holdReleaseFrom clampa si lastChargeAt está viejo.
    const commissionAvailableAt = holdReleaseFrom(tenant?.lastChargeAt);
    // Fecha de negocio = la del cobro REAL que genera esta comisión.
    // Este camino (el legacy, sin vendedor) nunca la escribía, y es el que
    // genera la mayoría de las comisiones: por eso había ~20 filas en
    // producción con `businessDate` en null, invisibles a todos los chequeos
    // por ciclo (incluido el que evita devengar dos veces el mismo cobro).
    const commissionBusinessDate = tenant?.lastChargeAt ?? null;

    // 1) Comisión DIRECTA (+ posible INDIRECTA al influencer parent).
    //
    // QUIÉN VENDIÓ se decide por ROL, no por fecha (`elegirUsoQueVendio`). La
    // indirecta del influencer cuelga de un «parent-use» suyo para este negocio
    // (abajo), creado en el PRIMER cobro: desde ahí es el registro más reciente.
    // Elegir «el más reciente» le pagaba al influencer su % completo en cada
    // renovación y nada a su embajador. Caso MOTILART (22-sep): $12,50 = 25 %
    // para Juan Camilo y $0 para Santiago, que fue quien vendió. Mismo bug en
    // Enchurrados TEX-MEX (08-oct): $15 enteros para Nicolás, $0 para Gabriel.
    // Sin filtro de estado, como antes: este camino también paga el cobro de un
    // negocio que vuelve tras cancelar (todos sus registros quedan CHURNED).
    const use = elegirUsoQueVendio(
      await this.prisma.referralUse.findMany({
        where: {
          tenantId: opts.tenantId,
          // El use del socio (creado abajo) tiene role=SOCIO; lo excluimos para
          // que no se mezcle con la atribución directa del cliente.
          referralCode: { role: { in: ['INFLUENCER', 'AMBASSADOR'] } },
        },
        include: {
          referralCode: { include: { parentCode: true } },
          commissions: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
      }),
    );

    // 2026-06-06 (bug item 7): la comisión se calcula sobre el MONTO
    // EFECTIVAMENTE PAGADO por Hotmart, no sobre `priceMonthly`. Con los 4
    // planes (Mensual 68 / Trimestral 150 / Semestral 278 / Anual 500), el
    // priceMonthly fijo del plan no refleja el cobro real del ciclo. Si
    // Hotmart manda el monto en el payload (purchase.price.value), ese es
    // la base canónica. Solo caemos a originalPrice si el payload viene
    // vacío (Hotmart raro o reconcile manual).
    const referralBase = commissionBase;
    const socioBase = commissionBase;

    if (use) {
      const last = use.commissions[0];
      // FIX 2026-07-05 (comisiones de renovación no se generaban): el guard de
      // "ventana <25 días" es SOLO un fallback para cuando NO hay transactionId
      // (no podemos deduplicar con precisión). Con transactionId, la dedup exacta
      // por externalTxId (duplicateByTx, abajo) ya cubre los reintentos de
      // webhook, y CADA cobro nuevo (tx distinta) DEBE generar su comisión aunque
      // el ciclo anterior sea reciente. Antes, un cobro mensual que llegaba a los
      // ~21 días (ej. Quipao/Wok Explosivo) se saltaba como "duplicado" y
      // Sara/nico no cobraban su comisión de la renovación.
      const recent =
        !opts.transactionId &&
        last &&
        (Date.now() - new Date(last.createdAt).getTime()) / 86400_000 < 25;

      // Dedup por transactionId: si ya hay una Commission con el mismo
      // externalTxId (mismo evento Hotmart procesado dos veces, o el
      // backfill manual de convertToPaying generó esta misma comisión),
      // skip silencioso. Si no hay transactionId, el guard "<25 días"
      // sigue cubriendo el caso normal.
      //
      // Se busca en TODO el negocio para quien vendió y su influencer, no solo
      // en este registro: un cobro ya devengado con la elección vieja (al
      // parent-use del influencer) y re-entregado por Hotmart no debe pagarse
      // otra vez ahora que el elegido es el embajador.
      let duplicateByTx = false;
      if (opts.transactionId) {
        const beneficiarios = [use.referralCode.id];
        if (use.referralCode.parentCode) beneficiarios.push(use.referralCode.parentCode.id);
        const existingTx = await this.prisma.commission.findFirst({
          where: {
            externalTxId: opts.transactionId,
            OR: [
              { referralUseId: use.id },
              {
                referralUse: { tenantId: opts.tenantId },
                recipientCodeId: { in: beneficiarios },
              },
            ],
          },
          select: { id: true },
        });
        if (existingTx) duplicateByTx = true;
      }

      if (!recent && !duplicateByTx) {
        // MONTO + periodKey según el modo de la marca de la venta.
        let direct: number;
        let periodKey: string;
        let logDetalle: string;
        // La indirecta del influencer, si le toca. Solo existe cuando vendió su
        // EMBAJADOR; nunca en una marca de pago único (rangos planos).
        let filaIndirecta: { amount: number; appliedPercent: number } | null = null;
        // Base, % y regla con que NACE la directa. Este camino no los guardaba
        // (las demás rutas sí): sin ellos, un cambio de % posterior no puede
        // saber con qué se calculó y la «rehace» con el precio de hoy.
        let snapshotDirecta: { baseAmountUsd: number; appliedPercent: number; reglaColaboradorId?: string } | null = null;
        if (fixedOnceBrand) {
          // Monto FIJO en USD, PAGO ÚNICO. La cantidad sale del propio código
          // (negocio = $30 seteado al crearlo) o, si no la trae, por rol desde
          // la config de la marca (influencer $80 / embajador $40). periodKey
          // CONSTANTE 'ONCE' → la @@unique([referralUseId,recipientCodeId,periodKey])
          // impide un segundo pago PARA SIEMPRE (renovaciones y reintentos).
          direct =
            use.referralCode.fixedCommissionUsd != null
              ? Number(use.referralCode.fixedCommissionUsd)
              : await this.referralsService.getBrandFixedAmount(
                  saleBrandSlug,
                  use.referralCode.role === 'AMBASSADOR' ? 'embajador' : 'influencer',
                );
          periodKey = 'ONCE';
          logDetalle = `$${direct} FIJO/único`;
        } else {
          // El reparto sale de la fuente única (`repartoDeComision`), igual que
          // en el motor del vendedor y el arqueo: directa de quien vendió a SU
          // %, e indirecta del influencer a `referrals.indirectPercent` cuando
          // vendió su embajador. Las excepciones por negocio (item 6 sprint)
          // ganan sobre los dos.
          const cadena = cadenaDelCodigo(use.referralCode);
          const influencerPct = cadena.influencer
            ? await this.resolvePercent(
                opts.tenantId,
                cadena.influencer.id,
                pctDePartidaDelInfluencer(
                  cadena,
                  esVentaDirectaDelInfluencer(cadena)
                    ? 0
                    : await this.getNumberSetting('referrals.indirectPercent', 5),
                ),
              )
            : 0;
          const embajadorPct = cadena.embajador
            ? await this.resolvePercent(
                opts.tenantId,
                cadena.embajador.id,
                cadena.embajador.commissionPercent,
              )
            : 0;
          // Reglas de colaborador de ESTE cobro (fija, nueva/renovación,
          // periodicidad, plan). La excepción por negocio sigue ganando. La del
          // influencer solo en SU venta directa: la indirecta no es «su comisión».
          const aj = await this.referralsService.ajustesDeReglas(
            opts.tenantId,
            {
              influencer: cadena.influencer && esVentaDirectaDelInfluencer(cadena) ? cadena.influencer : null,
              embajador: cadena.embajador,
              vendor: null,
            },
            await this.referralsService.ventaParaReglas(
              opts.tenantId,
              opts.transactionId ?? null,
              commissionBusinessDate ?? new Date(),
            ),
          );
          const filas = repartoDeComision({
            base: referralBase,
            cadena,
            influencerPct: aj.pct.influencer ?? influencerPct,
            embajadorPct: aj.pct.embajador ?? embajadorPct,
            vendorPctCrudo: 0,
            modo: 'DISCOUNT_FROM_INFLUENCER',
            fijos: aj.fijos,
            reglas: aj.reglas,
          });
          const filaDirecta = filas.find((f) => f.recipientCodeId === use.referralCode.id);
          direct = filaDirecta?.amount ?? 0;
          if (filaDirecta) {
            snapshotDirecta = {
              baseAmountUsd: referralBase,
              appliedPercent: filaDirecta.appliedPercent,
              ...(filaDirecta.reglaId ? { reglaColaboradorId: filaDirecta.reglaId } : {}),
            };
          }
          if (cadena.embajador && cadena.influencer) {
            const inf = cadena.influencer.id;
            filaIndirecta = filas.find((f) => f.recipientCodeId === inf) ?? null;
          }
          // La clave sale de `claveDelPeriodo`, como en las demás rutas, y no de
          // `monthKey()` (el mes de HOY). Con el mes a secas, el SEGUNDO cobro de
          // un mismo mes chocaba con la UNIQUE y se descartaba como «duplicado»:
          // Konys y Donde Jeank cobraron el 3 y el 30 de noviembre de 2026 y el
          // del 30 se quedó sin comisión (auditoría de noviembre, 2026-12-02).
          const fechaDeLaComision = commissionBusinessDate ?? new Date();
          periodKey = claveDelPeriodo(
            fechaDeLaComision,
            await this.prisma.commission.findMany({
              where: { referralUseId: use.id, periodKey: monthKey(fechaDeLaComision) },
              select: { businessDate: true, createdAt: true },
            }),
          );
          logDetalle = `$${direct} (${filaDirecta?.appliedPercent ?? 0}% sobre $${referralBase})`;
        }

        if (use.status === 'SIGNED_UP') {
          await this.prisma.referralUse.update({
            where: { id: use.id },
            data: { status: 'PAYING', convertedAt: new Date() },
          });
        }
        // Una fila al 0 % no es una comisión de $0: no le toca nada.
        if (direct > 0) {
          await this.prisma.commission
            .create({
              data: {
                referralUseId: use.id,
                amount: direct,
                status: 'PENDING',
                externalTxId: opts.transactionId ?? null,
                recipientCodeId: use.referralCode.id,
                periodKey,
                availableAt: commissionAvailableAt,
                businessDate: commissionBusinessDate,
                ...(snapshotDirecta ?? {}),
              },
            })
            .catch((e: any) => {
              if (e?.code === 'P2002') {
                this.logger.warn(
                  `generateReferralCommission: skip dup directa (useId=${use.id}, code=${use.referralCode.id}, periodKey=${periodKey})`,
                );
                return null;
              }
              throw e;
            });
          this.logger.log(
            `Comisión directa: ${use.referralCode.role} ${use.referralCode.code} ${logDetalle}`,
          );
        }

        // Indirecta: vendió un embajador → su influencer cobra el % indirecto
        // (5 % por defecto, Setting `referrals.indirectPercent`, o su excepción
        // para este negocio). Ya viene calculada en `filaIndirecta`.
        // FIXED_ONCE (Sellea) NO tiene indirecta: son rangos planos sin jerarquía.
        if (filaIndirecta && use.referralCode.parentCode) {
          const parent = use.referralCode.parentCode;
          const indirectPct = filaIndirecta.appliedPercent;
          const indirect = filaIndirecta.amount;
          // Necesitamos un ReferralUse del parent para colgar la comisión.
          // Match-or-create: UNO por tenantId+codeId.
          //
          // Antes era un `upsert` con `where: { id: 'sentinel-not-used' }`,
          // pensado para fallar y caer al findFirst. No falla: un upsert que no
          // encuentra el id CREA. Cada cobro de un embajador dejaba un parent-use
          // nuevo del influencer —siempre el más reciente del negocio, que es lo
          // que hacía ganar al influencer en la renovación— y la UNIQUE por ciclo
          // de la indirecta nunca lo veía, porque cada vez era otro registro.
          const parentUse =
            (await this.prisma.referralUse.findFirst({
              where: { referralCodeId: parent.id, tenantId: opts.tenantId },
              orderBy: { createdAt: 'asc' },
            })) ??
            (await this.prisma.referralUse.create({
              data: {
                referralCodeId: parent.id,
                tenantId: opts.tenantId,
                status: 'PAYING',
                convertedAt: new Date(),
              },
            }));
          await this.prisma.commission
            .create({
              data: {
                referralUseId: parentUse.id,
                amount: indirect,
                status: 'PENDING',
                externalTxId: opts.transactionId ?? null,
                recipientCodeId: parent.id,
                periodKey: monthKey(),
                availableAt: commissionAvailableAt,
                businessDate: commissionBusinessDate,
              },
            })
            .catch((e: any) => {
              if (e?.code === 'P2002') {
                this.logger.warn(
                  `generateReferralCommission: skip dup indirecta (useId=${parentUse.id}, code=${parent.id}, periodKey=${monthKey()})`,
                );
                return null;
              }
              throw e;
            });
          this.logger.log(
            `Comisión indirecta INFLUENCER ${parent.code}: $${indirect} (${indirectPct}%)`,
          );
        }
      } else {
        this.logger.log(`Skip directa duplicada (last < 25d) tenant=${opts.tenantId}`);
      }
    }

    // 2) Comisión SOCIO (10% global). Aplica SIEMPRE, exista o no
    // un código de referido. Solo si el super admin configuró el socio.
    // EXCEPCIÓN Sellea (FIXED_ONCE): las ventas de una marca en modo fijo NO
    // generan comisión de socio — el socio global es un acuerdo de Clubify y no
    // debe arrastrarse a la marca blanca (decidido con el founder, 2026-08-27).
    if (!fixedOnceBrand) {
      await this.generateSocioCommission(
        opts.tenantId,
        socioBase,
        commissionAvailableAt,
        opts.transactionId,
        commissionBusinessDate,
      ).catch((e) =>
        this.logger.warn(`Comisión socio falló: ${(e as Error).message}`),
      );
    }
  }

  private async generateSocioCommission(
    tenantId: string,
    amountPaid: number,
    availableAt?: Date,
    transactionId?: string | null,
    businessDate?: Date | null,
  ) {
    const socioRow = await this.prisma.setting.findUnique({
      where: { key: 'referrals.socioCodeId' },
    });
    if (!socioRow?.value) return; // socio no configurado
    const socio = await this.prisma.referralCode.findUnique({
      where: { id: socioRow.value },
    });
    if (!socio || socio.role !== 'SOCIO' || !socio.isActive) return;
    // EL SOCIO ÚNICO PASÓ A SER UNA LISTA (2026-10-17, `ParticipacionGlobal`).
    // Si el socio de este ajuste ya tiene una participación (activa o no), la
    // lista manda y aquí no se genera nada: si no, el mismo 10 % saldría dos
    // veces —una por aquí y otra por el motor de participaciones— sobre el
    // mismo cobro. Sin participación, el ajuste viejo sigue funcionando igual.
    const migrado = await this.prisma.participacionGlobal
      .findFirst({ where: { beneficiarioCodeId: socio.id }, select: { id: true } })
      .catch(() => null);
    if (migrado) return;

    const pct = Number(socio.commissionPercent ?? COMMISSION_DEFAULTS.socioPct);
    const amount = round2((amountPaid * pct) / 100);

    let use = await this.prisma.referralUse.findFirst({
      where: { referralCodeId: socio.id, tenantId },
      include: { commissions: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!use) {
      use = await this.prisma.referralUse
        .create({
          data: {
            referralCodeId: socio.id,
            tenantId,
            status: 'PAYING',
            convertedAt: new Date(),
          },
          include: { commissions: { orderBy: { createdAt: 'desc' }, take: 1 } },
        });
    }
    // Dedup exacta por transacción: si ya existe una comisión socio con este
    // mismo externalTxId, es un reintento del webhook → skip.
    if (transactionId) {
      const existingTx = await this.prisma.commission.findFirst({
        where: { externalTxId: transactionId, referralUseId: use.id },
        select: { id: true },
      });
      if (existingTx) return;
    }
    // FIX 2026-07-05: la ventana <25 días es solo fallback SIN transactionId.
    // Con tx, cada cobro genera su comisión socio (antes se saltaban las
    // renovaciones mensuales que caían a ~21 días del ciclo anterior).
    const last = use.commissions[0];
    if (
      !transactionId &&
      last &&
      (Date.now() - new Date(last.createdAt).getTime()) / 86400_000 < 25
    ) {
      return; // mismo ciclo
    }
    await this.prisma.commission
      .create({
        data: {
          referralUseId: use.id,
          amount,
          status: 'PENDING',
          externalTxId: transactionId ?? null,
          recipientCodeId: socio.id,
          periodKey: monthKey(),
          availableAt: availableAt ?? null,
          businessDate: businessDate ?? null,
        },
      })
      .catch((e: any) => {
        if (e?.code === 'P2002') {
          this.logger.warn(
            `generateSocioCommission: skip dup (useId=${use.id}, code=${socio.id}, periodKey=${monthKey()})`,
          );
          return null;
        }
        throw e;
      });
    this.logger.log(`Comisión SOCIO ${socio.code}: $${amount} (${pct}%)`);
  }

  private async getNumberSetting(key: string, defaultValue: number): Promise<number> {
    const row = await this.prisma.setting.findUnique({ where: { key } });
    if (!row?.value) return defaultValue;
    const n = Number(row.value);
    return Number.isFinite(n) ? n : defaultValue;
  }

  /**
   * Resuelve el % de comisión efectivo para un (tenant, recipientCode).
   * Delegado al helper compartido en CommissionExceptionsService para
   * evitar drift con la lógica equivalente del cron en ReferralsService.
   */
  private resolvePercent(
    tenantId: string,
    recipientCodeId: string,
    fallbackPercent: number,
  ): Promise<number> {
    return this.commissionExceptions.resolvePercent(
      tenantId,
      recipientCodeId,
      fallbackPercent,
    );
  }

  /**
   * Da de baja la relación del negocio con sus afiliados (CHURNED), que frena
   * nuevas comisiones recurrentes. Nada más.
   *
   * AQUÍ HABÍA DOS COSAS QUE YA NO ESTÁN (2026-09-18):
   *
   *  1. Anular «la última comisión PENDING/APPROVED de cada afiliado». Fallaba
   *     por dos lados: si la relación ya estaba dada de baja —una cancelación
   *     previa, que es lo normal antes de un reembolso— salía sin hacer nada; y
   *     cuando sí entraba, anulaba la ÚLTIMA comisión del afiliado, no la de ESE
   *     pago. Ahora se anula por transacción: `anular-comisiones-de-reembolso.ts`.
   *
   *  2. El «clawback»: si la comisión ya estaba PAGADA, creaba un asiento
   *     NEGATIVO que se le descontaba al afiliado en el siguiente corte. Va
   *     contra la regla de Javier y Sara: «si ya se ha pagado, la comisión no se
   *     debe cancelar o retractar». En producción nunca llegó a crear ninguno.
   */
  private async churnReferral(opts: { tenantId: string }) {
    const uses = await this.prisma.referralUse.findMany({
      where: { tenantId: opts.tenantId, status: { not: 'CHURNED' } },
      select: { id: true },
    });
    if (!uses.length) return;
    await this.prisma.referralUse.updateMany({
      where: { id: { in: uses.map((u) => u.id) } },
      data: { status: 'CHURNED' },
    });
  }

  /**
   * Notifica a la cadena de atribución (embajador → influencer → admin)
   * cuando un cliente referido entra en estado de pago fallido o se da
   * de baja. Best-effort vía SMS; no falla el webhook si no llega.
   *
   * Toggleable por Setting key:
   *   - referrals.notifyPaymentFailed (default true; 'false' para apagar)
   *   - referrals.notifyChurn (default true)
   *
   * El admin se notifica al WhatsApp de Setting `salesWhatsapp` si existe.
   */
  private async notifyReferralChain(
    tenantId: string,
    brandName: string,
    event: 'PAYMENT_FAILED' | 'CHURNED',
  ) {
    const enabledKey =
      event === 'PAYMENT_FAILED'
        ? 'referrals.notifyPaymentFailed'
        : 'referrals.notifyChurn';
    const enabled = await this.prisma.setting.findUnique({ where: { key: enabledKey } });
    if (enabled?.value === 'false') return;

    const use = await this.prisma.referralUse.findFirst({
      where: {
        tenantId,
        referralCode: { role: { in: ['INFLUENCER', 'AMBASSADOR'] } },
      },
      include: {
        referralCode: { include: { parentCode: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!use) return;

    const direct = use.referralCode;
    const parent = direct.parentCode;
    const eventLabel =
      event === 'PAYMENT_FAILED' ? '⚠️ Pago fallido' : '⛔ Cliente cancelado';
    const codeLine =
      direct.role === 'AMBASSADOR' && parent
        ? `Embajador: ${direct.ownerName} (${direct.code})\nInfluencer: ${parent.ownerName} (${parent.code})`
        : `Atribución: ${direct.ownerName} (${direct.code})`;
    const message = `${eventLabel}\nCliente: ${brandName}\n${codeLine}`;

    // Canal: SMS (default), EMAIL, o BOTH. Configurable via Setting.
    const channelRow = await this.prisma.setting.findUnique({
      where: { key: 'referrals.notifyChannel' },
    });
    const channel = (channelRow?.value as 'SMS' | 'EMAIL' | 'BOTH') ?? 'SMS';
    const useSms = channel === 'SMS' || channel === 'BOTH';
    const useEmail = channel === 'EMAIL' || channel === 'BOTH';

    const subject = `Clubify · ${eventLabel} · ${brandName}`;
    const htmlMessage = `<p>${eventLabel}</p><p><strong>Cliente:</strong> ${brandName}</p><p>${codeLine.replace(/\n/g, '<br>')}</p>`;

    const recipients: Array<{ phone?: string; email?: string; name: string }> = [
      { phone: direct.ownerWhatsapp, email: direct.ownerEmail, name: direct.ownerName },
    ];
    if (parent && (parent.ownerWhatsapp !== direct.ownerWhatsapp || parent.ownerEmail !== direct.ownerEmail)) {
      recipients.push({ phone: parent.ownerWhatsapp, email: parent.ownerEmail, name: parent.ownerName });
    }
    const adminPhone = await this.prisma.setting.findUnique({
      where: { key: 'salesWhatsapp' },
    });
    const adminEmail = await this.prisma.setting.findUnique({
      where: { key: 'salesEmail' },
    });
    if (adminPhone?.value || adminEmail?.value) {
      recipients.push({
        phone: adminPhone?.value,
        email: adminEmail?.value,
        name: 'Admin',
      });
    }

    for (const r of recipients) {
      if (useSms && r.phone) {
        await this.growBusiness.sendSms(tenantId, r.phone, message).catch(() => null);
      }
      if (useEmail && r.email) {
        // Por Grow Business: `EmailService.send` no manda nada en producción
        // (sin `RESEND_API_KEY` imprime en la consola y devuelve «ok»), así que
        // este aviso al afiliado no ha salido nunca.
        await this.brandEmail
          .sendRaw({
            tenantId,
            to: r.email,
            subject,
            text: message,
            html: htmlMessage,
          })
          .catch(() => null);
      }
    }
    this.logger.log(
      `Notificada cadena referidos (${event}, channel=${channel}): direct=${direct.code} parent=${parent?.code ?? '—'}`,
    );
  }

  /**
   * Fan-out post-PURCHASE_APPROVED:
   *   C2.1 — SMS al equipo comercial (Javier/Jhon) vía PreregAlertsService.
   *          Como DEFAULT_SUPPORT_SWITCH=2 ya está mergeado, el SMS sale
   *          automáticamente desde el número de soporte.
   *   C2.2 — CrmContact en el primer Stage del Pipeline del afiliado
   *          atribuido (si existe ReferralUse). El CRM de Clubify es
   *          per-afiliado (ownerUserId @unique en Pipeline), así que el
   *          contacto entra al kanban del usuario que trajo la venta.
   *   C2.3 — Event audit row con type='PURCHASE_APPROVED'.
   *
   * Cada paso captura sus errores con logger.warn — el caller envuelve
   * todo en .catch() también para defensa en profundidad.
   */
  private async postPurchaseFanOut(opts: {
    tenantId: string;
    brandName: string;
    nextCharge: Date;
    transactionId?: string;
    isRenewal?: boolean;
  }) {
    const { tenantId, brandName, nextCharge, transactionId, isRenewal } = opts;

    // Datos extra del tenant para enriquecer la alerta + CrmContact.
    const fullTenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        email: true,
        whatsappPhone: true,
        plan: { select: { name: true } },
        whiteLabelId: true,
        whiteLabel: { select: { name: true, slug: true } },
      },
    });
    // La compra de un negocio de una marca blanca la avisa esa marca, con su
    // nombre: «Nueva compra Clubify» en el SMS de Humberto delataba la
    // plataforma y además le llegaba al equipo de Clubify (2026-10-17).
    const marcaAjena =
      fullTenant?.whiteLabel && fullTenant.whiteLabel.slug !== 'clubify'
        ? fullTenant.whiteLabel.name
        : null;
    const planName = fullTenant?.plan?.name ?? 'Elite';
    const email = fullTenant?.email ?? '';
    const whatsappPhone = fullTenant?.whatsappPhone ?? null;

    // C2.1 — Alerta al equipo comercial. SOLO en compra NUEVA. En renovaciones
    // o re-webhooks de un cliente ya activo NO se reenvía (antes llegaba "Nueva
    // compra" a clientes que compraron días antes — bug PDF 854).
    if (!isRenewal) {
      await this.alerts
        .sendTeamAlert(
          `🎉 Nueva compra ${marcaAjena ?? 'Clubify'}\nCliente: ${brandName}\nEmail: ${email}\nPlan: ${planName}\nPróximo cobro: ${nextCharge.toLocaleDateString('es-CO')}`,
          'nueva_compra',
          { whiteLabelId: fullTenant?.whiteLabelId ?? null },
        )
        .catch((e) =>
          this.logger.warn(
            `sendTeamAlert post-purchase falló: ${(e as Error)?.message ?? e}`,
          ),
        );
    } else {
      this.logger.log(
        `postPurchaseFanOut: renovación/re-webhook de ${brandName} — se omite alerta "Nueva compra".`,
      );
    }

    // C2.2 — CrmContact en el pipeline del afiliado atribuido. Si no hay
    // ReferralUse o el afiliado no tiene Pipeline/Stage, lo dejamos diferido
    // sin romper.
    try {
      const use = await this.prisma.referralUse.findFirst({
        where: {
          tenantId,
          referralCode: { role: { in: ['INFLUENCER', 'AMBASSADOR', 'VENDOR'] } },
        },
        orderBy: { createdAt: 'desc' },
        select: { referralCode: { select: { ownerUserId: true } } },
      });
      const ownerUserId = use?.referralCode?.ownerUserId ?? null;
      if (ownerUserId) {
        const firstStage = await this.prisma.stage.findFirst({
          where: { pipeline: { ownerUserId } },
          orderBy: { order: 'asc' },
          select: { id: true },
        });
        if (firstStage) {
          await this.prisma.crmContact.create({
            data: {
              ownerUserId,
              stageId: firstStage.id,
              name: brandName,
              phone: whatsappPhone,
              description: `Compra confirmada: ${nextCharge.toISOString()}\nEmail: ${email}\nPlan: ${planName}\nHotmart TX: ${transactionId ?? '—'}`,
              tags: ['compra_hotmart', planName].filter(Boolean) as any,
            },
          });
        } else {
          this.logger.log(
            `CrmContact post-purchase skip: afiliado ${ownerUserId} sin Stage configurada`,
          );
        }
      }
    } catch (e) {
      this.logger.warn(
        `CrmContact post-purchase falló: ${(e as Error)?.message ?? e}`,
      );
    }

    // C2.3 — Event audit row.
    await this.prisma.event
      .create({
        data: {
          tenantId,
          type: 'PURCHASE_APPROVED',
          payload: {
            plan: planName,
            hotmartTxId: transactionId ?? null,
            nextCharge: nextCharge.toISOString(),
          } as any,
        },
      })
      .catch((e) =>
        this.logger.warn(
          `Event audit PURCHASE_APPROVED falló: ${(e as Error)?.message ?? e}`,
        ),
      );
  }

  /**
   * Cron (cada 15 min): si un PendingHotmartPayment lleva ≥ 1 hora sin
   * que el comprador complete /activar, manda SMS al founder para que
   * lo contacte manualmente (2026-06-12).
   *
   * Idempotente: marca `teamReminderSentAt` para no re-enviar. Solo
   * busca pagos de los últimos 7 días para no spammear con backlog
   * histórico al desplegar.
   *
   * Destinatario: Setting `prereg.followupPhone` si está seteado, sino
   * fallback hardcoded a `+573181666999` (Jhon, founder).
   */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async notifyFounderForStaleHotmartPayments(): Promise<void> {
    try {
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const stale = await this.prisma.pendingHotmartPayment.findMany({
        where: {
          consumedAt: null,
          teamReminderSentAt: null,
          createdAt: { lte: oneHourAgo, gte: sevenDaysAgo },
        },
        orderBy: { createdAt: 'asc' },
        take: 20,
      });
      if (stale.length === 0) return;

      const followupSetting = await this.prisma.setting.findUnique({
        where: { key: 'prereg.followupPhone' },
      });
      const phone =
        (followupSetting?.value?.trim() || '+573181666999');

      const account = await this.resolveFollowupAccount();
      if (!account) {
        this.logger.warn(
          `[stale-pending] sin GrowBusinessAccount — skip (${stale.length} pagos pendientes)`,
        );
        return;
      }

      for (const p of stale) {
        const raw = (p.rawPayload ?? {}) as any;
        const buyerName = raw?.data?.buyer?.name ?? '(sin nombre)';
        const productName = raw?.data?.product?.name ?? '(sin producto)';
        const purchaseValue =
          raw?.data?.purchase?.price?.value ??
          raw?.data?.purchase?.original_offer_price?.value ??
          null;
        // Fix 2026-06-12: la moneda viene en el payload — no asumir USD.
        // Hotmart manda el monto en la moneda del país del comprador
        // (COP para Colombia, BRL para Brasil, etc.). Si no viene
        // currency_code fallback a USD que es el plan default.
        // Y en producción la moneda llega en `currency_value`, no en
        // `currency_code` (ver clubify-cobros-trampas). Leyendo solo el
        // segundo caía siempre en «USD» y el aviso decía «USD 498,684.38»
        // por un trimestral pagado en pesos (Henry Giraldo, 2026-10-17).
        // Sin moneda en el aviso NO se adivina: se dice que es local.
        const precio = raw?.data?.purchase?.price ?? {};
        const original = raw?.data?.purchase?.original_offer_price ?? {};
        const currency: string | null =
          precio.currency_code || precio.currency_value ||
          original.currency_code || original.currency_value || null;
        const planName: string | null = raw?.data?.subscription?.plan?.name ?? null;
        const ageMinutes = Math.floor(
          (Date.now() - p.createdAt.getTime()) / 60000,
        );
        const ageLabel = formatElapsed(ageMinutes);
        // El monto en DÓLARES del plan, que es como se habla de los planes.
        // Hotmart cobra en la moneda del comprador («COP 82,835.62» por una
        // Mensualidad básica de USD 25, 27 Grados Licores, 2026-10-26): el
        // equipo leía pesos sin saber qué plan era. Se dice el precio del
        // plan en USD y, al lado, lo que se pagó en su moneda.
        const codigoOferta = raw?.data?.purchase?.offer?.code ?? null;
        const pactado = await this.precioPactadoPorOferta(codigoOferta);
        const periodo =
          parsePlanPeriodLabel(planName ?? '') ?? (await this.periodicidadPorOferta(codigoOferta));
        const canonico = periodo ? await this.getCanonicalBundlePrice(periodo) : 0;
        const enUsd =
          pactado ??
          (purchaseValue != null && (currency ?? '').toUpperCase() === 'USD'
            ? Number(purchaseValue)
            : canonico > 0
              ? canonico
              : null);
        const pagadoLocal =
          purchaseValue != null && currency && currency.toUpperCase() !== 'USD'
            ? ` (pagó ${currency} ${formatMoneyForSms(purchaseValue, currency)})`
            : '';
        const lineaMonto =
          enUsd != null
            ? `Monto: USD ${formatMoneyForSms(enUsd, 'USD')}${pagadoLocal}\n`
            : purchaseValue
              ? currency
                ? `Monto: ${currency} ${formatMoneyForSms(purchaseValue, currency)}\n`
                : `Monto: ${formatMoneyForSms(purchaseValue, 'USD')} (moneda local del comprador; Hotmart no la indicó)\n`
              : '';
        const nombrePlan = planName ?? (await this.nombreDelPlanPorOferta(codigoOferta));
        const body =
          `🚨 Cliente pagó hace ${ageLabel} y NO completó /activar.\n\n` +
          `Cliente: ${buyerName}\n` +
          `Email: ${p.email}\n` +
          `Producto: ${productName}\n` +
          (nombrePlan ? `Plan: ${nombrePlan}\n` : '') +
          lineaMonto +
          `\nContactar manualmente.\n` +
          `Link directo: https://soyclubify.com/activar?email=${encodeURIComponent(p.email)}`;
        const r = await this.growBusiness
          .sendSmsWithCreds(
            {
              locationId: account.locationId,
              apiKey: account.apiKey,
              switchNumber: account.switchNumber,
            },
            phone,
            body,
          )
          .catch((e) => ({ ok: false as const, message: (e as Error).message }));
        if (r.ok) {
          await this.prisma.pendingHotmartPayment.update({
            where: { id: p.id },
            data: { teamReminderSentAt: new Date() },
          });
          this.logger.log(
            `[stale-pending] SMS enviado para ${p.email} (${ageMinutes}min sin activar)`,
          );
        } else {
          this.logger.warn(
            `[stale-pending] SMS falló para ${p.email}: ${(r as any).message ?? 'unknown'}`,
          );
        }
      }
    } catch (e) {
      this.logger.warn(
        `notifyFounderForStaleHotmartPayments falló: ${(e as Error)?.message ?? e}`,
      );
    }
  }

  /** Resuelve la GrowBusinessAccount para el SMS de followup. Misma
   *  prioridad que PreregAlertsService pero sin import del service para
   *  evitar ciclo (HotmartService ya depende de PreregAlertsService
   *  como `alerts` y agregarle método público re-entrante crea
   *  superficie sin necesidad). */
  private async resolveFollowupAccount(): Promise<{
    locationId: string;
    apiKey: string;
    switchNumber: number | null;
  } | null> {
    const setting = await this.prisma.setting.findUnique({
      where: { key: 'prereg.alertAccountId' },
    });
    if (setting?.value) {
      const acc = await this.prisma.growBusinessAccount.findFirst({
        where: { id: setting.value, deletedAt: null },
        select: { locationId: true, apiKey: true, switchNumber: true },
      });
      if (acc) return acc;
    }
    const general = await this.prisma.growBusinessAccount.findFirst({
      where: { purpose: 'GENERAL', deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { locationId: true, apiKey: true, switchNumber: true },
    });
    if (general) return general;
    return this.prisma.growBusinessAccount.findFirst({
      where: { deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { locationId: true, apiKey: true, switchNumber: true },
    });
  }
}

/**
 * Convierte minutos transcurridos en una etiqueta legible: "45 min",
 * "2h 15min", "1d 4h". Pensado para mensajes al equipo donde 472min
 * no se lee bien — mejor "7h 52min".
 */
/**
 * Formato de monto monetario para SMS. Monedas sin decimales típicas
 * (COP, CLP, etc.) salen con miles separados por coma; con decimales
 * (USD, EUR, BRL) van con 2 decimales fijos. Devuelve sin símbolo —
 * el caller arma "COP 549.095" / "USD 148.55".
 */
function formatMoneyForSms(value: number, currency: string): string {
  const ZERO_DEC = new Set(['COP', 'CLP', 'PYG', 'JPY', 'KRW', 'VND']);
  const ccy = (currency || 'USD').toUpperCase();
  const hasFractional = Math.abs(value - Math.trunc(value)) > 0.001;
  const useZero = ZERO_DEC.has(ccy) && !hasFractional;
  try {
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: useZero ? 0 : 2,
      maximumFractionDigits: useZero ? 0 : 2,
    }).format(value);
  } catch {
    return String(value);
  }
}

function formatElapsed(totalMinutes: number): string {
  const m = Math.max(0, Math.floor(totalMinutes));
  if (m < 60) return `${m} min`;
  const hours = Math.floor(m / 60);
  const mins = m % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}min` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
}

/**
 * ¿Es el PRIMER cobro de esta suscripción?
 *
 * Una recurrencia 2 o más (`purchase.recurrence_number`, Hotmart diciendo qué
 * cobro es) NUNCA es primera compra, tenga o no transacción guardada. La 1 y
 * los eventos sin ese dato siguen mirando la transacción, como siempre: una
 * resuscripción o un cambio de plan también empiezan en 1 y no son un cliente
 * nuevo.
 *
 * Mirar solo la transacción falló con Essentrix el 15-09-2026: su primer pago
 * entró por otro camino y no dejó transacción, así que su 2º cobro salió como
 * «🎉 Nueva compra», el SMS al equipo sin «(renovación)» y al cliente le llegó
 * el correo de bienvenida en vez del de pago confirmado.
 */
export function esPrimeraCompraHotmart(
  payload: HotmartWebhookPayload,
  tenant: { hotmartTransactionId: string | null },
): boolean {
  const compra = payload.data?.purchase as unknown as
    | { recurrence_number?: unknown }
    | undefined;
  const recurrencia = Number(compra?.recurrence_number);
  if (Number.isInteger(recurrencia) && recurrencia > 1) return false;
  return !tenant.hotmartTransactionId;
}

