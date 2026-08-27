import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { Reserva } from 'src/mercado-pago/entities/reserva.entity';

@Entity('reserva_retiros_hogar')
export class ReservaRetiroHogar {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario: User;

  @Column({ type: 'varchar', length: 7 })
  mes: string;

  @ManyToOne(() => Reserva, { onDelete: 'CASCADE', eager: true })
  @JoinColumn({ name: 'reserva_id' })
  reserva: Reserva;

  @Column({ type: 'decimal', precision: 14, scale: 2 })
  montoRetiro: string;

  @Column({ type: 'text', nullable: true })
  descripcion: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
