import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { GrowBusinessService } from '../integrations/grow-business.service';
import { NotificationsService } from '../notifications/notifications.service';
import { WalletService } from '../wallet/wallet.service';
import { GoogleWalletService } from '../wallet/google-wallet.service';
import { AutomationsService } from '../automations/automations.service';
import { genQrToken } from '../passes/passes.service';
import { cambiosDesdeElCatalogo, centavosDelCatalogo } from './servicio-del-catalogo';
import { sellosDeBienvenida } from '../passes/sellos-de-bienvenida';
import {
  nuevaLlaveDePase,
  nuevaSerieDeTarjeta,
  nuevoCodigoDeCita,
} from '../wallet/pase-en-espera';
import {
  brandGrowCreds,
  BRAND_GROW_SELECT,
} from '../integrations/brand-sms-creds.util';
import { randomBytes } from 'crypto';
import { horasDeInicio } from './horas-de-inicio';
import { horarioQueAplica } from './horario-del-profesional';
import { esBarberia, textoAvisoDeCita, type GeneroProfesional } from './aviso-de-cita-al-negocio';

const APPT_STATUSES = [
  'pending',
  'confirmed',
  'completed',
  'cancelled',
  'no_show',
] as const;
type ApptStatus = (typeof APPT_STATUSES)[number];

// ─── Helpers de timezone (mismo algoritmo DST-safe que reservations.service) ───

/** (fecha YYYY-MM-DD, minutos desde medianoche) en la TZ del tenant → UTC. */
function localMinutesToUtc(
  dateStr: string,
  minutes: number,
  timezone: string,
): Date {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const h = Math.floor(minutes / 60);
  const mi = minutes % 60;
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, 0);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(asUtc));
  const get = (t: string) =>
    Number(parts.find((p) => p.type === t)?.value ?? 0);
  let tzH = get('hour');
  if (tzH === 24) tzH = 0;
  const projected = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    tzH,
    get('minute'),
    get('second'),
  );
  const offset = projected - asUtc;
  return new Date(asUtc - offset);
}

/** weekday (0=domingo … 6=sábado) de una fecha YYYY-MM-DD en la TZ del tenant. */
function weekdayInTz(dateStr: string, timezone: string): number {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const noon = new Date(Date.UTC(y, mo - 1, d, 12, 0, 0));
  const wd = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
  }).format(noon);
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[wd] ?? 0;
}

/** 'YYYY-MM-DD' de un instante UTC en la timezone del tenant. */
function dateStrInTz(d: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function isValidDateStr(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

@Injectable()
export class ServiceReservationsService {
  private logger = new Logger(ServiceReservationsService.name);
  constructor(
    private prisma: PrismaService,
    private growBusiness: GrowBusinessService,
    private notifications: NotificationsService,
    private wallet: WalletService,
    private googleWallet: GoogleWalletService,
    private automations: AutomationsService,
  ) {}

  private tid(user: AuthUser, override?: string): string {
    if (user.role === 'SUPER_ADMIN' || user.role === 'PLATFORM_OWNER') {
      if (!override) throw new ForbiddenException('tenantId requerido');
      return override;
    }
    if (!user.tenantId) throw new ForbiddenException();
    return user.tenantId;
  }

  // ───────────────── Config del panel ─────────────────

  async getConfig(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    await this.refrescarDesdeElCatalogo(tid);
    const [tenant, services, availability, providers] = await Promise.all([
      this.prisma.tenant.findUnique({
        where: { id: tid },
        select: { serviceReservationsEnabled: true, timezone: true, slug: true },
      }),
      this.prisma.service.findMany({
        where: { tenantId: tid },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      this.prisma.serviceAvailability.findMany({
        where: { tenantId: tid },
        orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }],
      }),
      this.prisma.serviceProvider.findMany({
        where: { tenantId: tid },
        orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
    ]);
    return {
      enabled: tenant?.serviceReservationsEnabled ?? false,
      timezone: tenant?.timezone ?? 'America/Bogota',
      slug: tenant?.slug ?? null,
      services,
      availability,
      providers,
    };
  }

  // ───────────────── Profesionales (Fase 5) ─────────────────

  private async hasActiveProviders(tenantId: string): Promise<boolean> {
    const n = await this.prisma.serviceProvider.count({
      where: { tenantId, isActive: true },
    });
    return n > 0;
  }

  /** El cliente que agenda queda en la lista de Clientes del negocio: match por
   *  teléfono (exacto o últimos 10 dígitos) o crea uno nuevo. NO emite pase ni
   *  suma sello (respeta PDF734). Devuelve el id o null si no se pudo. */
  private async matchOrCreateCustomer(
    tenantId: string,
    fullName: string,
    phone: string,
    email?: string | null,
  ): Promise<string | null> {
    const phoneNorm = (phone || '').replace(/\s/g, '').trim();
    if (phoneNorm.length < 6) return null;
    const emailNorm = (email || '').trim().toLowerCase() || null;
    const last10 = phoneNorm.replace(/\D/g, '').slice(-10);
    let c = await this.prisma.customer
      .findUnique({ where: { tenantId_phone: { tenantId, phone: phoneNorm } } })
      .catch(() => null);
    if (!c && last10.length >= 8) {
      c = await this.prisma.customer
        .findFirst({ where: { tenantId, phone: { endsWith: last10 } } })
        .catch(() => null);
    }
    if (c) {
      // Completa el correo si el cliente no lo tenía y ahora lo dejó. No pisa
      // uno existente (puede venir de un registro previo).
      if (emailNorm && !c.email) {
        await this.prisma.customer
          .update({ where: { id: c.id }, data: { email: emailNorm } })
          .catch(() => null);
      }
      return c.id;
    }
    try {
      const created = await this.prisma.customer.create({
        data: {
          tenantId,
          fullName: fullName || 'Cliente',
          phone: phoneNorm,
          ...(emailNorm ? { email: emailNorm } : {}),
        },
      });
      return created.id;
    } catch (e: any) {
      if (e?.code === 'P2002') {
        // Choque por teléfono o por correo (ambos únicos por negocio): recupera
        // el cliente que ya existe, por teléfono y luego por correo.
        const porTel = await this.prisma.customer
          .findUnique({ where: { tenantId_phone: { tenantId, phone: phoneNorm } } })
          .catch(() => null);
        if (porTel) return porTel.id;
        if (emailNorm) {
          const porCorreo = await this.prisma.customer
            .findUnique({
              where: { tenantId_email: { tenantId, email: emailNorm } },
            })
            .catch(() => null);
          return porCorreo?.id ?? null;
        }
        return null;
      }
      return null;
    }
  }

  async listProviders(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    return this.prisma.serviceProvider.findMany({
      where: { tenantId: tid },
      orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async createProvider(user: AuthUser, name: string, override?: string) {
    const tid = this.tid(user, override);
    const clean = (name ?? '').trim();
    if (!clean) throw new BadRequestException('El nombre es obligatorio.');
    return this.prisma.serviceProvider.create({
      data: { tenantId: tid, name: clean },
    });
  }

  async updateProvider(
    user: AuthUser,
    id: string,
    dto: {
      name?: string;
      isActive?: boolean;
      sortOrder?: number;
      serviceIds?: string[];
      genero?: string;
    },
  ) {
    const tid = this.tid(user);
    const owned = await this.prisma.serviceProvider.findFirst({
      where: { id, tenantId: tid },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Profesional no encontrado.');
    return this.prisma.serviceProvider.update({
      where: { id },
      data: {
        name: dto.name === undefined ? undefined : dto.name.trim(),
        isActive: dto.isActive === undefined ? undefined : dto.isActive,
        sortOrder: dto.sortOrder === undefined ? undefined : dto.sortOrder,
        serviceIds:
          dto.serviceIds === undefined
            ? undefined
            : dto.serviceIds.filter((x) => typeof x === 'string'),
        genero:
          dto.genero === undefined
            ? undefined
            : dto.genero === 'hombre' || dto.genero === 'mujer'
              ? dto.genero
              : null,
      },
    });
  }

  async removeProvider(user: AuthUser, id: string) {
    const tid = this.tid(user);
    const owned = await this.prisma.serviceProvider.findFirst({
      where: { id, tenantId: tid },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Profesional no encontrado.');
    // Borra el profesional y su disponibilidad. Las citas conservan providerId
    // (histórico) — quedan sin profesional "vivo" pero visibles en la agenda.
    await this.prisma.$transaction([
      this.prisma.serviceAvailability.deleteMany({
        where: { tenantId: tid, providerId: id },
      }),
      this.prisma.serviceProvider.delete({ where: { id } }),
    ]);
    return { ok: true };
  }

  // ───────────────── Servicios (CRUD) ─────────────────

  async listServices(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    await this.refrescarDesdeElCatalogo(tid);
    return this.prisma.service.findMany({
      where: { tenantId: tid },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /**
   * Pone los servicios enlazados al día con su producto del catálogo (nombre,
   * descripción, precio). Ver servicio-del-catalogo.ts. Best-effort: si falla,
   * se sigue mostrando lo último guardado.
   */
  private async refrescarDesdeElCatalogo(tenantId: string): Promise<void> {
    try {
      const enlazados = await this.prisma.service.findMany({
        where: { tenantId, productId: { not: null } },
        select: { id: true, productId: true, name: true, description: true, priceCents: true, isActive: true },
      });
      if (enlazados.length === 0) return;
      const productos = await this.prisma.product.findMany({
        where: { tenantId, id: { in: enlazados.map((s) => s.productId!) } },
        select: { id: true, name: true, description: true, basePrice: true },
      });
      const porId = new Map(productos.map((p) => [p.id, p]));
      for (const s of enlazados) {
        const cambios = cambiosDesdeElCatalogo(s, porId.get(s.productId!) ?? null);
        if (cambios) await this.prisma.service.update({ where: { id: s.id }, data: cambios });
      }
    } catch (e) {
      this.logger.warn(`refrescarDesdeElCatalogo tenant=${tenantId}: ${(e as Error).message}`);
    }
  }

  /** Productos del catálogo para elegir cuáles se pueden agendar. */
  async catalogoParaCitas(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    const [productos, enlazados] = await Promise.all([
      this.prisma.product.findMany({
        where: { tenantId: tid },
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          basePrice: true,
          isAvailable: true,
          category: { select: { name: true } },
        },
      }),
      this.prisma.service.findMany({
        where: { tenantId: tid, productId: { not: null } },
        select: { id: true, productId: true },
      }),
    ]);
    const servicioDe = new Map(enlazados.map((s) => [s.productId!, s.id]));
    return productos.map((p) => ({
      id: p.id,
      name: p.name,
      priceCents: centavosDelCatalogo(p.basePrice),
      isAvailable: p.isAvailable,
      category: p.category?.name ?? null,
      serviceId: servicioDe.get(p.id) ?? null,
    }));
  }

  /** Crea servicios de citas a partir de productos del catálogo. */
  async crearDesdeElCatalogo(
    user: AuthUser,
    dto: { productIds: string[]; durationMin: number },
    override?: string,
  ) {
    const tid = this.tid(user, override);
    const durationMin = Math.round(Number(dto.durationMin) || 0);
    if (durationMin < 5 || durationMin > 720) {
      throw new BadRequestException('La duración debe estar entre 5 y 720 min.');
    }
    const ids = [...new Set(dto.productIds ?? [])];
    if (ids.length === 0) throw new BadRequestException('Elige al menos un servicio del catálogo.');
    // Solo productos de ESTE negocio y que todavía no estén en citas.
    const [productos, yaEnlazados, ultimo] = await Promise.all([
      this.prisma.product.findMany({
        where: { tenantId: tid, id: { in: ids } },
        select: { id: true, name: true, description: true, basePrice: true },
      }),
      this.prisma.service.findMany({
        where: { tenantId: tid, productId: { in: ids } },
        select: { productId: true },
      }),
      this.prisma.service.findFirst({
        where: { tenantId: tid },
        orderBy: { sortOrder: 'desc' },
        select: { sortOrder: true },
      }),
    ]);
    const yaEstan = new Set(yaEnlazados.map((s) => s.productId));
    let orden = (ultimo?.sortOrder ?? -1) + 1;
    const creados = [];
    for (const p of productos) {
      if (yaEstan.has(p.id)) continue;
      creados.push(
        await this.prisma.service.create({
          data: {
            tenantId: tid,
            productId: p.id,
            name: p.name.trim(),
            description: p.description?.trim() || null,
            durationMin,
            priceCents: centavosDelCatalogo(p.basePrice),
            sortOrder: orden++,
          },
        }),
      );
    }
    return { creados: creados.length, servicios: creados };
  }

  async createService(
    user: AuthUser,
    dto: {
      name: string;
      description?: string;
      durationMin: number;
      priceCents?: number | null;
    },
    override?: string,
  ) {
    const tid = this.tid(user, override);
    const name = (dto.name ?? '').trim();
    if (!name) throw new BadRequestException('El nombre es obligatorio.');
    const durationMin = Math.round(Number(dto.durationMin) || 0);
    if (durationMin < 5 || durationMin > 720) {
      throw new BadRequestException('La duración debe estar entre 5 y 720 min.');
    }
    return this.prisma.service.create({
      data: {
        tenantId: tid,
        name,
        description: dto.description?.trim() || null,
        durationMin,
        priceCents: dto.priceCents == null ? null : Math.round(dto.priceCents),
      },
    });
  }

  async updateService(
    user: AuthUser,
    id: string,
    dto: {
      name?: string;
      description?: string;
      durationMin?: number;
      priceCents?: number | null;
      isActive?: boolean;
      sortOrder?: number;
    },
  ) {
    const tid = this.tid(user);
    const owned = await this.prisma.service.findFirst({
      where: { id, tenantId: tid },
      select: { id: true, productId: true },
    });
    if (!owned) throw new NotFoundException('Servicio no encontrado.');
    // Si sale del catálogo, nombre, descripción y precio se editan allá: aquí
    // se ignorarían en la próxima lectura, así que ni se guardan.
    if (owned.productId) {
      dto = { ...dto, name: undefined, description: undefined, priceCents: undefined };
    }
    return this.prisma.service.update({
      where: { id },
      data: {
        name: dto.name === undefined ? undefined : dto.name.trim(),
        description:
          dto.description === undefined ? undefined : dto.description.trim() || null,
        durationMin:
          dto.durationMin === undefined
            ? undefined
            : Math.max(5, Math.min(720, Math.round(dto.durationMin))),
        priceCents:
          dto.priceCents === undefined
            ? undefined
            : dto.priceCents == null
              ? null
              : Math.round(dto.priceCents),
        isActive: dto.isActive === undefined ? undefined : dto.isActive,
        sortOrder: dto.sortOrder === undefined ? undefined : dto.sortOrder,
      },
    });
  }

  async removeService(user: AuthUser, id: string) {
    const tid = this.tid(user);
    const owned = await this.prisma.service.findFirst({
      where: { id, tenantId: tid },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Servicio no encontrado.');
    await this.prisma.service.delete({ where: { id } });
    return { ok: true };
  }

  // ───────────────── Disponibilidad semanal ─────────────────

  /** Reemplaza el horario semanal del negocio (providerId null) o de UN
   *  profesional (Fase 5) por el set enviado. */
  async setAvailability(
    user: AuthUser,
    rows: { weekday: number; startMin: number; endMin: number }[],
    providerId?: string | null,
    override?: string,
  ) {
    const tid = this.tid(user, override);
    const pid = providerId || null;
    if (pid) {
      const owned = await this.prisma.serviceProvider.findFirst({
        where: { id: pid, tenantId: tid },
        select: { id: true },
      });
      if (!owned) throw new BadRequestException('Profesional no válido.');
    }
    const clean = (rows ?? [])
      .filter(
        (r) =>
          Number.isInteger(r.weekday) &&
          r.weekday >= 0 &&
          r.weekday <= 6 &&
          Number.isFinite(r.startMin) &&
          Number.isFinite(r.endMin) &&
          r.startMin >= 0 &&
          r.endMin <= 24 * 60 &&
          r.endMin > r.startMin,
      )
      .map((r) => ({
        tenantId: tid,
        providerId: pid,
        weekday: r.weekday,
        startMin: Math.round(r.startMin),
        endMin: Math.round(r.endMin),
      }));
    await this.prisma.$transaction([
      this.prisma.serviceAvailability.deleteMany({
        where: { tenantId: tid, providerId: pid },
      }),
      ...(clean.length
        ? [this.prisma.serviceAvailability.createMany({ data: clean })]
        : []),
    ]);
    return this.prisma.serviceAvailability.findMany({
      where: { tenantId: tid, providerId: pid },
      orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }],
    });
  }

  // ───────────────── Excepciones (días puntuales) ─────────────────

  async listExceptions(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    return this.prisma.serviceException.findMany({
      where: { tenantId: tid },
      orderBy: { date: 'asc' },
    });
  }

  async upsertException(
    user: AuthUser,
    dto: { date: string; closed: boolean; startMin?: number; endMin?: number },
    override?: string,
  ) {
    const tid = this.tid(user, override);
    if (!isValidDateStr(dto.date))
      throw new BadRequestException('Fecha inválida (YYYY-MM-DD).');
    const date = new Date(`${dto.date}T00:00:00.000Z`);
    const data = {
      closed: !!dto.closed,
      startMin: dto.closed ? null : (dto.startMin ?? null),
      endMin: dto.closed ? null : (dto.endMin ?? null),
    };
    const existing = await this.prisma.serviceException.findFirst({
      where: { tenantId: tid, date },
      select: { id: true },
    });
    if (existing) {
      return this.prisma.serviceException.update({
        where: { id: existing.id },
        data,
      });
    }
    return this.prisma.serviceException.create({
      data: { tenantId: tid, date, ...data },
    });
  }

  async removeException(user: AuthUser, id: string) {
    const tid = this.tid(user);
    const owned = await this.prisma.serviceException.findFirst({
      where: { id, tenantId: tid },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Excepción no encontrada.');
    await this.prisma.serviceException.delete({ where: { id } });
    return { ok: true };
  }

  // ───────────────── Motor de slots ─────────────────

  /** Slots para el panel (resuelve el tenant del usuario). */
  async slotsForUser(
    user: AuthUser,
    serviceId: string,
    dateStr: string,
    providerId?: string,
    override?: string,
  ) {
    const tid = this.tid(user, override);
    return this.getAvailableSlots(tid, serviceId, dateStr, providerId || null);
  }

  /** Slots disponibles para un servicio en una fecha (TZ del tenant). Si hay
   *  profesional, usa SU disponibilidad y agenda; si no, la del negocio. */
  async getAvailableSlots(
    tenantId: string,
    serviceId: string,
    dateStr: string,
    providerId?: string | null,
  ) {
    if (!isValidDateStr(dateStr))
      throw new BadRequestException('Fecha inválida (YYYY-MM-DD).');
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const tz = tenant?.timezone || 'America/Bogota';
    const service = await this.prisma.service.findFirst({
      where: { id: serviceId, tenantId, isActive: true },
      select: { durationMin: true },
    });
    if (!service) return { slots: [] as { startAt: string; label: string }[] };

    // Si el negocio tiene profesionales activos, hay que elegir uno: sin
    // providerId no hay slots reservables (evita mostrar/permitir slots de
    // "nivel negocio" que luego el book rechazaría). Alinea slots ↔ reserva.
    if (!providerId && (await this.hasActiveProviders(tenantId))) {
      return { slots: [] };
    }

    const date = new Date(`${dateStr}T00:00:00.000Z`);
    const exc = await this.prisma.serviceException.findFirst({
      where: { tenantId, date },
    });
    let windows: { startMin: number; endMin: number }[];
    if (exc) {
      windows =
        exc.closed || exc.startMin == null || exc.endMin == null
          ? []
          : [{ startMin: exc.startMin, endMin: exc.endMin }];
    } else {
      const weekday = weekdayInTz(dateStr, tz);
      // Profesional sin horario especial → usa el general del negocio.
      const propias = providerId
        ? await this.prisma.serviceAvailability.count({ where: { tenantId, providerId } })
        : 0;
      const av = await this.prisma.serviceAvailability.findMany({
        where: { tenantId, weekday, providerId: horarioQueAplica(providerId, propias) },
      });
      windows = av.map((a) => ({ startMin: a.startMin, endMin: a.endMin }));
    }
    if (windows.length === 0) return { slots: [] };

    const dayStart = localMinutesToUtc(dateStr, 0, tz);
    const dayEnd = localMinutesToUtc(dateStr, 24 * 60, tz);
    const appts = await this.prisma.appointment.findMany({
      where: {
        tenantId,
        status: { notIn: ['cancelled', 'no_show'] },
        startAt: { gte: dayStart, lt: dayEnd },
        // Con profesional: solo bloquea SU agenda. Sin profesional: toda la
        // agenda del negocio (un solo recurso).
        ...(providerId ? { providerId } : {}),
      },
      select: { startAt: true, endAt: true },
    });

    // Las horas se encadenan con la duración del servicio y se reanudan al
    // terminar cada cita tomada (ver horas-de-inicio.ts). Antes era una
    // rejilla fija de 15 min para cualquier servicio.
    const inicios = horasDeInicio({
      franjas: windows.map((w) => ({
        inicio: localMinutesToUtc(dateStr, w.startMin, tz).getTime(),
        fin: localMinutesToUtc(dateStr, w.endMin, tz).getTime(),
      })),
      duracionMin: service.durationMin,
      ocupadas: appts.map((a) => ({
        inicio: a.startAt.getTime(),
        fin: a.endAt.getTime(),
      })),
      ahora: Date.now(),
    });
    const etiqueta = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const slots = inicios.map((ms) => ({
      startAt: new Date(ms).toISOString(),
      label: etiqueta.format(new Date(ms)),
    }));
    return { slots };
  }

  // ───────────────── Público (reserva del cliente) — Fase 3 ─────────────────

  /** Resuelve el tenant por slug si tiene reservas de servicios habilitadas. */
  private async resolveEnabledTenant(slug: string): Promise<string> {
    const t = await this.prisma.tenant.findUnique({
      where: { slug },
      select: { id: true, status: true, serviceReservationsEnabled: true },
    });
    if (!t || t.status === 'SUSPENDED' || !t.serviceReservationsEnabled) {
      throw new NotFoundException('Reservas de servicios no disponibles.');
    }
    return t.id;
  }

  /** Info pública del negocio + servicios activos (para la página de reserva). */
  async publicInfo(slug: string) {
    const t = await this.prisma.tenant.findUnique({
      where: { slug },
      select: {
        id: true,
        brandName: true,
        status: true,
        serviceReservationsEnabled: true,
        timezone: true,
        logoUrl: true,
        primaryColor: true,
        // Marca blanca del negocio: el footer "Reservas con X" debe usar la
        // marca real, nunca "Clubify" hardcodeado (delataría la plataforma).
        whiteLabel: { select: { name: true } },
      },
    });
    if (!t || t.status === 'SUSPENDED' || !t.serviceReservationsEnabled) {
      throw new NotFoundException('Reservas de servicios no disponibles.');
    }
    await this.refrescarDesdeElCatalogo(t.id);
    const [services, providers] = await Promise.all([
      this.prisma.service.findMany({
        where: { tenantId: t.id, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          name: true,
          description: true,
          durationMin: true,
          priceCents: true,
        },
      }),
      this.prisma.serviceProvider.findMany({
        where: { tenantId: t.id, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, serviceIds: true },
      }),
    ]);
    return {
      businessName: t.brandName,
      // Marca de la plataforma para el footer ("Reservas con X"). Marca blanca
      // → su nombre; Clubify puro (sin whiteLabel) → "Clubify".
      platformName: t.whiteLabel?.name ?? 'Clubify',
      logoUrl: t.logoUrl,
      primaryColor: t.primaryColor,
      timezone: t.timezone,
      services,
      providers, // vacío = negocio sin profesionales (no se elige)
    };
  }

  async publicSlots(
    slug: string,
    serviceId: string,
    dateStr: string,
    providerId?: string,
  ) {
    const tid = await this.resolveEnabledTenant(slug);
    return this.getAvailableSlots(tid, serviceId, dateStr, providerId || null);
  }

  async publicBook(
    slug: string,
    dto: {
      serviceId: string;
      startAt: string;
      customerName: string;
      customerPhone: string;
      customerEmail?: string | null;
      providerId?: string | null;
      notes?: string;
    },
  ) {
    const tid = await this.resolveEnabledTenant(slug);
    const appt = await this.createAppointment(tid, {
      ...dto,
      status: 'confirmed',
    });
    return {
      ok: true,
      id: appt.id,
      startAt: appt.startAt,
      endAt: appt.endAt,
      manageToken: appt.manageToken,
      // Fase 2: qué botón de wallet enseñar en la confirmación.
      wallet: await this.opcionDeWallet(tid, appt.customerId).catch(() => ({
        modo: 'ninguno' as const,
      })),
    };
  }

  // ───────────────── Gestión por el cliente (token) — Fase 5 ─────────────────

  /** Vista pública de una cita por su token (para reagendar/cancelar). */
  async getByToken(token: string) {
    const a = await this.prisma.appointment.findUnique({
      where: { manageToken: token },
      include: { service: { select: { id: true, name: true, durationMin: true } } },
    });
    if (!a) throw new NotFoundException('Cita no encontrada.');
    const [tenant, provider] = await Promise.all([
      this.prisma.tenant.findUnique({
        where: { id: a.tenantId },
        select: {
          brandName: true,
          slug: true,
          timezone: true,
          primaryColor: true,
          logoUrl: true,
          whiteLabel: { select: { name: true } },
        },
      }),
      a.providerId
        ? this.prisma.serviceProvider.findUnique({
            where: { id: a.providerId },
            select: { name: true },
          })
        : Promise.resolve(null),
    ]);
    return {
      status: a.status,
      startAt: a.startAt,
      endAt: a.endAt,
      customerName: a.customerName,
      serviceId: a.serviceId,
      serviceName: a.service?.name ?? null,
      providerId: a.providerId,
      providerName: provider?.name ?? null,
      businessName: tenant?.brandName ?? null,
      slug: tenant?.slug ?? null,
      timezone: tenant?.timezone ?? 'America/Bogota',
      primaryColor: tenant?.primaryColor ?? null,
      logoUrl: tenant?.logoUrl ?? null,
      // Pie «Reservas con X» de la página de gestión: la marca real, igual que
      // en `publicInfo`. Estaba «Clubify» a mano en el frontend.
      platformName: tenant?.whiteLabel?.name ?? 'Clubify',
      // Fase 2: para volver a guardar el pase (o ver la tarjeta) desde aquí.
      wallet: await this.opcionDeWallet(a.tenantId, a.customerId).catch(() => ({
        modo: 'ninguno' as const,
      })),
    };
  }

  async cancelByToken(token: string) {
    const a = await this.prisma.appointment.findUnique({
      where: { manageToken: token },
      select: { id: true, status: true, startAt: true, tenantId: true, customerId: true },
    });
    if (!a) throw new NotFoundException('Cita no encontrada.');
    if (a.status === 'cancelled')
      return { ok: true, status: 'cancelled' };
    if (a.status === 'completed' || a.status === 'no_show')
      throw new BadRequestException('Esta cita ya no se puede cancelar.');
    await this.prisma.appointment.update({
      where: { id: a.id },
      data: { status: 'cancelled' },
    });
    // El pase de la wallet pasa a «Cita cancelada».
    void this.refrescarPaseEnEspera(a, false).catch((e) =>
      this.logger.warn(`Pase en espera tras cancelar ${a.id}: ${e?.message ?? e}`),
    );
    return { ok: true, status: 'cancelled' };
  }

  /** Reagenda a un nuevo horario (mismo servicio y profesional). */
  async rescheduleByToken(token: string, newStartAtIso: string) {
    const a = await this.prisma.appointment.findUnique({
      where: { manageToken: token },
      include: { service: { select: { durationMin: true } } },
    });
    if (!a) throw new NotFoundException('Cita no encontrada.');
    if (a.status === 'cancelled' || a.status === 'completed' || a.status === 'no_show')
      throw new BadRequestException('Esta cita ya no se puede reagendar.');
    const start = new Date(newStartAtIso);
    if (Number.isNaN(start.getTime()))
      throw new BadRequestException('Fecha/hora inválida.');
    if (start.getTime() <= Date.now())
      throw new BadRequestException('Elige un horario futuro.');
    const end = new Date(start.getTime() + (a.service?.durationMin ?? 30) * 60000);
    // El nuevo horario debe ser un slot real disponible (mismo servicio y
    // profesional). Cierra el hueco de reagendar fuera de hora vía API.
    const tzRow = await this.prisma.tenant.findUnique({
      where: { id: a.tenantId },
      select: { timezone: true },
    });
    const dateStr = dateStrInTz(start, tzRow?.timezone || 'America/Bogota');
    const avail = await this.getAvailableSlots(
      a.tenantId,
      a.serviceId,
      dateStr,
      a.providerId,
    );
    if (!avail.slots.some((s) => s.startAt === start.toISOString())) {
      throw new BadRequestException('Ese horario no está disponible. Elige otro.');
    }
    const clash = await this.prisma.appointment.findFirst({
      where: {
        tenantId: a.tenantId,
        id: { not: a.id },
        status: { notIn: ['cancelled', 'no_show'] },
        startAt: { lt: end },
        endAt: { gt: start },
        ...(a.providerId ? { providerId: a.providerId } : {}),
      },
      select: { id: true },
    });
    if (clash)
      throw new BadRequestException('Ese horario ya está ocupado. Elige otro.');
    const updated = await this.prisma.appointment.update({
      where: { id: a.id },
      data: { startAt: start, endAt: end, status: 'confirmed', reminderSentAt: null },
    });
    // Aviso del nuevo horario: SMS al negocio + push al cliente con tarjeta.
    void this.avisarAlNegocio(updated, 'reagendada');
    void this.avisarAlCliente(updated, 'confirm');
    // Y el pase de la wallet se actualiza solo con la hora nueva.
    void this.refrescarPaseEnEspera(updated, true).catch((e) =>
      this.logger.warn(`Pase en espera tras reagendar ${updated.id}: ${e?.message ?? e}`),
    );
    return { ok: true, startAt: updated.startAt, endAt: updated.endAt };
  }

  // ───────────────── Pase de la cita en la wallet (Fase 2) ─────────────────
  //
  // El pase que el cliente guarda al agendar NACE como su tarjeta de sellos,
  // «en espera» (`PaseEnEspera`), y se convierte en la tarjeta real cuando el
  // negocio lo escanea. Ver `wallet/pase-en-espera.ts`.

  /**
   * La tarjeta en la que se convierte el pase: la misma que usan las reservas
   * de mesa — la primera de SELLOS activa, sin club ni alianza.
   */
  private tarjetaDeSellos(tenantId: string) {
    return this.prisma.card.findFirst({
      where: {
        tenantId,
        type: 'STAMPS',
        isActive: true,
        clubPlanId: null,
        convenioId: null,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Qué se le ofrece al cliente después de agendar:
   *  - `tarjeta`: ya tiene la tarjeta → su cita le llega ahí (push) y al
   *    llegar la escanea como siempre. Un segundo pase sería duplicarla.
   *  - `pase`: no la tiene → «Agregar a Apple Wallet / Google Wallet».
   *  - `ninguno`: el negocio no tiene tarjeta de sellos activa.
   */
  async opcionDeWallet(
    tenantId: string,
    customerId: string | null,
  ): Promise<{ modo: 'tarjeta'; passId: string } | { modo: 'pase' } | { modo: 'ninguno' }> {
    if (!customerId) return { modo: 'ninguno' };
    const card = await this.tarjetaDeSellos(tenantId);
    if (!card) return { modo: 'ninguno' };
    const pass = await this.prisma.pass.findUnique({
      where: { cardId_customerId: { cardId: card.id, customerId } },
      select: { id: true, status: true },
    });
    if (pass && pass.status !== 'REVOKED') return { modo: 'tarjeta', passId: pass.id };
    return { modo: 'pase' };
  }

  /**
   * Crea (o reutiliza) el pase en espera de la cita y lo apunta a ESTA cita.
   * Uno por cliente y tarjeta: si vuelve a agendar antes de venir, es el mismo
   * pase con la cita nueva. Se crea al pedir el pase, no al agendar: quien no
   * lo guarda no deja nada.
   */
  private async paseDeLaCita(token: string): Promise<string> {
    const a = await this.prisma.appointment.findUnique({
      where: { manageToken: token },
      select: { id: true, tenantId: true, customerId: true },
    });
    if (!a) throw new NotFoundException('Cita no encontrada.');
    if (!a.customerId) throw new BadRequestException('Esta cita no tiene un cliente asociado.');
    const card = await this.tarjetaDeSellos(a.tenantId);
    if (!card) throw new NotFoundException('Este negocio todavía no tiene tarjeta de sellos.');
    const yaLaTiene = await this.prisma.pass.findUnique({
      where: { cardId_customerId: { cardId: card.id, customerId: a.customerId } },
      select: { id: true },
    });
    if (yaLaTiene) throw new ConflictException('Ya tienes la tarjeta de este negocio en tu wallet.');
    const clave = { cardId_customerId: { cardId: card.id, customerId: a.customerId } };
    try {
      const pase = await this.prisma.paseEnEspera.upsert({
        where: clave,
        update: { appointmentId: a.id },
        create: {
          tenantId: a.tenantId,
          cardId: card.id,
          customerId: a.customerId,
          serialNumber: nuevaSerieDeTarjeta(),
          authToken: nuevaLlaveDePase(),
          codigo: nuevoCodigoDeCita(),
          appointmentId: a.id,
        },
      });
      return pase.id;
    } catch (e: any) {
      // Dos toques seguidos al botón: el otro lo creó entre medias.
      if (e?.code !== 'P2002') throw e;
      const pase = await this.prisma.paseEnEspera.findUnique({ where: clave });
      if (!pase) throw e;
      return pase.id;
    }
  }

  async paseAppleDeLaCita(token: string): Promise<Buffer> {
    return this.wallet.generarPaseEnEspera(await this.paseDeLaCita(token));
  }

  async paseGoogleDeLaCita(token: string): Promise<{ url: string }> {
    return { url: await this.googleWallet.urlPaseEnEspera(await this.paseDeLaCita(token)) };
  }

  /**
   * Si el cliente tiene un pase en espera, que enseñe lo último de su cita.
   * `apuntarAqui`: la cita nueva o reagendada pasa a ser la del pase; al
   * cancelar solo se refresca si era la que enseñaba (otra cita viva no se pisa).
   */
  private async refrescarPaseEnEspera(
    appt: { id: string; tenantId: string; customerId: string | null },
    apuntarAqui: boolean,
  ): Promise<void> {
    if (!appt.customerId) return;
    const pase = await this.prisma.paseEnEspera.findFirst({
      where: { tenantId: appt.tenantId, customerId: appt.customerId, activadoEn: null },
      select: { id: true, appointmentId: true },
    });
    if (!pase) {
      // Quien ya tiene tarjeta ve la cita EN su tarjeta. Al crear o reagendar
      // la refresca la notificación de confirmación (`avisarAlCliente`); al
      // cancelar o cambiar de estado no hay notificación, así que se refresca
      // aquí, en silencio, para que la cita desaparezca de la tarjeta.
      if (!apuntarAqui) await this.refrescarTarjetasConCita(appt.tenantId, appt.customerId);
      return;
    }
    if (!apuntarAqui && pase.appointmentId !== appt.id) return;
    // El update toca `updatedAt`: sin eso el iPhone recibe un 304 y se queda
    // con la cita vieja.
    await this.prisma.paseEnEspera.update({
      where: { id: pase.id },
      data: { appointmentId: appt.id },
    });
    await this.wallet.avisarPaseEnEspera(pase.id);
  }

  /**
   * Vuelve a pintar las tarjetas del cliente sin notificarle: la «Próxima cita»
   * del frente sale de la base al generar el pase. `lastActivityAt` es la fecha
   * con la que el iPhone decide si hay versión nueva; sin tocarla recibe un 304
   * y se queda enseñando la cita vieja.
   */
  private async refrescarTarjetasConCita(tenantId: string, customerId: string) {
    const pases = await this.prisma.pass.findMany({
      where: { tenantId, customerId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!pases.length) return;
    await this.prisma.pass.updateMany({
      where: { id: { in: pases.map((p) => p.id) } },
      data: { lastActivityAt: new Date() },
    });
    for (const p of pases) {
      await this.wallet.pushPassUpdate(p.id, { silent: true }).catch((e) =>
        this.logger.warn(`Refrescar tarjeta ${p.id} tras la cita: ${e?.message ?? e}`),
      );
    }
  }

  /**
   * El cliente llegó: su cita de HOY (en la zona del negocio) que siga viva
   * pasa a completada. Devuelve cuál, para enseñársela al cajero.
   */
  async marcarLlegada(
    tenantId: string,
    customerId: string,
  ): Promise<{ id: string; servicio: string | null; startAt: Date } | null> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const tz = t?.timezone || 'America/Bogota';
    const hoy = dateStrInTz(new Date(), tz);
    const cita = await this.prisma.appointment.findFirst({
      where: {
        tenantId,
        customerId,
        status: { in: ['confirmed', 'pending'] },
        startAt: {
          gte: localMinutesToUtc(hoy, 0, tz),
          lt: localMinutesToUtc(hoy, 24 * 60, tz),
        },
      },
      orderBy: { startAt: 'asc' },
      include: { service: { select: { name: true } } },
    });
    if (!cita) return null;
    // Condicional: si otro escaneo ya la completó, no se repite nada.
    const r = await this.prisma.appointment.updateMany({
      where: { id: cita.id, status: { in: ['confirmed', 'pending'] } },
      data: { status: 'completed' },
    });
    // La cita ya se cumplió: que deje de salir en la tarjeta aunque el cajero
    // no selle. No se espera: el escáner no puede tardar por esto.
    if (r.count > 0) {
      void this.refrescarTarjetasConCita(tenantId, customerId).catch(() => null);
    }
    return { id: cita.id, servicio: cita.service?.name ?? null, startAt: cita.startAt };
  }

  /**
   * El negocio escaneó el pase de la cita: el pase en espera se convierte en la
   * tarjeta de sellos.
   *
   * Se crea la `Pass` con el MISMO id, serie y llave que el pase en espera, se
   * le pasan los iPhones registrados y se avisa a Apple y a Google: el pase
   * que el cliente tiene en el teléfono se convierte solo, sin reinstalar.
   *
   * NO suma el sello de la visita: eso lo hace el escáner con `stamps.record`,
   * el mismo camino que cualquier sello (tope diario, monto mínimo, premios).
   * Escribir el número aquí se saltaría esas reglas.
   *
   * Idempotente: un segundo escaneo (el teléfono aún no se actualizó) devuelve
   * la misma tarjeta sin crear nada.
   */
  async activarPaseEnEspera(
    user: AuthUser,
    codigo: string,
  ): Promise<{
    passId: string;
    nueva: boolean;
    cita: { id: string; servicio: string | null; startAt: Date } | null;
  }> {
    const pase = await this.prisma.paseEnEspera.findUnique({ where: { codigo } });
    if (!pase) {
      throw new NotFoundException(
        'Pase de cita no encontrado. Pídele al cliente que abra el pase de su cita en la wallet.',
      );
    }
    if (user.role !== 'SUPER_ADMIN' && user.tenantId !== pase.tenantId) {
      // Sin nombrar el otro negocio (aislamiento entre tenants).
      throw new ForbiddenException(
        'Este pase pertenece a otro negocio. Verifica que iniciaste sesión con la cuenta de la sede correcta.',
      );
    }
    const cita = await this.marcarLlegada(pase.tenantId, pase.customerId);

    // Ya tiene la tarjeta (este pase ya se activó, o se la dieron por otro
    // lado mientras tanto): se sigue con ella. Nunca dos tarjetas.
    const existente = await this.prisma.pass.findUnique({
      where: { cardId_customerId: { cardId: pase.cardId, customerId: pase.customerId } },
      select: { id: true },
    });
    if (existente) {
      if (!pase.activadoEn) {
        await this.prisma.paseEnEspera.update({
          where: { id: pase.id },
          data: { activadoEn: new Date() },
        });
      }
      return { passId: existente.id, nueva: false, cita };
    }

    const card = await this.prisma.card.findUnique({ where: { id: pase.cardId } });
    if (!card || !card.isActive) {
      throw new BadRequestException('La tarjeta de sellos de este negocio ya no está activa.');
    }
    const customer = await this.prisma.customer.findUnique({
      where: { id: pase.customerId },
      select: { fullName: true },
    });
    const dispositivos = await this.prisma.paseEnEsperaDispositivo.findMany({
      where: { paseId: pase.id },
    });
    const ahora = new Date();
    try {
      await this.prisma.$transaction([
        this.prisma.pass.create({
          data: {
            id: pase.id,
            tenantId: pase.tenantId,
            cardId: pase.cardId,
            customerId: pase.customerId,
            serialNumber: pase.serialNumber,
            authToken: pase.authToken,
            qrToken: genQrToken(),
            // «Sellos al instalar» de la tarjeta, como cualquier tarjeta nueva.
            stampsCount: sellosDeBienvenida(card),
            googleObjectId: pase.googleObjectId,
            walletPlatform: pase.walletPlatform,
            walletInstalledAt: pase.walletInstalledAt,
            lastActivityAt: ahora,
          },
        }),
        ...dispositivos.map((d) =>
          this.prisma.walletDevice.create({
            data: {
              passId: pase.id,
              deviceLibraryId: d.deviceLibraryId,
              pushToken: d.pushToken,
              platform: 'APPLE',
            },
          }),
        ),
        this.prisma.paseEnEspera.update({
          where: { id: pase.id },
          data: { activadoEn: ahora },
        }),
      ]);
    } catch (e: any) {
      // Dos cajeros escanearon a la vez: el otro ya la creó.
      if (e?.code !== 'P2002') throw e;
      const ganador = await this.prisma.pass.findUnique({
        where: { cardId_customerId: { cardId: pase.cardId, customerId: pase.customerId } },
        select: { id: true },
      });
      if (!ganador) throw e;
      return { passId: ganador.id, nueva: false, cita };
    }

    // Google: primero se borran los textos de la cita y después va el PATCH
    // normal de la tarjeta (en un PATCH, lo que no viene no se borra).
    if (pase.googleObjectId) {
      await this.googleWallet.quitarRastrosDeCita(pase.googleObjectId).catch((e) => {
        this.logger.warn(`Activación ${pase.id}: Google sin limpiar (${e?.message ?? e})`);
      });
    }
    this.wallet.pushPassUpdate(pase.id).catch((e) => {
      this.logger.warn(`Activación ${pase.id}: push falló (${e?.message ?? e})`);
    });
    // Bienvenida, como cualquier tarjeta nueva. Sale AHORA y no al agendar:
    // hasta hoy no era cliente con tarjeta.
    this.automations
      .emit('PASS_CREATED', {
        tenantId: pase.tenantId,
        customerId: pase.customerId,
        cardId: pase.cardId,
        passId: pase.id,
        customerName: customer?.fullName ?? '',
        cardName: card.name,
      })
      .catch(() => null);
    this.logger.log(`Pase en espera ${pase.id} → tarjeta de sellos (cita ${cita?.id ?? '—'})`);
    return { passId: pase.id, nueva: true, cita };
  }

  // ───────────────── Citas ─────────────────

  async listAppointments(
    user: AuthUser,
    fromStr: string,
    toStr: string,
    override?: string,
  ) {
    const tid = this.tid(user, override);
    const from = isValidDateStr(fromStr)
      ? new Date(`${fromStr}T00:00:00.000Z`)
      : new Date();
    const to = isValidDateStr(toStr)
      ? new Date(`${toStr}T23:59:59.999Z`)
      : new Date(from.getTime() + 7 * 24 * 3600 * 1000);
    return this.prisma.appointment.findMany({
      where: { tenantId: tid, startAt: { gte: from, lte: to } },
      orderBy: { startAt: 'asc' },
      include: { service: { select: { name: true, durationMin: true } } },
    });
  }

  /** Crea una cita (desde el panel o pública). Valida solapamiento. */
  async createAppointment(
    tenantId: string,
    dto: {
      serviceId: string;
      startAt: string; // ISO UTC
      customerName: string;
      customerPhone: string;
      customerEmail?: string | null;
      customerId?: string | null;
      providerId?: string | null;
      notes?: string;
      status?: ApptStatus;
    },
  ) {
    const service = await this.prisma.service.findFirst({
      where: { id: dto.serviceId, tenantId, isActive: true },
      select: { id: true, durationMin: true },
    });
    if (!service) throw new BadRequestException('Servicio no válido.');

    // Profesional (Fase 5): si el negocio tiene profesionales activos, es
    // obligatorio elegir uno válido; si no, la cita es a nivel negocio.
    let providerId: string | null = dto.providerId || null;
    const hasProviders = await this.hasActiveProviders(tenantId);
    if (hasProviders) {
      if (!providerId)
        throw new BadRequestException('Elige un profesional.');
      const p = await this.prisma.serviceProvider.findFirst({
        where: { id: providerId, tenantId, isActive: true },
        select: { id: true, serviceIds: true },
      });
      if (!p) throw new BadRequestException('Profesional no válido.');
      // serviceIds vacío = hace todos; si no, debe incluir el servicio.
      if (p.serviceIds.length > 0 && !p.serviceIds.includes(dto.serviceId))
        throw new BadRequestException(
          'Ese profesional no realiza este servicio.',
        );
    } else {
      providerId = null;
    }

    const start = new Date(dto.startAt);
    if (Number.isNaN(start.getTime()))
      throw new BadRequestException('Fecha/hora inválida.');
    const end = new Date(start.getTime() + service.durationMin * 60000);
    const name = (dto.customerName ?? '').trim();
    const phone = (dto.customerPhone ?? '').trim();
    if (!name || phone.length < 6)
      throw new BadRequestException('Nombre y teléfono del cliente requeridos.');

    // El horario DEBE ser un slot real disponible (dentro del horario, futuro,
    // no ocupado). Cierra el hueco de reservar fuera de hora / en el pasado vía
    // API directa. Reusa el motor de slots (respeta franjas, excepciones, TZ).
    const tzRow = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const dateStr = dateStrInTz(start, tzRow?.timezone || 'America/Bogota');
    const avail = await this.getAvailableSlots(
      tenantId,
      dto.serviceId,
      dateStr,
      providerId,
    );
    if (!avail.slots.some((s) => s.startAt === start.toISOString())) {
      throw new BadRequestException('Ese horario no está disponible. Elige otro.');
    }

    // Anti-doble-reserva (guard de carrera; los slots ya excluyen ocupados).
    const clash = await this.prisma.appointment.findFirst({
      where: {
        tenantId,
        status: { notIn: ['cancelled', 'no_show'] },
        startAt: { lt: end },
        endAt: { gt: start },
        ...(providerId ? { providerId } : {}),
      },
      select: { id: true },
    });
    if (clash)
      throw new BadRequestException('Ese horario ya está ocupado. Elige otro.');

    // Extra: el cliente que agenda queda en la lista de Clientes del negocio
    // (match por teléfono o correo). NO se emite pase ni se suma sello (PDF734).
    const email = dto.customerEmail?.trim() || null;
    const customerId =
      dto.customerId ??
      (await this.matchOrCreateCustomer(tenantId, name, phone, email));

    const appt = await this.prisma.appointment.create({
      data: {
        tenantId,
        serviceId: dto.serviceId,
        providerId,
        customerId,
        customerName: name,
        customerPhone: phone,
        customerEmail: email,
        startAt: start,
        endAt: end,
        status: dto.status ?? 'confirmed',
        notes: dto.notes?.trim() || null,
        manageToken: randomBytes(16).toString('hex'),
      },
    });
    // Avisos (best-effort): SMS SOLO al negocio con los datos de la cita, y push
    // al cliente si tiene tarjeta instalada. NUNCA SMS al cliente final: así no
    // queda ninguna ruta pública que mande SMS a un número que eligió un
    // desconocido (cierra la pasarela que abría el reagendado por token).
    void this.avisarAlNegocio(appt, 'nueva');
    void this.avisarAlCliente(appt, 'confirm');
    // Si ya guardó un pase de una cita anterior, ahora enseña esta.
    void this.refrescarPaseEnEspera(appt, true).catch((e) =>
      this.logger.warn(`Pase en espera tras agendar ${appt.id}: ${e?.message ?? e}`),
    );
    return appt;
  }

  /** Alta de cita desde el panel (scopeada al negocio del usuario). */
  async createAppointmentFromPanel(
    user: AuthUser,
    dto: {
      serviceId: string;
      startAt: string;
      customerName: string;
      customerPhone: string;
      customerEmail?: string | null;
      providerId?: string | null;
      notes?: string;
    },
    override?: string,
  ) {
    const tid = this.tid(user, override);
    return this.createAppointment(tid, dto);
  }

  async setAppointmentStatus(user: AuthUser, id: string, status: ApptStatus) {
    if (!APPT_STATUSES.includes(status))
      throw new BadRequestException('Estado inválido.');
    const tid = this.tid(user);
    const owned = await this.prisma.appointment.findFirst({
      where: { id, tenantId: tid },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Cita no encontrada.');
    const updated = await this.prisma.appointment.update({ where: { id }, data: { status } });
    // Cancelada o «no asistió» desde el panel: el pase de la wallet lo refleja.
    void this.refrescarPaseEnEspera(updated, false).catch((e) =>
      this.logger.warn(`Pase en espera tras cambio de estado ${id}: ${e?.message ?? e}`),
    );
    return updated;
  }

  // ───────────────── Notificaciones (Fase 4) ─────────────────

  /** Creds SMS del negocio: propias > subcuenta de su marca blanca > NADA.
   *  Nunca la de Clubify (mismo aislamiento que las automatizaciones). */
  private credsForTenant(tenant: {
    growBusinessLocationId?: string | null;
    growBusinessApiKey?: string | null;
    growBusinessSwitchNumber?: number | null;
    whiteLabel?: {
      growBusinessLocationId?: string | null;
      growBusinessApiKey?: string | null;
      growBusinessSwitchNumber?: number | null;
    } | null;
  }): { locationId: string; apiKey: string; switchNumber: number | null } | null {
    if (tenant?.growBusinessLocationId && tenant?.growBusinessApiKey) {
      return {
        locationId: tenant.growBusinessLocationId,
        apiKey: tenant.growBusinessApiKey,
        switchNumber: tenant.growBusinessSwitchNumber ?? null,
      };
    }
    return brandGrowCreds(tenant?.whiteLabel);
  }

  private fmtWhen(d: Date, tz: string) {
    const fecha = new Intl.DateTimeFormat('es-CO', {
      timeZone: tz,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(d);
    const hora = new Intl.DateTimeFormat('es-CO', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
    return { fecha, hora };
  }

  /**
   * Aviso de la cita SOLO al NEGOCIO, con los datos para que pueda escribirle o
   * hacerle seguimiento manual al cliente. Regla del producto: ningún SMS sale
   * al cliente final. Mismo patrón que `reservations.notifyTenant`: destino
   * «Número receptor de reservas» → WhatsApp general → teléfono del negocio;
   * credenciales propias del negocio o de su marca blanca, nunca las de Clubify.
   *
   * Sin `destinatarioSinVerificar`: el número de destino lo configuró el propio
   * negocio, no lo eligió quien reservó, así que no hay pasarela que abusar.
   */
  private async avisarAlNegocio(
    appt: {
      id?: string;
      tenantId: string;
      serviceId: string;
      startAt: Date;
      status?: string | null;
      customerId?: string | null;
      customerName: string;
      customerPhone: string;
      customerEmail?: string | null;
      providerId?: string | null;
    },
    kind: 'nueva' | 'reagendada',
  ) {
    try {
      const [tenant, service, provider] = await Promise.all([
        this.prisma.tenant.findUnique({
          where: { id: appt.tenantId },
          select: {
            brandName: true,
            businessCategorySlug: true,
            timezone: true,
            whatsappReservationsPhone: true,
            whatsappPhone: true,
            phone: true,
            growBusinessLocationId: true,
            growBusinessApiKey: true,
            growBusinessSwitchNumber: true,
            whiteLabel: { select: BRAND_GROW_SELECT },
          },
        }),
        this.prisma.service.findUnique({
          where: { id: appt.serviceId },
          select: { name: true },
        }),
        appt.providerId
          ? this.prisma.serviceProvider.findUnique({
              where: { id: appt.providerId },
              select: { name: true, genero: true },
            })
          : Promise.resolve(null),
      ]);
      if (!tenant) return;
      const dest =
        tenant.whatsappReservationsPhone || tenant.whatsappPhone || tenant.phone;
      if (!dest) {
        this.logger.warn(
          `Cita en ${appt.tenantId}: el negocio no tiene número receptor — no se avisó`,
        );
        return;
      }
      const creds = this.credsForTenant(tenant);
      if (!creds) return; // sin creds propias ni de marca → no se envía
      const tz = tenant.timezone || 'America/Bogota';
      const { fecha, hora } = this.fmtWhen(appt.startAt, tz);
      const [numero, clienteNuevo] = await Promise.all([
        this.puestoEnElDia(appt, tz),
        this.esClienteNuevo(appt),
      ]);
      const body = textoAvisoDeCita({
        kind,
        marca: tenant.brandName,
        fecha,
        hora,
        numero,
        cliente: appt.customerName,
        servicio: service?.name ?? 'servicio',
        profesional: provider?.name
          ? { nombre: provider.name, genero: provider.genero as GeneroProfesional }
          : null,
        barberia: esBarberia(tenant.businessCategorySlug, tenant.brandName),
        clienteNuevo,
        telefono: appt.customerPhone,
        correo: appt.customerEmail,
        estado: appt.status || 'confirmed',
      });
      await this.growBusiness
        .sendSmsWithCreds(creds, dest, body, {
          tenantId: appt.tenantId,
          feature: 'reservations',
        })
        .catch(() => null);
    } catch (e) {
      this.logger.warn(`avisarAlNegocio(${kind}) falló: ${(e as Error).message}`);
    }
  }

  /** Puesto de la cita en la agenda de SU día (en la zona del negocio), contando
   *  las citas vivas que empiezan antes. Las canceladas no ocupan puesto. */
  private async puestoEnElDia(
    appt: { id?: string; tenantId: string; startAt: Date },
    tz: string,
  ): Promise<number> {
    const dia = dateStrInTz(appt.startAt, tz);
    const vecinas = await this.prisma.appointment.findMany({
      where: {
        tenantId: appt.tenantId,
        status: { not: 'cancelled' },
        // ±24 h cubre el día local en cualquier zona; se afina con `dia`.
        startAt: {
          gte: new Date(appt.startAt.getTime() - 86_400_000),
          // lte: dos barberos a la misma hora no pueden salir los dos con «1)».
          lte: appt.startAt,
        },
        ...(appt.id ? { id: { not: appt.id } } : {}),
      },
      select: { startAt: true },
    });
    return vecinas.filter((v) => dateStrInTz(v.startAt, tz) === dia).length + 1;
  }

  /** «Cliente nuevo» = ni tarjeta del negocio ni otra cita antes. El Customer no
   *  sirve de señal: agendar ya lo crea (matchOrCreateCustomer). */
  private async esClienteNuevo(appt: {
    id?: string;
    tenantId: string;
    customerId?: string | null;
    customerPhone: string;
  }): Promise<boolean> {
    const [pases, citas] = await Promise.all([
      appt.customerId
        ? this.prisma.pass.count({ where: { customerId: appt.customerId, tenantId: appt.tenantId } })
        : Promise.resolve(0),
      this.prisma.appointment.count({
        where: {
          tenantId: appt.tenantId,
          status: { not: 'cancelled' },
          ...(appt.id ? { id: { not: appt.id } } : {}),
          OR: [
            { customerPhone: appt.customerPhone },
            ...(appt.customerId ? [{ customerId: appt.customerId }] : []),
          ],
        },
      }),
    ]);
    return pases === 0 && citas === 0;
  }

  /**
   * Push al CLIENTE, solo si tiene tarjeta (pase ACTIVO) del negocio instalada
   * en su wallet. Nunca SMS. Sin tarjeta no hay a dónde empujar: para ese caso
   * el negocio ya tiene los datos y el teléfono en su aviso.
   *
   * Se comprueba el pase ANTES de despachar para no dejar filas vacías
   * (0 destinatarios) en el historial de notificaciones del negocio por cada
   * cita de alguien sin tarjeta.
   */
  private async avisarAlCliente(
    appt: {
      tenantId: string;
      serviceId: string;
      startAt: Date;
      customerId: string | null;
      customerName: string;
    },
    kind: 'confirm' | 'reminder',
  ) {
    try {
      if (!appt.customerId) return;
      const conTarjeta = await this.prisma.pass.count({
        where: {
          tenantId: appt.tenantId,
          customerId: appt.customerId,
          status: 'ACTIVE',
        },
      });
      if (!conTarjeta) return;
      const [tenant, service] = await Promise.all([
        this.prisma.tenant.findUnique({
          where: { id: appt.tenantId },
          select: { brandName: true, timezone: true },
        }),
        this.prisma.service.findUnique({
          where: { id: appt.serviceId },
          select: { name: true },
        }),
      ]);
      const tz = tenant?.timezone || 'America/Bogota';
      const { fecha, hora } = this.fmtWhen(appt.startAt, tz);
      const svc = service?.name ?? 'tu servicio';
      const firstName = (appt.customerName || '').trim().split(/\s+/)[0] || '';
      const title = tenant?.brandName ?? 'Tu cita';
      const body =
        kind === 'confirm'
          ? `${firstName ? firstName + ', tu' : 'Tu'} cita de ${svc} quedó confirmada para el ${fecha} a las ${hora}. ¡Te esperamos!`
          : `Recordatorio: tu cita de ${svc} es el ${fecha} a las ${hora}.`;
      await this.notifications
        .enviarAClienteInterno(appt.tenantId, appt.customerId, title, body)
        .catch(() => null);
    } catch (e) {
      this.logger.warn(`avisarAlCliente(${kind}) falló: ${(e as Error).message}`);
    }
  }

  /** Cron: recordatorio de citas que empiezan dentro de las próximas ~3h.
   *  Idempotente por Appointment.reminderSentAt. */
  @Cron('*/30 * * * *')
  async remindUpcomingAppointments() {
    const now = new Date();
    const horizon = new Date(now.getTime() + 3 * 60 * 60 * 1000);
    const due = await this.prisma.appointment.findMany({
      where: {
        status: 'confirmed',
        reminderSentAt: null,
        startAt: { gt: now, lte: horizon },
      },
      take: 200,
      orderBy: { startAt: 'asc' },
    });
    for (const a of due) {
      // Recordatorio por PUSH al cliente con tarjeta (nunca SMS). Best-effort:
      // si no tiene tarjeta no llega a nadie, y se marca igual para no
      // reprocesar la misma cita cada media hora.
      await this.avisarAlCliente(a, 'reminder');
      await this.prisma.appointment
        .update({ where: { id: a.id }, data: { reminderSentAt: new Date() } })
        .catch(() => null);
    }
  }
}
