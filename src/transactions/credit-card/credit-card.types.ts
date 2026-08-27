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
  descripcion: string;
  amount: number;
  currency: CreditCardCurrency;
  scope: CreditCardScope;
  cuotaLabel: string;
  origen: ProjectionOrigin;
  tipo: ProjectionMovementKind;
  /** true cuando el cargo manual ya viene del crawler; no suma al total. */
  duplicado: boolean;
  notas: string;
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
  horizon: number;
  months: ProjectionMonth[];
  tipoCambio: ProjectionTipoCambio;
  totals: {
    horizonTotalCLP: number;
    horizonTotalUSD: number;
    horizonTotalCLPConvertido: number;
    promedioMensualCLP: number;
  };
}
