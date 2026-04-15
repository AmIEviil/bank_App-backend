/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
export interface Movimiento {
  fecha: string;
  descripcion: string;
  channel: string;
  amount: number;
  balance: number;
}

// Ahora indicamos que la función retorna un array de Movimiento: Movimiento[]
export const formatMovimientos = (movimientos: string): Movimiento[] => {
  try {
    const parsed = JSON.parse(movimientos);

    if (Array.isArray(parsed)) {
      // Retornamos directamente el mapeo de los objetos
      return parsed.map(
        (mov: any): Movimiento => ({
          fecha: mov.date || mov.fecha, // Mapeo desde el JSON de Python a tu Interfaz
          descripcion: mov.description || mov.descripcion,
          channel: mov.channel,
          amount: mov.amount,
          balance: mov.balance,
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
