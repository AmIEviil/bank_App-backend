import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Category } from 'src/categories/entities/category.entity';
import { DataSourcesModule } from 'src/data-sources/data-sources.module';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { GmailSyncService } from './gmail-sync.service';
import { GmailSyncController } from './gmail-sync.controller';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';

@Module({
  imports: [
    TypeOrmModule.forFeature([Transaction, Category]),
    DataSourcesModule,
  ],
  controllers: [GmailSyncController],
  providers: [GmailSyncService, NotificacionesGateway],
  exports: [GmailSyncService],
})
export class GmailSyncModule {}
