import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Transaction } from './entities/transaction.entity';
import { TransactionsService } from './transactions.service';
import { TransactionsController } from './transactions.controller';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Category } from 'src/categories/entities/category.entity';
import { SecurityModule } from 'src/security/security.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Transaction, User, DataSource, Category]),
    SecurityModule,
  ],
  providers: [TransactionsService],
  controllers: [TransactionsController],
  exports: [TransactionsService, TypeOrmModule],
})
export class TransactionsModule {}
