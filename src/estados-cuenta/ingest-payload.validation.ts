import { BadRequestException } from '@nestjs/common';
import { IngestEstadoCuentaDto } from './dto/ingest-estado-cuenta.dto';

/** `hashArchivo` es un SHA-256 en hexadecimal: 64 caracteres, nada más. */
const SHA256_HEX = /^[0-9a-f]{64}$/i;

/**
 * Validación de forma del body de `POST /api/estados-cuenta/ingest`.
 *
 * `usuarioId` NO se valida acá: `EstadosCuentaService.ingest()` lo revisa
 * antes de entrar a `ingestForKnownUsuario` porque es lo único que decide si
 * hay a quién notificar por socket cuando el import se rechaza (ronda de fix
 * 3, punto 1). Acá se refuerza que además sea un entero positivo.
 *
 * Sobre la confianza en `usuarioId` (ronda de fix final, R27): este endpoint
 * NO puede verificar que el `jobId` sea uno que el backend encoló. El `jobId`
 * lo genera `estados-cuenta-import.service.ts`, se publica a la cola y no se
 * persiste en ningún lado; acá no hay contra qué contrastarlo. La única
 * autoridad del endpoint es el token de ingesta
 * (`ESTADO_CUENTA_INGEST_TOKEN`), igual que en los endpoints del crawler. Lo
 * que sí se puede hacer —y se hace— es achicar la superficie exigiendo la
 * forma exacta de cada campo, sin fingir una garantía de procedencia que no
 * existe. Registrar los jobs emitidos sería un cambio de esquema y queda como
 * decisión del usuario.
 */
export function validateIngestPayloadShape(
  payload: IngestEstadoCuentaDto,
): void {
  if (!payload.jobId || typeof payload.jobId !== 'string') {
    throw new BadRequestException('jobId es obligatorio.');
  }

  if (
    !Number.isInteger(payload.usuarioId) ||
    (payload.usuarioId as number) <= 0
  ) {
    throw new BadRequestException('usuarioId debe ser un entero positivo.');
  }

  if (!payload.hashArchivo || typeof payload.hashArchivo !== 'string') {
    throw new BadRequestException('hashArchivo es obligatorio.');
  }
  if (!SHA256_HEX.test(payload.hashArchivo)) {
    throw new BadRequestException(
      'hashArchivo debe ser un SHA-256 en hexadecimal (64 caracteres).',
    );
  }

  if (
    payload.movimientos !== undefined &&
    payload.movimientos !== null &&
    !Array.isArray(payload.movimientos)
  ) {
    throw new BadRequestException('movimientos debe ser un arreglo.');
  }

  if (!payload.error && !payload.resumen) {
    throw new BadRequestException(
      'resumen es obligatorio cuando no se reporta error.',
    );
  }
}
