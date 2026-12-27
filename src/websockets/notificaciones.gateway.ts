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

  notificarMfaChallenge(userId: number, sessionId: string) {
    this.server.emit(`mfa-challenge-${userId}`, { sessionId });
  }

  notificarReservasGuardadas(userId: number, resumen: string) {
    this.server.emit(`reservas-guardadas-${userId}`, {
      status: 'success',
      mensaje: resumen,
    });
  }

  notificarGmailSyncTerminado(userId: number, stats: any) {
    this.server.emit(`gmail-sync-finished-${userId}`, {
      status: 'success',
      stats,
    });
  }

  /** Ver CONTRATO.md §5 — emitido al terminar (u ok o fallar) un import de PDF. */
  notificarEstadoCuentaProcesado(userId: number, resumen: unknown) {
    this.server.emit(`estado-cuenta-procesado-${userId}`, resumen);
  }
}
