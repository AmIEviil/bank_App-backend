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

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
