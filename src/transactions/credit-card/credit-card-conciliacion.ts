import { CargoProgramado } from 'src/cargos-programados/entities/cargo-programado.entity';
import { InstallmentPurchase } from './credit-card-projection.builders';
import {
  addMonthsToKey,
  monthKeyDiff,
  normalizeDescription,
} from './credit-card.utils';

/** Un cobro comparable, venga de lo que anotó el usuario o del banco. */
export interface ItemConciliable {
  id: number;
  descripcion: string;
  monto: number;
  cuotaTotal: number;
  /** Mes "YYYY-MM" de la primera cuota: igual en todas las cuotas. */
  inicio: string;
}

/** El banco redondea cada cuota; las compras en una cuota calzan exactas. */
export const TOLERANCIA_CUOTA = 2;
/**
 * Una compra en cuotas puede anotarse en un ciclo y partir en el siguiente. En
 * una cuota no se acepta: calzaría con otra compra del mismo monto ya facturada.
 */
const MAX_DIFERENCIA_MESES = 1;

export function cargoToItem(cargo: CargoProgramado): ItemConciliable {
  return {
    id: cargo.id,
    descripcion: cargo.nombre,
    monto: Number(cargo.montoCuota),
    cuotaTotal: cargo.cantCuotas,
    inicio: addMonthsToKey(cargo.mesReferencia, 1 - cargo.cuotaActual),
  };
}

export function purchaseToItem(purchase: InstallmentPurchase): ItemConciliable {
  // `facturados` en 00/NN es período de gracia: la cuota 1 cae el mes
  // siguiente. En `no_facturados`, `baseMonth` ya es el próximo corte.
  const offset =
    purchase.cuotaActual > 0
      ? 1 - purchase.cuotaActual
      : purchase.statementType === 'no_facturados'
        ? 0
        : 1;

  return {
    id: purchase.transactionId,
    descripcion: purchase.descripcion,
    monto: purchase.valorCuota,
    cuotaTotal: purchase.cuotaTotal,
    inicio: addMonthsToKey(purchase.baseMonth, offset),
  };
}

/**
 * Vincula lo anotado con lo cobrado por monto, cantidad de cuotas y calendario
 * (los nombres nunca coinciden: "Concierto" vs "BOLETOSMUNDO"). Cada cobro
 * se usa una sola vez. Primero calces 1 a 1; después un registro contra dos
 * cobros que suman lo mismo (ej: "Ipad" = dos compras FRUTA).
 *
 * Devuelve id del registro -> ids del banco.
 */
export function vincular(
  registros: ItemConciliable[],
  banco: ItemConciliable[],
): Map<number, number[]> {
  const resultado = new Map<number, number[]>();
  const libres = new Set(banco);

  const calza = (registro: ItemConciliable, cobros: ItemConciliable[]) => {
    const tolerancia = registro.cuotaTotal > 1 ? TOLERANCIA_CUOTA : 0;
    const suma = cobros.reduce((total, cobro) => total + cobro.monto, 0);
    return Math.abs(suma - registro.monto) <= tolerancia;
  };
  const usar = (registro: ItemConciliable, cobros: ItemConciliable[]) => {
    resultado.set(
      registro.id,
      cobros.map((cobro) => cobro.id),
    );
    cobros.forEach((cobro) => libres.delete(cobro));
  };
  const candidatos = (registro: ItemConciliable, diferencia: number) =>
    [...libres].filter(
      (cobro) =>
        cobro.cuotaTotal === registro.cuotaTotal &&
        Math.abs(monthKeyDiff(registro.inicio, cobro.inicio)) <= diferencia,
    );

  for (let dif = 0; dif <= MAX_DIFERENCIA_MESES; dif += 1) {
    for (const registro of registros) {
      if (resultado.has(registro.id)) continue;
      if (dif > 0 && registro.cuotaTotal <= 1) continue;
      const opciones = candidatos(registro, dif).filter((c) =>
        calza(registro, [c]),
      );
      const nombre = normalizeDescription(registro.descripcion);
      const elegido =
        opciones.find((c) => normalizeDescription(c.descripcion) === nombre) ??
        opciones[0];
      if (elegido) usar(registro, [elegido]);
    }
  }

  // Los pares exigen el mismo mes: con montos chicos, dos cobros cualesquiera
  // suman por casualidad mucho más seguido que uno solo.
  for (const registro of registros) {
    if (resultado.has(registro.id)) continue;
    const opciones = candidatos(registro, 0);
    const par = opciones
      .flatMap((a, i) => opciones.slice(i + 1).map((b) => [a, b]))
      .find((cobros) => calza(registro, cobros));
    if (par) usar(registro, par);
  }

  return resultado;
}
