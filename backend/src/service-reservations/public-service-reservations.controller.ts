import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { ServiceReservationsService } from './service-reservations.service';

class PublicBookBody {
  @IsString() serviceId!: string;
  @IsString() startAt!: string; // ISO UTC (de un slot devuelto por /slots)
  @IsString() @MaxLength(120) customerName!: string;
  @IsString() @MaxLength(40) customerPhone!: string;
  @IsOptional() @IsString() @MaxLength(120) customerEmail?: string;
  @IsOptional() @IsString() @MaxLength(40) providerId?: string | null;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
class RescheduleBody {
  @IsString() startAt!: string; // ISO UTC del nuevo slot
}

/**
 * Reserva PÚBLICA de servicios (Fase 3 PDF245 P7). Sin auth. La página
 * `/cita/[slug]` la consume. 404 si el negocio no tiene el módulo activo.
 */
@Controller('public/service-reservations')
export class PublicServiceReservationsController {
  constructor(private svc: ServiceReservationsService) {}

  @Public()
  @Get(':slug')
  info(@Param('slug') slug: string) {
    return this.svc.publicInfo(slug);
  }

  @Public()
  @Get(':slug/slots')
  slots(
    @Param('slug') slug: string,
    @Query('serviceId') serviceId: string,
    @Query('date') date: string,
    @Query('providerId') providerId?: string,
  ) {
    return this.svc.publicSlots(slug, serviceId, date, providerId);
  }

  // 5/min. Reservar crea una cita Y manda un SMS con las credenciales del
  // negocio, asi que sin freno era una pasarela de envios abierta. Los topes de
  // `grow-business` frenan el abuso aunque este limite no aplique todavia
  // -falta `TRUST_PROXY=1`-, pero el limite es lo que impide ademas llenar la
  // agenda de citas basura. Mismo numero que `POST /public/reservations/:slug`.
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post(':slug/book')
  book(@Param('slug') slug: string, @Body() body: PublicBookBody) {
    return this.svc.publicBook(slug, body);
  }

  // ─── Gestión por el cliente (token) — Fase 5 ───
  @Public()
  @Get('manage/:token')
  getByToken(@Param('token') token: string) {
    return this.svc.getByToken(token);
  }

  // ─── Pase de la cita en la wallet — Fase 2 ───
  // Por el `manageToken` (secreto), nunca por el id de la cita: con el id
  // cualquiera bajaría el pase —y el código que activa la tarjeta— de otro.
  // El pase nace como la tarjeta de sellos «en espera» y se convierte en la
  // tarjeta real cuando el negocio lo escanea.

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Get('manage/:token/wallet/apple')
  async walletApple(@Param('token') token: string, @Res() res: Response) {
    const buf = await this.svc.paseAppleDeLaCita(token);
    res.set({
      'Content-Type': 'application/vnd.apple.pkpass',
      'Content-Disposition': 'attachment; filename="cita.pkpass"',
    });
    res.send(buf);
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Get('manage/:token/wallet/google')
  walletGoogle(@Param('token') token: string) {
    return this.svc.paseGoogleDeLaCita(token);
  }

  @Public()
  @Post('manage/:token/cancel')
  cancel(@Param('token') token: string) {
    return this.svc.cancelByToken(token);
  }

  @Public()
  @Post('manage/:token/reschedule')
  reschedule(@Param('token') token: string, @Body() body: RescheduleBody) {
    return this.svc.rescheduleByToken(token, body.startAt);
  }
}
