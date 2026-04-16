import { Module } from '@nestjs/common';
import { BancoChileService } from './banco-chile.service';
import { BancoChileController } from './banco-chile.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { User } from 'src/users/entities/user.entity';

@Module({
  imports: [TypeOrmModule.forFeature([DataSource, Transaction, User])],
  providers: [BancoChileService, NotificacionesGateway],
  controllers: [BancoChileController],
})
export class BancoChileModule {}
