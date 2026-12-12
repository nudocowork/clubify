import { Body, Controller, Get, Header, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { DeliveryStatus } from '@prisma/client';
import { Public } from '../common/decorators/public.decorator';
import { DeliveryService, ESTADOS_DEL_REPARTIDOR } from './delivery.service';

class EstadoBody {
  @IsIn(ESTADOS_DEL_REPARTIDOR)
  status!: DeliveryStatus;
}

class ChatBody {
  @IsString() @MinLength(1) @MaxLength(1000) body!: string;
}

/**
 * La «app» del domiciliario: una página abierta con su ENLACE PERSONAL, sin
 * cuenta ni contraseña (ver `enlace-del-repartidor.ts`). El token del enlace
 * es la credencial: todo se acota a la moto dueña del token, y un token que no
 * sirve da siempre el mismo 404.
 *
 * `no-store`: son nombres, teléfonos y direcciones de clientes. Ningún proxy
 * ni la caché del navegador debe guardarlos.
 */
@Controller('public/repartidor')
export class RepartidorController {
  constructor(private svc: DeliveryService) {}

  // La pantalla consulta cada 20 s: 60 por minuto deja margen para dos
  // pestañas abiertas sin abrir la puerta a probar enlaces en masa (que de
  // todas formas son 256 bits aleatorios).
  @Get(':token')
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Header('Cache-Control', 'no-store')
  ver(@Param('token') token: string) {
    return this.svc.getRepartidor(token);
  }

  @Post(':token/domicilios/:id/estado')
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Header('Cache-Control', 'no-store')
  estado(@Param('token') token: string, @Param('id') id: string, @Body() body: EstadoBody) {
    return this.svc.repartidorCambiaEstado(token, id, body.status);
  }

  @Get(':token/domicilios/:id/chat')
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Header('Cache-Control', 'no-store')
  chatList(@Param('token') token: string, @Param('id') id: string) {
    return this.svc.repartidorChatList(token, id);
  }

  @Post(':token/domicilios/:id/chat')
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Header('Cache-Control', 'no-store')
  chatPost(@Param('token') token: string, @Param('id') id: string, @Body() body: ChatBody) {
    return this.svc.repartidorChatPost(token, id, body.body);
  }
}
