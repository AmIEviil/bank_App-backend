/**
 * Formas del payload `tc-pdf-v1` que emite el parser de PDF y de la respuesta
 * de reconciliación. Ver `CONTRATO.md` §1, §2 y §8 (fuente única de verdad
 * compartida entre las tareas del plan de import de estado de cuenta).
 */

/** Un movimiento del estado de cuenta, tal como lo emite el parser. */
export interface PdfMovimiento {
  recordType: 'credit_card_movement';
  interfaceVersion: 'tc-pdf-v1';
  origen: 'pdf';

  statementType: 'facturados' | 'no_facturados';
  scope: 'nacional' | 'internacional';
  /** dd/mm/yyyy. */
  fechaCompra: string;
  /** dd/mm/yyyy. */
  fechaFacturacion: string;
  descripcion: string;
  cuotas: string;
  cuotaNumero: number;
  cuotaTotal: number;
  valorCuota: number;
  montoTotal: number;
  montoCargo: number;
  currency: string;
  cargoCurrency: string;
  movementKind: 'charge' | 'payment';
  isPayment: boolean;

  codigoReferencia?: string | null;
  operacionId?: string | null;
  montoOperacion?: number | null;
  montoTotalAPagar?: number | null;
  costoFinanciero?: number | null;
  tasaInteres?: number | null;
  lugarOperacion?: string | null;
  seccionPdf?: string | null;
}

export interface ResumenCupos {
  total: number;
  utilizado: number;
  disponible: number;
  avanceEfectivoTotal: number;
  avanceEfectivoUtilizado: number;
}

export interface ResumenChecksum {
  calculado: number;
  declarado: number;
  ok: boolean;
}

export interface ResumenEstadoCuenta {
  emisor: string;
  producto: string;
  tarjeta: string;
  ultimos4: string;
  /** ISO yyyy-mm-dd. */
  fechaEstadoCuenta: string;
  periodoFacturado: { desde: string; hasta: string };
  /** ISO yyyy-mm-dd — fecha límite de pago. */
  pagarHasta: string;
  proximoPeriodo: { desde: string; hasta: string };
  montoTotalFacturado: number;
  montoMinimo: number;
  cupos: ResumenCupos;
  tasas?: Record<string, number>;
  deudaTotalComprometida?: number;
  /** Tabla "VENCIMIENTO PRÓXIMOS 4 MESES": { "2026-09": 750000, … }. */
  proyeccionBanco: Record<string, number>;
  /** Totales A..G para auditar el checksum. */
  totalesSecciones: Record<string, number>;
  checksum: ResumenChecksum;
  /**
   * Filas de la sección anexa `ESTADO DE CUENTA INTERNACIONAL` (USD) que el
   * parser descarta por estar fuera de alcance — CONTRATO.md §2. Son cargos
   * reales del usuario (`ANTHROPIC*`, `TIDAL`, `Pago Dolar TEF`, `VENTA DOLAR
   * A PESOS`): junio trae 5 y julio 3. Opcional porque un worker viejo puede
   * no mandarlo; el reporte lo normaliza a 0.
   */
  movimientosInternacionalesOmitidos?: number;
}

/** Body de `POST /api/estados-cuenta/ingest` — ver `CONTRATO.md` §4. */
export interface IngestEstadoCuentaPayload {
  jobId: string;
  usuarioId: number;
  tarjetaId?: number | null;
  hashArchivo: string;
  resumen?: ResumenEstadoCuenta;
  movimientos?: PdfMovimiento[];
  /** Presente cuando el worker no pudo parsear el PDF. */
  error?: string;
}

/** Una diferencia detectada entre lo que ya había en el portal y el PDF. */
export interface ReconciliacionDiscrepancia {
  descripcion: string;
  campo: string;
  portal?: number | string | null;
  pdf?: number | string | null;
  /**
   * Sólo para `campo: 'valorCuota'`: a cuántas filas de ciclos anteriores de
   * la misma compra se propagó la corrección (fix ronda 1, punto 1). No
   * cuenta la fila que disparó la corrección, sólo las demás.
   */
  filasPropagadas?: number;
}

/** Checksum devuelto en el reporte — incluye los totales por sección (A..G)
 * para poder diagnosticar qué parte del PDF se parseó mal cuando no cuadra
 * (fix ronda 1, punto 4). */
export interface ChecksumReporte extends ResumenChecksum {
  totalesSecciones: Record<string, number>;
}

/** Reporte de reconciliación — ver `CONTRATO.md` §8. Se persiste en `reporte_import`. */
export interface ImportReporte {
  ciclo: string;
  enriquecidas: number;
  insertadas: number;
  soloEnPortal: number;
  discrepancias: ReconciliacionDiscrepancia[];
  checksum: ResumenChecksum;
  proyeccionBanco: Record<string, number>;
  /**
   * Filas del PDF que, tras calzar por descripción, chocaron con
   * `uq_transaction_dedup` al insertar (fix ronda 1, punto 4). No están en
   * CONTRATO.md §8 — es una extensión aprobada en la ronda de fix 1, no una
   * desviación no autorizada.
   */
  duplicadasEnInsercion: number;
  /**
   * Filas del PDF que no calzaron en el ciclo pero cuya compra YA existe en
   * el historial completo de la fuente (otro ciclo). No se insertan: hacerlo
   * duplicaría la compra con el nombre truncado del PDF y partiría su clave
   * de proyección (ronda de fix final, C3). Ver `reconciliacion.insercion.ts`.
   */
  duplicadasEnHistorial: number;
  /**
   * Cargos en USD de la sección internacional anexa que el parser descartó.
   * Se propaga hasta la UI: contar y no mostrar es lo mismo que no contar
   * (ronda de fix final, R29).
   */
  movimientosInternacionalesOmitidos: number;
}

/** Evento emitido cuando el worker reportó un fallo de parseo. */
export interface ImportFallido {
  error: string;
  jobId: string;
}

export type EstadoCuentaProcesadoEvent = ImportReporte | ImportFallido;

/**
 * Forma mínima del archivo que entrega Multer en memoria a través de
 * `FileInterceptor` (sin `storage` configurado, multer usa `MemoryStorage`:
 * no hay `path`/`destination`/`filename`, sólo `buffer`).
 *
 * Deliberadamente NO se usa `Express.Multer.File`: `@types/multer` está
 * declarado en `package.json` como devDependency pero, por instrucción
 * explícita de la Tarea 3, no se instala — sin el paquete ese namespace
 * global no resuelve. Estos son los únicos campos que el import necesita;
 * coinciden con el tipo inline que ya usa `@nestjs/platform-express` en su
 * callback `fileFilter` (ver
 * `node_modules/@nestjs/platform-express/multer/interfaces/multer-options.interface.d.ts`),
 * así que no hay riesgo de desalinearse del shape real que entrega multer.
 */
export interface UploadedPdfFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** Respuesta `202` de `POST /api/estados-cuenta/import` — el ciclo aún no se
 * conoce en este punto, lo determina el parser del worker. */
export interface ImportEstadoCuentaResponse {
  jobId: string;
  ciclo: null;
}
