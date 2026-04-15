import { Injectable, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';

@Injectable()
export class RabbitMqService {
  constructor(
    @Inject('RABBITMQ_SERVICE')
    private readonly client: ClientProxy,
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
}
