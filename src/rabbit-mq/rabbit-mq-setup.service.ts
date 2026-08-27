import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import * as amqp from 'amqplib';

const DLX_NAME = 'dlx.banco-chile';
const DLQ_NAME = 'cola-banco-chile.dead';

@Injectable()
export class RabbitMqSetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RabbitMqSetupService.name);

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
      this.logger.log(`DLQ lista: exchange=${DLX_NAME}, queue=${DLQ_NAME}`);
    } catch (err) {
      this.logger.error('Error configurando DLQ de RabbitMQ', err);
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
