import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  BroadcastAudience,
  BroadcastKind,
} from '@prisma/client';
import {
  BroadcastsService,
  CreateBroadcastDto,
  ListBroadcastFilters,
  RotacionPopups,
  UpdateBroadcastDto,
} from './broadcasts.service';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';

@Controller('admin/broadcasts')
// MARKETING también (solo el de Clubify: lo remata el servicio).
@Roles('SUPER_ADMIN', 'MARKETING')
export class BroadcastsAdminController {
  constructor(private svc: BroadcastsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query('kind') kind?: string,
    @Query('audience') audience?: string,
    @Query('isActive') isActive?: string,
  ) {
    const filters: ListBroadcastFilters = {};
    if (kind === 'BANNER' || kind === 'LOGIN_POPUP') {
      filters.kind = kind as BroadcastKind;
    }
    if (
      audience === 'ALL' ||
      audience === 'INFLUENCERS' ||
      audience === 'AMBASSADORS' ||
      audience === 'VENDORS' ||
      audience === 'TENANTS'
    ) {
      filters.audience = audience as BroadcastAudience;
    }
    if (isActive === 'true') filters.isActive = true;
    if (isActive === 'false') filters.isActive = false;
    return this.svc.list(user, filters);
  }

  // OJO CON EL ORDEN: esta ruta va antes que `@Get(':id')`. Nest resuelve por
  // orden de declaración, y ahí abajo `rotacion` entraría como si fuera el id
  // de una pieza (404 permanente).
  @Get('rotacion')
  rotacion() {
    return this.svc.rotacion();
  }

  @Put('rotacion')
  guardarRotacion(
    @CurrentUser() user: AuthUser,
    @Body() body: Partial<RotacionPopups>,
  ) {
    return this.svc.guardarRotacion(user, body);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.get(user, id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: CreateBroadcastDto) {
    return this.svc.create(user, body);
  }

  @Patch(':id/disable')
  disable(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.disable(user, id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: UpdateBroadcastDto,
  ) {
    return this.svc.update(user, id, body);
  }

  @Get(':id/metrics')
  metrics(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.metricsFor(user, id);
  }
}

@Controller('broadcasts')
@Roles(
  'SUPER_ADMIN',
  'MARKETING',
  'TENANT_OWNER',
  'TENANT_STAFF',
  'AFFILIATE_INFLUENCER',
  'AFFILIATE_AMBASSADOR',
  'AFFILIATE_VENDOR',
  'AFFILIATE_SOCIO',
)
export class BroadcastsPublicController {
  constructor(private svc: BroadcastsService) {}

  @Get('banner')
  banner(@CurrentUser() user: AuthUser) {
    return this.svc.getActiveBannerForUser(user);
  }

  @Get('login-popup')
  loginPopup(
    @CurrentUser() user: AuthUser,
    @Query('ruta') ruta?: string,
    @Query('omitir') omitir?: string,
  ) {
    // ruta: la página en la que está la persona; los popups con módulo solo
    // salen ahí. omitir: los de varias veces que ya cerró en esta sesión.
    return this.svc.getPendingLoginPopupForUser(
      user,
      ruta?.slice(0, 200) ?? null,
      (omitir ?? '').split(',').filter(Boolean).slice(0, 50),
    );
  }

  @Post(':id/read')
  markRead(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.markRead(id, user);
  }
}
