import {
  PdfMovimiento,
  ResumenEstadoCuenta,
} from '../estados-cuenta.types';

/**
 * Body de `POST /api/estados-cuenta/ingest`.
 *
 * El repo no tiene `class-validator` instalado ni un `ValidationPipe` global
 * (ver `banco-chile/dto` y `mercado-pago/dto` para el mismo patrón de clase
 * plana). La validación de forma se hace a mano en
 * `EstadosCuentaService.validatePayloadShape`, igual que el resto del código
 * de ingesta de crawlers.
 */
export class IngestEstadoCuentaDto {
  jobId!: string;
  usuarioId!: number;
  tarjetaId?: number | null;
  hashArchivo!: string;
  resumen?: ResumenEstadoCuenta;
  movimientos?: PdfMovimiento[];
  error?: string;
}
