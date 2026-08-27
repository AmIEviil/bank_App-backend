import {
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from '../entities/cargo-programado.entity';

export class CreateCargoProgramadoDto {
  nombre!: string;
  /** Negativo para AJUSTE (reembolso de terceros o prepago). */
  montoCuota!: number;
  tipo!: CargoProgramadoTipo;
  /** Mes "YYYY-MM" al que corresponde cuotaActual. */
  mesReferencia!: string;
  cuotaActual?: number;
  cantCuotas?: number;
  moneda?: CargoProgramadoMoneda;
  tarjetaId?: number | null;
  activo?: boolean;
  notas?: string | null;
}
