import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Unique,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';

export interface OtroIngreso {
  nombre: string;
  monto: number;
}

@Entity('hogar_mes_config')
@Unique(['usuario', 'mes'])
export class HogarMesConfig {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario: User;

  @Column({ type: 'varchar', length: 7 })
  mes: string;

  @Column({ type: 'decimal', precision: 5, scale: 2, default: 10 })
  ahorroPorcentaje: string;

  @Column({ type: 'int', default: 1 })
  personasCount: number;

  @Column({ type: 'simple-array', default: '' })
  personasNombres: string[];

  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  gastosSemanalesMonto: string | null;

  @Column({ type: 'int', nullable: true })
  gastosSemanalesSemanas: number | null;

  /** Reemplaza al sueldo y abonos detectados en transacciones. */
  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  ingresoManual: string | null;

  /** Montos con signo que se suman al ingreso (ej: "x pagar papá"). */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  otrosIngresos: OtroIngreso[];

  /** Tarjeta nacional del mes cuando no hay un estado de cuenta PDF. */
  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  tarjetaManual: string | null;

  /** Facturado de la tarjeta internacional, en CLP. */
  @Column({ type: 'decimal', precision: 14, scale: 2, nullable: true })
  tarjetaInternacional: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
