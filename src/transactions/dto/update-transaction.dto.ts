import { OperationType } from 'src/common/enums/operation-type.enum';

export class UpdateTransactionDto {
  usuarioId?: number;
  fuenteId?: number;
  fecha?: string;
  nombreComercio?: string;
  monto?: number;
  tipoOperacion?: OperationType;
  categoriaId?: number | null;
  rawData?: Record<string, unknown> | null;
  comentarios?: string | null;
}
