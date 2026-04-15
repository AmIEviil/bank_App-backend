import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('banco_chile')
export class BancoChile {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  rut: string;

  @Column({ type: 'text', nullable: true })
  movimientos: string;
}
