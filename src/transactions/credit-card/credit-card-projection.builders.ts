import { Transaction } from '../entities/transaction.entity';
import {
  CargoProgramado,
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from 'src/cargos-programados/entities/cargo-programado.entity';
import {
  CreditCardCurrency,
  CreditCardProjectionResponse,
  CreditCardScope,
  ProjectionClosingItem,
  ProjectionMonth,
  ProjectionMovement,
  ProjectionMovementKind,
  ProjectionTipoCambio,
} from './credit-card.types';
import {
  cargoToItem,
  purchaseToItem,
  TOLERANCIA_CUOTA,
  vincular,
} from './credit-card-conciliacion';
import {
  addMonthsToKey,
  monthKeyDiff,
  normalizeDescription,
  parseDateFlex,
  parseInstallments,
  resolveCargoAmount,
  resolveCreditCurrency,
  resolveCreditScope,
  resolveIsPayment,
  resolvePaymentAmount,
  toMonthKeyUtc,
  toPositiveNumber,
  toRawDataRecord,
  toStringValue,
} from './credit-card.utils';

export const DEFAULT_PROJECTION_HORIZON = 6;
export const MAX_PROJECTION_HORIZON = 36;

/** Compra en cuotas ya consolidada: un registro por compra, no por mes facturado. */
export interface InstallmentPurchase {
  key: string;
  transactionId: number;
  descripcion: string;
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  statementType: string;
  cuotaActual: number;
  cuotaTotal: number;
  valorCuota: number;
  /** true cuando `valorCuota` se estimó porque el banco no lo informó. */
  valorCuotaEstimado: boolean;
  baseMonth: string;
  /**
   * Mes del corte en que entra una compra no facturada. Sólo desde el PDF: en
   * las filas del crawler `fechaFacturacion` puede ser la fecha de compra.
   */
  proximoCorte: string | null;
  fechaOrden: number;
  comentarios: string;
}

/** Movimiento proyectado junto al mes en que cae. */
export interface DatedMovement {
  month: string;
  movement: ProjectionMovement;
}

export function toMovementKind(
  tipo: CargoProgramadoTipo,
): ProjectionMovementKind {
  if (tipo === CargoProgramadoTipo.RECURRENTE) return 'RECURRENTE';
  if (tipo === CargoProgramadoTipo.AJUSTE) return 'AJUSTE';
  return 'CUOTA';
}

export function buildDedupKey(descripcion: string, cantCuotas: number): string {
  return `${normalizeDescription(descripcion)}|${cantCuotas}`;
}

export function normalizeHorizon(horizonMonths: number): number {
  const value = Number(horizonMonths);
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_PROJECTION_HORIZON;
  }
  return Math.min(Math.floor(value), MAX_PROJECTION_HORIZON);
}

/**
 * Identidad de una compra en cuotas a lo largo de los meses.
 *
 * `nombre|cuotas|moneda|scope` no basta: el estado del 21-ago-2026 trae dos
 * compras `FRUTA.COM CL FRUTA` en 07/12 el mismo día ($45.500 y $11.990) y dos
 * `MERCADOPAGO*BUENATIENDA` en 02/03. Con la clave corta una tapaba a la otra y
 * la proyección perdía la diferencia todos los meses.
 *
 * `fechaCompra` y `valorCuota` son estables mes a mes para la misma compra
 * —cambia `cuotaActual`, no ellos— así que separan compras distintas sin
 * romper la consolidación.
 */
function buildPurchaseKey(parts: {
  descripcion: string;
  cuotaTotal: number;
  currency: CreditCardCurrency;
  scope: CreditCardScope;
  fechaCompra: string;
  valorCuota: number;
}): string {
  return [
    normalizeDescription(parts.descripcion),
    parts.cuotaTotal,
    parts.currency,
    parts.scope,
    parts.fechaCompra,
    parts.valorCuota,
  ].join('|');
}

export function toInstallmentPurchase(
  transaction: Transaction,
): InstallmentPurchase | null {
  const rawData = toRawDataRecord(transaction.rawData);
  const statementType = toStringValue(rawData.statementType).toLowerCase();
  if (statementType !== 'facturados' && statementType !== 'no_facturados') {
    return null;
  }

  const cargo = resolveCargoAmount(rawData, transaction);
  const payment = resolvePaymentAmount(rawData, transaction);
  if (resolveIsPayment(rawData, cargo, payment) || cargo <= 0) {
    return null;
  }

  const installments = parseInstallments(rawData);
  if (installments.total <= 0) {
    return null;
  }

  const scope = resolveCreditScope(rawData.scope);
  const currency = resolveCreditCurrency(rawData, scope, false);

  // El banco no reparte el monto en partes iguales: redondea para arriba o
  // para abajo según el caso ($38.000/3 = $12.666, $51.980/3 = $17.327).
  // Sin `valorCuota` informado sólo podemos redondear y marcarlo como estimado.
  const valorCuotaBanco = toPositiveNumber(rawData.valorCuota);
  const valorCuotaEstimado = valorCuotaBanco <= 0;
  const valorCuota = valorCuotaEstimado
    ? Math.round(cargo / installments.total)
    : valorCuotaBanco;

  if (valorCuota <= 0) {
    return null;
  }

  const baseDate = parseDateFlex(
    toStringValue(rawData.fechaFacturacion) ||
      toStringValue(rawData.fechaCompra) ||
      transaction.fecha.toISOString(),
  );

  return {
    key: buildPurchaseKey({
      descripcion: transaction.nombreComercio,
      cuotaTotal: installments.total,
      currency,
      scope,
      fechaCompra: toStringValue(rawData.fechaCompra),
      valorCuota,
    }),
    transactionId: transaction.id,
    descripcion: transaction.nombreComercio,
    scope,
    currency,
    statementType,
    cuotaActual: installments.current,
    cuotaTotal: installments.total,
    valorCuota,
    valorCuotaEstimado,
    baseMonth: toMonthKeyUtc(baseDate),
    proximoCorte:
      statementType === 'no_facturados' &&
      toStringValue(rawData.interfaceVersion) === 'tc-pdf-v1' &&
      toStringValue(rawData.fechaFacturacion)
        ? toMonthKeyUtc(baseDate)
        : null,
    fechaOrden: transaction.fecha.getTime(),
    comentarios: transaction.comentarios || '',
  };
}

export function shouldReplacePurchase(
  current: InstallmentPurchase,
  next: InstallmentPurchase,
): boolean {
  if (next.cuotaActual !== current.cuotaActual) {
    return next.cuotaActual > current.cuotaActual;
  }

  // A igual cuota, lo ya facturado manda sobre lo no facturado.
  if (next.statementType !== current.statementType) {
    return next.statementType === 'facturados';
  }

  if (next.baseMonth !== current.baseMonth) {
    return next.baseMonth > current.baseMonth;
  }

  return next.fechaOrden > current.fechaOrden;
}

/**
 * Una misma compra aparece facturada mes a mes (cuota 21/24, 22/24, 23/24…).
 * Sin consolidar, cada registro proyectaría sus cuotas restantes y el total
 * quedaría multiplicado. Nos quedamos con la cuota más avanzada de cada compra.
 */
export function consolidatePurchases(
  transactions: Transaction[],
): InstallmentPurchase[] {
  const grouped = new Map<string, InstallmentPurchase>();

  for (const transaction of transactions) {
    const purchase = toInstallmentPurchase(transaction);
    if (!purchase) {
      continue;
    }

    const existing = grouped.get(purchase.key);
    if (!existing || shouldReplacePurchase(existing, purchase)) {
      grouped.set(purchase.key, purchase);
    }
  }

  const purchases = Array.from(grouped.values());
  return purchases.filter(
    (purchase) => !purchases.some((otra) => esCuotaPosterior(purchase, otra)),
  );
}

/**
 * El banco puede redondear distinto dos cuotas de una compra ($24.966 y
 * $24.968), y entonces no comparten `key`. Misma cuota = compras distintas.
 */
function esCuotaPosterior(
  purchase: InstallmentPurchase,
  otra: InstallmentPurchase,
): boolean {
  return (
    purchase.statementType === 'facturados' &&
    otra.statementType === 'facturados' &&
    otra.cuotaActual > purchase.cuotaActual &&
    otra.cuotaTotal === purchase.cuotaTotal &&
    otra.currency === purchase.currency &&
    otra.scope === purchase.scope &&
    normalizeDescription(otra.descripcion) ===
      normalizeDescription(purchase.descripcion) &&
    Math.abs(otra.valorCuota - purchase.valorCuota) <= TOLERANCIA_CUOTA &&
    purchaseToItem(otra).inicio === purchaseToItem(purchase).inicio
  );
}

/**
 * Ancla del calendario de cuotas de una compra del crawler.
 *
 * `no_facturados` = compra posterior al corte: su primera cuota entra en el
 * PRÓXIMO ciclo, no en el mes de compra. Anclar en `baseMonth` (que para una
 * compra sin facturar es la fecha de compra) proyectaba cuotas en el pasado y
 * las descartaba, perdiendo plata de la proyección.
 *
 * Si el PDF informó el próximo corte se usa ese mes: "el mes que viene" deja
 * de ser correcto en cuanto cambia el calendario y aún no llega otro estado.
 *
 * `facturados` = la cuota `cuotaActual` ya se cobró en `baseMonth`, así que la
 * siguiente cae el mes posterior.
 */
export function collectCrawlerMovements(
  purchase: InstallmentPurchase,
  currentMonth: string,
): DatedMovement[] {
  const isNoFacturado = purchase.statementType === 'no_facturados';
  const anchorMonth = isNoFacturado
    ? (purchase.proximoCorte ?? addMonthsToKey(currentMonth, 1))
    : purchase.baseMonth;
  const startOffset = isNoFacturado ? 0 : 1;

  // `cuotaActual = 0` en facturados es el período de gracia: nada cobrado aún.
  const billed = Math.max(purchase.cuotaActual, 0);
  const pendingInstallments = purchase.cuotaTotal - billed;
  if (pendingInstallments <= 0) {
    return [];
  }

  const result: DatedMovement[] = [];

  for (let index = 0; index < pendingInstallments; index += 1) {
    const offset = startOffset + index;
    const cuotaNumero = billed + index + 1;

    result.push({
      month: addMonthsToKey(anchorMonth, offset),
      movement: {
        id: `tx-${purchase.transactionId}-${offset}`,
        planKey: purchase.key,
        descripcion: purchase.descripcion,
        amount: purchase.valorCuota,
        currency: purchase.currency,
        scope: purchase.scope,
        cuotaLabel: `${cuotaNumero}/${purchase.cuotaTotal}`,
        cuotaNumero,
        cuotaTotal: purchase.cuotaTotal,
        esUltima: cuotaNumero === purchase.cuotaTotal,
        valorCuotaEstimado: purchase.valorCuotaEstimado,
        origen: 'crawler',
        tipo: 'CUOTA',
        duplicado: false,
        duplicadoDe: [],
        notas: purchase.comentarios,
      },
    });
  }

  return result;
}

function toManualMovement(
  cargo: CargoProgramado,
  amount: number,
  offset: number,
  cuotaLabel: string,
  cuotaNumero: number,
  cuotaTotal: number,
  esUltima: boolean,
  duplicadoDe: string[],
): ProjectionMovement {
  return {
    id: `cargo-${cargo.id}-${offset}`,
    planKey: `cargo-${cargo.id}`,
    descripcion: cargo.nombre,
    amount,
    currency:
      cargo.moneda === CargoProgramadoMoneda.USD
        ? ('USD' as CreditCardCurrency)
        : ('CLP' as CreditCardCurrency),
    scope: 'nacional',
    cuotaLabel,
    cuotaNumero,
    cuotaTotal,
    esUltima,
    // El usuario declara el monto exacto: nunca es una estimación nuestra.
    valorCuotaEstimado: false,
    origen: 'manual',
    tipo: toMovementKind(cargo.tipo),
    duplicado: duplicadoDe.length > 0,
    duplicadoDe,
    notas: cargo.notas || '',
  };
}

/**
 * Cargos manuales que el banco ya informa, aunque los nombre distinto.
 * Devuelve id del cargo -> `planKey` de las compras del banco que lo cubren.
 */
export function findCargosVinculados(
  cargos: CargoProgramado[],
  purchases: InstallmentPurchase[],
): Map<number, string[]> {
  const cuotas = cargos.filter(
    (cargo) => cargo.tipo === CargoProgramadoTipo.CUOTA,
  );
  const cuotasEnPesos = cuotas.filter(
    (cargo) => cargo.moneda !== CargoProgramadoMoneda.USD,
  );
  const enPesos = purchases.filter((purchase) => purchase.currency === 'CLP');
  const keyPorId = new Map(
    purchases.map((purchase) => [purchase.transactionId, purchase.key]),
  );
  const vinculados = new Map<number, string[]>();
  for (const [cargoId, ids] of vincular(
    cuotasEnPesos.map(cargoToItem),
    enPesos.map(purchaseToItem),
  )) {
    vinculados.set(
      cargoId,
      ids.flatMap((id) => keyPorId.get(id) ?? []),
    );
  }

  // Mismo nombre y número de cuotas: es el mismo cargo aunque el monto difiera.
  for (const cargo of cuotas) {
    if (vinculados.has(cargo.id)) continue;
    const dedupKey = buildDedupKey(cargo.nombre, cargo.cantCuotas);
    const keys = purchases
      .filter(
        (purchase) =>
          buildDedupKey(purchase.descripcion, purchase.cuotaTotal) === dedupKey,
      )
      .map((purchase) => purchase.key);
    if (keys.length > 0) vinculados.set(cargo.id, keys);
  }

  return vinculados;
}

export function collectManualMovements(
  cargo: CargoProgramado,
  monthKeys: string[],
  vinculados: Map<number, string[]> = new Map(),
): DatedMovement[] {
  const amount = Number(cargo.montoCuota);
  if (!Number.isFinite(amount) || amount === 0) {
    return [];
  }

  const isRecurrente = cargo.tipo === CargoProgramadoTipo.RECURRENTE;
  const duplicadoDe = vinculados.get(cargo.id) ?? [];

  const result: DatedMovement[] = [];

  for (const month of monthKeys) {
    const offset = monthKeyDiff(cargo.mesReferencia, month);
    if (offset < 0) {
      continue;
    }

    if (isRecurrente) {
      // cantCuotas 0 = suscripción sin fecha de término.
      if (cargo.cantCuotas > 0 && offset >= cargo.cantCuotas) {
        continue;
      }

      result.push({
        month,
        movement: toManualMovement(
          cargo,
          amount,
          offset,
          'Mensual',
          offset + 1,
          cargo.cantCuotas,
          cargo.cantCuotas > 0 && offset === cargo.cantCuotas - 1,
          duplicadoDe,
        ),
      });
      continue;
    }

    const cuotaNumero = cargo.cuotaActual + offset;
    if (cuotaNumero > cargo.cantCuotas) {
      continue;
    }

    result.push({
      month,
      movement: toManualMovement(
        cargo,
        amount,
        offset,
        `${cuotaNumero}/${cargo.cantCuotas}`,
        cuotaNumero,
        cargo.cantCuotas,
        cuotaNumero === cargo.cantCuotas,
        duplicadoDe,
      ),
    });
  }

  return result;
}

/** Último mes en que un cargo manual se cobra. `null` = sin término. */
export function resolveCargoLastMonth(cargo: CargoProgramado): string | null {
  const amount = Number(cargo.montoCuota);
  if (!Number.isFinite(amount) || amount === 0) {
    return null;
  }

  if (cargo.tipo === CargoProgramadoTipo.RECURRENTE) {
    // Sin término: no puede fijar el horizonte, si no sería infinito.
    if (cargo.cantCuotas <= 0) {
      return null;
    }
    return addMonthsToKey(cargo.mesReferencia, cargo.cantCuotas - 1);
  }

  const pending = cargo.cantCuotas - cargo.cuotaActual;
  if (pending < 0) {
    return null;
  }

  return addMonthsToKey(cargo.mesReferencia, pending);
}

/**
 * Horizonte que alcanza a mostrar la última cuota de todos los compromisos.
 *
 * Se suma 1 porque el bucket del mes actual queda vacío: su ciclo ya se
 * facturó y la primera cuota proyectada cae en el mes siguiente.
 */
export function computeAutoHorizon(
  purchases: InstallmentPurchase[],
  cargos: CargoProgramado[],
  currentMonth: string,
): number {
  let maxIndex = 0;

  for (const purchase of purchases) {
    const movements = collectCrawlerMovements(purchase, currentMonth);
    for (const { month } of movements) {
      maxIndex = Math.max(maxIndex, monthKeyDiff(currentMonth, month));
    }
  }

  for (const cargo of cargos) {
    const lastMonth = resolveCargoLastMonth(cargo);
    if (!lastMonth) {
      continue;
    }
    maxIndex = Math.max(maxIndex, monthKeyDiff(currentMonth, lastMonth));
  }

  return normalizeHorizon(Math.max(maxIndex + 1, DEFAULT_PROJECTION_HORIZON));
}

function toClpEquivalent(
  movement: ProjectionMovement,
  tipoCambio: ProjectionTipoCambio,
): number {
  if (movement.currency !== 'USD') {
    return movement.amount;
  }
  return tipoCambio.disponible ? movement.amount * tipoCambio.valor : 0;
}

export function buildMonth(
  month: string,
  movements: ProjectionMovement[],
  tipoCambio: ProjectionTipoCambio,
): ProjectionMonth {
  const computable = movements.filter((movement) => !movement.duplicado);
  const clp = computable.filter((movement) => movement.currency === 'CLP');

  const sum = (items: ProjectionMovement[]): number =>
    Number(
      items.reduce((total, movement) => total + movement.amount, 0).toFixed(2),
    );

  const totalCLP = sum(clp);
  const totalUSD = sum(
    computable.filter((movement) => movement.currency === 'USD'),
  );

  // Un AJUSTE es un reembolso de terceros, no un compromiso que se liquida:
  // que "termine" no libera plata el mes siguiente.
  const closingMovements = computable.filter(
    (movement) => movement.esUltima && movement.tipo !== 'AJUSTE',
  );

  const closing: ProjectionClosingItem[] = closingMovements.map((movement) => ({
    planKey: movement.planKey,
    descripcion: movement.descripcion,
    amount: movement.amount,
    currency: movement.currency,
  }));

  const aliviosProximoMes = Number(
    closingMovements
      .reduce(
        (total, movement) => total + toClpEquivalent(movement, tipoCambio),
        0,
      )
      .toFixed(2),
  );

  return {
    month,
    totalCLP,
    totalUSD,
    totalCLPConvertido: tipoCambio.disponible
      ? Number((totalCLP + totalUSD * tipoCambio.valor).toFixed(2))
      : totalCLP,
    totalCuotasCLP: sum(clp.filter((movement) => movement.tipo === 'CUOTA')),
    totalRecurrentesCLP: sum(
      clp.filter((movement) => movement.tipo === 'RECURRENTE'),
    ),
    totalAjustesCLP: sum(clp.filter((movement) => movement.tipo === 'AJUSTE')),
    closing,
    aliviosProximoMes,
    movements: [...movements].sort(
      (a, b) =>
        Math.abs(b.amount) - Math.abs(a.amount) ||
        a.descripcion.localeCompare(b.descripcion),
    ),
  };
}

export function buildTotals(
  months: ProjectionMonth[],
): CreditCardProjectionResponse['totals'] {
  const horizonTotalCLP = months.reduce(
    (total, month) => total + month.totalCLP,
    0,
  );
  const horizonTotalUSD = months.reduce(
    (total, month) => total + month.totalUSD,
    0,
  );
  const horizonTotalCLPConvertido = months.reduce(
    (total, month) => total + month.totalCLPConvertido,
    0,
  );

  return {
    horizonTotalCLP: Number(horizonTotalCLP.toFixed(2)),
    horizonTotalUSD: Number(horizonTotalUSD.toFixed(2)),
    horizonTotalCLPConvertido: Number(horizonTotalCLPConvertido.toFixed(2)),
    promedioMensualCLP: months.length
      ? Number((horizonTotalCLPConvertido / months.length).toFixed(2))
      : 0,
  };
}

/** Primer mes con cuotas reales. "" si no hay nada proyectado. */
export function resolveFirstProjectedMonth(months: ProjectionMonth[]): string {
  const found = months.find((month) =>
    month.movements.some((movement) => !movement.duplicado),
  );
  return found ? found.month : '';
}
