import { Transaction } from 'src/transactions/entities/transaction.entity';
import { consolidatePurchases } from 'src/transactions/credit-card/credit-card-projection.builders';
import { PdfMovimiento } from './estados-cuenta.types';
import {
  CandidateTransaction,
  planValorCuotaPropagation,
  PurchaseSiblingRow,
  reconcileMovimientos,
} from './reconciliacion';
import { planInsertions } from './reconciliacion.insercion';

/**
 * Ronda de fix final — C1 y C3.
 *
 * Los datos NO son sintéticos: son las filas literales que el parser produce
 * sobre `banco-backend/docs/estado_cuenta_Junio 2026.pdf` y
 * `estado_cuenta_Agosto 2026.pdf`. El backend no puede abrir un PDF, así que
 * se transcriben acá con su `codigoReferencia` para poder rastrearlas.
 *
 * Junio traía 16 de 31 filas con `operacionId` repetido. El centinela
 * `00000000` (8 filas) lo elimina el parser; lo que queda —el `IMPUESTO
 * DECRETO LEY 3475` heredando el `codigoReferencia` de la compra que lo
 * generó— es real y correcto en el PDF, y lo tiene que resolver el backend.
 */

const buildMovimiento = (
  overrides: Partial<PdfMovimiento> = {},
): PdfMovimiento => ({
  recordType: 'credit_card_movement',
  interfaceVersion: 'tc-pdf-v1',
  origen: 'pdf',
  statementType: 'facturados',
  scope: 'nacional',
  fechaCompra: '31/05/2026',
  fechaFacturacion: '22/06/2026',
  descripcion: 'SIN NOMBRE',
  cuotas: '01/01',
  cuotaNumero: 1,
  cuotaTotal: 1,
  valorCuota: 0,
  montoTotal: 0,
  montoCargo: 0,
  currency: 'CLP',
  cargoCurrency: 'CLP',
  movementKind: 'charge',
  isPayment: false,
  codigoReferencia: null,
  operacionId: null,
  montoOperacion: null,
  montoTotalAPagar: null,
  costoFinanciero: null,
  tasaInteres: null,
  lugarOperacion: 'SANTIAGO',
  seccionPdf: 'G',
  ...overrides,
});

// --- Filas reales de junio 2026, `operacionId` 10000901 compartido ---------

/** `codigoReferencia` 010610000901, sección G. */
const IMPUESTO_PAGUIX = buildMovimiento({
  descripcion: 'IMPUESTO DECRETO LEY 3475',
  cuotas: '01/01',
  cuotaNumero: 1,
  cuotaTotal: 1,
  valorCuota: 75,
  montoTotal: 75,
  montoCargo: 75,
  fechaCompra: '31/05/2026',
  codigoReferencia: '010610000901',
  operacionId: '10000901',
  seccionPdf: 'G',
});

/** `codigoReferencia` 010610000901 TAMBIÉN — sección 4, compra en 3 cuotas. */
const PAGO_ONLINE_PAGUIX = buildMovimiento({
  descripcion: 'PAGO ONLINE PAGUIX',
  statementType: 'no_facturados',
  cuotas: '00/03',
  cuotaNumero: 0,
  cuotaTotal: 3,
  valorCuota: 12666,
  montoTotal: 38000,
  montoCargo: 12666,
  fechaCompra: '31/05/2026',
  codigoReferencia: '010610000901',
  operacionId: '10000901',
  seccionPdf: '4',
});

const buildCandidate = (
  overrides: Partial<CandidateTransaction>,
): CandidateTransaction => ({
  id: 1,
  descripcion: 'SIN NOMBRE',
  cuotaNumero: 1,
  cuotaTotal: 1,
  valorCuota: 0,
  operacionId: null,
  rawData: {},
  ...overrides,
});

describe('C1 — operacionId no es único: reconcileMovimientos', () => {
  it('un operacionId repetido DENTRO del lote no se usa para calzar (junio: IMPUESTO $75 vs PAGO ONLINE PAGUIX $12.666)', () => {
    // La transacción del portal es el impuesto de $75, y ya trae el
    // operacionId 10000901 en su rawData (se lo puso un import anterior).
    const impuesto = buildCandidate({
      id: 7,
      descripcion: 'IMPUESTO DECRETO LEY 3475',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 75,
      operacionId: '10000901',
      rawData: { valorCuota: 75, operacionId: '10000901' },
    });

    // El orden importa: la compra viene ANTES que el impuesto en el lote.
    // Con el paso 1 viejo, la compra se llevaba la transacción del impuesto.
    const result = reconcileMovimientos(
      [impuesto],
      [PAGO_ONLINE_PAGUIX, IMPUESTO_PAGUIX],
    );

    expect(result.enrichments).toHaveLength(1);
    expect(result.enrichments[0].transactionId).toBe(impuesto.id);
    // Lo decisivo: NO se le escribió el valorCuota de la compra en cuotas.
    expect(result.enrichments[0].rawData.valorCuota).toBe(75);
    expect(result.corrections).toHaveLength(0);
    expect(
      result.discrepancias.filter((item) => item.campo === 'valorCuota'),
    ).toHaveLength(0);

    // La compra en cuotas no calza contra nada de este ciclo: va a insertar.
    expect(result.toInsert).toEqual([PAGO_ONLINE_PAGUIX]);
  });

  it('aun con un operacionId único en el lote, el candidato debe coincidir en descripción y cuotaTotal', () => {
    // Sólo la compra entra en el lote (operacionId único), pero la
    // transacción que lo lleva en la base es la fila de impuesto de otra
    // sección. Sin la corroboración por descripción/cuotaTotal, el paso 1
    // le reescribía $12.666 a una fila de $75.
    const impuesto = buildCandidate({
      id: 7,
      descripcion: 'IMPUESTO DECRETO LEY 3475',
      cuotaNumero: 1,
      cuotaTotal: 1,
      valorCuota: 75,
      operacionId: '10000901',
      rawData: { valorCuota: 75, operacionId: '10000901' },
    });

    const result = reconcileMovimientos([impuesto], [PAGO_ONLINE_PAGUIX]);

    expect(result.enrichments).toHaveLength(0);
    expect(result.corrections).toHaveLength(0);
    expect(result.toInsert).toEqual([PAGO_ONLINE_PAGUIX]);
    expect(result.soloEnPortalIds).toEqual([7]);
  });

  it('un operacionId único que sí corrobora descripción y cuotaTotal sigue calzando', () => {
    const compra = buildCandidate({
      id: 3,
      descripcion: 'PAGO ONLINE PAGUIX',
      cuotaNumero: 0,
      cuotaTotal: 3,
      valorCuota: 12660,
      operacionId: '10000901',
      rawData: { valorCuota: 12660, operacionId: '10000901' },
    });

    const result = reconcileMovimientos([compra], [PAGO_ONLINE_PAGUIX]);

    expect(result.enrichments).toHaveLength(1);
    expect(result.enrichments[0].transactionId).toBe(3);
    expect(result.enrichments[0].rawData.valorCuota).toBe(12666);
    expect(result.toInsert).toEqual([]);
  });
});

describe('C1 — operacionId no es único: planValorCuotaPropagation', () => {
  // Filas reales de junio: MERCADOPAGO*VIVERDE 00/06 $26.754 e IMPUESTO
  // DECRETO LEY 3475 $742 comparten codigoReferencia 040610000902.
  const descripcion = 'MERCADOPAGO*VIVERDE';
  const fechaCompra = '04/06/2026';
  const operacionId = '10000902';

  const impuestoHermanoFalso: PurchaseSiblingRow = {
    id: 99,
    descripcion: 'IMPUESTO DECRETO LEY 3475',
    cuotaNumero: 1,
    cuotaTotal: 1,
    fechaCompra,
    valorCuota: 742,
    operacionId,
  };

  it('el impuesto que comparte operacionId ya NO entra al pool de la misma compra', () => {
    const primary: PurchaseSiblingRow = {
      id: 10,
      descripcion,
      cuotaNumero: 3,
      cuotaTotal: 6,
      fechaCompra,
      valorCuota: 26754,
      operacionId,
    };

    const plan = planValorCuotaPropagation(
      [primary, impuestoHermanoFalso],
      primary,
      operacionId,
    );

    expect(plan.ambiguous).toBe(false);
    // Sin el fix, `siblingIds` traía el 99: la corrección de $26.754 se le
    // escribía encima al impuesto de $742.
    expect(plan.siblingIds).toEqual([]);
  });

  it('el impuesto ya no dispara `ambiguous` y la propagación real sobrevive', () => {
    const primary: PurchaseSiblingRow = {
      id: 10,
      descripcion,
      cuotaNumero: 3,
      cuotaTotal: 6,
      fechaCompra,
      valorCuota: 26754,
      operacionId,
    };
    const cuota1: PurchaseSiblingRow = { ...primary, id: 11, cuotaNumero: 1 };
    const cuota2: PurchaseSiblingRow = { ...primary, id: 12, cuotaNumero: 2 };

    const plan = planValorCuotaPropagation(
      [primary, cuota1, cuota2, impuestoHermanoFalso],
      primary,
      operacionId,
    );

    // Sin el fix: el impuesto (cuotaNumero 1) colisionaba con la cuota 1/6
    // real, `ambiguous` se iba a true y la corrección se descartaba entera y
    // en silencio — por una colisión ajena a la compra.
    expect(plan.ambiguous).toBe(false);
    expect([...plan.siblingIds].sort((a, b) => a - b)).toEqual([11, 12]);
  });

  it('un AVANCE EN CUOTAS con el centinela ya no se puede confundir con nada (el parser lo emite como null)', () => {
    // Junio: `AVANCE EN CUOTAS TE 00/09 $148.416` y `Avance en cuotas TEF
    // 00/12 $109.642` traían ambos codigoReferencia terminado en 00000000.
    // El parser ahora emite `operacionId: null`, y `matchesOperacion` exige
    // `Boolean(operacionIdPdf)`: sin id no hay pool que contaminar.
    const primary: PurchaseSiblingRow = {
      id: 20,
      descripcion: 'AVANCE EN CUOTAS TE',
      cuotaNumero: 0,
      cuotaTotal: 9,
      fechaCompra: '02/06/2026',
      valorCuota: 148416,
      operacionId: null,
    };
    const otroAvance: PurchaseSiblingRow = {
      id: 21,
      descripcion: 'Avance en cuotas TEF',
      cuotaNumero: 0,
      cuotaTotal: 12,
      fechaCompra: '16/06/2026',
      valorCuota: 109642,
      operacionId: null,
    };

    const plan = planValorCuotaPropagation([primary, otroAvance], primary, null);

    expect(plan.ambiguous).toBe(false);
    expect(plan.siblingIds).toEqual([]);
  });
});

describe('C3 — la fila insertada no puede llevar la descripción truncada del PDF', () => {
  // Caso real de agosto: el PDF trunca a 23 caracteres.
  const TRUNCADO = 'MERCADOPAGO*TALLERESNOR';
  const COMPLETO = 'MERCADOPAGO*TALLERESNORLA';
  const fechaCompra = '21/07/2026';

  const filaPdf = buildMovimiento({
    descripcion: TRUNCADO,
    cuotas: '02/03',
    cuotaNumero: 2,
    cuotaTotal: 3,
    valorCuota: 17327,
    montoTotal: 51980,
    montoCargo: 17327,
    fechaCompra,
    seccionPdf: 'E',
    codigoReferencia: '100810000903',
    operacionId: '10000903',
  });

  const historialCompleto: PurchaseSiblingRow = {
    id: 55,
    descripcion: COMPLETO,
    cuotaNumero: 1,
    cuotaTotal: 3,
    fechaCompra,
    valorCuota: 17327,
    operacionId: null,
  };

  it('no inserta cuando la compra ya existe en el historial de la fuente, aunque el nombre venga truncado', () => {
    const plan = planInsertions([filaPdf], [historialCompleto]);

    expect(plan.inserts).toEqual([]);
    expect(plan.yaEnHistorial).toEqual([filaPdf]);
  });

  it('demuestra el daño que evita: con el nombre truncado la compra se parte en dos claves de proyección', () => {
    const toTransaction = (
      id: number,
      nombreComercio: string,
      cuotaNumero: number,
    ): Transaction =>
      ({
        id,
        nombreComercio,
        fecha: new Date('2026-07-21T12:00:00.000Z'),
        monto: '17327',
        tipoOperacion: 'GASTO',
        comentarios: '',
        rawData: {
          statementType: 'facturados',
          cuotas: `${cuotaNumero}/3`,
          cuotaNumero,
          cuotaTotal: 3,
          valorCuota: 17327,
          scope: 'nacional',
          currency: 'CLP',
          fechaCompra,
          fechaFacturacion: '21/08/2026',
        },
      }) as unknown as Transaction;

    const partida = consolidatePurchases([
      toTransaction(55, COMPLETO, 1),
      toTransaction(56, TRUNCADO, 2),
    ]);
    // Dos compras donde hay una: cada mitad proyecta sus cuotas restantes.
    expect(partida).toHaveLength(2);

    const consolidada = consolidatePurchases([
      toTransaction(55, COMPLETO, 1),
      toTransaction(56, COMPLETO, 2),
    ]);
    expect(consolidada).toHaveLength(1);
    expect(consolidada[0].cuotaActual).toBe(2);
  });

  it('cuando igual se inserta, persiste el nombre COMPLETO del historial', () => {
    // Otra compra del mismo comercio, otra fecha: no es la misma compra, así
    // que sí se inserta — pero con el nombre completo, para que no nazca ya
    // partida de la clave de proyección ni esquive `uq_transaction_dedup`.
    const otraCompra = buildMovimiento({
      ...filaPdf,
      fechaCompra: '03/08/2026',
      cuotaNumero: 1,
      cuotas: '01/03',
    });

    const plan = planInsertions([otraCompra], [historialCompleto]);

    expect(plan.yaEnHistorial).toEqual([]);
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].nombreComercio).toBe(COMPLETO);
    // El rawData del PDF no se toca: sigue siendo el documento tal cual.
    expect(plan.inserts[0].movimiento.descripcion).toBe(TRUNCADO);
  });

  it('dos comercios distintos del historial empiezan igual → no se inventa la completación', () => {
    const otroComercio: PurchaseSiblingRow = {
      ...historialCompleto,
      id: 56,
      descripcion: 'MERCADOPAGO*TALLERESNORMMA',
      fechaCompra: '01/01/2026',
    };

    const plan = planInsertions(
      [buildMovimiento({ ...filaPdf, fechaCompra: '03/08/2026' })],
      [{ ...historialCompleto, fechaCompra: '01/01/2026' }, otroComercio],
    );

    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].nombreComercio).toBe(TRUNCADO);
  });

  it('una descripción corta (<10 caracteres normalizados) no se completa con cualquier cosa', () => {
    const corta = buildMovimiento({
      descripcion: 'UBER',
      cuotaTotal: 1,
      cuotaNumero: 1,
      valorCuota: 5000,
      fechaCompra: '03/08/2026',
    });
    const historial: PurchaseSiblingRow = {
      id: 70,
      descripcion: 'UBER EATS SANTIAGO',
      cuotaNumero: 1,
      cuotaTotal: 1,
      fechaCompra: '01/01/2026',
      valorCuota: 9000,
      operacionId: null,
    };

    const plan = planInsertions([corta], [historial]);

    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].nombreComercio).toBe('UBER');
  });

  it('sin historial de la fuente, todo se inserta tal cual', () => {
    const plan = planInsertions([filaPdf], []);

    expect(plan.yaEnHistorial).toEqual([]);
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].nombreComercio).toBe(TRUNCADO);
  });
});

/**
 * Regresión introducida por el primer fix de C3 y detectada en la re-revisión.
 *
 * `purchaseAlreadyInHistory` comparaba descripción + `cuotaTotal` +
 * `fechaCompra` pero NO `valorCuota`, con lo que quedaba estrictamente más
 * agresiva que `uq_transaction_dedup` —que sí incluye `monto`— y descartaba
 * filas que la base habría aceptado.
 *
 * Los datos son literales de los tres PDF reales: el 09/02/26 hay DOS
 * `FRUTA.COM CL FRUTA` en 12 cuotas, `codigoReferencia` 210810000905 y
 * 210810000906, $45.500 y $11.990 (compras de $546.000 y $143.880). Aparecen
 * en junio (05/12), julio (06/12) y agosto (07/12).
 */
describe('C3 — dos compras del mismo comercio, mismo día y mismas cuotas, distinto valorCuota', () => {
  const descripcion = 'FRUTA.COM CL FRUTA';
  const fechaCompra = '09/02/2026';

  const buildApple = (valorCuota: number, montoTotal: number, codigo: string) =>
    buildMovimiento({
      descripcion,
      statementType: 'facturados',
      cuotas: '07/12',
      cuotaNumero: 7,
      cuotaTotal: 12,
      valorCuota,
      montoTotal,
      montoCargo: valorCuota,
      fechaCompra,
      seccionPdf: 'E',
      codigoReferencia: codigo,
      operacionId: codigo.slice(-8),
    });

  const FRUTA_CARA = buildApple(45500, 546000, '210810000905');
  const FRUTA_BARATA = buildApple(11990, 143880, '210810000906');

  const historialApple = (valorCuota: number, id: number): PurchaseSiblingRow => ({
    id,
    descripcion,
    cuotaNumero: 6,
    cuotaTotal: 12,
    fechaCompra,
    valorCuota,
    operacionId: null,
  });

  it('caso A — ninguna en el historial: se insertan las dos', () => {
    const plan = planInsertions([FRUTA_CARA, FRUTA_BARATA], []);

    expect(plan.yaEnHistorial).toEqual([]);
    expect(plan.inserts).toHaveLength(2);
  });

  it('caso B — la de $45.500 ya está en el historial y llega la de $11.990: SE INSERTA', () => {
    // Éste es el caso normal, no el excepcional: una fila llega a `toInsert`
    // justamente porque el portal no la tenía en ese ciclo. Sin comparar
    // `valorCuota`, la compra de $143.880 se descartaba en silencio como
    // "duplicada en historial" y no entraba nunca.
    const plan = planInsertions([FRUTA_BARATA], [historialApple(45500, 80)]);

    expect(plan.yaEnHistorial).toEqual([]);
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].movimiento).toBe(FRUTA_BARATA);
  });

  it('caso B simétrico — la barata en el historial y llega la cara: también se inserta', () => {
    const plan = planInsertions([FRUTA_CARA], [historialApple(11990, 81)]);

    expect(plan.yaEnHistorial).toEqual([]);
    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].movimiento).toBe(FRUTA_CARA);
  });

  it('la supresión legítima sigue funcionando: MISMO valorCuota sí es la misma compra', () => {
    // Lo que C3 cerró no se reabre: `valorCuota` es constante entre las cuotas
    // de una misma compra, así que la fila de otro ciclo de ESTA compra sigue
    // sin insertarse.
    const plan = planInsertions([FRUTA_CARA], [historialApple(45500, 82)]);

    expect(plan.inserts).toEqual([]);
    expect(plan.yaEnHistorial).toEqual([FRUTA_CARA]);
  });

  it('una diferencia de un peso no fusiona compras (la identidad es exacta, no ±2)', () => {
    const plan = planInsertions([FRUTA_CARA], [historialApple(45499, 83)]);

    expect(plan.inserts).toHaveLength(1);
    expect(plan.yaEnHistorial).toEqual([]);
  });

  it('la hermana del mismo día completa el nombre truncado aunque su valorCuota difiera', () => {
    // Capa 1 de `resolveFullMerchantName`: misma fechaCompra y mismo
    // cuotaTotal, sólo cambia el valorCuota → es el mismo comercio, su nombre
    // completo es evidencia directa.
    const truncada = buildMovimiento({
      ...FRUTA_BARATA,
      descripcion: 'FRUTA.COM CL FRUT',
    });
    const plan = planInsertions([truncada], [
      { ...historialApple(45500, 84), descripcion: 'FRUTA.COM CL FRUTA STORE' },
    ]);

    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].nombreComercio).toBe('FRUTA.COM CL FRUTA STORE');
  });
});
