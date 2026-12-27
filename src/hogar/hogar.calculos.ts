import { OperationType } from 'src/common/enums/operation-type.enum';

/** Quién paga la tarjeta del mes: de dónde salió el monto nacional. */
export type OrigenTarjeta =
  | 'pdf'
  | 'manual'
  | 'transacciones'
  | 'proyeccion'
  | 'sin_datos';

export interface SemanaCasa {
  numero: number;
  desde: string;
  hasta: string;
  presupuesto: number;
  gastado: number;
  disponible: number;
}

interface MovimientoMonto {
  fecha: string;
  monto: number;
  tipoOperacion: OperationType;
}

export const redondear = (valor: number): number => Number(valor.toFixed(2));

/** Gasto neto: los ingresos (reembolsos, ventas) devuelven saldo. */
export const gastoNeto = (movimientos: MovimientoMonto[]): number =>
  redondear(
    movimientos.reduce(
      (total, m) =>
        total +
        (m.tipoOperacion === OperationType.INGRESO ? -m.monto : m.monto),
      0,
    ),
  );

/**
 * Semanas de 7 días desde el día 1; la última absorbe los días que sobran para
 * que ningún gasto del mes quede fuera de una semana.
 */
export function calcularSemanas(
  mes: string,
  cantidad: number,
  presupuestoSemanal: number,
  movimientos: MovimientoMonto[],
): SemanaCasa[] {
  const [anio, numeroMes] = mes.split('-').map(Number);
  const ultimoDia = new Date(Date.UTC(anio, numeroMes, 0)).getUTCDate();
  const dia = (d: number): string => `${mes}-${String(d).padStart(2, '0')}`;

  return Array.from({ length: Math.min(cantidad, 5) }, (_, i) => {
    const esUltima = i === Math.min(cantidad, 5) - 1;
    const desde = dia(Math.min(i * 7 + 1, ultimoDia));
    const hasta = dia(esUltima ? ultimoDia : (i + 1) * 7);
    const gastado = gastoNeto(
      movimientos.filter((m) => m.fecha >= desde && m.fecha <= hasta),
    );
    return {
      numero: i + 1,
      desde,
      hasta,
      presupuesto: presupuestoSemanal,
      gastado,
      disponible: redondear(presupuestoSemanal - gastado),
    };
  });
}

export function calcularUsoLibre(partes: {
  presupuesto: number;
  ahorroPorcentaje: number;
  tarjeta: number;
  cuentas: number;
  gastosSemanales: number;
  reservas: number;
}): { ahorro: number; usoLibre: number } {
  const ahorro = redondear(
    (partes.presupuesto * partes.ahorroPorcentaje) / 100,
  );
  return {
    ahorro,
    usoLibre: redondear(
      partes.presupuesto -
        ahorro -
        partes.tarjeta -
        partes.cuentas -
        partes.gastosSemanales -
        partes.reservas,
    ),
  };
}
