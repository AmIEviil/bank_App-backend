import { Repository } from 'typeorm';
import { TransactionsService } from '../transactions.service';
import { Transaction } from '../entities/transaction.entity';
import {
  BANK_PROJECTION,
  BANK_PROJECTION_TOLERANCE,
  STATEMENT_CURRENT_MONTH,
  STATEMENT_ROWS,
  StatementFixtureRow,
} from './__fixtures__/estado-cuenta-2026-08';

/**
 * `GET /transactions/me/credit-card/overview` calcula sus cuotas con
 * `addInstallmentProjection`, un motor distinto al de
 * `GET /transactions/me/credit-card/projection`. El fixture del estado de
 * cuenta del 21-ago-2026 sirve de criterio de aceptación para los dos.
 */

const USER_ID = 1;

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

const buildService = (rows: StatementFixtureRow[]): TransactionsService => {
  const transactions = rows.map((row, index) => toTransaction(row, index + 1));
  const transactionsRepository = {
    find: jest.fn().mockResolvedValue(transactions),
  } as unknown as Repository<Transaction>;
  const noop = {} as never;

  return new TransactionsService(
    transactionsRepository,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
  );
};

/** Total proyectado por mes, sumando todos los scopes/monedas. */
const totalsByMonth = async (
  rows: StatementFixtureRow[],
): Promise<Map<string, number>> => {
  const overview =
    await buildService(rows).getCreditCardOverviewByUser(USER_ID);
  const totals = new Map<string, number>();

  for (const item of overview.projections) {
    totals.set(
      item.month,
      (totals.get(item.month) || 0) + item.projectedCharge,
    );
  }

  return totals;
};

describe('credit-card overview — proyección de cuotas', () => {
  beforeEach(() => {
    // `currentMonth` sale de `new Date()`: el fixture es el corte de agosto.
    jest.useFakeTimers().setSystemTime(new Date('2026-08-27T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('calza con la tabla VENCIMIENTO PRÓXIMOS 4 MESES del banco', async () => {
    const totals = await totalsByMonth(STATEMENT_ROWS);

    for (const [month, expected] of Object.entries(BANK_PROJECTION)) {
      const calculated = totals.get(month) || 0;
      expect(Math.abs(calculated - expected)).toBeLessThanOrEqual(
        BANK_PROJECTION_TOLERANCE,
      );
    }
  });

  it('deja vacío el mes del corte: su ciclo ya se facturó', async () => {
    const totals = await totalsByMonth(STATEMENT_ROWS);

    expect(totals.get(STATEMENT_CURRENT_MONTH)).toBeUndefined();
  });
});

describe('regresión — no_facturados no cobra una cuota extra en el mes del corte', () => {
  const noFacturado: StatementFixtureRow = {
    nombreComercio: 'BOLETOSMUNDO TC 2',
    fecha: '2026-08-11',
    monto: 135000,
    tipoOperacion: 'GASTO',
    rawData: {
      statementType: 'no_facturados',
      cuotas: '00/03',
      cuotaNumero: 0,
      cuotaTotal: 3,
      valorCuota: 45000,
      scope: 'nacional',
      currency: 'CLP',
      fechaCompra: '11/08/2026',
      fechaFacturacion: '21/08/2026',
    },
  };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-27T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('proyecta 3 cuotas en sep/oct/nov y nada en agosto', async () => {
    // Antes: `startOffset = 0` sobre la fecha de facturación + un
    // `remainingInstallments + 1` metían una 4.ª cuota en 2026-08.
    const totals = await totalsByMonth([noFacturado]);

    expect([...totals.keys()].sort()).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
    expect(totals.get('2026-09')).toBe(45000);
    expect(totals.get('2026-10')).toBe(45000);
    expect(totals.get('2026-11')).toBe(45000);
  });

  it('no proyecta más plata que la deuda de la compra', async () => {
    const totals = await totalsByMonth([noFacturado]);
    const proyectado = [...totals.values()].reduce(
      (total, value) => total + value,
      0,
    );

    expect(proyectado).toBe(135000);
  });

  it('respeta cuotas ya cobradas si el banco informa una cuota distinta de 00', async () => {
    const totals = await totalsByMonth([
      {
        ...noFacturado,
        rawData: { ...noFacturado.rawData, cuotas: '01/03', cuotaNumero: 1 },
      },
    ]);

    expect([...totals.keys()].sort()).toEqual(['2026-09', '2026-10']);
  });
});
