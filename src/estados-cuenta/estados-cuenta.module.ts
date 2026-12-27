import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CicloFacturacion } from 'src/ciclos-facturacion/entities/ciclo-facturacion.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { User } from 'src/users/entities/user.entity';
import { TarjetaBancaria } from 'src/tarjetas/entities/tarjeta-bancaria.entity';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';
import { RabbitMqModule } from 'src/rabbit-mq/rabbit-mq.module';
import { SecurityModule } from 'src/security/security.module';
import { EstadosCuentaController } from './estados-cuenta.controller';
import { EstadosCuentaService } from './estados-cuenta.service';
import { EstadosCuentaImportService } from './estados-cuenta-import.service';

/**
 * Ingesta y reconciliación del estado de cuenta PDF. La Tarea 3 le agrega el
 * endpoint de subida multipart y el productor de RabbitMQ (`RabbitMqModule`,
 * cliente `RABBITMQ_PDF_SERVICE`) — se mantiene separado de
 * `CiclosFacturacionModule` a propósito, igual que ese módulo evita importar
 * `TransactionsModule`, para no crear dependencias circulares.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CicloFacturacion,
      Transaction,
      DataSource,
      User,
      TarjetaBancaria,
    ]),
    RabbitMqModule,
    SecurityModule,
  ],
  controllers: [EstadosCuentaController],
  providers: [
    EstadosCuentaService,
    EstadosCuentaImportService,
    NotificacionesGateway,
  ],
  exports: [EstadosCuentaService, EstadosCuentaImportService],
})
export class EstadosCuentaModule {}
