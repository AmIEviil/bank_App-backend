import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Transaction } from './entities/transaction.entity';
import { TransactionsService } from './transactions.service';
import { TransactionsController } from './transactions.controller';
import { CreditCardProjectionService } from './credit-card/credit-card-projection.service';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Category } from 'src/categories/entities/category.entity';
import { CargoProgramado } from 'src/cargos-programados/entities/cargo-programado.entity';
import { SecurityModule } from 'src/security/security.module';
import { AiModule } from 'src/ai/ai.module';
import { IndicadoresModule } from 'src/indicadores/indicadores.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Transaction,
      User,
      DataSource,
      Category,
      CargoProgramado,
    ]),
    SecurityModule,
    AiModule,
    IndicadoresModule,
  ],
  providers: [TransactionsService, CreditCardProjectionService],
  controllers: [TransactionsController],
  exports: [TransactionsService, CreditCardProjectionService, TypeOrmModule],
})
export class TransactionsModule {}
