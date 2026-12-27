import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Repository } from 'typeorm';
import {
  IndicadorCodigo,
  IndicadorEconomico,
  INDICADORES_SINCRONIZADOS,
} from './entities/indicador-economico.entity';
import { MindicadorClient } from './mindicador.client';

export interface IndicadorValorDto {
  codigo: string;
  nombre: string;
  unidadMedida: string;
  fecha: string;
  valor: number;
}

export interface SyncIndicadoresResult {
  sincronizados: number;
  codigos: string[];
  ejecutadoEn: string;
}

const CACHE_TTL_MS = 60 * 60 * 1000;
const SYNC_CRON = process.env.INDICADORES_SYNC_CRON || '0 8 * * *';
const SYNC_TIMEZONE = process.env.INDICADORES_TIMEZONE || 'America/Santiago';

@Injectable()
export class IndicadoresService implements OnModuleInit {
  private readonly logger = new Logger(IndicadoresService.name);
  private readonly cache = new Map<
    string,
    { value: IndicadorValorDto | null; expiresAt: number }
  >();

  private syncRunning = false;

  constructor(
    @InjectRepository(IndicadorEconomico)
    private readonly indicadoresRepo: Repository<IndicadorEconomico>,
    private readonly mindicadorClient: MindicadorClient,
  ) {}

  /** Arranque en frío: sin datos no hay conversión posible, así que sincronizamos. */
  async onModuleInit(): Promise<void> {
    if (!this.isSyncEnabled()) {
      this.logger.log('Sincronización de indicadores deshabilitada.');
      return;
    }

    const total = await this.indicadoresRepo.count();
    if (total > 0) {
      return;
    }

    this.logger.log('Tabla de indicadores vacía. Ejecutando sync inicial.');
    await this.sincronizar().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Sync inicial de indicadores falló: ${message}`);
    });
  }

  @Cron(SYNC_CRON, { timeZone: SYNC_TIMEZONE })
  async syncDiario(): Promise<void> {
    if (!this.isSyncEnabled()) {
      return;
    }

    try {
      const result = await this.sincronizar();
      this.logger.log(
        `Indicadores sincronizados: ${result.sincronizados} (${result.codigos.join(', ')}).`,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Cron de indicadores falló: ${message}`);
    }
  }

  /** Descarga desde mindicador.cl y hace upsert por (codigo, fecha). */
  async sincronizar(): Promise<SyncIndicadoresResult> {
    if (this.syncRunning) {
      this.logger.warn('Sync de indicadores ya en curso. Se omite la llamada.');
      return {
        sincronizados: 0,
        codigos: [],
        ejecutadoEn: new Date().toISOString(),
      };
    }

    this.syncRunning = true;
    try {
      const valores = await this.mindicadorClient.fetchIndicadores();

      for (const valor of valores) {
        await this.indicadoresRepo.upsert(
          {
            codigo: valor.codigo,
            nombre: valor.nombre,
            unidadMedida: valor.unidadMedida,
            fecha: valor.fecha,
            valor: valor.valor.toFixed(4),
            fuente: 'mindicador.cl',
            updatedAt: new Date(),
          },
          { conflictPaths: ['codigo', 'fecha'] },
        );
      }

      this.cache.clear();

      return {
        sincronizados: valores.length,
        codigos: valores.map((valor) => valor.codigo),
        ejecutadoEn: new Date().toISOString(),
      };
    } finally {
      this.syncRunning = false;
    }
  }

  /** Último valor de cada código sincronizado. Solo lee de la BD. */
  async getUltimos(): Promise<IndicadorValorDto[]> {
    const valores = await Promise.all(
      INDICADORES_SINCRONIZADOS.map((codigo) => this.getUltimo(codigo)),
    );

    return valores.filter(
      (valor): valor is IndicadorValorDto => valor !== null,
    );
  }

  async getUltimo(codigo: string): Promise<IndicadorValorDto | null> {
    const cached = this.cache.get(codigo);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const row = await this.indicadoresRepo.findOne({
      where: { codigo },
      order: { fecha: 'DESC', id: 'DESC' },
    });

    const value = row ? this.toDto(row) : null;
    this.cache.set(codigo, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  }

  async getHistorico(
    codigo: string,
    desde?: string,
    hasta?: string,
  ): Promise<IndicadorValorDto[]> {
    const rows =
      desde && hasta
        ? await this.indicadoresRepo.find({
            where: { codigo, fecha: Between(desde, hasta) },
            order: { fecha: 'DESC' },
          })
        : await this.indicadoresRepo.find({
            where: { codigo },
            order: { fecha: 'DESC' },
            take: 90,
          });

    return rows.map((row) => this.toDto(row));
  }

  /**
   * Convierte a CLP con el último valor guardado.
   * Devuelve null si no hay tipo de cambio: no se inventa un valor.
   */
  async convertirAClp(
    monto: number,
    moneda: string,
  ): Promise<{ valorClp: number; tipoCambio: IndicadorValorDto } | null> {
    if (moneda === 'CLP') {
      return null;
    }

    const codigo = this.monedaACodigo(moneda);
    if (!codigo) {
      return null;
    }

    const tipoCambio = await this.getUltimo(codigo);
    if (!tipoCambio || tipoCambio.valor <= 0) {
      return null;
    }

    return {
      valorClp: Number((monto * tipoCambio.valor).toFixed(2)),
      tipoCambio,
    };
  }

  private monedaACodigo(moneda: string): IndicadorCodigo | null {
    if (moneda === 'USD') return IndicadorCodigo.DOLAR;
    if (moneda === 'EUR') return IndicadorCodigo.EURO;
    return null;
  }

  private isSyncEnabled(): boolean {
    return process.env.INDICADORES_SYNC_ENABLED !== 'false';
  }

  private toDto(row: IndicadorEconomico): IndicadorValorDto {
    return {
      codigo: row.codigo,
      nombre: row.nombre,
      unidadMedida: row.unidadMedida,
      fecha: typeof row.fecha === 'string' ? row.fecha : String(row.fecha),
      valor: Number(row.valor),
    };
  }
}
