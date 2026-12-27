import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';

const TOKEN_HEADER = 'x-estado-cuenta-token';

/**
 * Protege `POST /api/estados-cuenta/ingest`, el endpoint de retorno del
 * worker que parsea el PDF. No es un JWT: es un secreto compartido fijo
 * (`ESTADO_CUENTA_INGEST_TOKEN`), comparado con `timingSafeEqual` para no
 * filtrar el token por temporización.
 *
 * Nunca deja pasar la request si la variable de entorno falta: sería un
 * endpoint de escritura abierto a internet.
 */
@Injectable()
export class IngestTokenGuard implements CanActivate {
  private readonly logger = new Logger(IngestTokenGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const expectedToken = process.env.ESTADO_CUENTA_INGEST_TOKEN;

    if (!expectedToken) {
      this.logger.error(
        'ESTADO_CUENTA_INGEST_TOKEN no está definido: se rechaza el ingest de estado de cuenta.',
      );
      throw new ServiceUnavailableException(
        'Servicio de ingesta de estado de cuenta no configurado.',
      );
    }

    const request = context.switchToHttp().getRequest();
    const receivedToken = request.headers[TOKEN_HEADER];

    if (typeof receivedToken !== 'string' || receivedToken.length === 0) {
      throw new UnauthorizedException('Token de ingesta no proporcionado.');
    }

    if (!this.tokensMatch(expectedToken, receivedToken)) {
      throw new UnauthorizedException('Token de ingesta inválido.');
    }

    return true;
  }

  /**
   * `timingSafeEqual` exige buffers del mismo largo: si difieren, se rechaza
   * sin comparar (comparar largos distintos ya sería una fuga de timing).
   * Nunca logeamos `expected` ni `received`.
   */
  private tokensMatch(expected: string, received: string): boolean {
    const expectedBuffer = Buffer.from(expected);
    const receivedBuffer = Buffer.from(received);

    if (expectedBuffer.length !== receivedBuffer.length) {
      return false;
    }

    return timingSafeEqual(expectedBuffer, receivedBuffer);
  }
}
