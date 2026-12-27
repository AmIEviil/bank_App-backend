import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { RabbitMqService } from './rabbit-mq.service';
import { RabbitMqController } from './rabbit-mq.controller';
import { RabbitMqSetupService } from './rabbit-mq-setup.service';

const rabbitMqUrl =
  process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const rabbitMqQueue = process.env.RABBITMQ_QUEUE || 'cola-banco-chile';
// Segunda cola: import de estado de cuenta PDF (Tarea 3, CONTRATO.md §3).
const rabbitMqQueuePdf =
  process.env.RABBITMQ_QUEUE_PDF || 'cola-estado-cuenta-pdf';

@Module({
  imports: [
    ClientsModule.register([
      {
        name: 'RABBITMQ_SERVICE',
        transport: Transport.RMQ,
        options: {
          urls: [rabbitMqUrl],
          queue: rabbitMqQueue,
          queueOptions: {
            durable: true,
            deadLetterExchange: 'dlx.banco-chile',
            deadLetterRoutingKey: 'cola-banco-chile.dead',
          },
        },
      },
      {
        name: 'RABBITMQ_PDF_SERVICE',
        transport: Transport.RMQ,
        options: {
          urls: [rabbitMqUrl],
          queue: rabbitMqQueuePdf,
          queueOptions: {
            durable: true,
            deadLetterExchange: 'dlx.estado-cuenta-pdf',
            deadLetterRoutingKey: 'cola-estado-cuenta-pdf.dead',
          },
        },
      },
    ]),
  ],
  providers: [RabbitMqService, RabbitMqSetupService],
  controllers: [RabbitMqController],
  exports: [RabbitMqService],
})
export class RabbitMqModule {}
