import { OtroIngreso } from '../entities/hogar-mes-config.entity';

export class UpsertConfigDto {
  ahorroPorcentaje?: number;
  personasCount?: number;
  personasNombres?: string[];
  gastosSemanalesMonto?: number | null;
  gastosSemanalesSemanas?: number | null;
  ingresoManual?: number | null;
  otrosIngresos?: OtroIngreso[];
  tarjetaManual?: number | null;
  tarjetaInternacional?: number | null;
}
