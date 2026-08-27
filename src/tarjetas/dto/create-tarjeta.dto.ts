import { TipoTarjeta } from '../entities/tarjeta-bancaria.entity';

export class CreateTarjetaDto {
  nombre!: string;
  nroTarjeta!: string;
  tipoTarjeta!: TipoTarjeta;
  dataSourceId?: number | null;
  montoTotal?: number | null;
  montoUtilizado?: number | null;
  /** Día 1-31 en que cierra el ciclo de facturación */
  fechaFacturacion?: number | null;
}
