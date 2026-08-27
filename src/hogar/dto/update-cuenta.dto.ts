import { EstadoCuenta } from '../entities/cuenta-hogar.entity';

export class UpdateCuentaDto {
  nombre?: string;
  monto?: number;
  fechaVencimiento?: string | null;
  estado?: EstadoCuenta;
  orden?: number;
}
