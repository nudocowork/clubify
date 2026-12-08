import { Body, Controller, ForbiddenException, Get, Param, Post, Put, Query } from '@nestjs/common';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { ROLES_FACTURACION } from './roles-facturacion';
import { Roles } from '../common/decorators/roles.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { FacturacionService } from './facturacion.service';

class PaisDto {
  @Matches(/^[A-Za-z]{2}$/) country!: string;
}

class RolDto {
  /** null = sin acceso al POS. */
  @IsOptional() @IsIn([...ROLES_FACTURACION, null]) rol!: string | null;
}

/**
 * Clubify Facturación desde el panel del negocio. Las reglas de quién entra
 * están en `acceso-facturacion.ts` y se aplican AQUÍ, no solo en el menú:
 * abrir la dirección directa no salta el piloto.
 */
@Controller('facturacion')
export class FacturacionController {
  constructor(private svc: FacturacionService) {}

  /** El selector de producto del panel pregunta esto para pintarse. */
  @Get('acceso')
  @Roles('TENANT_OWNER', 'TENANT_STAFF', 'SUPER_ADMIN')
  acceso(@CurrentUser() user: AuthUser) {
    return this.svc.acceso(this.tid(user));
  }

  /** Confirmar el país: solo el dueño, es dato del negocio. */
  @Post('pais')
  @Roles('TENANT_OWNER', 'SUPER_ADMIN')
  confirmarPais(@CurrentUser() user: AuthUser, @Body() body: PaisDto) {
    return this.svc.confirmarPais(this.tid(user), body.country, 'panel');
  }

  /** Pase para abrir el POS. 403 si el negocio no tiene acceso. */
  @Post('pase')
  @Roles('TENANT_OWNER', 'TENANT_STAFF', 'SUPER_ADMIN')
  pase(@CurrentUser() user: AuthUser) {
    return this.svc.emitirPase(this.tid(user));
  }

  /** Equipo → apartado Facturación: el rol de cada miembro en el POS. */
  @Get('equipo')
  @Roles('TENANT_OWNER', 'SUPER_ADMIN')
  equipo(@CurrentUser() user: AuthUser) {
    return this.svc.equipo(this.tid(user));
  }

  /** Solo el dueño asigna roles (igual que el rol de Fidelización). */
  @Put('equipo/:userId')
  @Roles('TENANT_OWNER', 'SUPER_ADMIN')
  asignarRol(@CurrentUser() user: AuthUser, @Param('userId') userId: string, @Body() body: RolDto) {
    return this.svc.asignarRol(this.tid(user), userId, body.rol ?? null);
  }

  /**
   * Lo llama la ruta del frontend que entrega el POS, por cada archivo. Es
   * pública porque esa ruta no tiene la sesión del usuario (va en un iframe);
   * lo que protege es la firma del pase.
   */
  @Public()
  @Get('verificar')
  async verificar(@Query('pase') pase: string) {
    return { valido: await this.svc.verificarPase(pase) };
  }

  private tid(user: AuthUser): string {
    if (!user?.tenantId) throw new ForbiddenException('Entra desde el panel de un negocio.');
    return user.tenantId;
  }
}
