import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';

export enum EstadoCuenta {
  PENDIENTE = 'pendiente',
  PAGADA = 'pagada',
  VENCIDA = 'vencida',
}

@Entity('cuentas_hogar')
export class CuentaHogar {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario: User;

  /** Mes "YYYY-MM" al que pertenece. null = cuenta anterior al historial mensual. */
  @Column({ type: 'varchar', length: 7, nullable: true })
  mes: string | null;

  @Column({ type: 'varchar', length: 120 })
  nombre: string;

  @Column({ type: 'decimal', precision: 14, scale: 2 })
  monto: string;

  @Column({ type: 'date', nullable: true })
  fechaVencimiento: string | null;

  @Column({
    type: 'enum',
    enum: EstadoCuenta,
    default: EstadoCuenta.PENDIENTE,
  })
  estado: EstadoCuenta;

  @Column({ type: 'int', default: 0 })
  orden: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
