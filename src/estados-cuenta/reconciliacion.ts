import { UnprocessableEntityException } from '@nestjs/common';
import { OperationType } from 'src/common/enums/operation-type.enum';
import {
  normalizeDescription,
  parseDateFlex,
  toPositiveNumber,
  toStringValue,
} from 'src/transactions/credit-card/credit-card.utils';
import {
  PdfMovimiento,
  ReconciliacionDiscrepancia,
  ResumenChecksum,
} from './estados-cuenta.types';

/** Tolerancia de `valorCuota` para el calce por descripción (CONTRATO.md §6). */
const VALOR_CUOTA_TOLERANCIA = 2;

/**
 * Largo mínimo (normalizado) que debe tener la cadena más corta para que un
 * calce por prefijo cuente — CONTRATO.md §6 paso 2, ronda de fix 2 (CRITICAL).
 *
 * El PDF de Banco de Chile trunca los nombres de comercio a 23 caracteres;
 * el portal (crawler) no. Caso real: el PDF trae `MERCADOPAGO*TALLERESNOR`
 * y el crawler ya tiene `MERCADOPAGO*TALLERESNORLA` — con igualdad exacta esa
 * fila nunca calzaba y se insertaba duplicada. No es un caso aislado: le pasa
 * a todo comercio con nombre de más de 23 caracteres. El mínimo de 10 es lo
 * que evita que un nombre corto calce con cualquier cosa que empiece igual.
 */
export const MIN_PREFIX_MATCH_LENGTH = 10;

/**
 * Calce de descripción — CONTRATO.md §6 paso 2: igual, o una es prefijo de
 * la otra con al menos {@link MIN_PREFIX_MATCH_LENGTH} caracteres en la más
 * corta (normalizada). Ver el comentario de esa constante para el porqué.
 */
export function descriptionsMatch(a: string, b: string): boolean {
  const normalizedA = normalizeDescription(a);
  const normalizedB = normalizeDescription(b);

  if (normalizedA === normalizedB) {
    return true;
  }

  const [shorter, longer] =
    normalizedA.length <= normalizedB.length
      ? [normalizedA, normalizedB]
      : [normalizedB, normalizedA];

  return (
    shorter.length >= MIN_PREFIX_MATCH_LENGTH && longer.startsWith(shorter)
  );
}

/** Campos que ENRIQUECEN una transacción ya existente. Nunca `fechaCompra`
 * ni `valorCuota` por defecto: el motor de proyección agrupa las compras en
 * cuotas con una clave que incluye esos dos campos
 * (`credit-card-projection.builders.ts#buildPurchaseKey`), así que tocarlos
 * rompería la consolidación entre meses. `valorCuota` es la única excepción,
 * y sólo cuando el PDF lo corrige (ver `buildEnrichedRawData`). */
const ENRICH_FIELDS = [
  'codigoReferencia',
  'operacionId',
  'montoOperacion',
  'montoTotalAPagar',
  'costoFinanciero',
  'tasaInteres',
  'lugarOperacion',
  'seccionPdf',
] as const;

/** Transacción existente, reducida a lo que necesita el calce. */
export interface CandidateTransaction {
  id: number;
  descripcion: string;
  cuotaNumero: number;
  cuotaTotal: number;
  valorCuota: number;
  operacionId: string | null;
  rawData: Record<string, unknown>;
}

export interface MatchedEnrichment {
  transactionId: number;
  rawData: Record<string, unknown>;
}

/**
 * Corrección de `valorCuota` detectada al enriquecer una transacción. El
 * service la usa para propagarla (o revertirla) a las cuotas de la misma
 * compra en otros ciclos — ver `planValorCuotaPropagation` — sin que
 * `reconcileMovimientos` (que sólo ve el ciclo actual) tenga que saber nada
 * de esos otros ciclos.
 *
 * `discrepancia` es la MISMA referencia ya empujada a
 * `ReconciliationResult.discrepancias`: el service la muta in-place
 * (agrega `filasPropagadas`, o cambia `campo` a `valorCuotaNoPropagado` en
 * el fallback ambiguo) en vez de tener que volver a buscarla por contenido.
 */
export interface ValorCuotaCorrection {
  transactionId: number;
  descripcion: string;
  cuotaTotal: number;
  fechaCompra: string;
  oldValue: number;
  newValue: number;
  operacionIdPdf: string | null;
  discrepancia: ReconciliacionDiscrepancia;
}

export interface ReconciliationResult {
  enrichments: MatchedEnrichment[];
  toInsert: PdfMovimiento[];
  soloEnPortalIds: number[];
  discrepancias: ReconciliacionDiscrepancia[];
  corrections: ValorCuotaCorrection[];
}

/**
 * Lanza 422 si el checksum del estado de cuenta no cuadra. Guarda #1.
 *
 * Incluye `totalesSecciones` (A..G) en el detalle del error: sin los
 * totales por sección no se puede diagnosticar qué parte del PDF se
 * parseó mal (fix ronda 1, punto 4).
 */
export function validateChecksum(
  checksum: ResumenChecksum | undefined,
  totalesSecciones?: Record<string, number>,
): void {
  if (!checksum || checksum.ok !== true) {
    throw new UnprocessableEntityException({
      message:
        'El checksum del estado de cuenta no cuadra: se rechaza el import completo.',
      checksum: checksum ?? null,
      totalesSecciones: totalesSecciones ?? null,
    });
  }
}

/**
 * Fusiona los campos exclusivos del PDF sobre el `rawData` existente.
 *
 * `valorCuota` es la única excepción a "no tocar los campos que usa la clave
 * de proyección": si el PDF trae un valor distinto, gana el PDF (es el
 * documento legal) y se reporta como discrepancia.
 */
export function buildEnrichedRawData(
  existingRawData: Record<string, unknown>,
  movimiento: PdfMovimiento,
): { rawData: Record<string, unknown>; discrepancia: ReconciliacionDiscrepancia | null } {
  const merged: Record<string, unknown> = { ...existingRawData };

  for (const field of ENRICH_FIELDS) {
    const value = movimiento[field];
    if (value !== undefined && value !== null) {
      merged[field] = value;
    }
  }

  merged.origen = 'crawler+pdf';

  const portalValorCuota = toPositiveNumber(existingRawData.valorCuota);
  const pdfValorCuota = Math.abs(Number(movimiento.valorCuota) || 0);

  let discrepancia: ReconciliacionDiscrepancia | null = null;
  if (
    portalValorCuota > 0 &&
    Math.round(portalValorCuota) !== Math.round(pdfValorCuota)
  ) {
    merged.valorCuota = pdfValorCuota;
    discrepancia = {
      descripcion: movimiento.descripcion,
      campo: 'valorCuota',
      portal: portalValorCuota,
      pdf: pdfValorCuota,
    };
  }

  return { rawData: merged, discrepancia };
}

/**
 * Cuenta cuántas filas del lote traen cada `operacionId`. Los que aparecen
 * más de una vez NO identifican una operación y se descartan como criterio
 * de calce — ver {@link reconcileMovimientos}, paso 1.
 */
function countOperacionIds(movimientos: PdfMovimiento[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const movimiento of movimientos) {
    const operacionId = toStringValue(movimiento.operacionId ?? '');
    if (!operacionId) {
      continue;
    }
    counts.set(operacionId, (counts.get(operacionId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Reconcilia las filas del PDF contra las transacciones ya existentes del
 * mismo ciclo. Criterio de calce, en orden (CONTRATO.md §6):
 *
 * 1. `operacionId` igual **+ descripción + `cuotaTotal`** → calza. Se
 *    resuelve para TODAS las filas antes de intentar el calce difuso, así
 *    nunca pierde contra una coincidencia ambigua por descripción.
 * 2. Descripción igual O una prefijo de la otra con ≥10 caracteres en la más
 *    corta ({@link descriptionsMatch} — ronda de fix 2, el PDF trunca los
 *    nombres de comercio a 23 caracteres), + `cuotaNumero`, `cuotaTotal` y
 *    `valorCuota ±2`.
 * 3. Más de un candidato en el paso 2 → se toma el de `valorCuota` más
 *    cercano y se agrega una discrepancia `calceAmbiguo`. El prefijo amplía
 *    el conjunto de candidatos, así que esta rama se ejercita más seguido
 *    que antes — el desempate sigue siendo el mismo `reduce` determinista.
 *
 * Una transacción calzada sale del pool: nunca dos filas del PDF contra la
 * misma transacción.
 *
 * **`operacionId` NO es único** (ronda de fix final, C1). CONTRATO.md §6 lo
 * llama "único y definitivo" y eso es falso, medido sobre los tres estados
 * reales del usuario: junio repetía 16 de 31 filas. Dos patrones:
 *
 * - El `IMPUESTO DECRETO LEY 3475` hereda el `codigoReferencia` de la compra
 *   que lo generó (junio: `PAGO ONLINE PAGUIX` $12.666 e `IMPUESTO` $75
 *   comparten `10000901`). Ambos códigos son correctos en el PDF.
 * - `00000000` era un centinela del banco para lo que él mismo genera
 *   (`MONTO CANCELADO`, `COMISION ADMINISTRACION MENSUAL`, `AVANCE EN CUOTAS
 *   TE`…). Ese lo elimina el parser, que ahora emite `null`.
 *
 * Contra el primero, dos defensas acá: los `operacionId` que aparecen más de
 * una vez **en el lote entrante** no se usan como criterio (no hay forma de
 * saber cuál fila es cuál), y el candidato encontrado debe cumplir además
 * `descriptionsMatch` y `cuotaTotal`. Sin esto, una corrección de
 * `valorCuota` podía escribirle $12.666 a la fila de impuesto de $75 —o
 * peor, cambiarle el `valorCuota` a un `AVANCE EN CUOTAS` de 9 cuotas, lo
 * que parte su `buildPurchaseKey` en dos y proyecta las cuotas restantes dos
 * veces.
 */
export function reconcileMovimientos(
  transactions: CandidateTransaction[],
  movimientos: PdfMovimiento[],
): ReconciliationResult {
  const pool = new Map<number, CandidateTransaction>(
    transactions.map((transaction) => [transaction.id, transaction]),
  );
  const enrichments: MatchedEnrichment[] = [];
  const discrepancias: ReconciliacionDiscrepancia[] = [];
  const corrections: ValorCuotaCorrection[] = [];
  const toInsert: PdfMovimiento[] = [];
  const pendingRows: PdfMovimiento[] = [];

  const applyMatch = (
    candidate: CandidateTransaction,
    movimiento: PdfMovimiento,
  ): void => {
    pool.delete(candidate.id);
    const { rawData, discrepancia } = buildEnrichedRawData(
      candidate.rawData,
      movimiento,
    );
    enrichments.push({ transactionId: candidate.id, rawData });
    if (discrepancia) {
      discrepancias.push(discrepancia);

      if (discrepancia.campo === 'valorCuota') {
        corrections.push({
          transactionId: candidate.id,
          descripcion: candidate.descripcion,
          cuotaTotal: candidate.cuotaTotal,
          fechaCompra: toStringValue(candidate.rawData.fechaCompra),
          oldValue: Number(discrepancia.portal),
          newValue: Number(discrepancia.pdf),
          operacionIdPdf:
            toStringValue(movimiento.operacionId ?? '') || null,
          discrepancia,
        });
      }
    }
  };

  // Paso 1: operacionId — sólo los que aparecen UNA vez en el lote, y aún
  // así corroborados por descripción y cuotaTotal.
  const operacionIdCounts = countOperacionIds(movimientos);

  for (const movimiento of movimientos) {
    const operacionId = toStringValue(movimiento.operacionId ?? '');
    if (!operacionId || (operacionIdCounts.get(operacionId) ?? 0) > 1) {
      pendingRows.push(movimiento);
      continue;
    }

    const found = Array.from(pool.values()).find(
      (transaction) =>
        transaction.operacionId === operacionId &&
        descriptionsMatch(transaction.descripcion, movimiento.descripcion) &&
        transaction.cuotaTotal === movimiento.cuotaTotal,
    );

    if (found) {
      applyMatch(found, movimiento);
    } else {
      pendingRows.push(movimiento);
    }
  }

  // Paso 2 y 3: descripción igual o prefijo (≥10 chars) + cuotas + valorCuota ±2.
  for (const movimiento of pendingRows) {
    const pdfValorCuota = Math.abs(Number(movimiento.valorCuota) || 0);

    const candidates = Array.from(pool.values()).filter(
      (transaction) =>
        descriptionsMatch(transaction.descripcion, movimiento.descripcion) &&
        transaction.cuotaNumero === movimiento.cuotaNumero &&
        transaction.cuotaTotal === movimiento.cuotaTotal &&
        Math.abs(transaction.valorCuota - pdfValorCuota) <=
          VALOR_CUOTA_TOLERANCIA,
    );

    if (candidates.length === 0) {
      toInsert.push(movimiento);
      continue;
    }

    let chosen = candidates[0];
    if (candidates.length > 1) {
      chosen = candidates.reduce((closest, candidate) =>
        Math.abs(candidate.valorCuota - pdfValorCuota) <
        Math.abs(closest.valorCuota - pdfValorCuota)
          ? candidate
          : closest,
      );
      discrepancias.push({
        descripcion: movimiento.descripcion,
        campo: 'calceAmbiguo',
        portal: chosen.valorCuota,
        pdf: pdfValorCuota,
      });
    }

    applyMatch(chosen, movimiento);
  }

  return {
    enrichments,
    toInsert,
    soloEnPortalIds: Array.from(pool.keys()),
    discrepancias,
    corrections,
  };
}

/**
 * Fila de una compra en cuotas reducida a lo que necesita
 * `planValorCuotaPropagation` — puede venir de cualquier ciclo, no sólo del
 * que se está importando.
 */
export interface PurchaseSiblingRow {
  id: number;
  descripcion: string;
  cuotaNumero: number;
  cuotaTotal: number;
  fechaCompra: string;
  /** `valorCuota` ANTES de aplicar la corrección de este import. */
  valorCuota: number;
  operacionId: string | null;
}

export interface PropagationPlan {
  /** Ids de las filas hermanas a actualizar. Nunca incluye `primary.id`. */
  siblingIds: number[];
  /**
   * true cuando el pool de candidatas mezcla más de una compra (dos filas
   * con el mismo `cuotaNumero`): no se puede propagar sin arriesgar unir dos
   * compras distintas. El llamador no debe tocar `valorCuota` en ninguna
   * fila, ni siquiera en `primary`.
   */
  ambiguous: boolean;
}

/**
 * Decide a qué filas de OTROS ciclos de la misma compra se debe propagar
 * una corrección de `valorCuota` (fix ronda 1, punto 1 — bug crítico:
 * `buildPurchaseKey` en `credit-card-projection.builders.ts` incluye
 * `valorCuota` en la clave que agrupa una compra a lo largo de los meses;
 * corregir sólo la fila del ciclo importado deja el resto con el valor
 * viejo y el motor de proyección la ve como DOS compras distintas,
 * duplicando las cuotas restantes).
 *
 * Identidad de "misma compra", sin el ciclo (CONTRATO.md no define esto:
 * es el ruling de la ronda de fix 1): `normalizeDescription(descripcion) +
 * cuotaTotal + fechaCompra + valorCuota` (el valor VIEJO, antes de esta
 * corrección) — el mismo criterio que usa `buildPurchaseKey`, menos el mes.
 * Una fila con `operacionId` igual al del PDF también entra, pero **ya no
 * como criterio autónomo** (ronda de fix final, C1): debe cumplir además
 * `descriptionsMatch` y `cuotaTotal`. `operacionId` no es único —
 * `IMPUESTO DECRETO LEY 3475` hereda el `codigoReferencia` de la compra que
 * lo generó, y el centinela `00000000` del banco agrupaba `MONTO CANCELADO`,
 * comisiones y avances en cuotas bajo un mismo valor. Con el criterio viejo
 * bastaba ese id para meter en el pool de "misma compra" cualquier fila del
 * historial completo: se le podía reescribir el `valorCuota` a una fila de
 * impuesto de $75, o a un `AVANCE EN CUOTAS` que sí se proyecta —partiendo
 * su clave de agrupación en dos y duplicando las cuotas restantes—; y cuando
 * los `cuotaNumero` chocaban, `ambiguous` mataba la corrección entera en
 * silencio por una colisión ajena a la compra.
 *
 * Ambigüedad: si el pool resultante tiene dos filas con el mismo
 * `cuotaNumero`, hay dos compras reales colisionando en la misma clave de
 * identidad (idéntico problema al que motivó separar por `valorCuota` en
 * `buildPurchaseKey` — comercio/cuotas/fecha iguales, compra distinta). En
 * ese caso no se puede saber cuál fila de cada cuota pertenece a cuál
 * compra: no se propaga nada.
 */
export function planValorCuotaPropagation(
  allRows: PurchaseSiblingRow[],
  primary: PurchaseSiblingRow,
  operacionIdPdf: string | null,
): PropagationPlan {
  const primaryDescripcion = normalizeDescription(primary.descripcion);

  const matchesIdentity = (row: PurchaseSiblingRow): boolean =>
    normalizeDescription(row.descripcion) === primaryDescripcion &&
    row.cuotaTotal === primary.cuotaTotal &&
    row.fechaCompra === primary.fechaCompra &&
    row.valorCuota === primary.valorCuota;

  const matchesOperacion = (row: PurchaseSiblingRow): boolean =>
    Boolean(operacionIdPdf) &&
    row.operacionId === operacionIdPdf &&
    descriptionsMatch(row.descripcion, primary.descripcion) &&
    row.cuotaTotal === primary.cuotaTotal;

  const candidatesById = new Map<number, PurchaseSiblingRow>();
  for (const row of allRows) {
    if (
      row.id === primary.id ||
      matchesIdentity(row) ||
      matchesOperacion(row)
    ) {
      candidatesById.set(row.id, row);
    }
  }

  const cuotaCounts = new Map<number, number>();
  for (const row of candidatesById.values()) {
    cuotaCounts.set(row.cuotaNumero, (cuotaCounts.get(row.cuotaNumero) || 0) + 1);
  }
  const ambiguous = Array.from(cuotaCounts.values()).some((count) => count > 1);

  if (ambiguous) {
    return { siblingIds: [], ambiguous: true };
  }

  return {
    siblingIds: Array.from(candidatesById.values())
      .filter((row) => row.id !== primary.id)
      .map((row) => row.id),
    ambiguous: false,
  };
}

/**
 * Orquesta `planValorCuotaPropagation` sobre TODAS las correcciones de
 * `valorCuota` detectadas por `reconcileMovimientos` y aplica el resultado:
 * agrega `MatchedEnrichment` para cada fila hermana propagada, anota
 * `filasPropagadas` en la discrepancia, o revierte la corrección de la fila
 * primaria y cambia el `campo` a `valorCuotaNoPropagado` en el fallback
 * ambiguo (fix ronda 1, punto 1).
 *
 * Pura y sin TypeORM: `allRows`/`rawDataById` los arma el service a partir
 * de sus `Transaction` de la fuente completa (cualquier ciclo, no sólo el
 * que se está importando). Muta `enrichments` (le agrega las filas
 * propagadas, o revierte `valorCuota` en el fallback) y los objetos
 * `discrepancia` referenciados por cada `correction` — son la misma
 * instancia que ya está en `ReconciliationResult.discrepancias`.
 *
 * Devuelve los mensajes de advertencia del fallback ambiguo para que el
 * service los logee (esta función no depende de `Logger` de Nest).
 */
export function propagateValorCuotaCorrections(
  corrections: ValorCuotaCorrection[],
  candidates: CandidateTransaction[],
  allRows: PurchaseSiblingRow[],
  rawDataById: Map<number, Record<string, unknown>>,
  enrichments: MatchedEnrichment[],
): string[] {
  const warnings: string[] = [];

  for (const correction of corrections) {
    const primaryCandidate = candidates.find(
      (candidate) => candidate.id === correction.transactionId,
    );
    if (!primaryCandidate) {
      continue;
    }

    const primaryRow: PurchaseSiblingRow = {
      id: primaryCandidate.id,
      descripcion: primaryCandidate.descripcion,
      cuotaNumero: primaryCandidate.cuotaNumero,
      cuotaTotal: primaryCandidate.cuotaTotal,
      fechaCompra: correction.fechaCompra,
      valorCuota: correction.oldValue,
      operacionId: primaryCandidate.operacionId,
    };

    const plan = planValorCuotaPropagation(
      allRows,
      primaryRow,
      correction.operacionIdPdf,
    );

    if (plan.ambiguous) {
      // Fallback obligatorio: ni siquiera se corrige la fila que disparó el
      // match. Es preferible una proyección desviada en unos pesos que
      // arriesgarse a fusionar dos compras distintas.
      correction.discrepancia.campo = 'valorCuotaNoPropagado';
      const primaryEnrichment = enrichments.find(
        (enrichment) => enrichment.transactionId === correction.transactionId,
      );
      if (primaryEnrichment) {
        primaryEnrichment.rawData.valorCuota = correction.oldValue;
      }
      warnings.push(
        `valorCuota no propagado (ambiguo): descripcion=${correction.descripcion} ` +
          `cuotaTotal=${correction.cuotaTotal} — más de una compra coincide con la misma identidad.`,
      );
      continue;
    }

    correction.discrepancia.filasPropagadas = plan.siblingIds.length;

    for (const siblingId of plan.siblingIds) {
      const siblingRawData = rawDataById.get(siblingId);
      if (!siblingRawData) {
        continue;
      }
      enrichments.push({
        transactionId: siblingId,
        rawData: { ...siblingRawData, valorCuota: correction.newValue },
      });
    }
  }

  return warnings;
}

export interface TransactionInsertInput {
  fecha: Date;
  nombreComercio: string;
  monto: string;
  tipoOperacion: OperationType;
  rawData: Record<string, unknown>;
}

/**
 * Mapea una fila del PDF sin contraparte a los campos de `Transaction`
 * (CONTRATO.md, tabla "Mapeo a Transaction").
 *
 * `fecha` usa `fechaCompra` (fix ronda 1, punto 3 — corrige una desviación de
 * la primera versión, que usaba `fechaFacturacion`). El crawler ya guarda la
 * fecha de compra en `Transaction.fecha`: manda `'date': identity['fechaCompra']`
 * (`crawlers/BancoChileCrawler.py`) y `resolveRawFecha`
 * (`banco-chile.service.ts`) prioriza `fecha → date → fechaCompra →
 * fechaFacturacion`. La columna del PDF se llama literalmente "FECHA OP.".
 * Usar `fechaFacturacion` aquí dejaría las filas del PDF con la fecha del
 * corte, inconsistentes con las del crawler en Movimientos. No afecta el
 * mes del ciclo: `resolveMovementMonth` lee `rawData.fechaFacturacion`
 * directo, no esta columna.
 */
export function mapMovimientoToTransactionInput(
  movimiento: PdfMovimiento,
  nombreComercio?: string,
): TransactionInsertInput {
  const fechaSource =
    toStringValue(movimiento.fechaCompra) ||
    toStringValue(movimiento.fechaFacturacion);

  return {
    fecha: parseDateFlex(fechaSource),
    nombreComercio: nombreComercio || movimiento.descripcion,
    monto: Math.abs(Number(movimiento.valorCuota) || 0).toFixed(2),
    tipoOperacion: movimiento.isPayment
      ? OperationType.INGRESO
      : OperationType.GASTO,
    rawData: { ...movimiento, origen: 'pdf' },
  };
}
