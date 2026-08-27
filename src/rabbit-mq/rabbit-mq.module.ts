import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { RabbitMqService } from './rabbit-mq.service';
import { RabbitMqController } from './rabbit-mq.controller';
import { RabbitMqSetupService } from './rabbit-mq-setup.service';

const rabbitMqUrl =
  process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const rabbitMqQueue = process.env.RABBITMQ_QUEUE || 'cola-banco-chile';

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
    ]),
  ],
  providers: [RabbitMqService, RabbitMqSetupService],
  controllers: [RabbitMqController],
  exports: [RabbitMqService],
})
export class RabbitMqModule {}
