import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { NotificationsService } from '../notifications/notifications.service';
import {
  corregirRespuestas,
  normalizarFormulario,
  type DatosDelRegistro,
} from '../passes/formulario-de-registro';
import { mismoNumeroDeCliente } from '../passes/passes.service';
import { telefonoConIndicativo } from '../common/telefono-con-indicativo';
import { QueueService } from '../jobs/queue.service';
import { resumenDelClienteBorrado } from './cliente-borrado';

export type CustomerDto = {
  fullName: string;
  email?: string;
  phone?: string;
  birthday?: string;
  externalId?: string;
  tags?: string[];
  notes?: string;
};

/** La ficha corrige lo que el cliente digitó mal. Null borra el dato. */
export type CorreccionDeCliente = Partial<
  Omit<CustomerDto, 'email' | 'phone' | 'birthday'>
> & {
  email?: string | null;
  phone?: string | null;
  birthday?: string | null;
  extras?: Record<string, unknown>;
};

/** `new Date('2000-02-31')` no falla: da 2 de marzo. Y el cumpleaños dispara
 *  el saludo automático, así que una fecha imposible se rechaza. */
function fechaDeCumpleanos(valor: string): Date {
  const d = new Date(valor);
  if (
    !/^\d{4}-\d{2}-\d{2}/.test(valor) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== valor.slice(0, 10)
  ) {
    throw new BadRequestException('La fecha de cumpleaños no es válida');
  }
  return d;
}

@Injectable()
export class CustomersService {
  private readonly logger = new Logger(CustomersService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private jobs: QueueService,
  ) {}

  /** Push individual a un cliente: manda la notificación SOLO a los pases de
   *  ese cliente (reusa NotificationsService con customerId). Disponible para
   *  OWNER/STAFF desde la ficha del cliente (al lado de WhatsApp). */
  async pushToCustomer(
    user: AuthUser,
    id: string,
    dto: { title?: string; body: string },
    override?: string,
  ) {
    // Verifica que el cliente exista y pertenezca al tenant (aísla por marca).
    await this.get(user, id);
    const title = (dto.title ?? '').trim();
    const body = (dto.body ?? '').trim();
    if (!body) throw new BadRequestException('El mensaje no puede estar vacío');
    return this.notifications.send(
      user,
      { customerId: id, title: title || 'Mensaje', body },
      override,
    );
  }

  private tenantId(user: AuthUser, override?: string) {
    if (user.role === 'SUPER_ADMIN') {
      if (!override) throw new ForbiddenException('tenantId required');
      return override;
    }
    if (!user.tenantId) throw new ForbiddenException();
    return user.tenantId;
  }

  list(
    user: AuthUser,
    search?: string,
    override?: string,
    locationId?: string,
    operatorId?: string,
    sinceISO?: string,
  ) {
    const tid = this.tenantId(user, override);
    // M6 (2026-06-04): filtro por sede del SCAN (no solo por sede del Card)
    // — el dueño quiere ver clientes que físicamente fueron escaneados en
    // una sede X, aunque su Card no esté vinculada a esa sede. Implementado
    // como "tiene al menos un Stamp con esa locationId". Misma lógica para
    // operatorId (usuario scanner).
    const since = sinceISO ? new Date(sinceISO) : undefined;
    const scanWhere: any = {};
    if (locationId) scanWhere.locationId = locationId;
    if (operatorId) scanWhere.operatorId = operatorId;
    if (since && !Number.isNaN(since.getTime())) {
      scanWhere.createdAt = { gte: since };
    }
    const hasScanFilter = Object.keys(scanWhere).length > 0;
    return this.prisma.customer.findMany({
      where: {
        tenantId: tid,
        ...(search
          ? {
              OR: [
                { fullName: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
                { phone: { contains: search } },
              ],
            }
          : {}),
        ...(hasScanFilter
          ? { stamps: { some: scanWhere } }
          : {}),
      },
      include: {
        _count: { select: { passes: true, stamps: true } },
        // Si el pase está instalado o no. Es lo que separa «no tiene tarjeta»
        // de «tiene tarjeta y nunca se la descargó», que hasta ahora era un
        // punto ciego: el panel decía «127 de 128 instalados» y el que
        // faltaba no salía en ninguna lista, porque el filtro «Sin tarjeta»
        // mira si tiene pases, y tenerlo lo tiene. Reportado por Primor
        // Barber. Es además el mismo cliente al que NO le llega el push: sin
        // tarjeta instalada no hay a dónde mandarlo.
        passes: {
          select: { id: true, walletInstalledAt: true, walletPlatform: true },
        },
        // M6: último stamp con operator + location para enriquecer la
        // tabla con "quién/dónde fue el último escaneo".
        //
        // HOTFIX 2026-06-05: si hay filtros activos, el include respeta
        // los mismos para que el "último escaneo" mostrado en la celda
        // coincida con el filtro. Sin esto, el dueño filtraba por
        // operatorId=X y la columna mostraba escaneos hechos por Y (el
        // más reciente absoluto), generando confusión.
        stamps: {
          where: hasScanFilter ? scanWhere : undefined,
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            createdAt: true,
            action: true,
            operatorId: true,
            locationId: true,
            operator: { select: { id: true, fullName: true, email: true } },
            location: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      // El tope estaba en 100 y la pantalla NO pagina, así que un negocio con
      // más de 100 clientes simplemente no veía el resto — y como el orden es
      // por más recientes, lo que desaparecía eran sus clientes MÁS ANTIGUOS,
      // que suelen ser los mejores. Sin aviso de que faltaba nadie.
      //
      // Lo reportó SUGAR & KISS (195 clientes, veía 100). Medido el 2026-08-28:
      // le pasaba a 20 de los 77 negocios con clientes; el mayor tiene 380 y
      // toda la plataforma suma 5.099. Con 2.000 hay margen de sobra.
      //
      // Esto es un parche honesto, no la solución: el día que un negocio pase
      // de 2.000 vuelve el mismo silencio. Lo que toca es paginar la pantalla
      // (el endpoint ya acepta `search` para acotar mientras tanto).
      take: 2000,
    });
  }

  /**
   * Lo que el negocio se lleva al exportar: los clientes de la lista (mismos
   * filtros que la pantalla) y CADA movimiento de sellos de esos clientes, con
   * monto de compra, motivo del regalo, operador y sede.
   *
   * El CSV de antes sacaba solo la ficha: el dueño no podía ver en Excel por
   * qué compra se dio cada sello ni cuáles fueron de cortesía (pedido del
   * 2026-10-22). El armado de las hojas lo hace el frontend, que es quien
   * tiene los textos en el idioma del negocio.
   */
  async datosParaExportar(
    user: AuthUser,
    search?: string,
    override?: string,
    locationId?: string,
    operatorId?: string,
    sinceISO?: string,
  ) {
    const clientes = await this.list(user, search, override, locationId, operatorId, sinceISO);
    const ids = clientes.map((c) => c.id);
    const sellos =
      ids.length === 0
        ? []
        : await this.prisma.stamp.findMany({
            where: { tenantId: this.tenantId(user, override), customerId: { in: ids } },
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              customerId: true,
              createdAt: true,
              action: true,
              amount: true,
              purchaseAmount: true,
              giftReason: true,
              redeemKind: true,
              note: true,
              orderId: true,
              order: { select: { code: true } },
              operator: { select: { fullName: true } },
              location: { select: { name: true } },
              pass: { select: { card: { select: { name: true } } } },
            },
          });
    return { clientes, sellos };
  }

  async get(user: AuthUser, id: string) {
    const c = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        passes: { include: { card: true } },
        // Con quién lo dio, en qué sede y de qué pedido: la ficha pintaba
        // «STAMP +1» y nada más, y un sello de cortesía o de fecha especial
        // no se distinguía de una compra (Javier, 2026-10-22).
        stamps: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          include: {
            operator: { select: { fullName: true } },
            location: { select: { name: true } },
            order: { select: { code: true } },
          },
        },
      },
    });
    if (!c) throw new NotFoundException('Customer');
    if (user.role !== 'SUPER_ADMIN' && c.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    // Enrich con pedidos recientes (los queries por `customerId` ya tienen índice)
    const orders = await this.prisma.order.findMany({
      where: { customerId: id },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        code: true,
        status: true,
        total: true,
        paymentStatus: true,
        fulfillment: true,
        createdAt: true,
      },
    });
    return { ...c, orders };
  }

  /** Historial de reservas del cliente + stats agregadas. Útil en
   *  /app/customers/:id para identificar VIPs (mucho lifetime value) o
   *  problem customers (alto no-show rate). */
  async getReservations(user: AuthUser, id: string) {
    const c = await this.prisma.customer.findUnique({
      where: { id },
      select: { id: true, tenantId: true },
    });
    if (!c) throw new NotFoundException('Customer');
    if (user.role !== 'SUPER_ADMIN' && c.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    const reservations = await this.prisma.reservation.findMany({
      where: { customerId: id },
      orderBy: [{ date: 'desc' }, { time: 'desc' }],
      take: 50,
      select: {
        id: true,
        party: true,
        date: true,
        time: true,
        status: true,
        channel: true,
        notes: true,
        confirmedAt: true,
        seatedAt: true,
        completedAt: true,
        cancelledAt: true,
        zone: { select: { name: true } },
      },
    });
    const total = reservations.length;
    const completed = reservations.filter((r) => ['SEATED', 'COMPLETED'].includes(r.status)).length;
    const noShow = reservations.filter((r) => r.status === 'NO_SHOW').length;
    const cancelled = reservations.filter((r) => r.status === 'CANCELLED').length;
    const pending = reservations.filter((r) => ['PENDING', 'CONFIRMED'].includes(r.status)).length;
    const resolved = total - pending;
    return {
      total,
      stats: {
        completed,
        noShow,
        cancelled,
        pending,
        noShowRate: resolved > 0 ? Math.round((noShow / resolved) * 100) : 0,
        completionRate: resolved > 0 ? Math.round((completed / resolved) * 100) : 0,
        lastVisit: reservations.find((r) => ['SEATED', 'COMPLETED'].includes(r.status))?.date ?? null,
        totalPax: reservations.reduce((s, r) => s + r.party, 0),
      },
      reservations,
    };
  }

  async create(user: AuthUser, dto: CustomerDto, override?: string) {
    const tid = this.tenantId(user, override);
    // Lo mismo que le pide al cliente el formulario de la tarjeta: alta manual y
    // alta pública no pueden tener reglas distintas para los mismos datos. El
    // cumpleaños se exige en la pantalla y no aquí: el onboarding crea un
    // cliente de demostración que no lo tiene, y en Sellea es obligatorio.
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: tid },
      select: { formularioRegistro: true, whiteLabel: { select: { slug: true } } },
    });
    const formulario = normalizarFormulario(negocio?.formularioRegistro, negocio?.whiteLabel?.slug);
    if (formulario.email === 'obligatorio' && !dto.email?.trim()) {
      throw new BadRequestException('El correo electrónico es obligatorio');
    }
    try {
      return await this.prisma.customer.create({
        data: {
          tenantId: tid,
          fullName: dto.fullName,
          email: dto.email,
          phone: dto.phone,
          birthday: dto.birthday ? new Date(dto.birthday) : undefined,
          externalId: dto.externalId,
        },
      });
    } catch (e: any) {
      if (e?.code === 'P2002') {
        // Unique tenantId_phone o tenantId_email — el dueño quiso crear
        // un customer que ya existe. Devolvemos 409 con mensaje claro
        // en vez de 500 con stack.
        const target = (e.meta?.target as string[] | string | undefined) ?? '';
        const field =
          Array.isArray(target) ? target.join(',') : String(target);
        const human = field.includes('email')
          ? 'Ya existe un cliente con este email'
          : field.includes('phone')
          ? 'Ya existe un cliente con este teléfono'
          : 'Ya existe un cliente con estos datos';
        throw new ConflictException(human);
      }
      throw e;
    }
  }

  /** El formulario del negocio de este cliente. Vive aquí y no en
   *  `tenants/me/formulario-registro` para servir también al admin que entra a
   *  la ficha y al rol de pedidos, que aquella ruta no admite. */
  async formulario(user: AuthUser, id: string) {
    const c = await this.prisma.customer.findUnique({
      where: { id },
      select: {
        tenantId: true,
        tenant: { select: { formularioRegistro: true, whiteLabel: { select: { slug: true } } } },
      },
    });
    if (!c) throw new NotFoundException('Customer');
    if (user.role !== 'SUPER_ADMIN' && c.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    return normalizarFormulario(c.tenant.formularioRegistro, c.tenant.whiteLabel?.slug);
  }

  /**
   * El número es con lo que el cliente recupera su tarjeta: se guarda igual que
   * lo guarda el alta y no puede quedar sobre el de otra persona. El índice
   * único solo ve textos idénticos, y «3001112233» y «+573001112233» pasarían
   * por dos personas distintas.
   */
  private async telefonoCorregido(
    actual: { id: string; tenantId: string; phone: string | null },
    tecleado: string | null,
    pais: string,
  ) {
    const phone = telefonoConIndicativo(tecleado, pais);
    if (!phone) return null;
    if (phone.replace(/\D/g, '').length < 8) {
      throw new BadRequestException('Teléfono inválido');
    }
    if (mismoNumeroDeCliente(phone, actual.phone)) return phone;
    const parecidos = await this.prisma.customer.findMany({
      where: {
        tenantId: actual.tenantId,
        id: { not: actual.id },
        phone: { endsWith: phone.replace(/\D/g, '').slice(-8) },
      },
      select: { fullName: true, phone: true },
      take: 20,
    });
    const otro = parecidos.find((c) => mismoNumeroDeCliente(phone, c.phone));
    if (otro) {
      throw new ConflictException(
        `Ese teléfono ya es de ${otro.fullName}. Si son la misma persona, fusiona las dos fichas.`,
      );
    }
    return phone;
  }

  /** El nombre va impreso en el pase: sin esto, el cliente seguía viendo el
   *  nombre mal escrito en su billetera hasta el siguiente sello. Silencioso,
   *  corregir un dato no es una novedad para el cliente. */
  private async refrescarPases(passes: { id: string; status: string }[]) {
    const ids = passes.filter((p) => p.status !== 'REVOKED').map((p) => p.id);
    if (!ids.length) return;
    try {
      // Sin mover esta fecha, Apple responde 304 y deja el pase viejo.
      await this.prisma.pass.updateMany({
        where: { id: { in: ids } },
        data: { lastActivityAt: new Date() },
      });
      for (const passId of ids) {
        await this.jobs.enqueue('wallet.push', {
          passId,
          reason: 'customer_corrected',
          silent: true,
        } as any);
      }
    } catch (e: any) {
      // La corrección ya quedó guardada: una billetera caída no la deshace.
      this.logger.warn(`No se pudo refrescar el pase: ${e?.message ?? e}`);
    }
  }

  async update(user: AuthUser, id: string, dto: CorreccionDeCliente) {
    const actual = await this.get(user, id);
    const data: Prisma.CustomerUncheckedUpdateInput = {};

    if (dto.fullName !== undefined) {
      const nombre = dto.fullName.trim();
      if (!nombre) throw new BadRequestException('El nombre es obligatorio');
      data.fullName = nombre;
    }
    if (dto.externalId !== undefined) data.externalId = dto.externalId;
    if (dto.tags !== undefined) data.tags = dto.tags;
    if (dto.notes !== undefined) data.notes = dto.notes;

    const tocaElFormulario =
      dto.email !== undefined ||
      dto.phone !== undefined ||
      dto.birthday !== undefined ||
      dto.extras !== undefined;
    if (tocaElFormulario) {
      const negocio = await this.prisma.tenant.findUnique({
        where: { id: actual.tenantId },
        select: {
          country: true,
          formularioRegistro: true,
          whiteLabel: { select: { slug: true } },
        },
      });
      const formulario = normalizarFormulario(
        negocio?.formularioRegistro,
        negocio?.whiteLabel?.slug,
      );

      // Lo obligatorio solo impide VACIAR un dato: a un cliente viejo sin
      // correo se le puede seguir corrigiendo el nombre.
      if (dto.email !== undefined) {
        const correo = dto.email?.trim().toLowerCase() || null;
        if (!correo && actual.email && formulario.email === 'obligatorio') {
          throw new BadRequestException('El correo electrónico es obligatorio');
        }
        data.email = correo;
      }
      if (dto.birthday !== undefined) {
        if (!dto.birthday && actual.birthday && formulario.cumpleanos === 'obligatorio') {
          throw new BadRequestException('La fecha de cumpleaños es obligatoria');
        }
        data.birthday = dto.birthday ? fechaDeCumpleanos(dto.birthday) : null;
      }
      if (dto.phone !== undefined) {
        data.phone = await this.telefonoCorregido(actual, dto.phone, negocio?.country ?? 'CO');
      }
      if (dto.extras !== undefined) {
        const previas = (actual.datosDelRegistro ?? {}) as unknown as DatosDelRegistro;
        const corregidas = corregirRespuestas(formulario, previas, dto.extras);
        if ('error' in corregidas) throw new BadRequestException(corregidas.error);
        data.datosDelRegistro = corregidas.datos as unknown as Prisma.InputJsonValue;
      }
    }

    try {
      const guardado = await this.prisma.customer.update({ where: { id }, data });
      if (data.fullName !== undefined && data.fullName !== actual.fullName) {
        await this.refrescarPases(actual.passes);
      }
      return guardado;
    } catch (e: any) {
      if (e?.code === 'P2002') {
        const target = (e.meta?.target as string[] | string | undefined) ?? '';
        const field =
          Array.isArray(target) ? target.join(',') : String(target);
        throw new ConflictException(
          field.includes('email')
            ? 'Otro cliente ya tiene este email'
            : field.includes('phone')
            ? 'Otro cliente ya tiene este teléfono'
            : 'Conflicto con datos existentes',
        );
      }
      throw e;
    }
  }

  /**
   * Borra un cliente y TODO su historial asociado. Operación destructiva e
   * irreversible — confirmar en UI antes de llamar.
   *
   * Schema de relaciones:
   *  - Pass, Stamp, CustomerBadge → onDelete: Cascade (se borran solos)
   *  - Order, Cart, Message → FK sin cascade (Postgres bloquearía el delete)
   *    → los borramos / desvinculamos a mano dentro de la misma transaction.
   *
   * Order tiene OrderEvent con cascade, así que borrar Order limpia sus events.
   */
  async remove(user: AuthUser, id: string) {
    const c = await this.get(user, id);
    await this.prisma.$transaction(async (tx) => {
      // El borrado es definitivo y antes no dejaba rastro: Amor Espresso
      // eliminó a una clienta (2026-12) y nadie pudo decir quién, cuándo ni
      // cuántos sellos tenía para devolvérselos. Se escribe DENTRO de la
      // transacción: si el registro falla, no se borra nada sin constancia.
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          tenantId: c.tenantId,
          action: 'customer.deleted',
          resource: `customer:${id}`,
          metadata: resumenDelClienteBorrado(c, user.impersonatedBy ?? null),
        },
      });
      // Carts y Messages: customerId es nullable → desvincular (preserva
      // estadísticas históricas anonimizadas si las hay).
      await tx.cart.updateMany({
        where: { customerId: id },
        data: { customerId: null },
      });
      await tx.message.updateMany({
        where: { customerId: id },
        data: { customerId: null },
      });
      // Orders: customerId es NOT NULL → hay que borrar los orders (y sus
      // OrderEvents cascadean). El usuario aceptó "Eliminar historial" en
      // el modal de confirmación.
      await tx.order.deleteMany({ where: { customerId: id } });
      // Customer: borra (cascade limpia Pass, Stamp, CustomerBadge).
      await tx.customer.delete({ where: { id } });
    });
    return { ok: true };
  }

  // ============================================================
  //                 DUPLICATE DETECTION + MERGE
  // ============================================================

  private normalizePhone(p?: string | null): string | null {
    if (!p) return null;
    const digits = p.replace(/\D/g, '');
    if (digits.length < 8) return null;
    return digits.slice(-10);
  }

  private normalizeEmail(e?: string | null): string | null {
    if (!e) return null;
    const v = e.trim().toLowerCase();
    return v.length > 3 ? v : null;
  }

  /**
   * Devuelve grupos de clientes que probablemente son la misma persona.
   * Reglas (conservadoras, evita falsos positivos):
   *   - Mismo teléfono normalizado (últimos 10 dígitos) → "phone"
   *   - Mismo email lowercased → "email"
   * Cada grupo trae 2+ customers ordenados por createdAt asc (el más antiguo primero).
   */
  async findDuplicates(user: AuthUser, override?: string) {
    const tid = this.tenantId(user, override);
    const all = await this.prisma.customer.findMany({
      where: { tenantId: tid },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        createdAt: true,
        totalOrdersCount: true,
        totalOrdersAmount: true,
        lastOrderAt: true,
        _count: { select: { passes: true, stamps: true, orders: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    type C = (typeof all)[number];
    const byPhone = new Map<string, C[]>();
    const byEmail = new Map<string, C[]>();

    for (const c of all) {
      const ph = this.normalizePhone(c.phone);
      const em = this.normalizeEmail(c.email);
      if (ph) {
        const arr = byPhone.get(ph) ?? [];
        arr.push(c);
        byPhone.set(ph, arr);
      }
      if (em) {
        const arr = byEmail.get(em) ?? [];
        arr.push(c);
        byEmail.set(em, arr);
      }
    }

    const groups: Array<{
      reason: 'phone' | 'email';
      key: string;
      customers: C[];
    }> = [];
    const seen = new Set<string>();
    const groupKey = (reason: string, ids: string[]) =>
      `${reason}:${[...ids].sort().join(',')}`;

    for (const [key, arr] of byPhone) {
      if (arr.length < 2) continue;
      const k = groupKey('phone', arr.map((c) => c.id));
      if (seen.has(k)) continue;
      seen.add(k);
      groups.push({ reason: 'phone', key, customers: arr });
    }
    for (const [key, arr] of byEmail) {
      if (arr.length < 2) continue;
      const k = groupKey('email', arr.map((c) => c.id));
      if (seen.has(k)) continue;
      seen.add(k);
      groups.push({ reason: 'email', key, customers: arr });
    }

    return {
      total: groups.length,
      groups,
    };
  }

  /**
   * Fusiona N clientes en uno (`keepId`). Reasigna passes/stamps/orders/carts/
   * messages/eventos/redenciones/membresías de club, suma stamps cuando hay
   * pase del mismo card en ambos lados, libera los uniques (email/phone) del
   * que se va antes de borrar, y recalcula los totales del que se conserva.
   */
  async merge(user: AuthUser, keepId: string, mergeIds: string[]) {
    if (!mergeIds?.length) {
      throw new ForbiddenException('mergeIds vacío');
    }
    if (mergeIds.includes(keepId)) {
      throw new ForbiddenException('keepId no puede estar en mergeIds');
    }
    const keeper = await this.get(user, keepId);
    const tid = keeper.tenantId;

    const merging = await this.prisma.customer.findMany({
      where: { id: { in: mergeIds }, tenantId: tid },
    });
    if (merging.length !== mergeIds.length) {
      throw new NotFoundException('Algún cliente no existe en este tenant');
    }

    let result;
    try {
      result = await this.prisma.$transaction(
        async (tx) => {
      let movedOrders = 0;
      let movedStamps = 0;
      let mergedPasses = 0;
      let movedPasses = 0;
      let movedMembresias = 0;
      let mergedMembresias = 0;
      let movedTarjetasAlianza = 0;
      let mergedTarjetasAlianza = 0;

      for (const src of merging) {
        // 1) Pases — manejar conflicto unique (cardId, customerId)
        const srcPasses = await tx.pass.findMany({
          where: { customerId: src.id },
        });
        for (const sp of srcPasses) {
          const dup = await tx.pass.findUnique({
            where: {
              cardId_customerId: { cardId: sp.cardId, customerId: keepId },
            },
            // La tarjeta hace falta para saber si es de club: ahí el contador
            // es un cupo mensual pagado y no se pueden sumar los dos.
            include: { card: { select: { clubPlanId: true, stampsRequired: true } } },
          });
          if (dup) {
            // Sumar stamps y puntos al pass del keeper, mover stamps históricos, borrar el pass src.
            // FIX 2026-07-01: preservamos el qrToken (y los legacy) del pass que
            // se borra dentro de legacyQrTokens del keeper. Así, la tarjeta que
            // el cliente fusionado YA tiene instalada en su billetera sigue
            // escaneando (el scanner resuelve por legacyQrTokens) → el código
            // nunca se "desactualiza" tras una fusión.
            const preservedTokens = Array.from(
              new Set([
                ...dup.legacyQrTokens,
                ...sp.legacyQrTokens,
                sp.qrToken,
              ]),
            ).filter((t) => t && t !== dup.qrToken);
            // Sumar los dos contadores es lo correcto en una tarjeta de
            // sellos —el cliente ganó los de las dos— pero NO en una de club:
            // ahí el contador es un cupo mensual pagado, y el mismo socio
            // duplicado en el mismo plan acababa con 20 de un cupo de 10. Se
            // acota al cupo, que es lo máximo que puede tener.
            const esDeClub = Boolean((dup as any).card?.clubPlanId);
            const sumados = dup.stampsCount + sp.stampsCount;
            const tope = (dup as any).card?.stampsRequired ?? null;
            await tx.pass.update({
              where: { id: dup.id },
              data: {
                stampsCount:
                  esDeClub && tope != null ? Math.min(sumados, tope) : sumados,
                pointsBalance: Number(dup.pointsBalance) + Number(sp.pointsBalance),
                // Se perdían al fusionar: el saldo de cashback es DINERO del
                // cliente, y las visitas y el avance de nivel también son suyos.
                // Solo se sumaban sellos y puntos (auditoría 2026-11-26).
                cashbackBalance: new Prisma.Decimal(dup.cashbackBalance ?? 0).add(sp.cashbackBalance ?? 0),
                visitsCount: (dup.visitsCount ?? 0) + (sp.visitsCount ?? 0),
                tierProgress: new Prisma.Decimal(dup.tierProgress ?? 0).add(sp.tierProgress ?? 0),
                legacyQrTokens: preservedTokens,
              },
            });
            await tx.stamp.updateMany({
              where: { passId: sp.id },
              data: { passId: dup.id, customerId: keepId },
            });
            await tx.pass.delete({ where: { id: sp.id } });
            mergedPasses += 1;
          } else {
            await tx.pass.update({
              where: { id: sp.id },
              data: { customerId: keepId },
            });
            movedPasses += 1;
          }
        }

        // 2) Stamps que NO pasaron por el merge de pases (caso edge: stamp sin pass)
        const remainingStamps = await tx.stamp.updateMany({
          where: { customerId: src.id },
          data: { customerId: keepId },
        });
        movedStamps += remainingStamps.count;

        // 3) Orders + carts + messages + redenciones + eventos
        const ord = await tx.order.updateMany({
          where: { customerId: src.id },
          data: { customerId: keepId },
        });
        movedOrders += ord.count;
        await tx.cart.updateMany({
          where: { customerId: src.id },
          data: { customerId: keepId },
        });
        await tx.message.updateMany({
          where: { customerId: src.id },
          data: { customerId: keepId },
        });
        // Reservas + asistentes a eventos + notificaciones: hoy su FK es
        // onDelete: SetNull, así que al borrar el src quedaban HUÉRFANOS (y una
        // notificación individual con customerId=null se convierte en BROADCAST
        // → el saludo de cumpleaños del cliente fusionado se mostraría a todos).
        // Los reasignamos al keeper para no perder historial ni filtrar mensajes.
        await tx.reservation.updateMany({
          where: { customerId: src.id },
          data: { customerId: keepId },
        });
        await tx.eventAttendee.updateMany({
          where: { customerId: src.id },
          data: { customerId: keepId },
        });
        await tx.notification.updateMany({
          where: { customerId: src.id },
          data: { customerId: keepId },
        });
        // PromotionRedemption + Event tienen customerId como columna pero sin
        // relación Prisma — actualizamos por SQL directo.
        await tx.$executeRawUnsafe(
          `UPDATE "PromotionRedemption" SET "customerId" = $1 WHERE "customerId" = $2`,
          keepId,
          src.id,
        );
        await tx.$executeRawUnsafe(
          `UPDATE "Event" SET "customerId" = $1 WHERE "customerId" = $2`,
          keepId,
          src.id,
        );

        // 3b) Membresías de club — su FK a Customer es onDelete: Cascade: si
        // no se mueven, borrar el src se lleva la membresía con su saldo y
        // todos sus ClubConsumo. Es pérdida de datos silenciosa (el cliente
        // pagó ese saldo). Van DESPUÉS del paso 1 a propósito: la fusión de
        // pases ya resolvió qué pase de billetera sobrevive.
        const srcMembresias = await tx.clubMembresia.findMany({
          where: { customerId: src.id },
          // El saldo vivo NO está en la membresía: vive en `Pass.stampsCount`,
          // el mismo contador que usan todas las tarjetas. Hay que traerlo
          // para poder decidir cuál sobrevive.
          include: { pass: { select: { stampsCount: true } } },
        });
        const saldoDe = (x: { pass?: { stampsCount: number } | null }) =>
          x.pass?.stampsCount ?? 0;
        for (const sm of srcMembresias) {
          const dupM = await tx.clubMembresia.findUnique({
            where: {
              planId_customerId: { planId: sm.planId, customerId: keepId },
            },
            include: { pass: { select: { stampsCount: true } } },
          });
          if (!dupM) {
            await tx.clubMembresia.update({
              where: { id: sm.id },
              data: { customerId: keepId },
            });
            movedMembresias += 1;
            continue;
          }
          // Colisión con @@unique([planId, customerId]): los dos clientes
          // tienen membresía del MISMO plan, mover a ciegas revienta el
          // índice. Sobrevive la de MAYOR SALDO (empate → la más antigua).
          //
          // Por qué el saldo manda: es lo único que no se puede reconstruir —
          // borrar la de más saldo le quita al cliente beneficios que ya pagó,
          // y el negocio no puede devolvérselos sin regalarle cupo del
          // período. El histórico no se pierde con ninguna elección: los
          // consumos de la perdedora se mueven a la superviviente antes de
          // borrarla. El empate lo gana la más antigua porque su createdAt es
          // el alta real del socio (manda en el prorrateo del primer período).
          const srcGana =
            saldoDe(sm) > saldoDe(dupM) ||
            (saldoDe(sm) === saldoDe(dupM) && sm.createdAt < dupM.createdAt);
          const ganadora = srcGana ? sm : dupM;
          const perdedora = srcGana ? dupM : sm;
          await tx.clubConsumo.updateMany({
            where: { membresiaId: perdedora.id },
            data: { membresiaId: ganadora.id },
          });
          // Si la ganadora quedó sin pase (el suyo se borró en la fusión de
          // pases del paso 1 → SetNull), hereda el de la perdedora para que
          // el push de billetera siga llegando. Borrar la perdedora ANTES
          // libera tanto el unique (planId, customerId) como el de passId.
          const passIdFinal = ganadora.passId ?? perdedora.passId;
          await tx.clubMembresia.delete({ where: { id: perdedora.id } });
          await tx.clubMembresia.update({
            where: { id: ganadora.id },
            data: { customerId: keepId, passId: passIdFinal },
          });
          mergedMembresias += 1;
        }

        // 3c) Tarjetas de ALIANZA — mismo problema que las membresías de club:
        // su FK a Customer es onDelete: Cascade, así que borrar el src se
        // llevaría la tarjeta del empleado y TODO su historial de canjes. El
        // negocio no puede reconstruirlo, y el aliado lo tiene en su informe.
        const srcTarjetas = await tx.convenioTarjeta.findMany({
          where: { customerId: src.id },
        });
        for (const st of srcTarjetas) {
          const dupT = await tx.convenioTarjeta.findUnique({
            where: {
              convenioId_customerId: { convenioId: st.convenioId, customerId: keepId },
            },
          });
          if (!dupT) {
            await tx.convenioTarjeta.update({
              where: { id: st.id },
              data: { customerId: keepId },
            });
            movedTarjetasAlianza += 1;
            continue;
          }
          // Colisión con @@unique([convenioId, customerId]): la misma persona
          // activó el convenio dos veces con contactos distintos.
          //
          // Gana la BLOQUEADA sobre la activa. Es la única regla segura: si el
          // negocio bloqueó a alguien, una fusión de clientes no puede
          // devolverle el beneficio por la puerta de atrás. A igualdad de
          // estado gana la más antigua, que es la activación real (su `origen`
          // dice por qué canal del aliado entró).
          const srcGana =
            (st.status === 'BLOCKED' && dupT.status !== 'BLOCKED') ||
            (st.status === dupT.status && st.createdAt < dupT.createdAt);
          const ganadora = srcGana ? st : dupT;
          const perdedora = srcGana ? dupT : st;
          await tx.convenioCanje.updateMany({
            where: { tarjetaId: perdedora.id },
            data: { tarjetaId: ganadora.id },
          });
          // Igual que en club: si la ganadora se quedó sin pase en la fusión
          // del paso 1, hereda el de la perdedora para que el push siga
          // llegando. Borrar la perdedora antes libera los dos uniques.
          const passIdFinal = ganadora.passId ?? perdedora.passId;
          const documentoFinal = ganadora.documento ?? perdedora.documento;
          await tx.convenioTarjeta.delete({ where: { id: perdedora.id } });
          await tx.convenioTarjeta.update({
            where: { id: ganadora.id },
            data: {
              customerId: keepId,
              passId: passIdFinal,
              documento: documentoFinal,
            },
          });
          mergedTarjetasAlianza += 1;
        }

        // 4) Limpiar contacto del src para liberar uniques antes del delete
        // (delete cascadea solo donde el FK tiene onDelete: Cascade —
        //  passes/stamps/membresías de club/tarjetas de alianza — pero ya los
        //  movimos, así que el delete debe ser limpio)
        await tx.customer.update({
          where: { id: src.id },
          data: { email: null, phone: null },
        });
        await tx.customer.delete({ where: { id: src.id } });
      }

      // 5) Mergear metadata en el keeper: tags (union), notes (concat),
      //    completar email/phone/birthday si están vacíos en keeper
      const allTags = new Set<string>(keeper.tags ?? []);
      const noteParts: string[] = [];
      if (keeper.notes) noteParts.push(keeper.notes);
      let fillEmail: string | undefined;
      let fillPhone: string | undefined;
      let fillBirthday: Date | undefined;

      for (const src of merging) {
        for (const t of src.tags ?? []) allTags.add(t);
        if (src.notes) {
          noteParts.push(`— Fusionado de ${src.fullName}: ${src.notes}`);
        }
        if (!keeper.email && !fillEmail && src.email) fillEmail = src.email;
        if (!keeper.phone && !fillPhone && src.phone) fillPhone = src.phone;
        if (!keeper.birthday && !fillBirthday && src.birthday) {
          fillBirthday = src.birthday;
        }
      }

      // 6) Recalcular totales reales del keeper desde sus orders.
      // El conteo/fechas miran todo el historial, pero la PLATA solo suma
      // pedidos que llegaron a CONFIRMED+ (regla 2026-08-20): un pedido
      // pendiente o cancelado no es gasto real del cliente.
      const ordersAgg = await tx.order.aggregate({
        where: { customerId: keepId },
        _count: { _all: true },
        _min: { createdAt: true },
        _max: { createdAt: true },
      });
      const spentAgg = await tx.order.aggregate({
        where: {
          customerId: keepId,
          status: { in: ['CONFIRMED', 'READY', 'DELIVERED'] },
        },
        _sum: { total: true },
      });

      const updated = await tx.customer.update({
        where: { id: keepId },
        data: {
          email: fillEmail ?? keeper.email,
          phone: fillPhone ?? keeper.phone,
          birthday: fillBirthday ?? keeper.birthday ?? undefined,
          tags: Array.from(allTags),
          notes: noteParts.length ? noteParts.join('\n\n') : keeper.notes,
          totalOrdersCount: ordersAgg._count._all,
          totalOrdersAmount: spentAgg._sum.total ?? 0,
          firstOrderAt: ordersAgg._min.createdAt ?? keeper.firstOrderAt ?? null,
          lastOrderAt: ordersAgg._max.createdAt ?? keeper.lastOrderAt ?? null,
        },
      });

      return {
        ok: true,
        keepId,
        mergedCount: merging.length,
        movedOrders,
        movedStamps,
        movedPasses,
        mergedPasses,
        movedMembresias,
        mergedMembresias,
        movedTarjetasAlianza,
        mergedTarjetasAlianza,
        keeper: updated,
      };
        },
        // La transacción encadena muchas queries (loop de pases + updateMany +
        // SQL crudo + aggregate) y cada una pasa por el middleware de tenant;
        // con clientes de mucho historial superaba el default de 5s de Prisma y
        // se cancelaba (P2028) → "da error y no lo hace". Subimos el margen.
        { maxWait: 15000, timeout: 60000 },
      );
    } catch (e: any) {
      // La transacción es atómica: si algo falla NO se modificó ningún dato.
      // Re-lanzamos nuestras validaciones tal cual; para errores de Prisma
      // exponemos el código (P2002/P2003/P2022/P2028…) para diagnóstico rápido.
      if (
        e instanceof ForbiddenException ||
        e instanceof NotFoundException ||
        e instanceof BadRequestException
      ) {
        throw e;
      }
      const code = e?.code ? ` [${e.code}]` : '';
      throw new BadRequestException(
        `No se pudieron fusionar los clientes${code}: ${
          e?.message ?? 'error desconocido'
        }. No se modificó ningún dato (la operación es atómica).`,
      );
    }

    return result;
  }

  /**
   * Importa clientes desde un array (parseado del CSV en frontend).
   * - Si el cliente ya existe (mismo phone o email en el tenant) lo actualiza.
   * - Devuelve totales para mostrar al usuario.
   */
  async bulkImport(
    user: AuthUser,
    rows: Array<{
      fullName: string;
      email?: string;
      phone?: string;
      birthday?: string;
      tags?: string;
    }>,
    override?: string,
  ) {
    const tid = this.tenantId(user, override);
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        if (!row.fullName?.trim()) {
          skipped += 1;
          continue;
        }
        const phone = row.phone?.trim() || undefined;
        const email = row.email?.trim().toLowerCase() || undefined;

        let existing: { id: string } | null = null;
        if (phone) {
          existing = await this.prisma.customer.findUnique({
            where: { tenantId_phone: { tenantId: tid, phone } },
            select: { id: true },
          });
        }
        if (!existing && email) {
          existing = await this.prisma.customer.findUnique({
            where: { tenantId_email: { tenantId: tid, email } },
            select: { id: true },
          });
        }

        const data = {
          fullName: row.fullName.trim(),
          email,
          phone,
          birthday: row.birthday ? new Date(row.birthday) : undefined,
          tags: row.tags
            ? row.tags
                .split(',')
                .map((t) => t.trim())
                .filter(Boolean)
            : undefined,
        };

        if (existing) {
          await this.prisma.customer.update({
            where: { id: existing.id },
            data,
          });
          updated += 1;
        } else {
          await this.prisma.customer.create({
            data: { tenantId: tid, ...data },
          });
          created += 1;
        }
      } catch (e: any) {
        errors.push(`Fila ${i + 1}: ${e.message ?? 'error'}`);
      }
    }

    return {
      total: rows.length,
      created,
      updated,
      skipped,
      errors: errors.slice(0, 10),
    };
  }
}
