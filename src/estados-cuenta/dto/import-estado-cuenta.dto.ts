/**
 * Body de `POST /api/estados-cuenta/import` (multipart/form-data).
 *
 * Los campos de texto de un `multipart/form-data` llegan siempre como
 * `string` (o `undefined` si no vienen) — nunca como número — así que
 * `tarjetaId` se parsea a entero en `EstadosCuentaService.importPdf` antes
 * de usarlo. Mismo patrón sin `class-validator` que
 * `IngestEstadoCuentaDto` (el repo no tiene `ValidationPipe` global).
 */
export class ImportEstadoCuentaDto {
  tarjetaId?: string;
  password?: string;
}
