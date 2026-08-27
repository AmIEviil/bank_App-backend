import { EstadoCuenta } from '../entities/cuenta-hogar.entity';

export class CreateCuentaDto {
  nombre!: string;
  monto!: number;
  fechaVencimiento?: string | null;
  estado?: EstadoCuenta;
  orden?: number;
}
