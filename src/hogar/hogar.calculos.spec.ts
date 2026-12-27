import { OperationType } from 'src/common/enums/operation-type.enum';
import { calcularSemanas, calcularUsoLibre, gastoNeto } from './hogar.calculos';

const gasto = (fecha: string, monto: number) => ({
  fecha,
  monto,
  tipoOperacion: OperationType.GASTO,
});

describe('hogar.calculos', () => {
  it('reproduce el uso libre de la planilla de diciembre 2026', () => {
    const { ahorro, usoLibre } = calcularUsoLibre({
      presupuesto: 1931253 + 22425,
      ahorroPorcentaje: 10,
      tarjeta: 799288 + 136622,
      cuentas: 286700 + 170796,
      gastosSemanales: 200000,
      reservas: 0,
    });

    expect(ahorro).toBe(195367.8);
    expect(usoLibre).toBe(164904.2);
  });

  it('reparte los gastos en semanas y la última llega a fin de mes', () => {
    const semanas = calcularSemanas('2026-12', 4, 50000, [
      gasto('2026-12-01', 10000),
      gasto('2026-12-07', 5000),
      gasto('2026-12-08', 1000),
      gasto('2026-12-31', 60000),
    ]);

    expect(semanas.map((s) => [s.desde, s.hasta])).toEqual([
      ['2026-12-01', '2026-12-07'],
      ['2026-12-08', '2026-12-14'],
      ['2026-12-15', '2026-12-21'],
      ['2026-12-22', '2026-12-31'],
    ]);
    expect(semanas.map((s) => s.disponible)).toEqual([
      35000, 49000, 50000, -10000,
    ]);
  });

  it('no inventa días en febrero con cinco semanas', () => {
    const semanas = calcularSemanas('2027-02', 5, 50000, []);
    expect(semanas[4].hasta).toBe('2027-02-28');
  });

  it('un ingreso devuelve saldo', () => {
    expect(
      gastoNeto([
        gasto('2026-09-01', 5000),
        {
          fecha: '2026-09-02',
          monto: 2000,
          tipoOperacion: OperationType.INGRESO,
        },
      ]),
    ).toBe(3000);
  });
});
