import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BroadcastAudience,
  BroadcastColor,
  BroadcastIcon,
  BroadcastKind,
  BroadcastMediaKind,
  Prisma,
  Role,
} from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';

export type CreateBroadcastDto = {
  kind: BroadcastKind;
  title: string;
  description: string;
  audience?: BroadcastAudience;
  isActive?: boolean;

  // BANNER-only
  color?: BroadcastColor | null;
  customColor?: string | null;
  icon?: BroadcastIcon | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;

  // LOGIN_POPUP-only
  mediaKind?: BroadcastMediaKind | null;
  mediaUrl?: string | null;
  confirmLabel?: string | null;
  tenantIds?: string[] | null;
  modulo?: string | null;
  vecesMax?: number | null;

  startsAt?: string | Date | null;
  endsAt?: string | Date | null;
};

export type UpdateBroadcastDto = Partial<CreateBroadcastDto>;

/**
 * Cómo se turnan los popups cuando hay varios avisos vivos a la vez.
 *
 * Sin esto, quien tuviera tres avisos sin leer se comía tres modales
 * bloqueantes seguidos al entrar: cierra uno, recarga, y ahí está el
 * siguiente. Con `horas` se le da descanso entre avisos, así que los ve
 * repartidos en el tiempo — uno ahora, otro esta tarde, otro mañana.
 */
export type RotacionPopups = {
  /** Horas de descanso entre un aviso y el siguiente. 0 = seguidos. */
  horas: number;
  /**
   * ORDEN: del más antiguo al más nuevo, siempre igual para todos.
   * ALTERNAR: cambia con la franja horaria y con la persona, para que los
   * avisos circulen y dos negocios que entran a la vez no vean lo mismo.
   */
  modo: 'ORDEN' | 'ALTERNAR';
};

const CLAVE_ROTACION = 'difusion.rotacionPopups';
const ROTACION_POR_DEFECTO: RotacionPopups = { horas: 6, modo: 'ORDEN' };
/** 30 días. Tope de cordura: más que eso es no publicar el aviso. */
const MAX_HORAS = 720;

export type ListBroadcastFilters = {
  kind?: BroadcastKind;
  isActive?: boolean;
  audience?: BroadcastAudience;
};

// Mapeo entre rol del user autenticado y las audiences a las que aplica.
// ALL siempre matchea DENTRO DE LOS AFILIADOS. Vendors ven AMBASSADORS
// también porque trabajan dentro del equipo del embajador y el SUPER_ADMIN
// puede querer comunicar algo "a todo el equipo del embajador" sin distinguir.
//
// Hay dos mundos que NO se mezclan: la red de ventas (afiliados) y los
// negocios. `ALL` nació significando «todos los afiliados» y las piezas
// creadas con esa audiencia hablan de comisiones y de argumentario de venta;
// `TENANTS` es el mundo del cliente que paga el software.
function audiencesForRole(role: Role): BroadcastAudience[] {
  switch (role) {
    case 'AFFILIATE_INFLUENCER':
      return ['ALL', 'INFLUENCERS'];
    case 'AFFILIATE_AMBASSADOR':
    case 'AFFILIATE_SOCIO':
      return ['ALL', 'AMBASSADORS'];
    case 'AFFILIATE_VENDOR':
      return ['ALL', 'VENDORS', 'AMBASSADORS'];
    // El dueño del negocio, y solo él. Devolver `ALL` aquí —como hacía el
    // `default` de antes— le abriría la difusión interna del equipo comercial
    // en cuanto el panel del negocio monte el popup.
    case 'TENANT_OWNER':
      return ['TENANTS'];
    // Se quedan como estaban: ven las piezas de afiliados para poder
    // revisarlas en /affiliate antes de publicarlas.
    case 'SUPER_ADMIN':
    case 'MARKETING':
      return ['ALL'];
    // Empleados del negocio (TENANT_STAFF, TENANT_ORDERS) y todo lo demás:
    // nada. Un modal que bloquea la pantalla en mitad del servicio no es
    // sitio para un anuncio de producto.
    default:
      return [];
  }
}

/**
 * A quién le toca qué. Determinista a propósito: dentro de la misma franja
 * horaria una persona ve SIEMPRE el mismo aviso (recargar la página no se lo
 * cambia debajo), y al cambiar la franja le toca otro.
 */
function turno(userId: string, franja: number, total: number) {
  let h = 0;
  for (let i = 0; i < userId.length; i++) {
    h = (h * 31 + userId.charCodeAt(i)) | 0;
  }
  return (((h + franja) % total) + total) % total;
}

/** Hasta 50: más que eso ya no es «una prueba», es una audiencia. */
const MAX_NEGOCIOS = 50;
const MAX_VECES = 20;

function limpiarNegocios(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const ids = v.filter((x): x is string => typeof x === 'string' && !!x.trim());
  return [...new Set(ids.map((x) => x.trim()))].slice(0, MAX_NEGOCIOS);
}

/** Solo rutas del panel del negocio; cualquier otra cosa = sin módulo. */
function limpiarModulo(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().replace(/\/+$/, '');
  return /^\/app(\/[a-z0-9-]+)*$/.test(m) ? m : null;
}

function limpiarVeces(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_VECES) : 1;
}

/**
 * ¿Le toca a esta ruta? `/app` es el dashboard y solo casa consigo mismo
 * (si casara por prefijo saldría en todo el panel). El resto casa con sus
 * subpáginas: `/app/reservations` también sale en `/app/reservations/plano`.
 */
export function rutaCasa(modulo: string | null, ruta: string | null) {
  if (!modulo) return true;
  if (!ruta) return false;
  const r = ruta.replace(/\/+$/, '') || '/';
  if (modulo === '/app') return r === '/app';
  return r === modulo || r.startsWith(modulo + '/');
}

/**
 * Quién administra la difusión: SUPER_ADMIN y el MARKETING de Clubify
 * (2026-12-11, Samu arma los popups para los negocios). Un MARKETING de otra
 * marca blanca no: las piezas son de Clubify y llegan a sus negocios y a su
 * red de ventas.
 */
function puedeGestionar(user: AuthUser) {
  if (user.role === 'SUPER_ADMIN') return true;
  return user.role === 'MARKETING' && !user.whiteLabelId;
}

function toDateOrNull(v: string | Date | null | undefined): Date | null {
  if (v === undefined) return null;
  if (v === null) return null;
  return typeof v === 'string' ? new Date(v) : v;
}

@Injectable()
export class BroadcastsService {
  constructor(private prisma: PrismaService) {}

  // -----------------------------------------------------------------------
  // ADMIN
  // -----------------------------------------------------------------------

  async list(user: AuthUser, filters: ListBroadcastFilters = {}) {
    if (!puedeGestionar(user)) throw new ForbiddenException();
    const where: Prisma.BroadcastWhereInput = {};
    if (filters.kind) where.kind = filters.kind;
    if (filters.audience) where.audience = filters.audience;
    if (typeof filters.isActive === 'boolean') where.isActive = filters.isActive;

    const items = await this.prisma.broadcast.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        _count: { select: { reads: true } },
      },
    });
    return items;
  }

  async get(user: AuthUser, id: string) {
    if (!puedeGestionar(user)) throw new ForbiddenException();
    const b = await this.prisma.broadcast.findUnique({
      where: { id },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        _count: { select: { reads: true } },
      },
    });
    if (!b) throw new NotFoundException('Broadcast no encontrado');
    return b;
  }

  async create(user: AuthUser, dto: CreateBroadcastDto) {
    if (!puedeGestionar(user)) throw new ForbiddenException();
    // El banner es solo texto; el popup puede ser solo una imagen o un video.
    // Las columnas no admiten null: lo que falta se guarda como cadena vacía.
    if (dto.kind === 'BANNER') {
      if (!dto.title?.trim()) throw new ForbiddenException('Falta el título');
      if (!dto.description?.trim())
        throw new ForbiddenException('Falta la descripción');
    } else if (!dto.title?.trim() && !dto.description?.trim() && !dto.mediaUrl) {
      throw new ForbiddenException('El popup necesita un título, un texto o un archivo');
    }

    return this.prisma.broadcast.create({
      data: {
        kind: dto.kind,
        title: dto.title?.trim() ?? '',
        description: dto.description ?? '',
        audience: dto.audience ?? 'ALL',
        isActive: dto.isActive ?? true,
        color: dto.color ?? null,
        customColor: dto.customColor ?? null,
        icon: dto.icon ?? null,
        ctaLabel: dto.ctaLabel ?? null,
        ctaUrl: dto.ctaUrl ?? null,
        mediaKind: dto.mediaKind ?? null,
        mediaUrl: dto.mediaUrl ?? null,
        confirmLabel: dto.confirmLabel ?? 'He leído',
        // Negocios concretos solo tienen sentido con audiencia de negocios: en
        // una pieza de afiliados un tenantId filtraría a todo el mundo fuera.
        tenantIds:
          dto.audience === 'TENANTS' ? limpiarNegocios(dto.tenantIds) : [],
        modulo: limpiarModulo(dto.modulo),
        vecesMax: limpiarVeces(dto.vecesMax),
        startsAt: toDateOrNull(dto.startsAt),
        endsAt: toDateOrNull(dto.endsAt),
        createdById: user.id,
      },
    });
  }

  async update(user: AuthUser, id: string, dto: UpdateBroadcastDto) {
    if (!puedeGestionar(user)) throw new ForbiddenException();
    const existing = await this.prisma.broadcast.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Broadcast no encontrado');

    return this.prisma.broadcast.update({
      where: { id },
      data: {
        kind: dto.kind ?? undefined,
        title: dto.title?.trim() ?? undefined,
        description: dto.description ?? undefined,
        audience: dto.audience ?? undefined,
        isActive: dto.isActive ?? undefined,
        color: dto.color === undefined ? undefined : dto.color,
        customColor:
          dto.customColor === undefined ? undefined : dto.customColor,
        icon: dto.icon === undefined ? undefined : dto.icon,
        ctaLabel: dto.ctaLabel === undefined ? undefined : dto.ctaLabel,
        ctaUrl: dto.ctaUrl === undefined ? undefined : dto.ctaUrl,
        mediaKind: dto.mediaKind === undefined ? undefined : dto.mediaKind,
        mediaUrl: dto.mediaUrl === undefined ? undefined : dto.mediaUrl,
        confirmLabel:
          dto.confirmLabel === undefined ? undefined : dto.confirmLabel,
        tenantIds:
          dto.tenantIds === undefined && dto.audience === undefined
            ? undefined
            : (dto.audience ?? existing.audience) === 'TENANTS'
              ? limpiarNegocios(dto.tenantIds ?? existing.tenantIds)
              : [],
        modulo: dto.modulo === undefined ? undefined : limpiarModulo(dto.modulo),
        vecesMax:
          dto.vecesMax === undefined ? undefined : limpiarVeces(dto.vecesMax),
        startsAt:
          dto.startsAt === undefined ? undefined : toDateOrNull(dto.startsAt),
        endsAt: dto.endsAt === undefined ? undefined : toDateOrNull(dto.endsAt),
      },
    });
  }

  async disable(user: AuthUser, id: string) {
    if (!puedeGestionar(user)) throw new ForbiddenException();
    const existing = await this.prisma.broadcast.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Broadcast no encontrado');
    return this.prisma.broadcast.update({
      where: { id },
      data: { isActive: false },
    });
  }

  /**
   * Métricas de lectura. "sent" = cantidad de users elegibles para esta
   * pieza (en base a audience). "read" = users que ya marcaron leído.
   * "pending" y "rate" derivados.
   */
  async metricsFor(user: AuthUser, id: string) {
    if (!puedeGestionar(user)) throw new ForbiddenException();
    const b = await this.prisma.broadcast.findUnique({
      where: { id },
      select: { id: true, audience: true, tenantIds: true },
    });
    if (!b) throw new NotFoundException('Broadcast no encontrado');

    const roleFilter = audienceToRoles(b.audience);
    // Dirigido a negocios concretos: «enviados» son solo sus dueños.
    const dirigido = b.tenantIds?.length ? { tenantId: { in: b.tenantIds } } : {};
    const [sent, read] = await Promise.all([
      this.prisma.user.count({
        where: { isActive: true, role: { in: roleFilter }, ...dirigido },
      }),
      // ALTO #7 (2026-06-12): antes contábamos TODAS las BroadcastRead
      // del broadcast incluyendo lecturas de SUPER_ADMIN/MARKETING que
      // se metieron desde el panel admin para preview → rate inflada
      // (>100% en algunos casos). Ahora filtramos por user.role en el
      // roleFilter para que `read` y `sent` cuenten la misma audiencia.
      this.prisma.broadcastRead.count({
        where: {
          broadcastId: id,
          user: { isActive: true, role: { in: roleFilter }, ...dirigido },
        },
      }),
    ]);

    const pending = Math.max(0, sent - read);
    const rate = sent > 0 ? read / sent : 0;
    return { sent, read, pending, rate, audience: b.audience };
  }

  // -----------------------------------------------------------------------
  // PUBLIC AL USER AUTENTICADO
  // -----------------------------------------------------------------------

  /**
   * Banner activo para mostrar en el panel afiliado. Solo BANNER,
   * isActive=true, dentro de la ventana de vigencia opcional, dirigido al
   * rol del user, y que el user todavía NO descartó.
   */
  async getActiveBannerForUser(user: AuthUser) {
    const now = new Date();
    const audiences = audiencesForRole(user.role);
    if (!audiences.length) return null;

    // Banners ya descartados por este user (BroadcastRead = descartar/cerrar
    // para BANNER, "leído" para LOGIN_POPUP — reusamos el modelo).
    const dismissedIds = await this.prisma.broadcastRead.findMany({
      where: { userId: user.id },
      select: { broadcastId: true },
    });
    const dismissedSet = new Set(dismissedIds.map((r) => r.broadcastId));

    const candidates = await this.prisma.broadcast.findMany({
      where: {
        kind: 'BANNER',
        isActive: true,
        audience: { in: audiences },
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    const visible = candidates.find((b) => !dismissedSet.has(b.id));
    return visible ?? null;
  }

  /**
   * Popup pendiente para el user — el más antiguo que aún no leyó. Solo
   * LOGIN_POPUP, activo, en vigencia, audiencia del rol. Una vez registrada
   * la lectura, este endpoint deja de devolverlo.
   */
  async getPendingLoginPopupForUser(
    user: AuthUser,
    ruta: string | null = null,
    omitir: string[] = [],
  ) {
    const now = new Date();
    const audiences = audiencesForRole(user.role);
    if (!audiences.length) return null;

    const readIds = await this.prisma.broadcastRead.findMany({
      where: { userId: user.id },
      select: { broadcastId: true },
    });
    const readSet = new Set(readIds.map((r) => r.broadcastId));

    const candidates = await this.prisma.broadcast.findMany({
      where: {
        kind: 'LOGIN_POPUP',
        isActive: true,
        audience: { in: audiences },
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });

    const pendientes = candidates.filter(
      (b) =>
        !readSet.has(b.id) &&
        !omitir.includes(b.id) &&
        (!b.tenantIds?.length ||
          (!!user.tenantId && b.tenantIds?.includes(user.tenantId))) &&
        rutaCasa(b.modulo, ruta),
    );
    if (!pendientes.length) return null;

    // Un aviso dirigido a negocios concretos es casi siempre una prueba: sale
    // ya, sin esperar el descanso entre avisos ni su turno en la rotación.
    const dirigido = pendientes.find((b) => b.tenantIds?.length);
    if (dirigido) return dirigido;

    const rotacion = await this.rotacion();

    // Descanso entre avisos. Se mide contra el último popup que esta persona
    // dio por leído: si fue hace poco, hoy no le toca otro.
    if (rotacion.horas > 0) {
      const ultimo = await this.prisma.broadcastRead.findFirst({
        where: { userId: user.id, broadcast: { kind: 'LOGIN_POPUP' } },
        orderBy: { readAt: 'desc' },
        select: { readAt: true },
      });
      if (
        ultimo &&
        now.getTime() - ultimo.readAt.getTime() < rotacion.horas * 3_600_000
      ) {
        return null;
      }
    }

    if (rotacion.modo === 'ALTERNAR' && pendientes.length > 1) {
      const ancho = Math.max(1, rotacion.horas) * 3_600_000;
      const franja = Math.floor(now.getTime() / ancho);
      return pendientes[turno(user.id, franja, pendientes.length)];
    }

    return pendientes[0];
  }

  // -----------------------------------------------------------------------
  // ROTACIÓN (config global, en Setting para no pedir migración)
  // -----------------------------------------------------------------------

  async rotacion(): Promise<RotacionPopups> {
    const row = await this.prisma.setting.findUnique({
      where: { key: CLAVE_ROTACION },
    });
    if (!row) return ROTACION_POR_DEFECTO;
    try {
      const v = JSON.parse(row.value);
      const horas = Number(v?.horas);
      return {
        horas:
          Number.isFinite(horas) && horas >= 0
            ? Math.min(Math.round(horas), MAX_HORAS)
            : ROTACION_POR_DEFECTO.horas,
        modo: v?.modo === 'ALTERNAR' ? 'ALTERNAR' : 'ORDEN',
      };
    } catch {
      // Un valor corrupto no puede dejar el panel sin avisos.
      return ROTACION_POR_DEFECTO;
    }
  }

  async guardarRotacion(user: AuthUser, dto: Partial<RotacionPopups>) {
    if (!puedeGestionar(user)) throw new ForbiddenException();
    const actual = await this.rotacion();
    const horas = Number(dto.horas);
    const valor: RotacionPopups = {
      horas:
        Number.isFinite(horas) && horas >= 0
          ? Math.min(Math.round(horas), MAX_HORAS)
          : actual.horas,
      modo:
        dto.modo === 'ALTERNAR' || dto.modo === 'ORDEN' ? dto.modo : actual.modo,
    };
    await this.prisma.setting.upsert({
      where: { key: CLAVE_ROTACION },
      create: { key: CLAVE_ROTACION, value: JSON.stringify(valor) },
      update: { value: JSON.stringify(valor) },
    });
    return valor;
  }

  /**
   * Upsert idempotente — si ya existe el registro, no falla ni duplica.
   * Para BANNER significa "descartar"; para LOGIN_POPUP significa "leído".
   *
   * Valida audience y vigencia (startsAt/endsAt) antes del upsert: sino
   * un user fuera de audiencia podría poluir `BroadcastRead` y romper la
   * métrica `read/sent` (rate > 100%). Sin ruido: respondemos ok igual
   * para no tener que distinguir "no aplica" de "ya leído" en el cliente.
   */
  async markRead(broadcastId: string, user: AuthUser) {
    const b = await this.prisma.broadcast.findUnique({
      where: { id: broadcastId },
      select: {
        id: true,
        audience: true,
        isActive: true,
        startsAt: true,
        endsAt: true,
        tenantIds: true,
        vecesMax: true,
      },
    });
    if (!b) throw new NotFoundException('Broadcast no encontrado');

    const audiences = audiencesForRole(user.role);
    const inAudience =
      audiences.includes(b.audience) &&
      (!b.tenantIds?.length ||
        (!!user.tenantId && b.tenantIds?.includes(user.tenantId)));
    const now = new Date();
    const inWindow =
      b.isActive &&
      (!b.startsAt || b.startsAt <= now) &&
      (!b.endsAt || b.endsAt >= now);

    if (!inAudience || !inWindow) {
      return { ok: true, skipped: true };
    }

    // Popup de varias veces: cada cierre cuenta una. Solo al llegar al tope
    // se marca leído (y entonces deja de salir y entra en las métricas).
    if ((b.vecesMax ?? 1) > 1) {
      const v = await this.prisma.broadcastVista.upsert({
        where: { broadcastId_userId: { broadcastId, userId: user.id } },
        create: { broadcastId, userId: user.id, veces: 1 },
        update: { veces: { increment: 1 }, ultimaVez: new Date() },
      });
      if (v.veces < b.vecesMax) {
        return { ok: true, veces: v.veces, quedan: b.vecesMax - v.veces };
      }
    }

    await this.prisma.broadcastRead.upsert({
      where: { broadcastId_userId: { broadcastId, userId: user.id } },
      create: { broadcastId, userId: user.id },
      update: {},
    });
    return { ok: true };
  }
}

/**
 * Helper interno — convierte la audience configurada al set de Role del
 * sistema que la satisface. Usado por metricsFor para calcular "sent".
 */
function audienceToRoles(audience: BroadcastAudience): Role[] {
  switch (audience) {
    case 'INFLUENCERS':
      return ['AFFILIATE_INFLUENCER'];
    case 'AMBASSADORS':
      return ['AFFILIATE_AMBASSADOR', 'AFFILIATE_SOCIO'];
    case 'VENDORS':
      return ['AFFILIATE_VENDOR'];
    case 'TENANTS':
      return ['TENANT_OWNER'];
    case 'ALL':
    default:
      return [
        'AFFILIATE_INFLUENCER',
        'AFFILIATE_AMBASSADOR',
        'AFFILIATE_SOCIO',
        'AFFILIATE_VENDOR',
      ];
  }
}
