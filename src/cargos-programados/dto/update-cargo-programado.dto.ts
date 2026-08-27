import {
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from '../entities/cargo-programado.entity';

export class UpdateCargoProgramadoDto {
  nombre?: string;
  montoCuota?: number;
  tipo?: CargoProgramadoTipo;
  mesReferencia?: string;
  cuotaActual?: number;
  cantCuotas?: number;
  moneda?: CargoProgramadoMoneda;
  tarjetaId?: number | null;
  activo?: boolean;
  notas?: string | null;
}
