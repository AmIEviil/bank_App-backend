import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { OperationType } from 'src/common/enums/operation-type.enum';

@Entity('movimientos_uso_libre')
export class MovimientoUsoLibre {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario: User;

  @Column({ type: 'varchar', length: 7 })
  mes: string;

  @Column({ type: 'int' })
  personaIndex: number;

  @Column({ type: 'varchar', length: 255 })
  descripcion: string;

  @Column({ type: 'decimal', precision: 14, scale: 2 })
  monto: string;

  @Column({ type: 'enum', enum: OperationType, default: OperationType.GASTO })
  tipoOperacion: OperationType;

  @Column({ type: 'date' })
  fecha: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
