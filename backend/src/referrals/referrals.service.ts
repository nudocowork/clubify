import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { JwtService } from '@nestjs/jwt';
import { customAlphabet } from 'nanoid';
import { CommissionStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import {
  resolveBrandScope,
  brandWhiteLabelWhere,
} from '../common/white-label/brand-scope.util';
import { AuthService } from '../auth/auth.service';
import { CommissionExceptionsService } from '../admin/commission-exceptions.service';
import { CommissionRecalcService } from './commission-recalc.service';
import { AuditService } from '../audit/audit.service';
import { monthKey } from '../common/period-key';
import { COMMISSION_DEFAULTS } from '../common/commission-defaults';
import { recalcBatchTotal } from './payout-batch.util';
import { bogotaYmd, daysBetweenYmd, limiteDeDesbloqueo } from './cutoff-calendar';
import {
  DIAS_DE_HOLD,
  dentroDelRango,
  fechaDeCompraCalculada,
  fechaQuePintaElPanel,
  necesitaRecorteEnMemoria,
  rangoBogota,
  whereSupersetDeFecha,
  type RangoDeFechas,
  type TipoDeFecha,
} from './rango-de-fechas';
import { quedaSinAfiliado } from './sin-afiliado';
import {
  CADENA_VACIA,
  cadenaDelCodigo,
  elegirUsoQueVendio,
  esVentaDirectaDelInfluencer,
  pctDePartidaDelInfluencer,
  repartoDeComision,
} from './reparto-de-comision';
import { esComisionDePagoManual } from './comision-de-pago-manual';
import { MARGEN_MISMO_COBRO_MS, claveDelPeriodo } from './clave-del-periodo';
import {
  NO_ES_DEL_UPGRADE,
  NO_ES_DE_EQUIPO,
  esDeMontoLibre,
  esDelUpgrade,
  tieneReglaPropia,
} from './comisiones-de-monto-libre';
import { cambiarSlugConAlias } from './slug-alias';
import { ReglasDeComisionService } from './reglas-de-comision.service';
import type { AjusteDeRegla, VentaParaRegla } from './reglas-de-comision';
import { brandBaseUrl, BRAND_DOMAIN_SELECT } from '../email/brand-email-creds.util';
import { PREFIJO as PREFIJO_EQUIPO } from './comision-de-equipo.service';
import { PREFIJO_SOCIO } from './comision-del-socio.service';
import { vigilarBaseContraContabilidad } from './base-contra-contabilidad';

const codeGen = customAlphabet('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 8);

// Días de "hold" antes de que una comisión PENDING (pendiente por aprobar)
// pase a APPROVED (disponible para pagar). Protege contra reembolsos del
// cliente dentro de la ventana. Single source of truth: lo usa el cron de
// promoción y el cálculo de "disponible el" en el listado admin.
// 2026-06-15: 30 → 15 días (spec bloqueo/desbloqueo de comisiones).
//
// Vive en `rango-de-fechas.ts` porque el filtro del panel también lo necesita:
// una comisión legacy sin `availableAt` se pinta a createdAt + estos días, y si
// los dos sitios no usaran el mismo número, filtro y columna discreparían.
//
// CUIDADO: aunque ese módulo se llame "del panel", este número NO es cosmético.
// De él sale `availableAt` (`holdReleaseFrom`), o sea CUÁNDO se desbloquea de
// verdad una comisión para poder pagarla. Tocarlo "para que cuadre el filtro"
// mueve la fecha de desbloqueo real de todo el mundo.
const COMMISSION_HOLD_DAYS = DIAS_DE_HOLD;

// Tope de filas que puede traer el recorte de fechas en una sola pasada.
// No es una optimización: es el punto donde preferimos avisar a devolver un
// panel incompleto que parece correcto. Ver `idsConFechaExactaEnRango`.
const TOPE_DE_CANDIDATOS = 20_000;

// Redondeo a 2 decimales para montos monetarios (nivel módulo: lo usa el
// cron recurrente; algunas funciones definen su propio `round2` local).
const round2mod = (n: number) => Math.round(n * 100) / 100;


// Fecha efectiva de desbloqueo de una comisión: la almacenada `availableAt`
// (= pago Hotmart + 15 días, P3 2026-07-02) o, para comisiones legacy sin ese
// campo, el fallback histórico createdAt + COMMISSION_HOLD_DAYS.
function effectiveAvailableAt(c: {
  availableAt?: Date | null;
  createdAt: Date;
}): Date {
  if (c.availableAt) return new Date(c.availableAt);
  return new Date(new Date(c.createdAt).getTime() + COMMISSION_HOLD_DAYS * 86400000);
}

// availableAt (desbloqueo del hold) = fecha del cobro + 15d, SIEMPRE anclado a
// la fecha real del cobro (lastChargeAt), NO a "hoy".
//
// FIX 2026-08-31: antes había un clamp (GUARD B6/R4) que, si el cobro era >2
// días viejo, re-anclaba el desbloqueo a HOY. Pero `businessDate` se guarda con
// la fecha CRUDA del cobro (sin clamp) → cuando una renovación se creaba tarde
// (webhook demorado o el cron de reintentos de Hotmart), availableAt saltaba a
// hoy+15 mientras businessDate quedaba en la fecha real → DIVERGÍAN: el
// desbloqueo caía ~40-50 días tarde y la comisión iba al corte equivocado
// (casos Motilart 22-jul→14-sep y Quipao 15-jul→30-ago). El clamp protegía una
// heurística de FECHA hoy OBSOLETA: `businessDate` ya es la fecha durable que
// lee el panel, así que availableAt puede (y debe) nacer en el pasado para una
// renovación vieja — significa que su hold de 15 días ya venció y está lista.
function holdReleaseFrom(charge: Date | null | undefined): Date {
  const c = charge ? new Date(charge).getTime() : Date.now();
  return new Date(c + COMMISSION_HOLD_DAYS * 86400000);
}

// Días restantes hasta que una comisión se desbloquee (0 si ya está
// disponible). Para status APPROVED/PAID = 0; para PENDING = lo que falte
// para su fecha efectiva de disponibilidad.
function daysRemainingUntilAvailable(
  c: { availableAt?: Date | null; createdAt: Date },
  status: string,
): number {
  if (status !== 'PENDING') return 0;
  const diffMs = effectiveAvailableAt(c).getTime() - Date.now();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 86400000);
}

// Próxima fecha de pago: los pagos se liquidan el día 15 y el último día de
// cada mes. Devuelve la primera de esas fechas >= `from`. Si una comisión
// recién se desbloquea, su próxima fecha posible de cobro es esta.
function nextPayoutDate(from: Date = new Date()): Date {
  const base = new Date(from);
  base.setHours(0, 0, 0, 0);
  const candidates: Date[] = [];
  for (let m = 0; m <= 1; m++) {
    const y = base.getFullYear();
    const mo = base.getMonth() + m;
    candidates.push(new Date(y, mo, 15));
    candidates.push(new Date(y, mo + 1, 0)); // último día del mes mo
  }
  candidates.sort((a, b) => a.getTime() - b.getTime());
  const next = candidates.find((d) => d.getTime() >= base.getTime());
  return next ?? candidates[candidates.length - 1];
}

export type CreateReferralDto = {
  fullName: string;
  email: string;
  whatsapp: string;
  commissionPercent?: number;
  source?: string;
  // Si está presente, auto-creamos User con role=AFFILIATE_INFLUENCER
  // y esta password, así el aplicante puede entrar a /login → /app/referrals
  // sin esperar al admin.
  password?: string;
};

@Injectable()
export class ReferralsService {
  private logger = new Logger(ReferralsService.name);

  constructor(
    private prisma: PrismaService,
    private auth: AuthService,
    private jwt: JwtService,
    private commissionExceptions: CommissionExceptionsService,
    private recalc: CommissionRecalcService,
    private audit: AuditService,
    // Reglas por colaborador (fija, nueva/renovación…). Opcional: las pruebas
    // construyen este servicio sin él, y sin él todo cobra como siempre.
    @Optional() private reglas?: ReglasDeComisionService,
  ) {}

  /**
   * Las reglas de colaborador que mandan en ESTA venta para la cadena, en la
   * forma que entiende `repartoDeComision`. Sin venta (arqueo, recálculo) no
   * se aplica ninguna: ese «esperado» es el del código, y por eso las filas con
   * regla quedan fuera de ambos (`tieneReglaPropia`).
   */
  async ajustesDeReglas(
    tenantId: string,
    cadena: { influencer: { id: string } | null; embajador: { id: string } | null; vendor: { id: string } | null },
    venta: VentaParaRegla | null | undefined,
  ): Promise<{
    pct: { influencer?: number; embajador?: number; vendor?: number };
    fijos: { influencer?: number; embajador?: number; vendor?: number };
    reglas: { influencer?: string; embajador?: string; vendor?: string };
  }> {
    const vacio = { pct: {}, fijos: {}, reglas: {} };
    if (!venta || !this.reglas) return vacio;
    const mapa = await this.reglas
      .ajustesParaCadena({
        tenantId,
        codeIds: [cadena.influencer?.id, cadena.embajador?.id, cadena.vendor?.id],
        venta,
      })
      .catch(() => new Map<string, AjusteDeRegla>());
    const out: {
      pct: { influencer?: number; embajador?: number; vendor?: number };
      fijos: { influencer?: number; embajador?: number; vendor?: number };
      reglas: { influencer?: string; embajador?: string; vendor?: string };
    } = { pct: {}, fijos: {}, reglas: {} };
    for (const rol of ['influencer', 'embajador', 'vendor'] as const) {
      const id = cadena[rol]?.id;
      const a = id ? mapa.get(id) : undefined;
      if (!a) continue;
      out.reglas[rol] = a.reglaId;
      if (a.fijo != null) out.fijos[rol] = a.fijo;
      else if (a.pct != null) out.pct[rol] = a.pct;
    }
    return out;
  }

  /** NUEVA / RENOVACION / UPGRADE de un cobro (ver `ReglasDeComisionService`). */
  async tipoDeVentaDelCobro(tenantId: string, tx: string | null | undefined, fecha: Date) {
    if (!this.reglas) return 'NUEVA' as const;
    return this.reglas.tipoDeVentaDelCobro(tenantId, tx, fecha).catch(() => 'NUEVA' as const);
  }

  /** La venta que leen las reglas de colaborador, armada desde el negocio. */
  async ventaParaReglas(tenantId: string, tx: string | null | undefined, fecha: Date): Promise<VentaParaRegla | null> {
    if (!this.reglas) return null;
    const t = await this.prisma.tenant
      .findUnique({ where: { id: tenantId }, select: { planPeriodicity: true, planId: true } })
      .catch(() => null);
    return {
      fecha,
      tipo: await this.tipoDeVentaDelCobro(tenantId, tx, fecha),
      periodicidad: t?.planPeriodicity ?? null,
      planId: t?.planId ?? null,
    };
  }

  /**
   * SUPER_ADMIN entra al panel /affiliate de un influencer/embajador como
   * si fuera el dueño. Mismo patrón que `tenants.impersonate`: firma un
   * JWT con `impersonatedBy` y devuelve el user para que el frontend lo
   * guarde en sesión. El acceso queda registrado en logs por ese campo.
   */
  async impersonateAffiliate(codeId: string, superAdminId: string) {
    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: {
        id: true,
        code: true,
        ownerName: true,
        ownerEmail: true,
        ownerUserId: true,
        role: true,
      },
    });
    if (!code) throw new NotFoundException('Código no encontrado');

    // Auto-sanar: si el código no tiene usuario vinculado pero YA existe una
    // cuenta afiliado con el email del owner (creada pero nunca linkeada por
    // una invitación que falló), la vinculamos al vuelo. Si NO hay cuenta, el
    // admin debe crearla con el botón "Contraseña" (🔑) primero.
    let ownerUserId = code.ownerUserId;
    if (!ownerUserId) {
      const byEmail = code.ownerEmail
        ? await this.prisma.user.findUnique({
            where: { email: code.ownerEmail.toLowerCase().trim() },
            select: { id: true, role: true },
          })
        : null;
      if (byEmail && byEmail.role.startsWith('AFFILIATE_')) {
        await this.prisma.referralCode.update({
          where: { id: code.id },
          data: { ownerUserId: byEmail.id },
        });
        ownerUserId = byEmail.id;
        this.logger.log(
          `Auto-vinculado ReferralCode ${code.code} → user ${byEmail.id} (${code.ownerEmail}) al impersonar.`,
        );
      } else {
        throw new BadRequestException(
          'Este afiliado todavía no tiene cuenta de acceso. Usá el botón "Contraseña" para crearle una y luego entrá al panel.',
        );
      }
    }

    const owner = await this.prisma.user.findUnique({
      where: { id: ownerUserId },
      select: { id: true, email: true, fullName: true, role: true, tenantId: true, isActive: true },
    });
    if (!owner || !owner.isActive) {
      throw new BadRequestException('El usuario del afiliado no está activo.');
    }
    if (!owner.role.startsWith('AFFILIATE_')) {
      throw new BadRequestException(
        'El usuario vinculado al código no es un afiliado.',
      );
    }

    const payload = {
      sub: owner.id,
      email: owner.email,
      role: owner.role,
      tenantId: owner.tenantId,
      impersonatedBy: superAdminId,
    };
    const accessToken = this.jwt.sign(payload);

    return {
      accessToken,
      user: {
        id: owner.id,
        email: owner.email,
        fullName: owner.fullName,
        role: owner.role,
        tenantId: owner.tenantId,
      },
      affiliate: {
        codeId: code.id,
        code: code.code,
        ownerName: code.ownerName,
        ownerEmail: code.ownerEmail,
        role: code.role,
      },
    };
  }

  /**
   * Slugify del nombre del afiliado para link corto `/ref/<slug>`.
   * Cae al `code` lowercase si el slug ideal está tomado o queda vacío.
   */
  private slugify(input: string): string {
    return input
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
  }

  private async allocateSlug(ownerName: string, fallbackCode: string): Promise<string> {
    const base = this.slugify(ownerName) || fallbackCode.toLowerCase();
    let candidate = base;
    let suffix = 2;
    // Probamos hasta 50 variantes: nombre, nombre-2, nombre-3, ...
    // Si todas chocan, caemos al lowercase del código (siempre único).
    while (await this.prisma.referralCode.findUnique({ where: { slug: candidate } })) {
      candidate = `${base}-${suffix++}`;
      if (suffix > 50) {
        candidate = fallbackCode.toLowerCase();
        if (!(await this.prisma.referralCode.findUnique({ where: { slug: candidate } }))) {
          return candidate;
        }
        candidate = `${fallbackCode.toLowerCase()}-${Date.now().toString(36).slice(-4)}`;
        break;
      }
    }
    return candidate;
  }

  /**
   * Resuelve `/ref/<slug>` → ReferralCode + loguea visita (UTM, referer,
   * país, IP). Si el slug no matchea, igual loguea con referralCodeId=null
   * para análisis de slugs rotos / phishing-like.
   */
  async resolveBySlug(
    slug: string,
    ctx: {
      utmSource?: string;
      utmMedium?: string;
      utmCampaign?: string;
      userAgent?: string;
      referer?: string;
      country?: string;
      ip?: string;
    },
  ) {
    const clean = (slug || '').toLowerCase().trim().slice(0, 80);
    if (!clean) throw new BadRequestException('slug required');

    const select = {
      id: true,
      code: true,
      slug: true,
      ownerName: true,
      isActive: true,
      approvedAt: true,
      role: true,
      campaign: { select: { id: true, name: true, status: true } },
    } as const;

    // 1) Buscar por slug (el caso normal).
    let code = await this.prisma.referralCode.findUnique({
      where: { slug: clean },
      select,
    });

    // 2) Fallback: si alguien comparte el código (uppercase) como URL en vez
    // del slug, lo aceptamos. También cubre registros legacy sin slug seteado.
    if (!code) {
      code = await this.prisma.referralCode.findUnique({
        where: { code: clean.toUpperCase() },
        select,
      });
    }

    // 3) Ruta ANTERIOR del afiliado. El slug es la ruta real, no un
    // redirector: al cambiarla, los enlaces ya repartidos morían con 404.
    // Acá se recuperan — mismo código, misma atribución, misma visita.
    if (!code) {
      const alias = await this.prisma.referralSlugAlias.findUnique({
        where: { slug: clean },
        select: { referralCodeId: true },
      });
      if (alias) {
        code = await this.prisma.referralCode.findUnique({
          where: { id: alias.referralCodeId },
          select,
        });
      }
    }

    // Loguear visita siempre (incluso si slug no existe) — fire-and-forget.
    this.prisma.referralVisit
      .create({
        data: {
          slug: clean,
          referralCodeId: code?.id ?? null,
          ip: ctx.ip?.slice(0, 60) ?? null,
          userAgent: ctx.userAgent?.slice(0, 500) ?? null,
          country: ctx.country?.slice(0, 8) ?? null,
          referer: ctx.referer?.slice(0, 1000) ?? null,
          utmSource: ctx.utmSource?.slice(0, 80) ?? null,
          utmMedium: ctx.utmMedium?.slice(0, 80) ?? null,
          utmCampaign: ctx.utmCampaign?.slice(0, 80) ?? null,
        },
      })
      .catch((err) => {
        this.logger.warn(`Failed to log ReferralVisit for slug=${clean}: ${err.message}`);
      });

    if (!code) throw new NotFoundException('slug not found');
    return code;
  }

  /**
   * Setea o limpia el slug custom del código. SUPER_ADMIN only.
   * Si slug = null, vuelve a lowercase(code) para mantener invariante
   * "todo código tiene slug usable".
   */
  async setSlug(id: string, newSlug: string | null) {
    const target = await this.prisma.referralCode.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('code not found');

    // Vacío = volver a la ruta por defecto (el código en minúsculas).
    const pedido = (newSlug ?? '').trim() || target.code.toLowerCase();

    // El admin SÍ puede usar una ruta reservada y bajar del mínimo de 3: a
    // veces necesita dejar exactamente la que el afiliado ya repartió.
    // La anterior queda como alias y los enlaces viejos siguen funcionando.
    const finalSlug = await cambiarSlugConAlias(this.prisma, {
      codeId: id,
      slugActual: target.slug,
      nuevo: pedido,
      permitirReservados: true,
      minimo: 1,
    });

    return this.prisma.referralCode.findUnique({ where: { id } }).then(
      (r) => r ?? { ...target, slug: finalSlug },
    );
  }

  /**
   * Cron diario que reconcilia comisiones recurrentes. Defensa en
   * profundidad por si el webhook Hotmart no llegó en algún ciclo
   * (problemas de red, payload distinto, etc).
   *
   * 2026-06-06 (bug item 7): la lógica anterior asumía que toda renovación
   * era mensual (cutoff de 28 días sobre priceMonthly). Con los 4 planes
   * de periodicidad (Mensual / Trimestral / Semestral / Anual) eso
   * generaba comisiones falsas mes a mes para clientes con plan trimestral
   * o más largo, aunque Hotmart NO había confirmado un nuevo pago.
   *
   * Nueva lógica:
   *   1. ReferralUse PAYING/ACTIVE con tenant ACTIVE.
   *   2. Disparamos SOLO si `tenant.currentPeriodEnd` AVANZÓ después de la
   *      última Commission — eso señala que Hotmart confirmó una nueva
   *      renovación (cualquiera sea la periodicidad).
   *   3. Si Hotmart NO mandó el webhook (la razón de existir este cron),
   *      `currentPeriodEnd` igual avanzó porque la reconciliación de
   *      Hotmart o un PATCH manual la movió.
   *   4. La comisión se calcula sobre `priceMonthly` como fallback — el
   *      monto real lo pondría el webhook directo. Documentado abajo.
   */
  /**
   * Cron diario que promueve commissions PENDING → APPROVED después
   * de 30 días de hold. Antes solo se promovía cuando un SUPER_ADMIN
   * abría `/admin/commissions` (única call-site de `payouts()`). Sin
   * esto, el panel del afiliado siempre mostraba $0 disponible y
   * `/admin/payouts/ready-to-pay` nunca tenía a nadie.
   *
   * Fix audit 2026-06-07.
   *
   * 2026-12-12: ya no suelta «lo vencido hasta este instante» sino lo que
   * vence en el DÍA de hoy (Bogotá), y solo desde las 9:00 — ver
   * `limiteDeDesbloqueo` y el caso del corte del 15-dic. El disparo que de
   * verdad cuenta es el tick horario de `CutoffService.runCutoffTick`, que
   * además mete lo soltado en su corte en la misma pasada. Este cron (3 AM UTC
   * = 22:00 Bogotá) queda de respaldo: a esa hora el tope es el mismo que a
   * las 9, así que no suelta nada distinto. Las RETAINED, REJECTED, ADJUSTMENT
   * y las habilitadas a mano no se tocan: solo se mira `status = PENDING`.
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async promotePendingToApproved() {
    // Sin parámetro `now` a propósito: el paquete `cron` llama al método del
    // @Cron pasándole su `onComplete` como primer argumento.
    const limite = limiteDeDesbloqueo(new Date());
    const res = await this.prisma.commission.updateMany({
      where: {
        status: 'PENDING',
        // P3 2026-07-02: desbloquea por availableAt (= pago Hotmart + 15d).
        // Fallback legacy (availableAt null): createdAt + 15d.
        OR: [
          { availableAt: { lt: limite } },
          {
            availableAt: null,
            createdAt: { lt: new Date(limite.getTime() - COMMISSION_HOLD_DAYS * 86400000) },
          },
        ],
      },
      data: { status: 'APPROVED' as CommissionStatus },
    });
    if (res.count > 0) {
      this.logger.log(
        `promotePendingToApproved: ${res.count} commissions PENDING → APPROVED`,
      );
    }
  }

  // DESACTIVADO 2026-07-16 (comisiones fantasma / dinero): este cron creaba
  // comisiones de RENOVACIÓN por CALENDARIO — solo miraba `currentPeriodEnd > now`
  // + una ventana de meses, SIN verificar un pago real de Hotmart. Cuando
  // `currentPeriodEnd` se empujaba al futuro sin cobro (healStaleCharge, acciones
  // manuales de admin, drift de la fecha de próximo cobro de Hotmart), fabricaba
  // comisiones de renovaciones que nunca se cobraron (Birria Leon, Buenos Diaz,
  // Mykoz, &N Coffee, Cocoa...). El webhook de Hotmart YA genera la comisión de
  // renovación en cada cobro VERIFICADO (activatePurchase → generateCommissions*,
  // dedup por transacción), así que este reconciliador de calendario es redundante
  // y solo introducía falsos positivos. Regla del negocio: comisión SOLO con pago
  // validado por Hotmart. Se quita el @Cron (ya no se agenda). NO reactivar sin
  // gating por transacción Hotmart real del ciclo.
  async reconcileRecurringCommissions() {
    const now = new Date();

    const candidates = await this.prisma.referralUse.findMany({
      where: {
        status: { in: ['PAYING', 'ACTIVE'] },
        tenantId: { not: null },
        tenant: {
          status: 'ACTIVE',
          currentPeriodEnd: { gt: now },
        },
        // Un código de afiliado DESACTIVADO no debe seguir devengando
        // comisiones nuevas. Esto sostiene el borrado-con-anulación: al
        // desactivar el código, el cron deja de generarle comisiones.
        referralCode: { isActive: true },
      },
      include: {
        referralCode: {
          select: {
            id: true,
            commissionPercent: true,
            role: true,
            parentCodeId: true,
          },
        },
        tenant: {
          select: {
            currentPeriodEnd: true,
            planPeriodicity: true,
            subscriptionPriceUsd: true,
            lastChargeAt: true,
            whiteLabelId: true,
            plan: { select: { priceMonthly: true } },
          },
        },
      },
    });

    // FIXED_ONCE (Sellea): esas marcas pagan comisión ÚNICA en el primer cobro;
    // el cron recurrente NO debe generarles NADA. Precomputamos sus whiteLabelIds
    // una sola vez → skip O(1) por tenant, sin query por-candidato.
    const fixedOnceWlIds = await this.fixedOnceWhiteLabelIds();

    // Un negocio es UNA venta: de sus registros solo cuenta el de quien vendió
    // (`elegirUsoQueVendio`). El parent-use del influencer —del que cuelga su
    // indirecta— también es PAYING y antes se procesaba como si fuera suyo: le
    // pagaba su % completo además de la indirecta (Birria León, MOTILART).
    const ROLES_QUE_VENDEN = new Set(['INFLUENCER', 'AMBASSADOR', 'VENDOR']);
    const quienVendio = new Map<string, string>();
    {
      const porNegocio = new Map<string, typeof candidates>();
      for (const u of candidates) {
        if (!u.tenantId) continue;
        const lista = porNegocio.get(u.tenantId) ?? [];
        lista.push(u);
        porNegocio.set(u.tenantId, lista);
      }
      for (const [tid, us] of porNegocio) {
        const elegido = elegirUsoQueVendio(us);
        if (elegido) quienVendio.set(tid, elegido.id);
      }
    }

    let created = 0;
    for (const use of candidates) {
      if (
        use.tenantId &&
        ROLES_QUE_VENDEN.has(use.referralCode.role) &&
        quienVendio.get(use.tenantId) !== use.id
      )
        continue;
      const cpeDate = use.tenant?.currentPeriodEnd;
      if (!cpeDate) continue;
      if (!use.tenantId) continue;
      // Marca de pago único → sin comisión recurrente. Ya cobró su monto fijo.
      if (use.tenant?.whiteLabelId && fixedOnceWlIds.has(use.tenant.whiteLabelId))
        continue;
      const months = bundleMonths(use.tenant?.planPeriodicity ?? null);
      // Base = precio REAL pagado en Hotmart (subscriptionPriceUsd) si lo
      // tenemos, sino el canónico del bundle (68/150/278/500). NUNCA
      // priceMonthly × meses. Fuente única: getCommissionBase.
      const price = await this.recalc.getCommissionBase(
        use.tenant?.subscriptionPriceUsd ?? null,
        use.tenant?.planPeriodicity ?? null,
      );
      if (price <= 0) continue;

      // FIX 2026-06-15 (bug comisiones diarias): el guard viejo comparaba
      // currentPeriodEnd (una fecha FUTURA) contra last.createdAt (reciente).
      // La condición casi nunca se cumplía mientras la suscripción seguía
      // activa → este cron diario creaba UNA comisión POR DÍA. El UNIQUE
      // constraint no lo frena en prod (no aplicado / periodKey insuficiente
      // para bundles multi-mes).
      //
      // Dedup correcto: por CICLO DE FACTURACIÓN. Si ya existe cualquier
      // comisión para este (use, recipient) creada dentro del ciclo actual
      // [currentPeriodEnd − bundleMonths, currentPeriodEnd] — incluida la del
      // webhook — NO generamos otra. Cubre Mensual/Trimestral/Semestral/Anual
      // y no depende del UNIQUE constraint.
      // FIX 2026-07-17 (Bug trimestral "cobrado" otra vez el mes siguiente):
      // la ventana de dedup toma la MÁS AMPLIA (fecha más temprana) entre
      // "cobro real − 2d" (lastChargeAt) y "currentPeriodEnd − bundleMonths".
      // Tomar la más amplia evita la comisión FANTASMA en los dos escenarios:
      //  (a) currentPeriodEnd se desalinea hacia adelante (días de gracia,
      //      UPDATE_CHARGE_DATE, edición manual) → la ventana vieja saltaba por
      //      encima de la comisión real; ahora lastChargeAt−2d la incluye.
      //  (b) lastChargeAt se bumpea SIN cobro real (reactivación manual,
      //      PURCHASE_COMPLETE sin approved_date, redelivery de Stripe) → ahora
      //      currentPeriodEnd−bundleMonths alcanza la comisión real del ciclo.
      // En ambos, la ventana amplia SÍ contiene la comisión real → no duplica.
      // Tradeoff consciente: sesga a NO duplicar. Si un webhook se perdió Y
      // alguien movió la fecha a mano, la comisión de ese ciclo puede no crearse
      // aquí y quedar para reconciliación manual (preferible a una fantasma).
      const lastCharge = use.tenant?.lastChargeAt ?? null;
      const byPeriodEnd = new Date(cpeDate);
      byPeriodEnd.setMonth(byPeriodEnd.getMonth() - months);
      const byLastCharge = lastCharge
        ? new Date(lastCharge.getTime() - 2 * 86400000)
        : byPeriodEnd;
      const periodStart =
        byLastCharge < byPeriodEnd ? byLastCharge : byPeriodEnd;

      // FIX 2026-09-01 (Motilart 3er cobro sin comisión): la fecha de negocio del
      // ciclo = fecha del cobro real (lastChargeAt). Es la que identifica a QUÉ
      // ciclo pertenece la comisión y de la que sale el periodKey (mes de
      // devengamiento). Antes se usaba `monthKey()` = mes en que CORRE el código:
      // una comisión insertada tarde (backfill/reconciliación) para un ciclo viejo
      // se estampaba con el mes de HOY, y eso (a) chocaba en la UNIQUE con el ciclo
      // actual y (b) su createdAt reciente hacía creer que el ciclo actual ya
      // estaba cubierto → el cobro nuevo se saltaba. Caso real: la comisión de
      // julio de Motilart se insertó el 30-ago con periodKey '2026-08' → el cobro
      // del 22-ago no generó comisión por ambas razones.
      const cycleBusinessDate = use.tenant?.lastChargeAt ?? null;
      const cyclePeriodKey = monthKey(cycleBusinessDate ?? undefined);

      // Helper: crea una comisión para `recipientCodeId` en este ciclo si no
      // existe ya. Dedup por el CICLO al que pertenece la comisión
      // (businessDate ≥ inicio de ciclo), NO por createdAt (que es cuándo se
      // insertó la fila y puede ser mucho posterior). Filas legacy sin
      // businessDate caen al criterio viejo (createdAt) para no re-duplicarlas.
      const ensureCommission = async (recipientCodeId: string, amount: number) => {
        if (amount <= 0) return;
        // Dedup por (negocio, beneficiario), no por registro: el webhook cuelga
        // la indirecta de un parent-use aparte y el split del vendedor cuelga
        // todo del registro del vendedor. Mirar solo `use.id` no veía esas filas
        // y pagaba dos veces el mismo ciclo (fix 2026-06-16, ahora para todas).
        const existing = await this.prisma.commission.findFirst({
          where: {
            recipientCodeId,
            referralUse: { tenantId: use.tenantId },
            OR: [
              { businessDate: { gte: periodStart } },
              { businessDate: null, createdAt: { gte: periodStart } },
            ],
          },
          select: { id: true },
        });
        if (existing) return;
        try {
          await this.prisma.commission.create({
            data: {
              referralUseId: use.id,
              amount,
              status: 'PENDING',
              recipientCodeId,
              periodKey: cyclePeriodKey,
              // P3 2026-07-02: desbloqueo 15d después del pago real en Hotmart.
              // GUARD B6/R4: clamp si lastChargeAt está viejo (este cron dead
              // usaba la fecha del 1er cobro → availableAt fantasma).
              availableAt: holdReleaseFrom(use.tenant?.lastChargeAt),
              // businessDate CONGELA la fecha del cobro (igual que el webhook), para
              // que el panel y el dedup por ciclo lean la misma verdad durable.
              businessDate: cycleBusinessDate ?? undefined,
            },
          });
          created += 1;
        } catch (e: any) {
          if (e?.code === 'P2002') {
            this.logger.warn(
              `reconcileRecurringCommissions: skip dup (useId=${use.id}, recipientCodeId=${recipientCodeId}, periodKey=${cyclePeriodKey})`,
            );
            return;
          }
          throw e;
        }
      };

      if (!ROLES_QUE_VENDEN.has(use.referralCode.role)) {
        // Registro que no es de venta (p. ej. SOCIO): su % sobre la base, como
        // siempre.
        const pct = await this.resolveExceptionPercent(
          use.tenantId,
          use.referralCode.id,
          Number(use.referralCode.commissionPercent ?? COMMISSION_DEFAULTS.ambassadorPct),
        );
        await ensureCommission(use.referralCode.id, round2mod((price * pct) / 100));
        continue;
      }

      // Venta: el reparto es el del motor (`computeExpectedCommissionRows`):
      // directa de quien vendió, indirecta (5 %) del influencer si vendió su
      // embajador, y el reparto del vendedor según el modo del negocio. Si la
      // cadena que ve el motor no sale de ESTE registro, no se adivina.
      const { chain, rows } = await this.computeExpectedCommissionRows(use.tenantId, price);
      if (chain.sourceCodeId !== use.referralCode.id) continue;
      for (const row of rows) {
        await ensureCommission(row.recipientCodeId, row.amount);
      }
    }

    if (created > 0) {
      this.logger.log(`Reconciled recurring commissions: created=${created}`);
    }
  }

  /** Resuelve la marca blanca dueña de un afiliado nuevo: prioridad al padre
   *  (sub-afiliado hereda la marca de su embajador/influencer), luego al admin
   *  que lo crea (user.whiteLabelId), y por último cae a "Clubify" (registro
   *  público sin contexto de marca). Mantiene los referidos aislados por marca. */
  private async resolveAffiliateWhiteLabelId(opts: {
    user?: AuthUser;
    parentWhiteLabelId?: string | null;
  }): Promise<string | null> {
    if (opts.parentWhiteLabelId) return opts.parentWhiteLabelId;
    if (opts.user?.whiteLabelId) return opts.user.whiteLabelId;
    const clubify = await this.prisma.whiteLabel.findFirst({
      where: { slug: 'clubify' },
      select: { id: true },
    });
    return clubify?.id ?? null;
  }

  /**
   * URL base para los links del afiliado (share `/ref/...`, login) SEGÚN LA MARCA
   * dueña del código — nunca Clubify por defecto. Antes estos links usaban
   * `process.env.APP_URL` hardcodeado (soyclubify.com) para todas las marcas, así
   * que Sellea entregaba a sus afiliados enlaces `soyclubify.com/ref/...` y
   * `soyclubify.com/login`, delatando la plataforma (fuga de marca blanca).
   * Usa el dominio propio de la marca (`WhiteLabel.domain`) vía `brandBaseUrl`.
   */
  private async brandShareBaseUrl(
    whiteLabelId: string | null | undefined,
  ): Promise<string> {
    const fallback = process.env.APP_URL ?? 'https://soyclubify.com';
    if (!whiteLabelId) return fallback;
    const wl = await this.prisma.whiteLabel.findUnique({
      where: { id: whiteLabelId },
      select: BRAND_DOMAIN_SELECT,
    });
    return brandBaseUrl(wl, fallback);
  }

  async createCode(dto: CreateReferralDto, host?: string | null) {
    if (!dto.fullName || !dto.email || !dto.whatsapp) {
      throw new BadRequestException('fullName, email and whatsapp required');
    }
    // Email único global a través de todos los roles de afiliado.
    // Si ya existe en ReferralCode (cualquier role) o en User
    // con role AFFILIATE_*, lanza 409. Permite que 2 personas
    // con el mismo nombre se registren, pero no con el mismo correo.
    const { cuentaExistente } = await this.assertUniqueAffiliateEmail(dto.email, {
      permitirCuentaNoAfiliada: true,
    });
    let code = codeGen();
    while (await this.prisma.referralCode.findUnique({ where: { code } })) {
      code = codeGen();
    }
    const cleanSource = dto.source?.trim().slice(0, 60) || null;
    const slug = await this.allocateSlug(dto.fullName, code);
    // Marca por HOST (Origin/Referer): el código del negocio nace bajo la marca
    // de SU dominio (Sellea en app.selleala.com), NO bajo Clubify. Antes este
    // endpoint público (/refer) siempre caía a Clubify → un negocio de Sellea
    // que refería generaba comisiones DE CLUBIFY (leak). Fix 2026-08-27.
    const brand = await this.resolveSignupBrandByHost(host);
    const whiteLabelId = await this.resolveAffiliateWhiteLabelId({
      parentWhiteLabelId: brand?.id ?? null,
    });
    // COMISIÓN FIJA (Sellea): un negocio-cliente que se auto-registra en /refer
    // cobra el monto fijo 'negocio' ($30) UNA sola vez. Se guarda en el código
    // para distinguirlo de un influencer creado por el admin (que cae al monto
    // por rol). Solo si su marca está en modo FIXED_ONCE; cualquier otra marca
    // (incl. Clubify) → null → comportamiento normal (% recurrente).
    const fixedCommissionUsd =
      (await this.getBrandCommissionMode(brand?.slug)) === 'FIXED_ONCE'
        ? await this.getBrandFixedAmount(brand?.slug, 'negocio')
        : null;
    const referral = await this.prisma.referralCode.create({
      data: {
        code,
        slug,
        ownerName: dto.fullName,
        ownerEmail: dto.email,
        ownerWhatsapp: dto.whatsapp,
        commissionPercent: dto.commissionPercent ?? COMMISSION_DEFAULTS.ambassadorPct,
        fixedCommissionUsd,
        source: cleanSource,
        whiteLabelId,
      },
    });

    // Si el aplicante tipeó password, auto-creamos cuenta AFFILIATE_INFLUENCER
    // así puede entrar inmediatamente a /login. Si falla (email duplicado,
    // etc), no rompemos la creación del referralCode — admin lo arregla.
    //
    // PERO si ya tenía cuenta (un dueño de negocio, por ejemplo) NO se toca:
    // `inviteAffiliate` REASIGNA la contraseña, y hacerlo aquí le robaría su
    // cuenta a alguien que solo quería recomendar. Entra con la de siempre, y
    // ve su código en `GET /referrals/me`, que ya admite TENANT_OWNER.
    let createdAccount = false;
    if (!cuentaExistente && dto.password && dto.password.trim().length >= 8) {
      const inviteResult = await this.auth
        .inviteAffiliate({
          email: dto.email,
          fullName: dto.fullName,
          role: 'AFFILIATE_INFLUENCER',
          referralCodeId: referral.id,
          phone: dto.whatsapp,
          presetPassword: dto.password.trim(),
        })
        .catch(() => null);
      createdAccount = !!inviteResult?.password;
    }

    // Brand-aware: el link nace bajo el dominio de la marca dueña del código
    // (Sellea → selleala.com), nunca soyclubify.com. Ver brandShareBaseUrl.
    const appUrl = await this.brandShareBaseUrl(referral.whiteLabelId);
    return {
      ...referral,
      shareLink: `${appUrl}/ref/${slug}`,
      legacyShareLink: `${appUrl}/?ref=${code}`,
      // Si creamos cuenta, el frontend muestra el CTA "Entrar al panel".
      accountReady: createdAccount,
      // Ya tenía cuenta: el panel le dice que entre con su contraseña de
      // siempre, en vez de dejarle esperando una que nunca se le mandó.
      yaTeniaCuenta: !!cuentaExistente,
    };
  }

  async list(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    return this.prisma.referralCode.findMany({
      // Aislamiento por marca.
      where: user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {},
      include: {
        uses: {
          include: {
            tenant: { select: { brandName: true, status: true } },
            commissions: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Devuelve los códigos del usuario autenticado (matcheando por email),
   * sus usos y comisiones, listos para el panel /app/referrals.
   */
  /** Términos de comisión de la marca del dominio (para pintar el dashboard del
   *  negocio Y la página pública /refer). Resuelto por Origin/Referer, no por
   *  user.whiteLabelId (el dueño del negocio no lo lleva en el token — va por su
   *  tenant). fixedOnce=false = marca normal (% recurrente). */
  async referralTermsForHost(host?: string | null) {
    const brand = await this.resolveSignupBrandByHost(host);
    const fixedOnce =
      (await this.getBrandCommissionMode(brand?.slug)) === 'FIXED_ONCE';
    if (!fixedOnce) return { fixedOnce: false as const };
    return {
      fixedOnce: true as const,
      negocioAmount: await this.getBrandFixedAmount(brand?.slug, 'negocio'),
      influencerAmount: await this.getBrandFixedAmount(brand?.slug, 'influencer'),
      embajadorAmount: await this.getBrandFixedAmount(brand?.slug, 'embajador'),
    };
  }

  async listMine(user: AuthUser, host?: string | null) {
    const terms = await this.referralTermsForHost(host);
    if (!user.email)
      return { codes: [], totals: { signedUp: 0, converted: 0, paidUsd: 0, pendingUsd: 0 }, terms };

    const codes = await this.prisma.referralCode.findMany({
      where: { ownerEmail: user.email },
      include: {
        uses: {
          include: {
            tenant: { select: { brandName: true, status: true } },
            commissions: true,
          },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Brand-aware: cada código puede pertenecer a una marca distinta; su link de
    // compartir usa el dominio de SU marca (Sellea → selleala.com), nunca Clubify.
    const fallbackUrl = process.env.APP_URL ?? 'https://soyclubify.com';
    const wlIds = [
      ...new Set(codes.map((c) => c.whiteLabelId).filter((x): x is string => !!x)),
    ];
    const baseByWl = new Map<string, string>();
    if (wlIds.length) {
      const wls = await this.prisma.whiteLabel.findMany({
        where: { id: { in: wlIds } },
        select: { id: true, ...BRAND_DOMAIN_SELECT },
      });
      for (const w of wls) baseByWl.set(w.id, brandBaseUrl(w, fallbackUrl));
    }
    const baseFor = (wlId: string | null) =>
      (wlId && baseByWl.get(wlId)) || fallbackUrl;

    let signedUp = 0;
    let converted = 0;
    let paidUsd = 0;
    let pendingUsd = 0;

    const enriched = codes.map((c) => {
      const uses = c.uses ?? [];
      signedUp += uses.length;
      converted += uses.filter((u) => u.status === 'PAYING' || u.status === 'ACTIVE').length;
      for (const u of uses) {
        for (const com of u.commissions ?? []) {
          // FIX 2026-06-16 (#14/#37): definición canónica única —
          // pending = (PENDING+APPROVED) con amount − amountPaid;
          // paid = amountPaid real (cubre pagos parciales). RETAINED y
          // REJECTED quedan fuera de ambos totales.
          if (com.status === 'REJECTED' || com.status === 'RETAINED') continue;
          const amount = Number(com.amount);
          const paid = Number(com.amountPaid);
          paidUsd += paid;
          if (com.status === 'PENDING' || com.status === 'APPROVED') {
            pendingUsd += Math.max(0, amount - paid);
          }
        }
      }
      return {
        id: c.id,
        code: c.code,
        commissionPercent: Number(c.commissionPercent),
        isActive: c.isActive,
        createdAt: c.createdAt,
        shareLink: `${baseFor(c.whiteLabelId)}/?ref=${c.code}`,
        usesCount: uses.length,
        convertedCount: uses.filter((u) => u.status === 'PAYING' || u.status === 'ACTIVE').length,
        uses: uses.map((u) => ({
          id: u.id,
          status: u.status,
          createdAt: u.createdAt,
          convertedAt: u.convertedAt,
          tenantBrand: u.tenant?.brandName ?? null,
          tenantStatus: u.tenant?.status ?? null,
          commissionsTotal: (u.commissions ?? []).reduce((s, x) => s + Number(x.amount), 0),
        })),
      };
    });

    return {
      codes: enriched,
      totals: {
        signedUp,
        converted,
        paidUsd: Math.round(paidUsd * 100) / 100,
        pendingUsd: Math.round(pendingUsd * 100) / 100,
      },
      terms,
    };
  }

  async getByCode(code: string) {
    const r = await this.prisma.referralCode.findUnique({
      where: { code },
      include: {
        uses: {
          include: {
            tenant: { select: { brandName: true, status: true } },
            commissions: true,
          },
        },
      },
    });
    if (!r) throw new NotFoundException();
    return r;
  }

  async createCommission(useId: string, amount: number) {
    // SUPER_ADMIN manual create. Necesitamos resolver el recipientCodeId
    // del use para que el UNIQUE constraint funcione. Sin él, la
    // commission queda con (null, null, null) y no dedupa.
    const use = await this.prisma.referralUse.findUnique({
      where: { id: useId },
      select: { referralCodeId: true },
    });
    return this.prisma.commission.create({
      data: {
        referralUseId: useId,
        amount,
        status: 'PENDING',
        recipientCodeId: use?.referralCodeId ?? null,
        periodKey: monthKey(),
      },
    });
  }

  /**
   * Una comisión ANULADA no pertenece a ningún corte: no se va a transferir.
   *
   * El enganche a corte ocurre UNA vez y nunca se vuelve a revisar, así que la
   * que se anula DESPUÉS de engancharse se queda pegada inflando el total.
   * Pasó con los duplicados de Tubiñez ($7.50) y Delizzibo ($6.80): el corte
   * del 15-08 decía $343.15 cuando la transferencia fue de $303.85.
   *
   * Solo se tocan cortes ABIERTOS. Uno cerrado es contabilidad hecha y no se
   * reescribe, aunque tenga una anulada dentro.
   */
  private async desengancharAnuladas(
    where: Prisma.CommissionWhereInput,
  ): Promise<number> {
    const abiertos = await this.prisma.payoutBatch.findMany({
      where: { status: 'OPEN' },
      select: { id: true },
    });
    if (abiertos.length === 0) return 0;
    const res = await this.prisma.commission.updateMany({
      where: {
        ...where,
        status: CommissionStatus.REJECTED,
        payoutBatchId: { in: abiertos.map((x) => x.id) },
      },
      data: { payoutBatchId: null },
    });
    return res.count;
  }

  async setCommissionStatus(
    id: string,
    status: CommissionStatus,
    opts: { cascade?: boolean } = {},
  ) {
    const updated = await this.prisma.commission.update({
      where: { id },
      data: {
        status,
        paidAt: status === 'PAID' ? new Date() : null,
        // FIX 2026-06-16 (review #4): marcar PAID también sincroniza
        // paymentStatus. amountPaid=amount se setea abajo (no se puede
        // auto-referenciar la columna en un update). Sin esto, "pagado"
        // (= Σ amountPaid) y la contabilidad mostraban $0.
        ...(status === 'PAID' ? { paymentStatus: 'PAID' as const } : {}),
      },
      select: { id: true, status: true, referralUseId: true, periodKey: true },
    });
    if (status === 'PAID') {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "Commission" SET "amountPaid" = "amount" WHERE id = $1`,
        id,
      );
    }

    // #4 (2026-06-16) CASCADA POR VENTA: al rechazar, anulamos también las
    // comisiones hermanas del MISMO cobro (mismo referralUse + periodKey →
    // influencer/embajador/5% indirecto/vendedor). Una venta cancelada no
    // debe dejar comisiones colgadas de los otros actores. Solo cuando
    // periodKey != null (las legacy se rechazan individualmente para no
    // barrer ciclos distintos del mismo use). PAID nunca se toca.
    let cascaded = 0;
    if (
      opts.cascade !== false &&
      status === 'REJECTED' &&
      updated.periodKey != null
    ) {
      const res = await this.prisma.commission.updateMany({
        where: {
          referralUseId: updated.referralUseId,
          periodKey: updated.periodKey,
          id: { not: updated.id },
          status: { in: ['PENDING', 'APPROVED'] },
        },
        data: { status: 'REJECTED' },
      });
      cascaded = res.count;
    }

    if (status === 'REJECTED') {
      await this.desengancharAnuladas(
        updated.periodKey != null
          ? {
              OR: [
                { id: updated.id },
                {
                  referralUseId: updated.referralUseId,
                  periodKey: updated.periodKey,
                },
              ],
            }
          : { id: updated.id },
      );
    }

    return { ...updated, cascaded };
  }

  async setCommissionNotes(
    id: string,
    patch: { notes?: string | null; markContacted?: boolean },
  ) {
    return this.prisma.commission.update({
      where: { id },
      data: {
        notes: patch.notes ?? undefined,
        clientContactedAt:
          patch.markContacted === true ? new Date() : patch.markContacted === false ? null : undefined,
      },
    });
  }

  /** Edición MANUAL de la FECHA de negocio (columna FECHA del panel). La fuente
   *  de verdad de la compra es EXTERNA (capturas del dueño); la fecha real no es
   *  derivable de la DB (ver auditoría 2026-08-14), así que el super admin la
   *  corrige acá. Acepta 'YYYY-MM-DD' (se guarda a las 12:00 America/Bogota =
   *  17:00 UTC, para que el día calendario no se corra) o null (revierte a la
   *  heurística). A diferencia del backfill, ESTE camino SÍ puede sobrescribir
   *  (es corrección manual del dueño). */
  async setCommissionBusinessDate(id: string, dateStr: string | null) {
    let businessDate: Date | null = null;
    if (dateStr) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr).trim());
      if (!m) throw new BadRequestException('Fecha inválida (usa YYYY-MM-DD)');
      businessDate = new Date(`${m[1]}-${m[2]}-${m[3]}T17:00:00.000Z`);
      if (isNaN(businessDate.getTime())) {
        throw new BadRequestException('Fecha inválida');
      }
    }
    const row = await this.prisma.commission.update({
      where: { id },
      data: { businessDate },
      select: { id: true, businessDate: true },
    });
    return { ok: true, id: row.id, businessDate: row.businessDate };
  }

  /**
   * Leaderboard: agrega por afiliado (matcheado por email del code), suma
   * inscritos / conversiones / revenue generado / comisiones pagadas y
   * pendientes. Ordenado por conversiones desc.
   */
  async leaderboard(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    const codes = await this.prisma.referralCode.findMany({
      // #7/#38 (2026-06-16): excluir afiliados eliminados (soft-delete
      // isActive=false) del ranking. Antes el leaderboard los seguía
      // mostrando y los seguía rankeando.
      // Aislamiento por marca.
      where: {
        isActive: true,
        ...(user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {}),
      },
      include: {
        uses: {
          include: { commissions: true },
        },
      },
    });

    type Row = {
      ownerName: string;
      ownerEmail: string;
      ownerWhatsapp: string;
      codes: string[];
      totalReferrals: number;
      paidConversions: number;
      commissionsPaidUsd: number;
      commissionsPendingUsd: number;
      revenueGeneratedUsd: number;
    };

    const map = new Map<string, Row>();
    for (const c of codes) {
      const key = c.ownerEmail.toLowerCase();
      const row = map.get(key) ?? {
        ownerName: c.ownerName,
        ownerEmail: c.ownerEmail,
        ownerWhatsapp: c.ownerWhatsapp,
        codes: [],
        totalReferrals: 0,
        paidConversions: 0,
        commissionsPaidUsd: 0,
        commissionsPendingUsd: 0,
        revenueGeneratedUsd: 0,
      };
      row.codes.push(c.code);
      row.totalReferrals += c.uses.length;
      for (const u of c.uses) {
        if (u.status === 'PAYING' || u.status === 'ACTIVE') row.paidConversions++;
        for (const com of u.commissions) {
          const amt = Number(com.amount);
          row.revenueGeneratedUsd += amt;
          if (com.status === 'PAID') row.commissionsPaidUsd += amt;
          else if (com.status === 'PENDING' || com.status === 'APPROVED')
            row.commissionsPendingUsd += amt;
        }
      }
      map.set(key, row);
    }

    const round = (n: number) => Math.round(n * 100) / 100;
    return Array.from(map.values())
      .map((r) => ({
        ...r,
        commissionsPaidUsd: round(r.commissionsPaidUsd),
        commissionsPendingUsd: round(r.commissionsPendingUsd),
        revenueGeneratedUsd: round(r.revenueGeneratedUsd),
      }))
      .sort((a, b) => {
        if (b.paidConversions !== a.paidConversions)
          return b.paidConversions - a.paidConversions;
        if (b.totalReferrals !== a.totalReferrals)
          return b.totalReferrals - a.totalReferrals;
        return b.commissionsPaidUsd - a.commissionsPaidUsd;
      });
  }

  // ============================================================
  //              FASE 4 — Admin: dashboard + listas
  // ============================================================

  /**
   * Resumen global del módulo. Agrega TODO lo que necesita el tab
   * "Resumen" del admin: KPIs, top campañas, top influencers, top
   * embajadores, breakdown por estado de comisiones.
   */
  async adminSummary(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    // Agregados de comisiones — los hacemos en SQL (groupBy + aggregate)
    // en lugar de cargar TODA la tabla a memoria. A 100k+ commissions el
    // findMany() previo bloqueaba el dashboard.
    const oneMonthAgo = new Date(Date.now() - 30 * 86400_000);
    const oneMonthAgoMs = oneMonthAgo.getTime();
    // Aislamiento por marca: códigos por whiteLabelId, comisiones/uses vía el
    // tenant del referido, campañas vía su influencer dueño. Sin marca en
    // sesión → default Clubify (NO "ver todo": antes con wlId null este panel
    // mostraba campañas/códigos de TODAS las marcas → Clubify veía Sellea).
    const scope = await resolveBrandScope(this.prisma, user.whiteLabelId);
    const brand = brandWhiteLabelWhere(scope);
    const hasBrand = Object.keys(brand).length > 0;
    const codeWhere = hasBrand ? brand : {};
    const commWhere = hasBrand ? { referralUse: { tenant: brand } } : {};
    const useWhere = hasBrand ? { tenant: brand } : {};
    const campWhere = hasBrand ? { ownerCode: brand } : {};
    const [campaigns, codes, uses, commByStatus, mrrAgg] = await Promise.all([
      this.prisma.campaign.findMany({
        where: campWhere,
        include: {
          ownerCode: { include: { uses: { include: { commissions: true } } } },
          codes: { include: { uses: { include: { commissions: true } } } },
        },
      }),
      this.prisma.referralCode.findMany({ where: { isActive: true, ...codeWhere } }),
      // Incluimos commissions embebidas en el use para evitar un segundo
      // findMany() sobre toda la tabla — los agregados por code/socio se
      // calculan en memoria sobre estas listas locales.
      this.prisma.referralUse.findMany({
        where: useWhere,
        include: {
          referralCode: { select: { role: true, ownerName: true, code: true } },
          commissions: {
            select: { amount: true, status: true, referralUseId: true },
          },
        },
      }),
      this.prisma.commission.groupBy({
        by: ['status'],
        where: commWhere,
        _sum: { amount: true },
      }),
      this.prisma.commission.aggregate({
        where: {
          createdAt: { gte: oneMonthAgo },
          status: { not: 'REJECTED' },
          ...commWhere,
        },
        _sum: { amount: true },
      }),
    ]);

    const round = (n: number) => Math.round(n * 100) / 100;
    const sumFor = (status: string) =>
      Number(commByStatus.find((r) => r.status === status)?._sum.amount ?? 0);
    const commPaidUsd = sumFor('PAID');
    const commApprovedUsd = sumFor('APPROVED');
    const commPendingUsd = sumFor('PENDING');
    const commRejectedUsd = sumFor('REJECTED');
    const mrrUsd = Number(mrrAgg._sum.amount ?? 0);

    const activeUses = uses.filter((u) => u.status === 'PAYING' || u.status === 'ACTIVE');
    const churnedUses = uses.filter((u) => u.status === 'CHURNED');
    const trialUses = uses.filter((u) => u.status === 'SIGNED_UP');

    const influencerCount = codes.filter((c) => c.role === 'INFLUENCER').length;
    const ambassadorCount = codes.filter((c) => c.role === 'AMBASSADOR').length;

    // Top campañas por MRR generado (últimos 30d).
    const campaignRows = campaigns.map((camp) => {
      const allUses = [
        ...camp.ownerCode.uses,
        ...camp.codes.flatMap((c) => c.uses),
      ];
      const recentMrr = allUses
        .flatMap((u) => u.commissions)
        .filter(
          (c) =>
            c.status !== 'REJECTED' &&
            new Date(c.createdAt).getTime() >= oneMonthAgoMs,
        )
        .reduce((s, c) => s + Number(c.amount), 0);
      return {
        id: camp.id,
        name: camp.name,
        ownerCode: camp.ownerCode.code,
        ownerName: camp.ownerCode.ownerName,
        status: camp.status,
        ambassadors: camp.codes.length,
        activeClients: allUses.filter((u) => u.status === 'PAYING' || u.status === 'ACTIVE').length,
        mrrUsd: round(recentMrr),
      };
    });

    // Top influencers/embajadores por revenue total generado.
    type CodeAgg = {
      code: string;
      ownerName: string;
      role: string;
      activeClients: number;
      totalClients: number;
      revenueUsd: number;
    };
    const codeAggMap = new Map<string, CodeAgg>();
    for (const u of uses) {
      if (u.referralCode.role === 'SOCIO') continue;
      const key = u.referralCode.code;
      const row = codeAggMap.get(key) ?? {
        code: u.referralCode.code,
        ownerName: u.referralCode.ownerName,
        role: u.referralCode.role,
        activeClients: 0,
        totalClients: 0,
        revenueUsd: 0,
      };
      row.totalClients += 1;
      if (u.status === 'PAYING' || u.status === 'ACTIVE') row.activeClients += 1;
      // Las commissions vienen embebidas en el include de `uses`.
      const revenue = u.commissions
        .filter((c) => c.status !== 'REJECTED')
        .reduce((s, c) => s + Number(c.amount), 0);
      row.revenueUsd += revenue;
      codeAggMap.set(key, row);
    }
    const codeAgg = Array.from(codeAggMap.values()).map((r) => ({
      ...r,
      revenueUsd: round(r.revenueUsd),
      // Conversión: % de inscritos que terminaron pagando.
      conversionRate:
        r.totalClients > 0 ? Math.round((r.activeClients / r.totalClients) * 1000) / 10 : 0,
    }));
    const topInfluencers = codeAgg
      .filter((r) => r.role === 'INFLUENCER')
      .sort((a, b) => b.revenueUsd - a.revenueUsd)
      .slice(0, 5);
    const topAmbassadors = codeAgg
      .filter((r) => r.role === 'AMBASSADOR')
      .sort((a, b) => b.revenueUsd - a.revenueUsd)
      .slice(0, 5);

    // Comisión socio: suma de comisiones del use cuyo code tiene role=SOCIO.
    const socioRows = uses.filter((u) => u.referralCode.role === 'SOCIO');
    let socioPaidUsd = 0;
    let socioPendingUsd = 0;
    for (const u of socioRows) {
      for (const c of u.commissions) {
        const a = Number(c.amount);
        if (c.status === 'PAID') socioPaidUsd += a;
        else if (c.status === 'PENDING' || c.status === 'APPROVED') socioPendingUsd += a;
      }
    }

    return {
      kpis: {
        activeCampaigns: campaigns.filter((c) => c.status === 'ACTIVE').length,
        totalCampaigns: campaigns.length,
        influencerCount,
        ambassadorCount,
        totalReferredClients: uses.filter((u) => u.referralCode.role !== 'SOCIO').length,
        activeClients: activeUses.filter((u) => u.referralCode.role !== 'SOCIO').length,
        churnedClients: churnedUses.filter((u) => u.referralCode.role !== 'SOCIO').length,
        trialClients: trialUses.filter((u) => u.referralCode.role !== 'SOCIO').length,
        mrrUsd: round(mrrUsd),
        commPaidUsd: round(commPaidUsd),
        commPendingUsd: round(commPendingUsd + commApprovedUsd),
        commRejectedUsd: round(commRejectedUsd),
        socioPaidUsd: round(socioPaidUsd),
        socioPendingUsd: round(socioPendingUsd),
        netoEmpresaUsd: 0, // placeholder; F5 calcula real
      },
      topCampaigns: campaignRows
        .sort((a, b) => b.mrrUsd - a.mrrUsd)
        .slice(0, 5),
      topInfluencers,
      topAmbassadors,
    };
  }

  /**
   * Réplica de las 3 guardas de `impersonateAffiliate`, para que los listados
   * puedan decirle al frontend por qué "→ Panel" NO va a funcionar en esa fila
   * en vez de dejar que el clic reviente con un 400 sin contexto.
   * Devuelve null cuando se puede entrar. (2026-08-17)
   */
  private impersonateBlockReason(c: {
    ownerUserId: string | null;
    ownerUser: { isActive: boolean; role: string } | null;
  }): 'NO_ACCOUNT' | 'INACTIVE' | 'NOT_AFFILIATE' | null {
    if (!c.ownerUserId) return 'NO_ACCOUNT';
    if (!c.ownerUser || !c.ownerUser.isActive) return 'INACTIVE';
    if (!String(c.ownerUser.role).startsWith('AFFILIATE_')) return 'NOT_AFFILIATE';
    return null;
  }

  async listInfluencers(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const codes = await this.prisma.referralCode.findMany({
      // #7 (2026-06-16): no listar influencers eliminados (isActive=false).
      // Aislamiento por marca: cada Master Admin ve solo los suyos.
      where: {
        role: 'INFLUENCER',
        isActive: true,
        ...(user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {}),
      },
      include: {
        ownerOfCampaign: true,
        // Para saber si "→ Panel" es viable en esta fila (ver
        // impersonateBlockReason).
        ownerUser: { select: { isActive: true, role: true } },
        ambassadors: { select: { id: true, isActive: true } },
        uses: { include: { commissions: true } },
        // FIX 2026-06-16 (review): paid/pending del influencer deben incluir
        // su 5% INDIRECTO (comisiones cuyo recipientCodeId = este influencer
        // pero el use pertenece al embajador). Antes solo sumábamos las de
        // sus clientes directos (c.uses) → sub-reportaba.
        receivedCommissions: {
          select: { id: true, status: true, amount: true, amountPaid: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return codes.map((c) => {
      const directUses = c.uses;
      const directActive = directUses.filter(
        (u) => u.status === 'PAYING' || u.status === 'ACTIVE',
      ).length;
      // Unión por id: directas (de c.uses — captura las legacy con
      // recipientCodeId=null) + indirectas/directas-con-recipient (de
      // receivedCommissions). Dedup por id para no doble-contar las directas
      // que aparecen en ambas.
      const byId = new Map<string, { status: string; amount: any; amountPaid: any }>();
      for (const u of directUses) for (const com of u.commissions) byId.set(com.id, com);
      for (const com of c.receivedCommissions) byId.set(com.id, com);
      const allComm = Array.from(byId.values());
      // FIX 2026-06-16 (#14/#37): definición canónica — paid = amountPaid
      // real; pending = (PENDING+APPROVED) con amount − amountPaid.
      const paid = allComm
        .filter((x) => x.status !== 'REJECTED')
        .reduce((s, x) => s + Number(x.amountPaid), 0);
      const pending = allComm
        .filter((x) => x.status === 'PENDING' || x.status === 'APPROVED')
        .reduce((s, x) => s + Math.max(0, Number(x.amount) - Number(x.amountPaid)), 0);
      return {
        id: c.id,
        code: c.code,
        // El panel deja editar la ruta corta `/ref/<slug>`; sin este campo el
        // editor no sabria que enlace esta reemplazando. Los embajadores ya
        // lo devolvian, los influencers no.
        slug: c.slug ?? c.code.toLowerCase(),
        ownerName: c.ownerName,
        ownerEmail: c.ownerEmail,
        ownerWhatsapp: c.ownerWhatsapp,
        commissionPercent: Number(c.commissionPercent),
        isActive: c.isActive,
        campaignName: c.ownerOfCampaign?.name ?? null,
        // Por qué "→ Panel" no es viable en esta fila (null = sí lo es). Sin
        // esto el frontend ofrecía el botón en TODAS y el clic reventaba con
        // un 400 crudo. (2026-08-17)
        impersonateBlock: this.impersonateBlockReason(c),
        ambassadorsCount: c.ambassadors.filter((a) => a.isActive).length,
        directClients: directUses.length,
        directActiveClients: directActive,
        paidUsd: Math.round(paid * 100) / 100,
        pendingUsd: Math.round(pending * 100) / 100,
        createdAt: c.createdAt,
      };
    });
  }

  /**
   * Summary de visitas en /ref/<slug> (últimos N días). Agrega por slug
   * (matcheado o no a un ReferralCode) con conteos de visitas y unique
   * UAs aproximadas (proxy de "clicks únicos"). El conversion rate se
   * calcula contra ReferralUses cuyo viaSlug coincide.
   */
  async visitsSummary(user: AuthUser, days = 30) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const since = new Date(Date.now() - days * 86400_000);

    // AISLAMIENTO POR MARCA: visitas/conversiones solo de los códigos de la
    // marca del admin (ReferralVisit y ReferralUse cuelgan de referralCode, que
    // tiene whiteLabelId). Default a Clubify (nunca "ver todo").
    const scope = await resolveBrandScope(this.prisma, user.whiteLabelId);
    const brandWhere = brandWhiteLabelWhere(scope);
    const brandCodeWhere = Object.keys(brandWhere).length
      ? { referralCode: brandWhere }
      : {};

    const [visits, uses] = await Promise.all([
      this.prisma.referralVisit.findMany({
        where: { createdAt: { gte: since }, ...brandCodeWhere },
        include: {
          referralCode: { select: { code: true, ownerName: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.referralUse.findMany({
        where: { createdAt: { gte: since }, viaSlug: { not: null }, ...brandCodeWhere },
        select: { viaSlug: true, status: true },
      }),
    ]);

    type Row = {
      slug: string;
      code: string | null;
      ownerName: string | null;
      visits: number;
      uniqueUAs: number;
      signups: number;
      conversions: number;
    };
    const map = new Map<string, Row & { uaSet: Set<string> }>();
    for (const v of visits) {
      const row =
        map.get(v.slug) ??
        ({
          slug: v.slug,
          code: v.referralCode?.code ?? null,
          ownerName: v.referralCode?.ownerName ?? null,
          visits: 0,
          uniqueUAs: 0,
          signups: 0,
          conversions: 0,
          uaSet: new Set<string>(),
        } satisfies Row & { uaSet: Set<string> });
      row.visits += 1;
      if (v.userAgent) row.uaSet.add(v.userAgent.slice(0, 100));
      map.set(v.slug, row);
    }
    for (const u of uses) {
      if (!u.viaSlug) continue;
      const row = map.get(u.viaSlug);
      if (!row) continue;
      row.signups += 1;
      if (u.status === 'PAYING' || u.status === 'ACTIVE') row.conversions += 1;
    }
    const rows = Array.from(map.values())
      .map(({ uaSet, ...rest }) => ({ ...rest, uniqueUAs: uaSet.size }))
      .sort((a, b) => b.visits - a.visits);

    return {
      days,
      totals: {
        visits: rows.reduce((s, r) => s + r.visits, 0),
        signups: rows.reduce((s, r) => s + r.signups, 0),
        conversions: rows.reduce((s, r) => s + r.conversions, 0),
      },
      rows,
    };
  }

  async listAmbassadors(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const codes = await this.prisma.referralCode.findMany({
      // #7 (2026-06-16): no listar embajadores eliminados (isActive=false).
      // Aislamiento por marca: cada Master Admin ve solo los suyos.
      where: {
        role: 'AMBASSADOR',
        isActive: true,
        ...(user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {}),
      },
      include: {
        parentCode: { select: { code: true, ownerName: true } },
        campaign: { select: { name: true } },
        // Ídem listInfluencers: gate del botón "→ Panel".
        ownerUser: { select: { isActive: true, role: true } },
        uses: { include: { commissions: true } },
        // FASE B1: counters de vendedores activos por embajador, para
        // la columna "Vendedores" del tab AmbassadorsTab.
        childVendors: { select: { id: true, isActive: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return codes.map((c) => {
      const allComm = c.uses.flatMap((u) => u.commissions);
      // FIX 2026-06-16 (#14/#37): definición canónica — paid = amountPaid
      // real; pending = (PENDING+APPROVED) con amount − amountPaid.
      const paid = allComm
        .filter((x) => x.status !== 'REJECTED')
        .reduce((s, x) => s + Number(x.amountPaid), 0);
      const pending = allComm
        .filter((x) => x.status === 'PENDING' || x.status === 'APPROVED')
        .reduce((s, x) => s + Math.max(0, Number(x.amount) - Number(x.amountPaid)), 0);
      // Si AMBASSADOR no tiene parentCode (parentCodeId=null) → es un
      // "Embajador Directo Empresa" — reporta a la empresa, no a un
      // influencer. Mismo % de comisión que un embajador normal pero el
      // 5% indirecto no va a nadie (queda en la empresa).
      const isCompanyDirect = c.parentCodeId == null;
      const activeVendorsCount = c.childVendors.filter((v) => v.isActive).length;
      return {
        id: c.id,
        code: c.code,
        slug: c.slug ?? c.code.toLowerCase(),
        ownerName: c.ownerName,
        ownerEmail: c.ownerEmail,
        ownerWhatsapp: c.ownerWhatsapp,
        commissionPercent: Number(c.commissionPercent),
        isActive: c.isActive,
        approvedAt: c.approvedAt,
        parentCode: c.parentCode?.code ?? null,
        parentName: c.parentCode?.ownerName ?? null,
        campaignName: c.campaign?.name ?? null,
        // Mismo motivo que en listInfluencers: gate del botón "→ Panel".
        impersonateBlock: this.impersonateBlockReason(c),
        isCompanyDirect,
        clients: c.uses.length,
        activeClients: c.uses.filter((u) => u.status === 'PAYING' || u.status === 'ACTIVE').length,
        paidUsd: Math.round(paid * 100) / 100,
        pendingUsd: Math.round(pending * 100) / 100,
        createdAt: c.createdAt,
        // FASE B1 — vendor module flags
        allowVendors: Boolean(c.allowVendors),
        maxCommissionPercent: c.maxCommissionPercent
          ? Number(c.maxCommissionPercent)
          : 25,
        vendorsCount: c.childVendors.length,
        activeVendorsCount,
      };
    });
  }

  /**
   * #12 (2026-06-16): admin modifica/resetea la contraseña de un afiliado
   * (influencer / embajador / vendedor / socio) ya existente. Devuelve las
   * credenciales para compartir. Delega en auth (fuente única del hashing).
   */
  async setAffiliatePassword(
    user: AuthUser,
    codeId: string,
    newPassword: string,
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    return this.auth.setAffiliatePasswordByCode(codeId, newPassword);
  }

  /**
   * #3 (2026-06-16): lista de VENDEDORES activos para el selector de
   * "Asignación a Embajador / Influencer". Un vendedor cuelga de un embajador
   * (o influencer) vía parentEmbajadorCodeId; lo incluimos como contexto para
   * que el admin sepa de quién depende cada vendedor.
   */
  async listVendors(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const codes = await this.prisma.referralCode.findMany({
      // Aislamiento por marca: cada Master Admin ve solo los suyos.
      where: {
        role: 'VENDOR',
        isActive: true,
        ...(user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {}),
      },
      include: {
        parentEmbajadorCode: { select: { code: true, ownerName: true, role: true } },
        campaign: { select: { name: true } },
        uses: { select: { id: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return codes.map((c) => ({
      id: c.id,
      code: c.code,
      slug: c.slug ?? c.code.toLowerCase(),
      ownerName: c.ownerName,
      ownerEmail: c.ownerEmail,
      ownerWhatsapp: c.ownerWhatsapp,
      commissionPercent: Number(c.commissionPercent),
      isActive: c.isActive,
      // De quién depende el vendedor (embajador o influencer padre).
      parentCode: c.parentEmbajadorCode?.code ?? null,
      parentName: c.parentEmbajadorCode?.ownerName ?? null,
      parentRole: c.parentEmbajadorCode?.role ?? null,
      campaignName: c.campaign?.name ?? null,
      clients: c.uses.length,
      activeClients: c.uses.filter(
        (u) => u.status === 'PAYING' || u.status === 'ACTIVE',
      ).length,
      createdAt: c.createdAt,
    }));
  }

  /**
   * Crea o invita un "Embajador Directo Empresa" — un AMBASSADOR sin
   * influencer parent (parentCodeId=null, campaignId=null). Gana
   * comisión sobre sus propios referidos (igual que un embajador normal),
   * pero el 5% indirecto no va a nadie porque no tiene parent — queda
   * en la empresa.
   *
   * Diferencia con SOCIO: el SOCIO gana 10% sobre TODA venta del sistema
   * sin importar qué código se use. El Embajador Directo Empresa solo
   * gana sobre los clientes que él mismo refirió.
   */
  async createCompanyDirectAmbassador(
    user: AuthUser,
    dto: {
      fullName: string;
      email: string;
      whatsapp: string;
      commissionPercent?: number;
      customCode?: string;
      // #37 (2026-06-16): password directo opcional (ver createInfluencer).
      password?: string;
      country?: string;
    },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    if (!dto.fullName?.trim() || !dto.email?.trim() || !dto.whatsapp?.trim()) {
      throw new BadRequestException('fullName, email y whatsapp son requeridos');
    }
    const presetPassword = dto.password?.trim() || undefined;
    if (presetPassword && presetPassword.length < 8) {
      throw new BadRequestException('La contraseña debe tener al menos 8 caracteres');
    }
    const email = dto.email.trim().toLowerCase();

    // Email único global: no permite ningún ReferralCode (cualquier role)
    // ni User AFFILIATE_* con el mismo email.
    await this.assertUniqueAffiliateEmail(email);

    // Generar código único + slug a partir del nombre
    let code = dto.customCode?.trim().toUpperCase();
    if (code) {
      if (!/^[A-Z0-9]{4,16}$/.test(code)) {
        throw new BadRequestException(
          'customCode debe tener 4-16 caracteres A-Z 0-9',
        );
      }
      const codeDup = await this.prisma.referralCode.findUnique({
        where: { code },
      });
      if (codeDup) throw new BadRequestException(`Código "${code}" ya está en uso`);
    } else {
      code = codeGen();
      while (await this.prisma.referralCode.findUnique({ where: { code } })) {
        code = codeGen();
      }
    }

    const slug = await this.allocateSlug(dto.fullName, code);
    const created = await this.prisma.referralCode.create({
      data: {
        code,
        slug,
        ownerName: dto.fullName.trim(),
        ownerEmail: email,
        ownerWhatsapp: dto.whatsapp.trim(),
        country: dto.country?.trim() || null,
        commissionPercent: dto.commissionPercent ?? COMMISSION_DEFAULTS.ambassadorPct,
        role: 'AMBASSADOR',
        whiteLabelId: await this.resolveAffiliateWhiteLabelId({ user }),
        parentCodeId: null,
        campaignId: null,
        approvedAt: new Date(), // pre-aprobado (no requiere flow de approval)
        source: 'company_direct',
      },
    });

    // Invitar al embajador con su panel propio (mismo flujo que un embajador
    // normal, pero scoped a sus propios datos sin parent influencer).
    const invite = await this.auth
      .inviteAffiliate({
        email,
        fullName: dto.fullName.trim(),
        role: 'AFFILIATE_AMBASSADOR',
        referralCodeId: created.id,
        phone: dto.whatsapp.trim(),
        presetPassword,
      })
      .catch((err) => {
        this.logger.warn(
          `inviteAffiliate falló para ${email}: ${(err as Error).message}`,
        );
        return null;
      });

    const appUrl = await this.brandShareBaseUrl(created.whiteLabelId);
    const credentials = invite?.password
      ? { email, password: invite.password, loginUrl: '/login' }
      : null;
    return {
      ...created,
      shareLink: `${appUrl}/ref/${slug}`,
      isCompanyDirect: true,
      credentials,
    };
  }

  /**
   * #36 (2026-06-16): crear un INFLUENCER directamente desde la empresa.
   * Antes los influencers se creaban como titulares de una Campaña; ahora
   * que se eliminó esa sección (#10), el super admin los crea directo acá.
   * Mismo patrón que createCompanyDirectAmbassador pero role=INFLUENCER y
   * usuario AFFILIATE_INFLUENCER. Sin campaña.
   */
  async createInfluencer(
    user: AuthUser,
    dto: {
      fullName: string;
      email: string;
      whatsapp: string;
      commissionPercent?: number;
      customCode?: string;
      // #37 (2026-06-16): el admin puede fijar la contraseña al crear, así
      // el influencer entra de inmediato sin esperar el email de invitación.
      // Si viene vacía, se cae al flow tradicional (email de reset).
      password?: string;
      country?: string;
    },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    if (!dto.fullName?.trim() || !dto.email?.trim() || !dto.whatsapp?.trim()) {
      throw new BadRequestException('fullName, email y whatsapp son requeridos');
    }
    const presetPassword = dto.password?.trim() || undefined;
    if (presetPassword && presetPassword.length < 8) {
      throw new BadRequestException('La contraseña debe tener al menos 8 caracteres');
    }
    const email = dto.email.trim().toLowerCase();
    await this.assertUniqueAffiliateEmail(email);

    let code = dto.customCode?.trim().toUpperCase();
    if (code) {
      if (!/^[A-Z0-9]{4,16}$/.test(code)) {
        throw new BadRequestException(
          'customCode debe tener 4-16 caracteres A-Z 0-9',
        );
      }
      const codeDup = await this.prisma.referralCode.findUnique({
        where: { code },
      });
      if (codeDup) throw new BadRequestException(`Código "${code}" ya está en uso`);
    } else {
      code = codeGen();
      while (await this.prisma.referralCode.findUnique({ where: { code } })) {
        code = codeGen();
      }
    }

    const slug = await this.allocateSlug(dto.fullName, code);
    const created = await this.prisma.referralCode.create({
      data: {
        code,
        slug,
        ownerName: dto.fullName.trim(),
        ownerEmail: email,
        ownerWhatsapp: dto.whatsapp.trim(),
        country: dto.country?.trim() || null,
        commissionPercent: dto.commissionPercent ?? COMMISSION_DEFAULTS.influencerPct,
        role: 'INFLUENCER',
        whiteLabelId: await this.resolveAffiliateWhiteLabelId({ user }),
        parentCodeId: null,
        campaignId: null,
        approvedAt: new Date(),
        source: 'company_direct',
      },
    });

    let invite: Awaited<ReturnType<typeof this.auth.inviteAffiliate>> | null = null;
    try {
      invite = await this.auth.inviteAffiliate({
        email,
        fullName: dto.fullName.trim(),
        role: 'AFFILIATE_INFLUENCER',
        referralCodeId: created.id,
        phone: dto.whatsapp.trim(),
        presetPassword,
      });
    } catch (err) {
      // Si la invitación falla, NO dejamos un código huérfano sin acceso (bug
      // histórico: el código quedaba creado pero sin usuario → "→ Panel"
      // fallaba para siempre). Borramos el código recién creado y devolvemos
      // el error real para que el admin lo corrija (ej. email en conflicto).
      await this.prisma.referralCode
        .delete({ where: { id: created.id } })
        .catch(() => null);
      this.logger.warn(
        `inviteAffiliate (influencer) falló para ${email}: ${(err as Error).message} — código ${created.code} revertido.`,
      );
      throw err instanceof HttpException
        ? err
        : new BadRequestException(
            `No se pudo crear el acceso del influencer: ${(err as Error).message}`,
          );
    }

    const appUrl = await this.brandShareBaseUrl(created.whiteLabelId);
    // Si el admin fijó password, devolvemos las credenciales para que las
    // copie/comparta una sola vez (no se guardan en plain text).
    const credentials = invite?.password
      ? { email, password: invite.password, loginUrl: '/login' }
      : null;
    return { ...created, shareLink: `${appUrl}/ref/${slug}`, credentials };
  }

  async listClients(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const uses = await this.prisma.referralUse.findMany({
      // Aislamiento por marca: clientes de los negocios de la marca activa.
      where: {
        tenantId: { not: null },
        ...(user.whiteLabelId
          ? { tenant: { whiteLabelId: user.whiteLabelId } }
          : {}),
      },
      include: {
        tenant: {
          select: {
            brandName: true,
            status: true,
            currentPeriodEnd: true,
            plan: { select: { name: true } },
          },
        },
        referralCode: {
          select: { code: true, ownerName: true, role: true, parentCode: { select: { code: true, ownerName: true } } },
        },
        commissions: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return uses
      .filter((u) => u.referralCode.role !== 'SOCIO')
      .map((u) => ({
        id: u.id,
        tenantBrand: u.tenant?.brandName ?? '—',
        tenantStatus: u.tenant?.status ?? '—',
        plan: u.tenant?.plan?.name ?? '—',
        currentPeriodEnd: u.tenant?.currentPeriodEnd ?? null,
        attribution: {
          role: u.referralCode.role,
          code: u.referralCode.code,
          ownerName: u.referralCode.ownerName,
          parentCode: u.referralCode.parentCode?.code ?? null,
          parentName: u.referralCode.parentCode?.ownerName ?? null,
        },
        status: u.status,
        signedUpAt: u.createdAt,
        convertedAt: u.convertedAt,
        commissionsCount: u.commissions.length,
        commissionsTotalUsd:
          Math.round(
            u.commissions.reduce((s, c) => s + Number(c.amount), 0) * 100,
          ) / 100,
      }));
  }

  /**
   * GET configuración del módulo. Lee los Setting keys
   * `referrals.*` y los devuelve con defaults.
   */
  async getConfig(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const keys = [
      'referrals.socioCodeId',
      'referrals.indirectPercent',
      'referrals.defaultInfluencerPercent',
      'referrals.defaultAmbassadorPercent',
      'referrals.holdDays',
      'referrals.minPayoutUsd',
      'referrals.notifyPaymentFailed',
      'referrals.notifyChurn',
      'referrals.allowInfluencerCreatesAmbassadors',
      'referrals.requireAmbassadorApproval',
      'referrals.notifyChannel',
    ];
    const rows = await this.prisma.setting.findMany({ where: { key: { in: keys } } });
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const socioId = map.get('referrals.socioCodeId') ?? '';
    const socio = socioId
      ? await this.prisma.referralCode.findUnique({
          where: { id: socioId },
          select: { id: true, code: true, ownerName: true, commissionPercent: true, role: true },
        })
      : null;
    // Modo de comisión de la MARCA del admin (por user.whiteLabelId, no por
    // Origin: robusto tanto si entra por su dominio como si un platform-owner
    // la administra). En FIXED_ONCE (Sellea) el panel debe mostrar montos
    // fijos en USD, no porcentajes. Las demás marcas → null (siguen con %).
    const commissionMode = await this.getBrandCommissionModeByWhiteLabelId(
      user.whiteLabelId ?? null,
    );
    const brandSlug = await this.slugForWhiteLabelId(user.whiteLabelId ?? null);
    const fixed =
      commissionMode === 'FIXED_ONCE'
        ? {
            negocio: await this.getBrandFixedAmount(brandSlug, 'negocio'),
            influencer: await this.getBrandFixedAmount(brandSlug, 'influencer'),
            embajador: await this.getBrandFixedAmount(brandSlug, 'embajador'),
          }
        : null;
    return {
      socioCodeId: socioId,
      socio,
      commissionMode,
      fixed,
      indirectPercent: Number(
        map.get('referrals.indirectPercent') ?? COMMISSION_DEFAULTS.indirectPct,
      ),
      defaultInfluencerPercent: Number(
        map.get('referrals.defaultInfluencerPercent') ?? COMMISSION_DEFAULTS.influencerPct,
      ),
      defaultAmbassadorPercent: Number(
        map.get('referrals.defaultAmbassadorPercent') ?? COMMISSION_DEFAULTS.ambassadorPct,
      ),
      holdDays: Number(map.get('referrals.holdDays') ?? COMMISSION_HOLD_DAYS),
      minPayoutUsd: Number(map.get('referrals.minPayoutUsd') ?? 0),
      notifyPaymentFailed: map.get('referrals.notifyPaymentFailed') !== 'false',
      notifyChurn: map.get('referrals.notifyChurn') !== 'false',
      allowInfluencerCreatesAmbassadors:
        map.get('referrals.allowInfluencerCreatesAmbassadors') === 'true',
      requireAmbassadorApproval:
        map.get('referrals.requireAmbassadorApproval') === 'true',
      notifyChannel: (map.get('referrals.notifyChannel') ?? 'SMS') as 'SMS' | 'EMAIL' | 'BOTH',
    };
  }

  async setConfig(
    user: AuthUser,
    patch: Partial<{
      socioCodeId: string | null;
      indirectPercent: number;
      defaultInfluencerPercent: number;
      defaultAmbassadorPercent: number;
      holdDays: number;
      minPayoutUsd: number;
      notifyPaymentFailed: boolean;
      notifyChurn: boolean;
      allowInfluencerCreatesAmbassadors: boolean;
      requireAmbassadorApproval: boolean;
      notifyChannel: 'SMS' | 'EMAIL' | 'BOTH';
    }>,
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const upserts: Array<Promise<any>> = [];
    const writeKey = (key: string, value: string | null) => {
      if (value === null) {
        upserts.push(this.prisma.setting.delete({ where: { key } }).catch(() => null));
      } else {
        upserts.push(
          this.prisma.setting.upsert({
            where: { key },
            create: { key, value },
            update: { value },
          }),
        );
      }
    };
    if ('socioCodeId' in patch) writeKey('referrals.socioCodeId', patch.socioCodeId ?? null);
    if ('indirectPercent' in patch)
      writeKey('referrals.indirectPercent', String(patch.indirectPercent ?? COMMISSION_DEFAULTS.indirectPct));
    if ('defaultInfluencerPercent' in patch)
      writeKey('referrals.defaultInfluencerPercent', String(patch.defaultInfluencerPercent ?? COMMISSION_DEFAULTS.influencerPct));
    if ('defaultAmbassadorPercent' in patch)
      writeKey('referrals.defaultAmbassadorPercent', String(patch.defaultAmbassadorPercent ?? COMMISSION_DEFAULTS.ambassadorPct));
    if ('holdDays' in patch) writeKey('referrals.holdDays', String(patch.holdDays ?? COMMISSION_HOLD_DAYS));
    if ('minPayoutUsd' in patch)
      writeKey('referrals.minPayoutUsd', String(patch.minPayoutUsd ?? 0));
    if ('notifyPaymentFailed' in patch)
      writeKey('referrals.notifyPaymentFailed', patch.notifyPaymentFailed ? 'true' : 'false');
    if ('notifyChurn' in patch)
      writeKey('referrals.notifyChurn', patch.notifyChurn ? 'true' : 'false');
    if ('allowInfluencerCreatesAmbassadors' in patch)
      writeKey(
        'referrals.allowInfluencerCreatesAmbassadors',
        patch.allowInfluencerCreatesAmbassadors ? 'true' : 'false',
      );
    if ('requireAmbassadorApproval' in patch)
      writeKey(
        'referrals.requireAmbassadorApproval',
        patch.requireAmbassadorApproval ? 'true' : 'false',
      );
    if ('notifyChannel' in patch)
      writeKey('referrals.notifyChannel', patch.notifyChannel ?? 'SMS');
    await Promise.all(upserts);
    return this.getConfig(user);
  }

  /**
   * Crea o reutiliza el código del Socio (role=SOCIO, 10% global) y le
   * envía la invitación al panel de afiliado. Si ya existe un código
   * SOCIO con ese email, se reutiliza y solo se reenvía el invite.
   */
  async createOrInviteSocio(
    user: AuthUser,
    dto: { fullName: string; email: string; whatsapp: string; commissionPercent?: number; customCode?: string },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const email = dto.email.trim().toLowerCase();
    let code = await this.prisma.referralCode.findFirst({
      where: { ownerEmail: email, role: 'SOCIO' },
    });
    if (!code) {
      // Si NO hay un SOCIO con ese email, validar email único global
      // antes de crear uno nuevo. Si ya existe como INFLUENCER/AMBASSADOR
      // o User AFFILIATE_*, lanza 409.
      await this.assertUniqueAffiliateEmail(email);
      const codeText =
        dto.customCode?.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') ||
        codeGen();
      code = await this.prisma.referralCode.create({
        data: {
          code: codeText,
          slug: codeText.toLowerCase(),
          ownerName: dto.fullName,
          ownerEmail: email,
          ownerWhatsapp: dto.whatsapp,
          commissionPercent: dto.commissionPercent ?? COMMISSION_DEFAULTS.socioPct,
          role: 'SOCIO',
          whiteLabelId: await this.resolveAffiliateWhiteLabelId({ user }),
          approvedAt: new Date(),
        },
      });
    }
    // Setear como socio global activo.
    await this.prisma.setting.upsert({
      where: { key: 'referrals.socioCodeId' },
      create: { key: 'referrals.socioCodeId', value: code.id },
      update: { value: code.id },
    });
    // Invitar
    await this.auth
      .inviteAffiliate({
        email,
        fullName: dto.fullName,
        role: 'AFFILIATE_SOCIO',
        referralCodeId: code.id,
        phone: dto.whatsapp,
      })
      .catch(() => null);
    return code;
  }

  /**
   * Lista embajadores pendientes de aprobación (creados por un influencer
   * con `referrals.requireAmbassadorApproval` = true).
   */
  async listPendingAmbassadors(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    return this.prisma.referralCode.findMany({
      // Aislamiento por marca: solo pendientes de la marca activa.
      where: {
        role: 'AMBASSADOR',
        approvedAt: null,
        ...(user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {}),
      },
      include: {
        parentCode: { select: { code: true, ownerName: true } },
        campaign: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async approveAmbassador(user: AuthUser, id: string) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    return this.prisma.referralCode.update({
      where: { id },
      data: { approvedAt: new Date() },
    });
  }

  async rejectAmbassador(user: AuthUser, id: string) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    // Soft-delete: desactivamos para preservar historial.
    return this.prisma.referralCode.update({
      where: { id },
      data: { isActive: false },
    });
  }

  /**
   * Promueve un embajador a influencer. Solo SUPER_ADMIN. Preserva
   * historial, referidos y comisiones — solo cambia el rol del code +
   * el rol del User vinculado (si existe), y desvincula el parentCode
   * (un influencer no tiene parent — es independiente).
   *
   * Caso de uso: al crear una campaña, el admin elige convertir a un
   * embajador existente en influencer en vez de crear uno desde cero
   * (mantiene los referidos que ya trajo + le da el panel de influencer
   * con permiso para crear embajadores debajo suyo).
   *
   * Idempotente: si ya es influencer, devuelve OK sin tocar nada.
   */
  async promoteAmbassadorToInfluencer(user: AuthUser, codeId: string) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: { id: true, role: true, ownerUserId: true, ownerName: true },
    });
    if (!code) throw new NotFoundException('Afiliado no encontrado');
    if (code.role === 'INFLUENCER') {
      return { ok: true, alreadyInfluencer: true, code };
    }
    // Se puede promover un EMBAJADOR o un VENDEDOR a INFLUENCER de la empresa
    // (influencer titular: panel completo, puede crear sus propios embajadores).
    // 2026-06-15: antes solo AMBASSADOR — ahora también VENDOR (a pedido).
    if (code.role !== 'AMBASSADOR' && code.role !== 'VENDOR') {
      throw new BadRequestException(
        `Solo se pueden promover códigos EMBAJADOR o VENDEDOR (este es ${code.role})`,
      );
    }
    // Transacción: cambiar role del code + desvincular de TODO padre
    // (parentCode del influencer y parentEmbajador del vendedor) + actualizar
    // role del User. Queda como INFLUENCER independiente (de la empresa).
    const updated = await this.prisma.$transaction(async (tx) => {
      const newCode = await tx.referralCode.update({
        where: { id: codeId },
        data: {
          role: 'INFLUENCER',
          parentCodeId: null,
          parentEmbajadorCodeId: null,
        },
      });
      if (code.ownerUserId) {
        await tx.user.update({
          where: { id: code.ownerUserId },
          data: { role: 'AFFILIATE_INFLUENCER' },
        });
      }
      return newCode;
    });
    this.logger.log(
      `${code.role} promoted to INFLUENCER: codeId=${codeId} ownerName="${code.ownerName}" by ${user.email}`,
    );
    return { ok: true, alreadyInfluencer: false, code: updated };
  }

  /**
   * Demote: convierte un INFLUENCER en AMBASSADOR colgándolo de otro
   * INFLUENCER. Preserva los ReferralUse (clientes) del code — siguen
   * apuntando al mismo referralCodeId. Lo que cambia: role del code,
   * parentCodeId, campaignId (al de la campaña del nuevo parent si la
   * tiene) y rol del User vinculado.
   *
   * Validaciones:
   *   - code existe y es INFLUENCER.
   *   - newParentId existe, es INFLUENCER y ≠ codeId.
   *   - code no tiene embajadores hijos activos (sino quedarían colgando
   *     de un AMBASSADOR — modelo inválido).
   *   - code no es titular de Campaign activa (sino quedaría huérfana).
   *
   * Comisiones futuras: el siguiente pago de cada cliente va a generar
   * la indirecta 5% al newParent (antes no había indirecta porque era
   * INFLUENCER independiente).
   */
  async demoteInfluencerToAmbassador(
    user: AuthUser,
    codeId: string,
    newParentId: string,
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    if (!newParentId) throw new BadRequestException('newParentId requerido');
    if (codeId === newParentId) {
      throw new BadRequestException('codeId y newParentId no pueden ser iguales');
    }

    const [code, parent] = await Promise.all([
      this.prisma.referralCode.findUnique({
        where: { id: codeId },
        select: {
          id: true,
          role: true,
          ownerUserId: true,
          ownerName: true,
          ownerOfCampaign: { select: { id: true, name: true, status: true } },
        },
      }),
      this.prisma.referralCode.findUnique({
        where: { id: newParentId },
        select: {
          id: true,
          role: true,
          ownerName: true,
          campaignId: true,
          ownerOfCampaign: { select: { id: true } },
        },
      }),
    ]);
    if (!code) throw new NotFoundException('Code a demote no encontrado');
    if (!parent) throw new NotFoundException('Influencer parent no encontrado');
    if (code.role !== 'INFLUENCER') {
      throw new BadRequestException(
        `Solo se puede demote desde INFLUENCER (este es ${code.role})`,
      );
    }
    if (parent.role !== 'INFLUENCER') {
      throw new BadRequestException(
        `newParent debe ser INFLUENCER (este es ${parent.role})`,
      );
    }
    if (code.ownerOfCampaign && code.ownerOfCampaign.status !== 'FINISHED') {
      throw new BadRequestException(
        `Este influencer es titular de la campaña "${code.ownerOfCampaign.name}" (${code.ownerOfCampaign.status}). ` +
          `Finalizá o transferí la campaña antes de demote.`,
      );
    }
    const childAmbassadors = await this.prisma.referralCode.count({
      where: { parentCodeId: codeId, isActive: true },
    });
    if (childAmbassadors > 0) {
      throw new BadRequestException(
        `Este influencer tiene ${childAmbassadors} embajadores hijos activos. ` +
          `Reasignalos a otro influencer antes de demote.`,
      );
    }

    const targetCampaignId =
      parent.campaignId ?? parent.ownerOfCampaign?.id ?? null;

    const updated = await this.prisma.$transaction(async (tx) => {
      const newCode = await tx.referralCode.update({
        where: { id: codeId },
        data: {
          role: 'AMBASSADOR',
          parentCodeId: newParentId,
          campaignId: targetCampaignId,
        },
      });
      if (code.ownerUserId) {
        await tx.user.update({
          where: { id: code.ownerUserId },
          data: { role: 'AFFILIATE_AMBASSADOR' },
        });
      }
      return newCode;
    });

    this.logger.log(
      `Influencer demoted to AMBASSADOR: codeId=${codeId} ownerName="${code.ownerName}" ` +
        `newParent=${newParentId} (${parent.ownerName}) by ${user.email}`,
    );
    return { ok: true, code: updated };
  }

  /**
   * Reassign: cambia el parentCodeId de un AMBASSADOR a otro INFLUENCER.
   * Preserva los clientes (ReferralUse). Las futuras comisiones indirectas
   * van al nuevo parent. Las históricas (en uses separados del antiguo
   * parent) quedan como están — son pasado consolidado.
   */
  /**
   * Reasignación de un CLIENTE (ReferralUse) a otro código de afiliado.
   * Bloque 4 (2026-06-12). El SUPER_ADMIN puede:
   *   - Mover un ReferralUse de un embajador/influencer a otro.
   *   - Opcionalmente borrar las comisiones futuras PENDING/APPROVED
   *     del afiliado anterior (deleteFuturePending). PAID intacta.
   *   - Las próximas comisiones que se generen lo harán con el nuevo
   *     referralCodeId (cron de reconciliación o webhook Hotmart).
   *
   * Atómica via $transaction. Loggea a AuditLog con metadata completa
   * para trazabilidad regulatoria.
   */
  async reassignReferralUseToCode(
    user: AuthUser,
    referralUseId: string,
    opts: {
      newReferralCodeId: string;
      deleteFuturePending: boolean;
      reason?: string;
    },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    if (!opts.newReferralCodeId) {
      throw new BadRequestException('newReferralCodeId requerido');
    }

    const use = await this.prisma.referralUse.findUnique({
      where: { id: referralUseId },
      select: {
        id: true,
        referralCodeId: true,
        tenantId: true,
        status: true,
        tenant: { select: { brandName: true } },
        referralCode: {
          select: { code: true, ownerName: true, role: true },
        },
      },
    });
    if (!use) throw new NotFoundException('ReferralUse no encontrado');

    const newCode = await this.prisma.referralCode.findUnique({
      where: { id: opts.newReferralCodeId },
      select: { id: true, code: true, ownerName: true, role: true },
    });
    if (!newCode) {
      throw new NotFoundException('Código destino no encontrado');
    }
    if (use.referralCodeId === opts.newReferralCodeId) {
      return { ok: true, alreadyAssigned: true };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // Reasignar el ReferralUse al nuevo código.
      await tx.referralUse.update({
        where: { id: referralUseId },
        data: { referralCodeId: opts.newReferralCodeId },
      });

      let deletedCount = 0;
      if (opts.deleteFuturePending) {
        // Borrar comisiones PENDING/APPROVED del use. PAID se mantiene
        // (histórico cerrado — no se toca). Las próximas comisiones
        // que genere el cron / webhook Hotmart usarán el nuevo
        // referralCodeId vía el path normal de generation.
        const del = await tx.commission.deleteMany({
          where: {
            referralUseId,
            status: { in: ['PENDING', 'APPROVED'] },
            paidAt: null,
          },
        });
        deletedCount = del.count;
      }

      return { deletedCount };
    });

    this.audit.log({
      actorId: user.id,
      tenantId: use.tenantId,
      action: 'referral_use.reassigned',
      resource: `referral_use:${referralUseId}`,
      metadata: {
        tenantBrandName: use.tenant?.brandName ?? null,
        fromCodeId: use.referralCodeId,
        fromCode: use.referralCode?.code ?? null,
        fromOwner: use.referralCode?.ownerName ?? null,
        fromRole: use.referralCode?.role ?? null,
        toCodeId: opts.newReferralCodeId,
        toCode: newCode.code,
        toOwner: newCode.ownerName,
        toRole: newCode.role,
        deletedFutureCommissions: result.deletedCount,
        deletedFuturePending: opts.deleteFuturePending,
        reason: opts.reason?.trim() || null,
      },
    });

    this.logger.log(
      `ReferralUse reassigned: use=${referralUseId} tenant=${use.tenantId} ` +
        `from=${use.referralCode?.code ?? '—'} to=${newCode.code} ` +
        `deletedFuture=${result.deletedCount} by ${user.email}`,
    );

    return {
      ok: true,
      from: use.referralCode,
      to: newCode,
      deletedFutureCommissions: result.deletedCount,
    };
  }

  async reassignAmbassadorParent(
    user: AuthUser,
    codeId: string,
    newParentId: string,
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    if (!newParentId) throw new BadRequestException('newParentId requerido');
    if (codeId === newParentId) {
      throw new BadRequestException('codeId y newParentId no pueden ser iguales');
    }

    const [code, parent] = await Promise.all([
      this.prisma.referralCode.findUnique({
        where: { id: codeId },
        select: { id: true, role: true, ownerName: true, parentCodeId: true },
      }),
      this.prisma.referralCode.findUnique({
        where: { id: newParentId },
        select: {
          id: true,
          role: true,
          ownerName: true,
          campaignId: true,
          ownerOfCampaign: { select: { id: true } },
        },
      }),
    ]);
    if (!code) throw new NotFoundException('Embajador no encontrado');
    if (!parent) throw new NotFoundException('Influencer parent no encontrado');
    if (code.role !== 'AMBASSADOR') {
      throw new BadRequestException(
        `Solo se puede reasignar parent de AMBASSADOR (este es ${code.role})`,
      );
    }
    if (parent.role !== 'INFLUENCER') {
      throw new BadRequestException(
        `newParent debe ser INFLUENCER (este es ${parent.role})`,
      );
    }
    if (code.parentCodeId === newParentId) {
      return { ok: true, alreadyAssigned: true };
    }

    const targetCampaignId =
      parent.campaignId ?? parent.ownerOfCampaign?.id ?? null;

    const updated = await this.prisma.referralCode.update({
      where: { id: codeId },
      data: {
        parentCodeId: newParentId,
        campaignId: targetCampaignId,
      },
    });

    this.logger.log(
      `Ambassador reassigned: codeId=${codeId} ownerName="${code.ownerName}" ` +
        `oldParent=${code.parentCodeId} newParent=${newParentId} (${parent.ownerName}) by ${user.email}`,
    );
    return { ok: true, code: updated };
  }

  /**
   * Payouts: comisiones con regla de 30 días de hold.
   * - Si una comisión PENDING ya cumplió 30 días desde createdAt, se
   *   auto-promueve a APPROVED ("disponible para pagar") antes de devolver.
   * - Filtros: status, dateFrom/dateTo (sobre createdAt), q (busca por
   *   nombre/email del owner o brand del tenant).
   * - Devuelve los items más totales agregados.
   */
  async payouts(
    user: AuthUser,
    opts: {
      status?: 'PENDING' | 'APPROVED' | 'PAID' | 'REJECTED' | 'AVAILABLE_OR_PENDING';
      dateFrom?: string;
      dateTo?: string;
      q?: string;
    },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    const HOLD_DAYS = COMMISSION_HOLD_DAYS;

    // Auto-promover PENDING → APPROVED cuando cumplió el hold. Con la MISMA
    // regla que el cron (9:00 de Bogotá, día calendario): antes este atajo
    // soltaba lo vencido «hasta este instante», y abrir el panel a las 7 am
    // del 15 adelantaba plata del día antes de la hora acordada (2026-12-12).
    await this.promotePendingToApproved();

    // Aislamiento por marca: comisiones de los negocios de la marca activa.
    const commWhere = user.whiteLabelId
      ? { referralUse: { tenant: { whiteLabelId: user.whiteLabelId } } }
      : {};
    const where: any = { ...commWhere };
    if (opts.status === 'AVAILABLE_OR_PENDING') {
      where.status = { in: ['PENDING', 'APPROVED'] };
    } else if (opts.status) {
      where.status = opts.status;
    }
    if (opts.dateFrom || opts.dateTo) {
      where.createdAt = {};
      if (opts.dateFrom) where.createdAt.gte = new Date(opts.dateFrom);
      if (opts.dateTo) where.createdAt.lte = new Date(opts.dateTo);
    }

    const all = await this.prisma.commission.findMany({
      where,
      include: {
        referralUse: {
          include: {
            tenant: { select: { brandName: true, status: true } },
            referralCode: {
              select: { ownerName: true, ownerEmail: true, ownerWhatsapp: true, code: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Filtro por texto en server (sobre los joins)
    const term = opts.q?.trim().toLowerCase();
    const filtered = term
      ? all.filter((c) => {
          const r = c.referralUse?.referralCode;
          const t = c.referralUse?.tenant;
          const hay = `${r?.ownerName ?? ''} ${r?.ownerEmail ?? ''} ${r?.code ?? ''} ${t?.brandName ?? ''}`.toLowerCase();
          return hay.includes(term);
        })
      : all;

    const items = filtered.map((c) => {
      const r = c.referralUse?.referralCode;
      const t = c.referralUse?.tenant;
      const availableAt = effectiveAvailableAt(c);
      return {
        id: c.id,
        amount: Number(c.amount),
        currency: c.currency,
        status: c.status,
        createdAt: c.createdAt,
        availableAt,
        paidAt: c.paidAt,
        ownerName: r?.ownerName ?? '—',
        ownerEmail: r?.ownerEmail ?? '',
        ownerWhatsapp: r?.ownerWhatsapp ?? '',
        codeText: r?.code ?? '',
        tenantBrand: t?.brandName ?? '—',
        notes: c.notes,
        clientContactedAt: c.clientContactedAt,
      };
    });

    // Agregados sobre TODA la base (no filtrada) para que los KPIs no
    // dependan del filtro actual del UI. groupBy en SQL — antes
    // cargabamos TODA la tabla a memoria para sumar 3 estados.
    const totalsByStatus = await this.prisma.commission.groupBy({
      by: ['status'],
      where: commWhere,
      _sum: { amount: true, amountPaid: true },
    });
    const round = (n: number) => Math.round(n * 100) / 100;
    // FIX 2026-06-16 (#14/#37): definición canónica — available/pending =
    // outstanding (amount − amountPaid) del estado; paid = amountPaid real
    // de todo lo no rechazado (cubre pagos parciales).
    const outstandingByStatus = (s: string) => {
      const row = totalsByStatus.find((r) => r.status === s);
      return Math.max(0, Number(row?._sum.amount ?? 0) - Number(row?._sum.amountPaid ?? 0));
    };
    const availableUsd = outstandingByStatus('APPROVED');
    const pendingUsd = outstandingByStatus('PENDING');
    const paidUsd = totalsByStatus
      .filter((r) => r.status !== 'REJECTED')
      .reduce((s, r) => s + Number(r._sum.amountPaid ?? 0), 0);

    return {
      items,
      totals: {
        availableUsd: round(availableUsd),
        pendingUsd: round(pendingUsd),
        paidUsd: round(paidUsd),
        count: items.length,
      },
      holdDays: HOLD_DAYS,
    };
  }

  /**
   * Devuelve la asignación referral actual de un tenant.
   * Retornamos el ReferralUse más reciente vinculado a un INFLUENCER/
   * AMBASSADOR. Los de role SOCIO son atribuciones globales internas,
   * no la asignación "del dueño del negocio".
   */
  async getTenantAssignment(user: AuthUser, tenantId: string) {
    const use = await this.prisma.referralUse.findFirst({
      where: {
        tenantId,
        // #3 (2026-06-16): VENDOR también es una asignación "del dueño del
        // negocio" (vendedor directo). SOCIO sigue excluido (atribución global).
        referralCode: { role: { in: ['INFLUENCER', 'AMBASSADOR', 'VENDOR'] } },
        // IDOR / aislamiento: solo si el negocio es de la marca del admin.
        ...(user.whiteLabelId
          ? { tenant: { whiteLabelId: user.whiteLabelId } }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        referralCode: {
          select: {
            id: true,
            code: true,
            ownerName: true,
            ownerEmail: true,
            role: true,
            campaignId: true,
            campaign: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!use) return { assignment: null };
    return {
      assignment: {
        referralUseId: use.id,
        code: use.referralCode,
        status: use.status,
        createdAt: use.createdAt,
      },
    };
  }

  /**
   * Asigna un tenant a un ReferralCode. Si `codeId` es null, desasigna.
   * Si ya hay una asignación, la borramos primero (1:1).
   * No-op si ya está asignado a ese mismo code.
   * Las Commissions históricas viven aparte — no las tocamos.
   */
  async setTenantAssignment(
    tenantId: string,
    codeId: string | null,
    actorId: string | null = null,
  ) {
    // FIX 2026-06-15: antes tomaba solo la asignación MÁS RECIENTE (findFirst)
    // y borraba esa. Si quedaban varias atribuciones colgadas (ej por
    // parent-uses viejos o reasignaciones previas), las demás sobrevivían →
    // "aparece asignado a ambos y no se actualiza". Ahora limpiamos TODAS las
    // atribuciones directas que no sean el código objetivo.
    const existingAll = await this.prisma.referralUse.findMany({
      where: {
        tenantId,
        // #3 (2026-06-16): incluimos VENDOR para que reasignar entre
        // influencer/embajador/vendedor limpie la atribución previa (1:1).
        referralCode: { role: { in: ['INFLUENCER', 'AMBASSADOR', 'VENDOR'] } },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Borra los uses indicados (cascade comisiones) SALVO los que tengan
    // comisiones PAID — esos se preservan para no romper el historial contable.
    const deleteUses = async (ids: string[]) => {
      for (const id of ids) {
        const paid = await this.prisma.commission.count({
          where: { referralUseId: id, status: 'PAID' },
        });
        if (paid > 0) {
          this.logger.warn(
            `setTenantAssignment: use ${id} tiene comisiones PAID — no se borra (se preserva historial)`,
          );
          continue;
        }
        await this.prisma.referralUse.delete({ where: { id } });
      }
    };

    if (codeId === null) {
      await deleteUses(existingAll.map((u) => u.id));
      return { ok: true, assigned: null };
    }

    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: { id: true, role: true, isActive: true },
    });
    if (!code) throw new NotFoundException('Código referral no encontrado');
    if (
      code.role !== 'INFLUENCER' &&
      code.role !== 'AMBASSADOR' &&
      code.role !== 'VENDOR'
    ) {
      throw new BadRequestException(
        'Solo se pueden asignar códigos de tipo INFLUENCER, EMBAJADOR o VENDEDOR',
      );
    }

    // Limpiar TODAS las atribuciones que NO sean el código objetivo.
    await deleteUses(
      existingAll.filter((u) => u.referralCodeId !== codeId).map((u) => u.id),
    );

    const sameCode = existingAll.find((u) => u.referralCodeId === codeId);
    if (sameCode) {
      // Ya estaba asignado a este código: idempotente. Disparamos backfill por
      // si la asignación se hizo antes del fix de comisión retroactiva (no-op
      // si ya hay commission reciente).
      await this.backfillCommissionForAssignment(
        sameCode.id,
        tenantId,
        codeId,
      ).catch(() => null);
      return { ok: true, assigned: sameCode.id };
    }
    const created = await this.prisma.referralUse.create({
      data: {
        referralCodeId: codeId,
        tenantId,
        status: 'PAYING', // asignación manual del super admin = ya cliente
        convertedAt: new Date(),
      },
    });

    // Rastro de auditoría. Esta ruta genera la comisión retroactiva justo
    // debajo, o sea MUEVE DINERO, y no dejaba ni una línea: por eso, al
    // investigar el duplicado de Drive Pizza, no se pudo saber quién había
    // atribuido la venta ni cuándo. `assignAffiliate` sí lo registra; esta no.
    const codeInfo = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: { code: true, ownerName: true, role: true },
    });
    this.audit.log({
      actorId,
      tenantId,
      action: 'commission.manual_attribution',
      resource: `tenant:${tenantId}`,
      metadata: {
        codeId,
        code: codeInfo?.code ?? null,
        ownerName: codeInfo?.ownerName ?? null,
        role: codeInfo?.role ?? null,
        via: 'setTenantAssignment',
      },
    });

    // Backfill de comisión retroactiva: si el tenant tiene un ciclo de
    // pago vigente (currentPeriodEnd en el futuro = ya pagó este mes),
    // generamos la Commission inmediatamente para que el afiliado vea su
    // % desde ya. Sin esto la comisión recién aparecería en el próximo
    // pago (~30 días). Idempotente: el patrón de hotmart "skip si última
    // commission < 25 días" se mantiene por separado en el webhook.
    await this.backfillCommissionForAssignment(created.id, tenantId, codeId).catch(
      (e) => {
        // No bloqueamos la asignación si falla el backfill — el admin
        // puede generar manualmente la comisión desde /admin/referrals.
        // eslint-disable-next-line no-console
        console.warn(
          `backfillCommissionForAssignment falló tenant=${tenantId}: ${(e as Error).message}`,
        );
      },
    );

    return { ok: true, assigned: created.id };
  }

  /**
   * Endpoint público admin: fuerza el backfill para la asignación
   * actual del tenant. Útil cuando se asignó antes del fix y la
   * comisión nunca se generó.
   *
   * `force=true` saltea el chequeo de `currentPeriodEnd` (tenants
   * creados manualmente sin billing tracking). El precio del plan
   * sigue siendo obligatorio.
   */
  async backfillCommissionForCurrentAssignment(
    tenantId: string,
    force = false,
    /** true cuando quien llama acaba de REGISTRAR un cobro nuevo (pago
     *  manual): ver `cobroRegistrado` en `backfillCommissionForAssignment`. */
    cobroRegistrado = false,
  ) {
    // VENDOR también: `backfillCommissionForAssignment` ya sabe repartir su
    // comisión (y la del embajador). Sin él aquí, todo pago manual de un
    // negocio vendido por un vendedor —la mayoría de los closers— fallaba en
    // silencio y el closer se quedaba sin comisión (Sara, 2026-10-03).
    //
    // Quién vendió se decide por ROL (`elegirUsoQueVendio`), no por fecha. Un
    // negocio vendido por un embajador tiene también el registro de su
    // influencer (el «parent-use» del que cuelga la indirecta) y ese es SIEMPRE
    // el más reciente: elegir por fecha le pagaba al influencer su % completo
    // en cada pago manual y nada al embajador (MOTILART, 2026-10-16).
    const use = elegirUsoQueVendio(
      await this.prisma.referralUse.findMany({
        where: {
          tenantId,
          referralCode: { role: { in: ['INFLUENCER', 'AMBASSADOR', 'VENDOR'] } },
        },
        orderBy: { createdAt: 'desc' },
        include: { referralCode: { select: { role: true } } },
      }),
    );
    if (!use) {
      throw new NotFoundException(
        'Este negocio no tiene un afiliado asignado (influencer, embajador o vendedor)',
      );
    }
    // Se cuentan las comisiones ANTES y DESPUÉS: la respuesta dice cuántas
    // creó DE VERDAD. Antes devolvía todas las del referido —también las
    // viejas— y el panel anunciaba «generada» aunque no se hubiera escrito
    // nada (Wok Explosivo, 2026-10-02).
    const antes = await this.prisma.commission.count({ where: { referralUseId: use.id } });
    const motivo = await this.backfillCommissionForAssignment(
      use.id,
      tenantId,
      use.referralCodeId,
      force,
      cobroRegistrado,
    );
    const commissions = await this.prisma.commission.findMany({
      where: { referralUseId: use.id },
      orderBy: { createdAt: 'desc' },
    });
    const creadas = Math.max(0, commissions.length - antes);
    return {
      ok: true,
      referralUseId: use.id,
      creadas,
      // Por qué no se creó ninguna. Sin motivo y sin creadas: la fila chocó
      // con una que ya existía para ese cobro.
      motivo:
        creadas > 0
          ? null
          : (motivo ?? 'Ese cobro ya tiene su comisión (no se creó otra).'),
      commissions: commissions.map((c) => ({
        id: c.id,
        amount: Number(c.amount),
        status: c.status,
        createdAt: c.createdAt,
      })),
    };
  }

  /**
   * Crea Commission(s) PENDING para una asignación recién hecha si el
   * tenant ya está pagando este ciclo. Replica la lógica del webhook
   * Hotmart pero sólo para el caso de asignación manual.
   *
   * - Directa: el código asignado (INFLUENCER o AMBASSADOR) cobra su
   *   commissionPercent del priceMonthly del plan.
   * - Indirecta: si es AMBASSADOR con parentCode (un influencer), el
   *   influencer cobra el `referrals.indirectPercent` (default 5%).
   *   Upsert del ReferralUse del parent si no existe todavía.
   *
   * Skip si:
   * - El tenant no tiene plan o priceMonthly <= 0
   * - El tenant no tiene currentPeriodEnd o ya venció (no está pagando)
   * - Ya existe una comisión del CICLO del cobro vigente para este use
   *   (defensa contra doble asignación si el admin re-asigna mismo code, o
   *   registra el pago y después asigna)
   *
   * La comisión lleva la fecha del COBRO (`Tenant.lastChargeAt`), no la de hoy,
   * y respeta la excepción de % del negocio. Ver
   * comision-retroactiva-fecha-del-cobro.spec.ts (caso La Gloriosa).
   */
  private async backfillCommissionForAssignment(
    useId: string,
    tenantId: string,
    codeId: string,
    force = false,
    cobroRegistrado = false,
  ): Promise<string | null> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        currentPeriodEnd: true,
        suspendedAt: true,
        planPeriodicity: true,
        subscriptionPriceUsd: true,
        whiteLabelId: true,
        // La transacción del cobro que esta comisión retroactiva está pagando.
        // Sin ella la comisión nace sin recibo y la dedup por transacción no
        // puede verla — ver el comentario del branch VENDOR más abajo.
        hotmartTransactionId: true,
        // Con pago por fuera esa transacción es la del ÚLTIMO cobro de Hotmart,
        // no la del pago que se está comisionando (ver `txDelCobro`).
        manualPayment: true,
        // La fecha de ese mismo cobro: de ella salen businessDate, periodKey y
        // availableAt. Pago manual y «marcar pagado» la escriben antes de llamar.
        lastChargeAt: true,
        plan: { select: { priceMonthly: true } },
      },
    });
    if (!tenant) return 'El negocio no existe.';
    // Recibo del cobro que paga esta comisión. Con PAGO POR FUERA no hay
    // transacción de Hotmart: la que guarda el negocio es la de su último cobro
    // por Hotmart. Motilart (2026-11-16): la comisión del pago por fuera del
    // 7-nov nació con la transacción de septiembre, y un reembolso de ese cobro
    // viejo la habría anulado.
    const txDelCobro = tenant.manualPayment ? null : (tenant.hotmartTransactionId ?? null);
    // Si el tenant está suspendido, NO generar comisión incluso con force.
    if (tenant.suspendedAt) return 'El negocio está suspendido.';
    // Sin force: requerir ciclo de pago vigente (currentPeriodEnd futuro).
    if (!force) {
      if (!tenant.currentPeriodEnd) return 'El negocio no tiene un ciclo pagado (sin fecha de próximo cobro).';
      if (new Date(tenant.currentPeriodEnd) <= new Date()) return 'El ciclo pagado del negocio ya venció.';
    }
    // Base = precio REAL pagado en Hotmart si lo tenemos, sino canónico del
    // bundle (68/150/278/500). NO priceMonthly. Fuente única: getCommissionBase.
    const price = await this.recalc.getCommissionBase(
      tenant.subscriptionPriceUsd ?? null,
      tenant.planPeriodicity,
    );
    if (!price || price <= 0) return 'El plan del negocio no tiene precio del que calcular la comisión.';

    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      include: { parentCode: true },
    });
    if (!code) return 'El código del afiliado no existe.';
    if (
      code.role !== 'INFLUENCER' &&
      code.role !== 'AMBASSADOR' &&
      code.role !== 'VENDOR'
    )
      return 'El afiliado no es influencer, embajador ni vendedor.';

    // FECHA DEL COBRO que esta comisión paga: la misma verdad que usan el
    // webhook (`generateCommissionsForPayment`) y el reconciliador. Antes esta
    // ruta estampaba `periodKey = monthKey()` —el mes de HOY— y no escribía ni
    // `businessDate` ni `availableAt`, así que una atribución o un pago manual
    // registrados tarde nacían con la fecha equivocada: La Gloriosa pagó el
    // 24-jul, se le asignó afiliado el 31-ago y su comisión salió en agosto,
    // pintada el 31-ago en los dos paneles y con desbloqueo el 15-sep.
    //
    // Pero solo si ese cobro es del CICLO VIGENTE. Un `lastChargeAt` viejo (un
    // webhook perdido, un ciclo movido a mano) es de un ciclo ya cerrado: usarlo
    // fecharía la comisión allí y la dejaría disponible al instante, directa al
    // corte abierto de hoy. Caso real: Birria León, cobro del 1-ene y ciclo
    // semestral hasta el 12-ene-2027. Inicio del ciclo = fin menos los meses del
    // plan, con los 2 días de margen de `reconcileRecurringCommissions`. Sin fin
    // de ciclo no hay contra qué validarlo: una activación «free» deja
    // `currentPeriodEnd` null con el `lastChargeAt` de ese día, y meses después
    // «Generar comisión ahora» (con `force`) la fecharía entonces y la mandaría
    // al corte sin los 15 días. En los dos casos se vuelve a lo de antes —fecha
    // de hoy y 25 días contados desde hoy—, también en la rama VENDOR, que
    // recibe esta misma fecha. El pago manual no cae aquí: su ciclo arranca en
    // la fecha de pago.
    let fechaDelCobro = tenant.lastChargeAt ? new Date(tenant.lastChargeAt) : null;
    if (!tenant.currentPeriodEnd) {
      fechaDelCobro = null;
    } else if (fechaDelCobro) {
      // Fin del ciclo menos sus meses, acotando el día como `addPlanPeriod`
      // (en UTC): 28-feb menos 1 mes = 28-ene, sin desbordar de mes.
      const fin = new Date(tenant.currentPeriodEnd);
      const inicioDelCiclo = new Date(fin.getTime());
      inicioDelCiclo.setUTCDate(1);
      inicioDelCiclo.setUTCMonth(
        inicioDelCiclo.getUTCMonth() - bundleMonths(tenant.planPeriodicity ?? null),
      );
      const ultimoDia = new Date(
        Date.UTC(inicioDelCiclo.getUTCFullYear(), inicioDelCiclo.getUTCMonth() + 1, 0),
      ).getUTCDate();
      inicioDelCiclo.setUTCDate(Math.min(fin.getUTCDate(), ultimoDia));
      if (fechaDelCobro.getTime() < inicioDelCiclo.getTime() - 2 * 86400_000) {
        fechaDelCobro = null;
      }
    }
    const businessDate = fechaDelCobro ?? new Date();
    // Con el mes ocupado por la comisión de OTRO cobro, la clave lleva el día.
    // Sin esto el botón «Generar comisión ahora» de Wok Explosivo (cobro del
    // 28-sep, con el del 1-sep ya en septiembre) chocaba con la UNIQUE, el
    // P2002 se tragaba como «duplicado» y el panel decía que la había creado.
    const periodKey = claveDelPeriodo(
      businessDate,
      await this.prisma.commission.findMany({
        where: { referralUseId: useId, periodKey: monthKey(businessDate) },
        select: { businessDate: true, createdAt: true },
      }),
    );
    const availableAt = holdReleaseFrom(fechaDelCobro);

    // Defensa contra devengar dos veces el MISMO cobro. La ventana se ancla a la
    // fecha del COBRO, no al reloj: el viejo «hay una comisión creada hace <25
    // días» contaba desde hoy y dejaba pasar un duplicado al día 26 (con otro
    // periodKey la UNIQUE no lo frena). Cuenta cualquier comisión del use
    // fechada desde 25 días ANTES del cobro. Un margen corto no basta porque
    // «Marcar pagado» escribe `lastChargeAt = ahora` sin prueba de un cobro
    // nuevo: con un cobro de Hotmart del 28-ago ya devengado, marcarlo pagado el
    // 15-sep no debe crear otra comisión en 2026-09. Coste: un plan mensual
    // pagado unos 5 días o más antes de tiempo se salta y hay que generarlo a
    // mano.
    // Una fila SIN fecha (legacy) no dice de qué ciclo es: se cuenta si se creó
    // dentro de esa misma ventana. Sesga a no duplicar, con otro coste: si la
    // comisión del ciclo ANTERIOR se insertó tarde y sin fecha dentro de la
    // ventana, el cobro nuevo se salta. Si lleva fecha —como las crea hoy el
    // código— y es de hace más de 25 días, el cobro nuevo sí devenga.
    // Sin cobro del ciclo vigente no hay ancla: 25 días contados desde hoy.
    // Con un cobro REGISTRADO (pago manual: hay un ingreso detrás) la ventana es
    // la del mismo cobro, 3 días. Los 25 días existen para «marcar pagado», que
    // no prueba un cobro nuevo; aplicados a un pago manual real se comían la
    // comisión del segundo pago del mes: MOTILART pagó el 7 y el 29 de
    // noviembre de 2026 y el del 29 quedó sin comisión (auditoría de noviembre).
    const desde = fechaDelCobro
      ? new Date(
          fechaDelCobro.getTime() - (cobroRegistrado ? MARGEN_MISMO_COBRO_MS : 25 * 86400_000),
        )
      : null;
    const yaCubierto = await this.prisma.commission.findFirst({
      where: desde
        ? {
            referralUseId: useId,
            OR: [
              { businessDate: { gte: desde } },
              { businessDate: null, createdAt: { gte: desde } },
            ],
          }
        : {
            referralUseId: useId,
            createdAt: { gte: new Date(Date.now() - 25 * 86400_000) },
          },
      select: { id: true },
    });
    if (yaCubierto) return 'Ese cobro ya tiene su comisión.';

    // FIXED_ONCE (EXCLUSIVO Sellea): el backfill de una reasignación/atribución
    // manual también debe pagar MONTO FIJO, UNA sola vez — nunca % ni 3-way.
    // Espeja generateReferralCommission. Va ANTES del branch VENDOR para que una
    // marca fija jamás caiga al split de porcentaje. periodKey='ONCE' → la
    // @@unique impide un 2º pago. Sellea no tiene indirecta (rangos planos).
    const saleSlug = await this.slugForWhiteLabelId(tenant.whiteLabelId ?? null);
    if ((await this.getBrandCommissionMode(saleSlug)) === 'FIXED_ONCE') {
      const fixedAmt =
        code.fixedCommissionUsd != null
          ? Number(code.fixedCommissionUsd)
          : await this.getBrandFixedAmount(
              saleSlug,
              code.role === 'AMBASSADOR' ? 'embajador' : 'influencer',
            );
      await this.prisma.commission
        .create({
          data: {
            referralUseId: useId,
            amount: fixedAmt,
            status: 'PENDING',
            recipientCodeId: code.id,
            periodKey: 'ONCE',
          },
        })
        .catch((e: any) => {
          if (e?.code === 'P2002') {
            this.logger.warn(
              `backfillCommissionForAssignment: skip dup fijo ONCE (useId=${useId}, code=${code.id})`,
            );
            return null;
          }
          throw e;
        });
      this.logger.log(
        `backfill FIJO/único: ${code.role} ${code.code} $${fixedAmt} (useId=${useId})`,
      );
      return null;
    }

    // #3 (2026-06-16): VENDEDOR asignado directo a una empresa. El split
    // 3-way (influencer / embajador − vendedor / vendedor) ya lo resuelve
    // generateCommissionsForPayment vía getAttributionChain + excepciones por
    // tenant + clamp del vendor al slice del embajador. Reusamos esa fuente
    // única en vez de duplicar la fórmula. Idempotente por
    // UNIQUE(referralUseId, recipientCodeId, periodKey) → no duplica este mes.
    if (code.role === 'VENDOR') {
      // El id de la transacción va SIEMPRE que lo tengamos. Antes iba `null`
      // escrito a mano, y eso es lo que rompió Drive Pizza: la comisión nacía
      // sin recibo, así que cuando Hotmart re-anunció el MISMO cobro con
      // `PURCHASE_COMPLETE` (el cierre de la garantía a los 7 días), la dedup
      // por transacción no encontró nada con qué comparar y generó el par otra
      // vez. Espeja lo que ya hacía bien `assignAffiliate`.
      await this.generateCommissionsForPayment({
        tenantId,
        paymentAmountUsd: price,
        hotmartTransactionId: txDelCobro,
        // La fecha ya validada contra el ciclo vigente (arriba). Sin ella el
        // generador fecha con el `lastChargeAt` crudo: con un cobro viejo, las
        // filas del split nacerían en un ciclo cerrado y disponibles al instante.
        businessDate,
      });
      return null;
    }

    const round2 = (n: number) => Math.round(n * 100) / 100;
    // La excepción de % por negocio (`CommissionException`) gana, igual que en
    // el webhook, el reconciliador y el arqueo (`computeExpectedCommissionRows`).
    // Esta ruta era la única que la ignoraba, y es la que dispara el pago
    // manual: con una excepción al 20% el cobro por fuera devengaba el % del
    // código (25%) y el arqueo lo marcaba después como monto incorrecto.
    const pctDelCodigo = await this.resolveExceptionPercent(
      tenantId,
      code.id,
      Number(code.commissionPercent ?? COMMISSION_DEFAULTS.ambassadorPct),
    );
    // Regla de colaborador del que cobra la directa (la excepción por cliente
    // gana: con excepción no vuelve ninguna). Va en el hueco «embajador» porque
    // aquí no hay reparto: la directa es entera suya.
    const aj = await this.ajustesDeReglas(
      tenantId,
      { influencer: null, embajador: { id: code.id }, vendor: null },
      await this.ventaParaReglas(tenantId, txDelCobro, businessDate),
    );
    const pct = aj.pct.embajador ?? pctDelCodigo;
    const direct =
      aj.fijos.embajador != null ? round2(aj.fijos.embajador) : round2((price * pct) / 100);

    await this.prisma.commission
      .create({
        data: {
          referralUseId: useId,
          amount: direct,
          status: 'PENDING',
          recipientCodeId: code.id,
          periodKey,
          businessDate,
          availableAt,
          // Snapshot contable: con qué base y qué % se calculó. Sin él, el
          // panel del afiliado deduce el % dividiendo monto entre base. Con
          // monto fijo, el % equivalente (informativo).
          baseAmountUsd: price,
          appliedPercent:
            aj.fijos.embajador != null ? Math.min(999.99, round2((direct / price) * 100)) : pct,
          // Mismo motivo que en el branch VENDOR: sin el recibo del cobro que
          // paga esta comisión, un re-anuncio del mismo pago la duplica.
          externalTxId: txDelCobro,
          ...(aj.reglas.embajador ? { reglaColaboradorId: aj.reglas.embajador } : {}),
        },
      })
      .catch((e: any) => {
        if (e?.code === 'P2002') {
          this.logger.warn(
            `awardCommissionForReferral: skip dup direct (useId=${useId}, code=${code.id}, periodKey=${periodKey})`,
          );
          return null;
        }
        throw e;
      });

    // Indirecta: AMBASSADOR con parent INFLUENCER → el influencer cobra el %
    // indirecto (5%) sobre el MISMO referido. Se registra en el use del
    // embajador (recipient = influencer), NO en un "parent-use" aparte. Así
    // la atribución del tenant queda 1:1 (un solo use) y el cron recurrente
    // no sobre-paga al influencer su % propio en cada renovación
    // (bug Birria León 2026-06-15). El UNIQUE (referralUseId, recipientCodeId,
    // periodKey) dedupea: misma use, distinto recipient → fila aparte.
    if (code.role === 'AMBASSADOR' && code.parentCode) {
      const indirectPctRow = await this.prisma.setting.findUnique({
        where: { key: 'referrals.indirectPercent' },
      });
      const parentCodeId = code.parentCode.id;
      // El influencer también puede tener excepción para este negocio: misma
      // regla que el webhook y el arqueo.
      const indirectPct = await this.resolveExceptionPercent(
        tenantId,
        parentCodeId,
        indirectPctRow?.value ? Number(indirectPctRow.value) : 5,
      );
      const indirect = round2((price * indirectPct) / 100);
      if (indirect > 0) {
        await this.prisma.commission
          .create({
            data: {
              referralUseId: useId,
              amount: indirect,
              status: 'PENDING',
              recipientCodeId: parentCodeId,
              periodKey,
              businessDate,
              availableAt,
              baseAmountUsd: price,
              appliedPercent: indirectPct,
            },
          })
          .catch((e: any) => {
            if (e?.code === 'P2002') {
              this.logger.warn(
                `awardCommissionForReferral: skip dup indirect (useId=${useId}, code=${parentCodeId}, periodKey=${periodKey})`,
              );
              return null;
            }
            throw e;
          });
      }
    }
    return null;
  }

  /**
   * Email único global a través de afiliados (cualquier ReferralCode con
   * role INFLUENCER/AMBASSADOR/SOCIO) Y users con cualquier role
   * AFFILIATE_*. Se llama antes de crear un afiliado nuevo desde
   * cualquier endpoint (`createCode`, `createOrInviteSocio`,
   * `createCompanyDirectAmbassador`, campañas).
   *
   * Si `ignoreCodeId` viene, se permite que coincida ese mismo registro
   * (útil al editar, no implementado todavía pero deja la puerta abierta).
   *
   * Lanza ConflictException con mensaje uniforme cuando hay colisión.
   */
  async assertUniqueAffiliateEmail(
    rawEmail: string,
    opts: {
      ignoreCodeId?: string;
      ignoreUserId?: string;
      /**
       * Deja pasar un correo que YA tiene cuenta en la plataforma pero que NO
       * es de un afiliado — típicamente el dueño de un negocio que quiere
       * recomendar. Quien lo active se compromete a NO tocarle la contraseña
       * (ver `createCode`). Por defecto va apagado: los flujos de invitación
       * sí reasignan contraseña y deben seguir rechazándolo.
       */
      permitirCuentaNoAfiliada?: boolean;
    } = {},
  ): Promise<{ cuentaExistente: { id: string; role: string } | null }> {
    const email = (rawEmail ?? '').trim().toLowerCase();
    if (!email) return { cuentaExistente: null };
    // HOTFIX 2026-06-05 (bug #1 CRÍTICO): incluimos VENDOR + AFFILIATE_VENDOR.
    // Antes faltaban → 2 vendedores podían crearse con mismo email Y peor:
    // si el email coincidía con un TENANT_OWNER existente, el inviteAffiliate
    // posterior re-hasheaba silenciosamente su password (account takeover).
    const dupCode = await this.prisma.referralCode.findFirst({
      where: {
        ownerEmail: email,
        role: { in: ['INFLUENCER', 'AMBASSADOR', 'SOCIO', 'VENDOR'] },
        ...(opts.ignoreCodeId ? { id: { not: opts.ignoreCodeId } } : {}),
      },
      select: { id: true, role: true },
    });
    if (dupCode) {
      throw new ConflictException(
        'Ya existe un código de referido con este correo. Entra con tu cuenta para verlo.',
      );
    }
    const dupUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true },
    });
    if (!dupUser || dupUser.id === opts.ignoreUserId) {
      return { cuentaExistente: null };
    }
    // Ya es afiliado: es un duplicado de verdad, venga de donde venga.
    if (dupUser.role.startsWith('AFFILIATE_')) {
      throw new ConflictException(
        'Ya existe un código de referido con este correo. Entra con tu cuenta para verlo.',
      );
    }
    // Tiene cuenta, pero NO de afiliado. El dueño de un negocio recomendando
    // Clubify es el mejor referidor que hay, y hasta el 2026-09-24 el
    // formulario público le decía «Este correo ya se encuentra registrado» y lo
    // dejaba sin salida: ni código, ni explicación, ni a dónde ir.
    //
    // Se le deja pasar SOLO si quien llama se hace cargo de no tocarle la
    // contraseña. Si no, se mantiene el 409 de siempre: el flujo de invitación
    // la reasigna, y eso le robaría la cuenta.
    if (opts.permitirCuentaNoAfiliada) {
      return { cuentaExistente: dupUser };
    }
    throw new ConflictException('Este correo ya se encuentra registrado.');
  }

  /**
   * Eliminación de un ReferralCode (influencer/embajador/socio) con
   * validación de dependencias activas. Si tiene `ReferralUse` con tenant
   * en estado ACTIVE/PAYING → 409 Conflict (no se puede eliminar). Si es
   * INFLUENCER y tiene embajadores hijos activos → también 409. Si es
   * INFLUENCER titular de una Campaign activa → 409.
   *
   * Si pasa todas las validaciones: hard-delete del row. Esto cascadea
   * ReferralUse SIGNED_UP / CHURNED y sus Commission (FK Cascade). El
   * Campaign en el caso INFLUENCER también cascadea por `ownerCodeId`.
   *
   * Para preservar historial en el caso edge "tiene CHURNED but no
   * tenant activo" devolvemos el row "soft-deleted" (isActive=false)
   * en vez de hard-delete. Patrón mismo que `rejectAmbassador`.
   */
  async deleteCode(
    user: AuthUser,
    codeId: string,
    opts: { voidCommissions?: boolean } = {},
  ): Promise<{
    ok: true;
    mode: 'soft' | 'hard';
    voided?: number;
    preservedPaid?: number;
  }> {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      include: {
        uses: { select: { id: true, status: true, tenantId: true } },
        ambassadors: { select: { id: true, isActive: true } },
        ownerOfCampaign: { select: { id: true, status: true } },
      },
    });
    if (!code) throw new NotFoundException('Código no encontrado');

    // Modo "anular y eliminar": para cuentas creadas/atribuidas por error.
    // Salta el bloqueo por tenants activos, anula las comisiones NO pagadas
    // (las marca REJECTED para que no sumen a nada) y desactiva el código
    // (queda la fila como registro histórico de que existió).
    const force = opts.voidCommissions === true;

    const activeUses = code.uses.filter(
      (u) =>
        u.tenantId &&
        (u.status === 'ACTIVE' || u.status === 'PAYING'),
    );
    if (activeUses.length > 0 && !force) {
      throw new ConflictException(
        `No se puede eliminar: tiene ${activeUses.length} tenant${activeUses.length === 1 ? '' : 's'} asociado${activeUses.length === 1 ? '' : 's'} activo${activeUses.length === 1 ? '' : 's'}. Si fue una atribución por error, usá "Anular comisiones y eliminar".`,
      );
    }

    if (force) {
      // Comisiones que RECIBE este código (incluye filas legacy sin
      // recipientCodeId que cuelgan del use atribuido a este código).
      const comms = await this.prisma.commission.findMany({
        where: {
          OR: [
            { recipientCodeId: codeId },
            { recipientCodeId: null, referralUse: { referralCodeId: codeId } },
          ],
        },
        select: {
          id: true,
          status: true,
          paymentStatus: true,
          payoutItem: { select: { id: true } },
        },
      });
      let preservedPaid = 0;
      const voidableIds: string[] = [];
      for (const c of comms) {
        // No tocamos plata ya desembolsada: si está pagada, parcialmente
        // pagada o enganchada a un payout, se preserva para no romper la caja.
        const alreadyPaid =
          c.status === 'PAID' ||
          c.paymentStatus === 'PAID' ||
          c.paymentStatus === 'PARTIAL' ||
          !!c.payoutItem;
        if (alreadyPaid) {
          preservedPaid += 1;
          continue;
        }
        if (c.status === 'REJECTED') continue; // ya anulada
        voidableIds.push(c.id);
      }
      if (voidableIds.length > 0) {
        await this.prisma.commission.updateMany({
          where: { id: { in: voidableIds } },
          data: {
            status: 'REJECTED' as CommissionStatus,
            notes: `Anulada al eliminar afiliado por error (${user.email})`,
          },
        });
        await this.desengancharAnuladas({ id: { in: voidableIds } });
      }
      // Desactivar (soft) — preserva la fila como registro de que existió y,
      // gracias al filtro isActive en reconcileRecurringCommissions, deja de
      // generar comisiones nuevas.
      await this.prisma.referralCode.update({
        where: { id: codeId },
        data: { isActive: false },
      });
      this.logger.log(
        `Force-delete(void) ReferralCode id=${codeId} role=${code.role} voided=${voidableIds.length} preservedPaid=${preservedPaid} by ${user.email}`,
      );
      return {
        ok: true,
        mode: 'soft',
        voided: voidableIds.length,
        preservedPaid,
      };
    }

    if (code.role === 'INFLUENCER') {
      const activeAmbassadors = code.ambassadors.filter((a) => a.isActive);
      if (activeAmbassadors.length > 0) {
        throw new ConflictException(
          `No se puede eliminar: tiene ${activeAmbassadors.length} embajador${activeAmbassadors.length === 1 ? '' : 'es'} activo${activeAmbassadors.length === 1 ? '' : 's'} debajo. Reasignalos o desactivalos primero.`,
        );
      }
      if (
        code.ownerOfCampaign &&
        code.ownerOfCampaign.status === 'ACTIVE'
      ) {
        throw new ConflictException(
          'No se puede eliminar: este influencer es titular de una campaña activa. Finalizá o eliminá la campaña primero.',
        );
      }
    }

    // Si tiene history (uses CHURNED/SIGNED_UP o ambassadors inactivos),
    // soft-delete para preservar atribución histórica. Si está limpio,
    // hard-delete.
    const hasHistory =
      code.uses.length > 0 ||
      code.ambassadors.length > 0 ||
      !!code.ownerOfCampaign;
    if (hasHistory) {
      await this.prisma.referralCode.update({
        where: { id: codeId },
        data: { isActive: false },
      });
      this.logger.log(
        `Soft-delete ReferralCode id=${codeId} role=${code.role} by ${user.email}`,
      );
      return { ok: true, mode: 'soft' };
    }
    await this.prisma.referralCode.delete({ where: { id: codeId } });
    this.logger.log(
      `Hard-delete ReferralCode id=${codeId} role=${code.role} by ${user.email}`,
    );
    return { ok: true, mode: 'hard' };
  }

  /**
   * Buscador inteligente de afiliados para asignar a un tenant nuevo.
   * Matchea por nombre, email o whatsapp (substring, case-insensitive)
   * contra cualquier ReferralCode con role INFLUENCER o AMBASSADOR
   * activo. Limitado a 30 resultados para mantener latency baja.
   *
   * Devuelve estructura plana lista para el dropdown del frontend
   * (id, ownerName, code, role, campaignName).
   */
  async searchAffiliates(user: AuthUser, q: string) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const query = (q ?? '').trim();
    const where: any = {
      role: { in: ['INFLUENCER', 'AMBASSADOR', 'VENDOR'] },
      isActive: true,
      ...(user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {}),
    };
    if (query) {
      where.OR = [
        { ownerName: { contains: query, mode: 'insensitive' } },
        { ownerEmail: { contains: query, mode: 'insensitive' } },
        { ownerWhatsapp: { contains: query } },
        { code: { contains: query.toUpperCase() } },
      ];
    }
    const codes = await this.prisma.referralCode.findMany({
      where,
      include: {
        ownerOfCampaign: { select: { name: true } },
        campaign: { select: { name: true } },
        parentCode: { select: { ownerName: true } },
      },
      orderBy: [{ role: 'asc' }, { ownerName: 'asc' }],
      take: 30,
    });
    return codes.map((c) => ({
      id: c.id,
      ownerName: c.ownerName,
      ownerEmail: c.ownerEmail,
      ownerWhatsapp: c.ownerWhatsapp,
      code: c.code,
      role: c.role,
      campaignName:
        c.ownerOfCampaign?.name ?? c.campaign?.name ?? null,
      parentName: c.parentCode?.ownerName ?? null,
    }));
  }

  // ============================================================
  // VENDOR HIERARCHY (FASE FOUNDATION 2026-06-05)
  // ============================================================

  /**
   * SUPER_ADMIN: cambia la config del módulo de vendedores de un
   * embajador (AMBASSADOR). Permite togglear `allowVendors` y setear
   * `maxCommissionPercent`. Solo aplica para AMBASSADOR — para otros
   * roles no tiene sentido y rechazamos.
   *
   * Validaciones:
   *  - El code tiene que ser role=AMBASSADOR.
   *  - maxCommissionPercent (si viene) debe ser > 0 y <= 100.
   *  - Si se quiere bajar el max por debajo de lo ya repartido entre
   *    vendedores activos, rechazamos para evitar inconsistencia.
   *  - Si se desactiva allowVendors cuando hay vendedores activos,
   *    pasa pero NO los desactiva (el admin puede re-habilitar sin
   *    perder data). La UI muestra warning.
   */
  /**
   * Tope REAL que un embajador/influencer le puede asignar a un vendedor.
   *
   * El vendedor cobra de la PROPIA tajada del padre: en el 3-way split
   * (ver `buildSplitRows`) el embajador recibe `commissionPercent -
   * vendorPercent`. Por eso el vendedor jamás puede exceder lo que el
   * padre mismo gana — si lo hiciera, el `Math.max(0, …)` del split deja
   * al embajador en 0% pero el vendedor igual cobra de más y la EMPRESA
   * sobrepaga la rama. El tope correcto es `min(% propio, maxConfig)`:
   * el `% propio` es el techo duro y `maxCommissionPercent` solo puede
   * bajarlo más, nunca subirlo por encima del propio.
   */
  private effectiveVendorCap(parent: {
    commissionPercent: unknown;
    maxCommissionPercent: unknown;
  }): number {
    const ownPct = Number(parent.commissionPercent ?? 0);
    const configuredMax =
      parent.maxCommissionPercent != null
        ? Number(parent.maxCommissionPercent)
        : ownPct;
    return Math.min(ownPct, configuredMax);
  }

  async setEmbajadorVendorConfig(
    user: AuthUser,
    embajadorCodeId: string,
    patch: { allowVendors?: boolean; maxCommissionPercent?: number },
  ) {
    const code = await this.prisma.referralCode.findUnique({
      where: { id: embajadorCodeId },
      include: { childVendors: true },
    });
    if (!code) throw new NotFoundException('Afiliado no encontrado');
    // 2026-06-16: embajadores E influencers pueden habilitar vendedores. El
    // dueño del código puede auto-configurarlo (no solo el super admin).
    if (code.role !== 'AMBASSADOR' && code.role !== 'INFLUENCER') {
      throw new BadRequestException(
        'Solo embajadores o influencers pueden tener módulo de vendedores.',
      );
    }
    const isAuthorized =
      user.role === 'SUPER_ADMIN' ||
      (await this.isUserOwnerOfCode(user, embajadorCodeId));
    if (!isAuthorized) throw new ForbiddenException();
    const data: { allowVendors?: boolean; maxCommissionPercent?: number } = {};
    if (typeof patch.allowVendors === 'boolean') {
      data.allowVendors = patch.allowVendors;
    }
    if (typeof patch.maxCommissionPercent === 'number') {
      const m = patch.maxCommissionPercent;
      const ownPct = Number(code.commissionPercent ?? 0);
      if (m <= 0 || m > 100) {
        throw new BadRequestException(
          'La comisión máxima debe ser > 0 y <= 100.',
        );
      }
      // CORRECCIÓN LÓGICA 2026-06-16: el tope no puede superar el % propio
      // del embajador/influencer — los vendedores cobran de su tajada.
      if (m > ownPct) {
        throw new BadRequestException(
          `La comisión máxima para vendedores (${m}%) no puede superar tu propia comisión (${ownPct}%), porque los vendedores cobran de ahí.`,
        );
      }
      // La comisión es INDIVIDUAL por vendedor (no acumulada): ningún
      // vendedor activo puede quedar por encima del nuevo tope.
      const maxActive = code.childVendors
        .filter((v) => v.isActive)
        .reduce((s, v) => Math.max(s, Number(v.commissionPercent ?? 0)), 0);
      if (m < maxActive) {
        throw new BadRequestException(
          `No se puede bajar la comisión máxima a ${m}% — ya tenés un vendedor activo con ${maxActive}%.`,
        );
      }
      data.maxCommissionPercent = m;
    }
    return this.prisma.referralCode.update({
      where: { id: embajadorCodeId },
      data,
      select: {
        id: true,
        allowVendors: true,
        maxCommissionPercent: true,
      },
    });
  }

  /**
   * El embajador (no el super admin) preconfigura el % por defecto que se
   * aplicará automáticamente cuando un vendedor se autoregistra desde
   * `/seller/register/<ambassadorCode>`. Tiene que ser > 0 y caber dentro
   * de su comisión disponible (max - usadoActivo). Si pasa null, vuelve a
   * usar el fallback de 10% (o el disponible si es menor).
   */
  async setEmbajadorDefaultVendorCommission(
    user: AuthUser,
    embajadorCodeId: string,
    pct: number | null,
  ) {
    const code = await this.prisma.referralCode.findUnique({
      where: { id: embajadorCodeId },
      include: { childVendors: true },
    });
    if (!code) throw new NotFoundException('Afiliado no encontrado');
    if (code.role !== 'AMBASSADOR' && code.role !== 'INFLUENCER') {
      throw new BadRequestException(
        'Solo embajadores o influencers pueden configurar el % por defecto.',
      );
    }
    const isAuthorized =
      user.role === 'SUPER_ADMIN' ||
      (await this.isUserOwnerOfCode(user, embajadorCodeId));
    if (!isAuthorized) throw new ForbiddenException();
    if (!code.allowVendors) {
      throw new BadRequestException(
        'Tu cuenta no tiene activado el módulo de vendedores.',
      );
    }
    if (pct !== null) {
      if (typeof pct !== 'number' || isNaN(pct) || pct <= 0) {
        throw new BadRequestException('El % debe ser mayor a 0.');
      }
      // CORRECCIÓN LÓGICA 2026-06-16: la comisión es INDIVIDUAL por venta,
      // no un pool acumulado. El % por defecto solo tiene que caber dentro
      // del tope real (% propio del padre, acotado por maxCommissionPercent).
      const max = this.effectiveVendorCap(code);
      if (pct > max) {
        throw new BadRequestException(
          `El % por defecto (${pct}%) no puede superar tu comisión (${max}%), porque los vendedores cobran de ella.`,
        );
      }
    }
    const updated = await this.prisma.referralCode.update({
      where: { id: embajadorCodeId },
      data: { defaultVendorCommissionPercent: pct },
      select: { id: true, defaultVendorCommissionPercent: true },
    });
    return {
      id: updated.id,
      defaultVendorCommissionPercent:
        updated.defaultVendorCommissionPercent !== null
          ? Number(updated.defaultVendorCommissionPercent)
          : null,
    };
  }

  /**
   * Lookup público (sin auth) usado por la página `/seller/register/<code>`
   * del frontend. Valida que el code exista, sea un embajador activo y
   * tenga el módulo de vendedores activo. Si no, retorna `valid: false`
   * con motivo. NO expone PII sensible — solo nombre + slug + % default.
   */
  async lookupSelfRegisterAmbassador(code: string) {
    const norm = code.trim();
    if (!norm) {
      return { valid: false, reason: 'INVALID_CODE' as const };
    }
    const amb = await this.prisma.referralCode.findUnique({
      where: { code: norm },
      include: { childVendors: true },
    });
    // 2026-06-16: un VENDEDOR puede colgar de un EMBAJADOR o de un INFLUENCER
    // directamente. Ambos roles pueden habilitar vendedores (allowVendors) y
    // setear su % por defecto. El parent se guarda igual en
    // parentEmbajadorCodeId (FK genérica a ReferralCode).
    if (!amb || (amb.role !== 'AMBASSADOR' && amb.role !== 'INFLUENCER')) {
      return { valid: false, reason: 'NOT_FOUND' as const };
    }
    if (!amb.isActive) {
      return { valid: false, reason: 'INACTIVE' as const };
    }
    if (!amb.allowVendors) {
      return { valid: false, reason: 'NOT_ALLOWED' as const };
    }
    // CORRECCIÓN LÓGICA 2026-06-05: la comisión es INDIVIDUAL por venta,
    // NO acumulada entre vendedores. Cada vendedor cobra SU % en SUS
    // ventas. Por eso `hasAvailableCommission` depende sólo de `max > 0`
    // y `effectivePct` se capa al máximo absoluto (no a un "disponible").
    // CORRECCIÓN LÓGICA 2026-06-16: tope real = % propio del padre (acotado
    // por maxCommissionPercent), no un flat 25. Ver effectiveVendorCap.
    const max = this.effectiveVendorCap(amb);
    const defaultPct = amb.defaultVendorCommissionPercent
      ? Number(amb.defaultVendorCommissionPercent)
      : 10;
    const effectivePct = Math.min(defaultPct, max);
    return {
      valid: true as const,
      ambassador: {
        code: amb.code,
        ownerName: amb.ownerName,
        slug: amb.slug ?? amb.code.toLowerCase(),
      },
      hasAvailableCommission: max > 0,
      defaultVendorCommissionPercent: effectivePct,
    };
  }

  /**
   * Autoregistro público de un vendedor desde `/seller/register/<code>`.
   * Reutiliza createVendor por dentro (saltando el auth gate del embajador
   * porque acá el "actor" es el propio vendedor que está creando su cuenta)
   * y al éxito emite JWT + refresh para auto-login.
   */
  async selfRegisterVendor(
    dto: {
      ambassadorCode: string;
      fullName: string;
      email: string;
      phone: string;
      password: string;
    },
    ip?: string,
  ) {
    const lookup = await this.lookupSelfRegisterAmbassador(dto.ambassadorCode);
    if (!lookup.valid) {
      throw new BadRequestException(
        'Este embajador no tiene habilitado el registro de vendedores.',
      );
    }
    if (!lookup.hasAvailableCommission) {
      throw new BadRequestException(
        'El embajador no tiene comisión disponible para sumar vendedores en este momento.',
      );
    }

    const amb = await this.prisma.referralCode.findUnique({
      where: { code: lookup.ambassador.code },
    });
    if (!amb) {
      throw new NotFoundException('Embajador no encontrado');
    }

    await this.assertUniqueAffiliateEmail(dto.email);

    // CORRECCIÓN LÓGICA 2026-06-05: % final = default del embajador
    // (??10) capado al tope. La comisión es INDIVIDUAL por venta — cada
    // vendedor cobra SU % en SUS ventas, no se acumula.
    // CORRECCIÓN LÓGICA 2026-06-16: tope = % propio del padre (acotado por
    // maxCommissionPercent), no un flat 25. Ver effectiveVendorCap.
    const max = this.effectiveVendorCap(amb);
    const defaultPct = amb.defaultVendorCommissionPercent
      ? Number(amb.defaultVendorCommissionPercent)
      : 10;
    const commissionPercent = Math.min(defaultPct, max);
    if (commissionPercent <= 0) {
      throw new BadRequestException(
        'Este embajador no tiene comisión configurada para vendedores.',
      );
    }

    // Creamos el ReferralCode role=VENDOR + User AFFILIATE_VENDOR.
    let code = codeGen();
    while (await this.prisma.referralCode.findUnique({ where: { code } })) {
      code = codeGen();
    }
    const slug = await this.allocateSlug(dto.fullName, code);

    const created = await this.prisma.referralCode.create({
      data: {
        code,
        slug,
        ownerName: dto.fullName,
        ownerEmail: dto.email,
        ownerWhatsapp: dto.phone,
        role: 'VENDOR',
        commissionPercent,
        whiteLabelId: await this.resolveAffiliateWhiteLabelId({
          parentWhiteLabelId: amb.whiteLabelId,
        }),
        parentEmbajadorCodeId: amb.id,
        isActive: true,
      },
    });

    const inviteResult = await this.auth
      .inviteAffiliate({
        email: dto.email,
        fullName: dto.fullName,
        role: 'AFFILIATE_VENDOR',
        referralCodeId: created.id,
        phone: dto.phone,
        presetPassword: dto.password,
      })
      .catch((err) => {
        this.logger.warn(
          `inviteAffiliate falló para self-register ${dto.email}: ${(err as Error).message}`,
        );
        return null;
      });
    if (!inviteResult) {
      throw new BadRequestException(
        'No se pudo crear la cuenta. Intentá de nuevo en unos minutos.',
      );
    }

    // Auto-login: emitimos JWT + refresh apuntando al user recién creado.
    const tokens = await this.auth.issueAuthTokensForUserId(
      inviteResult.userId,
      ip ?? null,
    );

    return {
      ...tokens,
      vendor: {
        codeId: created.id,
        code: created.code,
        ownerName: created.ownerName,
        commissionPercent,
      },
      ambassador: {
        code: amb.code,
        ownerName: amb.ownerName,
      },
    };
  }

  /**
   * Lookup público para `/ambassador/register/<influencerCode>`: ¿existe el
   * influencer y está activo? Devuelve el % por defecto del embajador para
   * mostrarlo antes de registrarse. (2026-06-16: el influencer comparte este
   * link para que la gente se autoregistre como embajador bajo él.)
   */
  async lookupSelfRegisterInfluencer(code: string) {
    const norm = code.trim();
    if (!norm) return { valid: false, reason: 'INVALID_CODE' as const };
    const inf = await this.prisma.referralCode.findUnique({
      where: { code: norm },
    });
    if (!inf || inf.role !== 'INFLUENCER') {
      return { valid: false, reason: 'NOT_FOUND' as const };
    }
    if (!inf.isActive) {
      return { valid: false, reason: 'INACTIVE' as const };
    }
    const row = await this.prisma.setting.findUnique({
      where: { key: 'referrals.defaultAmbassadorPercent' },
    });
    const defaultPct = row?.value ? Number(row.value) : COMMISSION_DEFAULTS.ambassadorPct;
    return {
      valid: true as const,
      influencer: {
        code: inf.code,
        ownerName: inf.ownerName,
        slug: inf.slug ?? inf.code.toLowerCase(),
      },
      defaultAmbassadorPercent: defaultPct,
    };
  }

  /**
   * Autoregistro público de un EMBAJADOR bajo un influencer desde
   * `/ambassador/register/<influencerCode>`. Crea ReferralCode role=AMBASSADOR
   * (parentCodeId = influencer) + User AFFILIATE_AMBASSADOR y devuelve tokens
   * para auto-login. Auto-aprobado (el influencer compartió el link a quien
   * confía).
   */
  async selfRegisterAmbassador(
    dto: {
      influencerCode: string;
      fullName: string;
      email: string;
      phone: string;
      password: string;
    },
    ip?: string,
  ) {
    const lookup = await this.lookupSelfRegisterInfluencer(dto.influencerCode);
    if (!lookup.valid) {
      throw new BadRequestException('El link de registro no es válido o está inactivo.');
    }
    const inf = await this.prisma.referralCode.findUnique({
      where: { code: dto.influencerCode.trim() },
    });
    if (!inf || inf.role !== 'INFLUENCER') {
      throw new NotFoundException('Influencer no encontrado');
    }

    await this.assertUniqueAffiliateEmail(dto.email);

    const commissionPercent = lookup.defaultAmbassadorPercent;
    let code = codeGen();
    while (await this.prisma.referralCode.findUnique({ where: { code } })) {
      code = codeGen();
    }
    const slug = await this.allocateSlug(dto.fullName, code);

    const created = await this.prisma.referralCode.create({
      data: {
        code,
        slug,
        ownerName: dto.fullName,
        ownerEmail: dto.email,
        ownerWhatsapp: dto.phone,
        role: 'AMBASSADOR',
        commissionPercent,
        whiteLabelId: await this.resolveAffiliateWhiteLabelId({
          parentWhiteLabelId: inf.whiteLabelId,
        }),
        parentCodeId: inf.id,
        campaignId: inf.campaignId ?? null,
        approvedAt: new Date(),
        source: 'influencer_self_register',
        isActive: true,
      },
    });

    const inviteResult = await this.auth
      .inviteAffiliate({
        email: dto.email,
        fullName: dto.fullName,
        role: 'AFFILIATE_AMBASSADOR',
        referralCodeId: created.id,
        phone: dto.phone,
        presetPassword: dto.password,
      })
      .catch((err) => {
        this.logger.warn(
          `inviteAffiliate falló para ambassador self-register ${dto.email}: ${(err as Error).message}`,
        );
        return null;
      });
    if (!inviteResult) {
      throw new BadRequestException(
        'No se pudo crear la cuenta. Intentá de nuevo en unos minutos.',
      );
    }

    const tokens = await this.auth.issueAuthTokensForUserId(
      inviteResult.userId,
      ip ?? null,
    );

    return {
      ...tokens,
      ambassador: {
        codeId: created.id,
        code: created.code,
        ownerName: created.ownerName,
        commissionPercent,
      },
      influencer: {
        code: inf.code,
        ownerName: inf.ownerName,
      },
    };
  }

  // ============================================================
  //         AUTORREGISTRO PÚBLICO INFLUENCER / EMBAJADOR
  // ============================================================
  //
  // Permite que cualquier persona se registre como afiliado top-level
  // (sin padre) si el SUPER_ADMIN habilitó la feature desde Settings.
  // Diferente de selfRegisterVendor (que requiere ambassadorCode).
  //
  // Settings:
  //  - affiliate.publicRegistration.enabled                — master toggle
  //  - affiliate.publicRegistration.allowInfluencer        — solo INF
  //  - affiliate.publicRegistration.allowAmbassador        — solo AMB
  //  - affiliate.publicRegistration.influencerCommissionPct
  //  - affiliate.publicRegistration.ambassadorCommissionPct

  /** Marca blanca dueña de un HOST (dominio propio) para el registro público de
   *  afiliados. null = Clubify / dominio desconocido → usa la config GLOBAL. */
  async resolveSignupBrandByHost(
    host?: string | null,
  ): Promise<{ id: string; slug: string } | null> {
    const norm = (s?: string | null) => {
      let v = (s ?? '').trim().toLowerCase();
      // El frontend llama a la API en api.soyclubify.com, así que el HOST no
      // sirve; usamos Origin/Referer, que vienen como URL (https://app.selleala
      // .com/...). Extraemos el hostname.
      const m = v.match(/^https?:\/\/([^/:]+)/);
      if (m) v = m[1];
      return v.replace(/^www\./, '').split(':')[0].split('/')[0];
    };
    const h = norm(host);
    if (!h) return null;
    const wls = await this.prisma.whiteLabel.findMany({
      select: { id: true, slug: true, domain: true, appDomain: true },
    });
    const match = wls.find(
      (w) => norm(w.appDomain) === h || norm(w.domain) === h,
    );
    if (!match || match.slug === 'clubify') return null;
    return { id: match.id, slug: match.slug };
  }

  /** Clave de Setting por marca: `<base>.<slug>` para marca blanca; `<base>`
   *  global (Clubify). Cada marca opt-in por separado: NO hereda el toggle de
   *  Clubify → aislamiento (una marca no se activa porque Clubify esté activo). */
  private regKey(base: string, brandSlug?: string | null): string {
    return brandSlug && brandSlug !== 'clubify' ? `${base}.${brandSlug}` : base;
  }

  /** Slug de la marca de un whiteLabelId (para que el admin de una marca edite
   *  SU propia config). null = Clubify (config global). */
  async slugForWhiteLabelId(id?: string | null): Promise<string | null> {
    if (!id) return null;
    const wl = await this.prisma.whiteLabel.findUnique({
      where: { id },
      select: { slug: true },
    });
    return wl?.slug && wl.slug !== 'clubify' ? wl.slug : null;
  }

  // ───────────────────────────────────────────────────────────────────────
  // COMISIÓN FIJA POR MARCA (EXCLUSIVO Sellea — modo FIXED_ONCE)
  // ───────────────────────────────────────────────────────────────────────
  // Una marca puede pagar comisiones de referido como MONTO FIJO en USD, UNA
  // sola vez (no porcentaje, no recurrente). Opt-in por marca vía Setting
  // `referrals.commissionMode.<slug>` = 'FIXED_ONCE'. Montos por rol/origen en
  // `referrals.fixed.{negocio,influencer,embajador}.<slug>`. Clubify y cualquier
  // marca SIN el flag → 'PERCENT_RECURRING' (comportamiento histórico, intacto).

  /** Modo de comisión de una marca por SLUG. Clubify / sin marca nunca es fijo
   *  → devolvemos sin tocar la DB (evita un query por cobro en el hot path). */
  async getBrandCommissionMode(
    brandSlug?: string | null,
  ): Promise<'FIXED_ONCE' | 'PERCENT_RECURRING'> {
    if (!brandSlug || brandSlug === 'clubify') return 'PERCENT_RECURRING';
    const row = await this.prisma.setting.findUnique({
      where: { key: this.regKey('referrals.commissionMode', brandSlug) },
    });
    return row?.value === 'FIXED_ONCE' ? 'FIXED_ONCE' : 'PERCENT_RECURRING';
  }

  /** Igual pero resolviendo el slug desde el whiteLabelId (el motor tiene el id
   *  del código/tenant, no el slug). */
  async getBrandCommissionModeByWhiteLabelId(
    id?: string | null,
  ): Promise<'FIXED_ONCE' | 'PERCENT_RECURRING'> {
    if (!id) return 'PERCENT_RECURRING';
    return this.getBrandCommissionMode(await this.slugForWhiteLabelId(id));
  }

  /** Monto fijo (USD) por rol/origen para una marca FIXED_ONCE.
   *  kind: 'negocio' (auto-registro de un cliente en /refer) | 'influencer' |
   *  'embajador'. Defaults = los de Sellea; sobreescribibles por Setting. */
  async getBrandFixedAmount(
    brandSlug: string | null | undefined,
    kind: 'negocio' | 'influencer' | 'embajador',
  ): Promise<number> {
    const defaults: Record<typeof kind, number> = {
      negocio: 30,
      influencer: 80,
      embajador: 40,
    };
    const row = await this.prisma.setting.findUnique({
      where: { key: this.regKey(`referrals.fixed.${kind}`, brandSlug) },
    });
    const n = Number(row?.value);
    return Number.isFinite(n) && n > 0 ? n : defaults[kind];
  }

  /** whiteLabelIds de TODAS las marcas en modo FIXED_ONCE (2 queries). Lo usan
   *  los crons/recalcs recurrentes para SALTAR esas marcas: su comisión es única
   *  (se paga en el primer cobro), nunca recurrente. */
  async fixedOnceWhiteLabelIds(): Promise<Set<string>> {
    const base = 'referrals.commissionMode.';
    const rows = await this.prisma.setting.findMany({
      where: { key: { startsWith: base }, value: 'FIXED_ONCE' },
      select: { key: true },
    });
    const slugs = rows.map((r) => r.key.slice(base.length)).filter(Boolean);
    if (!slugs.length) return new Set();
    const wls = await this.prisma.whiteLabel.findMany({
      where: { slug: { in: slugs } },
      select: { id: true },
    });
    return new Set(wls.map((w) => w.id));
  }

  /** Config del registro público resuelta por HOST (endpoint público). */
  async getPublicAffiliateRegistrationConfigForHost(host?: string | null) {
    const brand = await this.resolveSignupBrandByHost(host);
    return this.getPublicAffiliateRegistrationConfig(brand?.slug);
  }

  async getPublicAffiliateRegistrationConfig(brandSlug?: string | null) {
    const k = (base: string) => this.regKey(base, brandSlug);
    const keys = [
      k('affiliate.publicRegistration.enabled'),
      k('affiliate.publicRegistration.allowInfluencer'),
      k('affiliate.publicRegistration.allowAmbassador'),
      k('affiliate.publicRegistration.influencerCommissionPct'),
      k('affiliate.publicRegistration.ambassadorCommissionPct'),
    ];
    const settings = await this.prisma.setting.findMany({
      where: { key: { in: keys } },
    });
    const map = new Map(settings.map((s) => [s.key, s.value]));
    const enabled = map.get(k('affiliate.publicRegistration.enabled')) === 'true';
    const allowInfluencer =
      map.get(k('affiliate.publicRegistration.allowInfluencer')) !== 'false';
    const allowAmbassador =
      map.get(k('affiliate.publicRegistration.allowAmbassador')) !== 'false';
    const influencerCommissionPct = Number(
      map.get(k('affiliate.publicRegistration.influencerCommissionPct')) ?? '10',
    );
    const ambassadorCommissionPct = Number(
      map.get(k('affiliate.publicRegistration.ambassadorCommissionPct')) ?? '15',
    );
    return {
      enabled,
      allowInfluencer: enabled && allowInfluencer,
      allowAmbassador: enabled && allowAmbassador,
      influencerCommissionPct,
      ambassadorCommissionPct,
    };
  }

  async updatePublicAffiliateRegistrationConfig(
    patch: {
      enabled?: boolean;
      allowInfluencer?: boolean;
      allowAmbassador?: boolean;
      influencerCommissionPct?: number;
      ambassadorCommissionPct?: number;
    },
    brandSlug?: string | null,
  ) {
    const k = (base: string) => this.regKey(base, brandSlug);
    const writes: Array<[string, string]> = [];
    if (patch.enabled !== undefined) {
      writes.push([k('affiliate.publicRegistration.enabled'), String(patch.enabled)]);
    }
    if (patch.allowInfluencer !== undefined) {
      writes.push([k('affiliate.publicRegistration.allowInfluencer'), String(patch.allowInfluencer)]);
    }
    if (patch.allowAmbassador !== undefined) {
      writes.push([k('affiliate.publicRegistration.allowAmbassador'), String(patch.allowAmbassador)]);
    }
    if (patch.influencerCommissionPct !== undefined) {
      writes.push([
        k('affiliate.publicRegistration.influencerCommissionPct'),
        String(Math.max(0, Math.min(100, patch.influencerCommissionPct))),
      ]);
    }
    if (patch.ambassadorCommissionPct !== undefined) {
      writes.push([
        k('affiliate.publicRegistration.ambassadorCommissionPct'),
        String(Math.max(0, Math.min(100, patch.ambassadorCommissionPct))),
      ]);
    }
    for (const [key, value] of writes) {
      await this.prisma.setting.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      });
    }
    return this.getPublicAffiliateRegistrationConfig(brandSlug);
  }

  async selfRegisterAffiliate(
    dto: {
      role: 'INFLUENCER' | 'AMBASSADOR';
      fullName: string;
      email: string;
      phone: string;
      password: string;
      country?: string;
    },
    ip?: string,
    host?: string | null,
  ) {
    // Marca por el HOST (dominio propio, ej. app.selleala.com): la config y el
    // afiliado se AÍSLAN por marca. null = Clubify → config global.
    const brand = await this.resolveSignupBrandByHost(host);
    const config = await this.getPublicAffiliateRegistrationConfig(brand?.slug);
    if (!config.enabled) {
      throw new BadRequestException('El registro público de afiliados no está habilitado.');
    }
    if (dto.role === 'INFLUENCER' && !config.allowInfluencer) {
      throw new BadRequestException('El registro de influencers no está habilitado.');
    }
    if (dto.role === 'AMBASSADOR' && !config.allowAmbassador) {
      throw new BadRequestException('El registro de embajadores no está habilitado.');
    }

    await this.assertUniqueAffiliateEmail(dto.email);

    const commissionPercent =
      dto.role === 'INFLUENCER'
        ? config.influencerCommissionPct
        : config.ambassadorCommissionPct;
    // COMISIÓN FIJA (Sellea): el afiliado que se auto-registra cobra el monto
    // fijo de pago único de su rol ($80 influencer / $40 embajador), NO el %.
    // Antes se guardaba solo commissionPercent → un afiliado de Sellea nacía en
    // modo porcentaje, incoherente con el resto de la marca. Mismo criterio que
    // el admin (createInfluencer) y el auto-registro de negocio (/refer).
    const fixedCommissionUsd =
      (await this.getBrandCommissionMode(brand?.slug)) === 'FIXED_ONCE'
        ? await this.getBrandFixedAmount(
            brand?.slug,
            dto.role === 'INFLUENCER' ? 'influencer' : 'embajador',
          )
        : null;
    // El % solo es obligatorio cuando la marca NO es de monto fijo.
    if (!fixedCommissionUsd && commissionPercent <= 0) {
      throw new BadRequestException('Comisión no configurada para este rol.');
    }

    let code = codeGen();
    while (await this.prisma.referralCode.findUnique({ where: { code } })) {
      code = codeGen();
    }
    const slug = await this.allocateSlug(dto.fullName, code);

    const created = await this.prisma.referralCode.create({
      data: {
        code,
        slug,
        ownerName: dto.fullName,
        ownerEmail: dto.email,
        ownerWhatsapp: dto.phone,
        country: dto.country?.trim() || null,
        role: dto.role,
        commissionPercent,
        fixedCommissionUsd,
        // El afiliado nace BAJO la marca del host (Sellea en su dominio), no Clubify.
        whiteLabelId: await this.resolveAffiliateWhiteLabelId({
          parentWhiteLabelId: brand?.id ?? null,
        }),
        isActive: true,
      },
    });

    // inviteAffiliate puede fallar (email pertenece a otro role, error
    // transitorio, etc). Si falla, eliminamos la ReferralCode recién
    // creada para no dejarla huérfana — sino el próximo intento del
    // mismo email choca con `assertUniqueAffiliateEmail` y bloquea
    // permanentemente al usuario público.
    const inviteResult = await this.auth
      .inviteAffiliate({
        email: dto.email,
        fullName: dto.fullName,
        role: dto.role === 'INFLUENCER' ? 'AFFILIATE_INFLUENCER' : 'AFFILIATE_AMBASSADOR',
        referralCodeId: created.id,
        phone: dto.phone,
        presetPassword: dto.password,
      })
      .catch((err) => {
        this.logger.warn(
          `inviteAffiliate falló para self-register ${dto.email}: ${(err as Error).message}`,
        );
        return null;
      });
    if (!inviteResult) {
      await this.prisma.referralCode
        .delete({ where: { id: created.id } })
        .catch((e) =>
          this.logger.error(
            `Cleanup de ReferralCode ${created.id} falló: ${(e as Error).message}`,
          ),
        );
      throw new BadRequestException(
        'No se pudo crear la cuenta. Intenta de nuevo en unos minutos.',
      );
    }

    const tokens = await this.auth.issueAuthTokensForUserId(
      inviteResult.userId,
      ip ?? null,
    );

    return {
      ...tokens,
      affiliate: {
        codeId: created.id,
        code: created.code,
        slug: created.slug,
        role: dto.role,
        commissionPercent,
      },
    };
  }

  /**
   * Crea un vendedor bajo un embajador. Sólo el SUPER_ADMIN o el dueño
   * del embajador (acting como AFFILIATE con referralCodeId = embajador)
   * pueden crear.
   *
   * Validaciones:
   *  - Embajador debe ser role=AMBASSADOR y tener allowVendors=true.
   *  - Email único global (asertUniqueAffiliateEmail).
   *  - sum(vendoresExistentes.commissionPercent) + nuevo <= max permitido.
   *    El max es embajador.maxCommissionPercent ?? 25.
   *  - commissionPercent > 0 y <= max.
   */
  async createVendor(
    user: AuthUser,
    dto: {
      embajadorCodeId: string;
      fullName: string;
      email: string;
      whatsapp: string;
      commissionPercent: number;
      /** Si viene, se setea como password del User auto-creado en vez de
       *  un email de reset. El embajador la comparte por WhatsApp/SMS. */
      password?: string;
    },
  ) {
    const embajador = await this.prisma.referralCode.findUnique({
      where: { id: dto.embajadorCodeId },
      include: { childVendors: true },
    });
    if (!embajador) throw new NotFoundException('Afiliado no encontrado');
    if (embajador.role !== 'AMBASSADOR' && embajador.role !== 'INFLUENCER') {
      throw new BadRequestException(
        'Solo embajadores o influencers pueden tener vendedores asociados.',
      );
    }
    if (!embajador.allowVendors) {
      throw new BadRequestException(
        'No tenés activado el módulo de vendedores. Activalo desde tu panel de equipo.',
      );
    }

    // Auth: SUPER_ADMIN o el embajador mismo (via affiliate user
    // linkeado a este ReferralCode).
    const isAuthorized =
      user.role === 'SUPER_ADMIN' ||
      (await this.isUserOwnerOfCode(user, embajador.id));
    if (!isAuthorized) throw new ForbiddenException();

    await this.assertUniqueAffiliateEmail(dto.email);

    // CORRECCIÓN LÓGICA 2026-06-05: la validación es INDIVIDUAL — cada
    // vendedor tiene su propia comisión que se aplica SOLO en sus propias
    // ventas, NO se suma entre vendedores.
    // CORRECCIÓN LÓGICA 2026-06-16: el tope NO es un flat 25%, es el % que
    // el embajador/influencer gana él mismo (acotado por maxCommissionPercent
    // si lo seteó más bajo). El vendedor cobra de la tajada del padre — si
    // recibe más de lo que el padre gana, la empresa sobrepaga. Ver
    // effectiveVendorCap.
    const max = this.effectiveVendorCap(embajador);
    if (dto.commissionPercent <= 0) {
      throw new BadRequestException('La comisión debe ser mayor a 0.');
    }
    if (dto.commissionPercent > max) {
      throw new BadRequestException(
        `La comisión del vendedor (${dto.commissionPercent}%) no puede superar la comisión del embajador/influencer (${max}%), porque sale de su propia comisión.`,
      );
    }

    let code = codeGen();
    while (await this.prisma.referralCode.findUnique({ where: { code } })) {
      code = codeGen();
    }
    const slug = await this.allocateSlug(dto.fullName, code);

    const created = await this.prisma.referralCode.create({
      data: {
        code,
        slug,
        ownerName: dto.fullName,
        ownerEmail: dto.email,
        ownerWhatsapp: dto.whatsapp,
        role: 'VENDOR',
        commissionPercent: dto.commissionPercent,
        whiteLabelId: await this.resolveAffiliateWhiteLabelId({
          user,
          parentWhiteLabelId: embajador.whiteLabelId,
        }),
        parentEmbajadorCodeId: embajador.id,
        isActive: true,
      },
    });

    // Auto-creamos la cuenta AFFILIATE_VENDOR para que el vendedor pueda
    // entrar a /login y ver su panel. Mismo patrón que createVendor del
    // embajador via inviteAffiliate. Si la creación falla (email duplicado
    // que se coló por race, etc), no rompemos — el ReferralCode ya está
    // creado y el admin puede arreglarlo manualmente.
    const presetPassword =
      dto.password?.trim() || this.auth.generateReadablePassword();
    const inviteResult = await this.auth
      .inviteAffiliate({
        email: dto.email,
        fullName: dto.fullName,
        role: 'AFFILIATE_VENDOR',
        referralCodeId: created.id,
        phone: dto.whatsapp,
        presetPassword,
      })
      .catch((err) => {
        this.logger.warn(
          `inviteAffiliate falló para vendor ${dto.email}: ${(err as Error).message}`,
        );
        return null;
      });

    return {
      ...created,
      affiliateCredentials: inviteResult?.password
        ? { email: dto.email, password: inviteResult.password, loginUrl: '/login' }
        : null,
    };
  }

  /** Lista vendedores de un embajador específico. */
  async listVendorsForEmbajador(user: AuthUser, embajadorCodeId: string) {
    const embajador = await this.prisma.referralCode.findUnique({
      where: { id: embajadorCodeId },
      select: {
        id: true,
        role: true,
        maxCommissionPercent: true,
        commissionPercent: true,
      },
    });
    if (!embajador) throw new NotFoundException();
    if (embajador.role !== 'AMBASSADOR' && embajador.role !== 'INFLUENCER') {
      throw new BadRequestException(
        'Solo embajadores o influencers tienen vendedores.',
      );
    }
    const isAuthorized =
      user.role === 'SUPER_ADMIN' ||
      (await this.isUserOwnerOfCode(user, embajador.id));
    if (!isAuthorized) throw new ForbiddenException();

    const vendors = await this.prisma.referralCode.findMany({
      where: { parentEmbajadorCodeId: embajadorCodeId },
      include: {
        _count: { select: { uses: true, receivedCommissions: true } },
      },
      orderBy: [{ isActive: 'desc' }, { ownerName: 'asc' }],
    });
    // CORRECCIÓN LÓGICA 2026-06-16: el tope real es el % propio del padre
    // (acotado por maxCommissionPercent), no un flat 25. Ver effectiveVendorCap.
    const max = this.effectiveVendorCap(embajador);
    // CORRECCIÓN LÓGICA 2026-06-05: ya NO retornamos "available" porque
    // ese concepto era erróneo. Cada vendor tiene su comisión individual
    // que sale del % del embajador en SU venta. No hay "pool" compartido.
    // `vendorCommissionMax` reemplaza el viejo "available" como el tope
    // por vendedor (igual al max del embajador).
    return {
      max,
      vendorCommissionMax: max,
      vendors: vendors.map((v) => ({
        id: v.id,
        code: v.code,
        ownerName: v.ownerName,
        ownerEmail: v.ownerEmail,
        ownerWhatsapp: v.ownerWhatsapp,
        commissionPercent: Number(v.commissionPercent ?? 0),
        isActive: v.isActive,
        createdAt: v.createdAt,
        salesCount: v._count.uses,
        commissionsCount: v._count.receivedCommissions,
      })),
    };
  }

  /** Edita vendedor. */
  async updateVendor(
    user: AuthUser,
    vendorCodeId: string,
    patch: Partial<{
      fullName: string;
      email: string;
      whatsapp: string;
      commissionPercent: number;
    }>,
  ) {
    const vendor = await this.prisma.referralCode.findUnique({
      where: { id: vendorCodeId },
      include: {
        parentEmbajadorCode: { include: { childVendors: true } },
      },
    });
    if (!vendor || vendor.role !== 'VENDOR' || !vendor.parentEmbajadorCode) {
      throw new NotFoundException('Vendedor no encontrado');
    }
    const isAuthorized =
      user.role === 'SUPER_ADMIN' ||
      (await this.isUserOwnerOfCode(user, vendor.parentEmbajadorCode.id));
    if (!isAuthorized) throw new ForbiddenException();

    if (patch.email && patch.email.toLowerCase() !== vendor.ownerEmail.toLowerCase()) {
      await this.assertUniqueAffiliateEmail(patch.email);
    }

    // CORRECCIÓN LÓGICA 2026-06-05: validación INDIVIDUAL del vendor,
    // no suma acumulada. Cada vendedor tiene su propia comisión y se
    // aplica solo en sus propias ventas. Ver createVendor.
    if (typeof patch.commissionPercent === 'number') {
      // CORRECCIÓN LÓGICA 2026-06-16: tope = % propio del padre (acotado
      // por maxCommissionPercent), no un flat 25. Ver effectiveVendorCap.
      const max = this.effectiveVendorCap(vendor.parentEmbajadorCode);
      if (patch.commissionPercent <= 0 || patch.commissionPercent > max) {
        throw new BadRequestException(
          `Comisión inválida. La comisión del vendedor (1-${max}%) no puede superar la comisión del embajador/influencer (${max}%), porque sale de su propia comisión.`,
        );
      }
    }

    const updated = await this.prisma.referralCode.update({
      where: { id: vendor.id },
      data: {
        ownerName: patch.fullName ?? undefined,
        ownerEmail: patch.email ?? undefined,
        ownerWhatsapp: patch.whatsapp ?? undefined,
        commissionPercent:
          patch.commissionPercent !== undefined
            ? patch.commissionPercent
            : undefined,
      },
    });

    // Fase E 2026-06-07: si cambió el %, recalcular comisiones
    // PENDING/APPROVED para que el cambio se refleje inmediato.
    if (
      patch.commissionPercent !== undefined &&
      Number(vendor.commissionPercent ?? 0) !== patch.commissionPercent
    ) {
      await this.audit.log({
        actorId: user.id,
        action: 'vendor.percent.updated',
        resource: `ReferralCode:${vendor.id}`,
        metadata: {
          previousPercent: Number(vendor.commissionPercent ?? 0),
          newPercent: patch.commissionPercent,
        },
      });
      await this.recalc.recalcForRecipientCode({
        recipientCodeId: vendor.id,
        actorId: user.id,
        reason: `Vendedor ${vendor.code} — % actualizado`,
      });
    }
    return updated;
  }

  /** Desactiva vendedor (soft). Sus commissions históricas se mantienen. */
  async deactivateVendor(user: AuthUser, vendorCodeId: string) {
    return this.toggleVendorActive(user, vendorCodeId, false);
  }

  async reactivateVendor(user: AuthUser, vendorCodeId: string) {
    return this.toggleVendorActive(user, vendorCodeId, true);
  }

  private async toggleVendorActive(
    user: AuthUser,
    vendorCodeId: string,
    active: boolean,
  ) {
    const vendor = await this.prisma.referralCode.findUnique({
      where: { id: vendorCodeId },
      include: { parentEmbajadorCode: true },
    });
    if (!vendor || vendor.role !== 'VENDOR' || !vendor.parentEmbajadorCode) {
      throw new NotFoundException('Vendedor no encontrado');
    }
    const isAuthorized =
      user.role === 'SUPER_ADMIN' ||
      (await this.isUserOwnerOfCode(user, vendor.parentEmbajadorCode.id));
    if (!isAuthorized) throw new ForbiddenException();
    // HOTFIX 2026-06-05 (bug #2 CRÍTICO): también flipeamos User.isActive
    // del vendor logueado. Antes solo se tocaba ReferralCode.isActive →
    // el vendor desactivado seguía pudiendo loguear y ver su panel.
    // Tx para que ambos cambios sean atómicos.
    const [updatedCode] = await this.prisma.$transaction([
      this.prisma.referralCode.update({
        where: { id: vendorCodeId },
        data: { isActive: active },
      }),
      ...(vendor.ownerUserId
        ? [
            this.prisma.user.update({
              where: { id: vendor.ownerUserId },
              data: { isActive: active },
            }),
          ]
        : []),
    ]);
    return updatedCode;
  }

  /**
   * Elimina vendedor. Hard delete sólo si NO tiene commissions pendientes.
   * Si tiene, devuelve 409 con mensaje claro y sugerencia de desactivar.
   */
  async deleteVendor(
    user: AuthUser,
    vendorCodeId: string,
    opts: { voidCommissions?: boolean } = {},
  ) {
    const vendor = await this.prisma.referralCode.findUnique({
      where: { id: vendorCodeId },
      include: {
        parentEmbajadorCode: true,
        receivedCommissions: {
          where: { paymentStatus: { in: ['PENDING', 'PARTIAL'] } },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!vendor || vendor.role !== 'VENDOR' || !vendor.parentEmbajadorCode) {
      throw new NotFoundException('Vendedor no encontrado');
    }
    const isAuthorized =
      user.role === 'SUPER_ADMIN' ||
      (await this.isUserOwnerOfCode(user, vendor.parentEmbajadorCode.id));
    if (!isAuthorized) throw new ForbiddenException();

    // Modo "anular y eliminar" (vendedor creado por error): anula las
    // comisiones NO pagadas y desactiva el vendedor. Las pagadas se preservan.
    if (opts.voidCommissions === true) {
      const comms = await this.prisma.commission.findMany({
        where: { recipientCodeId: vendorCodeId },
        select: {
          id: true,
          status: true,
          paymentStatus: true,
          payoutItem: { select: { id: true } },
        },
      });
      let preservedPaid = 0;
      const voidableIds: string[] = [];
      for (const c of comms) {
        const alreadyPaid =
          c.status === 'PAID' ||
          c.paymentStatus === 'PAID' ||
          c.paymentStatus === 'PARTIAL' ||
          !!c.payoutItem;
        if (alreadyPaid) {
          preservedPaid += 1;
          continue;
        }
        if (c.status === 'REJECTED') continue;
        voidableIds.push(c.id);
      }
      if (voidableIds.length > 0) {
        await this.prisma.commission.updateMany({
          where: { id: { in: voidableIds } },
          data: {
            status: 'REJECTED' as CommissionStatus,
            notes: `Anulada al eliminar vendedor por error (${user.email})`,
          },
        });
      }
      await this.prisma.referralCode.update({
        where: { id: vendorCodeId },
        data: { isActive: false },
      });
      this.logger.log(
        `Force-delete(void) Vendor id=${vendorCodeId} voided=${voidableIds.length} preservedPaid=${preservedPaid} by ${user.email}`,
      );
      return {
        ok: true,
        mode: 'soft' as const,
        voided: voidableIds.length,
        preservedPaid,
      };
    }

    if (vendor.receivedCommissions.length > 0) {
      throw new ConflictException(
        'Este vendedor tiene comisiones pendientes — no se puede eliminar. Puedes desactivarlo en su lugar.',
      );
    }
    // HOTFIX 2026-06-05 (bug #11): si tiene CUALQUIER commission histórica
    // (incluyendo PAID), no borramos hard — la cascade SetNull rompería la
    // auditoría ("¿a quién le pagamos esos $200?"). Forzamos soft-delete
    // vía deactivate. El admin puede limpiar manual con SQL si necesita.
    const anyHistoricCommission = await this.prisma.commission.findFirst({
      where: { recipientCodeId: vendorCodeId },
      select: { id: true },
    });
    if (anyHistoricCommission) {
      throw new ConflictException(
        'Este vendedor tiene comisiones históricas pagadas — no se puede eliminar para preservar el rastro contable. Desactivalo en su lugar.',
      );
    }
    await this.prisma.referralCode.delete({ where: { id: vendorCodeId } });
    return { ok: true };
  }

  /**
   * Helper: chequea si el `user` logueado es el dueño del ReferralCode
   * `codeId`. El link existe via ReferralCode.ownerUserId (set en
   * inviteAffiliate cuando se crea la cuenta affiliate). Usado para los
   * gates "el embajador puede gestionar SUS vendedores".
   */
  private async isUserOwnerOfCode(
    user: AuthUser,
    codeId: string,
  ): Promise<boolean> {
    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: { ownerUserId: true },
    });
    return code?.ownerUserId === user.id;
  }

  // ============================================================
  // 3-WAY COMMISSION SPLIT (usado por Hotmart webhook + manual)
  // ============================================================

  /**
   * Resuelve la cadena de atribución para un tenant.
   * Retorna {influencer?, embajador?, vendor?} en base al ReferralUse
   * activo del tenant + parentEmbajadorCodeId si el code es VENDOR.
   *
   * Reglas:
   *  - El tenant tiene N ReferralUse (uno por código que lo refirió).
   *    Tomamos el de status SIGNED_UP/ACTIVE/PAYING más reciente.
   *  - Si el code es role=VENDOR → walking parentEmbajadorCode para
   *    encontrar al embajador, luego embajador.parentCode (si existe)
   *    para encontrar al influencer.
   *  - Si el code es role=AMBASSADOR → embajador directo, sin vendor.
   *    El influencer se resuelve via parentCode.
   *  - Si el code es role=INFLUENCER → solo influencer, sin embajador
   *    ni vendor.
   *
   * `incluirChurned` (2026-09-21) — opcional y OFF por defecto: mira también
   * los use dados de baja. Lo usa SOLO el upgrade a plan anual, y existe por un
   * caso concreto: para subir a anual hay que cancelar antes la suscripción
   * vieja en la pasarela, y ese aviso (`SUBSCRIPTION_CANCELLATION`) pone en
   * CHURNED TODOS los `ReferralUse` del negocio. Con el filtro normal la cadena
   * sale vacía justo después de hacer lo que nosotros mismos pedimos, y el
   * upgrade se completaría con 0 comisiones sin que nadie se entere. El upgrade
   * los devuelve a PAYING en su transacción; esto es lo que le deja verlos
   * ANTES de escribir nada.
   */
  async getAttributionChain(
    tenantId: string,
    opts: { incluirChurned?: boolean } = {},
  ): Promise<{
    influencer: { id: string; commissionPercent: number } | null;
    embajador: { id: string; commissionPercent: number; maxCommissionPercent: number } | null;
    vendor: { id: string; commissionPercent: number } | null;
    sourceCodeId: string | null;
  }> {
    // PDF 925 (2026-06-27): un negocio puede tener MÁS DE UNA atribución viva
    // (ej. Licores El Amanecer tiene el use del EMBAJADOR Santiago→Juan Y, además,
    // un use del INFLUENCER Juan directo). Tomar la más reciente a secas hacía que
    // a veces ganara el influencer-directo → el arqueo esperaba el % completo del
    // influencer (25%) en vez del 5% indirecto, y el embajador quedaba fuera de la
    // cadena (fantasma). Ahora preferimos el rol que representa al VENDEDOR REAL:
    // VENDOR > AMBASSADOR > INFLUENCER, y a igualdad la más reciente. Así la
    // cadena es la del embajador y el influencer queda como indirecto (5%).
    const uses = await this.prisma.referralUse.findMany({
      where: {
        tenantId,
        status: opts.incluirChurned
          ? { in: ['SIGNED_UP', 'ACTIVE', 'PAYING', 'CHURNED'] }
          : { in: ['SIGNED_UP', 'ACTIVE', 'PAYING'] },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        referralCode: {
          include: {
            parentEmbajadorCode: { include: { parentCode: true } },
            parentCode: true,
          },
        },
      },
    });
    // El orden (rol, luego vivo, luego fecha) vive en `elegirUsoQueVendio`: es
    // el MISMO que usan el webhook y «Generar comisión ahora», para que el
    // motor, el arqueo y la generación nunca discrepen de quién vendió.
    const use = elegirUsoQueVendio(uses);
    if (!use) return { ...CADENA_VACIA };
    return cadenaDelCodigo(use.referralCode);
  }

  /**
   * Delega al helper compartido en CommissionExceptionsService.
   * Antes vivía duplicado entre referrals + hotmart — riesgo de drift.
   */
  private resolveExceptionPercent(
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
   * % indirecto del influencer (Setting `referrals.indirectPercent`, default 5).
   * Es lo que cobra el influencer cuando la venta NO la hizo él directo sino
   * un EMBAJADOR (o un vendedor bajo su embajador). Fuente única para que el
   * arqueo y la generación real coincidan (PDF 752 #3).
   */
  private async resolveIndirectPercent(): Promise<number> {
    const row = await this.prisma.setting.findUnique({
      where: { key: 'referrals.indirectPercent' },
    });
    const n = row?.value != null ? Number(row.value) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : 5;
  }

  /**
   * Genera las commission rows para un pago efectivo de un tenant.
   * 3-way split: hasta 3 rows (influencer / embajador / vendor). Si la
   * chain no tiene alguna persona, se omite esa row.
   *
   * Idempotencia: si ya existen commissions con el mismo
   * hotmartTransactionId + recipientCodeId, no las recrea (silent skip).
   *
   * La regla del embajador-vendor: cuando hay vendor, el embajador recibe
   * SU porcentaje MENOS el del vendor. Vendor recibe SU porcentaje
   * completo. Total pagado a la chain = embajador.commissionPercent
   * (vendor sale de ahí, no adicional).
   *
   * Si NO hay atribución para el tenant, retorna [] silencioso.
   */
  /**
   * #11 (2026-06-16): FUENTE ÚNICA del split de comisiones. Devuelve las filas
   * esperadas (influencer / embajador − vendedor / vendedor) para un tenant y
   * un monto base, aplicando las excepciones por-tenant y clampeando el vendor
   * al slice del embajador. La usan TANTO la generación real
   * (generateCommissionsForPayment) COMO la auditoría (auditCommissions), para
   * que el "esperado" nunca se desincronice del cálculo en vivo.
   */
  private async computeExpectedCommissionRows(
    tenantId: string,
    amount: number,
    /**
     * La venta concreta, SOLO al generar: con ella entran las reglas de
     * colaborador. El arqueo y el recálculo no la pasan (su esperado es el del
     * código) y por eso dejan fuera las filas con regla (`tieneReglaPropia`).
     */
    venta?: VentaParaRegla | null,
  ) {
    const chain = await this.getAttributionChain(tenantId);
    const rows: Array<{
      recipientCodeId: string;
      vendorCodeId: string | null;
      amount: number;
      appliedPercent: number;
      reglaId?: string | null;
    }> = [];
    // Modo de reparto del negocio (Fase 3). Default histórico = descuento del
    // upline. Se devuelve para congelarlo (snapshot) en cada comisión.
    const tRow = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { commissionDistributionMode: true, whiteLabelId: true },
    });
    const mode = tRow?.commissionDistributionMode ?? 'DISCOUNT_FROM_INFLUENCER';
    if (!chain.sourceCodeId) return { chain, rows, mode };

    // FIXED_ONCE (Sellea): el ESPERADO es el MONTO FIJO del código que hizo la
    // venta (el referidor), no un % del `amount`. Sin indirecta ni vendor (rangos
    // planos, sin jerarquía). Que el auditor/recalc conozcan esto evita marcar
    // como "mal" una comisión fija correcta y evita que recalcCommissionToExpected
    // / applyAllAuditFindings la recalculen a porcentaje.
    const saleSlug = await this.slugForWhiteLabelId(tRow?.whiteLabelId ?? null);
    if ((await this.getBrandCommissionMode(saleSlug)) === 'FIXED_ONCE') {
      const src = await this.prisma.referralCode.findUnique({
        where: { id: chain.sourceCodeId },
        select: { role: true, fixedCommissionUsd: true },
      });
      const fixedAmt =
        src?.fixedCommissionUsd != null
          ? Number(src.fixedCommissionUsd)
          : await this.getBrandFixedAmount(
              saleSlug,
              src?.role === 'AMBASSADOR' ? 'embajador' : 'influencer',
            );
      rows.push({
        recipientCodeId: chain.sourceCodeId,
        vendorCodeId: null,
        amount: fixedAmt,
        appliedPercent: 0,
      });
      return { chain, rows, mode };
    }

    // Cada nivel puede tener su propia excepción por tenant. Si no hay, cae al
    // % normal del ReferralCode (que vino en `chain`).
    //
    // PDF 752 #3 (2026-06-26): el influencer cobra su % COMPLETO solo cuando la
    // venta la hizo ÉL directo (su code === source de la venta). Si la venta
    // entró por un EMBAJADOR (o un vendedor bajo su embajador), el influencer es
    // INDIRECTO → cobra `referrals.indirectPercent` (5%), no su 10%. Antes el
    // arqueo aplicaba el % completo siempre → "esperaba 10%" en ventas de
    // embajador y marcaba como mal la comisión correcta al 5% (caso Juan Camilo
    // / MOTILART). La excepción por-tenant, si existe, sigue teniendo prioridad.
    const influencerPct = chain.influencer
      ? await this.resolveExceptionPercent(
          tenantId,
          chain.influencer.id,
          pctDePartidaDelInfluencer(
            chain,
            // Solo se lee el Setting si de verdad es indirecto.
            esVentaDirectaDelInfluencer(chain) ? 0 : await this.resolveIndirectPercent(),
          ),
        )
      : 0;
    const embajadorPct = chain.embajador
      ? await this.resolveExceptionPercent(
          tenantId,
          chain.embajador.id,
          chain.embajador.commissionPercent,
        )
      : 0;
    const vendorPctRaw = chain.vendor
      ? await this.resolveExceptionPercent(
          tenantId,
          chain.vendor.id,
          chain.vendor.commissionPercent,
        )
      : 0;

    // Reglas de colaborador de ESTA venta (fija, nueva/renovación, periodicidad,
    // plan). La excepción por cliente sigue ganando: `ajustesParaCadena` no
    // devuelve nada para quien la tenga. La regla de un influencer solo cuenta
    // en SU venta directa: la indirecta (5 %) no es «su comisión».
    const aj = await this.ajustesDeReglas(
      tenantId,
      {
        influencer: chain.influencer && esVentaDirectaDelInfluencer(chain) ? chain.influencer : null,
        embajador: chain.embajador,
        vendor: chain.vendor,
      },
      venta,
    );

    // DISCOUNT (default): el % del vendedor SALE de la tajada del embajador
    // (acotado a ella). ADDITIONAL: el vendedor es un costo extra de la empresa.
    // La aritmética vive en `repartoDeComision`, la misma para todos los caminos.
    rows.push(
      ...repartoDeComision({
        base: amount,
        cadena: chain,
        influencerPct: aj.pct.influencer ?? influencerPct,
        embajadorPct: aj.pct.embajador ?? embajadorPct,
        vendorPctCrudo: aj.pct.vendor ?? vendorPctRaw,
        modo: mode,
        fijos: aj.fijos,
        reglas: aj.reglas,
      }),
    );
    return { chain, rows, mode };
  }

  /**
   * Recalcula las comisiones PENDING/APPROVED de un negocio aplicando el SPLIT
   * actual (respeta el commissionDistributionMode + excepciones), usando la
   * fuente única computeExpectedCommissionRows. Las PAGADAS NO se tocan
   * (histórico). Se dispara al cambiar el modo de reparto del negocio para que
   * las comisiones aún no pagadas reflejen el nuevo reparto.
   */
  async recalcTenantSplit(
    tenantId: string,
    actorId?: string | null,
    reason?: string,
  ): Promise<{ updated: number }> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { subscriptionPriceUsd: true, planPeriodicity: true },
    });
    if (!tenant) return { updated: 0 };
    const base = await this.recalc.getCommissionBase(
      tenant.subscriptionPriceUsd,
      tenant.planPeriodicity ?? '',
    );
    if (base <= 0) return { updated: 0 };

    const { rows, mode } = await this.computeExpectedCommissionRows(tenantId, base);
    const expected = new Map(rows.map((r) => [r.recipientCodeId, r]));

    /**
     * Cada comisión se recalcula sobre el monto CON EL QUE NACIÓ, si lo tiene.
     *
     * Antes se usaba el precio de HOY del negocio para todas. Se ve con el
     * upgrade a anual: el negocio pagaba $150 el trimestre —comisión de $15 aún
     * sin pagar— y al pasarlo a anual su precio pasa a $500; el siguiente
     * cambio de porcentaje o de excepción convertía esa comisión de $15 en una
     * de $50, por un cobro trimestral que nunca fue de $500. En producción, 16
     * de los 29 negocios con comisión viva no tienen ese monto guardado
     * (2026-09-21): para esos no se puede saber, y se deja el de siempre.
     *
     * Javier, 2026-09-21: «si el cliente compra un plan mensual, se genera la
     * comisión en base a ese plan».
     */
    const tablasPorBase = new Map<number, Map<string, { amount: number; appliedPercent: number }>>([[base, expected]]);
    const esperadoPara = async (b: number) => {
      const ya = tablasPorBase.get(b);
      if (ya) return ya;
      const { rows: r } = await this.computeExpectedCommissionRows(tenantId, b);
      const m = new Map(r.map((x) => [x.recipientCodeId, x]));
      tablasPorBase.set(b, m);
      return m;
    };

    const comms = await this.prisma.commission.findMany({
      where: {
        referralUse: { tenantId },
        status: { in: ['PENDING', 'APPROVED'] },
        // La comisión del UPGRADE se queda fuera. Este recálculo hace
        // `amount = base_actual × pct`, y la base actual del negocio después de
        // subirlo a anual son los $500 del plan: la comisión del upgrade, que
        // salió de los $350 que pagó de verdad, pasaría de $87,50 a $125 en
        // cuanto alguien tocara el modo de reparto o el precio del negocio.
        ...NO_ES_DEL_UPGRADE,
      },
      select: {
        id: true,
        amount: true,
        baseAmountUsd: true,
        recipientCodeId: true,
        referralUse: { select: { referralCodeId: true } },
      },
    });

    let updated = 0;
    for (const c of comms) {
      const rid = c.recipientCodeId ?? c.referralUse?.referralCodeId ?? null;
      if (!rid) continue;
      const propia = Number(c.baseAmountUsd);
      const tabla = Number.isFinite(propia) && propia > 0 ? await esperadoPara(propia) : expected;
      const exp = tabla.get(rid);
      if (!exp) continue; // recipient fuera de la cadena actual → no tocar
      const newAmount = exp.amount;
      if (Number(c.amount) === newAmount && c.recipientCodeId === rid) continue;
      await this.prisma.commission.update({
        where: { id: c.id },
        data: {
          amount: newAmount,
          recipientCodeId: rid,
          distributionMode: mode,
          appliedPercent: exp.appliedPercent,
        },
      });
      updated += 1;
      await this.audit
        .log({
          actorId: actorId ?? null,
          tenantId,
          action: 'commission.recalculated',
          resource: `Commission:${c.id}`,
          metadata: {
            reason: reason ?? 'distribution_mode_change',
            recipientCodeId: rid,
            newAmount,
            mode,
          },
        })
        .catch(() => null);
    }
    if (updated > 0) {
      this.logger.log(
        `recalcTenantSplit tenant=${tenantId} mode=${mode} → ${updated} comisiones actualizadas`,
      );
    }
    return { updated };
  }

  async generateCommissionsForPayment(args: {
    tenantId: string;
    paymentAmountUsd: number;
    hotmartTransactionId?: string | null;
    /**
     * Fecha del cobro ya validada por quien llama: el backfill de una
     * asignación la contrasta con el ciclo vigente y, si `lastChargeAt` es de un
     * ciclo cerrado, pasa hoy. Si no viene, se usa `Tenant.lastChargeAt` tal
     * cual, como siempre (el webhook la acaba de escribir).
     */
    businessDate?: Date | null;
    /**
     * Precio del plan de ESTE cobro cuando no es el del negocio (oferta de
     * descuento, `precioDelCobroConDescuento`): la misma cifra que va a
     * Contabilidad. Sin él, manda el precio del negocio o el canónico.
     */
    baseUsd?: number | null;
  }): Promise<{ generated: number; skipped: number }> {
    // 2026-07-31: la base de comisión es SIEMPRE el override manual del tenant
    // (subscriptionPriceUsd, si está seteado >0) o el canónico del plan por
    // periodicidad — NUNCA el monto crudo pagado (args.paymentAmountUsd se
    // ignora para la base; se mantiene en la firma por compatibilidad).
    // 2026-12-12: salvo que el cobro traiga su propio precio (oferta de
    // descuento: TABÚ y Alaska pagaron 75 y la comisión nació sobre 150).
    const tBase = await this.prisma.tenant.findUnique({
      where: { id: args.tenantId },
      select: { subscriptionPriceUsd: true, planPeriodicity: true, lastChargeAt: true },
    });
    const base =
      args.baseUsd != null && Number(args.baseUsd) > 0
        ? Number(args.baseUsd)
        : await this.recalc.getCommissionBase(
            tBase?.subscriptionPriceUsd ?? null,
            tBase?.planPeriodicity ?? null,
          );
    // Defensa: Contabilidad ya tiene este cobro con otra cifra → que se diga
    // ahora, no en la revisión diaria. Solo avisa.
    await vigilarBaseContraContabilidad(this.prisma, this.logger, {
      tenantId: args.tenantId,
      transaccionId: args.hotmartTransactionId ?? null,
      baseUsd: base,
      origen: 'referrals.generateCommissionsForPayment',
    });
    // La venta que leen las reglas de colaborador: ESTE cobro (su fecha, si es
    // nueva o renovación, su periodicidad). Misma fecha que se congela abajo.
    const venta = await this.ventaParaReglas(
      args.tenantId,
      args.hotmartTransactionId ?? null,
      args.businessDate ?? tBase?.lastChargeAt ?? new Date(),
    );
    const { chain, rows, mode } = await this.computeExpectedCommissionRows(
      args.tenantId,
      base,
      venta,
    );
    if (!chain.sourceCodeId) return { generated: 0, skipped: 0 };

    // El ReferralUse que vamos a usar como FK del Commission. Tomamos el
    // más reciente del tenant para el código fuente.
    const use = await this.prisma.referralUse.findFirst({
      where: { tenantId: args.tenantId, referralCodeId: chain.sourceCodeId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true },
    });
    if (!use) return { generated: 0, skipped: 0 };

    // P3 2026-07-02: la comisión se desbloquea 15 días DESPUÉS del pago real en
    // Hotmart (Tenant.lastChargeAt), no desde su createdAt. En el flujo webhook
    // lastChargeAt ya quedó seteado a la fecha del cobro justo antes de esto.
    const tPay = await this.prisma.tenant.findUnique({
      where: { id: args.tenantId },
      select: { lastChargeAt: true },
    });
    // Si quien llama trae la fecha ya validada, manda ella: el `lastChargeAt`
    // crudo puede ser de un ciclo cerrado (ver backfillCommissionForAssignment).
    const fechaDelCobro = args.businessDate ?? tPay?.lastChargeAt ?? null;
    const availableAt = holdReleaseFrom(fechaDelCobro);
    // FECHA DURABLE (2026-08-14): fecha de negocio CONGELADA por comisión = la
    // fecha del cobro real (lastChargeAt = approved_date de Hotmart). Para la 1ª
    // comisión es la COMPRA; para recompras, la de esa renovación. Se persiste
    // en Commission.businessDate y el panel la lee tal cual (sin heurística).
    const businessDate = fechaDelCobro ?? new Date();

    const txId = args.hotmartTransactionId ?? null;

    let generated = 0;
    let skipped = 0;

    // HOTFIX 2026-06-05 (bug #20): wrap en $transaction para que las
    // 3 creates (influencer + embajador + vendor) sean atómicas. Antes,
    // si fallaba a mitad, una segunda invocación con el mismo tx solo
    // dedupeaba las creadas y creaba las faltantes — pero la chain
    // pudo haber cambiado entre invocaciones (% diferentes) → state
    // inconsistente con plata mal calculada. Atómico = todo o nada.
    // FIX 2026-09-01: periodKey (mes de devengamiento) sale del businessDate = la
    // fecha del cobro real, NO del mes en que corre el webhook. Así cada cobro cae
    // en su propio mes y dos cobros de meses distintos nunca colisionan en la
    // UNIQUE(referralUseId, recipientCodeId, periodKey).
    // Si el mes ya tiene la comisión de OTRO cobro (un cobro retrasado que cayó
    // en este mes), la clave lleva el día. Ver `clave-del-periodo.ts`.
    const periodKey = claveDelPeriodo(
      businessDate,
      await this.prisma.commission.findMany({
        where: { referralUseId: use.id, periodKey: monthKey(businessDate) },
        select: { businessDate: true, createdAt: true },
      }),
    );
    // Ventana del MISMO COBRO para el dedup: su fecha ± unos días, no su mes.
    const cycleStart = new Date(businessDate.getTime() - MARGEN_MISMO_COBRO_MS);
    const cycleEnd = new Date(businessDate.getTime() + MARGEN_MISMO_COBRO_MS);
    try {
      const counts = await this.prisma.$transaction(async (tx) => {
        let g = 0;
        let s = 0;
        for (const row of rows) {
          if (txId) {
            const existing = await tx.commission.findFirst({
              where: {
                hotmartTransactionId: txId,
                recipientCodeId: row.recipientCodeId,
              },
              select: { id: true },
            });
            if (existing) {
              s++;
              continue;
            }
          }
          // Dedup por COBRO: si ya hay una comisión para (use, recipient) con la
          // fecha de ESTE cobro (± unos días), es el mismo → skip. Cubre las
          // filas del reconciliador (tx=null), que el check por tx no ve. Antes
          // la ventana era el MES calendario y se comía el segundo cobro real
          // de un mes (Wok Explosivo, 28-sep). Una comisión con OTRA
          // transacción es otro cobro, por cerca que esté.
          const sameCycle = await tx.commission.findFirst({
            where: {
              referralUseId: use.id,
              recipientCodeId: row.recipientCodeId,
              businessDate: { gte: cycleStart, lte: cycleEnd },
              ...(txId
                ? { OR: [{ hotmartTransactionId: null }, { hotmartTransactionId: txId }] }
                : {}),
            },
            select: { id: true },
          });
          if (sameCycle) {
            s++;
            continue;
          }
          try {
            await tx.commission.create({
              data: {
                referralUseId: use.id,
                amount: row.amount,
                status: 'PENDING',
                paymentStatus: 'PENDING',
                amountPaid: 0,
                recipientCodeId: row.recipientCodeId,
                vendorCodeId: row.vendorCodeId,
                hotmartTransactionId: txId,
                externalTxId: txId,
                periodKey,
                availableAt,
                businessDate,
                // Snapshot contable congelado (Fase 4). base = override manual
                // del tenant o canónico del plan (nunca el monto crudo FX).
                distributionMode: mode,
                baseAmountUsd: base,
                appliedPercent: row.appliedPercent,
                // Con regla de colaborador: el arqueo y los recálculos la dejan en paz.
                ...(row.reglaId ? { reglaColaboradorId: row.reglaId } : {}),
              },
            });
            g++;
          } catch (e: any) {
            if (e?.code === 'P2002') {
              // UNIQUE(referralUseId, recipientCodeId, periodKey) hit —
              // ya existe esa commission para este mes. Skip silente.
              s++;
              continue;
            }
            throw e;
          }
        }
        return { generated: g, skipped: s };
      });
      generated = counts.generated;
      skipped = counts.skipped;
    } catch (e: any) {
      this.logger.warn(
        `generateCommissionsForPayment falló: ${e?.message}. Sin estado parcial creado.`,
      );
    }
    // Un cobro con comisión ES la conversión: el registro del que vendió pasa a
    // PAYING, igual que hace el camino del embajador/influencer en el webhook.
    // Sin esto el registro de un vendedor se quedaba en SIGNED_UP para siempre
    // (nadie más lo convierte) y los paneles lo contaban como no convertido.
    if (generated > 0 && use.status === 'SIGNED_UP') {
      await this.prisma.referralUse
        .update({
          where: { id: use.id },
          data: { status: 'PAYING', convertedAt: new Date() },
        })
        .catch(() => null);
    }
    return { generated, skipped };
  }

  /**
   * Punto 2 (2026-07-01): genera la comisión de un GRUPO EMPRESARIAL cuando entra
   * su cobro recurrente. UNA comisión por el BRUTO del grupo (precio canónico de
   * su periodicidad) al recipiente elegido = %_de_su_código × bruto. Misma regla
   * única del Punto 1. Idempotente por (grupo, recipiente, período) o txId.
   */
  async generateGroupCommission(args: {
    groupId: string;
    hotmartTransactionId?: string | null;
    /** Día del cobro en la pasarela. Sin él, el del grupo o hoy. */
    fechaDelCobro?: Date | null;
  }): Promise<{ generated: boolean; reason?: string }> {
    const group = await this.prisma.businessGroup.findUnique({
      where: { id: args.groupId },
      select: { id: true, name: true, referralCodeId: true, planPeriodicity: true, priceUsd: true, lastChargeAt: true },
    });
    if (!group?.referralCodeId) return { generated: false, reason: 'grupo-sin-recipiente' };
    const code = await this.prisma.referralCode.findUnique({
      where: { id: group.referralCodeId },
      select: { id: true, commissionPercent: true, isActive: true, whiteLabelId: true },
    });
    if (!code || code.isActive === false) return { generated: false, reason: 'code-inactivo' };
    // FIXED_ONCE (Sellea): las comisiones de GRUPO son porcentuales y recurrentes
    // → no aplican al modelo de pago único. Se saltan para no pagarle % a una
    // marca de monto fijo.
    if (
      (await this.getBrandCommissionModeByWhiteLabelId(code.whiteLabelId)) ===
      'FIXED_ONCE'
    ) {
      return { generated: false, reason: 'marca-pago-unico' };
    }
    // BRUTO = precio REAL del grupo (priceUsd, ej: 3×$50=$150) si está seteado;
    // sino cae al canónico de la periodicidad.
    const base =
      group.priceUsd != null && Number(group.priceUsd) > 0
        ? Number(group.priceUsd)
        : await this.recalc.getCommissionBase(null, group.planPeriodicity ?? null);
    const pct = Number(code.commissionPercent ?? 0);
    if (!(base > 0) || !(pct > 0)) return { generated: false, reason: 'base-o-pct-0' };
    const amount = Math.round(base * pct) / 100;
    const now = new Date();
    const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    // Dedup: 1 por (grupo, recipiente, período) o por txId repetido.
    const existing = await this.prisma.commission.findFirst({
      where: {
        businessGroupId: group.id,
        recipientCodeId: code.id,
        OR: [
          { periodKey },
          ...(args.hotmartTransactionId
            ? [{ hotmartTransactionId: args.hotmartTransactionId }]
            : []),
        ],
      },
      select: { id: true },
    });
    if (existing) return { generated: false, reason: 'dedup' };
    await this.prisma.commission.create({
      data: {
        businessGroupId: group.id,
        referralUseId: null,
        recipientCodeId: code.id,
        amount,
        baseAmountUsd: base,
        appliedPercent: pct,
        currency: 'USD',
        status: 'PENDING',
        periodKey,
        // P3 2026-07-02: desbloqueo 15d después del cobro del grupo en Hotmart.
        // GUARD B6/R4: clamp si group.lastChargeAt está viejo.
        availableAt: holdReleaseFrom(group.lastChargeAt),
        // Fecha de venta. Esta ruta no la escribía y la comisión de Mística del
        // 17-oct salió «sin fecha de venta» en el cierre de octubre, aunque el
        // cobro estaba en el extracto de Hotmart.
        businessDate: args.fechaDelCobro ?? group.lastChargeAt ?? new Date(),
        hotmartTransactionId: args.hotmartTransactionId ?? null,
      },
    });
    this.logger.log(
      `Comisión de grupo "${group.name}": $${amount} (${pct}% de $${base}) → code ${code.id}`,
    );
    return { generated: true };
  }

  /**
   * #11 (2026-06-16): AUDITORÍA AVANZADA de comisiones (read-only). Recalcula
   * el split esperado DESDE LA FUENTE ORIGINAL (computeExpectedCommissionRows +
   * getCommissionBase, los mismos que usa el webhook de Hotmart) y lo compara
   * contra las comisiones vivas (PENDING/APPROVED). Cubre influencers,
   * embajadores y vendedores, y detecta:
   *   - WRONG_AMOUNT : monto ≠ base × % esperado (incluye el slice del vendedor
   *                    y la tajada reducida del embajador, que la auditoría
   *                    vieja marcaba como falso positivo)
   *   - DUPLICATE    : >1 fila viva con mismo recipient + periodo
   *   - PHANTOM      : recipiente que ya no está en la cadena de atribución,
   *                    code inactivo, o tenant borrado (comisión fantasma)
   * No modifica nada — devuelve hallazgos para revisión/acción manual.
   */
  async auditCommissions(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const TOL = 0.01;
    const r2 = (n: number) => Math.round(n * 100) / 100;

    // SOCIO se genera aparte (10% global): lo incluimos como "esperado" para
    // no marcarlo como fantasma.
    const socioRow = await this.prisma.setting.findUnique({
      where: { key: 'referrals.socioCodeId' },
    });
    const socioCodeId = socioRow?.value || null;
    let socioPct: number = COMMISSION_DEFAULTS.socioPct;
    if (socioCodeId) {
      const s = await this.prisma.referralCode.findUnique({
        where: { id: socioCodeId },
        select: { commissionPercent: true },
      });
      if (s) {
        socioPct = Number(s.commissionPercent ?? COMMISSION_DEFAULTS.socioPct);
      }
    }

    // PDF 752 #2 (2026-06-26): arqueo COMPLETO. Antes solo {PENDING,APPROVED}
    // ("vivas") → dejaba fuera PAGADAS, BLOQUEADAS y RETENIDAS, mostrando solo
    // unas pocas. Ahora recorre el 100% de las comisiones reales SIN importar
    // estado (PENDING=bloqueada, APPROVED=disponible, PAID=pagada, RETAINED=
    // retenida). Excluimos REJECTED (cancelada/anulada, nunca suma) y ADJUSTMENT
    // (asiento negativo de clawback, no es una comisión a validar contra base×%).
    const live = await this.prisma.commission.findMany({
      where: {
        status: { in: ['PENDING', 'APPROVED', 'PAID', 'RETAINED'] },
        // Punto 2: las comisiones de GRUPO no son por-tenant → se excluyen de
        // este arqueo (sino saldrían como PHANTOM "sin-tenant").
        businessGroupId: null,
        // Ni la de EQUIPO, por lo mismo: no tiene negocio detrás.
        AND: [NO_ES_DE_EQUIPO],
        ...(user.whiteLabelId
          ? { referralUse: { tenant: { whiteLabelId: user.whiteLabelId } } }
          : {}),
      },
      select: {
        id: true,
        amount: true,
        baseAmountUsd: true,
        status: true,
        periodKey: true,
        recipientCodeId: true,
        reglaColaboradorId: true,
        createdAt: true,
        recipientCode: {
          select: { ownerName: true, role: true, isActive: true },
        },
        referralUse: {
          select: {
            referralCodeId: true,
            tenant: {
              select: {
                id: true,
                brandName: true,
                deletedAt: true,
                planPeriodicity: true,
                subscriptionPriceUsd: true,
              },
            },
          },
        },
      },
    });

    type Finding = {
      type: 'WRONG_AMOUNT' | 'DUPLICATE' | 'PHANTOM';
      reason?: string;
      tenant: string | null;
      recipient: string;
      role: string | null;
      status?: string;
      periodKey: string | null;
      actual: number;
      expected?: number;
      commissionId: string;
    };
    const findings: Finding[] = [];
    const push = (f: Finding) => findings.push(f);

    // Agrupar comisiones vivas por tenant para una sola pasada de cálculo.
    const byTenant = new Map<string, typeof live>();
    for (const c of live) {
      const tid = c.referralUse?.tenant?.id;
      if (!tid) {
        push({
          type: 'PHANTOM',
          reason: 'sin-tenant',
          tenant: null,
          recipient: c.recipientCode?.ownerName ?? '(?)',
          role: c.recipientCode?.role ?? null,
          periodKey: c.periodKey,
          actual: Number(c.amount),
          commissionId: c.id,
        });
        continue;
      }
      const arr = byTenant.get(tid) ?? [];
      arr.push(c);
      byTenant.set(tid, arr);
    }

    for (const [tid, rows] of byTenant) {
      const t = rows[0].referralUse!.tenant!;
      if (t.deletedAt) {
        for (const c of rows) {
          push({
            type: 'PHANTOM',
            reason: 'tenant-borrado',
            tenant: t.brandName,
            recipient: c.recipientCode?.ownerName ?? '(?)',
            role: c.recipientCode?.role ?? null,
            periodKey: c.periodKey,
            actual: Number(c.amount),
            commissionId: c.id,
          });
        }
        continue;
      }
      // PDF 2026-06-30: la base ESPERADA es el MONTO BRUTO REAL de la compra,
      // congelado en cada comisión (baseAmountUsd). NO recalcular desde el
      // subscriptionPriceUsd actual del negocio, que puede haber quedado en NETO
      // (ej. Valmont $148.6 → esperaba $14.86) o haber cambiado. Fallback al
      // precio real/canónico solo para filas legacy sin baseAmountUsd.
      //
      // Las filas de MONTO LIBRE (UPG-…, IMPL-…) NO entran en esta deducción.
      // Su base es un monto pactado suelto —350 por pasar a anual, 500 por la
      // implementación—, así que colarlas aquí convierte el `max` en la base de
      // referencia del negocio y saca por mal importe TODAS las mensuales. Se
      // evalúan aparte, cada una contra la suya (más abajo).
      const snapBases = rows
        .filter((c) => !esDeMontoLibre(c.periodKey))
        .map((c) => Number(c.baseAmountUsd))
        .filter((v) => Number.isFinite(v) && v > 0);
      const base = snapBases.length
        ? Math.max(...snapBases)
        : await this.recalc.getCommissionBase(
            t.subscriptionPriceUsd ?? null,
            t.planPeriodicity,
          );
      // Tabla de esperados por base. Memorizada: el negocio típico solo usa
      // una (la suya), y las de monto libre reutilizan la misma si coinciden.
      const tablasPorBase = new Map<number, Map<string, number>>();
      const esperadoPara = async (b: number) => {
        const yaEsta = tablasPorBase.get(b);
        if (yaEsta) return yaEsta;
        const { rows: expRows } = await this.computeExpectedCommissionRows(tid, b);
        const m = new Map<string, number>();
        for (const er of expRows) m.set(er.recipientCodeId, er.amount);
        if (socioCodeId && b > 0) m.set(socioCodeId, r2((b * socioPct) / 100));
        tablasPorBase.set(b, m);
        return m;
      };
      const expected = await esperadoPara(base);

      const seen = new Set<string>();
      for (const c of rows) {
        const key = `${c.recipientCodeId ?? 'null'}|${c.periodKey ?? 'null'}`;
        if (seen.has(key)) {
          push({
            type: 'DUPLICATE',
            tenant: t.brandName,
            recipient: c.recipientCode?.ownerName ?? '(?)',
            role: c.recipientCode?.role ?? null,
            periodKey: c.periodKey,
            actual: Number(c.amount),
            commissionId: c.id,
          });
          continue;
        }
        seen.add(key);

        if (c.recipientCode?.isActive === false) {
          push({
            type: 'PHANTOM',
            reason: 'code-inactivo',
            tenant: t.brandName,
            recipient: c.recipientCode?.ownerName ?? '(?)',
            role: c.recipientCode?.role ?? null,
            periodKey: c.periodKey,
            actual: Number(c.amount),
            commissionId: c.id,
          });
          continue;
        }
        // Una fila de MONTO LIBRE se juzga contra SU PROPIA base congelada, no
        // contra la del negocio: el upgrade de 350 no tiene por qué parecerse
        // al mensual de 68. Si no la tiene, no se puede decir nada de ella y se
        // deja en paz — inventarle un esperado es exactamente el error que
        // convertía una comisión de $17 en una de $125.
        // Una comisión nacida de una REGLA de colaborador (fija, renovación…)
        // no tiene esperado deducible desde el código: el arqueo la daría por
        // mal importe y «Corregir todo» la devolvería al % del código. La
        // juzga su regla, que ya se aplicó al crearla.
        if (tieneReglaPropia(c)) continue;
        let tabla = expected;
        if (esDeMontoLibre(c.periodKey)) {
          const propia = Number(c.baseAmountUsd);
          if (!Number.isFinite(propia) || propia <= 0) continue;
          tabla = await esperadoPara(propia);
        }
        const exp = c.recipientCodeId
          ? tabla.get(c.recipientCodeId)
          : undefined;
        if (exp === undefined) {
          push({
            type: 'PHANTOM',
            reason: 'fuera-de-cadena',
            tenant: t.brandName,
            recipient: c.recipientCode?.ownerName ?? '(?)',
            role: c.recipientCode?.role ?? null,
            periodKey: c.periodKey,
            actual: Number(c.amount),
            commissionId: c.id,
          });
        } else if (Math.abs(Number(c.amount) - exp) > TOL) {
          push({
            type: 'WRONG_AMOUNT',
            tenant: t.brandName,
            recipient: c.recipientCode?.ownerName ?? '(?)',
            role: c.recipientCode?.role ?? null,
            status: c.status,
            periodKey: c.periodKey,
            actual: Number(c.amount),
            expected: exp,
            commissionId: c.id,
          });
        }
      }
    }

    const summary = {
      auditedTenants: byTenant.size,
      liveCommissions: live.length,
      wrongAmount: findings.filter((f) => f.type === 'WRONG_AMOUNT').length,
      duplicates: findings.filter((f) => f.type === 'DUPLICATE').length,
      phantom: findings.filter((f) => f.type === 'PHANTOM').length,
      deltaUsd: r2(
        findings
          .filter((f) => f.type === 'WRONG_AMOUNT')
          .reduce((s, f) => s + (f.actual - (f.expected ?? 0)), 0),
      ),
    };
    return { summary, findings };
  }

  /**
   * PDF 752 #2.2 (2026-06-26): corrige UNA comisión al monto ESPERADO del arqueo.
   * Acción individual y explícita por fila (nunca automática). Recalcula
   * base × % correcto con la MISMA fuente que el arqueo
   * (computeExpectedCommissionRows → incluye la regla 5% influencer-vía-embajador
   * y el corte del socio) y actualiza el `amount`. Si la comisión ya estaba
   * PAGADA, alinea también `amountPaid` (invariante de pago). Audita el cambio.
   * NUNCA toca REJECTED/ADJUSTMENT ni comisiones fantasma (sin tenant/recipiente
   * o fuera de la cadena) — esas se revisan a mano.
   */
  async recalcCommissionToExpected(user: AuthUser, commissionId: string) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const c = await this.prisma.commission.findUnique({
      where: { id: commissionId },
      select: {
        id: true,
        amount: true,
        amountPaid: true,
        baseAmountUsd: true,
        status: true,
        periodKey: true,
        recipientCodeId: true,
        reglaColaboradorId: true,
        participacionId: true,
        referralUse: {
          select: {
            tenant: {
              select: {
                id: true,
                brandName: true,
                whiteLabelId: true,
                planPeriodicity: true,
                subscriptionPriceUsd: true,
              },
            },
          },
        },
      },
    });
    if (!c) throw new NotFoundException('Comisión no encontrada');
    // Aislamiento por marca (igual que el arqueo).
    if (
      user.whiteLabelId &&
      c.referralUse?.tenant?.whiteLabelId !== user.whiteLabelId
    ) {
      throw new ForbiddenException('Esta comisión no pertenece a tu marca.');
    }
    if (c.status === 'REJECTED' || c.status === 'ADJUSTMENT') {
      throw new BadRequestException(
        'Las comisiones canceladas o de ajuste no se recalculan.',
      );
    }
    // Las reglas nunca cambian comisiones ya creadas, y este botón tampoco puede
    // cambiar lo que creó una regla: recalcular la llevaría al % del código.
    if (tieneReglaPropia(c)) {
      throw new BadRequestException(
        'Esta comisión salió de una regla (de colaborador o una participación global) con su propia ' +
          'base y su propio %. No se recalcula automáticamente; si el importe está mal, ajústalo a mano.',
      );
    }
    const tenant = c.referralUse?.tenant;
    if (!tenant) {
      throw new BadRequestException(
        'La comisión no tiene negocio asociado (fantasma): revísala manualmente.',
      );
    }
    if (!c.recipientCodeId) {
      throw new BadRequestException(
        'La comisión no tiene destinatario: revísala manualmente.',
      );
    }
    // La comisión de un UPGRADE no se recalcula, y punto. Su importe salió de
    // un monto pactado una sola vez —lo que el negocio pagó de verdad por pasar
    // a anual— y aquí no hay forma de deducirlo: recalcular la llevaría al
    // precio ACTUAL del negocio, que después del upgrade son los $500 del
    // anual, y convertiría una comisión de $87,50 en una de $125.
    if (esDelUpgrade(c.periodKey)) {
      throw new BadRequestException(
        'Esta es la comisión de un upgrade a plan anual: se calculó sobre el monto que el ' +
          'negocio pagó de verdad por el cambio, no sobre el precio del plan. No se recalcula ' +
          'automáticamente. Si el importe está mal, ajústalo a mano.',
      );
    }
    // PDF 2026-06-30: usar el MONTO BRUTO congelado de esta comisión
    // (baseAmountUsd) — misma regla que el arqueo. Nunca el subscriptionPriceUsd
    // actual (puede ser neto/haber cambiado). Fallback canónico solo si falta.
    const baseCongelada =
      c.baseAmountUsd != null && Number(c.baseAmountUsd) > 0
        ? Number(c.baseAmountUsd)
        : null;
    // …y para una fila de monto libre SIN base congelada, el fallback tampoco
    // vale: el precio del plan no tiene nada que ver con lo que se pactó por
    // esa implementación. Sin base propia no hay esperado que valga.
    if (baseCongelada == null && esDeMontoLibre(c.periodKey)) {
      throw new BadRequestException(
        'Esta comisión es de un cargo pactado aparte (implementación o upgrade) y no tiene ' +
          'guardado el monto sobre el que se calculó. Recalcularla usaría el precio del plan ' +
          'del negocio, que no es su base. Revísala a mano.',
      );
    }
    const base =
      baseCongelada ??
      (await this.recalc.getCommissionBase(
        tenant.subscriptionPriceUsd ?? null,
        tenant.planPeriodicity,
      ));
    const { rows } = await this.computeExpectedCommissionRows(tenant.id, base);
    const expectedMap = new Map<string, number>();
    for (const r of rows) expectedMap.set(r.recipientCodeId, r.amount);
    // SOCIO (10% global) — mismo "esperado" que el arqueo.
    const socioRow = await this.prisma.setting.findUnique({
      where: { key: 'referrals.socioCodeId' },
    });
    const socioCodeId = socioRow?.value || null;
    if (socioCodeId && base > 0) {
      let socioPct: number = COMMISSION_DEFAULTS.socioPct;
      const s = await this.prisma.referralCode.findUnique({
        where: { id: socioCodeId },
        select: { commissionPercent: true },
      });
      if (s) socioPct = Number(s.commissionPercent ?? COMMISSION_DEFAULTS.socioPct);
      expectedMap.set(socioCodeId, Math.round(base * socioPct) / 100);
    }
    const expected = expectedMap.get(c.recipientCodeId);
    if (expected === undefined) {
      throw new BadRequestException(
        'Esta comisión no corresponde a la cadena de atribución actual (fantasma). Revísala manualmente.',
      );
    }
    const previousAmount = Number(c.amount);
    // PDF 2026-06-30: "Actualizar" NUNCA degrada un valor ya correcto. Si el
    // monto actual ya coincide con el esperado (regla base × %), no tocamos nada.
    if (Math.abs(previousAmount - expected) <= 0.01) {
      return {
        ok: true as const,
        unchanged: true as const,
        brandName: tenant.brandName,
        amount: previousAmount,
        expected,
        base,
      };
    }
    const data: { amount: number; amountPaid?: number } = { amount: expected };
    // Invariante de pago: si ya estaba pagada, el amountPaid debe seguir = amount.
    if (c.status === 'PAID') data.amountPaid = expected;
    await this.prisma.commission.update({ where: { id: c.id }, data });

    await this.audit.log({
      actorId: user.id,
      tenantId: tenant.id,
      action: 'commission.recalc_to_expected',
      resource: `commission:${c.id}`,
      metadata: {
        brandName: tenant.brandName,
        base,
        previousAmount,
        newAmount: expected,
        status: c.status,
      },
    });

    return {
      ok: true,
      commissionId: c.id,
      previousAmount,
      newAmount: expected,
      base,
    };
  }

  /**
   * 2026-07-17: CORRIGE un hallazgo DUPLICATE o PHANTOM del arqueo avanzado
   * marcando REJECTED las comisiones sobrantes. Acción explícita del SUPER_ADMIN.
   *  - PHANTOM  : rechaza esa comisión (recipiente fuera de cadena / code
   *               inactivo / tenant borrado).
   *  - DUPLICATE: resuelve el grupo (referralUseId, recipientCodeId, periodKey)
   *               y CONSERVA la del cobro real (con hotmartTransactionId/
   *               externalTxId — la más antigua si hay varias); rechaza el resto
   *               (las fantasma del cron sin tx). Si ninguna tiene tx, conserva
   *               la más antigua.
   * NUNCA toca PAID/REJECTED (guard de status atómico). Audita cada cambio.
   */
  async rejectAuditFinding(
    user: AuthUser,
    commissionId: string,
    type: 'DUPLICATE' | 'PHANTOM',
  ): Promise<{ ok: true; rejected: number; kept: string | null; type: string }> {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const c = await this.prisma.commission.findUnique({
      where: { id: commissionId },
      select: {
        id: true,
        status: true,
        referralUseId: true,
        recipientCodeId: true,
        periodKey: true,
        referralUse: {
          select: {
            tenantId: true,
            tenant: { select: { brandName: true, whiteLabelId: true } },
          },
        },
      },
    });
    if (!c) throw new NotFoundException('Comisión no encontrada');
    if (
      user.whiteLabelId &&
      c.referralUse?.tenant?.whiteLabelId !== user.whiteLabelId
    ) {
      throw new ForbiddenException('Esta comisión no pertenece a tu marca.');
    }

    let toReject: string[] = [];
    let kept: string | null = null;

    if (type === 'DUPLICATE' && c.referralUseId && c.recipientCodeId) {
      // Leemos el grupo COMPLETO (incluidas PAID/RETAINED) para elegir el keeper
      // correcto: la del cobro real (con tx), la más antigua; una PAID con tx
      // gana. Así, si la real ya se pagó, NO conservamos viva la fantasma.
      const group = await this.prisma.commission.findMany({
        where: {
          referralUseId: c.referralUseId,
          recipientCodeId: c.recipientCodeId,
          periodKey: c.periodKey,
          status: { in: ['PENDING', 'APPROVED', 'PAID', 'RETAINED'] },
        },
        select: {
          id: true,
          status: true,
          hotmartTransactionId: true,
          externalTxId: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      });
      if (group.length <= 1) {
        return { ok: true, rejected: 0, kept: group[0]?.id ?? null, type };
      }
      const withTx = group.filter(
        (g) => g.hotmartTransactionId || g.externalTxId,
      );
      kept = (withTx[0] ?? group[0]).id;
      // Solo se rechazan las VIVAS (PENDING/APPROVED); las PAID/RETAINED no se
      // tocan aunque no sean el keeper (dinero ya liquidado).
      toReject = group
        .filter(
          (g) =>
            g.id !== kept &&
            (g.status === 'PENDING' || g.status === 'APPROVED'),
        )
        .map((g) => g.id);
    } else if (type === 'DUPLICATE') {
      // DUPLICATE legacy sin clave de grupo (recipientCodeId null): no se puede
      // deducir con seguridad cuál conservar → revisión manual.
      throw new BadRequestException(
        'Comisión duplicada sin destinatario/período — resuélvela manualmente.',
      );
    } else {
      // PHANTOM: rechazar esta comisión.
      toReject = [c.id];
    }

    if (toReject.length === 0) {
      return { ok: true, rejected: 0, kept, type };
    }

    const result = await this.prisma.commission.updateMany({
      where: { id: { in: toReject }, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'REJECTED' },
    });
    // Auditamos SOLO las que quedaron REJECTED de verdad (una fila pudo pasar a
    // PAID entre el read y el update → el guard atómico no la tocó).
    const rejectedIds =
      result.count === toReject.length
        ? toReject
        : (
            await this.prisma.commission.findMany({
              where: { id: { in: toReject }, status: 'REJECTED' },
              select: { id: true },
            })
          ).map((x) => x.id);
    for (const id of rejectedIds) {
      await this.audit.log({
        actorId: user.id,
        tenantId: c.referralUse?.tenantId ?? null,
        action: 'commission.audit_rejected',
        resource: `commission:${id}`,
        metadata: {
          type,
          brandName: c.referralUse?.tenant?.brandName ?? null,
          keptCommissionId: kept,
          source: 'advanced_audit',
        },
      });
    }
    return { ok: true, rejected: result.count, kept, type };
  }

  /**
   * 2026-07-17: "CORREGIR TODO" — corre el arqueo avanzado y aplica la corrección
   * adecuada a cada hallazgo: WRONG_AMOUNT → recalcula al esperado; DUPLICATE →
   * conserva la del cobro real y rechaza las fantasma; PHANTOM → rechaza.
   * Procesa primero los rechazos (para no recalcular filas que se van a anular),
   * deduplica por commissionId, y nunca toca PAID. Devuelve un resumen.
   */
  async applyAllAuditFindings(user: AuthUser): Promise<{
    total: number;
    fixedAmounts: number;
    rejectedDuplicate: number;
    rejectedPhantom: number;
    skipped: number;
  }> {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const { findings } = await this.auditCommissions(user);
    // Rechazos primero (PHANTOM, DUPLICATE), recálculos después.
    const order = { PHANTOM: 0, DUPLICATE: 1, WRONG_AMOUNT: 2 } as const;
    const sorted = [...findings].sort((a, b) => order[a.type] - order[b.type]);
    const processed = new Set<string>();
    let fixedAmounts = 0;
    let rejectedDuplicate = 0;
    let rejectedPhantom = 0;
    let skipped = 0;
    for (const f of sorted) {
      if (processed.has(f.commissionId)) continue;
      processed.add(f.commissionId);
      try {
        if (f.type === 'WRONG_AMOUNT') {
          // NUNCA tocar dinero ya pagado/retenido en la acción MASIVA. El
          // recálculo de una PAID solo se permite por la acción individual.
          if (f.status === 'PAID' || f.status === 'RETAINED') {
            skipped += 1;
            continue;
          }
          const r = await this.recalcCommissionToExpected(user, f.commissionId);
          if (!('unchanged' in r && r.unchanged)) fixedAmounts += 1;
        } else {
          const r = await this.rejectAuditFinding(user, f.commissionId, f.type);
          if (f.type === 'DUPLICATE') rejectedDuplicate += r.rejected;
          else rejectedPhantom += r.rejected;
        }
      } catch (e) {
        this.logger.warn(
          `applyAllAuditFindings: saltado ${f.type} ${f.commissionId}: ${(e as Error)?.message}`,
        );
        skipped += 1;
      }
    }
    return {
      total: findings.length,
      fixedAmounts,
      rejectedDuplicate,
      rejectedPhantom,
      skipped,
    };
  }

  /**
   * #5 (2026-06-16): IMPLEMENTACIÓN PAGADA. Genera comisiones sobre un monto
   * libre (lo que el negocio pagó por la implementación, ej $100/$200/$500/
   * $1000) usando EXACTAMENTE el mismo split que una venta normal
   * (influencer / embajador − vendedor / vendedor, con excepciones por
   * tenant). NO es recurrente: es un cargo único. Usa un periodKey único
   * `IMPL-...` para no colisionar con la comisión de suscripción del mes ni
   * deduplicarse contra ella, y para permitir varias implementaciones.
   */
  async generateImplementationCommission(
    user: AuthUser,
    tenantId: string,
    amountUsd: number,
  ): Promise<{ generated: number; total: number }> {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const amount = Number(amountUsd);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('El valor de implementación debe ser > 0');
    }

    // FIXED_ONCE (Sellea): no existe comisión de implementación aparte — el
    // modelo es UN solo monto fijo por referido. La bloqueamos para no crear un
    // pago porcentual extra sobre una marca de pago único.
    const implTenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { whiteLabelId: true },
    });
    if (
      (await this.getBrandCommissionModeByWhiteLabelId(
        implTenant?.whiteLabelId ?? null,
      )) === 'FIXED_ONCE'
    ) {
      throw new BadRequestException(
        'Las marcas de pago único no usan comisión de implementación: pagan un monto fijo por referido.',
      );
    }

    // El reparto es el MISMO que el de un cobro (`computeExpectedCommissionRows`),
    // con el valor de la implementación como base. Antes se copiaba a mano y se
    // le escapaban dos reglas: el influencer cobraba su % COMPLETO aunque la
    // venta fuera de su embajador (debía ser el 5 % indirecto), y el modo de
    // reparto ADICIONAL del negocio se ignoraba.
    const { chain, rows } = await this.computeExpectedCommissionRows(tenantId, amount);
    if (!chain.sourceCodeId) {
      throw new BadRequestException(
        'Este negocio no tiene un afiliado asignado — asigná influencer/embajador antes de generar la implementación.',
      );
    }
    const use = await this.prisma.referralUse.findFirst({
      where: { tenantId, referralCodeId: chain.sourceCodeId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!use) {
      throw new BadRequestException('No se encontró el referralUse del negocio.');
    }

    // periodKey único por implementación (no se deduplica con la suscripción
    // ni entre implementaciones distintas).
    const periodKey = `IMPL-${monthKey()}-${Date.now().toString(36)}`;
    const externalTxId = `impl:${tenantId}:${Date.now()}`;
    let generated = 0;
    let total = 0;
    // Socio de plataforma: 10% sobre TODA venta (modelo contable), incluida
    // la implementación pagada. Resolvemos el code SOCIO (Setting
    // referrals.socioCodeId) y le creamos su comisión con el MISMO periodKey
    // IMPL-... (sin el dedup de 25d del webhook → cada implementación lo
    // genera). Sobre su propio ReferralUse del tenant (lo creamos si falta).
    const socioRow = await this.prisma.setting.findUnique({
      where: { key: 'referrals.socioCodeId' },
    });
    let socioCode: { id: string; commissionPercent: unknown } | null = null;
    if (socioRow?.value) {
      const s = await this.prisma.referralCode.findUnique({
        where: { id: socioRow.value },
        select: { id: true, role: true, isActive: true, commissionPercent: true },
      });
      if (s && s.role === 'SOCIO' && s.isActive) {
        socioCode = { id: s.id, commissionPercent: s.commissionPercent };
      }
    }
    let socioUseId: string | null = null;
    if (socioCode) {
      const socioUse =
        (await this.prisma.referralUse.findFirst({
          where: { referralCodeId: socioCode.id, tenantId },
          select: { id: true },
        })) ??
        (await this.prisma.referralUse.create({
          data: {
            referralCodeId: socioCode.id,
            tenantId,
            status: 'PAYING',
            convertedAt: new Date(),
          },
          select: { id: true },
        }));
      socioUseId = socioUse.id;
    }

    let socioGenerated = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const row of rows) {
        await tx.commission.create({
          data: {
            referralUseId: use.id,
            amount: row.amount,
            status: 'PENDING',
            paymentStatus: 'PENDING',
            amountPaid: 0,
            recipientCodeId: row.recipientCodeId,
            vendorCodeId: row.vendorCodeId,
            externalTxId,
            periodKey,
            // Con la base con la que NACIÓ: sin ella, un recálculo del reparto
            // (`recalcTenantSplit`) la rehacía sobre el precio del plan.
            baseAmountUsd: amount,
            appliedPercent: row.appliedPercent,
            notes: `Implementación pagada · base $${amount.toFixed(2)}`,
          },
        });
        generated++;
        total += row.amount;
      }
      if (socioCode && socioUseId) {
        const socioPct = Number(socioCode.commissionPercent ?? COMMISSION_DEFAULTS.socioPct);
        const socioAmount = Math.round(amount * socioPct) / 100;
        if (socioAmount > 0) {
          await tx.commission.create({
            data: {
              referralUseId: socioUseId,
              amount: socioAmount,
              status: 'PENDING',
              paymentStatus: 'PENDING',
              amountPaid: 0,
              recipientCodeId: socioCode.id,
              externalTxId,
              periodKey,
              notes: `Implementación pagada (socio) · base $${amount.toFixed(2)}`,
            },
          });
          socioGenerated = 1;
          total += socioAmount;
        }
      }
    });
    generated += socioGenerated;

    this.audit.log({
      actorId: user.id,
      tenantId,
      action: 'commission.implementation_generated',
      resource: `tenant:${tenantId}`,
      metadata: { amountUsd: amount, rows: generated, totalCommissionUsd: total },
    });

    return { generated, total: Math.round(total * 100) / 100 };
  }

  // ============================================================
  // ADMIN COMMISSIONS PANEL — FASE B2
  // ============================================================

  /**
   * Listado avanzado de commissions para el panel /admin/commissions.
   * Soporta filtros por fecha, estado de pago, rol del recipient,
   * tenant y código recipient. Incluye agregados totales para los KPIs
   * (Total, Pendiente, Pagado).
   *
   * Por cada commission devolvemos:
   * - Datos de la commission (amount, amountPaid, paymentStatus, etc.)
   * - Datos del tenant (brandName, planPeriodicity, currentPeriodEnd)
   * - Datos del recipient (ownerName, code, role)
   *
   * Para la columna "comisión influencer/embajador/vendedor" agrupamos
   * por transactionId del lado del consumidor (frontend) — esta API
   * devuelve un row por persona/commission y el frontend decide cómo
   * presentar el 3-way split.
   */
  /**
   * PDF Soft(9) C5: lista COMPLETA de negocios que tienen al menos una comisión
   * (no anulada), para el filtro "Negocio" del panel admin (typeahead con todos
   * + "Todos"). Antes el dropdown se llenaba solo con las filas cargadas (cap
   * 500) → al filtrar por uno, el resto desaparecía. Este endpoint devuelve
   * todos, independiente de los filtros activos.
   */
  async listCommissionBusinesses(
    user: AuthUser,
  ): Promise<Array<{ id: string; brandName: string }>> {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    // Mismo aislamiento que el listado: este typeahead alimenta el filtro
    // "Negocio" del panel de comisiones, así que sin acotarlo el admin de una
    // marca leía los NOMBRES de los negocios de las demás en un desplegable.
    const marca = await this.brandCommissionWhere(user.whiteLabelId ?? null);
    const uses = await this.prisma.referralUse.findMany({
      where: {
        tenantId: { not: null },
        commissions: { some: { status: { not: CommissionStatus.REJECTED } } },
        ...(Object.keys(marca).length ? { referralCode: marca } : {}),
      },
      select: { tenant: { select: { id: true, brandName: true } } },
    });
    const map = new Map<string, string>();
    for (const u of uses) {
      if (u.tenant) map.set(u.tenant.id, u.tenant.brandName);
    }
    return Array.from(map.entries())
      .map(([id, brandName]) => ({ id, brandName }))
      .sort((a, b) => a.brandName.localeCompare(b.brandName));
  }

  /**
   * PDF Soft(9): negocios que PAGAN Hotmart real (le pagan a Clubify) pero NO
   * tienen afiliado atribuido → para asignación MANUAL del embajador/influencer
   * (decisión del usuario para los sin-referido). Excluye marcas blancas
   * (wl-), cortesía/manual/trial/campaña (no pagan a Clubify por Hotmart).
   */
  async listUnattributedBusinesses(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    // Esta lista es, por construcción, de negocios que le pagan a CLUBIFY por
    // Hotmart: el filtro de abajo descarta los códigos `wl-` de marca blanca.
    // Así que a un administrador de otra marca no le corresponde ninguno, y
    // sin este corte estaba viendo la cartera de Clubify.
    const marca = await this.brandCommissionWhere(user.whiteLabelId ?? null);
    if (marca.whiteLabelId) return [];
    const isReal = (c: string | null | undefined) =>
      !!c && !/^(comp-|trial-|manual-|wl-|sim-|campaign-)/i.test(c);
    // AISLAMIENTO POR MARCA: un admin de marca blanca no debe ver los negocios
    // de Clubify (que pagan Hotmart). Scope directo por whiteLabelId del tenant.
    const scope = await resolveBrandScope(this.prisma, user.whiteLabelId);
    const brandWhere = brandWhiteLabelWhere(scope);
    const tenants = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE', ...brandWhere },
      select: {
        id: true,
        brandName: true,
        status: true,
        createdAt: true,
        hotmartSubscriberCode: true,
        planPeriodicity: true,
        // El grupo empresarial decide si alguien cobra por este negocio: la
        // comisión de un grupo se genera UNA vez sobre su bruto
        // (`generateGroupCommission`), así que sus miembros no tienen
        // `ReferralUse` propio y sin esto parecían huérfanos.
        businessGroup: {
          select: {
            id: true,
            name: true,
            referralCodeId: true,
            // `isActive` es imprescindible: un código desactivado NO devenga
            // (`generateGroupCommission` corta con 'code-inactivo'), así que el
            // grupo deja de cubrir a sus negocios y hay que volver a avisar.
            referralCode: { select: { isActive: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const paying = tenants.filter((t) => isReal(t.hotmartSubscriberCode));
    if (!paying.length) return [];
    const attributed = await this.prisma.referralUse.findMany({
      where: {
        tenantId: { in: paying.map((t) => t.id) },
        referralCode: {
          role: { in: ['INFLUENCER', 'AMBASSADOR', 'VENDOR'] },
          // Mismo motivo que en el grupo: un código DESACTIVADO no devenga
          // comisiones nuevas —el cron de recurrentes filtra por
          // `referralCode: { isActive: true }` (ver :452)— así que ese negocio
          // sigue estando sin nadie que cobre y debe seguir en el aviso.
          isActive: true,
        },
      },
      select: { tenantId: true },
    });
    const attrSet = new Set(attributed.map((a) => a.tenantId));
    return paying
      .filter((t) =>
        // FIX 2026-09-16 (reportado por Javier con Cevichería Marea Místika):
        // antes esto era `!attrSet.has(t.id)` a secas y listaba como huérfanos
        // a los miembros de un grupo empresarial que SÍ tiene afiliado. El
        // candado es que el GRUPO tenga recipiente, no que pertenezca a un
        // grupo — ver `sin-afiliado.ts`.
        quedaSinAfiliado({
          atribuidoDirecto: attrSet.has(t.id),
          grupo: t.businessGroup,
        }),
      )
      .map((t) => ({
        tenantId: t.id,
        brandName: t.brandName,
        status: t.status,
        createdAt: t.createdAt,
        planPeriodicity: t.planPeriodicity,
        // Si llega aquí perteneciendo a un grupo, es que el GRUPO no tiene
        // afiliado: el panel lo dice para que se asigne en el grupo y no se
        // cree una atribución por negocio que pelee con la del grupo.
        businessGroup: t.businessGroup
          ? { id: t.businessGroup.id, name: t.businessGroup.name }
          : null,
      }));
  }

  /**
   * PDF Soft(9): asigna MANUALMENTE un afiliado a un negocio (crea el
   * ReferralUse). Para los negocios que quedaron sin atribución. Idempotente
   * (findFirst antes de crear; no hay unique compuesto). Auditado. La comisión
   * del ciclo actual/renovación la generará el webhook/cron normal.
   */
  async assignAffiliate(user: AuthUser, tenantId: string, codeId: string) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: { id: true, code: true, ownerName: true, role: true },
    });
    if (!code) throw new NotFoundException('Código de afiliado no encontrado');
    const existing = await this.prisma.referralUse.findFirst({
      where: { referralCodeId: codeId, tenantId },
      select: { id: true },
    });
    if (existing) return { ok: true, alreadyExisted: true };
    await this.prisma.referralUse.create({
      data: {
        referralCodeId: codeId,
        tenantId,
        status: 'PAYING',
        utmSource: 'manual-admin',
      },
    });
    this.audit.log({
      actorId: user.id,
      tenantId,
      action: 'commission.manual_attribution',
      resource: `tenant:${tenantId}`,
      metadata: { codeId, code: code.code, ownerName: code.ownerName, role: code.role },
    });

    // FIX sistémico "atribución tardía → sin comisión" (2026-08-31): si el
    // negocio YA pagó (caso CHANFLE: el pago Hotmart entró y la atribución se
    // creó 15h DESPUÉS, cuando la generación en el pago ya había corrido sin
    // afiliado), generamos ahora la comisión del periodo vigente. Antes,
    // asignar el afiliado a mano NO la creaba retroactivamente. Idempotente: la
    // UNIQUE(referralUseId, recipientCodeId, periodKey) evita duplicar si ya
    // existe. Gate: solo ACTIVE con pago real (lastChargeAt) y ciclo vigente
    // (currentPeriodEnd futuro) — nunca para trials sin pago ni suspendidos.
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        status: true,
        lastChargeAt: true,
        currentPeriodEnd: true,
        hotmartTransactionId: true,
      },
    });
    let generatedCommission = false;
    if (
      t?.status === 'ACTIVE' &&
      t.lastChargeAt &&
      t.currentPeriodEnd &&
      t.currentPeriodEnd.getTime() > Date.now()
    ) {
      const r = await this.generateCommissionsForPayment({
        tenantId,
        paymentAmountUsd: 0, // se ignora para la base (usa subscriptionPriceUsd/canónico)
        hotmartTransactionId: t.hotmartTransactionId ?? null,
      }).catch((e) => {
        this.logger.warn(
          `assignAffiliate: no se pudo generar la comisión retroactiva para tenant=${tenantId}: ${e?.message ?? e}`,
        );
        return { generated: 0, skipped: 0 };
      });
      generatedCommission = r.generated > 0;
    }
    return { ok: true, generatedCommission };
  }

  private _clubifyWlIdCache: string | null | undefined;

  /**
   * Filtro de marca para el panel de comisiones, aplicado sobre el CÓDIGO
   * DESTINATARIO (`recipientCode`), que es quien cobra.
   *
   * Devuelve el sub-filtro, no el where entero, porque el llamador tiene que
   * fusionarlo con el filtro de rol — los dos apuntan a `recipientCode`.
   *
   * Gemelo de `TenantsService.brandTenantWhere`, con el mismo criterio:
   * Clubify ve lo suyo MÁS lo legacy sin marca (`whiteLabelId = null`), que en
   * esta tabla son las comisiones anteriores a que existieran marcas blancas.
   * Sin marca en sesión se hace default a Clubify, nunca a "ver todo".
   *
   * Nota: una comisión sin `recipientCode` quedaría fuera de cualquier panel.
   * Hoy no hay ninguna en producción (las 101 lo tienen), y si algún día
   * aparece es mejor que no se vea a que se vea en la marca equivocada.
   */
  private async brandCommissionWhere(
    sessionWlId: string | null,
  ): Promise<Record<string, any>> {
    if (this._clubifyWlIdCache === undefined) {
      const wl = await this.prisma.whiteLabel
        .findFirst({ where: { slug: 'clubify' }, select: { id: true } })
        .catch(() => null);
      this._clubifyWlIdCache = wl?.id ?? null;
    }
    const clubifyId = this._clubifyWlIdCache;
    const wlId = sessionWlId ?? clubifyId;
    // Sin marca clubify configurada (entorno de desarrollo): sin filtro, para
    // no dejar el panel vacío en local.
    if (!wlId) return {};
    if (wlId === clubifyId) {
      return { OR: [{ whiteLabelId: clubifyId }, { whiteLabelId: null }] };
    }
    return { whiteLabelId: wlId };
  }

  async listAdminCommissions(
    user: AuthUser,
    opts: {
      dateFrom?: string;
      dateTo?: string;
      // TIPO de fecha sobre la que operan el filtro Y la columna FECHA (brief
      // PASO 5). 'purchase' = fecha de compra (businessDate, congelada) ·
      // 'payment' = fecha de pago (paidAt) · 'available' = fecha de DESBLOQUEO
      // (availableAt, cuando se puso disponible tras el hold de 15 días) ·
      // 'batch' = lote de corte (payoutBatch.code). Default 'purchase'.
      dateType?: 'purchase' | 'payment' | 'batch' | 'available';
      // En dateType='batch': código del lote a filtrar (ej "CORTE-2026-06-30").
      batchCode?: string;
      status?: 'PENDING' | 'PARTIAL' | 'PAID';
      // Bucket del CICLO DE VIDA de la comisión (≠ estado de pago):
      //  pending_approval = en hold (PENDING) · available = disponible para
      //  pagar a los 30d (APPROVED) · paid = PAID · rejected = anulada.
      bucket?: 'pending_approval' | 'available' | 'paid' | 'rejected';
      role?: 'INFLUENCER' | 'AMBASSADOR' | 'VENDOR' | 'SOCIO';
      tenantId?: string;
      codeId?: string;
      /**
       * Salta el aislamiento por marca y devuelve las comisiones de TODAS.
       *
       * Solo lo usan los dos endpoints `integration/*`, que van por
       * `x-api-key` server-to-server para TeamClubify y necesitan la vista
       * completa. Es explícito a propósito: se pide, no se hereda de tener
       * rol de administrador.
       */
      todasLasMarcas?: boolean;
    },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    // AISLAMIENTO POR MARCA BLANCA (2026-08-26).
    //
    // El rol no separa nada: `SUPER_ADMIN` lo tienen también los
    // administradores de cada marca blanca. Sin este filtro, el admin de
    // Sellea abría su panel de comisiones y veía las de TODA la plataforma —
    // los 71 afiliados de Clubify con sus importes y sus negocios.
    //
    // Se acota por la marca del CÓDIGO DESTINATARIO, que es quien cobra. No
    // por la del negocio: en una venta cruzada el dinero es de quien lo
    // recibe, y es su marca la que debe verlo.
    //
    // Mismo criterio que `TenantsService.brandTenantWhere`: sin marca en
    // sesión se hace default a Clubify, NUNCA a "ver todo". La vista
    // cross-brand se pide explícitamente con `todasLasMarcas`.
    const marcaWhere = opts.todasLasMarcas
      ? {}
      : await this.brandCommissionWhere(user.whiteLabelId ?? null);

    // Filtros base (fecha / rol / negocio / código), SIN estado — se
    // reutilizan para el desglose por bucket (los KPIs muestran los 4
    // buckets sin importar cuál esté seleccionado en el filtro).
    const baseWhere: any = {};
    // Filtro por fecha/lote (brief PASO 2 + PASO 5). El filtro opera sobre la
    // MISMA fecha que muestra la columna según el tipo activo:
    //   purchase → fecha de compra (businessDate congelada, o la calculada)
    //   payment  → paidAt       (fecha real de la transferencia)
    //   available→ desbloqueo (availableAt, o createdAt + hold)
    //   batch    → payoutBatch.code (lote de corte)
    // "hasta" es INCLUSIVO del día completo y se ancla a America/Bogota
    // (UTC-5, sin DST): fecha < (hasta + 1 día) en hora Bogotá.
    //
    // FIX 2026-09-16 (reportado por Javier con Serendipity): esto filtraba
    // directamente por la COLUMNA (`businessDate`), pero la columna que se
    // pinta no siempre sale de ahí — con `businessDate` NULL se CALCULA al
    // leer. Como NULL no entra en ningún rango, filtrar 16/08–31/08 hacía
    // desaparecer 10 comisiones ($158.90) de 10 negocios que sin filtro se
    // veían perfectamente y con fecha dentro del rango. Ahora el rango y la
    // columna salen del mismo sitio (`rango-de-fechas.ts`), así que no pueden
    // contradecirse.
    const dateType = (opts.dateType ?? 'purchase') as TipoDeFecha;
    const rangoFechas: RangoDeFechas | null =
      dateType === 'batch' ? null : rangoBogota(opts.dateFrom, opts.dateTo);
    if (dateType === 'batch') {
      if (opts.batchCode) baseWhere.payoutBatch = { code: opts.batchCode };
    }
    if (opts.codeId) baseWhere.recipientCodeId = opts.codeId;
    if (opts.tenantId) baseWhere.referralUse = { tenantId: opts.tenantId };

    // Marca y rol viven los dos en `recipientCode`: se COMBINAN. Antes esto
    // era `baseWhere.recipientCode = { role }` a secas, y asignar en vez de
    // fusionar habría borrado el filtro de marca en cuanto alguien usara el
    // desplegable de rol — o sea, la fuga volvería sola y solo a veces.
    // Aislamiento por marca (marcaWhere, arriba) + filtro de rol, sobre el
    // recipientCode (quien cobra). El feed integration/* pasa todasLasMarcas →
    // marcaWhere = {} → sin filtro de marca.
    const recipientFiltro: any = { ...marcaWhere };
    if (opts.role) recipientFiltro.role = opts.role;
    if (Object.keys(recipientFiltro).length) {
      baseWhere.recipientCode = recipientFiltro;
    }

    // Aquí se aplica el rango de fechas, ya con el resto de filtros puestos.
    //
    // Para 'purchase' y 'available' la fecha que ve el usuario puede ser
    // CALCULADA, y SQL no puede evaluarla: se pide un superconjunto a la base
    // y se recorta en memoria a la fecha exacta que pinta la columna. El
    // resultado se fija como `id IN (...)`, de modo que TODO lo que viene
    // después —la tabla, los totales y el desglose por bucket— queda ya
    // filtrado con precisión y sin que ninguno pueda desviarse del otro.
    if (rangoFechas) {
      const supersetDeFecha = whereSupersetDeFecha(dateType, rangoFechas);
      if (necesitaRecorteEnMemoria(dateType)) {
        // `AND` en vez de esparcir las claves: el superconjunto de 'purchase'
        // usa `referralUse.tenant.purchasedAt` y el filtro de negocio también
        // usa `referralUse` — fusionarlos a pelo borraría uno de los dos.
        const ids = await this.idsConFechaExactaEnRango(
          { AND: [{ ...baseWhere }, supersetDeFecha] },
          rangoFechas,
          dateType,
        );
        baseWhere.id = { in: ids };
      } else {
        // 'payment': la columna es `paidAt` tal cual, el rango ya es exacto.
        Object.assign(baseWhere, supersetDeFecha);
      }
    }

    const BUCKET_STATUS: Record<string, CommissionStatus> = {
      pending_approval: CommissionStatus.PENDING,
      available: CommissionStatus.APPROVED,
      paid: CommissionStatus.PAID,
      rejected: CommissionStatus.REJECTED,
    };

    const where: any = { ...baseWhere };
    if (opts.bucket && BUCKET_STATUS[opts.bucket]) {
      // Filtro explícito por bucket (incluye ver las REJECTED si se pide).
      where.status = BUCKET_STATUS[opts.bucket];
    } else {
      // Vista activa por defecto: excluye las anuladas. Para auditarlas está
      // /admin/commissions/audit (o el bucket 'rejected'). Sin esto, los
      // duplicados anulados inflaban el total (ej $1.597 vs $315 legítimos).
      where.status = { not: CommissionStatus.REJECTED };
    }
    if (opts.status) where.paymentStatus = opts.status;

    const rows = await this.prisma.commission.findMany({
      where,
      include: {
        referralUse: {
          include: {
            tenant: {
              select: {
                id: true,
                brandName: true,
                // PDF Soft(9) C3: fecha de la PRIMERA comisión = fecha "de negocio".
                // PDF Soft 10: si hay fecha REAL de compra (purchasedAt) manda sobre
                // createdAt (createdAt puede ser semanas después si activó tarde).
                createdAt: true,
                purchasedAt: true,
                planPeriodicity: true,
                currentPeriodEnd: true,
                plan: { select: { name: true } },
              },
            },
            referralCode: {
              select: { id: true, code: true, ownerName: true, role: true },
            },
          },
        },
        recipientCode: {
          select: {
            id: true,
            code: true,
            ownerName: true,
            ownerEmail: true,
            role: true,
          },
        },
        vendorCode: {
          select: { id: true, code: true, ownerName: true },
        },
        // Las comisiones de GRUPO no cuelgan de ningún negocio
        // (`referralUseId` null), así que la columna NEGOCIO las pintaba "—" y
        // parecían huérfanas. En producción son las dos de "Aldehir - Grupo
        // Mistika". Con esto el panel puede decir de qué grupo son.
        businessGroup: { select: { id: true, name: true } },
        // Participación global (socio, PM): de qué regla salió esta fila.
        participacion: { select: { id: true, nombre: true } },
        payoutBatch: {
          select: {
            code: true,
            paymentDate: true,
            cutoffDate: true,
            kind: true,
          },
        },
      },
      // Se ordena por la MISMA fecha que muestra la columna y que usa el
      // filtro. Antes ordenaba por `createdAt` —cuándo se creó la fila— así
      // que la lista salía desordenada respecto a la fecha que se ve.
      //
      // No era un detalle: medido el 2026-08-31, 51 de las 99 comisiones con
      // fecha de compra la tienen a más de 36 h de la creación de su fila. Más
      // de la mitad de la lista aparecía fuera de sitio. Pasa siempre que una
      // comisión se genera después de la venta — reconciliaciones, cobros
      // retroactivos, backfills.
      //
      // `nulls: 'last'` porque Postgres pone los nulos ARRIBA en DESC, y las 9
      // comisiones sin fecha encabezarían la lista. Y `createdAt` de desempate
      // para que dos compras del mismo día salgan siempre en el mismo orden.
      orderBy:
        dateType === 'payment'
          ? [{ paidAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
          : [
              { businessDate: { sort: 'desc', nulls: 'last' } },
              { createdAt: 'desc' },
            ],
      take: 500,
    });

    // PDF Soft(9) C3: fecha "de negocio" de cada comisión. La PRIMERA comisión
    // de cada empresa (la de su primer cobro) se fecha con el REGISTRO del
    // negocio; las recompras siguientes con la fecha del cobro real
    // (availableAt − hold). Calculamos el primer cobro (min availableAt efectivo)
    // por tenant sobre TODO el historial (no solo la página) para que sea
    // correcto aun con filtros/paginación.
    const tenantIdsForDate = Array.from(
      new Set(
        rows
          .map((r) => r.referralUse?.tenant?.id)
          .filter((x): x is string => !!x),
      ),
    );
    const firstChargeMsByTenant = new Map<string, number>();
    if (tenantIdsForDate.length) {
      const mins = await this.prisma.commission.findMany({
        where: {
          status: { not: CommissionStatus.REJECTED },
          referralUse: { tenantId: { in: tenantIdsForDate } },
        },
        select: {
          availableAt: true,
          createdAt: true,
          referralUse: { select: { tenantId: true } },
        },
      });
      for (const m of mins) {
        const tid = m.referralUse?.tenantId;
        if (!tid) continue;
        const ms = effectiveAvailableAt(m).getTime();
        const cur = firstChargeMsByTenant.get(tid);
        if (cur === undefined || ms < cur) firstChargeMsByTenant.set(tid, ms);
      }
    }
    // Lo mismo para las comisiones de GRUPO, que no cuelgan de un negocio: sin
    // esto la renovación de un grupo («Aldehir - Grupo Mistika», 17-oct) salía
    // como venta nueva, porque la regla de abajo solo miraba el negocio.
    const idsDeGrupo = Array.from(
      new Set(
        rows
          .filter((r) => !r.referralUse?.tenant?.id && r.businessGroupId)
          .map((r) => r.businessGroupId as string),
      ),
    );
    const firstChargeMsByGroup = new Map<string, number>();
    if (idsDeGrupo.length) {
      const mins = await this.prisma.commission.findMany({
        where: {
          status: { not: CommissionStatus.REJECTED },
          businessGroupId: { in: idsDeGrupo },
        },
        select: { availableAt: true, createdAt: true, businessGroupId: true },
      });
      for (const m of mins) {
        const gid = m.businessGroupId;
        if (!gid) continue;
        const ms = effectiveAvailableAt(m).getTime();
        const cur = firstChargeMsByGroup.get(gid);
        if (cur === undefined || ms < cur) firstChargeMsByGroup.set(gid, ms);
      }
    }
    // Pagos manuales de los negocios de la página: una consulta, no una por fila.
    // Ver `comision-de-pago-manual.ts`.
    const pagosManualesPorNegocio = new Map<string, Date[]>();
    if (tenantIdsForDate.length) {
      const pagos = await this.prisma.manualPayment.findMany({
        where: { tenantId: { in: tenantIdsForDate } },
        select: { tenantId: true, paidAt: true },
      });
      for (const p of pagos) {
        const lista = pagosManualesPorNegocio.get(p.tenantId) ?? [];
        lista.push(p.paidAt);
        pagosManualesPorNegocio.set(p.tenantId, lista);
      }
    }

    // Fecha de compra CALCULADA (para las filas sin `businessDate` congelado).
    //
    // La lógica vive en `rango-de-fechas.ts` — el MISMO sitio del que sale el
    // filtro por rango. Antes estaba escrita sólo aquí y el `where` miraba la
    // columna a secas: por eso la columna enseñaba "26 ago" y el filtro de
    // agosto no encontraba la fila (bug Serendipity, 16-09-2026). Mientras
    // compartan función no pueden volver a discrepar.
    const commissionBusinessDate = (c: (typeof rows)[number]): Date =>
      fechaDeCompraCalculada(
        {
          businessDate: c.businessDate,
          createdAt: c.createdAt,
          availableAt: c.availableAt,
          tenantPurchasedAt: c.referralUse?.tenant?.purchasedAt ?? null,
        },
        c.referralUse?.tenant?.id
          ? firstChargeMsByTenant.get(c.referralUse.tenant.id)
          : undefined,
      );

    // Las participaciones no cuelgan de un referido: su negocio está en
    // `ventaTenantId`. Una consulta para la página, para que la columna NEGOCIO
    // no las pinte «—» como si fueran huérfanas.
    const idsDeParticipacion = [
      ...new Set(rows.map((r) => (r.referralUse ? null : r.ventaTenantId)).filter((x): x is string => !!x)),
    ];
    const negocioDeParticipacion = new Map(
      idsDeParticipacion.length
        ? (
            await this.prisma.tenant.findMany({
              where: { id: { in: idsDeParticipacion } },
              select: { id: true, brandName: true, planPeriodicity: true, currentPeriodEnd: true, plan: { select: { name: true } } },
            })
          ).map((t) => [t.id, t])
        : [],
    );

    const items = rows.map((c) => {
      const amount = Number(c.amount);
      const amountPaid = Number(c.amountPaid);
      const outstanding = Math.max(0, amount - amountPaid);
      // ¿Es de una RENOVACIÓN o de la venta inicial?
      //
      // Es renovación si el negocio ya había generado una comisión antes. Se
      // apoya en `firstChargeMsByTenant`, que ya se calcula arriba sobre TODO
      // el historial y no solo sobre la página — si se mirara únicamente lo
      // que se está listando, una renovación filtrada a solas parecería la
      // primera venta.
      const tenantIdDeLaFila = c.referralUse?.tenant?.id;
      const primeroMs = tenantIdDeLaFila
        ? firstChargeMsByTenant.get(tenantIdDeLaFila)
        : c.businessGroupId
          ? firstChargeMsByGroup.get(c.businessGroupId)
          : undefined;
      const esRenovacion =
        primeroMs !== undefined &&
        effectiveAvailableAt(c).getTime() > primeroMs;
      const esPagoManual = tenantIdDeLaFila
        ? esComisionDePagoManual(
            c.businessDate ? new Date(c.businessDate) : commissionBusinessDate(c),
            c.hotmartTransactionId,
            pagosManualesPorNegocio.get(tenantIdDeLaFila) ?? [],
          )
        : false;
      return {
        id: c.id,
        amount,
        amountPaid,
        outstanding: Math.round(outstanding * 100) / 100,
        currency: c.currency,
        paymentStatus: c.paymentStatus,
        esRenovacion,
        esPagoManual,
        // El 2 % del Project Manager no sale de un negocio: sin nombre la
        // columna NEGOCIO lo pintaba «—» y no se distinguía de una huérfana.
        concepto: c.periodKey?.startsWith(PREFIJO_EQUIPO)
          ? 'Comisión Project Manager'
          : c.periodKey?.startsWith(PREFIJO_SOCIO)
            ? 'Comisión del socio (10 % de la facturación)'
            : null,
        status: c.status,
        createdAt: c.createdAt,
        // FECHA "de negocio" (columna FECHA del panel). FECHA DURABLE: si la
        // fila tiene businessDate CONGELADO (filas nuevas + backfilleadas) se usa
        // tal cual — estable entre renders. Filas viejas sin backfill → fallback
        // a la heurística commissionBusinessDate().
        commissionDate: c.businessDate
          ? new Date(c.businessDate)
          : commissionBusinessDate(c),
        // Raw: si está seteada, la FECHA está CONGELADA (editada/curada); si es
        // null, viene de la heurística. El panel lo usa para el indicador + el
        // valor por defecto del editor de fecha.
        businessDate: c.businessDate,
        // Fecha en que una comisión PENDING pasa a APPROVED (disponible para
        // pagar) = pago Hotmart + 15d (availableAt), fallback createdAt+15d.
        availableAt: effectiveAvailableAt(c),
        // Días que faltan para desbloquear (0 si ya disponible/pagada).
        daysRemaining: daysRemainingUntilAvailable(c, c.status),
        // Próxima fecha posible de cobro (día 15 o último del mes), contada
        // desde que la comisión esté disponible.
        nextPayoutDate: nextPayoutDate(
          new Date(Math.max(Date.now(), effectiveAvailableAt(c).getTime())),
        ),
        paidAt: c.paidAt,
        // Respaldo del paidAt anterior al corte (auditoría; ver PayoutBatch).
        paidAtLegacy: c.paidAtLegacy,
        // Lote de corte que liquidó esta comisión (brief PASO 5, filtro 'batch').
        payoutBatch: c.payoutBatch
          ? {
              code: c.payoutBatch.code,
              paymentDate: c.payoutBatch.paymentDate,
              cutoffDate: c.payoutBatch.cutoffDate,
              kind: c.payoutBatch.kind,
            }
          : null,
        notes: c.notes,
        hotmartTransactionId: c.hotmartTransactionId,
        tenant: c.referralUse?.tenant
          ? {
              id: c.referralUse.tenant.id,
              brandName: c.referralUse.tenant.brandName,
              planName: c.referralUse.tenant.plan?.name ?? null,
              planPeriodicity: c.referralUse.tenant.planPeriodicity ?? null,
              currentPeriodEnd: c.referralUse.tenant.currentPeriodEnd,
            }
          : c.ventaTenantId && negocioDeParticipacion.get(c.ventaTenantId)
            ? (() => {
                const t = negocioDeParticipacion.get(c.ventaTenantId as string)!;
                return {
                  id: t.id,
                  brandName: t.brandName,
                  planName: t.plan?.name ?? null,
                  planPeriodicity: t.planPeriodicity ?? null,
                  currentPeriodEnd: t.currentPeriodEnd,
                };
              })()
            : null,
        // Participación global de la que salió (null en las comisiones de venta).
        participacion: c.participacion ? { id: c.participacion.id, nombre: c.participacion.nombre } : null,
        // Comisión de GRUPO empresarial (sin negocio propio): para que el panel
        // diga de qué grupo es en vez de un guion.
        businessGroup: c.businessGroup
          ? { id: c.businessGroup.id, name: c.businessGroup.name }
          : null,
        recipient: c.recipientCode
          ? {
              id: c.recipientCode.id,
              code: c.recipientCode.code,
              ownerName: c.recipientCode.ownerName,
              ownerEmail: c.recipientCode.ownerEmail,
              role: c.recipientCode.role,
            }
          : null,
        vendor: c.vendorCode
          ? {
              id: c.vendorCode.id,
              code: c.vendorCode.code,
              ownerName: c.vendorCode.ownerName,
            }
          : null,
      };
    });

    // HOTFIX 2026-06-05 (bug #14 ALTA): los totales se calculan con
    // aggregate aparte para que NO dependan del cap de 500 rows. Antes
    // sumábamos items.amount → si había >500 filas, los KPIs eran
    // incorrectos (mostraba menos plata de la real). Ahora la tabla
    // visible queda capada (paginación pendiente como follow-up) pero
    // los totals son del dataset completo según los filtros.
    const totalAgg = await this.prisma.commission.aggregate({
      where,
      _count: { _all: true },
      _sum: { amount: true, amountPaid: true },
    });
    const round = (n: number) => Math.round(n * 100) / 100;
    const totalAmount = Number(totalAgg._sum.amount ?? 0);
    const totalPaid = Number(totalAgg._sum.amountPaid ?? 0);
    const totalOutstanding = Math.max(0, totalAmount - totalPaid);
    const realCount = totalAgg._count._all;
    const truncated = items.length < realCount;

    // Desglose por bucket del ciclo de vida (siempre sobre los filtros base,
    // sin el filtro de bucket, para que los 4 KPIs se vean completos).
    const bucketAgg = await this.prisma.commission.groupBy({
      by: ['status'],
      where: baseWhere,
      _count: { _all: true },
      _sum: { amount: true },
    });
    const emptyBucket = () => ({ count: 0, amount: 0 });
    const byBucket = {
      pendingApproval: emptyBucket(), // PENDING — en hold
      available: emptyBucket(), // APPROVED — disponible para pagar
      paid: emptyBucket(), // PAID
      rejected: emptyBucket(), // REJECTED — anuladas
    };
    const STATUS_TO_BUCKET: Record<string, keyof typeof byBucket> = {
      PENDING: 'pendingApproval',
      APPROVED: 'available',
      PAID: 'paid',
      REJECTED: 'rejected',
    };
    for (const g of bucketAgg) {
      const k = STATUS_TO_BUCKET[g.status];
      if (!k) continue; // RETAINED u otros: no se muestran como bucket
      byBucket[k].count += g._count._all;
      byBucket[k].amount = round(byBucket[k].amount + Number(g._sum.amount ?? 0));
    }

    return {
      items,
      totals: {
        count: realCount,
        totalAmount: round(totalAmount),
        totalPaid: round(totalPaid),
        totalOutstanding: round(totalOutstanding),
      },
      byBucket,
      holdDays: COMMISSION_HOLD_DAYS,
      truncated,
      shown: items.length,
    };
  }

  /**
   * Ids de las comisiones cuya fecha —LA QUE PINTA EL PANEL— cae de verdad
   * dentro del rango.
   *
   * Hace falta porque esa fecha no siempre es una columna: con `businessDate`
   * NULL (19 comisiones activas en producción a 16-09-2026) se calcula al
   * leer, y ningún `WHERE` de SQL puede evaluarla. Así que la base devuelve un
   * superconjunto barato y el recorte fino se hace aquí, con la misma función
   * que pinta la columna.
   */
  private async idsConFechaExactaEnRango(
    whereCandidatos: any,
    rango: RangoDeFechas,
    tipo: TipoDeFecha,
  ): Promise<string[]> {
    const candidatos = await this.prisma.commission.findMany({
      where: whereCandidatos,
      select: {
        id: true,
        businessDate: true,
        createdAt: true,
        availableAt: true,
        paidAt: true,
        referralUse: {
          select: { tenant: { select: { id: true, purchasedAt: true } } },
        },
      },
      // Orden determinista. Sin `orderBy`, al chocar con el tope Postgres
      // devuelve un subconjunto ARBITRARIO: el recorte de abajo perdería filas
      // y nadie se enteraría (y `truncated` no lo reflejaría, porque se mide
      // después). Con orden fijo, lo que entra es siempre lo mismo.
      orderBy: { id: 'asc' },
      // Una de más que el tope, para poder distinguir "cabe justo" de "hay más".
      take: TOPE_DE_CANDIDATOS + 1,
    });
    if (candidatos.length > TOPE_DE_CANDIDATOS) {
      // FALLA A LA VISTA, no en silencio. Devolver el tope en filas arbitrarias
      // daría un panel incompleto con pinta de correcto — exactamente la clase
      // de fallo que este módulo existe para evitar.
      throw new BadRequestException(
        `El rango de fechas abarca más de ${TOPE_DE_CANDIDATOS} comisiones y no se puede filtrar de una vez. Acorta el rango.`,
      );
    }

    // La fecha calculada necesita saber si la comisión es la PRIMERA de su
    // negocio (venta inicial) o una recompra. Sólo importa para las filas sin
    // fecha congelada, así que el mínimo se consulta nada más para esos
    // negocios — en el caso normal, ninguno.
    const negociosSinFecha = Array.from(
      new Set(
        candidatos
          .filter((c) => !c.businessDate)
          .map((c) => c.referralUse?.tenant?.id)
          .filter((x): x is string => !!x),
      ),
    );
    const primerCobroMs = new Map<string, number>();
    if (negociosSinFecha.length) {
      const minimos = await this.prisma.commission.findMany({
        where: {
          status: { not: CommissionStatus.REJECTED },
          referralUse: { tenantId: { in: negociosSinFecha } },
        },
        select: {
          availableAt: true,
          createdAt: true,
          referralUse: { select: { tenantId: true } },
        },
      });
      for (const m of minimos) {
        const tid = m.referralUse?.tenantId;
        if (!tid) continue;
        const ms = effectiveAvailableAt(m).getTime();
        const actual = primerCobroMs.get(tid);
        if (actual === undefined || ms < actual) primerCobroMs.set(tid, ms);
      }
    }

    return candidatos
      .filter((c) => {
        const tenant = c.referralUse?.tenant;
        const fecha = fechaQuePintaElPanel(
          {
            businessDate: c.businessDate,
            createdAt: c.createdAt,
            availableAt: c.availableAt,
            paidAt: c.paidAt,
            tenantPurchasedAt: tenant?.purchasedAt ?? null,
          },
          tipo,
          tenant?.id ? primerCobroMs.get(tenant.id) : undefined,
        );
        return dentroDelRango(fecha, rango);
      })
      .map((c) => c.id);
  }

  /**
   * HABILITAR manual (SUPER_ADMIN): adelanta el desbloqueo de una comisión
   * PENDING (en hold de 15 días) → APPROVED (disponible para pagar). Elimina
   * los "días restantes" y la deja lista para el próximo ciclo de pago.
   * Queda auditado: quién, cuándo, días restantes eliminados y motivo
   * opcional. (Spec bloqueo/desbloqueo 2026-06-15.)
   */
  async enableCommission(
    user: AuthUser,
    commissionId: string,
    reason?: string,
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    const c = await this.prisma.commission.findUnique({
      where: { id: commissionId },
      select: { id: true, status: true, createdAt: true, availableAt: true, amount: true },
    });
    if (!c) throw new NotFoundException('Comisión no encontrada');

    if (c.status !== 'PENDING') {
      // Solo tiene sentido habilitar lo que está en hold. Si ya está
      // APPROVED/PAID/REJECTED/RETAINED, devolvemos sin cambios (idempotente).
      return {
        ok: true,
        alreadyAvailable: c.status === 'APPROVED' || c.status === 'PAID',
        status: c.status,
      };
    }

    const daysEliminated = daysRemainingUntilAvailable(c, c.status);

    const updated = await this.prisma.commission.update({
      where: { id: commissionId },
      data: { status: 'APPROVED' as CommissionStatus },
      select: { id: true, status: true },
    });

    await this.audit.log({
      actorId: user.id,
      action: 'commission.manually_enabled',
      resource: `Commission:${commissionId}`,
      metadata: {
        previousStatus: 'PENDING',
        newStatus: 'APPROVED',
        daysRemainingEliminated: daysEliminated,
        amount: Number(c.amount),
        reason: reason?.trim() || null,
      },
    });

    return {
      ok: true,
      status: updated.status,
      daysRemainingEliminated: daysEliminated,
    };
  }

  /**
   * REPORTE CONTABLE POR EMPRESA (2026-06-15) — "el contador dentro del
   * sistema". Para cada negocio con atribución de afiliado devuelve, sobre
   * la base = precio canónico del bundle (lo que el cliente paga por ciclo):
   *
   *   pago del cliente
   *   − comisión directa (embajador/influencer/vendor, con excepción por cliente)
   *   − comisión indirecta (5% del influencer parent, solo si el directo es embajador)
   *   − 10% del socio de plataforma (sobre TODA venta, venga de donde venga)
   *   = neto a la empresa (aprox)
   *
   * Es un cálculo POR CICLO (económica esperada de una renovación). Además
   * trae las comisiones REGISTRADAS reales (lifetime, no anuladas) por empresa
   * para que el admin reconcilie esperado vs registrado y detecte descuadres.
   *
   * % indirecto y % socio salen de Settings (referrals.indirectPercent=5,
   * referrals.socioPercent=10) para no hardcodear la regla de negocio.
   */
  /**
   * PDF Soft(9) A3: historial de PAGOS de suscripción de un negocio (recompras /
   * cobros). Fuente: AuditLog de ciclo de vida (subscription.payment_succeeded /
   * subscription.reactivated), que se escribe en cada cobro confirmado
   * (Hotmart/Stripe/Cross). Para que el contador vea cuántos pagos hizo cada
   * cliente y cuándo. Solo lectura.
   */
  async tenantPaymentHistory(tenantId: string) {
    const [tenant, rows] = await Promise.all([
      this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: {
          brandName: true,
          planPeriodicity: true,
          status: true,
          createdAt: true,
          currentPeriodEnd: true,
          lastChargeAt: true,
        },
      }),
      this.prisma.auditLog.findMany({
        where: {
          tenantId,
          action: {
            in: ['subscription.payment_succeeded', 'subscription.reactivated'],
          },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, action: true, metadata: true },
        take: 300,
      }),
    ]);
    return {
      tenant: tenant
        ? {
            brandName: tenant.brandName,
            planPeriodicity: tenant.planPeriodicity,
            status: tenant.status,
            registeredAt: tenant.createdAt,
            currentPeriodEnd: tenant.currentPeriodEnd,
            lastChargeAt: tenant.lastChargeAt,
          }
        : null,
      count: rows.length,
      payments: rows.map((r) => {
        const meta = (r.metadata ?? {}) as Record<string, unknown>;
        return {
          date: r.createdAt,
          gateway: (meta.gateway as string) ?? null,
          // renewal=false → primera compra; true → recompra/renovación.
          renewal: (meta.renewal as boolean) ?? null,
          kind:
            r.action === 'subscription.reactivated'
              ? 'reactivación'
              : 'pago',
        };
      }),
    };
  }

  async companyAccountingReport(
    user: AuthUser,
    // PDF Soft(9) A2: filtros para el "Reporte por empresa" (TeamClubify):
    // por periodicidad del plan (MENSUAL/TRIMESTRAL/SEMESTRAL/ANUAL), por rango
    // de fechas de registro del negocio (from/to, ISO YYYY-MM-DD) y por estado
    // del negocio (ACTIVE/TRIAL/SUSPENDED; vacío = todos).
    opts: {
      periodicity?: string;
      from?: string;
      to?: string;
      status?: string;
    } = {},
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    const [indirectRow, socioRow, ownBrand, brands] = await Promise.all([
      this.prisma.setting.findUnique({
        where: { key: 'referrals.indirectPercent' },
      }),
      this.prisma.setting.findUnique({
        where: { key: 'referrals.socioPercent' },
      }),
      // Marca propia: la del admin de marca, o Clubify para el owner de
      // plataforma. Los negocios de OTRAS marcas blancas se listan pero no
      // facturan a Clubify (le pagan a su marca).
      user.whiteLabelId
        ? this.prisma.whiteLabel.findUnique({
            where: { id: user.whiteLabelId },
            select: { id: true },
          })
        : this.prisma.whiteLabel.findFirst({
            where: { slug: 'clubify' },
            select: { id: true },
          }),
      this.prisma.whiteLabel.findMany({ select: { id: true, name: true } }),
    ]);
    const indirectPct = indirectRow?.value ? Number(indirectRow.value) : 5;
    const socioPct = socioRow?.value ? Number(socioRow.value) : COMMISSION_DEFAULTS.socioPct;
    const ownBrandId = ownBrand?.id ?? null;
    const brandName = new Map(brands.map((b) => [b.id, b.name]));

    // FIX 2026-08-13: el reporte parte del universo de NEGOCIOS, no de las
    // atribuciones. Antes solo se listaban los tenants con afiliado Y con
    // código Hotmart "real", así que quedaban invisibles ~20 negocios activos
    // (altas con créditos de marca `wl-`, altas manuales, trials y los que
    // pagan sin referido) — incluso algunos con comisiones ya registradas.
    const STATUSES = ['ACTIVE', 'TRIAL', 'SUSPENDED'];
    const wantedStatus = (opts.status || '').toUpperCase();
    const tenants = await this.prisma.tenant.findMany({
      // Aislamiento por marca: un admin de marca blanca ve solo sus negocios;
      // el owner de plataforma (sin whiteLabelId) ve todos.
      where: {
        ...(user.whiteLabelId ? { whiteLabelId: user.whiteLabelId } : {}),
        ...(STATUSES.includes(wantedStatus)
          ? { status: wantedStatus as any }
          : {}),
      },
      select: {
        id: true,
        brandName: true,
        status: true,
        createdAt: true,
        planPeriodicity: true,
        subscriptionPriceUsd: true,
        currentPeriodEnd: true,
        hotmartSubscriberCode: true,
        whiteLabelId: true,
        plan: { select: { name: true } },
      },
    });

    // Atribuciones DIRECTAS: un ReferralUse por tenant cuyo code es un
    // afiliado directo (embajador/influencer/vendor). Tras el fix 1:1 cada
    // tenant tiene una; si por legacy hubiera varias, nos quedamos con la
    // más reciente.
    const uses = await this.prisma.referralUse.findMany({
      where: {
        tenantId: { not: null },
        referralCode: { role: { in: ['AMBASSADOR', 'INFLUENCER', 'VENDOR'] } },
      },
      select: {
        tenantId: true,
        referralCode: {
          select: {
            id: true,
            code: true,
            ownerName: true,
            role: true,
            commissionPercent: true,
            parentCodeId: true,
            parentCode: {
              select: { id: true, code: true, ownerName: true, role: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Dedup: una atribución (la más reciente) por tenant.
    const codeByTenant = new Map<string, (typeof uses)[number]['referralCode']>();
    for (const u of uses) {
      if (!u.tenantId || !u.referralCode) continue;
      if (!codeByTenant.has(u.tenantId)) codeByTenant.set(u.tenantId, u.referralCode);
    }

    // Origen del cobro, deducido del identificador de suscripción. Solo
    // Hotmart / alta con créditos de marca (`wl-`) / alta manual representan
    // dinero que entra: trial, cortesía y tenants de sistema no facturan.
    const cobroDe = (code: string | null | undefined) => {
      const c = (code ?? '').trim();
      if (!c) return 'SIN_COBRO';
      if (/^trial-/i.test(c)) return 'TRIAL';
      if (/^comp-/i.test(c)) return 'CORTESIA';
      if (/^(campaign-|sim-)/i.test(c)) return 'SISTEMA';
      if (/^manual-/i.test(c)) return 'MANUAL';
      if (/^wl-/i.test(c)) return 'MARCA_BLANCA';
      return 'HOTMART';
    };
    const COBRAN = new Set(['HOTMART', 'MARCA_BLANCA', 'MANUAL']);

    const tenantIds = tenants.map((t) => t.id);

    // Comisiones REGISTRADAS reales (lifetime, sin anuladas) para reconciliar
    // esperado vs registrado. Brief PASO 6: se traen TODAS las no-rechazadas
    // (LEFT JOIN, sin exigir `referralUse.tenantId`), no solo las atribuidas a un
    // tenant. Antes el INNER JOIN `referralUse: { tenantId: { in } }` dejaba
    // fuera la comisión de GRUPO EMPRESARIAL ($15, referralUseId=null) → el
    // total registrado daba $1,176.65 en vez de $1,191.65. Ahora esas comisiones
    // "sin empresa" se acumulan aparte y entran al total global.
    const tenantIdSet = new Set(tenantIds);
    const recordedRows = await this.prisma.commission.findMany({
      where: { status: { not: CommissionStatus.REJECTED } },
      select: {
        amount: true,
        referralUse: { select: { tenantId: true } },
      },
    });
    const recordedByTenant = new Map<string, { sum: number; count: number }>();
    const recordedNoTenant = { sum: 0, count: 0 }; // grupo empresarial / sin tenant
    for (const r of recordedRows) {
      const tid = r.referralUse?.tenantId;
      if (tid && tenantIdSet.has(tid)) {
        const cur = recordedByTenant.get(tid) ?? { sum: 0, count: 0 };
        cur.sum += Number(r.amount);
        cur.count += 1;
        recordedByTenant.set(tid, cur);
      } else if (!tid) {
        recordedNoTenant.sum += Number(r.amount);
        recordedNoTenant.count += 1;
      }
    }

    const round = (n: number) => Math.round(n * 100) / 100;
    const rows = [];
    // Boundary anclado a America/Bogota (UTC-5) e INCLUSIVO del día "to":
    // regMs en [from 00:00 Bogotá, (to+1día) 00:00 Bogotá). (brief PASO 2)
    const bogotaDayStartMs = (ymd: string) =>
      new Date(`${ymd}T05:00:00.000Z`).getTime();
    const fromMs = opts.from ? bogotaDayStartMs(opts.from) : null;
    const toMs = opts.to ? bogotaDayStartMs(opts.to) + 86_400_000 : null;
    for (const t of tenants) {
      const tid = t.id;
      const code = codeByTenant.get(tid) ?? null;
      // PDF Soft(9) A2: filtros de periodicidad + rango de fecha de registro.
      if (opts.periodicity && (t.planPeriodicity ?? null) !== opts.periodicity)
        continue;
      const regMs = t.createdAt ? new Date(t.createdAt).getTime() : null;
      if (fromMs !== null && (regMs === null || regMs < fromMs)) continue;
      if (toMs !== null && (regMs === null || regMs >= toMs)) continue;

      const cobro = cobroDe(t.hotmartSubscriberCode);
      // Negocio de OTRA marca blanca: le paga a su marca, no a nosotros.
      const otraMarca =
        !!t.whiteLabelId && !!ownBrandId && t.whiteLabelId !== ownBrandId;
      const facturable = !otraMarca && COBRAN.has(cobro);

      // Solo las empresas que facturan aportan base/comisiones/neto; el resto
      // se lista en 0 (con su etiqueta de origen) para que el conteo de
      // empresas sea real sin inflar la plata.
      const base = facturable
        ? await this.recalc.getCommissionBase(
            t.subscriptionPriceUsd ?? null,
            t.planPeriodicity ?? null,
          )
        : 0;
      const baseIsReal =
        facturable &&
        Number.isFinite(Number(t.subscriptionPriceUsd)) &&
        Number(t.subscriptionPriceUsd) > 0;

      const directPct = code
        ? await this.resolveExceptionPercent(
            tid,
            code.id,
            Number(code.commissionPercent ?? 0),
          )
        : 0;
      const comisionDirecta = round((base * directPct) / 100);

      const hasIndirect = !!code && code.role === 'AMBASSADOR' && !!code.parentCode;
      const comisionIndirecta = hasIndirect
        ? round((base * indirectPct) / 100)
        : 0;

      const socio = round((base * socioPct) / 100);
      const totalComisiones = round(comisionDirecta + comisionIndirecta);
      const neto = round(base - totalComisiones - socio);

      const recorded = recordedByTenant.get(tid) ?? { sum: 0, count: 0 };

      rows.push({
        tenantId: tid,
        brandName: t.brandName,
        status: t.status,
        planName: t.plan?.name ?? null,
        planPeriodicity: t.planPeriodicity ?? null,
        currentPeriodEnd: t.currentPeriodEnd,
        // Origen del cobro (HOTMART/MARCA_BLANCA/MANUAL/TRIAL/CORTESIA/
        // SISTEMA/SIN_COBRO) y si aporta o no a los totales de facturación.
        cobro,
        facturable,
        whiteLabelId: t.whiteLabelId ?? null,
        whiteLabelName: t.whiteLabelId
          ? brandName.get(t.whiteLabelId) ?? null
          : null,
        esOtraMarca: otraMarca,
        base,
        // true = base = precio REAL pagado en Hotmart; false = canónico
        // del bundle (estimado, marca "aprox" en la UI).
        baseIsReal,
        // null = negocio sin afiliado atribuido (se puede asignar a mano en
        // /admin/commissions/unattributed).
        afiliado: code
          ? {
              id: code.id,
              code: code.code,
              ownerName: code.ownerName,
              role: code.role,
              percent: directPct,
            }
          : null,
        influencer: hasIndirect
          ? {
              id: code!.parentCode!.id,
              code: code!.parentCode!.code,
              ownerName: code!.parentCode!.ownerName,
              percent: indirectPct,
            }
          : null,
        comisionDirecta,
        comisionIndirecta,
        socioPercent: socioPct,
        socio,
        totalComisiones,
        neto,
        // Reconciliación: lo realmente registrado (no anulado) lifetime.
        registradas: round(recorded.sum),
        registradasCount: recorded.count,
      });
    }

    // Orden: primero las que facturan (por base desc), luego el resto por
    // nombre — así el reporte económico se lee igual que antes.
    rows.sort(
      (a, b) =>
        Number(b.facturable) - Number(a.facturable) ||
        b.base - a.base ||
        a.brandName.localeCompare(b.brandName),
    );

    const totals = rows.reduce(
      (acc, r) => {
        acc.base += r.base;
        acc.comisionDirecta += r.comisionDirecta;
        acc.comisionIndirecta += r.comisionIndirecta;
        acc.socio += r.socio;
        acc.neto += r.neto;
        acc.registradas += r.registradas;
        return acc;
      },
      {
        base: 0,
        comisionDirecta: 0,
        comisionIndirecta: 0,
        socio: 0,
        neto: 0,
        registradas: 0,
      },
    );

    // Brief PASO 6: las comisiones "sin empresa" (grupo empresarial,
    // referralUseId=null) entran al TOTAL registrado en la vista sin filtros
    // (no cuelgan de un tenant ni de una periodicidad). Con filtro de
    // periodicidad/fecha el reporte es por-empresa y no las incluye.
    const includeNoTenant = !opts.periodicity && !opts.from && !opts.to;
    const registradasTotal =
      totals.registradas + (includeNoTenant ? recordedNoTenant.sum : 0);

    return {
      rows,
      totals: {
        companies: rows.length,
        // Cuántas de esas aportan plata (el resto son trial/cortesía/sistema
        // o negocios de otra marca blanca) y cuántas están sin afiliado.
        companiesFacturables: rows.filter((r) => r.facturable).length,
        companiesSinAfiliado: rows.filter((r) => !r.afiliado).length,
        base: round(totals.base),
        comisionDirecta: round(totals.comisionDirecta),
        comisionIndirecta: round(totals.comisionIndirecta),
        comisiones: round(totals.comisionDirecta + totals.comisionIndirecta),
        socio: round(totals.socio),
        neto: round(totals.neto),
        registradas: round(registradasTotal),
        // Comisiones registradas que no cuelgan de una empresa (grupo empresarial).
        registradasSinEmpresa: includeNoTenant
          ? round(recordedNoTenant.sum)
          : 0,
      },
      indirectPercent: indirectPct,
      socioPercent: socioPct,
    };
  }

  /**
   * Marca una commission como pagada (total o parcial).
   * - Si amount >= commission.amount - amountPaid → paymentStatus PAID
   *   (y status = PAID + paidAt = now).
   * - Si amount < outstanding → paymentStatus PARTIAL, amountPaid += amount.
   *
   * `note` es opcional y se concatena al campo `notes` con marca de fecha.
   */
  async payCommission(
    user: AuthUser,
    commissionId: string,
    body: { amount: number; note?: string },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Monto inválido');
    }

    // HOTFIX 2026-06-05 (bugs #3+#4 CRÍTICOS): toda la lectura+cálculo+update
    // dentro de $transaction para evitar la race (2 admins paganrand al
    // mismo tiempo perdían un pago). Además rechazamos overpago en vez de
    // hacer Math.min silencioso — el admin debe ver el error si su input
    // excede el outstanding. Slack de 0.01 (1 centavo) para tolerar floats.
    const updated = await this.prisma.$transaction(async (tx) => {
      const c = await tx.commission.findUnique({
        where: { id: commissionId },
        select: {
          id: true,
          amount: true,
          amountPaid: true,
          paymentStatus: true,
          status: true,
          notes: true,
          // Para no reasignarle corte a una que ya lo tenía.
          payoutBatchId: true,
          payoutItem: { select: { id: true } },
        },
      });
      if (!c) throw new NotFoundException('Comisión no encontrada');

      // FIX 2026-06-16 (review #5): guards que faltaban.
      // (a) Solo se puede pagar lo APPROVED (disponible). PENDING está en
      //     hold anti-reembolso, RETAINED está congelada, REJECTED cancelada.
      if (c.status !== 'APPROVED') {
        throw new BadRequestException(
          `Solo se pueden pagar comisiones APPROVED (esta está ${c.status}).`,
        );
      }
      // (b) Si ya está en un payout (batch de liquidación abierto), no se
      //     paga por acá → evita doble-pago. Reversar el payout libera la
      //     comisión (borra el payoutItem).
      if (c.payoutItem) {
        throw new BadRequestException(
          'Esta comisión ya está en un pago (payout). Reversá ese pago antes de liquidarla manualmente.',
        );
      }

      const currentPaid = Number(c.amountPaid);
      const total = Number(c.amount);
      const outstanding = Math.max(0, total - currentPaid);

      if (outstanding <= 0) {
        throw new BadRequestException('La comisión ya está pagada por completo');
      }
      if (amount > outstanding + 0.01) {
        throw new BadRequestException(
          `El monto (${amount}) excede el pendiente (${outstanding.toFixed(2)}). Ingresa un monto menor o igual.`,
        );
      }

      const newPaid = currentPaid + amount;
      const isFullPaid = newPaid >= total - 0.001;
      const newPaymentStatus: 'PAID' | 'PARTIAL' = isFullPaid ? 'PAID' : 'PARTIAL';

      const stampedNote = body.note?.trim()
        ? `[${new Date().toISOString().slice(0, 10)}] Pago ${amount}: ${body.note.trim()}`
        : null;
      const nextNotes = stampedNote
        ? c.notes
          ? `${c.notes}\n${stampedNote}`
          : stampedNote
        : c.notes;

      // updateMany con where:{amountPaid: c.amountPaid} = optimistic lock.
      // Si el row cambió entre el findUnique y aquí (otra tx paralela), el
      // update no matchea → count=0 → tiramos error de race y el admin
      // reintenta con datos frescos.
      // Si la comisión no tenía corte, se engancha al que se está liquidando:
      // el ABIERTO más antiguo.
      //
      // Regla de Javier (2026-08-31): el corte refleja LA TRANSFERENCIA. Y las
      // comisiones adelantadas —pagadas antes de cumplir su retención— tienen
      // que entrar al corte que se está pagando, no al de su fecha.
      //
      // Sin esto quedaban sueltas: `payAllForPerson` sí las engancha, pero el
      // pago INDIVIDUAL no tocaba `payoutBatchId`. Así se perdieron 9
      // comisiones por $137.75 del pago del 24 de agosto — el corte mostraba
      // $205.40 cuando se habían transferido $303.85.
      //
      // También se TRAE la que ya estaba enganchada a un corte abierto
      // POSTERIOR: es el caso de la comisión adelantada —habilitada a mano
      // antes de cumplir su retención— que se paga en la transferencia de
      // ahora. Si se queda en su corte futuro, el que se está liquidando no
      // cuadra con lo transferido.
      //
      // Un corte CERRADO nunca se toca: es contabilidad hecha.
      const enLiquidacion = await tx.payoutBatch.findFirst({
        where: { status: 'OPEN' },
        orderBy: { cutoffDate: 'asc' },
        select: { id: true },
      });
      let corteDestino = c.payoutBatchId ?? enLiquidacion?.id ?? null;
      if (c.payoutBatchId && enLiquidacion && c.payoutBatchId !== enLiquidacion.id) {
        const suyo = await tx.payoutBatch.findUnique({
          where: { id: c.payoutBatchId },
          select: { status: true },
        });
        if (suyo?.status === 'OPEN') corteDestino = enLiquidacion.id;
      }

      const result = await tx.commission.updateMany({
        // `status: APPROVED` repite dentro de la escritura la comprobación de
        // arriba: si un reembolso la anula justo entre la lectura y aquí, el pago
        // no la resucita como PAID (anular-comisiones-de-reembolso.ts).
        where: { id: commissionId, amountPaid: c.amountPaid, status: 'APPROVED' },
        data: {
          amountPaid: newPaid,
          paymentStatus: newPaymentStatus,
          ...(isFullPaid
            ? { status: 'PAID' as CommissionStatus, paidAt: new Date() }
            : {}),
          ...(corteDestino ? { payoutBatchId: corteDestino } : {}),
          notes: nextNotes,
        },
      });
      if (result.count === 0) {
        throw new ConflictException(
          'Otra operación modificó esta comisión justo ahora. Recargá la página y volvé a intentar.',
        );
      }
      return tx.commission.findUnique({ where: { id: commissionId } });
    });
    if (!updated) {
      throw new NotFoundException('Comisión no encontrada después del pago');
    }
    return {
      ok: true,
      commission: {
        id: updated.id,
        amount: Number(updated.amount),
        amountPaid: Number(updated.amountPaid),
        paymentStatus: updated.paymentStatus,
        status: updated.status,
        paidAt: updated.paidAt,
        notes: updated.notes,
      },
    };
  }

  /**
   * Listado de personas con saldo pendiente, agrupado por recipientCodeId.
   * Para la vista /admin/commissions/payments. Por cada persona devolvemos:
   * - Total commissions con saldo (PENDING + PARTIAL).
   * - Suma del outstanding total.
   * - Datos básicos del recipient (nombre, email, role, código).
   */
  async listPendingPayouts(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    const rows = await this.prisma.commission.findMany({
      where: {
        // Fase 1 (2026-08-14): excluir las CANCELADAS (status REJECTED) del
        // universo. Antes el filtro era solo `paymentStatus IN
        // (PENDING,PARTIAL)` → una comisión REJECTED cuyo paymentStatus seguía
        // PENDING/PARTIAL entraba al total "a pagar" e inflaba la cifra
        // ($927.55 en vez de $667.05). Ahora traemos TODAS las no-rechazadas
        // para poder calcular también el HISTÓRICO PAGADO real (que incluye las
        // PAID, antes excluidas → mostraba $0.00); el "outstanding" se acota por
        // paymentStatus fila por fila más abajo.
        status: { not: CommissionStatus.REJECTED },
        recipientCodeId: { not: null },
        ...(user.whiteLabelId
          ? { referralUse: { tenant: { whiteLabelId: user.whiteLabelId } } }
          : {}),
      },
      include: {
        recipientCode: {
          select: {
            id: true,
            code: true,
            ownerName: true,
            ownerEmail: true,
            ownerWhatsapp: true,
            role: true,
          },
        },
      },
    });

    // Agrupar por recipientCodeId
    const byRecipient = new Map<
      string,
      {
        code: {
          id: string;
          code: string;
          ownerName: string;
          ownerEmail: string;
          ownerWhatsapp: string;
          role: string;
        };
        commissionsCount: number;
        totalOutstanding: number;
        totalPaid: number;
        oldestPending: Date | null;
      }
    >();

    for (const c of rows) {
      if (!c.recipientCode) continue;
      const key = c.recipientCode.id;
      const amount = Number(c.amount);
      const paid = Number(c.amountPaid);
      // "Outstanding" (a pagar) SOLO de las comisiones aún abiertas
      // (PENDING/PARTIAL). Las PAID entran igual al universo pero solo suman al
      // histórico pagado, no al outstanding.
      const isOutstanding =
        c.paymentStatus === 'PENDING' || c.paymentStatus === 'PARTIAL';
      const outstanding = isOutstanding ? Math.max(0, amount - paid) : 0;

      let cur = byRecipient.get(key);
      if (!cur) {
        cur = {
          code: {
            id: c.recipientCode.id,
            code: c.recipientCode.code,
            ownerName: c.recipientCode.ownerName,
            ownerEmail: c.recipientCode.ownerEmail,
            ownerWhatsapp: c.recipientCode.ownerWhatsapp,
            role: c.recipientCode.role,
          },
          commissionsCount: 0,
          totalOutstanding: 0,
          totalPaid: 0,
          oldestPending: null,
        };
        byRecipient.set(key, cur);
      }
      // Histórico pagado real: suma de amountPaid de TODAS las no-rechazadas
      // (incluye las PAID) → antes daba $0.00 porque el query excluía las PAID.
      cur.totalPaid += paid;
      if (isOutstanding) {
        cur.commissionsCount += 1;
        cur.totalOutstanding += outstanding;
        if (!cur.oldestPending || c.createdAt < cur.oldestPending) {
          cur.oldestPending = c.createdAt;
        }
      }
    }

    const round = (n: number) => Math.round(n * 100) / 100;
    // Brief PASO 6: el HISTÓRICO PAGADO se calcula sobre TODOS los afiliados,
    // no solo los que tienen pendientes. Antes el filtro `commissionsCount > 0`
    // dejaba fuera a quienes ya tenían todo pagado (Santiago $75, Juan Camilo
    // $15) → el total mostraba $419.60 en vez del real. Ahora incluimos a
    // cualquiera con outstanding O con histórico pagado, y exponemos el total
    // global aparte para el KPI.
    const grandTotalPaid = Array.from(byRecipient.values()).reduce(
      (acc, it) => acc + it.totalPaid,
      0,
    );
    const items = Array.from(byRecipient.values())
      .filter((it) => it.commissionsCount > 0 || it.totalPaid > 0)
      .map((it) => ({
        codeId: it.code.id,
        code: it.code.code,
        ownerName: it.code.ownerName,
        ownerEmail: it.code.ownerEmail,
        ownerWhatsapp: it.code.ownerWhatsapp,
        role: it.code.role,
        commissionsCount: it.commissionsCount,
        totalOutstanding: round(it.totalOutstanding),
        totalPaid: round(it.totalPaid),
        oldestPending: it.oldestPending,
      }))
      .sort((a, b) => b.totalOutstanding - a.totalOutstanding);

    const grandTotal = items.reduce((acc, it) => acc + it.totalOutstanding, 0);
    // Personas con algo pendiente (para el KPI "Personas pendientes", que no
    // debe contar a quienes ya están 100% pagados y solo aparecen por histórico).
    const pendingPeople = items.filter((it) => it.commissionsCount > 0).length;

    return {
      items,
      totals: {
        count: items.length,
        pendingPeople,
        grandTotalOutstanding: round(grandTotal),
        // Brief PASO 6: histórico pagado GLOBAL (todos los afiliados).
        grandTotalPaid: round(grandTotalPaid),
      },
    };
  }

  /**
   * Marca TODAS las commissions pendientes (PENDING + PARTIAL) de una
   * persona como pagadas. Útil cuando el admin acaba de transferir el
   * acumulado y quiere conciliar en bulk.
   *
   * Implementación: para cada commission outstanding, setea
   * amountPaid = amount, paymentStatus = PAID, status = PAID, paidAt = now.
   * Agrega una nota con marca de bulk para auditoría.
   */
  async payAllForPerson(
    user: AuthUser,
    codeId: string,
    note?: string,
    batchOpts?: { batchId?: string; cutoffDate?: string; paymentDate?: string },
  ): Promise<{
    ok: true;
    paidCount: number;
    totalPaid: number;
    batchCode: string | null;
  }> {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    const code = await this.prisma.referralCode.findUnique({
      where: { id: codeId },
      select: { id: true, ownerName: true, whiteLabelId: true },
    });
    if (!code) throw new NotFoundException('Código no encontrado');
    // IDOR / dinero: un admin de marca blanca no puede pagar comisiones de un
    // afiliado de otra marca aunque conozca el codeId.
    if (user.whiteLabelId && code.whiteLabelId !== user.whiteLabelId) {
      throw new NotFoundException('Código no encontrado');
    }

    // Brief PASO 6: pagar EXIGE un lote de corte, para que todo pago quede
    // reproducible y con la fecha REAL de la transferencia (no "ahora"). Se
    // acepta un lote existente (batchId) o los datos para crearlo. El lote se
    // resuelve DESPUÉS de saber qué hay para pagar: con cortes automáticos, las
    // comisiones ya vienen con lote propio y no hay que crear uno vacío.
    const requestedBatch = batchOpts?.batchId
      ? await this.prisma.payoutBatch.findUnique({
          where: { id: batchOpts.batchId },
        })
      : null;
    if (batchOpts?.batchId && !requestedBatch) {
      throw new NotFoundException('Lote de corte no encontrado');
    }
    if (requestedBatch?.status === 'CLOSED') {
      throw new BadRequestException(
        `El corte ${requestedBatch.code} ya está cerrado. Reabrilo o elegí otro.`,
      );
    }
    if (!requestedBatch && !(batchOpts?.cutoffDate && batchOpts?.paymentDate)) {
      throw new BadRequestException(
        'Se requiere un lote de corte: batchId, o cutoffDate + paymentDate.',
      );
    }

    const pending = await this.prisma.commission.findMany({
      where: {
        recipientCodeId: codeId,
        paymentStatus: { in: ['PENDING', 'PARTIAL'] },
        // Respeta el bloqueo de 15 días: solo se pagan las DESBLOQUEADAS
        // (APPROVED — por cron a los 15d o por "Habilitar" manual). Las que
        // siguen en hold (PENDING) no entran al pago. Spec 2026-06-15.
        status: CommissionStatus.APPROVED,
      },
      select: {
        id: true,
        amount: true,
        amountPaid: true,
        notes: true,
        payoutBatchId: true,
      },
    });

    if (pending.length === 0) {
      return {
        ok: true,
        paidCount: 0,
        totalPaid: 0,
        batchCode: requestedBatch?.code ?? null,
      };
    }

    // Solo se crea/usa un lote nuevo si alguna comisión no tiene el suyo. Las
    // que ya pertenecen a un corte NO se mueven: el corte es el registro de qué
    // se liquidó junto, y moverlas vaciaría el corte abierto por la espalda.
    const orphans = pending.filter((c) => !c.payoutBatchId);
    const batch =
      requestedBatch ??
      (orphans.length
        ? await this._createBatch({
            cutoffDate: batchOpts!.cutoffDate!,
            paymentDate: batchOpts!.paymentDate!,
            // Alta manual con fecha real de transferencia = corte ya liquidado.
            status: 'CLOSED',
          })
        : null);

    const stamp = new Date().toISOString().slice(0, 10);
    const batchLabel = batch?.code ?? 'sin lote nuevo';
    const noteTxt = note?.trim()
      ? `[${stamp}] Pago (lote ${batchLabel}): ${note.trim()}`
      : `[${stamp}] Pago a ${code.ownerName} · lote ${batchLabel}`;

    let totalPaid = 0;
    // paidAt = fecha REAL de la transferencia. Prioridad: la fecha explícita
    // del request → la del lote (cortes históricos ya cerrados) → hoy. Un corte
    // ABIERTO tiene paymentDate null, así que nunca se estampa un paidAt vacío.
    const paidAt = batchOpts?.paymentDate
      ? new Date(`${batchOpts.paymentDate}T17:00:00.000Z`)
      : batch?.paymentDate
        ? new Date(batch.paymentDate)
        : new Date();

    const touchedBatches = new Set<string>();

    await this.prisma.$transaction(async (tx) => {
      for (const c of pending) {
        const amount = Number(c.amount);
        const already = Number(c.amountPaid);
        const outstanding = Math.max(0, amount - already);
        if (outstanding <= 0) continue;
        totalPaid += outstanding;

        const nextNotes = c.notes ? `${c.notes}\n${noteTxt}` : noteTxt;
        const targetBatchId = c.payoutBatchId ?? batch?.id ?? null;
        if (targetBatchId) touchedBatches.add(targetBatchId);

        await tx.commission.update({
          where: { id: c.id },
          data: {
            amountPaid: amount,
            paymentStatus: 'PAID',
            status: 'PAID' as CommissionStatus,
            paidAt,
            payoutBatchId: targetBatchId,
            notes: nextNotes,
          },
        });
      }
      // Total del lote = suma de lo que contiene (no un increment ciego).
      for (const bid of touchedBatches) await recalcBatchTotal(tx, bid);
    });

    return {
      ok: true,
      paidCount: pending.length,
      totalPaid: Math.round(totalPaid * 100) / 100,
      batchCode: batch?.code ?? null,
    };
  }

  // ── LOTES DE CORTE (PayoutBatch) — brief PASO 3/5/6 ─────────────────────────
  // Fecha de un lote almacenada a las 12:00 de Bogotá (17:00 UTC) para que su
  // día calendario nunca cambie por zona horaria.
  private batchYmdToDate(ymd: string): Date {
    return new Date(`${ymd}T17:00:00.000Z`);
  }

  private async _createBatch(data: {
    cutoffDate: string;
    paymentDate?: string;
    code?: string;
    kind?: string;
    notes?: string;
    status?: 'OPEN' | 'CLOSED';
  }) {
    const code = data.code?.trim() || `CORTE-${data.cutoffDate}`;
    const kind = data.kind === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'CORTE';
    // Un alta manual CON fecha real de transferencia es un corte ya liquidado
    // (así se registraron los 3 históricos) → nace CERRADO. Sin fecha de pago,
    // es un corte por liquidar → ABIERTO, y lo cierra una persona.
    const status = data.status ?? (data.paymentDate ? 'CLOSED' : 'OPEN');
    // Upsert por código → idempotente (crear el mismo corte no duplica).
    return this.prisma.payoutBatch.upsert({
      where: { code },
      update: {},
      create: {
        code,
        cutoffDate: this.batchYmdToDate(data.cutoffDate),
        paymentDate: data.paymentDate
          ? this.batchYmdToDate(data.paymentDate)
          : null,
        kind: kind as any,
        status: status as any,
        closedAt:
          status === 'CLOSED' && data.paymentDate
            ? this.batchYmdToDate(data.paymentDate)
            : null,
        generatedAuto: false,
        notes: data.notes ?? null,
      },
    });
  }

  async createPayoutBatch(
    user: AuthUser,
    body: {
      cutoffDate: string;
      paymentDate?: string;
      code?: string;
      kind?: string;
      notes?: string;
    },
  ) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();
    if (!body.cutoffDate) {
      throw new BadRequestException('cutoffDate es obligatorio.');
    }
    return this._createBatch(body);
  }

  async listPayoutBatches(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException();

    // AISLAMIENTO POR MARCA: PayoutBatch es global (sin whiteLabelId). El conteo
    // y el total de cada lote se RECALCULAN con solo las comisiones de la marca
    // del admin, y se ocultan los lotes que no tienen ninguna suya. Default a
    // Clubify (nunca "ver todo").
    const scope = await resolveBrandScope(this.prisma, user.whiteLabelId);
    const brandCode = brandWhiteLabelWhere(scope);
    const scoped = Object.keys(brandCode).length > 0;

    const batches = await this.prisma.payoutBatch.findMany({
      // Los abiertos primero (son los que hay que atender); dentro de cada
      // grupo, el más reciente arriba. `paymentDate` es null en los abiertos,
      // así que el orden real lo da cutoffDate.
      orderBy: [{ status: 'asc' }, { cutoffDate: 'desc' }],
      include: {
        _count: { select: { commissions: true } },
        closedBy: { select: { id: true, fullName: true, email: true } },
      },
    });

    // Conteo + suma por lote de SOLO las comisiones de la marca.
    const scopedByBatch = new Map<string, { count: number; total: number }>();
    if (scoped && batches.length) {
      const grouped = await this.prisma.commission.groupBy({
        by: ['payoutBatchId'],
        where: {
          payoutBatchId: { in: batches.map((b) => b.id) },
          recipientCode: brandCode,
        },
        _count: { _all: true },
        _sum: { amount: true },
      });
      for (const g of grouped) {
        if (!g.payoutBatchId) continue;
        scopedByBatch.set(g.payoutBatchId, {
          count: g._count._all,
          total: Math.round(Number(g._sum.amount ?? 0) * 100) / 100,
        });
      }
    }

    const today = bogotaYmd();
    return batches
      .filter((b) => !scoped || scopedByBatch.has(b.id))
      .map((b) => {
        const s = scopedByBatch.get(b.id);
        const daysOpen =
          b.status === 'OPEN' ? daysBetweenYmd(bogotaYmd(b.cutoffDate), today) : 0;
        return {
          id: b.id,
          code: b.code,
          cutoffDate: b.cutoffDate,
          periodStart: b.periodStart,
          periodEnd: b.periodEnd,
          paymentDate: b.paymentDate,
          kind: b.kind,
          status: b.status,
          totalUsd: scoped ? (s?.total ?? 0) : Number(b.totalUsd),
          currency: b.currency,
          notes: b.notes,
          reference: b.reference,
          generatedAuto: b.generatedAuto,
          closedAt: b.closedAt,
          closedBy: b.closedBy
            ? { id: b.closedBy.id, name: b.closedBy.fullName, email: b.closedBy.email }
            : null,
          commissionsCount: scoped ? (s?.count ?? 0) : b._count.commissions,
          daysOpen,
          // Un corte abierto hace más de 5 días: o nadie transfirió, o alguien
          // transfirió y no lo registró (el caso del 31/07).
          isStale: b.status === 'OPEN' && daysOpen > 5,
        };
      });
  }
}

/**
 * Meses cubiertos por una periodicidad del bundle de Hotmart.
 * Usado por reconcileRecurringCommissions para aproximar el monto pagado
 * cuando el webhook directo no llegó. NO refleja el descuento del bundle.
 */
function bundleMonths(periodicity: string | null): number {
  switch ((periodicity ?? '').toUpperCase()) {
    case 'TRIMESTRAL':
      return 3;
    case 'SEMESTRAL':
      return 6;
    case 'ANUAL':
      return 12;
    default:
      return 1;
  }
}
