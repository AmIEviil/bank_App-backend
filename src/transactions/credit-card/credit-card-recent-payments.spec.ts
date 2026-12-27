import { TransactionsService } from '../transactions.service';

describe('overview — pagos recientes', () => {
  it('muestra el día que publicó el banco también en invierno', async () => {
    const pago = (id: number, rawData: Record<string, unknown>) => ({
      id,
      nombreComercio: 'MONTO CANCELADO',
      // 02/07 a las 00:00 -03:00: en Chile todavía es 01/07 a las 23:00.
      fecha: new Date('2026-07-02T03:00:00.000Z'),
      monto: '1000.00',
      tipoOperacion: 'INGRESO',
      rawData: { scope: 'nacional', currency: 'CLP', isPayment: true, ...rawData },
    });
    const transactions = [pago(1, { fechaCompra: '02/07/2026' }), pago(2, {})];
    const noop = {} as never;
    const service = new TransactionsService(
      { find: jest.fn().mockResolvedValue(transactions) } as never,
      noop,
      noop,
      noop,
      noop,
      noop,
      noop,
    );

    const { recentPayments } = await service.getCreditCardOverviewByUser(1);

    expect(recentPayments.map((p) => p.fecha)).toEqual([
      '02/07/2026',
      '2026-07-02T03:00:00.000Z',
    ]);
  });
});
