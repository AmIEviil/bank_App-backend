import { DataSourceStatus } from 'src/common/enums/data-source-status.enum';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';

export class CreateDataSourceDto {
  usuarioId!: number;
  tipo!: DataSourceType;
  identificador!: string;
  oauthToken?: string;
  estado?: DataSourceStatus;
}
