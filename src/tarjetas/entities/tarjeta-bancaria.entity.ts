import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';

export enum TipoTarjeta {
  CREDITO = 'credito',
  DEBITO = 'debito',
}

@Entity('tarjetas_bancarias')
export class TarjetaBancaria {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'usuario_id' })
  usuario!: User;

  @ManyToOne(() => DataSource, {
    onDelete: 'SET NULL',
    nullable: true,
    eager: false,
  })
  @JoinColumn({ name: 'data_source_id' })
  dataSource?: DataSource | null;

  @Column({ name: 'data_source_id', nullable: true })
  dataSourceId?: number | null;

  @Column({ type: 'varchar', length: 120 })
  nombre!: string;

  @Column({ name: 'nro_tarjeta', type: 'varchar', length: 20 })
  nroTarjeta!: string;

  @Column({ name: 'tipo_tarjeta', type: 'enum', enum: TipoTarjeta })
  tipoTarjeta!: TipoTarjeta;

  /** Límite de crédito. Solo credito. */
  @Column({
    name: 'monto_total',
    type: 'decimal',
    precision: 15,
    scale: 2,
    nullable: true,
  })
  montoTotal?: number | null;

  /** Saldo usado. Solo credito. */
  @Column({
    name: 'monto_utilizado',
    type: 'decimal',
    precision: 15,
    scale: 2,
    nullable: true,
  })
  montoUtilizado?: number | null;

  /**
   * Día del mes (1-31) en que cierra el ciclo de facturación.
   * Solo credito. Pago vence ~20 días después.
   */
  @Column({ name: 'fecha_facturacion', type: 'int', nullable: true })
  fechaFacturacion?: number | null;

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
