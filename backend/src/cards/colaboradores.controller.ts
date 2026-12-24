import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../common/prisma/prisma.service';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import {
  nuevoCodigoDeColaborador,
  ordenarRanking,
  rangoDelMes,
  type FilaDeRanking,
} from './colaboradores';

class CrearColaborador {
  @IsString() @MinLength(2) @MaxLength(60) nombre!: string;
}

class EditarColaborador {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) nombre?: string;
  @IsOptional() @IsBoolean() activo?: boolean;
}

/**
 * Panel de Colaboradores: alta de empleados con QR personal de registro y el
 * ranking del mes. Ver `colaboradores.ts`.
 *
 * Solo dueño y equipo del negocio: el ranking decide un premio, así que no se
 * abre al rol personalizado ni a «solo pedidos».
 */
@Controller('colaboradores')
@Roles('TENANT_OWNER', 'TENANT_STAFF')
export class ColaboradoresController {
  constructor(private prisma: PrismaService) {}

  private negocio(user: AuthUser): string {
    if (!user.tenantId) throw new ForbiddenException('Sin negocio');
    return user.tenantId;
  }

  private async delNegocio(tenantId: string, id: string) {
    const c = await this.prisma.colaborador.findUnique({ where: { id } });
    if (!c || c.tenantId !== tenantId) throw new NotFoundException('Colaborador');
    return c;
  }

  @Get()
  async ranking(@CurrentUser() user: AuthUser, @Query('mes') mes?: string) {
    const tenantId = this.negocio(user);
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const r = rangoDelMes(mes, t?.timezone);
    const enElMes = { tenantId, issuedAt: { gte: r.desde, lt: r.hasta } };

    const [colaboradores, registros, conTarjeta, totalMes] = await Promise.all([
      this.prisma.colaborador.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.pass.groupBy({
        by: ['colaboradorId'],
        where: { ...enElMes, colaboradorId: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.pass.groupBy({
        by: ['colaboradorId'],
        where: { ...enElMes, colaboradorId: { not: null }, walletInstalledAt: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.pass.count({ where: enElMes }),
    ]);
    const cuenta = (filas: typeof registros, id: string) =>
      filas.find((f) => f.colaboradorId === id)?._count._all ?? 0;

    const filas: FilaDeRanking[] = colaboradores.map((c) => ({
      id: c.id,
      nombre: c.nombre,
      codigo: c.codigo,
      activo: c.activo,
      registros: cuenta(registros, c.id),
      conTarjeta: cuenta(conTarjeta, c.id),
    }));
    const porColaboradores = filas.reduce((s, f) => s + f.registros, 0);
    return {
      mes: r.mes,
      ranking: ordenarRanking(filas),
      // Para que el negocio vea qué parte de sus registros trae el equipo.
      totalDelMes: totalMes,
      sinColaborador: Math.max(0, totalMes - porColaboradores),
    };
  }

  /** Los clientes que registró en el mes: para comprobar antes de premiar. */
  @Get(':id/registros')
  async registros(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('mes') mes?: string,
  ) {
    const tenantId = this.negocio(user);
    await this.delNegocio(tenantId, id);
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const r = rangoDelMes(mes, t?.timezone);
    const pases = await this.prisma.pass.findMany({
      where: { tenantId, colaboradorId: id, issuedAt: { gte: r.desde, lt: r.hasta } },
      orderBy: { issuedAt: 'desc' },
      take: 500,
      select: {
        id: true,
        issuedAt: true,
        walletInstalledAt: true,
        card: { select: { name: true } },
        customer: { select: { fullName: true } },
      },
    });
    return pases.map((p) => ({
      passId: p.id,
      cliente: p.customer?.fullName ?? '',
      tarjeta: p.card?.name ?? '',
      fecha: p.issuedAt,
      agregoLaTarjeta: !!p.walletInstalledAt,
    }));
  }

  @Post()
  async crear(@CurrentUser() user: AuthUser, @Body() body: CrearColaborador) {
    const tenantId = this.negocio(user);
    for (let i = 0; i < 5; i++) {
      const codigo = nuevoCodigoDeColaborador();
      const ya = await this.prisma.colaborador.findUnique({ where: { codigo } });
      if (ya) continue;
      return this.prisma.colaborador.create({
        data: { tenantId, nombre: body.nombre.trim(), codigo },
      });
    }
    throw new Error('No se pudo generar un código único');
  }

  /** Renombrar o dar de baja. No se borra: su historial sigue en el ranking. */
  @Patch(':id')
  async editar(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: EditarColaborador,
  ) {
    const tenantId = this.negocio(user);
    await this.delNegocio(tenantId, id);
    return this.prisma.colaborador.update({
      where: { id },
      data: {
        ...(body.nombre !== undefined ? { nombre: body.nombre.trim() } : {}),
        ...(body.activo !== undefined ? { activo: body.activo } : {}),
      },
    });
  }
}
