import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { CargoProgramado } from 'src/cargos-programados/entities/cargo-programado.entity';
import { TarjetaBancaria } from 'src/tarjetas/entities/tarjeta-bancaria.entity';
import { User } from 'src/users/entities/user.entity';
import { CicloFacturacion } from './entities/ciclo-facturacion.entity';
import { CiclosFacturacionService } from './ciclos-facturacion.service';

/**
 * No importa `TransactionsModule`: usa el motor puro de
 * `credit-card-projection.builders` para no crear una dependencia circular
 * con `CreditCardProjectionService`, que sí depende de este módulo.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CicloFacturacion,
      Transaction,
      CargoProgramado,
      TarjetaBancaria,
      User,
    ]),
  ],
  providers: [CiclosFacturacionService],
  exports: [CiclosFacturacionService, TypeOrmModule],
})
export class CiclosFacturacionModule {}
