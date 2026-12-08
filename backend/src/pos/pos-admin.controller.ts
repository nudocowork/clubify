import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import { SoloPlataformaGuard } from '../common/guards/solo-plataforma.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { PosService } from './pos.service';

class CambiarBody {
  @IsOptional() @IsBoolean() activo?: boolean;
  @IsOptional() @IsIn(['scanner', 'pos']) selloDesde?: 'scanner' | 'pos';
}

/**
 * Master Admin → interruptor de Clubify Facturación por negocio (ficha del
 * negocio). Solo enciende para negocios en Colombia (lo valida el servicio).
 *
 * `SoloPlataformaGuard` además de `@Roles`: un admin de marca blanca también
 * es SUPER_ADMIN, y el POS es un producto de Clubify en pruebas — una marca no
 * debe poder encendérselo a sus negocios.
 */
@UseGuards(SoloPlataformaGuard)
@Controller('admin/facturacion')
export class PosAdminController {
  constructor(private pos: PosService) {}

  @Roles('SUPER_ADMIN')
  @Get('negocios')
  activos() {
    return this.pos.activos();
  }

  @Roles('SUPER_ADMIN')
  @Get('buscar')
  buscar(@Query('q') q?: string) {
    return this.pos.buscar(q ?? '');
  }

  @Roles('SUPER_ADMIN')
  @Get('negocios/:tenantId')
  uno(@Param('tenantId') tenantId: string) {
    return this.pos.uno(tenantId);
  }

  @Roles('SUPER_ADMIN')
  @Put('negocios/:tenantId')
  cambiar(@Param('tenantId') tenantId: string, @Body() body: CambiarBody, @CurrentUser() user: AuthUser) {
    return this.pos.cambiar(tenantId, body, user?.id ?? null);
  }
}
