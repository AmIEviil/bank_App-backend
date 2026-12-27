import { UnprocessableEntityException } from '@nestjs/common';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { consolidatePurchases } from 'src/transactions/credit-card/credit-card-projection.builders';
import { PdfMovimiento, ResumenChecksum } from './estados-cuenta.types';
import {
  CandidateTransaction,
  planValorCuotaPropagation,
  PurchaseSiblingRow,
  reconcileMovimientos,
  validateChecksum,
} from './reconciliacion';

/**
 * Tests de las funciones puras de reconciliación — sin `TestingModule` ni
 * base de datos, mismo patrón que
 * `src/transactions/credit-card/credit-card-projection.spec.ts`.
 */

let nextId = 1;

const buildCandidate = (
  overrides: Partial<CandidateTransaction> = {},
): CandidateTransaction => {
  const id = overrides.id ?? nextId++;
  const rawData = {
    valorCuota: overrides.valorCuota ?? 81456,
    operacionId: overrides.operacionId ?? null,
    statementType: 'facturados',
    ...overrides.rawData,
  };

  return {
    id,
    descripcion: 'MUEBLE',
    cuotaNumero: 4,
    cuotaTotal: 6,
    valorCuota: 81456,
    operacionId: null,
    ...overrides,
    rawData,
  };
};

const buildMovimiento = (
  overrides: Partial<PdfMovimiento> = {},
): PdfMovimiento => ({
  recordType: 'credit_card_movement',
  interfaceVersion: 'tc-pdf-v1',
  origen: 'pdf',
  statementType: 'facturados',
  scope: 'nacional',
  fechaCompra: '31/03/2026',
  fechaFacturacion: '21/08/2026',
  descripcion: 'MUEBLE',
  cuotas: '04/06',
  cuotaNumero: 4,
  cuotaTotal: 6,
  valorCuota: 81457,
  montoTotal: 467802,
  montoCargo: 81457,
  currency: 'CLP',
  cargoCurrency: 'CLP',
  movementKind: 'charge',
  isPayment: false,
  codigoReferencia: '210810000904',
  operacionId: null,
  montoOperacion: 410990,
  montoTotalAPagar: 467802,
  costoFinanciero: 56812,
  tasaInteres: 2.82,
  lugarOperacion: 'SANTIAGO',
  seccionPdf: 'E',
  ...overrides,
});

beforeEach(() => {
  nextId = 1;
});

describe('validateChecksum', () => {
  it('rechaza el import cuando el checksum del estado de cuenta no cuadra (guarda #1)', () => {
    const checksum: ResumenChecksum = {
      calculado: 1000100,
      declarado: 1000108,
      ok: false,
    };

    expect(() => validateChecksum(checksum)).toThrow(
      UnprocessableEntityException,
    );
    // La guarda corta antes de tocar transacciones/candidatos: no hay nada
    // más que verificar del lado de la reconciliación pura.
  });

  it('acepta cuando ok === true', () => {
    expect(() =>
      validateChecksum({ calculado: 1, declarado: 1, ok: true }),
    ).not.toThrow();
  });
});

describe('reconcileMovimientos', () => {
  it('el calce por operacionId gana sobre el calce por descripción', () => {
    // Caso real de CONTRATO.md §8: MUEBLE portal=81456, pdf=81457.
    const easyCl = buildCandidate({
      operacionId: '10000904',
      valorCuota: 81456,
      rawData: { valorCuota: 81456, operacionId: '10000904' },
    });

    // M1 calza por operacionId. M2 tiene la misma descripción/cuotas/monto
    // que calzaría por descripción — pero la transacción ya fue tomada por
    // M1, así que M2 no tiene candidato y va a insertar.
    const m1 = buildMovimiento({ operacionId: '10000904', valorCuota: 81457 });
    const m2 = buildMovimiento({ operacionId: null, valorCuota: 81457 });

    const result = reconcileMovimientos([easyCl], [m1, m2]);

    expect(result.enrichments).toHaveLength(1);
    expect(result.enrichments[0].transactionId).toBe(easyCl.id);
    // Gana el PDF: se sobrescribe valorCuota y se reporta la discrepancia.
    expect(result.enrichments[0].rawData.valorCuota).toBe(81457);
    expect(result.discrepancias).toContainEqual({
      descripcion: 'MUEBLE',
      campo: 'valorCuota',
      portal: 81456,
      pdf: 81457,
    });

    expect(result.toInsert).toHaveLength(1);
    expect(result.toInsert[0]).toBe(m2);
    expect(result.soloEnPortalIds).toEqual([]);
  });

  it('dos compras del mismo comercio y cuotas con distinto valorCuota calzan cada una con la suya', () => {
    // Caso real del estado 21-ago-2026: dos FRUTA.COM CL FRUTA en 07/12.
    const fruta1 = buildCandidate({
      descripcion: 'FRUTA.COM CL FRUTA',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 45500,
      rawData: { valorCuota: 45500 },
    });
    const fruta2 = buildCandidate({
      descripcion: 'FRUTA.COM CL FRUTA',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 11990,
      rawData: { valorCuota: 11990 },
    });

    const m1 = buildMovimiento({
      descripcion: 'FRUTA.COM CL FRUTA',
      cuotas: '07/12',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 45500,
      operacionId: null,
    });
    const m2 = buildMovimiento({
      descripcion: 'FRUTA.COM CL FRUTA',
      cuotas: '07/12',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 11990,
      operacionId: null,
    });

    const result = reconcileMovimientos([fruta1, fruta2], [m1, m2]);

    expect(result.toInsert).toHaveLength(0);
    expect(result.soloEnPortalIds).toEqual([]);
    const matchedIds = result.enrichments
      .map((enrichment) => enrichment.transactionId)
      .sort();
    expect(matchedIds).toEqual([fruta1.id, fruta2.id].sort());
    // Ninguna de las dos generó discrepancia de valorCuota: el portal y el
    // PDF ya coinciden.
    expect(result.discrepancias).toEqual([]);
  });

  it('dos candidatos indistinguibles → uno calza y se reporta calceAmbiguo', () => {
    // Dentro de la tolerancia ±2 del pdf (81457) por ambos lados.
    const candidatoBajo = buildCandidate({ valorCuota: 81456 });
    const candidatoAlto = buildCandidate({ valorCuota: 81458 });
    const movimiento = buildMovimiento({ valorCuota: 81457, operacionId: null });

    const result = reconcileMovimientos(
      [candidatoBajo, candidatoAlto],
      [movimiento],
    );

    expect(result.enrichments).toHaveLength(1);
    // Empate en distancia (±1): gana el primero del pool.
    expect(result.enrichments[0].transactionId).toBe(candidatoBajo.id);
    expect(result.soloEnPortalIds).toEqual([candidatoAlto.id]);

    const ambiguo = result.discrepancias.find(
      (item) => item.campo === 'calceAmbiguo',
    );
    expect(ambiguo).toBeDefined();
    expect(ambiguo?.descripcion).toBe('MUEBLE');
  });

  it('una fila del PDF sin contraparte va a insertar', () => {
    const movimiento = buildMovimiento({
      descripcion: 'COMERCIO NUEVO',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 5000,
      operacionId: null,
    });

    const result = reconcileMovimientos([], [movimiento]);

    expect(result.toInsert).toEqual([movimiento]);
    expect(result.enrichments).toEqual([]);
    expect(result.soloEnPortalIds).toEqual([]);
  });

  it('una transacción de la base sin fila en el PDF se marca soloEnPortal', () => {
    const huerfana = buildCandidate({ descripcion: 'NO_FACTURADO_FUTURO' });

    const result = reconcileMovimientos([huerfana], []);

    expect(result.soloEnPortalIds).toEqual([huerfana.id]);
    expect(result.enrichments).toEqual([]);
    expect(result.toInsert).toEqual([]);
  });

  it('ninguna transacción se enriquece dos veces', () => {
    const candidato = buildCandidate({ valorCuota: 81457 });
    // Dos filas del PDF, indistinguibles entre sí, que compiten por el mismo
    // único candidato disponible.
    const m1 = buildMovimiento({ valorCuota: 81457, operacionId: null });
    const m2 = buildMovimiento({ valorCuota: 81457, operacionId: null });

    const result = reconcileMovimientos([candidato], [m1, m2]);

    expect(result.enrichments).toHaveLength(1);
    const transactionIds = result.enrichments.map((e) => e.transactionId);
    expect(new Set(transactionIds).size).toBe(transactionIds.length);
    // La segunda fila no tiene candidato disponible: va a insertar, nunca
    // se enriquece la misma transacción dos veces.
    expect(result.toInsert).toHaveLength(1);
  });
});

/**
 * Fix ronda 2 (CRITICAL): el PDF de Banco de Chile trunca los nombres de
 * comercio a 23 caracteres; el portal (crawler) no. Con calce exacto por
 * descripción, la fila truncada del PDF nunca calzaba contra la transacción
 * ya existente y se insertaba duplicada — exactamente lo que esta tarea
 * existe para evitar. Caso real de agosto: `MERCADOPAGO*TALLERESNOR` (PDF)
 * vs `MERCADOPAGO*TALLERESNORLA` (portal). CONTRATO.md §6 paso 2.
 */
describe('reconcileMovimientos — calce de descripción por prefijo (fix ronda 2)', () => {
  it('calza el nombre truncado del PDF contra el nombre completo del portal (caso real)', () => {
    const candidato = buildCandidate({
      descripcion: 'MERCADOPAGO*TALLERESNORLA',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 20480,
      rawData: { valorCuota: 20480 },
    });
    const movimiento = buildMovimiento({
      descripcion: 'MERCADOPAGO*TALLERESNOR',
      cuotas: '01/01',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 20480,
      operacionId: null,
    });

    const result = reconcileMovimientos([candidato], [movimiento]);

    expect(result.enrichments).toHaveLength(1);
    expect(result.enrichments[0].transactionId).toBe(candidato.id);
    expect(result.toInsert).toEqual([]);
  });

  it('calza también en el sentido contrario: la transacción del portal más corta que la fila del PDF', () => {
    const candidato = buildCandidate({
      descripcion: 'MERCADOPAGO*TALLERESNOR',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 20480,
      rawData: { valorCuota: 20480 },
    });
    const movimiento = buildMovimiento({
      descripcion: 'MERCADOPAGO*TALLERESNORLA',
      cuotas: '01/01',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 20480,
      operacionId: null,
    });

    const result = reconcileMovimientos([candidato], [movimiento]);

    expect(result.enrichments).toHaveLength(1);
    expect(result.enrichments[0].transactionId).toBe(candidato.id);
    expect(result.toInsert).toEqual([]);
  });

  it('un prefijo de menos de 10 caracteres no calza: dos comercios distintos no se fusionan', () => {
    const candidato = buildCandidate({
      descripcion: 'SUPER RIOMAR LTDA',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 5000,
      rawData: { valorCuota: 5000 },
    });
    // normalizeDescription('SUPER RIO') === 'superrio' — 8 caracteres, bajo
    // el mínimo de 10. Es un prefijo real de 'SUPER RIOMAR LTDA', pero no
    // alcanza el largo mínimo: no debe fusionarse con ese comercio.
    const movimiento = buildMovimiento({
      descripcion: 'SUPER RIO',
      cuotas: '01/01',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 5000,
      operacionId: null,
    });

    const result = reconcileMovimientos([candidato], [movimiento]);

    expect(result.toInsert).toEqual([movimiento]);
    expect(result.enrichments).toEqual([]);
  });

  it('el prefijo no rompe el desempate de los dos FRUTA.COM CL FRUTA en 07/12: cada fila sigue calzando con el suyo', () => {
    // Mismo caso real que el test de "dos compras del mismo comercio" de
    // arriba, pero con la descripción del PDF truncada — para probar que
    // ampliar el pool de candidatos por prefijo no reintroduce la
    // ambigüedad: el desempate real lo sigue haciendo valorCuota.
    const fruta1 = buildCandidate({
      descripcion: 'FRUTA.COM CL FRUTA',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 45500,
      rawData: { valorCuota: 45500 },
    });
    const fruta2 = buildCandidate({
      descripcion: 'FRUTA.COM CL FRUTA',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 11990,
      rawData: { valorCuota: 11990 },
    });

    // normalizeDescription('FRUTA.COM CL F') === 'frutacomclf' (11 chars,
    // ≥10): prefijo de AMBAS transacciones — la descripción ya no alcanza
    // para desambiguar por sí sola.
    const m1 = buildMovimiento({
      descripcion: 'FRUTA.COM CL F',
      cuotas: '07/12',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 45500,
      operacionId: null,
    });
    const m2 = buildMovimiento({
      descripcion: 'FRUTA.COM CL F',
      cuotas: '07/12',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota: 11990,
      operacionId: null,
    });

    const result = reconcileMovimientos([fruta1, fruta2], [m1, m2]);

    expect(result.toInsert).toHaveLength(0);
    const matchedIds = result.enrichments
      .map((enrichment) => enrichment.transactionId)
      .sort();
    expect(matchedIds).toEqual([fruta1.id, fruta2.id].sort());
    // valorCuota separó cada fila de su candidato real: ninguna quedó
    // ambigua pese a que el prefijo calzaba con las dos.
    expect(
      result.discrepancias.find((item) => item.campo === 'calceAmbiguo'),
    ).toBeUndefined();
  });
});

/**
 * Fix ronda 1, punto 1 (CRITICAL): `buildEnrichedRawData` sólo corregía la
 * fila del ciclo importado. `buildPurchaseKey`
 * (`credit-card-projection.builders.ts`) incluye `valorCuota` en la clave
 * que agrupa una compra a lo largo de los meses, así que dejar las cuotas de
 * ciclos anteriores con el valor viejo partía la compra en dos grupos y el
 * motor de proyección contaba las cuotas restantes dos veces.
 */
describe('planValorCuotaPropagation — propagación de valorCuota entre ciclos', () => {
  const fechaCompra = '31/03/2026';
  const descripcion = 'MUEBLE';
  const cuotaTotal = 6;

  it('propaga la corrección a las cuotas de ciclos anteriores y deja una sola clave de agrupación', () => {
    // Candidata del ciclo actual: cuota 4/6, todavía con el valor viejo
    // (81456). El PDF la corrige a 81457 — caso real de CONTRATO.md §8.
    const primaryCandidate = buildCandidate({
      id: 4,
      descripcion,
      cuotaNumero: 4,
      cuotaTotal,
      valorCuota: 81456,
      rawData: { valorCuota: 81456, fechaCompra, cuotaTotal, cuotaNumero: 4 },
    });
    const movimiento = buildMovimiento({
      descripcion,
      cuotas: '04/06',
      cuotaNumero: 4,
      cuotaTotal,
      valorCuota: 81457,
      fechaCompra,
      operacionId: null,
    });

    const result = reconcileMovimientos([primaryCandidate], [movimiento]);

    expect(result.corrections).toHaveLength(1);
    const correction = result.corrections[0];
    expect(correction.oldValue).toBe(81456);
    expect(correction.newValue).toBe(81457);

    // Tres filas previas de la misma compra (ciclos anteriores), cuotas
    // 1/6, 2/6, 3/6, todavía en 81456: son las que se deben propagar.
    const previas: PurchaseSiblingRow[] = [1, 2, 3].map((cuotaNumero) => ({
      id: cuotaNumero,
      descripcion,
      cuotaNumero,
      cuotaTotal,
      fechaCompra,
      valorCuota: 81456,
      operacionId: null,
    }));
    const primaryRow: PurchaseSiblingRow = {
      id: primaryCandidate.id,
      descripcion,
      cuotaNumero: 4,
      cuotaTotal,
      fechaCompra,
      valorCuota: correction.oldValue,
      operacionId: null,
    };

    const plan = planValorCuotaPropagation(
      [...previas, primaryRow],
      primaryRow,
      correction.operacionIdPdf,
    );

    expect(plan.ambiguous).toBe(false);
    expect([...plan.siblingIds].sort((a, b) => a - b)).toEqual([1, 2, 3]);

    // El service anota `filasPropagadas` sobre la MISMA discrepancia que ya
    // está en `result.discrepancias` (misma referencia de objeto).
    correction.discrepancia.filasPropagadas = plan.siblingIds.length;
    const discrepanciaValorCuota = result.discrepancias.find(
      (item) => item.campo === 'valorCuota',
    );
    expect(discrepanciaValorCuota?.filasPropagadas).toBe(3);

    // Aplica la propagación (lo que hace el service con las 4 filas) y
    // verifica que el motor de proyección ve UNA sola compra con la cuota
    // más avanzada — no dos particiones que duplicarían las cuotas 5/6 y 6/6.
    const toTransaction = (cuotaNumero: number): Transaction =>
      ({
        id: cuotaNumero,
        nombreComercio: descripcion,
        fecha: new Date('2026-08-21T12:00:00.000Z'),
        monto: '81457',
        tipoOperacion: 'GASTO',
        comentarios: '',
        rawData: {
          statementType: 'facturados',
          cuotas: `${cuotaNumero}/${cuotaTotal}`,
          cuotaNumero,
          cuotaTotal,
          valorCuota: 81457,
          scope: 'nacional',
          currency: 'CLP',
          fechaCompra,
          fechaFacturacion: '21/08/2026',
        },
      }) as unknown as Transaction;

    const transactions = [1, 2, 3, 4].map((cuotaNumero) =>
      toTransaction(cuotaNumero),
    );
    const purchases = consolidatePurchases(transactions);

    expect(purchases).toHaveLength(1);
    expect(purchases[0].cuotaActual).toBe(4);
  });

  it('fallback: dos compras colisionan en la misma identidad → no propaga nada (ambiguous)', () => {
    // Dos compras MUEBLE reales de 6 cuotas comparten
    // descripción/cuotaTotal/fechaCompra/valorCuota — cada una con su propia
    // fila en cuotaNumero 1. No hay forma de saber cuál cuota 1 pertenece a
    // cuál compra: no se propaga nada.
    const rowA1: PurchaseSiblingRow = {
      id: 1,
      descripcion,
      cuotaNumero: 1,
      cuotaTotal,
      fechaCompra,
      valorCuota: 81456,
      operacionId: null,
    };
    const rowB1: PurchaseSiblingRow = {
      id: 2,
      descripcion,
      cuotaNumero: 1,
      cuotaTotal,
      fechaCompra,
      valorCuota: 81456,
      operacionId: null,
    };
    const primaryRow: PurchaseSiblingRow = {
      id: 3,
      descripcion,
      cuotaNumero: 4,
      cuotaTotal,
      fechaCompra,
      valorCuota: 81456,
      operacionId: null,
    };

    const plan = planValorCuotaPropagation(
      [rowA1, rowB1, primaryRow],
      primaryRow,
      null,
    );

    expect(plan.ambiguous).toBe(true);
    expect(plan.siblingIds).toEqual([]);
  });

  it('operacionId manda: una fila hermana sin identidad exacta pero con operacionId igual también se propaga', () => {
    const primaryRow: PurchaseSiblingRow = {
      id: 10,
      descripcion,
      cuotaNumero: 4,
      cuotaTotal,
      fechaCompra,
      valorCuota: 81456,
      operacionId: '10000904',
    };
    // Fecha de compra ligeramente distinta (dato sucio de un ciclo viejo),
    // pero el mismo operacionId: debe entrar igual.
    const hermanoPorOperacionId: PurchaseSiblingRow = {
      id: 11,
      descripcion,
      cuotaNumero: 3,
      cuotaTotal,
      fechaCompra: '01/04/2026',
      valorCuota: 81456,
      operacionId: '10000904',
    };
    const noRelacionada: PurchaseSiblingRow = {
      id: 12,
      descripcion: 'OTRO COMERCIO',
      cuotaNumero: 1,
      cuotaTotal: 3,
      fechaCompra: '15/01/2026',
      valorCuota: 5000,
      operacionId: null,
    };

    const plan = planValorCuotaPropagation(
      [primaryRow, hermanoPorOperacionId, noRelacionada],
      primaryRow,
      '10000904',
    );

    expect(plan.ambiguous).toBe(false);
    expect(plan.siblingIds).toEqual([11]);
  });
});
