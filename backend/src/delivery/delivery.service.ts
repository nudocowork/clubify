import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, DeliveryStatus } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { GrowBusinessService } from '../integrations/grow-business.service';
import { CustomerOrderSmsService } from '../integrations/customer-order-sms.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { oficinaDelPedido } from '../orders/pedido-en-oficina';
import { describirAgendado, rangoDelFiltro } from '../orders/pedidos-agendados';
import { customerPaymentLabel } from '../common/customer-payment';
import { decryptSecret, encryptSecret } from '../common/crypto/secret-box';
import { brandAppUrl } from '../email/brand-email-creds.util';
import {
  cobroEnLaEntrega,
  ENLACE_NO_SIRVE,
  enlaceDelRepartidor,
  generarTokenDeAcceso,
  hashDelToken,
  telefonoParaMarcar,
  tokenConFormaValida,
} from './enlace-del-repartidor';

/** Quién mueve un domicilio de estado: la empresa desde su portal (con
 *  usuario) o el domiciliario desde su enlace (sin usuario, se le identifica
 *  por su moto). */
export type QuienAvanza =
  | { tipo: 'EMPRESA'; userId: string }
  | { tipo: 'REPARTIDOR'; vehiculoId: string; conductor: string; placa: string };

/** Lo que OrdersService registra para pasar el pedido a entregado cuando lo
 *  entrega el domicilio. Ver `alEntregarElDomicilio`. */
export type EntregaDelPedido = (
  orderId: string,
  quien: { actorId: string | null; etiqueta: string },
) => Promise<unknown>;

/** Estados en los que el domicilio está en manos del domiciliario. */
const ESTADOS_EN_RUTA: DeliveryStatus[] = ['COURIER_ASSIGNED', 'PICKED_UP', 'ON_THE_WAY'];
/** Lo único que el domiciliario puede marcar desde su enlace. */
export const ESTADOS_DEL_REPARTIDOR: DeliveryStatus[] = ['PICKED_UP', 'ON_THE_WAY', 'DELIVERED'];

const TRANSITIONS: Record<DeliveryStatus, DeliveryStatus[]> = {
  WAITING_COURIER: ['COURIER_ASSIGNED', 'CANCELLED'],
  COURIER_ASSIGNED: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['ON_THE_WAY', 'CANCELLED'],
  ON_THE_WAY: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

/**
 * La cola de dígitos con la que se busca a un cliente por su teléfono, o null
 * si lo escrito no basta.
 *
 * Una sola regla para «Mis pedidos» y para el chat del pedido, para que no
 * vuelvan a divergir: al menos 8 dígitos (con 7 cualquiera listaba pedidos
 * ajenos conociendo parte del número) y, si hay más de 10, los 10 últimos —el
 * móvil sin prefijo de país—. 8 y no 10 porque no todos los países tienen
 * móvil de 10 dígitos.
 */
/**
 * La cola con la que se BUSCAN candidatos, nunca con la que se decide.
 *
 * Son 8 dígitos porque es el móvil nacional más corto de la región (Panamá).
 * Con 10 —el largo colombiano— un número panameño guardado sin prefijo jamás
 * casaba: la cola de quien escribía «+507 6123-4567» eran diez dígitos que se
 * comían parte del 507, y «61234567» no termina en eso. Lo mismo en Perú, con
 * nueve. Quien no era de Colombia se quedaba sin ver sus propios pedidos.
 *
 * Ocho abre la búsqueda a candidatos de más A PROPÓSITO: el que decide de
 * verdad es `mismoTelefono`, que compara todo lo que los dos números tengan
 * en común. Buscar ancho y decidir fino, nunca al revés.
 */
export function colaDelTelefono(phoneRaw: string | null | undefined): string | null {
  const digits = (phoneRaw || '').replace(/\D/g, '');
  if (digits.length < 8) return null;
  return digits.slice(-8);
}

/**
 * ¿Son el mismo teléfono, aunque uno lleve prefijo de país y el otro no?
 *
 * Compara por la cola COMÚN: hasta diez dígitos cuando los dos son largos
 * —sin perder nada frente a lo de antes— y los que haya cuando uno es más
 * corto. Así «+507 6123-4567» y «61234567» son el mismo número, y dos
 * colombianos se siguen comparando por sus diez dígitos enteros.
 *
 * El mínimo de ocho no se toca: por debajo ya no es una llave, y esta
 * comparación decide quién entra al chat de un pedido ajeno.
 */
export function mismoTelefono(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const da = (a || '').replace(/\D/g, '');
  const db = (b || '').replace(/\D/g, '');
  if (da.length < 8 || db.length < 8) return false;
  const comun = Math.min(da.length, db.length, 10);
  return da.slice(-comun) === db.slice(-comun);
}

/**
 * Red de Domicilios — Fase 1 (2026-06-29).
 *
 * Gestiona las EMPRESAS de domicilios (las crea el Master Admin) y el
 * SEGUIMIENTO logístico de cada pedido (`Delivery`, 1:1 con `Order`).
 *
 * El ciclo de cocina (recibido → preparando → listo) vive en `Order.status`;
 * acá viven los estados del repartidor (esperando → moto asignada → recogido →
 * en camino → entregado) sin tocar el flujo existente de pedidos.
 *
 * Fase 1: registro + asignación de empresas a marcas/negocios + creación del
 * seguimiento al marcar el pedido "listo" + aviso a la empresa. El portal de
 * la empresa (Fase 2), el widget del cliente + chat (Fase 3) y las comisiones
 * (Fase 4) llegan después. El campo `commissionPerDelivery` ya se guarda.
 */
@Injectable()
export class DeliveryService {
  private logger = new Logger(DeliveryService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private growBusiness: GrowBusinessService,
    private customerOrderSms: CustomerOrderSmsService,
  ) {}

  /**
   * Cómo pasa el PEDIDO a entregado cuando lo entrega el domicilio.
   *
   * Antes, si la empresa (o ahora el domiciliario) marcaba «Entregado», el
   * domicilio quedaba entregado pero el pedido del negocio se quedaba en
   * «Listo» para siempre: la sincronía solo existía en el otro sentido
   * (pedido → domicilio). Lo registra OrdersService al arrancar porque
   * OrdersModule ya importa DeliveryModule: inyectarlo aquí sería una
   * dependencia circular.
   */
  private entregaDelPedido: EntregaDelPedido | null = null;

  alEntregarElDomicilio(fn: EntregaDelPedido) {
    this.entregaDelPedido = fn;
  }

  private async logAction(
    actorId: string | undefined,
    action: string,
    resource: string,
    metadata: any = {},
  ) {
    if (!actorId) return;
    try {
      await this.audit.log({ actorId, action, resource, metadata });
    } catch (e) {
      console.warn('audit log fail', (e as Error).message);
    }
  }

  // ───────────────────────── Master Admin: CRUD ─────────────────────────

  /** Lista empresas con conteos de marcas/negocios habilitados y domicilios. */
  async listCompanies() {
    const items = await this.prisma.deliveryCompany.findMany({
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      include: {
        whiteLabel: { select: { id: true, name: true } },
        _count: { select: { brands: true, tenants: true, deliveries: true } },
      },
    });
    return items.map((c) => this.serializeCompany(c));
  }

  /** Detalle de una empresa con sus marcas y negocios habilitados. */
  async getCompany(id: string) {
    const c = await this.prisma.deliveryCompany.findUnique({
      where: { id },
      include: {
        whiteLabel: { select: { id: true, name: true } },
        brands: { select: { whiteLabelId: true } },
        tenants: { select: { tenantId: true } },
        admins: {
          select: { id: true, email: true, fullName: true, isActive: true },
          orderBy: { createdAt: 'asc' },
        },
        _count: { select: { deliveries: true } },
      },
    });
    if (!c) throw new NotFoundException('Empresa no encontrada');
    return {
      ...this.serializeCompany(c),
      brandIds: c.brands.map((b) => b.whiteLabelId),
      tenantIds: c.tenants.map((t) => t.tenantId),
      admins: c.admins,
    };
  }

  /** Datos para poblar los selectores del Master Admin (marcas + negocios). */
  async assignableData() {
    const [brands, tenants] = await Promise.all([
      this.prisma.whiteLabel.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
      this.prisma.tenant.findMany({
        orderBy: { brandName: 'asc' },
        select: { id: true, brandName: true, slug: true, whiteLabelId: true },
      }),
    ]);
    return { brands, tenants };
  }

  async createCompany(dto: DeliveryCompanyInput, actorId?: string) {
    if (!dto.name?.trim()) throw new BadRequestException('Nombre requerido');
    const created = await this.prisma.deliveryCompany.create({
      data: {
        whiteLabelId: dto.whiteLabelId ?? null,
        name: dto.name.trim(),
        logoUrl: dto.logoUrl?.trim() || null,
        whatsapp: dto.whatsapp?.trim() || null,
        city: dto.city?.trim() || null,
        responsible: dto.responsible?.trim() || null,
        email: dto.email?.trim() || null,
        commissionPerDelivery:
          dto.commissionPerDelivery == null
            ? null
            : new Prisma.Decimal(dto.commissionPerDelivery),
        brandSharePct: clampPct(dto.brandSharePct),
        isActive: dto.isActive ?? true,
      },
    });
    if (dto.brandIds) await this.setBrands(created.id, dto.brandIds);
    if (dto.tenantIds) await this.setTenants(created.id, dto.tenantIds);
    await this.logAction(
      actorId,
      'delivery.company.create',
      `deliveryCompany:${created.id}`,
      { name: created.name },
    );
    return this.getCompany(created.id);
  }

  async updateCompany(
    id: string,
    dto: Partial<DeliveryCompanyInput>,
    actorId?: string,
  ) {
    const existing = await this.prisma.deliveryCompany.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Empresa no encontrada');
    await this.prisma.deliveryCompany.update({
      where: { id },
      data: {
        whiteLabelId:
          dto.whiteLabelId === undefined ? undefined : dto.whiteLabelId ?? null,
        name: dto.name === undefined ? undefined : dto.name.trim(),
        logoUrl: dto.logoUrl === undefined ? undefined : dto.logoUrl?.trim() || null,
        whatsapp:
          dto.whatsapp === undefined ? undefined : dto.whatsapp?.trim() || null,
        city: dto.city === undefined ? undefined : dto.city?.trim() || null,
        responsible:
          dto.responsible === undefined
            ? undefined
            : dto.responsible?.trim() || null,
        email: dto.email === undefined ? undefined : dto.email?.trim() || null,
        commissionPerDelivery:
          dto.commissionPerDelivery === undefined
            ? undefined
            : dto.commissionPerDelivery == null
              ? null
              : new Prisma.Decimal(dto.commissionPerDelivery),
        brandSharePct:
          dto.brandSharePct === undefined ? undefined : clampPct(dto.brandSharePct),
        isActive: dto.isActive === undefined ? undefined : dto.isActive,
      },
    });
    if (dto.brandIds !== undefined) await this.setBrands(id, dto.brandIds);
    if (dto.tenantIds !== undefined) await this.setTenants(id, dto.tenantIds);
    await this.logAction(
      actorId,
      'delivery.company.update',
      `deliveryCompany:${id}`,
      { changes: Object.keys(dto) },
    );
    return this.getCompany(id);
  }

  async deleteCompany(id: string, actorId?: string) {
    const existing = await this.prisma.deliveryCompany.findUnique({
      where: { id },
      select: { id: true, name: true, _count: { select: { deliveries: true } } },
    });
    if (!existing) throw new NotFoundException('Empresa no encontrada');
    // Si ya tiene domicilios históricos, desactivamos en vez de borrar para
    // no romper el historial (los Delivery quedan con deliveryCompanyId null).
    if (existing._count.deliveries > 0) {
      await this.prisma.deliveryCompany.update({
        where: { id },
        data: { isActive: false },
      });
      await this.logAction(
        actorId,
        'delivery.company.deactivate',
        `deliveryCompany:${id}`,
        { name: existing.name, reason: 'has_deliveries' },
      );
      return { ok: true, deactivated: true };
    }
    await this.prisma.deliveryCompany.delete({ where: { id } });
    await this.logAction(
      actorId,
      'delivery.company.delete',
      `deliveryCompany:${id}`,
      { name: existing.name },
    );
    return { ok: true, deactivated: false };
  }

  /** Reemplaza el set de marcas habilitadas de una empresa. */
  private async setBrands(companyId: string, whiteLabelIds: string[]) {
    const ids = Array.from(new Set(whiteLabelIds.filter(Boolean)));
    await this.prisma.$transaction([
      this.prisma.deliveryCompanyBrand.deleteMany({
        where: { deliveryCompanyId: companyId },
      }),
      ...(ids.length
        ? [
            this.prisma.deliveryCompanyBrand.createMany({
              data: ids.map((whiteLabelId) => ({
                deliveryCompanyId: companyId,
                whiteLabelId,
              })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  }

  /** Reemplaza el set de negocios habilitados de una empresa. */
  private async setTenants(companyId: string, tenantIds: string[]) {
    const ids = Array.from(new Set(tenantIds.filter(Boolean)));
    await this.prisma.$transaction([
      this.prisma.deliveryCompanyTenant.deleteMany({
        where: { deliveryCompanyId: companyId },
      }),
      ...(ids.length
        ? [
            this.prisma.deliveryCompanyTenant.createMany({
              data: ids.map((tenantId) => ({
                deliveryCompanyId: companyId,
                tenantId,
              })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  }

  private serializeCompany(c: any) {
    return {
      id: c.id,
      whiteLabelId: c.whiteLabelId,
      whiteLabelName: c.whiteLabel?.name ?? null,
      name: c.name,
      logoUrl: c.logoUrl,
      whatsapp: c.whatsapp,
      city: c.city,
      responsible: c.responsible,
      email: c.email,
      commissionPerDelivery:
        c.commissionPerDelivery == null ? null : Number(c.commissionPerDelivery),
      brandSharePct: c.brandSharePct ?? 0,
      isActive: c.isActive,
      brandsCount: c._count?.brands ?? undefined,
      tenantsCount: c._count?.tenants ?? undefined,
      deliveriesCount: c._count?.deliveries ?? undefined,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  // ───────────────────── Ciclo de vida (desde Orders) ─────────────────────

  /**
   * Elige la empresa por defecto para un negocio: si tiene UNA sola empresa
   * activa habilitada, la asigna automáticamente. Si tiene varias o ninguna,
   * devuelve null (se asignará a mano más adelante / en el portal).
   */
  private async resolveDefaultCompany(tenantId: string): Promise<string | null> {
    const links = await this.prisma.deliveryCompanyTenant.findMany({
      where: { tenantId, deliveryCompany: { isActive: true } },
      select: { deliveryCompanyId: true },
      take: 2,
    });
    return links.length === 1 ? links[0].deliveryCompanyId : null;
  }

  /**
   * Crea (o devuelve) el seguimiento logístico de un pedido cuando pasa a
   * "listo". Idempotente por `orderId`. Best-effort: no propaga errores para
   * no romper la transición del pedido.
   */
  async ensureForOrder(orderId: string): Promise<void> {
    try {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          tenantId: true,
          fulfillment: true,
          mode: true,
          deliveryAddress: true,
          deliveryAmount: true,
          delivery: { select: { id: true } },
        },
      });
      if (!order) return;
      // Solo aplica a pedidos de domicilio.
      const isDelivery =
        order.fulfillment === 'DELIVERY' || order.mode === 'DELIVERY';
      if (!isDelivery) return;
      // Un pedido a una OFICINA no tiene repartidor: se entrega dentro del
      // coworking, andando. Es DELIVERY porque sale del menú de domicilio, y
      // por eso entraba aquí: al cliente le aparecía «Buscando repartidor» con
      // los cinco pasos y a la empresa de domicilios le entraba un pedido que
      // nadie iba a recoger. Reportado con el pedido #YD6J7P de Nudo Cowork,
      // hecho desde el menú de «Sala de Juntas».
      if (oficinaDelPedido(order.deliveryAddress)) return;
      if (order.delivery) return; // ya existe

      // Negocio SIN empresa de domicilios vinculada → NO creamos seguimiento:
      // no hay a quién avisar ni con quién chatear. Antes se creaba el Delivery
      // con companyId=null, lo que encendía el "Chat del domicilio" fantasma en
      // negocios que ni siquiera tienen el sistema de domicilios (PDF454). Con
      // ≥1 empresa vinculada sí lo creamos (resolveDefaultCompany asigna la
      // única, o deja null para asignación manual en el portal).
      const activeCompanies = await this.prisma.deliveryCompanyTenant.count({
        where: { tenantId: order.tenantId, deliveryCompany: { isActive: true } },
      });
      if (activeCompanies === 0) return;

      const companyId = await this.resolveDefaultCompany(order.tenantId);
      const created = await this.prisma.delivery.create({
        data: {
          orderId: order.id,
          tenantId: order.tenantId,
          deliveryCompanyId: companyId,
          status: 'WAITING_COURIER',
          address: addressToText(order.deliveryAddress),
          deliveryValue:
            order.deliveryAmount == null
              ? null
              : new Prisma.Decimal(order.deliveryAmount),
        },
      });
      // (El aviso a la empresa se hace por separado: "nuevo pedido" al crearse
      // y "listo para recoger" al pasar a READY — ver onDeliveryOrderCreated /
      // notifyCompanyReadyForPickup.)
      this.logger.log(
        `Delivery creado order=${order.id} company=${companyId ?? 'sin-asignar'} id=${created.id}`,
      );
    } catch (e) {
      this.logger.warn(
        `ensureForOrder order=${orderId} falló: ${(e as Error).message}`,
      );
    }
  }

  /** Marca el seguimiento como entregado cuando el pedido se entrega. */
  async markDelivered(orderId: string): Promise<void> {
    try {
      await this.prisma.delivery.updateMany({
        where: { orderId, status: { notIn: ['DELIVERED', 'CANCELLED'] } },
        data: { status: 'DELIVERED', deliveredAt: new Date() },
      });
      const d = await this.prisma.delivery.findUnique({
        where: { orderId },
        select: { id: true, status: true },
      });
      if (d && d.status === 'DELIVERED') {
        await this.ensureCommissionForDelivery(d.id).catch(() => null);
      }
    } catch (e) {
      this.logger.warn(
        `markDelivered order=${orderId} falló: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Genera la comisión de plataforma de un domicilio ENTREGADO (Fase 4).
   * Idempotente (DeliveryCommission.deliveryId @unique). Monto FIJO por empresa
   * (commissionPerDelivery), repartido marca/master según brandSharePct.
   * Best-effort: no propaga errores para no romper la transición.
   */
  async ensureCommissionForDelivery(deliveryId: string): Promise<void> {
    try {
      const existing = await this.prisma.deliveryCommission.findUnique({
        where: { deliveryId },
        select: { id: true },
      });
      if (existing) return;
      const d = await this.prisma.delivery.findUnique({
        where: { id: deliveryId },
        select: {
          id: true,
          orderId: true,
          status: true,
          deliveryCompanyId: true,
          deliveryCompany: {
            select: { commissionPerDelivery: true, brandSharePct: true },
          },
          order: { select: { tenant: { select: { whiteLabelId: true } } } },
        },
      });
      if (!d || d.status !== 'DELIVERED' || !d.deliveryCompanyId) return;
      const fee = d.deliveryCompany?.commissionPerDelivery
        ? Number(d.deliveryCompany.commissionPerDelivery)
        : 0;
      if (!(fee > 0)) return; // empresa sin comisión configurada → no genera
      const pct = clampPct(d.deliveryCompany?.brandSharePct ?? 0);
      const brand = Math.round(fee * pct) / 100;
      const master = Math.round((fee - brand) * 100) / 100;
      await this.prisma.deliveryCommission.create({
        data: {
          deliveryId: d.id,
          orderId: d.orderId,
          deliveryCompanyId: d.deliveryCompanyId,
          whiteLabelId: d.order?.tenant?.whiteLabelId ?? null,
          amount: new Prisma.Decimal(fee),
          brandAmount: new Prisma.Decimal(brand),
          masterAmount: new Prisma.Decimal(master),
        },
      });
      this.logger.log(
        `DeliveryCommission generada delivery=${d.id} fee=${fee} brand=${brand} master=${master}`,
      );
    } catch (e) {
      // P2002 (carrera, ya existe) u otros → ignorar.
      this.logger.warn(
        `ensureCommissionForDelivery delivery=${deliveryId} falló: ${(e as Error).message}`,
      );
    }
  }

  /** Cancela el seguimiento cuando el pedido se cancela. */
  async markCancelled(orderId: string): Promise<void> {
    try {
      await this.prisma.delivery.updateMany({
        where: { orderId, status: { notIn: ['DELIVERED', 'CANCELLED'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
    } catch (e) {
      this.logger.warn(
        `markCancelled order=${orderId} falló: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Avisa a la empresa de domicilios (por su WhatsApp; fallback SMS) que tiene
   * un pedido listo para recoger. Usa la subcuenta global de Grow Business.
   * Best-effort.
   */
  private async notifyCompanyNewDelivery(
    companyId: string,
    orderId: string,
  ): Promise<void> {
    const company = await this.prisma.deliveryCompany.findUnique({
      where: { id: companyId },
      select: { whatsapp: true, name: true },
    });
    if (!company?.whatsapp) return;
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        code: true,
        deliveryAddress: true,
        tenant: { select: { brandName: true } },
        customer: { select: { fullName: true, phone: true } },
      },
    });
    if (!order) return;
    const account = await this.resolveGrowAccount();
    if (!account) return;

    const addr = addressToText(order.deliveryAddress) ?? '—';
    const body =
      `📦 Nuevo domicilio para recoger\n\n` +
      `Negocio: ${order.tenant?.brandName ?? '—'}\n` +
      `Pedido: #${order.code}\n` +
      `Cliente: ${order.customer?.fullName ?? '—'} (${order.customer?.phone ?? '—'})\n` +
      `Dirección: ${addr}`;

    const wa = await this.growBusiness
      .sendWhatsAppWithCreds(
        { locationId: account.locationId, apiKey: account.apiKey },
        company.whatsapp,
        body,
      )
      .catch((e) => ({ ok: false as const, message: (e as Error).message }));
    if (wa.ok) return;
    await this.growBusiness
      .sendSmsWithCreds(
        {
          locationId: account.locationId,
          apiKey: account.apiKey,
          switchNumber: account.switchNumber,
        },
        company.whatsapp,
        body,
      )
      .catch(() => null);
  }

  /**
   * PDF245 P2 — al CREARSE un pedido a domicilio: crea el seguimiento (para que
   * aparezca en el panel de la empresa) y avisa a las empresas habilitadas
   * "Hay un nuevo pedido - #X. Revisa el panel.". Best-effort.
   */
  async onDeliveryOrderCreated(orderId: string): Promise<void> {
    try {
      await this.ensureForOrder(orderId);
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          code: true,
          fulfillment: true,
          mode: true,
          tenantId: true,
          deliveryAddress: true,
          tenant: { select: { brandName: true } },
        },
      });
      if (!order) return;
      const isDelivery =
        order.fulfillment === 'DELIVERY' || order.mode === 'DELIVERY';
      if (!isDelivery) return;
      // Y si se entrega en una oficina, no hay a quién avisar: ninguna empresa
      // de domicilios va a recoger ese pedido.
      if (oficinaDelPedido(order.deliveryAddress)) return;

      const links = await this.prisma.deliveryCompanyTenant.findMany({
        where: { tenantId: order.tenantId, deliveryCompany: { isActive: true } },
        select: { deliveryCompany: { select: { whatsapp: true } } },
      });
      const phones = links
        .map((l) => l.deliveryCompany?.whatsapp)
        .filter((p): p is string => !!p && p.trim().length >= 6);
      if (phones.length === 0) return;

      const account = await this.resolveGrowAccount();
      if (!account) return;
      const body =
        `🛵 Hay un nuevo pedido - #${order.code}\n` +
        `Negocio: ${order.tenant?.brandName ?? '—'}\n` +
        `Revisa el panel.`;
      for (const phone of phones) {
        const wa = await this.growBusiness
          .sendWhatsAppWithCreds(
            { locationId: account.locationId, apiKey: account.apiKey },
            phone,
            body,
          )
          .catch(() => ({ ok: false as const }));
        if (!wa.ok) {
          await this.growBusiness
            .sendSmsWithCreds(
              {
                locationId: account.locationId,
                apiKey: account.apiKey,
                switchNumber: account.switchNumber,
              },
              phone,
              body,
            )
            .catch(() => null);
        }
      }
    } catch (e) {
      this.logger.warn(
        `onDeliveryOrderCreated order=${orderId} falló: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Aviso "listo para recoger" a la empresa asignada (o la default si aún no se
   * reclamó). Se llama cuando el pedido pasa a READY. Best-effort.
   */
  async notifyCompanyReadyForPickup(orderId: string): Promise<void> {
    try {
      const d = await this.prisma.delivery.findUnique({
        where: { orderId },
        select: { deliveryCompanyId: true, tenantId: true },
      });
      if (!d) return;
      // Un pedido a una OFICINA se entrega dentro del coworking: no hay a
      // quién avisar. El candado tiene que estar TAMBIÉN aquí, y no solo al
      // crear el Delivery, porque los pedidos anteriores a este arreglo ya lo
      // tienen creado en la base: sin esto, al marcarlos «listo» la empresa de
      // domicilios recibe un «listo para recoger» con dirección «Sala de
      // Juntas» y el pedido se le queda en el portal.
      const pedido = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: { deliveryAddress: true },
      });
      if (pedido && oficinaDelPedido(pedido.deliveryAddress)) return;
      const companyId =
        d.deliveryCompanyId ?? (await this.resolveDefaultCompany(d.tenantId));
      if (companyId) await this.notifyCompanyNewDelivery(companyId, orderId);
    } catch (e) {
      this.logger.warn(
        `notifyCompanyReadyForPickup order=${orderId} falló: ${(e as Error).message}`,
      );
    }
  }

  /** Resuelve la subcuenta global de Grow Business (igual que prereg alerts). */
  private async resolveGrowAccount(): Promise<{
    locationId: string;
    apiKey: string;
    switchNumber: number | null;
  } | null> {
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

  // ──────────── Master Admin: cuentas de login de la empresa (Fase 2) ────────────

  /** Crea una cuenta de login (role=DELIVERY_COMPANY) para una empresa. */
  async createCompanyAdmin(
    companyId: string,
    dto: { email: string; fullName: string; password: string },
    actorId?: string,
  ) {
    const company = await this.prisma.deliveryCompany.findUnique({
      where: { id: companyId },
      select: { id: true, name: true },
    });
    if (!company) throw new NotFoundException('Empresa no encontrada');
    const email = dto.email?.trim().toLowerCase();
    const fullName = dto.fullName?.trim();
    if (!email || !fullName) {
      throw new BadRequestException('Email y nombre son requeridos');
    }
    if (!dto.password || dto.password.length < 8) {
      throw new BadRequestException('La contraseña debe tener al menos 8 caracteres');
    }
    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      throw new BadRequestException('Ya existe una cuenta con ese email.');
    }
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    const user = await this.prisma.user.create({
      data: {
        email,
        fullName,
        role: 'DELIVERY_COMPANY',
        deliveryCompanyId: companyId,
        passwordHash,
        isActive: true,
        passwordChangedAt: new Date(),
      },
      select: { id: true, email: true, fullName: true, isActive: true },
    });
    await this.logAction(
      actorId,
      'delivery.company_admin.create',
      `deliveryCompany:${companyId}`,
      { email, fullName },
    );
    return user;
  }

  /** Cambia la contraseña de una cuenta de la empresa. */
  async setCompanyAdminPassword(
    companyId: string,
    userId: string,
    password: string,
    actorId?: string,
  ) {
    if (!password || password.length < 8) {
      throw new BadRequestException('La contraseña debe tener al menos 8 caracteres');
    }
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deliveryCompanyId: companyId, role: 'DELIVERY_COMPANY' },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('Cuenta no encontrada');
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, passwordChangedAt: new Date() },
    });
    await this.logAction(
      actorId,
      'delivery.company_admin.password',
      `deliveryCompany:${companyId}`,
      { userId },
    );
    return { ok: true };
  }

  /** Activa/desactiva una cuenta de la empresa. */
  async toggleCompanyAdmin(
    companyId: string,
    userId: string,
    isActive: boolean,
    actorId?: string,
  ) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deliveryCompanyId: companyId, role: 'DELIVERY_COMPANY' },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('Cuenta no encontrada');
    await this.prisma.user.update({ where: { id: userId }, data: { isActive } });
    await this.logAction(
      actorId,
      'delivery.company_admin.toggle',
      `deliveryCompany:${companyId}`,
      { userId, isActive },
    );
    return { ok: true };
  }

  // ─────────────── Master Admin: comisiones / reportes (Fase 4) ───────────────

  async commissionsSummary() {
    const [totAgg, pendAgg, paidAgg, splitAgg] = await Promise.all([
      this.prisma.deliveryCommission.aggregate({ _sum: { amount: true }, _count: true }),
      this.prisma.deliveryCommission.aggregate({
        where: { status: 'PENDING' },
        _sum: { amount: true },
      }),
      this.prisma.deliveryCommission.aggregate({
        where: { status: 'PAID' },
        _sum: { amount: true },
      }),
      this.prisma.deliveryCommission.aggregate({
        _sum: { masterAmount: true, brandAmount: true },
      }),
    ]);
    const byCompanyRaw = await this.prisma.deliveryCommission.groupBy({
      by: ['deliveryCompanyId'],
      _sum: { amount: true, masterAmount: true, brandAmount: true },
      _count: true,
    });
    const ids = byCompanyRaw
      .map((r) => r.deliveryCompanyId)
      .filter((x): x is string => !!x);
    const companies = ids.length
      ? await this.prisma.deliveryCompany.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const nameById = Object.fromEntries(companies.map((c) => [c.id, c.name]));
    const byCompany = byCompanyRaw
      .map((r) => ({
        companyId: r.deliveryCompanyId,
        name: r.deliveryCompanyId
          ? (nameById[r.deliveryCompanyId] ?? '—')
          : 'Sin empresa',
        count: r._count,
        amount: Number(r._sum.amount ?? 0),
        master: Number(r._sum.masterAmount ?? 0),
        brand: Number(r._sum.brandAmount ?? 0),
      }))
      .sort((a, b) => b.amount - a.amount);
    return {
      totalAmount: Number(totAgg._sum.amount ?? 0),
      count: totAgg._count,
      pending: Number(pendAgg._sum.amount ?? 0),
      paid: Number(paidAgg._sum.amount ?? 0),
      masterTotal: Number(splitAgg._sum.masterAmount ?? 0),
      brandTotal: Number(splitAgg._sum.brandAmount ?? 0),
      byCompany,
    };
  }

  async listCommissions(opts: { status?: string; companyId?: string } = {}) {
    const where: any = {};
    if (opts.status === 'PENDING' || opts.status === 'PAID') where.status = opts.status;
    if (opts.companyId) where.deliveryCompanyId = opts.companyId;
    const rows = await this.prisma.deliveryCommission.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        deliveryCompany: { select: { name: true } },
        delivery: {
          select: {
            order: {
              select: { code: true, tenant: { select: { brandName: true } } },
            },
          },
        },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      amount: Number(r.amount),
      brandAmount: Number(r.brandAmount),
      masterAmount: Number(r.masterAmount),
      status: r.status,
      createdAt: r.createdAt,
      paidAt: r.paidAt,
      companyName: r.deliveryCompany?.name ?? '—',
      orderCode: r.delivery?.order?.code ?? null,
      businessName: r.delivery?.order?.tenant?.brandName ?? null,
    }));
  }

  async markCommissionPaid(id: string, paid: boolean, actorId?: string) {
    const c = await this.prisma.deliveryCommission.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!c) throw new NotFoundException('Comisión no encontrada');
    await this.prisma.deliveryCommission.update({
      where: { id },
      data: { status: paid ? 'PAID' : 'PENDING', paidAt: paid ? new Date() : null },
    });
    await this.logAction(actorId, 'delivery.commission.paid', `deliveryCommission:${id}`, {
      paid,
    });
    return { ok: true };
  }

  // ─────────────────────── Portal de la empresa (Fase 2) ───────────────────────

  private assertCompanyUser(user: AuthUser): string {
    if (user.role !== 'DELIVERY_COMPANY' || !user.deliveryCompanyId) {
      throw new BadRequestException('Sesión sin empresa de domicilios.');
    }
    return user.deliveryCompanyId;
  }

  /** Contexto del portal: datos de la empresa para el encabezado. */
  async getPortalContext(user: AuthUser) {
    const companyId = this.assertCompanyUser(user);
    const company = await this.prisma.deliveryCompany.findUnique({
      where: { id: companyId },
      select: {
        id: true,
        name: true,
        logoUrl: true,
        city: true,
        whatsapp: true,
        isActive: true,
      },
    });
    if (!company) throw new NotFoundException('Empresa no encontrada');
    return company;
  }

  /** Resumen para el encabezado del portal (Fase 4). */
  async getPortalStats(user: AuthUser) {
    const companyId = this.assertCompanyUser(user);
    const [active, delivered, agg, pendingAgg] = await Promise.all([
      this.prisma.delivery.count({
        where: {
          deliveryCompanyId: companyId,
          status: { notIn: ['DELIVERED', 'CANCELLED'] },
        },
      }),
      this.prisma.delivery.count({
        where: { deliveryCompanyId: companyId, status: 'DELIVERED' },
      }),
      this.prisma.deliveryCommission.aggregate({
        where: { deliveryCompanyId: companyId },
        _sum: { amount: true },
        _count: true,
      }),
      this.prisma.deliveryCommission.aggregate({
        where: { deliveryCompanyId: companyId, status: 'PENDING' },
        _sum: { amount: true },
      }),
    ]);
    return {
      activeCount: active,
      deliveredCount: delivered,
      commissionTotal: Number(agg._sum.amount ?? 0),
      commissionPending: Number(pendingAgg._sum.amount ?? 0),
      commissionCount: agg._count,
    };
  }

  /**
   * El detalle de las comisiones de la empresa, fila por fila, para que pueda
   * cuadrar los indicadores de arriba con pedidos concretos.
   *
   * Sin el reparto marca/plataforma (`brandAmount`/`masterAmount`): eso es un
   * acuerdo interno de la plataforma y a la empresa solo le toca lo que debe.
   */
  async listPortalCommissions(user: AuthUser) {
    const companyId = this.assertCompanyUser(user);
    const rows = await this.prisma.deliveryCommission.findMany({
      where: { deliveryCompanyId: companyId },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        amount: true,
        status: true,
        createdAt: true,
        paidAt: true,
        delivery: {
          select: {
            order: { select: { code: true, tenant: { select: { brandName: true } } } },
          },
        },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      orderCode: r.delivery?.order?.code ?? null,
      businessName: r.delivery?.order?.tenant?.brandName ?? null,
      amount: Number(r.amount),
      status: r.status,
      paidAt: r.paidAt,
    }));
  }

  /** IDs de negocios habilitados para la empresa (para reclamar domicilios). */
  private async enabledTenantIds(companyId: string): Promise<string[]> {
    const links = await this.prisma.deliveryCompanyTenant.findMany({
      where: { deliveryCompanyId: companyId },
      select: { tenantId: true },
    });
    return links.map((l) => l.tenantId);
  }

  /**
   * Lista los domicilios del portal: los de la empresa (cualquier estado) +
   * los SIN asignar (reclamables) de los negocios habilitados que estén
   * esperando repartidor.
   */
  async listPortalDeliveries(user: AuthUser, statusFilter?: string) {
    const companyId = this.assertCompanyUser(user);
    const enabled = await this.enabledTenantIds(companyId);

    const mine = await this.prisma.delivery.findMany({
      where: {
        deliveryCompanyId: companyId,
        ...(statusFilter ? { status: statusFilter as DeliveryStatus } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { order: { select: ORDER_SELECT }, vehicle: { select: VEHICLE_SELECT } },
    });

    // Reclamables: sin empresa, esperando repartidor, de un negocio habilitado.
    const claimable = enabled.length
      ? await this.prisma.delivery.findMany({
          where: {
            deliveryCompanyId: null,
            status: 'WAITING_COURIER',
            tenantId: { in: enabled },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
          include: { order: { select: ORDER_SELECT }, vehicle: { select: VEHICLE_SELECT } },
        })
      : [];

    return {
      mine: mine.map((d) => serializeDelivery(d, false)),
      claimable: claimable.map((d) => serializeDelivery(d, true)),
    };
  }

  /** Reclama un domicilio sin asignar de un negocio habilitado. */
  async claimDelivery(user: AuthUser, deliveryId: string) {
    const companyId = this.assertCompanyUser(user);
    const enabled = await this.enabledTenantIds(companyId);
    const d = await this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: { id: true, deliveryCompanyId: true, tenantId: true },
    });
    if (!d) throw new NotFoundException('Domicilio no encontrado');
    if (d.deliveryCompanyId) {
      throw new BadRequestException('Este domicilio ya tiene empresa asignada.');
    }
    if (!enabled.includes(d.tenantId)) {
      throw new BadRequestException('Tu empresa no está habilitada para este negocio.');
    }
    await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: { deliveryCompanyId: companyId },
    });
    return { ok: true };
  }

  /**
   * Edita un domicilio propio: elige la MOTO de la flota (PDF245 P1) + ETA +
   * dirección. Al elegir moto, se copia el conductor/placa como snapshot en
   * courier*; la empresa solo escribe el "Tiempo estimado de entrega". El monto
   * del domicilio ya NO se pide acá (se acuerda con la empresa por fuera).
   */
  async updatePortalDelivery(
    user: AuthUser,
    deliveryId: string,
    dto: {
      courierName?: string;
      courierPhone?: string;
      courierPlate?: string;
      address?: string;
      deliveryValue?: number | null;
      etaMinutes?: number | null;
      vehicleId?: string | null;
    },
  ) {
    const companyId = this.assertCompanyUser(user);
    const d = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, deliveryCompanyId: companyId },
      select: { id: true, status: true, vehicleId: true },
    });
    if (!d) throw new NotFoundException('Domicilio no encontrado');

    const data: Prisma.DeliveryUpdateInput = {};
    // Moto NUEVA para este domicilio: es cuando hay que avisarle al conductor.
    let motoNueva: string | null = null;
    if (dto.vehicleId !== undefined) {
      if (dto.vehicleId) {
        const v = await this.prisma.deliveryVehicle.findFirst({
          where: { id: dto.vehicleId, deliveryCompanyId: companyId },
          select: { plate: true, driverName: true, driverPhone: true },
        });
        if (!v) throw new BadRequestException('Moto no encontrada en tu flota.');
        data.vehicle = { connect: { id: dto.vehicleId } };
        data.courierName = v.driverName;
        data.courierPhone = v.driverPhone ?? null;
        data.courierPlate = v.plate;
        if (d.vehicleId !== dto.vehicleId) motoNueva = dto.vehicleId;
        // Elegir la moto ES asignarla. Antes hacía falta un segundo botón
        // («Asignar moto») para pasar a «Moto asignada», y el domiciliario solo
        // ve en su enlace los domicilios desde ese estado: si la empresa se
        // olvidaba del segundo toque, al conductor le llegaba el aviso y al
        // abrir el enlace no veía nada.
        if (d.status === 'WAITING_COURIER') {
          data.status = 'COURIER_ASSIGNED';
          data.assignedAt = new Date();
        }
      } else {
        data.vehicle = { disconnect: true };
      }
    }
    // Campos sueltos (edición manual / compat) solo si NO se eligió una moto.
    if (data.vehicle === undefined) {
      if (dto.courierName !== undefined)
        data.courierName = dto.courierName.trim() || null;
      if (dto.courierPhone !== undefined)
        data.courierPhone = dto.courierPhone.trim() || null;
      if (dto.courierPlate !== undefined)
        data.courierPlate = dto.courierPlate.trim() || null;
    }
    if (dto.address !== undefined) data.address = dto.address.trim() || null;
    if (dto.etaMinutes !== undefined) data.etaMinutes = dto.etaMinutes ?? null;
    // deliveryValue ya no se pide al asignar; se acepta solo si llega explícito.
    if (dto.deliveryValue !== undefined) {
      data.deliveryValue =
        dto.deliveryValue == null ? null : new Prisma.Decimal(dto.deliveryValue);
    }

    await this.prisma.delivery.update({ where: { id: deliveryId }, data });
    // Sin esperar: el aviso sale por Grow Business (WhatsApp y, si falla, SMS)
    // y puede tardar segundos. La asignación ya quedó guardada; un aviso que
    // no sale no puede deshacerla ni dejar a la empresa esperando.
    if (motoNueva) {
      this.avisarAlRepartidorAsignado(deliveryId).catch((e) =>
        this.logger.warn(`aviso al domiciliario delivery=${deliveryId} falló: ${(e as Error).message}`),
      );
    }
    return this.getPortalDelivery(user, deliveryId);
  }

  /**
   * «🛵 Tienes un domicilio…» al conductor de la moto recién asignada, con su
   * enlace personal.
   *
   * Solo si la moto tiene enlace ACTIVO y teléfono: sin enlace no hay nada que
   * abrir, y sin teléfono no hay a quién mandarlo. Mismo canal que los avisos
   * a la empresa (subcuenta general de Grow Business): el domiciliario es
   * parte de la operación de la empresa, no un cliente final.
   *
   * Devuelve si se envió, para poder probarlo. Nunca lanza.
   */
  async avisarAlRepartidorAsignado(deliveryId: string): Promise<boolean> {
    try {
      const d = await this.prisma.delivery.findUnique({
        where: { id: deliveryId },
        select: {
          id: true,
          status: true,
          address: true,
          vehicle: {
            select: {
              id: true,
              isActive: true,
              driverPhone: true,
              accessTokenHash: true,
              accessTokenEnc: true,
              company: { select: { whiteLabel: { select: { domain: true, appDomain: true } } } },
            },
          },
          order: {
            select: {
              code: true,
              deliveryAddress: true,
              scheduledFor: true,
              tenant: { select: { brandName: true, country: true, timezone: true } },
            },
          },
        },
      });
      const v = d?.vehicle;
      if (!d || !v || !d.order) return false;
      if (d.status === 'DELIVERED' || d.status === 'CANCELLED') return false;
      // Un pedido de OFICINA se entrega andando dentro del coworking: no hay
      // domiciliario al que avisar (mismo candado que el aviso a la empresa).
      if (oficinaDelPedido(d.order.deliveryAddress)) return false;
      if (!v.isActive || !v.accessTokenHash || !v.accessTokenEnc) return false;
      const telefono = telefonoParaMarcar(v.driverPhone, d.order.tenant?.country);
      if (!telefono) return false;

      let token: string;
      try {
        token = decryptSecret(v.accessTokenEnc);
      } catch {
        return false;
      }
      // El cifrado podría estar desfasado del hash (clave rotada, edición a
      // mano): un enlace que no abre es peor que ningún aviso.
      if (hashDelToken(token) !== v.accessTokenHash) return false;

      const account = await this.resolveGrowAccount();
      if (!account) return false;

      const enlace = enlaceDelRepartidor(this.baseDelEnlace(v.company?.whiteLabel), token);
      const direccion = d.address ?? addressToText(d.order.deliveryAddress) ?? 'sin dirección';
      const agendado = d.order.scheduledFor
        ? `\n🕒 Programado: ${describirAgendado(d.order.scheduledFor, d.order.tenant?.timezone).corto}`
        : '';
      const body =
        `🛵 Tienes un domicilio: #${d.order.code} · ${d.order.tenant?.brandName ?? 'Negocio'} → ${direccion}.` +
        agendado +
        `\nÁbrelo aquí: ${enlace}`;

      const wa = await this.growBusiness
        .sendWhatsAppWithCreds({ locationId: account.locationId, apiKey: account.apiKey }, telefono, body)
        .catch(() => ({ ok: false as const }));
      if (wa.ok) return true;
      const sms = await this.growBusiness
        .sendSmsWithCreds(
          { locationId: account.locationId, apiKey: account.apiKey, switchNumber: account.switchNumber },
          telefono,
          body,
        )
        .catch(() => null);
      return !!sms?.ok;
    } catch (e) {
      this.logger.warn(`avisarAlRepartidorAsignado delivery=${deliveryId} falló: ${(e as Error).message}`);
      return false;
    }
  }

  /** Dominio del enlace: el panel de la marca de la empresa si tiene uno
   *  propio, la plataforma si no. WhatsApp pinta la vista previa del dominio:
   *  a un domiciliario de una empresa de Sellea no le debe llegar una tarjeta
   *  de Clubify. */
  private baseDelEnlace(
    wl: { domain?: string | null; appDomain?: string | null } | null | undefined,
  ): string {
    return brandAppUrl(wl, process.env.APP_URL ?? 'https://app.soyclubify.com');
  }

  // ─────────────────── Flota de motos de la empresa (PDF245 P1) ───────────────────

  async listVehicles(user: AuthUser) {
    const companyId = this.assertCompanyUser(user);
    const [vehicles, ctx] = await Promise.all([
      this.prisma.deliveryVehicle.findMany({
        where: { deliveryCompanyId: companyId },
        orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
      }),
      this.contextoDeFlota(companyId),
    ]);
    return vehicles.map((v) => this.vehiculoParaLaEmpresa(v, ctx));
  }

  /**
   * Lo que hace falta para pintar el enlace de cada moto: el dominio (el de la
   * marca de la empresa) y el país con el que completar el teléfono del
   * conductor para el botón «Enviar por WhatsApp». La empresa no tiene país
   * propio; se toma el de su primer negocio, que es donde opera.
   */
  private async contextoDeFlota(companyId: string): Promise<{ base: string; pais: string }> {
    const company = await this.prisma.deliveryCompany.findUnique({
      where: { id: companyId },
      select: {
        whiteLabel: { select: { domain: true, appDomain: true } },
        tenants: { select: { tenant: { select: { country: true } } }, take: 1 },
      },
    });
    return {
      base: this.baseDelEnlace(company?.whiteLabel),
      pais: company?.tenants?.[0]?.tenant?.country ?? 'CO',
    };
  }

  private vehiculoParaLaEmpresa(v: any, ctx: { base: string; pais: string }) {
    let url: string | null = null;
    if (v.accessTokenHash && v.accessTokenEnc) {
      try {
        const token = decryptSecret(v.accessTokenEnc);
        if (hashDelToken(token) === v.accessTokenHash) url = enlaceDelRepartidor(ctx.base, token);
      } catch {
        url = null;
      }
    }
    return {
      ...serializeVehicle(v),
      driverPhoneIntl: telefonoParaMarcar(v.driverPhone, ctx.pais),
      accessLink: {
        active: !!v.accessTokenHash,
        issuedAt: v.accessTokenIssuedAt ?? null,
        // Null con el enlace activo = no se pudo descifrar (falta la clave): el
        // enlace sigue sirviendo, pero para volver a copiarlo hay que generar
        // uno nuevo.
        url,
      },
    };
  }

  /**
   * Genera (o REGENERA) el enlace personal del conductor de una moto.
   *
   * Regenerar invalida el anterior: el hash cambia y el viejo deja de casar.
   * Es lo que hace la empresa cuando el enlace se filtró o el celular cambió
   * de manos.
   */
  async emitirEnlaceDeRepartidor(user: AuthUser, vehicleId: string) {
    const companyId = this.assertCompanyUser(user);
    const owned = await this.prisma.deliveryVehicle.findFirst({
      where: { id: vehicleId, deliveryCompanyId: companyId },
      select: { id: true, isActive: true },
    });
    if (!owned) throw new NotFoundException('Moto no encontrada.');
    if (!owned.isActive) {
      throw new BadRequestException('Activa la moto antes de generar su enlace.');
    }
    const token = generarTokenDeAcceso();
    let enc: string | null = null;
    try {
      enc = encryptSecret(token);
    } catch (e) {
      // Sin SECRETS_ENC_KEY el enlace funciona igual; lo que no se puede es
      // reenviarlo en el aviso de asignación. Mejor un enlace sin reenvío que
      // ninguno.
      this.logger.warn(`enlace de repartidor sin cifrar (no se podrá reenviar): ${(e as Error).message}`);
    }
    const issuedAt = new Date();
    await this.prisma.deliveryVehicle.update({
      where: { id: vehicleId },
      data: { accessTokenHash: hashDelToken(token), accessTokenEnc: enc, accessTokenIssuedAt: issuedAt },
    });
    await this.logAction(user.id, 'delivery.courier_link.issue', `deliveryVehicle:${vehicleId}`, {
      deliveryCompanyId: companyId,
    });
    const ctx = await this.contextoDeFlota(companyId);
    return { url: enlaceDelRepartidor(ctx.base, token), issuedAt, reenviable: !!enc };
  }

  /** Revoca el enlace: desde ya, abrirlo da «Este enlace ya no funciona». */
  async revocarEnlaceDeRepartidor(user: AuthUser, vehicleId: string) {
    const companyId = this.assertCompanyUser(user);
    const owned = await this.prisma.deliveryVehicle.findFirst({
      where: { id: vehicleId, deliveryCompanyId: companyId },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Moto no encontrada.');
    await this.prisma.deliveryVehicle.update({
      where: { id: vehicleId },
      data: SIN_ENLACE,
    });
    await this.logAction(user.id, 'delivery.courier_link.revoke', `deliveryVehicle:${vehicleId}`, {
      deliveryCompanyId: companyId,
    });
    return { ok: true };
  }

  async createVehicle(
    user: AuthUser,
    dto: { plate: string; driverName: string; driverPhone?: string },
  ) {
    const companyId = this.assertCompanyUser(user);
    const plate = (dto.plate ?? '').trim();
    const driverName = (dto.driverName ?? '').trim();
    if (!plate) throw new BadRequestException('La placa es obligatoria.');
    if (!driverName) throw new BadRequestException('El nombre del conductor es obligatorio.');
    const v = await this.prisma.deliveryVehicle.create({
      data: {
        deliveryCompanyId: companyId,
        plate,
        driverName,
        driverPhone: dto.driverPhone?.trim() || null,
      },
    });
    return this.vehiculoParaLaEmpresa(v, await this.contextoDeFlota(companyId));
  }

  async updateVehicle(
    user: AuthUser,
    vehicleId: string,
    dto: {
      plate?: string;
      driverName?: string;
      driverPhone?: string;
      isActive?: boolean;
    },
  ) {
    const companyId = this.assertCompanyUser(user);
    const owned = await this.prisma.deliveryVehicle.findFirst({
      where: { id: vehicleId, deliveryCompanyId: companyId },
      select: { id: true, driverName: true, driverPhone: true },
    });
    if (!owned) throw new NotFoundException('Moto no encontrada.');
    const driverName = dto.driverName === undefined ? undefined : dto.driverName.trim();
    const driverPhone =
      dto.driverPhone === undefined ? undefined : dto.driverPhone.trim() || null;
    // El enlace es de la PERSONA que conduce la moto, aunque viva en la moto.
    // Si la moto se desactiva o cambia de conductor, el enlace viejo se apaga:
    // si no, quien dejó de trabajar seguiría viendo nombres, teléfonos y
    // direcciones de clientes desde el celular que se llevó. Reactivar la moto
    // NO revive el enlace: hay que generar uno nuevo y entregarlo.
    const cambiaConductor =
      (driverName !== undefined && driverName !== owned.driverName) ||
      (driverPhone !== undefined && driverPhone !== (owned.driverPhone ?? null));
    const apagaEnlace = dto.isActive === false || cambiaConductor;
    const v = await this.prisma.deliveryVehicle.update({
      where: { id: vehicleId },
      data: {
        plate: dto.plate === undefined ? undefined : dto.plate.trim(),
        driverName,
        driverPhone,
        isActive: dto.isActive === undefined ? undefined : dto.isActive,
        ...(apagaEnlace ? SIN_ENLACE : {}),
      },
    });
    return this.vehiculoParaLaEmpresa(v, await this.contextoDeFlota(companyId));
  }

  async removeVehicle(user: AuthUser, vehicleId: string) {
    const companyId = this.assertCompanyUser(user);
    const owned = await this.prisma.deliveryVehicle.findFirst({
      where: { id: vehicleId, deliveryCompanyId: companyId },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Moto no encontrada.');
    // Borrado real. Los domicilios que la referencian conservan el snapshot
    // (courierName/courierPlate); el FK vehicleId queda en null (onDelete SetNull).
    await this.prisma.deliveryVehicle.delete({ where: { id: vehicleId } });
    return { ok: true };
  }

  /** Avanza el estado logístico respetando la máquina de estados. */
  async transitionPortalStatus(
    user: AuthUser,
    deliveryId: string,
    next: DeliveryStatus,
  ) {
    const companyId = this.assertCompanyUser(user);
    await this.avanzarEstado(deliveryId, { deliveryCompanyId: companyId }, next, {
      tipo: 'EMPRESA',
      userId: user.id,
    });
    return this.getPortalDelivery(user, deliveryId);
  }

  /**
   * La máquina de estados del domicilio, UNA sola para la empresa y para el
   * domiciliario: mismo SMS «va en camino» al cliente, misma comisión al
   * entregar, misma sincronía con el pedido. `filtro` es lo que acota quién
   * puede tocar qué (la empresa dueña, o la moto del enlace).
   */
  private async avanzarEstado(
    deliveryId: string,
    filtro: Prisma.DeliveryWhereInput,
    next: DeliveryStatus,
    quien: QuienAvanza,
  ): Promise<void> {
    const d = await this.prisma.delivery.findFirst({
      where: { ...filtro, id: deliveryId },
      select: {
        id: true,
        status: true,
        courierName: true,
        etaMinutes: true,
        tenantId: true,
        orderId: true,
        order: { select: { id: true, tenantId: true } },
      },
    });
    if (!d) throw new NotFoundException('Domicilio no encontrado');

    if (!TRANSITIONS[d.status].includes(next)) {
      throw new BadRequestException(`Transición inválida: ${d.status} → ${next}`);
    }
    if (next === 'COURIER_ASSIGNED' && !d.courierName) {
      throw new BadRequestException(
        'Asigna primero una moto de tu flota antes de marcar "Moto asignada".',
      );
    }

    const stamp: Record<string, Date> = {};
    if (next === 'COURIER_ASSIGNED') stamp.assignedAt = new Date();
    if (next === 'PICKED_UP') stamp.pickedUpAt = new Date();
    if (next === 'ON_THE_WAY') stamp.onTheWayAt = new Date();
    if (next === 'DELIVERED') stamp.deliveredAt = new Date();
    if (next === 'CANCELLED') stamp.cancelledAt = new Date();

    // ESCRITURA CONDICIONAL: solo si sigue en el estado que leímos. Ahora hay
    // DOS pantallas que mueven el mismo domicilio (la empresa y el conductor):
    // sin esto, los dos tocando «En camino» a la vez mandaban dos SMS al
    // cliente, y dos «Entregado» corrían dos veces la entrega del pedido.
    const { count } = await this.prisma.delivery.updateMany({
      where: { id: deliveryId, status: d.status },
      data: { status: next, ...stamp },
    });
    if (count === 0) {
      throw new BadRequestException(
        'El domicilio cambió de estado mientras tanto. Recarga para ver cómo quedó.',
      );
    }

    if (quien.tipo === 'REPARTIDOR') {
      // El domiciliario no tiene usuario: queda registrado por su moto, que es
      // lo que la empresa reconoce («lo marcó Pedro, la de placa ABC12D»).
      await this.audit.log({
        actorId: null,
        tenantId: d.tenantId,
        action: 'delivery.courier.status',
        resource: `delivery:${deliveryId}`,
        metadata: {
          de: d.status,
          a: next,
          vehiculoId: quien.vehiculoId,
          conductor: quien.conductor,
          placa: quien.placa,
        },
      });
    }

    if (next === 'DELIVERED') {
      await this.ensureCommissionForDelivery(deliveryId).catch(() => null);
      // El pedido del negocio pasa a «Entregado» por la vía oficial de pedidos
      // (automatizaciones, aviso al cliente, panel en vivo). Esa vía NO vuelve
      // a llamar aquí —lo que hace es `markDelivered`, que no pasa por esta
      // función—, así que no hay bucle pedido ↔ domicilio.
      //
      // CANCELLED, en cambio, NO cancela el pedido: que la empresa suelte un
      // domicilio («no tengo moto», «la dirección no existe») no significa que
      // el cliente ya no lo quiera. El negocio decide qué hace con su pedido.
      if (this.entregaDelPedido && d.orderId) {
        const etiqueta =
          quien.tipo === 'REPARTIDOR'
            ? `${quien.conductor} (domiciliario, ${quien.placa})`
            : 'empresa de domicilios';
        await this.entregaDelPedido(d.orderId, {
          actorId: quien.tipo === 'EMPRESA' ? quien.userId : null,
          etiqueta,
        }).catch((e) =>
          this.logger.warn(
            `sincronizar pedido entregado order=${d.orderId} falló: ${(e as Error).message}`,
          ),
        );
      }
    }
    // PDF 1256 F3: SMS al CLIENTE "tu pedido va en camino" (opt-in por negocio).
    // El servicio filtra por config + evento; best-effort.
    if (next === 'ON_THE_WAY' && d.order?.tenantId && d.order?.id) {
      this.customerOrderSms
        .notify(d.order.tenantId, d.order.id, 'on_the_way', {
          etaMinutes: d.etaMinutes,
        })
        .catch(() => null);
    }
  }

  // ───────────────── App del domiciliario (enlace personal, sin login) ─────────────────

  /**
   * La moto dueña de un enlace, o 404. El MISMO 404 para enlace mal formado,
   * inexistente, revocado, de una moto desactivada o de una empresa apagada:
   * distinguirlos le diría a quien prueba enlaces cuáles existieron.
   */
  private async motoDelEnlace(token: string) {
    if (!tokenConFormaValida(token)) throw new NotFoundException(ENLACE_NO_SIRVE);
    const v = await this.prisma.deliveryVehicle.findUnique({
      where: { accessTokenHash: hashDelToken(token) },
      select: {
        id: true,
        plate: true,
        driverName: true,
        isActive: true,
        deliveryCompanyId: true,
        company: { select: { name: true, logoUrl: true, isActive: true } },
      },
    });
    if (!v || !v.isActive || !v.company?.isActive) throw new NotFoundException(ENLACE_NO_SIRVE);
    return v;
  }

  /**
   * Lo que el domiciliario puede ver: los domicilios de SU moto que están en
   * ruta, más los que entregó hoy (para que pueda revisar lo que cerró). Lo de
   * ayer ya no: el enlace vive en un celular y lo que no hace falta no se
   * enseña. Acotado también a la empresa dueña de la moto, por si un
   * domicilio cambió de empresa con la moto asignada.
   */
  private visiblesParaLaMoto(v: { id: string; deliveryCompanyId: string }): Prisma.DeliveryWhereInput {
    const inicioDeHoy = rangoDelFiltro('hoy', new Date(), 'America/Bogota').desde;
    return {
      vehicleId: v.id,
      deliveryCompanyId: v.deliveryCompanyId,
      OR: [
        { status: { in: ESTADOS_EN_RUTA } },
        { status: 'DELIVERED', deliveredAt: { gte: inicioDeHoy } },
      ],
    };
  }

  async getRepartidor(token: string) {
    const v = await this.motoDelEnlace(token);
    const rows = await this.prisma.delivery.findMany({
      where: this.visiblesParaLaMoto(v),
      orderBy: { createdAt: 'asc' },
      take: 50,
      select: REPARTIDOR_DELIVERY_SELECT,
    });
    const ahora = new Date();
    return {
      conductor: { nombre: v.driverName, placa: v.plate },
      empresa: { nombre: v.company?.name ?? 'Domicilios', logoUrl: v.company?.logoUrl ?? null },
      domicilios: rows
        // Un pedido de oficina no tiene domiciliario (ver ensureForOrder); los
        // anteriores a ese arreglo pueden tener seguimiento igual.
        .filter((d) => !oficinaDelPedido(d.order?.deliveryAddress))
        .map((d) => serializarParaRepartidor(d, ahora)),
    };
  }

  async repartidorCambiaEstado(token: string, deliveryId: string, next: DeliveryStatus) {
    const v = await this.motoDelEnlace(token);
    // El domiciliario solo marca lo que hace él: recoger, salir y entregar.
    // Asignar o cancelar es decisión de la empresa, desde su portal.
    if (!ESTADOS_DEL_REPARTIDOR.includes(next)) {
      throw new BadRequestException('Ese estado lo cambia tu empresa, no el domiciliario.');
    }
    await this.avanzarEstado(deliveryId, this.visiblesParaLaMoto(v), next, {
      tipo: 'REPARTIDOR',
      vehiculoId: v.id,
      conductor: v.driverName,
      placa: v.plate,
    });
    return this.getRepartidor(token);
  }

  private async domicilioDeLaMoto(token: string, deliveryId: string) {
    const v = await this.motoDelEnlace(token);
    const d = await this.prisma.delivery.findFirst({
      where: { ...this.visiblesParaLaMoto(v), id: deliveryId },
      select: { id: true, orderId: true },
    });
    if (!d) throw new NotFoundException('Domicilio no encontrado');
    return { v, d };
  }

  async repartidorChatList(token: string, deliveryId: string) {
    const { d } = await this.domicilioDeLaMoto(token, deliveryId);
    return this.chatList(d.orderId);
  }

  async repartidorChatPost(token: string, deliveryId: string, body: string) {
    const text = this.cleanBody(body);
    const { v, d } = await this.domicilioDeLaMoto(token, deliveryId);
    // Publica como COMPANY (el domiciliario ES la empresa ante el cliente y el
    // negocio) pero con su nombre, para que se sepa quién escribe sin añadir
    // un rol nuevo al enum de la base.
    await this.prisma.deliveryMessage.create({
      data: {
        orderId: d.orderId,
        senderRole: 'COMPANY',
        senderName: `${v.driverName} (domiciliario)`,
        body: text,
      },
    });
    return this.chatList(d.orderId);
  }

  // ───────────────────── Público: seguimiento del cliente (Fase 3A) ─────────────────────

  /**
   * "Mis pedidos" por teléfono en el storefront de un negocio (sin login).
   * Scopeado al tenant (slug) para evitar enumeración cross-tenant. Devuelve
   * los pedidos recientes de ese teléfono con su estado + seguimiento.
   */
  async listPublicByPhone(slug: string, phoneRaw: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug },
      select: { id: true, status: true },
    });
    if (!tenant || tenant.status === 'SUSPENDED') return { orders: [] };
    // Hace falta el numero COMPLETO, no un trozo.
    //
    // Con 7 digitos cualquiera listaba los pedidos de otra persona —y desde
    // ahi los productos, las notas y la direccion de envio—: bastaba conocer
    // parte del numero. Se piden al menos 8 digitos y se busca por la COLA
    // del numero, no por cualquier trozo: «3150621» ya no devuelve nada, y
    // «0621706» tampoco, porque no es el final de «+57 3150621706».
    //
    // 8 y no 10 porque no todos los paises tienen movil de 10 digitos y
    // dejar sin sus pedidos a un cliente legitimo seria peor.
    const cola = colaDelTelefono(phoneRaw);
    if (!cola) return { orders: [] };

    // DÍGITO CONTRA DÍGITO, EN LA BASE.
    //
    // Antes era `customer: { phone: { endsWith: cola } }` sobre el teléfono
    // GUARDADO TAL CUAL. El checkout lo guarda con el prefijo separado
    // («+57 3150621706», «+56 912345678») y una cola de dígitos no casa con
    // una cadena que lleva un espacio en medio: «Mis pedidos» salía vacío para
    // el 27 % de los clientes. 344 de 454 clientes con pedidos tienen
    // separadores (medido el 2026-09-17).
    //
    // Misma regla que `telefonoDelPedidoCoincide`: la cola tiene al menos 8
    // dígitos y el número guardado tiene que TERMINAR en ella, así que un
    // número guardado corto no abre coincidencias. `cola` son solo dígitos: no
    // puede meter comodines en el LIKE. Acotado al negocio, que es lo que
    // impide listar pedidos de otro con el mismo teléfono.
    //
    // `[^0-9]` y NO `\D`: en la plantilla de Prisma la barra se pierde por el
    // camino y llega `'D'` a Postgres, que entonces no quita nada. Comprobado
    // contra la base real el 2026-09-17: con `\\D` no encontraba a nadie.
    const clientes = await this.prisma.$queryRaw<{ id: string; phone: string | null }[]>`
      SELECT id, phone FROM "Customer"
      WHERE "tenantId" = ${tenant.id}
        AND regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') LIKE ${`%${cola}`}
    `;
    // El LIKE busca por ocho dígitos y puede traer de más; `mismoTelefono`
    // compara todo lo que ambos números tengan en común y descarta al vecino
    // que casualmente comparta la cola corta. Sin este filtro, abrir la
    // búsqueda para Panamá habría enseñado pedidos ajenos.
    const propios = clientes.filter((c) => mismoTelefono(phoneRaw, c.phone));
    if (!propios.length) return { orders: [] };

    const orders = await this.prisma.order.findMany({
      where: {
        tenantId: tenant.id,
        customerId: { in: propios.map((c) => c.id) },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        code: true,
        status: true,
        fulfillment: true,
        mode: true,
        total: true,
        createdAt: true,
        deliveryAddress: true,
        delivery: {
          select: { status: true, etaMinutes: true, courierName: true },
        },
      },
    });
    return {
      orders: orders.map((o) => ({
        code: o.code,
        orderStatus: o.status,
        isDelivery: o.fulfillment === 'DELIVERY' || o.mode === 'DELIVERY',
        total: o.total == null ? null : Number(o.total),
        createdAt: o.createdAt,
        // «Mis pedidos» tampoco puede decir «Buscando repartidor» en un
        // pedido de oficina. No basta con dejar de crear el seguimiento: los
        // pedidos anteriores al arreglo ya lo tienen creado en la base.
        delivery:
          o.delivery && !oficinaDelPedido(o.deliveryAddress)
            ? {
                status: o.delivery.status,
                etaMinutes: o.delivery.etaMinutes,
                courierName: o.delivery.courierName,
              }
            : null,
      })),
    };
  }

  /** Devuelve un domicilio propio serializado. */
  async getPortalDelivery(user: AuthUser, deliveryId: string) {
    const companyId = this.assertCompanyUser(user);
    const d = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, deliveryCompanyId: companyId },
      include: { order: { select: ORDER_SELECT }, vehicle: { select: VEHICLE_SELECT } },
    });
    if (!d) throw new NotFoundException('Domicilio no encontrado');
    return serializeDelivery(d, false);
  }

  // ─────────────────── Chat del domicilio (Fase 3B, 3 vías) ───────────────────

  private async chatList(orderId: string) {
    const msgs = await this.prisma.deliveryMessage.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
      take: 300,
    });
    return msgs.map((m) => ({
      id: m.id,
      senderRole: m.senderRole,
      senderName: m.senderName,
      body: m.body,
      createdAt: m.createdAt,
    }));
  }

  private cleanBody(body: string): string {
    const text = (body || '').trim().slice(0, 1000);
    if (!text) throw new BadRequestException('Mensaje vacío.');
    return text;
  }

  // --- Cliente (público, por código de pedido) ---
  /** Leer la conversación también pide el teléfono: ahí dentro está lo que el
   *  negocio y el repartidor le escribieron al cliente. Ver la explicación
   *  larga en `telefonoDelPedidoCoincide`. */
  async customerChatList(code: string, phoneRaw: string) {
    const o = await this.prisma.order.findUnique({
      where: { code },
      select: { id: true, customer: { select: { phone: true } } },
    });
    if (!o || !this.telefonoDelPedidoCoincide(phoneRaw, o.customer?.phone)) {
      throw new NotFoundException('Pedido no encontrado');
    }
    return this.chatList(o.id);
  }

  /**
   * El código del pedido NO basta para el chat, y esta es la razón.
   *
   * El código se le enseña al cliente y se pinta en su pantalla: no es un
   * secreto. Con cuatro caracteres se acertaba uno cada 1.808 intentos, y quien
   * acertaba podía **escribir haciéndose pasar por el cliente** ante el negocio
   * («cámbiame la dirección», «ya pagué por transferencia») y leer la
   * conversación privada. El negocio no tenía forma de notarlo. Subir el código
   * a seis caracteres lo hace mil veces más difícil, pero no arregla el fondo:
   * la llave es la equivocada.
   *
   * El teléfono sí lo sabe el cliente y no lo sabe quien adivina un código: la
   * respuesta pública del pedido dejó de devolverlo al cerrar P0-3.
   *
   * Mismo criterio que «mis pedidos»: al menos 8 dígitos y comparación por la
   * COLA del número, no por un trozo cualquiera. 8 y no 10 porque no todos los
   * países tienen móvil de 10 dígitos.
   */
  private telefonoDelPedidoCoincide(phoneRaw: string, phoneGuardado?: string | null): boolean {
    return mismoTelefono(phoneRaw, phoneGuardado);
  }

  async customerChatPost(code: string, body: string, phoneRaw: string) {
    const text = this.cleanBody(body);
    const o = await this.prisma.order.findUnique({
      where: { code },
      select: { id: true, customer: { select: { fullName: true, phone: true } } },
    });
    // El MISMO error tanto si el código no existe como si el teléfono no casa.
    // Si no, el chat se convierte en un detector de códigos válidos: probar
    // códigos hasta que el mensaje cambie de «no existe» a «teléfono
    // incorrecto» es justo la mitad del trabajo del atacante.
    if (!o || !this.telefonoDelPedidoCoincide(phoneRaw, o.customer?.phone)) {
      throw new NotFoundException('Pedido no encontrado');
    }
    await this.prisma.deliveryMessage.create({
      data: {
        orderId: o.id,
        senderRole: 'CUSTOMER',
        senderName: o.customer?.fullName ?? 'Cliente',
        body: text,
      },
    });
    return this.chatList(o.id);
  }

  // --- Negocio (usuario del tenant) ---
  private async assertBusinessOrder(user: AuthUser, orderId: string) {
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, tenantId: true, tenant: { select: { brandName: true } } },
    });
    if (!o) throw new NotFoundException('Pedido no encontrado');
    if (user.role !== 'SUPER_ADMIN' && o.tenantId !== user.tenantId) {
      throw new BadRequestException('Pedido de otro negocio.');
    }
    return o;
  }

  async businessChatList(user: AuthUser, orderId: string) {
    const o = await this.assertBusinessOrder(user, orderId);
    return this.chatList(o.id);
  }

  async businessChatPost(user: AuthUser, orderId: string, body: string) {
    const text = this.cleanBody(body);
    const o = await this.assertBusinessOrder(user, orderId);
    await this.prisma.deliveryMessage.create({
      data: {
        orderId: o.id,
        senderRole: 'BUSINESS',
        senderName: o.tenant?.brandName ?? 'Negocio',
        body: text,
      },
    });
    return this.chatList(o.id);
  }

  // --- Empresa de domicilios (portal) ---
  private async assertCompanyDelivery(user: AuthUser, deliveryId: string) {
    const companyId = this.assertCompanyUser(user);
    const d = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, deliveryCompanyId: companyId },
      select: {
        id: true,
        orderId: true,
        deliveryCompany: { select: { name: true } },
      },
    });
    if (!d) throw new NotFoundException('Domicilio no encontrado');
    return d;
  }

  async companyChatList(user: AuthUser, deliveryId: string) {
    const d = await this.assertCompanyDelivery(user, deliveryId);
    return this.chatList(d.orderId);
  }

  async companyChatPost(user: AuthUser, deliveryId: string, body: string) {
    const text = this.cleanBody(body);
    const d = await this.assertCompanyDelivery(user, deliveryId);
    await this.prisma.deliveryMessage.create({
      data: {
        orderId: d.orderId,
        senderRole: 'COMPANY',
        senderName: d.deliveryCompany?.name ?? 'Domicilios',
        body: text,
      },
    });
    return this.chatList(d.orderId);
  }

  // ───────── Chat DIRECTO negocio↔empresa por NEGOCIO (PDF 1254) ─────────
  // A diferencia del chat de arriba (por pedido), este es una conversación
  // continua entre un negocio y su empresa de domicilios, independiente de
  // cualquier pedido puntual.

  private async companyMsgThread(deliveryCompanyId: string, tenantId: string) {
    const msgs = await this.prisma.deliveryCompanyMessage.findMany({
      where: { deliveryCompanyId, tenantId },
      orderBy: { createdAt: 'asc' },
      take: 300,
    });
    return msgs.map((m) => ({
      id: m.id,
      senderRole: m.senderRole,
      senderName: m.senderName,
      body: m.body,
      createdAt: m.createdAt,
    }));
  }

  private async assertCompanyTenantLink(
    deliveryCompanyId: string,
    tenantId: string,
  ) {
    const link = await this.prisma.deliveryCompanyTenant.findUnique({
      where: { deliveryCompanyId_tenantId: { deliveryCompanyId, tenantId } },
      select: { id: true },
    });
    if (!link)
      throw new BadRequestException(
        'El negocio no está vinculado a esta empresa de domicilios.',
      );
  }

  /** Último mensaje por (company, tenant) para pintar la lista de chats. */
  private async lastCompanyMsg(deliveryCompanyId: string, tenantId: string) {
    return this.prisma.deliveryCompanyMessage.findFirst({
      where: { deliveryCompanyId, tenantId },
      orderBy: { createdAt: 'desc' },
      select: { body: true, createdAt: true, senderRole: true },
    });
  }

  // --- Lado EMPRESA (portal /domicilios): lista de chats, uno por negocio ---
  async companyBusinessChats(user: AuthUser) {
    const companyId = this.assertCompanyUser(user);
    const links = await this.prisma.deliveryCompanyTenant.findMany({
      where: { deliveryCompanyId: companyId },
      select: { tenant: { select: { id: true, brandName: true, slug: true } } },
    });
    const rows = await Promise.all(
      links.map(async (l) => {
        const last = await this.lastCompanyMsg(companyId, l.tenant.id);
        return {
          tenantId: l.tenant.id,
          brandName: l.tenant.brandName,
          slug: l.tenant.slug,
          lastMessage: last?.body ?? null,
          lastAt: last?.createdAt ?? null,
          lastSenderRole: last?.senderRole ?? null,
        };
      }),
    );
    rows.sort(
      (a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0),
    );
    return rows;
  }

  async companyBusinessChatList(user: AuthUser, tenantId: string) {
    const companyId = this.assertCompanyUser(user);
    await this.assertCompanyTenantLink(companyId, tenantId);
    return this.companyMsgThread(companyId, tenantId);
  }

  async companyBusinessChatPost(
    user: AuthUser,
    tenantId: string,
    body: string,
  ) {
    const companyId = this.assertCompanyUser(user);
    await this.assertCompanyTenantLink(companyId, tenantId);
    const text = this.cleanBody(body);
    const company = await this.prisma.deliveryCompany.findUnique({
      where: { id: companyId },
      select: { name: true },
    });
    await this.prisma.deliveryCompanyMessage.create({
      data: {
        deliveryCompanyId: companyId,
        tenantId,
        senderRole: 'COMPANY',
        senderName: company?.name ?? 'Domicilios',
        body: text,
      },
    });
    return this.companyMsgThread(companyId, tenantId);
  }

  // --- Lado NEGOCIO (/app): empresa(s) asignada(s) + chat directo ---
  private tenantIdOf(user: AuthUser): string {
    if (!user.tenantId) throw new BadRequestException('Sin negocio en sesión.');
    return user.tenantId;
  }

  async businessDeliveryCompanies(user: AuthUser) {
    const tenantId = this.tenantIdOf(user);
    const links = await this.prisma.deliveryCompanyTenant.findMany({
      where: { tenantId },
      select: { deliveryCompany: { select: { id: true, name: true } } },
    });
    const rows = await Promise.all(
      links.map(async (l) => {
        const last = await this.lastCompanyMsg(l.deliveryCompany.id, tenantId);
        return {
          companyId: l.deliveryCompany.id,
          name: l.deliveryCompany.name,
          lastMessage: last?.body ?? null,
          lastAt: last?.createdAt ?? null,
          lastSenderRole: last?.senderRole ?? null,
        };
      }),
    );
    rows.sort(
      (a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0),
    );
    return rows;
  }

  async businessCompanyChatList(user: AuthUser, companyId: string) {
    const tenantId = this.tenantIdOf(user);
    await this.assertCompanyTenantLink(companyId, tenantId);
    return this.companyMsgThread(companyId, tenantId);
  }

  async businessCompanyChatPost(
    user: AuthUser,
    companyId: string,
    body: string,
  ) {
    const tenantId = this.tenantIdOf(user);
    await this.assertCompanyTenantLink(companyId, tenantId);
    const text = this.cleanBody(body);
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { brandName: true },
    });
    await this.prisma.deliveryCompanyMessage.create({
      data: {
        deliveryCompanyId: companyId,
        tenantId,
        senderRole: 'BUSINESS',
        senderName: t?.brandName ?? 'Negocio',
        body: text,
      },
    });
    return this.companyMsgThread(companyId, tenantId);
  }
}

const ORDER_SELECT = {
  code: true,
  total: true,
  deliveryAmount: true,
  deliveryAddress: true,
  createdAt: true,
  status: true,
  scheduledFor: true,
  customer: { select: { fullName: true, phone: true } },
  tenant: { select: { brandName: true, slug: true, timezone: true } },
} as const;

/** La moto tal como la ve el portal en cada domicilio: SIN las columnas del
 *  enlace. Que el hash o el token cifrado no viajen en la lista de pedidos. */
const VEHICLE_SELECT = {
  id: true,
  plate: true,
  driverName: true,
  driverPhone: true,
  isActive: true,
} as const;

/** Apagar el enlace de una moto (revocar, desactivar, cambiar conductor). */
const SIN_ENLACE = {
  accessTokenHash: null,
  accessTokenEnc: null,
  accessTokenIssuedAt: null,
} as const;

/** Lo que necesita la pantalla del domiciliario, y nada más. */
const REPARTIDOR_DELIVERY_SELECT = {
  id: true,
  status: true,
  address: true,
  etaMinutes: true,
  deliveredAt: true,
  order: {
    select: {
      code: true,
      items: true,
      total: true,
      customerNote: true,
      customerName: true,
      scheduledFor: true,
      deliveryAddress: true,
      paymentStatus: true,
      customerPaymentMethod: true,
      customerPaymentOther: true,
      customer: { select: { fullName: true, phone: true } },
      location: { select: { name: true, address: true } },
      tenant: {
        select: {
          brandName: true,
          country: true,
          timezone: true,
          currencySymbol: true,
          phone: true,
          whatsappPhone: true,
          whatsappOrdersPhone: true,
        },
      },
    },
  },
} as const;

type AgendadoParaPintar = { iso: string; hora: string; corto: string; esHoy: boolean } | null;

function agendadoParaPintar(
  scheduledFor: Date | null | undefined,
  zona: string | null | undefined,
  ahora: Date,
): AgendadoParaPintar {
  if (!scheduledFor) return null;
  const d = describirAgendado(scheduledFor, zona);
  // En la zona del NEGOCIO, no en la del servidor (UTC) ni en la del celular:
  // «hoy» es el día de quien cocina y entrega.
  const hoy = describirAgendado(ahora, zona).fecha;
  return { iso: scheduledFor.toISOString(), hora: d.hora, corto: d.corto, esHoy: d.fecha === hoy };
}

function serializarParaRepartidor(d: any, ahora: Date) {
  const o = d.order ?? {};
  const t = o.tenant ?? {};
  const items: any[] = Array.isArray(o.items) ? o.items : [];
  const metodo = customerPaymentLabel(o.customerPaymentMethod, o.customerPaymentOther);
  const cobro = cobroEnLaEntrega(o.paymentStatus);
  return {
    id: d.id,
    estado: d.status as DeliveryStatus,
    codigo: o.code ?? null,
    etaMinutes: d.etaMinutes ?? null,
    entregadoEn: d.deliveredAt ?? null,
    negocio: {
      nombre: t.brandName ?? 'Negocio',
      telefono: telefonoParaMarcar(
        t.whatsappOrdersPhone || t.whatsappPhone || t.phone,
        t.country,
      ),
      sede: o.location ? { nombre: o.location.name, direccion: o.location.address || null } : null,
    },
    cliente: {
      nombre: o.customer?.fullName ?? o.customerName ?? 'Cliente',
      telefono: telefonoParaMarcar(o.customer?.phone, t.country),
    },
    direccion: d.address ?? addressToText(o.deliveryAddress),
    articulos: items
      .filter((i) => i && typeof i.name === 'string')
      .map((i) => ({
        cantidad: Number(i.qty) || 1,
        nombre: i.name,
        extras: Array.isArray(i.extras)
          ? i.extras.map((x: any) => x?.name).filter((x: any) => typeof x === 'string')
          : [],
        nota: typeof i.note === 'string' && i.note.trim() ? i.note.trim() : null,
      })),
    total: o.total == null ? null : Number(o.total),
    moneda: t.currencySymbol?.trim() || '$',
    cobro: { ...cobro, metodo: metodo || null },
    agendado: agendadoParaPintar(o.scheduledFor, t.timezone, ahora),
    notas: o.customerNote ?? null,
  };
}

function serializeDelivery(d: any, claimable: boolean) {
  return {
    id: d.id,
    status: d.status,
    courierName: d.courierName,
    courierPhone: d.courierPhone,
    courierPlate: d.courierPlate,
    etaMinutes: d.etaMinutes,
    vehicleId: d.vehicleId ?? null,
    vehicle: d.vehicle
      ? {
          id: d.vehicle.id,
          plate: d.vehicle.plate,
          driverName: d.vehicle.driverName,
          driverPhone: d.vehicle.driverPhone ?? null,
          isActive: d.vehicle.isActive,
        }
      : null,
    address: d.address ?? addressToText(d.order?.deliveryAddress),
    deliveryValue: d.deliveryValue == null ? null : Number(d.deliveryValue),
    assignedAt: d.assignedAt,
    pickedUpAt: d.pickedUpAt,
    onTheWayAt: d.onTheWayAt,
    deliveredAt: d.deliveredAt,
    cancelledAt: d.cancelledAt,
    createdAt: d.createdAt,
    claimable,
    order: d.order
      ? {
          code: d.order.code,
          total: d.order.total == null ? null : Number(d.order.total),
          status: d.order.status,
          createdAt: d.order.createdAt,
          customerName: d.order.customer?.fullName ?? null,
          customerPhone: d.order.customer?.phone ?? null,
          businessName: d.order.tenant?.brandName ?? null,
          businessSlug: d.order.tenant?.slug ?? null,
          // Pedido agendado: la empresa tiene que ver la hora antes de mandar
          // una moto a recoger algo que es para el viernes.
          scheduledFor: d.order.scheduledFor ?? null,
          agendado: agendadoParaPintar(
            d.order.scheduledFor,
            d.order.tenant?.timezone,
            new Date(),
          ),
        }
      : null,
  };
}

function serializeVehicle(v: any) {
  return {
    id: v.id,
    plate: v.plate,
    driverName: v.driverName,
    driverPhone: v.driverPhone ?? null,
    isActive: v.isActive,
    createdAt: v.createdAt,
  };
}

function clampPct(v: number | undefined | null): number {
  const n = Math.round(Number(v ?? 0));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

export interface DeliveryCompanyInput {
  whiteLabelId?: string | null;
  name: string;
  logoUrl?: string;
  whatsapp?: string;
  city?: string;
  responsible?: string;
  brandSharePct?: number;
  email?: string;
  commissionPerDelivery?: number | null;
  isActive?: boolean;
  brandIds?: string[];
  tenantIds?: string[];
}

/** Normaliza el JSON de dirección del pedido a texto plano legible. */
function addressToText(raw: any): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') return raw.trim() || null;
  if (typeof raw === 'object') {
    const parts = [
      raw.direccion || raw.address || raw.street,
      raw.municipio || raw.city,
      raw.departamento || raw.state,
    ].filter((x) => typeof x === 'string' && x.trim());
    return parts.length ? parts.join(', ') : null;
  }
  return null;
}
