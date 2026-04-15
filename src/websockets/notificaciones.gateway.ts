import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';

@WebSocketGateway({ cors: { origin: '*' } }) // Habilita CORS para que React pueda conectarse
export class NotificacionesGateway {
  @WebSocketServer()
  server: Server;

  // Este método lo llamaremos cuando Python termine su trabajo
  notificarScrapingTerminado(rut: string, mensaje: string) {
    // Emitimos un evento único usando el RUT para que solo lo escuche el usuario correcto
    this.server.emit(`scraping-terminado-${rut}`, {
      status: 'success',
      mensaje: mensaje,
    });
  }
}
