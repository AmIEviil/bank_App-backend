import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { TarjetaBancaria } from 'src/tarjetas/entities/tarjeta-bancaria.entity';

export enum CargoProgramadoTipo {
  /** Compra en cuotas cargada a mano (no viene del crawler). */
  CUOTA = 'CUOTA',
  /** Suscripción o cargo fijo que se repite todos los meses. */
  RECURRENTE = 'RECURRENTE',
  /** Reembolso de terceros o prepago. Monto negativo. */
  AJUSTE = 'AJUSTE',
}

export enum CargoProgramadoMoneda {
  CLP = 'CLP',
  USD = 'USD',
}

/**
 * Cargo futuro declarado por el usuario. Espeja las filas de la planilla:
 * `nombre | monto cuota | cuota actual | cant. cuotas`.
 */
@Entity('cargos_programados')
export class CargoProgramado {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'usuario_id' })
  usuario!: User;

  @ManyToOne(() => TarjetaBancaria, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'tarjeta_id' })
  tarjeta?: TarjetaBancaria | null;

  @Column({ name: 'tarjeta_id', nullable: true })
  tarjetaId?: number | null;

  @Column({ type: 'varchar', length: 160 })
  nombre!: string;

  /** Monto de cada cuota. Negativo para AJUSTE (reembolso o prepago). */
  @Column({
    name: 'monto_cuota',
    type: 'numeric',
    precision: 14,
    scale: 2,
  })
  montoCuota!: string;

  /** Cuota ya facturada en `mesReferencia`. 0 para RECURRENTE. */
  @Column({ name: 'cuota_actual', type: 'int', default: 1 })
  cuotaActual!: number;

  /** Total de cuotas. 0 en RECURRENTE = sin término. */
  @Column({ name: 'cant_cuotas', type: 'int', default: 1 })
  cantCuotas!: number;

  /** Mes "YYYY-MM" al que corresponde `cuotaActual`. */
  @Column({ name: 'mes_referencia', type: 'varchar', length: 7 })
  mesReferencia!: string;

  @Column({ type: 'enum', enum: CargoProgramadoTipo })
  tipo!: CargoProgramadoTipo;

  @Column({
    type: 'enum',
    enum: CargoProgramadoMoneda,
    default: CargoProgramadoMoneda.CLP,
  })
  moneda!: CargoProgramadoMoneda;

  @Column({ type: 'boolean', default: true })
  activo!: boolean;

  @Column({ type: 'text', nullable: true })
  notas?: string | null;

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
