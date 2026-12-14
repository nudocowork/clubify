import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';

export type AdicionalDto = {
  name: string;
  price: number;
  isActive?: boolean;
};

@Injectable()
export class AdicionalesService {
  constructor(private prisma: PrismaService) {}

  private tid(user: AuthUser, override?: string) {
    if (user.role === 'SUPER_ADMIN') {
      if (!override) throw new ForbiddenException('tenantId required');
      return override;
    }
    if (!user.tenantId) throw new ForbiddenException();
    return user.tenantId;
  }

  list(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    return this.prisma.adicional.findMany({
      where: { tenantId: tid },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async create(user: AuthUser, dto: AdicionalDto, override?: string) {
    const tid = this.tid(user, override);
    const last = await this.prisma.adicional.findFirst({
      where: { tenantId: tid },
      orderBy: { position: 'desc' },
    });
    return this.prisma.adicional.create({
      data: {
        tenantId: tid,
        name: dto.name,
        price: dto.price,
        isActive: dto.isActive ?? true,
        position: (last?.position ?? -1) + 1,
      },
    });
  }

  /**
   * Los extras del producto que salieron de este adicional.
   *
   * Al marcar un adicional en un producto se COPIA como extra (nombre y precio),
   * sin guardar de dónde vino. Por eso editar la biblioteca no movía nada: Konys
   * subió «Agranda tu cono XXL» a 16.000 y sus 19 productos siguieron a 12.000
   * (2026-12-14). La copia se reconoce igual que la reconoce el editor del
   * producto para marcarla con ✓: mismo nombre y mismo precio, en el mismo
   * negocio. El precio también cuenta porque hay negocios con dos adicionales
   * del mismo nombre a distinto precio (Extreme House, «Papas Enchuladas»).
   */
  private copiasEnProductos(a: { tenantId: string; name: string; price: unknown }) {
    return {
      product: { tenantId: a.tenantId },
      name: a.name,
      price: a.price as any,
    };
  }

  async update(user: AuthUser, id: string, dto: Partial<AdicionalDto>) {
    const a = await this.prisma.adicional.findUnique({ where: { id } });
    if (!a) throw new NotFoundException();
    if (user.role !== 'SUPER_ADMIN' && a.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    const cambios: { name?: string; price?: number; isAvailable?: boolean } = {};
    if (dto.name !== undefined && dto.name !== a.name) cambios.name = dto.name;
    if (dto.price !== undefined && Number(dto.price) !== Number(a.price)) cambios.price = dto.price;
    if (dto.isActive !== undefined && dto.isActive !== a.isActive) cambios.isAvailable = dto.isActive;

    if (Object.keys(cambios).length === 0) {
      const actualizado = await this.prisma.adicional.update({ where: { id }, data: dto });
      return { ...actualizado, productosActualizados: 0 };
    }
    // El filtro se arma con los valores de ANTES de guardar.
    const copias = this.copiasEnProductos(a);
    const [actualizado, enProductos] = await this.prisma.$transaction([
      this.prisma.adicional.update({ where: { id }, data: dto }),
      this.prisma.productExtra.updateMany({ where: copias, data: cambios }),
    ]);
    return { ...actualizado, productosActualizados: enProductos.count };
  }

  async remove(user: AuthUser, id: string) {
    const a = await this.prisma.adicional.findUnique({ where: { id } });
    if (!a) throw new NotFoundException();
    if (user.role !== 'SUPER_ADMIN' && a.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    // Borrarlo de la biblioteca lo quita también de los productos: si no, el
    // cliente lo seguía pidiendo en un producto donde el negocio ya no lo ve
    // en la lista de adicionales para quitarlo.
    const copias = this.copiasEnProductos(a);
    const [, enProductos] = await this.prisma.$transaction([
      this.prisma.adicional.delete({ where: { id } }),
      this.prisma.productExtra.deleteMany({ where: copias }),
    ]);
    return { ok: true, productosActualizados: enProductos.count };
  }

  async reorder(user: AuthUser, ids: string[]) {
    const tid = user.role === 'SUPER_ADMIN' ? null : user.tenantId;
    await this.prisma.$transaction(
      ids.map((id, position) =>
        this.prisma.adicional.updateMany({
          where: { id, ...(tid ? { tenantId: tid } : {}) },
          data: { position },
        }),
      ),
    );
    return { ok: true };
  }
}
