import {
  Column,
  Entity,
  OneToMany,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';

@Entity('users')
@Unique('uq_users_email', ['email'])
@Unique('uq_users_rut', ['rut'])
@Unique('uq_users_google_sub', ['googleSub'])
export class User {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 120 })
  nombre!: string;

  @Column({ type: 'varchar', length: 120 })
  apellido!: string;

  @Column({ type: 'varchar', length: 180 })
  email!: string;

  @Column({ type: 'varchar', length: 12, unique: true })
  rut!: string;

  @Column({
    name: 'rut_pendiente',
    type: 'boolean',
    default: false,
  })
  rutPendiente!: boolean;

  @Column({
    name: 'google_sub',
    type: 'varchar',
    length: 255,
    nullable: true,
    unique: true,
    select: false,
  })
  googleSub?: string | null;

  @Column({ type: 'varchar', length: 255, select: false })
  password!: string;

  @Column({
    name: 'refresh_token',
    type: 'text',
    nullable: true,
    select: false,
  })
  refreshToken?: string | null;

  @Column({
    name: 'reset_password_token',
    type: 'varchar',
    length: 255,
    nullable: true,
    select: false,
  })
  resetPasswordToken?: string | null;

  @Column({
    name: 'reset_password_expires_at',
    type: 'timestamptz',
    nullable: true,
    select: false,
  })
  resetPasswordExpiresAt?: Date | null;

  @OneToMany(() => DataSource, (dataSource) => dataSource.usuario)
  dataSources!: DataSource[];

  @OneToMany(() => Transaction, (transaction) => transaction.usuario)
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
