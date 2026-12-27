import { Transaction } from '../entities/transaction.entity';
import {
  CargoProgramado,
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from 'src/cargos-programados/entities/cargo-programado.entity';
import { ProjectionTipoCambio } from './credit-card.types';
import {
  buildMonth,
  collectCrawlerMovements,
  collectManualMovements,
  computeAutoHorizon,
  consolidatePurchases,
  toInstallmentPurchase,
} from './credit-card-projection.builders';
import { addMonthsToKey } from './credit-card.utils';
import {
  BANK_PROJECTION,
  BANK_PROJECTION_TOLERANCE,
  STATEMENT_CURRENT_MONTH,
  STATEMENT_ROWS,
  StatementFixtureRow,
} from './__fixtures__/estado-cuenta-2026-08';

const SIN_TIPO_CAMBIO: ProjectionTipoCambio = {
  disponible: false,
  codigo: 'dolar',
  nombre: 'Dólar observado',
  valor: 0,
  fecha: '',
};

const toTransaction = (row: StatementFixtureRow, id: number): Transaction =>
  ({
    id,
    nombreComercio: row.nombreComercio,
    fecha: new Date(`${row.fecha}T12:00:00.000Z`),
    monto: row.monto,
    tipoOperacion: row.tipoOperacion,
    comentarios: '',
    rawData: row.rawData,
  }) as unknown as Transaction;

const statementTransactions = (): Transaction[] =>
  STATEMENT_ROWS.map((row, index) => toTransaction(row, index + 1));

/** Suma proyectada por mes con la misma lógica que usa el service. */
const projectByMonth = (
  transactions: Transaction[],
  currentMonth: string,
): Map<string, number> => {
  const totals = new Map<string, number>();

  for (const purchase of consolidatePurchases(transactions)) {
    for (const { month, movement } of collectCrawlerMovements(
      purchase,
      currentMonth,
    )) {
      totals.set(month, (totals.get(month) || 0) + movement.amount);
    }
  }

  return totals;
};

describe('credit-card projection — estado de cuenta 21-ago-2026', () => {
  it('calza con la tabla VENCIMIENTO PRÓXIMOS 4 MESES del banco', () => {
    const totals = projectByMonth(
      statementTransactions(),
      STATEMENT_CURRENT_MONTH,
    );

    for (const [month, expected] of Object.entries(BANK_PROJECTION)) {
      const calculated = totals.get(month) || 0;
      expect(Math.abs(calculated - expected)).toBeLessThanOrEqual(
        BANK_PROJECTION_TOLERANCE,
      );
    }
  });

  it('deja vacío el mes del corte: su ciclo ya se facturó', () => {
    const totals = projectByMonth(
      statementTransactions(),
      STATEMENT_CURRENT_MONTH,
    );

    expect(totals.get(STATEMENT_CURRENT_MONTH)).toBeUndefined();
  });

  it('no proyecta el pago del período ni las compras en una cuota', () => {
    const purchases = consolidatePurchases(statementTransactions());
    const descripciones = purchases.map((purchase) => purchase.descripcion);

    expect(descripciones).not.toContain('MONTO CANCELADO');

    const unaCuota = purchases.filter(
      (purchase) => purchase.cuotaTotal === 1 && purchase.cuotaActual === 1,
    );
    for (const purchase of unaCuota) {
      expect(
        collectCrawlerMovements(purchase, STATEMENT_CURRENT_MONTH),
      ).toEqual([]);
    }
  });

  it('no colapsa dos compras distintas del mismo comercio con las mismas cuotas', () => {
    // El estado trae dos FRUTA.COM CL FRUTA en 07/12 comprados el mismo día
    // ($45.500 y $11.990) y dos MERCADOPAGO*BUENATIENDA en 02/03.
    const purchases = consolidatePurchases(statementTransactions());

    const fruta = purchases.filter(
      (purchase) => purchase.descripcion === 'FRUTA.COM CL FRUTA',
    );
    const buenatienda = purchases.filter(
      (purchase) => purchase.descripcion === 'MERCADOPAGO*BUENATIENDA',
    );

    expect(fruta.map((purchase) => purchase.valorCuota).sort()).toEqual([
      11990, 45500,
    ]);
    expect(buenatienda.map((purchase) => purchase.valorCuota).sort()).toEqual([
      27500, 30100,
    ]);
    expect(new Set(purchases.map((purchase) => purchase.key)).size).toBe(
      purchases.length,
    );
  });

  it('consolida la misma compra facturada mes a mes en un solo compromiso', () => {
    // La misma compra repetida como 19/36 y 20/36 debe quedar en un registro,
    // con la cuota más avanzada.
    const tecnoline = STATEMENT_ROWS.find(
      (row) => row.nombreComercio === 'TECNOLINE PARQUE NO',
    )!;
    const mesAnterior: StatementFixtureRow = {
      ...tecnoline,
      fecha: '2026-07-21',
      rawData: {
        ...tecnoline.rawData,
        cuotas: '19/36',
        cuotaNumero: 19,
        fechaFacturacion: '21/07/2026',
      },
    };

    const purchases = consolidatePurchases([
      toTransaction(tecnoline, 1),
      toTransaction(mesAnterior, 2),
    ]);

    expect(purchases).toHaveLength(1);
    expect(purchases[0].cuotaActual).toBe(20);
  });

  it('estira el horizonte auto hasta la última cuota del compromiso más largo', () => {
    // TECNOLINE PARQUE NO va en 20/36: quedan 16 cuotas, sep-2026 → dic-2027.
    // El bucket del mes de corte cuenta, así que son 17 meses.
    const horizon = computeAutoHorizon(
      consolidatePurchases(statementTransactions()),
      [],
      STATEMENT_CURRENT_MONTH,
    );

    expect(horizon).toBe(17);
    expect(addMonthsToKey(STATEMENT_CURRENT_MONTH, horizon - 1)).toBe(
      '2027-12',
    );
  });
});

describe('regresión §2.1 — no_facturados se ancla al próximo ciclo', () => {
  const noFacturado: StatementFixtureRow = {
    nombreComercio: 'PUNTO BOLETO SPA WB',
    fecha: '2026-08-21',
    monto: 180000,
    tipoOperacion: 'GASTO',
    rawData: {
      statementType: 'no_facturados',
      cuotas: '00/03',
      cuotaNumero: 0,
      cuotaTotal: 3,
      valorCuota: 60000,
      scope: 'nacional',
      currency: 'CLP',
      fechaCompra: '2026-06-25',
      fechaFacturacion: '2026-06-25',
    },
  };

  it('proyecta las 3 cuotas en sep/oct/nov y no en el mes de compra', () => {
    const purchase = toInstallmentPurchase(toTransaction(noFacturado, 1));
    expect(purchase).not.toBeNull();

    const movements = collectCrawlerMovements(purchase!, '2026-08');

    expect(movements.map((item) => item.month)).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
    expect(movements.map((item) => item.movement.cuotaLabel)).toEqual([
      '1/3',
      '2/3',
      '3/3',
    ]);
    expect(
      movements.reduce((total, item) => total + item.movement.amount, 0),
    ).toBe(180000);
  });

  it('una compra del PDF no se corre de mes al cambiar el calendario', () => {
    const purchase = toInstallmentPurchase(
      toTransaction(
        {
          ...noFacturado,
          rawData: {
            ...noFacturado.rawData,
            interfaceVersion: 'tc-pdf-v1',
            fechaFacturacion: '22/12/2026',
          },
        },
        1,
      ),
    );

    for (const hoy of ['2026-11', '2026-12']) {
      expect(
        collectCrawlerMovements(purchase!, hoy).map((item) => item.month),
      ).toEqual(['2026-12', '2027-01', '2027-02']);
    }
  });

  it('respeta cuotas ya cobradas si el banco informa una cuota distinta de 00', () => {
    const purchase = toInstallmentPurchase(
      toTransaction(
        {
          ...noFacturado,
          rawData: { ...noFacturado.rawData, cuotas: '01/03', cuotaNumero: 1 },
        },
        1,
      ),
    );

    const movements = collectCrawlerMovements(purchase!, '2026-08');

    expect(movements).toHaveLength(2);
    expect(movements.map((item) => item.movement.cuotaLabel)).toEqual([
      '2/3',
      '3/3',
    ]);
  });
});

describe('regresión §2.2 — valorCuota estimado', () => {
  const sinValorCuota = (monto: number, cuotaTotal: number): Transaction =>
    toTransaction(
      {
        nombreComercio: 'COMERCIO SIN VALOR CUOTA',
        fecha: '2026-08-21',
        monto,
        tipoOperacion: 'GASTO',
        rawData: {
          statementType: 'no_facturados',
          cuotas: `00/${String(cuotaTotal).padStart(2, '0')}`,
          cuotaNumero: 0,
          cuotaTotal,
          scope: 'nacional',
          currency: 'CLP',
          fechaCompra: '2026-08-11',
          fechaFacturacion: '2026-08-21',
        },
      },
      1,
    );

  it('redondea al peso y marca la cuota como estimada', () => {
    const purchase = toInstallmentPurchase(sinValorCuota(44980, 6));

    expect(purchase!.valorCuota).toBe(7497);
    expect(purchase!.valorCuotaEstimado).toBe(true);
  });

  it('puede desviarse un peso del banco, y por eso queda marcada', () => {
    // El banco cobró $12.666 en este caso; 38.000/3 = 12.666,67 redondea a
    // 12.667. No hay regla para adivinar hacia dónde redondea el banco, así
    // que el motor redondea y deja la marca para que la UI lo advierta.
    const purchase = toInstallmentPurchase(sinValorCuota(38000, 3));

    expect(purchase!.valorCuota).toBe(12667);
    expect(purchase!.valorCuotaEstimado).toBe(true);
  });

  it('no marca estimada la cuota que el banco sí informa', () => {
    const purchase = toInstallmentPurchase(
      toTransaction(
        {
          nombreComercio: 'MERCADOPAGO*VIVERDE',
          fecha: '2026-08-21',
          monto: 25000,
          tipoOperacion: 'GASTO',
          rawData: {
            statementType: 'facturados',
            cuotas: '02/06',
            cuotaNumero: 2,
            cuotaTotal: 6,
            valorCuota: 25000,
            scope: 'nacional',
            currency: 'CLP',
            fechaFacturacion: '2026-08-21',
          },
        },
        1,
      ),
    );

    expect(purchase!.valorCuota).toBe(25000);
    expect(purchase!.valorCuotaEstimado).toBe(false);
  });
});

describe('cierre de compromisos', () => {
  const cargo = (overrides: Partial<CargoProgramado>): CargoProgramado =>
    ({
      id: 1,
      nombre: 'Cargo',
      montoCuota: '10000',
      cuotaActual: 1,
      cantCuotas: 1,
      mesReferencia: '2026-09',
      tipo: CargoProgramadoTipo.CUOTA,
      moneda: CargoProgramadoMoneda.CLP,
      activo: true,
      notas: null,
      ...overrides,
    }) as unknown as CargoProgramado;

  it('marca esUltima y lo reporta en closing con su alivio', () => {
    // PAGO ONLINE PAGUIX va en 02/03: su última cuota cae en septiembre.
    const purchases = consolidatePurchases(statementTransactions());
    const paguix = purchases.find(
      (purchase) => purchase.descripcion === 'PAGO ONLINE PAGUIX',
    );

    const movements = collectCrawlerMovements(
      paguix!,
      STATEMENT_CURRENT_MONTH,
    ).map((item) => item.movement);

    expect(movements).toHaveLength(1);
    expect(movements[0].esUltima).toBe(true);

    const month = buildMonth('2026-09', movements, SIN_TIPO_CAMBIO);

    expect(month.closing).toHaveLength(1);
    expect(month.closing[0].descripcion).toBe('PAGO ONLINE PAGUIX');
    expect(month.aliviosProximoMes).toBe(12666);
  });

  it('no cuenta un AJUSTE como alivio: es reembolso, no cierre', () => {
    const [ajuste] = collectManualMovements(
      cargo({
        id: 7,
        nombre: 'Pago cuota Rush',
        montoCuota: '-30000',
        tipo: CargoProgramadoTipo.AJUSTE,
      }),
      ['2026-09'],
    );

    expect(ajuste.movement.esUltima).toBe(true);

    const month = buildMonth('2026-09', [ajuste.movement], SIN_TIPO_CAMBIO);

    expect(month.closing).toEqual([]);
    expect(month.aliviosProximoMes).toBe(0);
    expect(month.totalAjustesCLP).toBe(-30000);
  });

  it('el planKey agrupa la misma compra en todos los meses', () => {
    const purchases = consolidatePurchases(statementTransactions());
    const tecnoline = purchases.find(
      (purchase) => purchase.descripcion === 'TECNOLINE PARQUE NO',
    );

    const movements = collectCrawlerMovements(
      tecnoline!,
      STATEMENT_CURRENT_MONTH,
    ).map((item) => item.movement);

    const planKeys = new Set(movements.map((movement) => movement.planKey));
    const ids = new Set(movements.map((movement) => movement.id));

    expect(planKeys.size).toBe(1);
    expect(ids.size).toBe(movements.length);
    expect(movements[movements.length - 1].esUltima).toBe(true);
    expect(movements[movements.length - 1].cuotaLabel).toBe('36/36');
  });
});
