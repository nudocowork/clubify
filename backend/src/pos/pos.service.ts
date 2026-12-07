import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';

export type SelloDesde = 'scanner' | 'pos';

export type NegocioPos = {
  tenantId: string;
  nombre: string;
  slug: string;
  estado: string;
  activo: boolean;
  selloDesde: SelloDesde;
  activadoEl: string | null;
};

const CAMPOS_TENANT = { id: true, name: true, brandName: true, slug: true, status: true } as const;

/**
 * Clubify Facturación (POS) — interruptor por negocio (BITACORA 218/219).
 *
 * Hoy solo guarda QUÉ negocios tienen el POS y de dónde quieren el sello.
 * Nada lo lee todavía: el escáner sigue exactamente igual para todos. Cuando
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
    return this.armar(tenant, fila);
  }

  private armar(
    t: { id: string; name: string; brandName: string | null; slug: string; status: string },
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
    };
  }
}
