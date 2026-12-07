import { Module } from '@nestjs/common';
import { PosService } from './pos.service';
import { PosAdminController } from './pos-admin.controller';

/**
 * Clubify Facturación (POS). Por ahora solo el interruptor por negocio; el
 * POS en sí es el prototipo de Jhon (`pos-prototipo/`), que no tiene backend.
 * PrismaModule es global; auth y roles son guards globales.
 */
@Module({
  controllers: [PosAdminController],
  providers: [PosService],
  exports: [PosService],
})
export class PosModule {}
