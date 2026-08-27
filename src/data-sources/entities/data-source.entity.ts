import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { DataSourceStatus } from 'src/common/enums/data-source-status.enum';
import { Transaction } from 'src/transactions/entities/transaction.entity';

@Entity('data_sources')
@Unique('uq_data_source_usuario_tipo_identificador', [
  'usuario',
  'tipo',
  'identificador',
])
export class DataSource {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, (user) => user.dataSources, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario!: User;

  @Column({ type: 'enum', enum: DataSourceType })
  tipo!: DataSourceType;

  @Column({ type: 'varchar', length: 180 })
  identificador!: string;

  @Column({ name: 'oauth_token', type: 'text', nullable: true, select: false })
  oauthToken?: string | null;

  @Column({
    type: 'enum',
    enum: DataSourceStatus,
    default: DataSourceStatus.ACTIVO,
  })
  estado!: DataSourceStatus;

  @OneToMany(() => Transaction, (transaction) => transaction.fuente)
  transactions!: Transaction[];

  @Column({
    name: 'created_at',
    type: 'timestamptz',
    default: () => 'CURRENT_TIMESTAMP',
  })
  createdAt!: Date;

  @Column({
    name: 'updated_at',
    type: 'timestamptz',
    default: () => 'CURRENT_TIMESTAMP',
  })
  updatedAt!: Date;

  @Column({
    name: 'gmail_history_id',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  gmailHistoryId?: string | null;
}
