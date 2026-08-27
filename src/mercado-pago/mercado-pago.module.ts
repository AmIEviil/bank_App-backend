import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MercadoPagoController } from './mercado-pago.controller';
import { MercadoPagoService } from './mercado-pago.service';
import { Reserva } from './entities/reserva.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { User } from 'src/users/entities/user.entity';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';
import { RabbitMqMercadoPagoModule } from './rabbit-mq-mercadopago.module';
import { SecurityModule } from 'src/security/security.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Reserva, DataSource, User]),
    RabbitMqMercadoPagoModule,
    SecurityModule,
  ],
  controllers: [MercadoPagoController],
  providers: [MercadoPagoService, NotificacionesGateway],
})
export class MercadoPagoModule {}
