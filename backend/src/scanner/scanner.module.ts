import { Module } from '@nestjs/common';
import { ScannerService } from './scanner.service';
import { ScannerController } from './scanner.controller';
import { ReservationsModule } from '../reservations/reservations.module';
import { CuponeraModule } from '../cuponera/cuponera.module';
import { ConveniosModule } from '../convenios/convenios.module';
import { ClubModule } from '../club/club.module';
import { ServiceReservationsModule } from '../service-reservations/service-reservations.module';
import { StampsModule } from '../stamps/stamps.module';

@Module({
  // ServiceReservations + Stamps por la Fase 2 de citas: el pase de la cita se
  // convierte en tarjeta y se le suma el sello de la visita.
  imports: [
    ReservationsModule,
    CuponeraModule,
    ConveniosModule,
    ClubModule,
    ServiceReservationsModule,
    StampsModule,
  ],
  providers: [ScannerService],
  controllers: [ScannerController],
})
export class ScannerModule {}
