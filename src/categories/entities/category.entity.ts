import {
  Column,
  Entity,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Transaction } from 'src/transactions/entities/transaction.entity';

@Entity('categories')
@Unique('uq_categories_nombre', ['nombre'])
export class Category {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 120 })
  nombre!: string;

  @Column({ name: 'color_hex', type: 'varchar', length: 7, default: '#00FFD1' })
  colorHex!: string;

  @Column({ name: 'palabras_clave', type: 'simple-array', default: '' })
  palabrasClave!: string[];

  @OneToMany(() => Transaction, (transaction) => transaction.categoria)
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
}
