import {
  Module,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import * as amqp from 'amqplib';

const MAIN_QUEUE = 'cola-mercadopago';
const DLX_NAME = 'dlx.mercadopago';
const DLQ_NAME = 'cola-mercadopago.dead';

@Injectable()
export class RabbitMqMercadoPagoSetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RabbitMqMercadoPagoSetupService.name);

  async onApplicationBootstrap(): Promise<void> {
    const url = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
    let conn: amqp.Connection | undefined;

    try {
      conn = await amqp.connect(url);
      const ch = await conn.createChannel();

      await ch.assertExchange(DLX_NAME, 'direct', { durable: true });
      await ch.assertQueue(DLQ_NAME, { durable: true });
      await ch.bindQueue(DLQ_NAME, DLX_NAME, DLQ_NAME);

      await ch.close();
      this.logger.log(
        `DLQ MercadoPago lista: exchange=${DLX_NAME}, queue=${DLQ_NAME}`,
      );
    } catch (err) {
      this.logger.error('Error configurando DLQ MercadoPago', err);
    } finally {
      if (conn) {
        try {
          await conn.close();
        } catch {
          /* ignore */
        }
      }
    }
  }
}

const rabbitMqUrl =
  process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';

@Module({
  imports: [
    ClientsModule.register([
      {
        name: 'RABBITMQ_MERCADOPAGO_SERVICE',
        transport: Transport.RMQ,
        options: {
          urls: [rabbitMqUrl],
          queue: MAIN_QUEUE,
          queueOptions: {
            durable: true,
            deadLetterExchange: DLX_NAME,
            deadLetterRoutingKey: DLQ_NAME,
          },
        },
      },
    ]),
  ],
  providers: [RabbitMqMercadoPagoSetupService],
  exports: [ClientsModule],
})
export class RabbitMqMercadoPagoModule {}
