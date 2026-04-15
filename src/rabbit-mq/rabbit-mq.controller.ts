import { Controller, Post, Body } from '@nestjs/common';
import { RabbitMqService } from './rabbit-mq.service';

@Controller('rabbitmq') // La ruta base será http://localhost:3000/rabbitmq
export class RabbitMqController {
  constructor(private readonly rabbitMqService: RabbitMqService) {}

  @Post('enviar') // La ruta final será POST http://localhost:3000/rabbitmq/enviar
  enviarMensaje(@Body() body: { rut: string; password: string }) {
    // Extraemos los datos que vengan desde el frontend
    const { rut, password } = body;

    // Llamamos a tu servicio
    return this.rabbitMqService.generarMensaje(rut, password);
  }
}
