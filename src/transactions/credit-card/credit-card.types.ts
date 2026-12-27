export type CreditCardScope = 'nacional' | 'internacional';
export type CreditCardCurrency = 'CLP' | 'USD';

export interface CreditCardScopeSummary {
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  billedCurrentMonth: number;
  paymentsCurrentMonth: number;
  pendingNoFacturado: number;
  netBilledCurrentMonth: number;
  billingDate: string;
  payUntil: string;
  minimumPayment: number;
}

export interface CreditCardProjectionItem {
  month: string;
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  projectedCharge: number;
}

export interface CreditCardRecentPayment {
  id: number;
  fecha: string;
  descripcion: string;
  montoPago: number;
  currency: CreditCardCurrency;
  scope: CreditCardScope;
  statementType: string;
}

export interface CreditCardOverview {
  currentMonth: string;
  summaries: CreditCardScopeSummary[];
  projections: CreditCardProjectionItem[];
  recentPayments: CreditCardRecentPayment[];
}

export interface CreditCardProjectionContext {
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  statementType: string;
  currentMonth: string;
  cargo: number;
  isPayment: boolean;
}

/** Origen de una cuota proyectada. */
export type ProjectionOrigin = 'crawler' | 'manual';

/** Tipo de cargo proyectado. Espeja CargoProgramadoTipo. */
export type ProjectionMovementKind = 'CUOTA' | 'RECURRENTE' | 'AJUSTE';

/**
 * Movimiento proyectado en un mes concreto.
 * `amount` viene con signo: negativo para reembolsos de terceros y prepagos.
 */
export interface ProjectionMovement {
  id: string;
  /**
   * Identidad estable del compromiso a lo largo de todos los meses.
   * `id` cambia mes a mes (lleva el offset); `planKey` no. Es lo que permite
   * al front agrupar los movimientos en filas de gantt.
   */
  planKey: string;
  descripcion: string;
  amount: number;
  currency: CreditCardCurrency;
  scope: CreditCardScope;
  cuotaLabel: string;
  /** Número de cuota ya resuelto: evita que el front parsee `cuotaLabel`. */
  cuotaNumero: number;
  cuotaTotal: number;
  /** Última cuota del compromiso: desde el mes siguiente deja de cobrarse. */
  esUltima: boolean;
  /**
   * true cuando el banco no informó `valorCuota` y se estimó como
   * `round(monto / cuotas)`. El reparto real del banco no sigue una regla
   * fija, así que el valor puede desviarse algunos pesos.
   */
  valorCuotaEstimado: boolean;
  origen: ProjectionOrigin;
  tipo: ProjectionMovementKind;
  /** true cuando el cargo manual ya viene del crawler; no suma al total. */
  duplicado: boolean;
  /** `planKey` de los cobros del banco que cubren este cargo manual. */
  duplicadoDe: string[];
  notas: string;
}

/** Compromiso que se liquida en el mes: desde el siguiente deja de cobrarse. */
export interface ProjectionClosingItem {
  planKey: string;
  descripcion: string;
  amount: number;
  currency: CreditCardCurrency;
}

export interface ProjectionMonth {
  month: string;
  totalCLP: number;
  totalUSD: number;
  /** totalCLP + totalUSD convertido con el tipo de cambio vigente. */
  totalCLPConvertido: number;
  totalCuotasCLP: number;
  totalRecurrentesCLP: number;
  totalAjustesCLP: number;
  /** Compromisos cuya última cuota cae en este mes. Excluye AJUSTE. */
  closing: ProjectionClosingItem[];
  /** Suma de `closing`: cuánto baja la facturación desde el mes siguiente. */
  aliviosProximoMes: number;
  movements: ProjectionMovement[];
}

/** Tipo de cambio aplicado a la proyección. `disponible: false` = no hay dato en BD. */
export interface ProjectionTipoCambio {
  disponible: boolean;
  codigo: string;
  nombre: string;
  valor: number;
  fecha: string;
}

export interface CreditCardProjectionResponse {
  currentMonth: string;
  /**
   * Primer mes con cuotas proyectadas. El mes actual queda vacío porque su
   * ciclo ya se facturó; el front rotula sobre este y no sobre `currentMonth`.
   */
  firstProjectedMonth: string;
  horizon: number;
  /**
   * Mediana del gasto corriente (compras 01/01) de los últimos ciclos
   * cerrados. 0 cuando hay menos de 3 ciclos con historia.
   */
  estimatedRecurringSpend: number;
  months: ProjectionMonth[];
  tipoCambio: ProjectionTipoCambio;
  totals: {
    horizonTotalCLP: number;
    horizonTotalUSD: number;
    horizonTotalCLPConvertido: number;
    promedioMensualCLP: number;
  };
}
