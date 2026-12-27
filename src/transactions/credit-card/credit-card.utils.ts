import { OperationType } from 'src/common/enums/operation-type.enum';
import { Transaction } from '../entities/transaction.entity';
import { CreditCardCurrency, CreditCardScope } from './credit-card.types';

export function toRawDataRecord(
  rawData: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return rawData || {};
}

export function toStringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Normaliza montos de texto chileno ("$58.993") a número absoluto. */
export function toPositiveNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.abs(value);
  }

  if (typeof value === 'string') {
    const normalized = value
      .replaceAll(/[^0-9,.-]/g, '')
      .replaceAll('.', '')
      .replaceAll(',', '.');
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) {
      return Math.abs(parsed);
    }
  }

  return 0;
}

/** Igual que toPositiveNumber pero conserva el signo (reembolsos, prepagos). */
export function toSignedNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const normalized = value
      .replaceAll(/[^0-9,.-]/g, '')
      .replaceAll('.', '')
      .replaceAll(',', '.');
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return 0;
}

function parseHourWithMeridiem(hour: number, meridiem?: string): number {
  if (!meridiem) {
    return hour;
  }

  const isPm = meridiem.toLowerCase() === 'pm';
  if (isPm && hour < 12) {
    return hour + 12;
  }

  if (!isPm && hour === 12) {
    return 0;
  }

  return hour;
}

function parseTimePart(rawTimePart?: string): {
  hour: number;
  minute: number;
  second: number;
} {
  if (!rawTimePart) {
    return { hour: 0, minute: 0, second: 0 };
  }

  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(
    rawTimePart.trim(),
  );
  if (!timeMatch) {
    return { hour: 0, minute: 0, second: 0 };
  }

  const [, hourText, minuteText, secondText, meridiem] = timeMatch;
  return {
    hour: parseHourWithMeridiem(Number(hourText ?? '0'), meridiem),
    minute: Number(minuteText ?? '0'),
    second: Number(secondText ?? '0'),
  };
}

function parseLatinDateTime(value: string): Date | null {
  const latinSplitMatch = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](.+))?$/i.exec(
    value,
  );
  if (!latinSplitMatch) {
    return null;
  }

  const [, day, month, year, rawTimePart] = latinSplitMatch;
  const { hour, minute, second } = parseTimePart(rawTimePart);

  return new Date(
    `${year}-${month}-${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}-03:00`,
  );
}

function parseIsoLikeDate(value: string): Date | null {
  const normalizedIsoLike = value
    .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, '$1T$2')
    // Expande el offset corto ("…10:00:00-03" → "…10:00:00-03:00"). Exige que
    // venga después de una hora: si no, un "2026-08-21" a secas se convertía en
    // "2026-08-21:00" (fecha inválida) y caía al epoch.
    .replace(/(\d{2}:\d{2}(?::\d{2})?)([+-]\d{2})$/, '$1$2:00');

  const direct = new Date(normalizedIsoLike);
  if (Number.isNaN(direct.getTime())) {
    return null;
  }

  return direct;
}

export function parseDateFlex(value: string): Date {
  const trimmed = value.trim();

  return (
    parseLatinDateTime(trimmed) ||
    parseIsoLikeDate(trimmed) ||
    new Date('1970-01-01T00:00:00.000Z')
  );
}

export function toMonthKeyUtc(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function addMonthsUtc(date: Date, offset: number): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1),
  );
}

/** Suma meses sobre una clave "YYYY-MM". */
export function addMonthsToKey(monthKey: string, offset: number): string {
  const [yearText, monthText] = monthKey.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return monthKey;
  }

  return toMonthKeyUtc(new Date(Date.UTC(year, month - 1 + offset, 1)));
}

/** Distancia en meses entre dos claves "YYYY-MM" (b - a). */
export function monthKeyDiff(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split('-').map(Number);
  const [toYear, toMonth] = to.split('-').map(Number);
  if (
    !Number.isFinite(fromYear) ||
    !Number.isFinite(fromMonth) ||
    !Number.isFinite(toYear) ||
    !Number.isFinite(toMonth)
  ) {
    return 0;
  }

  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}

export function isMonthKey(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function resolveCreditScope(scopeValue: unknown): CreditCardScope {
  return scopeValue === 'internacional' ? 'internacional' : 'nacional';
}

export function resolveCreditCurrency(
  rawData: Record<string, unknown>,
  scope: CreditCardScope,
  isPayment: boolean,
): CreditCardCurrency {
  const primary = toStringValue(rawData.currency).toUpperCase();
  const byFlow = toStringValue(
    isPayment ? rawData.pagoCurrency : rawData.cargoCurrency,
  ).toUpperCase();

  if (primary === 'USD' || byFlow === 'USD') {
    return 'USD';
  }

  if (primary === 'CLP' || byFlow === 'CLP') {
    return 'CLP';
  }

  return scope === 'internacional' ? 'USD' : 'CLP';
}

export function resolveCargoAmount(
  rawData: Record<string, unknown>,
  transaction: Transaction,
): number {
  const cargo = toPositiveNumber(rawData.montoCargo ?? rawData.cargo);
  if (cargo > 0) {
    return cargo;
  }

  return transaction.tipoOperacion === OperationType.GASTO
    ? Number(transaction.monto)
    : 0;
}

export function resolvePaymentAmount(
  rawData: Record<string, unknown>,
  transaction: Transaction,
): number {
  const payment = toPositiveNumber(rawData.montoPago ?? rawData.pago);
  if (payment > 0) {
    return payment;
  }

  return transaction.tipoOperacion === OperationType.INGRESO
    ? Number(transaction.monto)
    : 0;
}

export function resolveIsPayment(
  rawData: Record<string, unknown>,
  cargo: number,
  payment: number,
): boolean {
  if (rawData.isPayment === true || rawData.movementKind === 'payment') {
    return true;
  }

  const movementType = toStringValue(rawData.tipoMovimiento).toLowerCase();
  const description = toStringValue(rawData.descripcion).toLowerCase();

  if (movementType.includes('pago')) {
    return true;
  }

  if (payment > 0 && cargo <= 0) {
    return true;
  }

  return description.startsWith('pago ') && payment > 0;
}

export function parseInstallments(rawData: Record<string, unknown>): {
  current: number;
  total: number;
} {
  const current = Number(rawData.cuotaNumero || 0);
  const total = Number(rawData.cuotaTotal || 0);
  if (current > 0 && total > 0) {
    return { current, total };
  }

  const cuotasText = toStringValue(rawData.cuotas);
  const match = /^(\d{1,3})\s*\/\s*(\d{1,3})$/.exec(cuotasText);
  if (!match) {
    return { current: 0, total: 0 };
  }

  return {
    current: Number(match[1]),
    total: Number(match[2]),
  };
}

/** Mes ("YYYY-MM") al que pertenece el movimiento según su rawData. */
export function resolveMovementMonth(
  rawData: Record<string, unknown>,
  transaction: Transaction,
): string {
  const dateSource =
    toStringValue(rawData.fechaFacturacion) ||
    toStringValue(rawData.fechaCompra) ||
    transaction.fecha.toISOString();

  return toMonthKeyUtc(parseDateFlex(dateSource));
}

/** Clave de comparación crawler ↔ manual: nombre sin acentos ni espacios. */
export function normalizeDescription(value: string): string {
  return value
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/g, '');
}
