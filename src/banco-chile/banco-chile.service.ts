import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, QueryFailedError } from 'typeorm';
import {
  formatMovimientos,
  Movimiento,
} from 'src/utils/formatMovimientos.utils';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { User } from 'src/users/entities/user.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { DataSourceStatus } from 'src/common/enums/data-source-status.enum';
import { OperationType } from 'src/common/enums/operation-type.enum';
import { normalizeRut } from 'src/utils/rut.utils';
import { createHash } from 'node:crypto';

export interface FormattedBancoChile {
  id: number;
  rut: string;
  movimientos: Movimiento[];
}

interface PreparedCrawlerTransaction {
  fecha: Date;
  nombreComercio: string;
  monto: string;
  tipoOperacion: OperationType;
  fingerprint: string;
  legacyKey: string;
  rawData: Record<string, unknown>;
}

@Injectable()
export class BancoChileService {
  constructor(
    @InjectRepository(DataSource)
    private readonly dataSourcesRepository: Repository<DataSource>,
    @InjectRepository(Transaction)
    private readonly transactionsRepository: Repository<Transaction>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  async saveData(
    rut: string,
    movimientos: unknown,
    sourceType?: string,
  ): Promise<string> {
    const normalizedRut = normalizeRut(rut);
    const resolvedSourceType = this.resolveDataSourceType(sourceType);
    const dataSource = await this.getOrCreateBancoChileDataSource(
      normalizedRut,
      resolvedSourceType,
    );
    const movimientosFormateados = formatMovimientos(
      JSON.stringify(movimientos),
    );

    const preparedMovimientos = movimientosFormateados.map((movimiento) => {
      const normalizedRawData = this.normalizeRawData(movimiento);
      const rawFecha = this.resolveRawFecha(
        normalizedRawData,
        movimiento.fecha,
      );
      const amount = Number(movimiento.amount || 0);
      const fecha = this.parseFecha(rawFecha);
      const nombreComercio = movimiento.descripcion || 'SIN_DESCRIPCION';

      // Priorizamos el tipo de operación enviado por el crawler si existe.
      // Mapeamos 'ABONO' -> 'INGRESO' para mantener compatibilidad con el enum OperationType.
      let tipoOperacion: OperationType;
      if (movimiento.tipo_operacion === 'ABONO') {
        tipoOperacion = OperationType.INGRESO;
      } else if (movimiento.tipo_operacion === 'GASTO') {
        tipoOperacion = OperationType.GASTO;
      } else {
        tipoOperacion =
          amount >= 0 ? OperationType.INGRESO : OperationType.GASTO;
      }

      const monto = Math.abs(amount).toFixed(2);
      const fingerprint = this.buildCrawlerFingerprint(
        normalizedRut,
        resolvedSourceType,
        movimiento,
        fecha,
        tipoOperacion,
        monto,
        nombreComercio,
      );
      const legacyKey = this.buildLegacyDedupeKey(
        fecha,
        nombreComercio,
        monto,
        tipoOperacion,
      );

      return {
        fecha,
        nombreComercio,
        monto,
        tipoOperacion,
        fingerprint,
        legacyKey,
        rawData: {
          ...normalizedRawData,
          crawlerFingerprint: fingerprint,
        },
      } satisfies PreparedCrawlerTransaction;
    });

    let inserted = 0;
    let duplicated = 0;

    const uniqueFingerprints = Array.from(
      new Set(preparedMovimientos.map((item) => item.fingerprint)),
    );
    const existingFingerprints = await this.findExistingCrawlerFingerprints(
      dataSource.id,
      uniqueFingerprints,
    );
    const existingLegacyKeys = await this.findExistingLegacyKeys(
      dataSource.id,
      preparedMovimientos.map((item) => item.fecha),
    );

    for (const movimiento of preparedMovimientos) {
      if (
        existingFingerprints.has(movimiento.fingerprint) ||
        existingLegacyKeys.has(movimiento.legacyKey)
      ) {
        duplicated += 1;
        continue;
      }

      const transaction = this.transactionsRepository.create({
        usuario: dataSource.usuario,
        fuente: dataSource,
        fecha: movimiento.fecha,
        nombreComercio: movimiento.nombreComercio,
        monto: movimiento.monto,
        tipoOperacion: movimiento.tipoOperacion,
        rawData: movimiento.rawData,
      });

      try {
        await this.transactionsRepository.save(transaction);
        inserted += 1;
        existingFingerprints.add(movimiento.fingerprint);
        existingLegacyKeys.add(movimiento.legacyKey);
      } catch (error: unknown) {
        if (
          error instanceof QueryFailedError &&
          (error as QueryFailedError & { code?: string }).code === '23505'
        ) {
          duplicated += 1;
          continue;
        }

        throw error;
      }
    }

    return `Movimientos procesados para RUT ${normalizedRut} (${resolvedSourceType}): ${inserted} nuevos, ${duplicated} duplicados.`;
  }

  async getData(
    rut: string,
    sourceType?: string,
  ): Promise<FormattedBancoChile | null> {
    const normalizedRut = normalizeRut(rut);
    const resolvedSourceType = this.resolveDataSourceType(sourceType);
    const dataSource = await this.dataSourcesRepository.findOne({
      where: {
        tipo: resolvedSourceType,
        identificador: normalizedRut,
      },
      relations: { usuario: true },
    });

    if (!dataSource) {
      return null;
    }

    const transactions = await this.transactionsRepository.find({
      where: {
        fuente: { id: dataSource.id },
      },
      order: {
        fecha: 'DESC',
        id: 'DESC',
      },
    });

    const movimientos: Movimiento[] = transactions.map((transaction) => {
      const rawObj: Record<string, unknown> = transaction.rawData || {};
      const signedAmount =
        transaction.tipoOperacion === OperationType.GASTO
          ? -Number(transaction.monto)
          : Number(transaction.monto);
      let channel =
        resolvedSourceType === DataSourceType.BANCO_CHILE_TC
          ? 'BANCO_CHILE_TC'
          : 'BANCO_CHILE';
      if (typeof rawObj.channel === 'string') {
        channel = rawObj.channel;
      } else if (typeof rawObj.canal === 'string') {
        channel = rawObj.canal;
      }

      let balance = 0;
      if (typeof rawObj.balance === 'number') {
        balance = rawObj.balance;
      } else if (typeof rawObj.saldo === 'number') {
        balance = rawObj.saldo;
      }

      return {
        fecha:
          typeof rawObj.fecha === 'string'
            ? rawObj.fecha
            : transaction.fecha.toISOString(),
        descripcion:
          typeof rawObj.descripcion === 'string'
            ? rawObj.descripcion
            : transaction.nombreComercio,
        channel,
        amount: signedAmount,
        balance,
      };
    });

    return {
      id: dataSource.id,
      rut: normalizedRut,
      movimientos,
    };
  }

  private async getOrCreateBancoChileDataSource(
    rut: string,
    sourceType: DataSourceType,
  ): Promise<DataSource> {
    const user = await this.usersRepository.findOne({
      where: { rut },
    });

    if (!user) {
      throw new NotFoundException(
        `No existe un usuario registrado con RUT ${rut}.`,
      );
    }

    const existingDataSource = await this.dataSourcesRepository.findOne({
      where: {
        usuario: { id: user.id },
        tipo: sourceType,
        identificador: rut,
      },
      relations: { usuario: true },
    });

    if (existingDataSource) {
      return existingDataSource;
    }

    const createdDataSource = this.dataSourcesRepository.create({
      usuario: user,
      tipo: sourceType,
      identificador: rut,
      estado: DataSourceStatus.ACTIVO,
    });

    return this.dataSourcesRepository.save(createdDataSource);
  }

  private async findExistingCrawlerFingerprints(
    fuenteId: number,
    fingerprints: string[],
  ): Promise<Set<string>> {
    if (fingerprints.length === 0) {
      return new Set<string>();
    }

    const rows = await this.transactionsRepository
      .createQueryBuilder('transaction')
      .select("transaction.raw_data ->> 'crawlerFingerprint'", 'fingerprint')
      .where('transaction.fuente_id = :fuenteId', { fuenteId })
      .andWhere(
        "transaction.raw_data ->> 'crawlerFingerprint' IN (:...fingerprints)",
        {
          fingerprints,
        },
      )
      .getRawMany<{ fingerprint: string | null }>();

    return new Set(
      rows
        .map((row) => row.fingerprint)
        .filter((fingerprint): fingerprint is string => Boolean(fingerprint)),
    );
  }

  private async findExistingLegacyKeys(
    fuenteId: number,
    fechas: Date[],
  ): Promise<Set<string>> {
    if (fechas.length === 0) {
      return new Set<string>();
    }

    const minDate = new Date(
      Math.min(...fechas.map((fecha) => fecha.getTime())),
    );
    const maxDate = new Date(
      Math.max(...fechas.map((fecha) => fecha.getTime())),
    );

    const rows = await this.transactionsRepository
      .createQueryBuilder('transaction')
      .select('transaction.fecha', 'fecha')
      .addSelect('transaction.nombre_comercio', 'nombreComercio')
      .addSelect('transaction.monto', 'monto')
      .addSelect('transaction.tipo_operacion', 'tipoOperacion')
      .where('transaction.fuente_id = :fuenteId', { fuenteId })
      .andWhere('transaction.fecha BETWEEN :minDate AND :maxDate', {
        minDate,
        maxDate,
      })
      .getRawMany<{
        fecha: Date | string;
        nombreComercio: string;
        monto: string;
        tipoOperacion: OperationType;
      }>();

    return new Set(
      rows.map((row) =>
        this.buildLegacyDedupeKey(
          new Date(row.fecha),
          row.nombreComercio,
          row.monto,
          row.tipoOperacion,
        ),
      ),
    );
  }

  private buildCrawlerFingerprint(
    rut: string,
    sourceType: DataSourceType,
    movimiento: Movimiento,
    fecha: Date,
    tipoOperacion: OperationType,
    monto: string,
    nombreComercio: string,
  ): string {
    const dateValue =
      typeof movimiento.fecha === 'string' ? movimiento.fecha : '';
    const base = [
      rut,
      sourceType,
      dateValue.trim(),
      fecha.toISOString(),
      nombreComercio.trim().toUpperCase(),
      monto,
      tipoOperacion,
      movimiento.channel || '',
    ].join('|');

    return createHash('sha256').update(base).digest('hex');
  }

  private buildLegacyDedupeKey(
    fecha: Date,
    nombreComercio: string,
    monto: string,
    tipoOperacion: OperationType,
  ): string {
    return [
      fecha.toISOString(),
      nombreComercio.trim().toUpperCase(),
      Number(monto).toFixed(2),
      tipoOperacion,
    ].join('|');
  }

  private parseFecha(fechaInput: string): Date {
    if (!fechaInput || typeof fechaInput !== 'string') {
      return new Date('1970-01-01T00:00:00.000Z');
    }

    const trimmed = fechaInput.trim();

    return (
      this.parseLatinDateTime(trimmed) ||
      this.parseIsoDateOnly(trimmed) ||
      this.parseIsoLikeDate(trimmed) ||
      new Date('1970-01-01T00:00:00.000Z')
    );
  }

  private parseLatinDateTime(value: string): Date | null {
    const latinSplitMatch = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](.+))?$/i.exec(
      value,
    );
    if (!latinSplitMatch) {
      return null;
    }

    const [, dayText, monthText, yearText, rawTimePart] = latinSplitMatch;
    const { hour, minute, second } = this.parseTimePart(rawTimePart);

    return new Date(
      `${yearText}-${monthText}-${dayText}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}-03:00`,
    );
  }

  private parseIsoDateOnly(value: string): Date | null {
    const isoDateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!isoDateOnlyMatch) {
      return null;
    }

    const [, yearText, monthText, dayText] = isoDateOnlyMatch;
    return new Date(`${yearText}-${monthText}-${dayText}T00:00:00-03:00`);
  }

  private parseIsoLikeDate(value: string): Date | null {
    const normalizedIsoLike = value
      .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, '$1T$2')
      .replace(/([+-]\d{2})$/, '$1:00');

    const directDate = new Date(normalizedIsoLike);
    if (Number.isNaN(directDate.getTime())) {
      return null;
    }

    return directDate;
  }

  private parseTimePart(rawTimePart?: string): {
    hour: number;
    minute: number;
    second: number;
  } {
    if (!rawTimePart) {
      return { hour: 0, minute: 0, second: 0 };
    }

    const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(
      rawTimePart.trim(),
    );
    if (!timeMatch) {
      return { hour: 0, minute: 0, second: 0 };
    }

    const [, hourText, minuteText, secondText, meridiem] = timeMatch;
    return {
      hour: this.parseHourWithMeridiem(Number(hourText ?? '0'), meridiem),
      minute: Number(minuteText ?? '0'),
      second: Number(secondText ?? '0'),
    };
  }

  private parseHourWithMeridiem(hour: number, meridiem?: string): number {
    if (!meridiem) {
      return hour;
    }

    const isPm = meridiem.toLowerCase() === 'pm';
    if (isPm && hour < 12) {
      return hour + 12;
    }

    if (!isPm && hour === 12) {
      return 0;
    }

    return hour;
  }

  private resolveRawFecha(
    rawData: Record<string, unknown>,
    fallback: string,
  ): string {
    const candidates = [
      rawData.fecha,
      rawData.date,
      rawData.fechaCompra,
      rawData.fechaFacturacion,
      fallback,
    ];

    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate;
      }
    }

    return '1970-01-01';
  }

  private normalizeRawData(movimiento: Movimiento): Record<string, unknown> {
    const rawData = {
      ...(movimiento as unknown as Record<string, unknown>),
    };

    const resolvedFecha = this.resolveRawFecha(rawData, movimiento.fecha);
    rawData.fecha = resolvedFecha;

    if (!rawData.date) {
      rawData.date = resolvedFecha;
    }

    if (!rawData.descripcion && typeof movimiento.descripcion === 'string') {
      rawData.descripcion = movimiento.descripcion;
    }

    if (!rawData.description && typeof movimiento.descripcion === 'string') {
      rawData.description = movimiento.descripcion;
    }

    return rawData;
  }

  private resolveDataSourceType(sourceType?: string): DataSourceType {
    if (sourceType === DataSourceType.BANCO_CHILE_TC) {
      return DataSourceType.BANCO_CHILE_TC;
    }

    return DataSourceType.BANCO_CHILE_CC;
  }
}
