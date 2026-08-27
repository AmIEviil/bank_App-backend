import { OperationType } from 'src/common/enums/operation-type.enum';

export class CreateMovimientoUsoLibreDto {
  mes!: string;
  personaIndex!: number;
  descripcion!: string;
  monto!: number;
  tipoOperacion?: OperationType;
  fecha?: string;
}
