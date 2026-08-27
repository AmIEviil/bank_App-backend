import { TipoTarjeta } from '../entities/tarjeta-bancaria.entity';

export class UpdateTarjetaDto {
  nombre?: string;
  nroTarjeta?: string;
  tipoTarjeta?: TipoTarjeta;
  dataSourceId?: number | null;
  montoTotal?: number | null;
  montoUtilizado?: number | null;
  fechaFacturacion?: number | null;
}
