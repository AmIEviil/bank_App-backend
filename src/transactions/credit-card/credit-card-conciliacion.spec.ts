import { Repository } from 'typeorm';
import {
  CargoProgramado,
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from 'src/cargos-programados/entities/cargo-programado.entity';
import { CiclosFacturacionService } from 'src/ciclos-facturacion/ciclos-facturacion.service';
import { OperationType } from 'src/common/enums/operation-type.enum';
import { Transaction } from '../entities/transaction.entity';
import { ItemConciliable, vincular } from './credit-card-conciliacion';
import { CreditCardConciliacionService } from './credit-card-conciliacion.service';
import {
  collectManualMovements,
  consolidatePurchases,
  findCargosVinculados,
} from './credit-card-projection.builders';

const item = (
  id: number,
  monto: number,
  cuotaTotal = 3,
  inicio = '2026-12',
  descripcion = `item ${id}`,
): ItemConciliable => ({ id, monto, cuotaTotal, inicio, descripcion });

const cobro = (
  id: number,
  nombreComercio: string,
  valorCuota: number,
  cuotaNumero: number,
  cuotaTotal: number,
  extra: Record<string, unknown> = {},
): Transaction =>
  ({
    id,
    nombreComercio,
    fecha: new Date('2026-11-05T12:00:00.000Z'),
    monto: valorCuota,
    tipoOperacion: OperationType.GASTO,
    rawData: {
      statementType: 'facturados',
      scope: 'nacional',
      currency: 'CLP',
      cargoCurrency: 'CLP',
      fechaCompra: '05/11/2026',
      fechaFacturacion: '20/11/2026',
      cuotaNumero,
      cuotaTotal,
      cuotas: `${cuotaNumero}/${cuotaTotal}`,
      valorCuota,
      montoCargo: valorCuota,
      ...extra,
    },
  }) as unknown as Transaction;

const cargo = (
  id: number,
  nombre: string,
  montoCuota: number,
  cuotaActual: number,
  cantCuotas: number,
  tipo = CargoProgramadoTipo.CUOTA,
): CargoProgramado =>
  ({
    id,
    nombre,
    montoCuota: String(montoCuota),
    cuotaActual,
    cantCuotas,
    mesReferencia: '2026-11',
    tipo,
    moneda: CargoProgramadoMoneda.CLP,
    activo: true,
  }) as CargoProgramado;

describe('vincular', () => {
  it('calza por monto y cuotas aunque el nombre sea distinto', () => {
    expect(vincular([item(1, 10664)], [item(9, 10663)])).toEqual(
      new Map([[1, [9]]]),
    );
  });

  it('no usa dos veces el mismo cobro', () => {
    const vinculos = vincular([item(1, 5000), item(2, 5000)], [item(9, 5000)]);
    expect([...vinculos]).toEqual([[1, [9]]]);
  });

  it('en una cuota exige monto exacto', () => {
    expect(vincular([item(1, 13471, 1)], [item(9, 13470, 1)]).size).toBe(0);
  });

  it('no liga una compra suelta con otra igual del ciclo anterior', () => {
    expect(
      vincular([item(1, 17700, 1)], [item(9, 17700, 1, '2026-11')]).size,
    ).toBe(0);
  });

  it('separa compras iguales de otra fecha u otra cantidad de cuotas', () => {
    expect(
      vincular([item(1, 5000)], [item(8, 5000, 6), item(9, 5000, 3, '2026-09')])
        .size,
    ).toBe(0);
  });

  it('un registro puede ser la suma de dos cobros', () => {
    expect(
      vincular([item(1, 57490, 12)], [item(8, 45500, 12), item(9, 11990, 12)]),
    ).toEqual(new Map([[1, [8, 9]]]));
  });
});

describe('consolidatePurchases', () => {
  it('une cuotas de una compra aunque el banco las redondee distinto', () => {
    const ids = (transactions: Transaction[]) =>
      consolidatePurchases(transactions).map((p) => p.transactionId);
    const octubre = { fechaFacturacion: '22/10/2026' };

    expect(
      ids([
        cobro(1, 'AGUJAS', 24966, 2, 3, octubre),
        cobro(2, 'AGUJAS', 24968, 3, 3),
      ]),
    ).toEqual([2]);
    // Dos compras distintas en la misma cuota se conservan.
    expect(
      ids([cobro(1, 'AGUJAS', 24966, 2, 3), cobro(2, 'AGUJAS', 24968, 2, 3)]),
    ).toEqual([1, 2]);
  });
});

describe('findCargosVinculados', () => {
  it('vincula cuotas de meses distintos de la misma compra, nunca ajustes', () => {
    const purchases = consolidatePurchases([
      cobro(10, 'BOLETOSMUNDO', 74800, 2, 3),
    ]);
    const vinculados = findCargosVinculados(
      [
        cargo(1, 'Concierto', 74800, 2, 3),
        cargo(2, 'Ajuste', -49867, 2, 3, CargoProgramadoTipo.AJUSTE),
      ],
      purchases,
    );
    expect([...vinculados]).toEqual([[1, [purchases[0].key]]]);
  });

  it('indica qué cobro del banco cubre el cargo anotado', () => {
    const purchases = consolidatePurchases([
      cobro(10, 'AVANCE EN CUOTAS TEF TASA INT. 1,59%', 74800, 2, 12),
      cobro(11, 'NETFLIX', 9000, 2, 6),
    ]);
    const viaje = cargo(1, 'Avance viaje', 74800, 2, 12);
    // Mismo nombre que el banco pero otro monto: también es duplicado.
    const netflix = cargo(2, 'Netflix', 9500, 2, 6);
    const libre = cargo(3, 'Otro', 5000, 1, 3);
    const cargos = [viaje, netflix, libre];
    const vinculados = findCargosVinculados(cargos, purchases);
    const keyDe = (id: number) =>
      purchases.find((purchase) => purchase.transactionId === id)?.key;

    expect(
      cargos.map((c) => {
        const [{ movement }] = collectManualMovements(
          c,
          ['2026-12'],
          vinculados,
        );
        return [movement.duplicado, movement.duplicadoDe];
      }),
    ).toEqual([
      [true, [keyDe(10)]],
      [true, [keyDe(11)]],
      [false, []],
    ]);
  });
});

describe('CreditCardConciliacionService', () => {
  const conciliar = (transactions: Transaction[], cargos: CargoProgramado[]) =>
    new CreditCardConciliacionService(
      {
        find: () => Promise.resolve(transactions),
      } as unknown as Repository<Transaction>,
      {
        find: () => Promise.resolve(cargos),
      } as unknown as Repository<CargoProgramado>,
      {
        getMontoFacturado: () =>
          Promise.resolve({ monto: 100000, origen: 'pdf' }),
      } as unknown as CiclosFacturacionService,
    ).getConciliacion(1, '2026-11');

  it('separa conciliados, solo banco y solo registro', async () => {
    const resultado = await conciliar(
      [
        cobro(10, 'TECNOLINE', 48194, 23, 36),
        cobro(11, 'COMISION', 4965, 1, 1),
        cobro(12, 'GRACIA', 9999, 0, 3),
        cobro(13, 'OTRO MES', 100, 1, 1, { fechaFacturacion: '20/10/2026' }),
      ],
      [
        cargo(1, 'iPhone', 48194, 23, 36),
        cargo(2, 'Completon', 13960, 1, 1),
        cargo(3, 'Papá', -100, 1, 3, CargoProgramadoTipo.AJUSTE),
      ],
    );

    expect(
      resultado.conciliados.map((c) => [c.registro.id, c.banco[0].id]),
    ).toEqual([[1, 10]]);
    expect(resultado.soloBanco.map((c) => c.id)).toEqual([11]);
    expect(resultado.soloRegistro.map((c) => c.id)).toEqual([2]);
    expect(resultado.totalRegistrado).toBe(62154);
    expect(resultado.diferencia).toBe(37846);
  });

  it('usa cuotas guardadas en otro ciclo y compras confirmadas por el PDF', async () => {
    const resultado = await conciliar(
      [
        cobro(10, 'DEPORT', 26997, 1, 3, { fechaFacturacion: '22/10/2026' }),
        cobro(11, 'BURGER UNOS', 12620, 1, 1, {
          statementType: 'no_facturados',
          origen: 'crawler+pdf',
        }),
        cobro(12, 'SIN CONFIRMAR', 49990, 1, 3, {
          statementType: 'no_facturados',
        }),
        cobro(13, 'TERMINADA', 500, 3, 3, { fechaFacturacion: '22/10/2026' }),
      ],
      [],
    );
    expect(resultado.soloBanco.map((c) => [c.id, c.cuotaLabel])).toEqual([
      [10, '2/3'],
      [11, '1/1'],
    ]);
  });
});
