import { Module } from '@nestjs/common';
import { BancoChileService } from './banco-chile.service';
import { BancoChileController } from './banco-chile.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BancoChile } from './entity/bancoChile.entity';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';

@Module({
  imports: [TypeOrmModule.forFeature([BancoChile])],
  providers: [BancoChileService, NotificacionesGateway],
  controllers: [BancoChileController],
})
export class BancoChileModule {}
