import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { esColombia } from '../facturacion/acceso-facturacion';

export type SelloDesde = 'scanner' | 'pos';

export type NegocioPos = {
  tenantId: string;
  nombre: string;
  slug: string;
  estado: string;
  activo: boolean;
  selloDesde: SelloDesde;
  activadoEl: string | null;
  /** `Tenant.country` (ISO alfa-2). */
  pais: string | null;
  /** Solo Colombia por ahora: fuera de CO el interruptor no enciende. */
  disponible: boolean;
};

const CAMPOS_TENANT = { id: true, name: true, brandName: true, slug: true, status: true, country: true } as const;

/**
 * Clubify Facturación (POS) — interruptor por negocio (BITACORA 218/219, 234).
 *
 * `activo` es EL interruptor de Facturación: lo lee la regla de acceso
 * (`facturacion/acceso-facturacion.ts`) y se enciende a mano desde la ficha del
 * negocio en Master Admin, solo para negocios en Colombia (ESPECIFICACION §13).
 * `selloDesde` todavía no lo lee nadie: el escáner sigue igual para todos. Cuando
 * el POS sume sellos, la regla es que solo cambie si `activo && selloDesde
 * === 'pos'` — una sola vía suma, o la misma compra contaría dos veces.
 */
@Injectable()
export class PosService {
  constructor(private prisma: PrismaService) {}

  /** Negocios con el POS encendido. */
  async activos(): Promise<NegocioPos[]> {
    const filas = await this.prisma.posNegocio.findMany({
      where: { activo: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (!filas.length) return [];
    const tenants = await this.prisma.tenant.findMany({
      where: { id: { in: filas.map((f) => f.tenantId) } },
      select: CAMPOS_TENANT,
    });
    const porId = new Map(tenants.map((t) => [t.id, t]));
    return filas
      .filter((f) => porId.has(f.tenantId))
      .map((f) => this.armar(porId.get(f.tenantId)!, f));
  }

  /** Estado de Facturación de un negocio (ficha del negocio en Master Admin). */
  async uno(tenantId: string): Promise<NegocioPos> {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: CAMPOS_TENANT });
    if (!tenant) throw new NotFoundException('Ese negocio no existe.');
    const fila = await this.prisma.posNegocio.findUnique({ where: { tenantId } });
    return this.armar(tenant, fila);
  }

  /** Busca negocios por nombre o slug para encenderles el POS. */
  async buscar(q: string): Promise<NegocioPos[]> {
    const texto = q.trim();
    if (texto.length < 2) return [];
    const tenants = await this.prisma.tenant.findMany({
      where: {
        OR: [
          { name: { contains: texto, mode: 'insensitive' } },
          { brandName: { contains: texto, mode: 'insensitive' } },
          { slug: { contains: texto, mode: 'insensitive' } },
        ],
      },
      select: CAMPOS_TENANT,
      orderBy: { name: 'asc' },
      take: 15,
    });
    if (!tenants.length) return [];
    const filas = await this.prisma.posNegocio.findMany({
      where: { tenantId: { in: tenants.map((t) => t.id) } },
    });
    const porId = new Map(filas.map((f) => [f.tenantId, f]));
    return tenants.map((t) => this.armar(t, porId.get(t.id) ?? null));
  }

  async cambiar(
    tenantId: string,
    cambios: { activo?: boolean; selloDesde?: string },
    userId: string | null,
  ): Promise<NegocioPos> {
    if (cambios.selloDesde !== undefined && cambios.selloDesde !== 'scanner' && cambios.selloDesde !== 'pos') {
      throw new BadRequestException('selloDesde debe ser «scanner» o «pos».');
    }
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: CAMPOS_TENANT });
    if (!tenant) throw new NotFoundException('Ese negocio no existe.');
    // Solo Colombia por ahora (decisión de Jhon). Apagar sí se puede siempre.
    if (cambios.activo === true && !esColombia(tenant.country)) {
      throw new BadRequestException('Clubify Facturación solo está disponible para negocios en Colombia.');
    }

    const data = {
      ...(cambios.activo !== undefined ? { activo: cambios.activo } : {}),
      ...(cambios.selloDesde !== undefined ? { selloDesde: cambios.selloDesde } : {}),
      ...(cambios.activo ? { activadoPor: userId } : {}),
    };
    const fila = await this.prisma.posNegocio.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: data,
    });
    if (cambios.activo === true) {
      // Tenant.country vale «CO» por defecto: al encender, quien activa está
      // confirmando que el negocio es colombiano. Queda anotado.
      await this.prisma.paisConfirmado
        .upsert({
          where: { tenantId },
          create: { tenantId, country: 'CO', origen: 'admin' },
          update: { country: 'CO', origen: 'admin', confirmadoEl: new Date() },
        })
        .catch(() => undefined);
    }
    return this.armar(tenant, fila);
  }

  private armar(
    t: { id: string; name: string; brandName: string | null; slug: string; status: string; country: string | null },
    f: { activo: boolean; selloDesde: string; updatedAt: Date } | null,
  ): NegocioPos {
    return {
      tenantId: t.id,
      nombre: t.brandName?.trim() || t.name,
      slug: t.slug,
      estado: String(t.status),
      activo: f?.activo ?? false,
      selloDesde: f?.selloDesde === 'pos' ? 'pos' : 'scanner',
      activadoEl: f?.activo ? f.updatedAt.toISOString() : null,
      pais: t.country ?? null,
      disponible: esColombia(t.country),
    };
  }
}
