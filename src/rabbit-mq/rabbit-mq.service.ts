import { Injectable, Inject, Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';

/**
 * Forma exacta del mensaje `procesar_estado_cuenta` — ver CONTRATO.md §3.
 * `tarjetaId` y `password` son `null`, no `undefined`, cuando no aplican: es
 * lo que cruza por RabbitMQ (se serializa a JSON) y lo que el worker espera.
 */
export interface ProcesarEstadoCuentaPayload {
  jobId: string;
  usuarioId: number;
  tarjetaId: number | null;
  hashArchivo: string;
  password: string | null;
  archivoBase64: string;
}

@Injectable()
export class RabbitMqService {
  private readonly logger = new Logger(RabbitMqService.name);

  constructor(
    @Inject('RABBITMQ_SERVICE')
    private readonly client: ClientProxy,
    @Inject('RABBITMQ_PDF_SERVICE')
    private readonly pdfClient: ClientProxy,
  ) {}

  generarMensaje(rut: string, password: string) {
    const payload = {
      rut,
      password,
    };

    // 'procesar_transaccion' es el patrón del mensaje (útil para que el consumidor sepa qué hacer)
    this.client.emit('procesar_transaccion', payload);

    return { status: 'Mensaje enviado a cola-banco-chile', data: payload };
  }

  /**
   * Encola el PDF del estado de cuenta para que el worker Python lo parsee
   * (CONTRATO.md §3). El log de esta llamada NUNCA incluye `archivoBase64`
   * ni `password`: se listan los campos seguros a mano en vez de pasarle el
   * objeto entero al logger, para no depender de que nadie olvide
   * serializarlo completo más adelante.
   */
  emitirProcesarEstadoCuenta(payload: ProcesarEstadoCuentaPayload): void {
    this.logger.log(
      `Encolando estado de cuenta jobId=${payload.jobId} usuario=${payload.usuarioId} ` +
        `tarjetaId=${payload.tarjetaId ?? 'auto'} hash=${payload.hashArchivo}`,
    );

    this.pdfClient.emit('procesar_estado_cuenta', payload);
  }
}
