/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
export interface Movimiento {
  fecha: string;
  descripcion: string;
  channel: string;
  amount: number;
  balance: number;
  [key: string]: unknown;
}

const toNumber = (value: unknown, fallback = 0): number => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const cleaned = value.replaceAll(/[\s,$]/g, '').trim();
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
};

const resolveFecha = (mov: Record<string, unknown>): string => {
  if (typeof mov.fecha === 'string' && mov.fecha.trim().length > 0) {
    return mov.fecha;
  }

  if (typeof mov.date === 'string' && mov.date.trim().length > 0) {
    return mov.date;
  }

  if (
    typeof mov.fechaCompra === 'string' &&
    mov.fechaCompra.trim().length > 0
  ) {
    return mov.fechaCompra;
  }

  if (
    typeof mov.fechaFacturacion === 'string' &&
    mov.fechaFacturacion.trim().length > 0
  ) {
    return mov.fechaFacturacion;
  }

  return '';
};

const resolveDescripcion = (mov: Record<string, unknown>): string => {
  if (
    typeof mov.descripcion === 'string' &&
    mov.descripcion.trim().length > 0
  ) {
    return mov.descripcion;
  }

  if (
    typeof mov.description === 'string' &&
    mov.description.trim().length > 0
  ) {
    return mov.description;
  }

  if (
    typeof mov.nombreComercio === 'string' &&
    mov.nombreComercio.trim().length > 0
  ) {
    return mov.nombreComercio;
  }

  return 'SIN_DESCRIPCION';
};

// Ahora indicamos que la función retorna un array de Movimiento: Movimiento[]
export const formatMovimientos = (movimientos: string): Movimiento[] => {
  try {
    const parsed = JSON.parse(movimientos);

    if (Array.isArray(parsed)) {
      // Preservar el payload original y normalizar los campos mínimos requeridos.
      return parsed.map(
        (mov: any): Movimiento => ({
          ...(mov as Record<string, unknown>),
          fecha: resolveFecha(mov as Record<string, unknown>),
          descripcion: resolveDescripcion(mov as Record<string, unknown>),
          channel:
            (typeof mov.channel === 'string' && mov.channel) ||
            (typeof mov.canal === 'string' ? mov.canal : 'BANCO_CHILE'),
          amount: toNumber(
            mov.amount ?? mov.montoNeto ?? mov.monto ?? mov.valorCuota,
            0,
          ),
          balance: toNumber(mov.balance ?? mov.saldo, 0),
        }),
      );
    }

    // Si no es un array, devolvemos uno vacío para mantener la consistencia del tipo
    console.warn('El formato de movimientos no es un array.');
    return [];
  } catch (error) {
    console.error('Error al parsear movimientos:', error);
    // En caso de error, también devolvemos un array vacío
    return [];
  }
};
