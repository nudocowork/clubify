import { Module } from '@nestjs/common';
import { FacturacionController } from './facturacion.controller';
import { FacturacionService } from './facturacion.service';

/**
 * Clubify Facturación (POS) en el panel del negocio: acceso por piloto o por
 * lanzamiento oficial, y el pase para abrir el POS. PrismaModule es global.
 */
@Module({
  controllers: [FacturacionController],
  providers: [FacturacionService],
  exports: [FacturacionService],
})
export class FacturacionModule {}
