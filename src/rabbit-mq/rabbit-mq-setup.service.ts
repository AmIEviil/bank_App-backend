import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import * as amqp from 'amqplib';

interface DeadLetterPair {
  dlxName: string;
  dlqName: string;
}

/**
 * Pares DLX/DLQ a declarar en el bootstrap. Segunda entrada agregada en la
 * Tarea 3 para el import de estado de cuenta PDF (CONTRATO.md §3) — nombres
 * fijos, igual que el par de banco-chile (no son variables de entorno).
 */
const DEAD_LETTER_PAIRS: DeadLetterPair[] = [
  { dlxName: 'dlx.banco-chile', dlqName: 'cola-banco-chile.dead' },
  { dlxName: 'dlx.estado-cuenta-pdf', dlqName: 'cola-estado-cuenta-pdf.dead' },
];

@Injectable()
export class RabbitMqSetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RabbitMqSetupService.name);

  /**
   * Declara todos los pares DLX/DLQ reusando una única conexión/canal. Si
   * algo falla (RabbitMQ caído, credenciales, lo que sea) se logea y NO se
   * tumba el arranque de la app — mismo comportamiento que antes de agregar
   * el segundo par.
   */
  async onApplicationBootstrap(): Promise<void> {
    const url = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
    let conn: amqp.Connection | undefined;

    try {
      conn = await amqp.connect(url);
      const ch = await conn.createChannel();

      for (const pair of DEAD_LETTER_PAIRS) {
        await this.declareDeadLetterPair(ch, pair);
      }

      await ch.close();
    } catch (err) {
      // Sólo el mensaje, nunca el objeto de error completo: `amqplib` adjunta
      // la URL de conexión en varias de sus excepciones y `RABBITMQ_URL`
      // lleva usuario y contraseña. Con el error entero, esas credenciales
      // terminaban en el log de arranque cada vez que RabbitMQ no estaba
      // disponible (ronda de fix final, I3).
      this.logger.error(
        `Error configurando colas muertas de RabbitMQ: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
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

  private async declareDeadLetterPair(
    ch: amqp.Channel,
    pair: DeadLetterPair,
  ): Promise<void> {
    await ch.assertExchange(pair.dlxName, 'direct', { durable: true });
    await ch.assertQueue(pair.dlqName, { durable: true });
    await ch.bindQueue(pair.dlqName, pair.dlxName, pair.dlqName);
    this.logger.log(`DLQ lista: exchange=${pair.dlxName}, queue=${pair.dlqName}`);
  }
}
