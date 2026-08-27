import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

/** Códigos de mindicador.cl que sincronizamos. */
export enum IndicadorCodigo {
  UF = 'uf',
  DOLAR = 'dolar',
  EURO = 'euro',
  UTM = 'utm',
  IPC = 'ipc',
  TPM = 'tpm',
}

export const INDICADORES_SINCRONIZADOS: IndicadorCodigo[] = [
  IndicadorCodigo.UF,
  IndicadorCodigo.DOLAR,
  IndicadorCodigo.EURO,
  IndicadorCodigo.UTM,
  IndicadorCodigo.IPC,
  IndicadorCodigo.TPM,
];

/**
 * Valor diario de un indicador económico. Una fila por (código, fecha del valor).
 * Se consulta siempre desde aquí: la API externa solo la toca el cron.
 */
@Entity('indicadores_economicos')
@Unique('uq_indicador_codigo_fecha', ['codigo', 'fecha'])
@Index('idx_indicador_codigo_fecha', ['codigo', 'fecha'])
export class IndicadorEconomico {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 32 })
  codigo!: string;

  @Column({ type: 'varchar', length: 120 })
  nombre!: string;

  @Column({ name: 'unidad_medida', type: 'varchar', length: 40 })
  unidadMedida!: string;

  /** Día al que corresponde el valor (no el día de la sincronización). */
  @Column({ type: 'date' })
  fecha!: string;

  @Column({ type: 'numeric', precision: 14, scale: 4 })
  valor!: string;

  @Column({ type: 'varchar', length: 60, default: 'mindicador.cl' })
  fuente!: string;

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
