import { OperationType } from 'src/common/enums/operation-type.enum';

export class CreateTransactionDto {
  usuarioId!: number;
  fuenteId!: number;
  fecha!: string;
  nombreComercio!: string;
  monto!: number;
  tipoOperacion!: OperationType;
  categoriaId?: number;
  rawData?: Record<string, unknown>;
}
