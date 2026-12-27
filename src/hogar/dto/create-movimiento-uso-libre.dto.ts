import { OperationType } from 'src/common/enums/operation-type.enum';

export class CreateMovimientoUsoLibreDto {
  mes!: string;
  /** null = Casa. */
  personaIndex!: number | null;
  descripcion!: string;
  monto!: number;
  tipoOperacion?: OperationType;
  /** YYYY-MM-DD. */
  fecha?: string;
}
