import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HogarController } from './hogar.controller';
import { HogarService } from './hogar.service';
import { CuentaHogar } from './entities/cuenta-hogar.entity';
import { HogarMesConfig } from './entities/hogar-mes-config.entity';
import { ReservaRetiroHogar } from './entities/reserva-retiro-hogar.entity';
import { MovimientoUsoLibre } from './entities/movimiento-uso-libre.entity';
import { Reserva } from 'src/mercado-pago/entities/reserva.entity';
import { TransactionsModule } from 'src/transactions/transactions.module';
import { CiclosFacturacionModule } from 'src/ciclos-facturacion/ciclos-facturacion.module';
import { SecurityModule } from 'src/security/security.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CuentaHogar,
      HogarMesConfig,
      ReservaRetiroHogar,
      MovimientoUsoLibre,
      Reserva,
    ]),
    TransactionsModule,
    CiclosFacturacionModule,
    SecurityModule,
  ],
  controllers: [HogarController],
  providers: [HogarService],
})
export class HogarModule {}
