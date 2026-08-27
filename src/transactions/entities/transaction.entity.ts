import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Category } from 'src/categories/entities/category.entity';
import { OperationType } from 'src/common/enums/operation-type.enum';

@Entity('transactions')
@Unique('uq_transaction_dedup', [
  'usuario',
  'fuente',
  'fecha',
  'nombreComercio',
  'monto',
  'tipoOperacion',
])
export class Transaction {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, (user) => user.transactions, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario!: User;

  @ManyToOne(() => DataSource, (dataSource) => dataSource.transactions, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'fuente_id' })
  fuente!: DataSource;

  @ManyToOne(() => Category, (category) => category.transactions, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'categoria_id' })
  categoria?: Category | null;

  @Column({ type: 'timestamptz' })
  fecha!: Date;

  @Column({ name: 'nombre_comercio', type: 'varchar', length: 255 })
  nombreComercio!: string;

  @Column({ type: 'numeric', precision: 14, scale: 2 })
  monto!: string;

  @Column({ name: 'tipo_operacion', type: 'enum', enum: OperationType })
  tipoOperacion!: OperationType;

  @Column({ name: 'raw_data', type: 'jsonb', nullable: true })
  rawData?: Record<string, unknown> | null;

  @Column({ name: 'comentarios', type: 'text', nullable: true })
  comentarios?: string | null;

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
}
