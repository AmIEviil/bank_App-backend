import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { TarjetaBancaria } from 'src/tarjetas/entities/tarjeta-bancaria.entity';

/**
 * Cierre mensual de una tarjeta de crédito: qué proyectamos antes del corte y
 * qué terminó facturando el banco. Es la serie que permite medir el error del
 * motor de proyección y estimar el gasto corriente de los próximos meses.
 */
@Entity('ciclos_facturacion')
@Index('uq_ciclo_facturacion', ['usuario', 'tarjeta', 'mesReferencia'], {
  unique: true,
})
/**
 * Defensa real (no sólo el `findOne` previo del service) contra dos
 * `POST /estados-cuenta/ingest` concurrentes con el mismo `hashArchivo`
 * (reintento del worker, redelivery del mensaje de RabbitMQ) — fix ronda 1,
 * punto 2. Parcial (`where`) porque la columna es nullable: los ciclos
 * creados sólo por el cierre automático del crawler, sin PDF, no tienen
 * `hashArchivo` y no deben chocar entre ellos.
 *
 * Compuesto con `usuario` desde la ronda de fix 3 (punto 2): los estados de
 * cuenta son personales, así que el mismo PDF importado por dos usuarios
 * distintos NO debe chocar — antes bloqueaba al segundo usuario sin
 * explicación posible, y de paso le filtraba a un usuario que ese archivo
 * exacto ya lo había importado "alguien más".
 */
@Index('uq_ciclo_facturacion_hash_archivo', ['usuario', 'hashArchivo'], {
  unique: true,
  where: '"hash_archivo" IS NOT NULL',
})
export class CicloFacturacion {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'usuario_id' })
  usuario!: User;

  @Column({ name: 'usuario_id' })
  usuarioId!: number;

  @ManyToOne(() => TarjetaBancaria, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'tarjeta_id' })
  tarjeta!: TarjetaBancaria;

  @Column({ name: 'tarjeta_id' })
  tarjetaId!: number;

  /** Mes "YYYY-MM" del corte, igual que `CargoProgramado.mesReferencia`. */
  @Column({ name: 'mes_referencia', type: 'varchar', length: 7 })
  mesReferencia!: string;

  @Column({ name: 'fecha_corte', type: 'date' })
  fechaCorte!: string;

  @Column({ name: 'fecha_vencimiento', type: 'date', nullable: true })
  fechaVencimiento?: string | null;

  /** Lo que el banco terminó cobrando. Se completa al llegar el estado. */
  @Column({
    name: 'monto_facturado',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  montoFacturado?: string | null;

  /** Lo que el motor proyectó para este mes, congelado antes del corte. */
  @Column({
    name: 'monto_proyectado',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  montoProyectado?: string | null;

  /** Suma de las compras en una cuota (01/01) del ciclo: el gasto corriente. */
  @Column({
    name: 'gasto_corriente',
    type: 'numeric',
    precision: 14,
    scale: 2,
    default: 0,
  })
  gastoCorriente!: string;

  /** SHA-256 del PDF importado. Evita reimportar el mismo estado de cuenta. */
  @Column({ name: 'hash_archivo', type: 'varchar', length: 64, nullable: true })
  hashArchivo?: string | null;

  @Column({
    name: 'monto_minimo',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  montoMinimo?: string | null;

  @Column({
    name: 'cupo_total',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  cupoTotal?: string | null;

  @Column({
    name: 'cupo_utilizado',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  cupoUtilizado?: string | null;

  /** Tabla VENCIMIENTO PRÓXIMOS 4 MESES del PDF: { "2026-09": 750000, … }. */
  @Column({ name: 'proyeccion_banco', type: 'jsonb', nullable: true })
  proyeccionBanco?: Record<string, number> | null;

  /** Totales A..G del PDF, para auditar el checksum a posteriori. */
  @Column({ name: 'totales_secciones', type: 'jsonb', nullable: true })
  totalesSecciones?: Record<string, number> | null;

  /** Reporte de reconciliación del import de PDF (ver `ImportReporte`). */
  @Column({ name: 'reporte_import', type: 'jsonb', nullable: true })
  reporteImport?: Record<string, unknown> | null;

  /** De dónde viene la información de este ciclo. */
  @Column({ name: 'origen', type: 'varchar', length: 20, default: 'crawler' })
  origen!: 'crawler' | 'pdf' | 'crawler+pdf';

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
