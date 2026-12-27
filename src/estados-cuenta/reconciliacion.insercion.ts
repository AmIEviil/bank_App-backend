import { normalizeDescription } from 'src/transactions/credit-card/credit-card.utils';
import { PdfMovimiento } from './estados-cuenta.types';
import {
  descriptionsMatch,
  MIN_PREFIX_MATCH_LENGTH,
  PurchaseSiblingRow,
} from './reconciliacion';

/**
 * Segunda pasada, previa a insertar (ronda de fix final, C3).
 *
 * `reconcileMovimientos` sólo ve el ciclo que se está importando: lo que no
 * calza ahí cae en `toInsert`. Insertar esa fila tal cual, con la
 * `descripcion` del PDF, rompe las dos redes que quedaban:
 *
 * - **`uq_transaction_dedup`** compara `nombreComercio` EXACTO. El PDF trunca
 *   el nombre de comercio a 23 caracteres y el portal no, así que
 *   `MERCADOPAGO*TALLERESNOR` ≠ `MERCADOPAGO*TALLERESNORLA`: el índice no
 *   dispara y queda un duplicado real en Movimientos. En el estado de agosto
 *   hay seis descripciones cortadas justo a 23 (`MERCADOPAGO*BUENATIENDA`, dos
 *   veces en 02/03; `MERCADOPAGO*ALMACENSOLA`; `HELP.STREAM.COM HELP.ST`;
 *   `EL ALMACEN DE MONTEALTO`; `RSTO PARRILLA P.NORTE K`).
 * - **`buildPurchaseKey`** (`credit-card-projection.builders.ts`) agrupa una
 *   compra en cuotas a lo largo de los meses con
 *   `normalizeDescription(nombreComercio)`. Una compra con un mes venido del
 *   PDF (truncado) y otros del crawler (completo) genera DOS claves, no se
 *   consolida, y cada mitad proyecta sus cuotas restantes: doble conteo. Basta
 *   que el reconciliador falle un solo mes para partir la compra para siempre.
 */

/** Fila que sí se va a insertar, con el `nombreComercio` ya resuelto. */
export interface ResolvedInsert {
  movimiento: PdfMovimiento;
  /**
   * Nombre a persistir en `Transaction.nombreComercio`. Es el nombre COMPLETO
   * del historial cuando la descripción del PDF resulta ser una truncación de
   * él; si no, la descripción del PDF tal cual.
   */
  nombreComercio: string;
}

export interface InsertionPlan {
  inserts: ResolvedInsert[];
  /**
   * Filas descartadas: la compra ya existe en el historial de la fuente
   * (cualquier ciclo). No se insertan y se cuentan aparte en el reporte.
   */
  yaEnHistorial: PdfMovimiento[];
}

/** `valorCuota` del PDF en la misma forma que lo guarda el historial. */
function pdfValorCuota(movimiento: PdfMovimiento): number {
  return Math.round(Math.abs(Number(movimiento.valorCuota) || 0));
}

/**
 * Identidad de una COMPRA (no de una fila) en el historial:
 * descripción (con el calce por prefijo de {@link descriptionsMatch}) +
 * `cuotaTotal` + `fechaCompra` + `valorCuota`.
 *
 * `valorCuota` NO es opcional (regresión detectada en la re-revisión de la
 * ronda de fix final). Sin él, esta pasada quedaba estrictamente **más
 * agresiva** que `uq_transaction_dedup` —que sí incluye `monto`— y descartaba
 * filas que la base habría aceptado. Caso real, presente en los tres estados
 * del usuario: el 09/02/26 hay DOS `FRUTA.COM CL FRUTA` en `07/12`, con
 * `codigoReferencia` 210810000905 y 210810000906, misma `fechaCompra` y mismo
 * `cuotaTotal`, pero $45.500 y $11.990 (compras de $546.000 y $143.880). Son
 * dos compras distintas. Si el crawler capturó una y el PDF trae la otra —que
 * es el caso NORMAL: una fila llega acá justamente porque el portal no la
 * tenía— sin esta condición la segunda se descartaba en silencio como
 * "duplicada en historial" y no entraba nunca. El import por PDF existe para
 * tapar exactamente ese hueco.
 *
 * `cuotaNumero`, en cambio, sí queda deliberadamente fuera.
 * `uq_transaction_dedup` es `(usuario, fuente, fecha, nombreComercio, monto,
 * tipoOperacion)` y, para una compra en cuotas, ninguno de esos campos varía
 * entre cuotas: `Transaction.fecha` es la fecha de compra, `nombreComercio` es
 * el mismo y `monto` es el `valorCuota` (también el mismo mes a mes). O sea:
 * la base sólo puede sostener UNA fila por compra en cuotas, y el número de
 * cuota vive en `rawData`. Agregar `valorCuota` no reabre esa duplicación
 * —es constante entre las cuotas de una misma compra—: sólo deja de fusionar
 * dos compras distintas. La identidad de acá queda así alineada con
 * `uq_transaction_dedup` campo por campo.
 */
function purchaseAlreadyInHistory(
  movimiento: PdfMovimiento,
  historyRows: PurchaseSiblingRow[],
): boolean {
  const fechaCompra = movimiento.fechaCompra;
  if (!fechaCompra) {
    return false;
  }
  const valorCuota = pdfValorCuota(movimiento);

  return historyRows.some(
    (row) =>
      Boolean(row.fechaCompra) &&
      row.fechaCompra === fechaCompra &&
      row.cuotaTotal === movimiento.cuotaTotal &&
      Math.round(row.valorCuota) === valorCuota &&
      descriptionsMatch(row.descripcion, movimiento.descripcion),
  );
}

/** Descripciones del historial que extienden estrictamente a `normalizedPdf`. */
function collectCompletions(
  normalizedPdf: string,
  historyRows: PurchaseSiblingRow[],
): Set<string> {
  const completions = new Set<string>();
  for (const row of historyRows) {
    const normalizedRow = normalizeDescription(row.descripcion);
    if (
      normalizedRow.length > normalizedPdf.length &&
      normalizedRow.startsWith(normalizedPdf)
    ) {
      completions.add(row.descripcion);
    }
  }
  return completions;
}

/**
 * Nombre completo del comercio si el historial lo tiene y la descripción del
 * PDF es una truncación suya.
 *
 * Se busca en dos capas, de la evidencia más fuerte a la más débil:
 *
 * 1. Filas del historial que comparten `cuotaTotal` y `fechaCompra` con la del
 *    PDF. Es la misma compra del mismo día en la misma cantidad de cuotas
 *    —caso `FRUTA.COM CL FRUTA` 07/12 del 09/02/26, dos compras del mismo
 *    comercio que sólo se distinguen por `valorCuota`—: si ahí hay un nombre
 *    completo, es el de este comercio y no hay nada que adivinar.
 * 2. Si esa capa no resuelve, todo el historial. El nombre de comercio es
 *    propiedad del comercio, no de una compra concreta: una compra NUEVA de
 *    `MERCADOPAGO*TALLERESNOR` en otra fecha tiene que poder completarse con
 *    el `MERCADOPAGO*TALLERESNORLA` que el crawler ya guardó, o nace partida
 *    de la clave de proyección — que es justamente el defecto C3. Por eso NO
 *    se filtra por `fechaCompra`/`cuotaTotal` de entrada: eso dejaría la
 *    completación sin efecto en el caso más común.
 *
 * En ambas capas se exige que la completación sea **única**: si dos comercios
 * del historial empiezan igual, extenderlo sería inventar a cuál pertenece la
 * fila, y se deja la descripción del PDF intacta. El mínimo de
 * {@link MIN_PREFIX_MATCH_LENGTH} es el mismo que usa `descriptionsMatch`:
 * evita que un nombre corto "se complete" con cualquier cosa que empiece igual.
 */
function resolveFullMerchantName(
  movimiento: PdfMovimiento,
  historyRows: PurchaseSiblingRow[],
): string {
  const normalizedPdf = normalizeDescription(movimiento.descripcion);
  if (normalizedPdf.length < MIN_PREFIX_MATCH_LENGTH) {
    return movimiento.descripcion;
  }

  const mismaCompra = historyRows.filter(
    (row) =>
      row.cuotaTotal === movimiento.cuotaTotal &&
      Boolean(row.fechaCompra) &&
      row.fechaCompra === movimiento.fechaCompra,
  );

  for (const scope of [mismaCompra, historyRows]) {
    const completions = collectCompletions(normalizedPdf, scope);
    if (completions.size === 1) {
      return Array.from(completions)[0];
    }
  }

  return movimiento.descripcion;
}

/**
 * Decide qué filas de `toInsert` se insertan de verdad y con qué
 * `nombreComercio`. Pura: `historyRows` es TODO el historial de la fuente
 * (cualquier ciclo), el mismo arreglo que ya arma el service para la
 * propagación de `valorCuota`.
 */
export function planInsertions(
  toInsert: PdfMovimiento[],
  historyRows: PurchaseSiblingRow[],
): InsertionPlan {
  const inserts: ResolvedInsert[] = [];
  const yaEnHistorial: PdfMovimiento[] = [];

  for (const movimiento of toInsert) {
    if (purchaseAlreadyInHistory(movimiento, historyRows)) {
      yaEnHistorial.push(movimiento);
      continue;
    }

    inserts.push({
      movimiento,
      nombreComercio: resolveFullMerchantName(movimiento, historyRows),
    });
  }

  return { inserts, yaEnHistorial };
}
