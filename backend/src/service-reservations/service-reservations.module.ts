import { Module } from '@nestjs/common';
import { ServiceReservationsService } from './service-reservations.service';
import { ServiceReservationsController } from './service-reservations.controller';
import { PublicServiceReservationsController } from './public-service-reservations.controller';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { WalletModule } from '../wallet/wallet.module';
import { AutomationsModule } from '../automations/automations.module';

@Module({
  // Wallet y Automations por la Fase 2: el pase de la cita (pase en espera) y
  // la bienvenida que sale cuando se convierte en tarjeta.
  imports: [IntegrationsModule, NotificationsModule, WalletModule, AutomationsModule],
  providers: [ServiceReservationsService],
  controllers: [
    ServiceReservationsController,
    PublicServiceReservationsController,
  ],
  exports: [ServiceReservationsService],
})
export class ServiceReservationsModule {}
