import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { CargoProgramado } from 'src/cargos-programados/entities/cargo-programado.entity';
import {
  TarjetaBancaria,
  TipoTarjeta,
} from 'src/tarjetas/entities/tarjeta-bancaria.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import {
  buildDedupKey,
  collectCrawlerMovements,
  collectManualMovements,
  consolidatePurchases,
  findCargosVinculados,
} from 'src/transactions/credit-card/credit-card-projection.builders';
import {
  addMonthsToKey,
  parseInstallments,
  resolveCargoAmount,
  resolveCreditCurrency,
  resolveCreditScope,
  resolveIsPayment,
  resolveMovementMonth,
  resolvePaymentAmount,
  toMonthKeyUtc,
  toRawDataRecord,
  toStringValue,
} from 'src/transactions/credit-card/credit-card.utils';
import { CicloFacturacion } from './entities/ciclo-facturacion.entity';

const CIERRE_CRON = process.env.CICLOS_CIERRE_CRON || '0 4 * * *';
const CIERRE_TIMEZONE = process.env.CICLOS_TIMEZONE || 'America/Santiago';

/** Días entre el corte y el vencimiento del pago (Banco de Chile: ~17). */
const DIAS_HASTA_VENCIMIENTO = 17;

/** Ciclos que mira la mediana de gasto corriente. */
const VENTANA_GASTO_CORRIENTE = 6;

/** Bajo este número de ciclos la mediana no dice nada y se omite. */
const MIN_CICLOS_GASTO_CORRIENTE = 3;

/** Campos escalares del ciclo: nunca tocamos las relaciones en un upsert. */
type CicloPatch = Partial<
  Pick<
    CicloFacturacion,
    | 'fechaCorte'
    | 'fechaVencimiento'
    | 'montoFacturado'
    | 'montoProyectado'
    | 'gastoCorriente'
  >
>;

export interface CicloAccuracyItem {
  mesReferencia: string;
  tarjetaId: number;
  fechaCorte: string;
  montoProyectado: number | null;
  montoFacturado: number | null;
  gastoCorriente: number;
  /** facturado − proyectado. null si falta alguno de los dos. */
  desviacion: number | null;
  /** Desviación como fracción del facturado. null si no hay facturado. */
  desviacionRelativa: number | null;
}

export interface CicloAccuracyResponse {
  ciclos: CicloAccuracyItem[];
  /** Promedio del valor absoluto de `desviacionRelativa`. 0 sin historia. */
  errorMedioRelativo: number;
  estimatedRecurringSpend: number;
}

@Injectable()
export class CiclosFacturacionService {
  private readonly logger = new Logger(CiclosFacturacionService.name);

  constructor(
    @InjectRepository(CicloFacturacion)
    private readonly ciclosRepository: Repository<CicloFacturacion>,
    @InjectRepository(Transaction)
    private readonly transactionsRepository: Repository<Transaction>,
    @InjectRepository(CargoProgramado)
    private readonly cargosRepository: Repository<CargoProgramado>,
    @InjectRepository(TarjetaBancaria)
    private readonly tarjetasRepository: Repository<TarjetaBancaria>,
  ) {}

  /**
   * Mediana del gasto corriente (compras en una cuota) de los últimos ciclos.
   *
   * Mediana y no promedio: un mes atípico no debe arrastrar la estimación.
   * Con menos de {@link MIN_CICLOS_GASTO_CORRIENTE} ciclos devolvemos 0 —
   * es preferible no mostrar nada a mostrar un número sin respaldo.
   */
  async estimateRecurringSpend(usuarioId: number): Promise<number> {
    const ciclos = await this.ciclosRepository.find({
      where: { usuarioId },
      order: { mesReferencia: 'DESC' },
      take: VENTANA_GASTO_CORRIENTE,
    });

    const valores = ciclos
      .map((ciclo) => Number(ciclo.gastoCorriente))
      .filter((valor) => Number.isFinite(valor) && valor > 0)
      .sort((a, b) => a - b);

    if (valores.length < MIN_CICLOS_GASTO_CORRIENTE) {
      return 0;
    }

    const medio = Math.floor(valores.length / 2);
    const mediana =
      valores.length % 2 === 0
        ? (valores[medio - 1] + valores[medio]) / 2
        : valores[medio];

    return Math.round(mediana);
  }

  /**
   * Lo facturado en CLP en un mes. Manda el PDF; sin él, la suma de lo que
   * trajo el crawler. `null` = no hay ningún dato de ese mes.
   */
  async getMontoFacturado(
    usuarioId: number,
    mesReferencia: string,
  ): Promise<{ monto: number; origen: 'pdf' | 'transacciones' } | null> {
    const ciclos = await this.ciclosRepository.find({
      where: { usuarioId, mesReferencia },
    });
    const conPdf = ciclos.filter((ciclo) => ciclo.hashArchivo);
    if (conPdf.length > 0) {
      return {
        monto: conPdf.reduce(
          (total, ciclo) => total + Number(ciclo.montoFacturado ?? 0),
          0,
        ),
        origen: 'pdf',
      };
    }

    const transactions = await this.findCreditCardTransactions(usuarioId);
    const enPesos = transactions.filter((transaction) => {
      const rawData = toRawDataRecord(transaction.rawData);
      const scope = resolveCreditScope(rawData.scope);
      return resolveCreditCurrency(rawData, scope, false) === 'CLP';
    });
    const monto = this.sumBilledMonth(enPesos, mesReferencia);
    return monto > 0 ? { monto, origen: 'transacciones' } : null;
  }

  async getAccuracyForUser(usuarioId: number): Promise<CicloAccuracyResponse> {
    const ciclos = await this.ciclosRepository.find({
      where: { usuarioId },
      order: { mesReferencia: 'ASC' },
    });

    const items: CicloAccuracyItem[] = ciclos.map((ciclo) => {
      const proyectado = this.toNullableNumber(ciclo.montoProyectado);
      const facturado = this.toNullableNumber(ciclo.montoFacturado);
      const desviacion =
        proyectado === null || facturado === null
          ? null
          : Number((facturado - proyectado).toFixed(2));

      return {
        mesReferencia: ciclo.mesReferencia,
        tarjetaId: ciclo.tarjetaId,
        fechaCorte: ciclo.fechaCorte,
        montoProyectado: proyectado,
        montoFacturado: facturado,
        gastoCorriente: Number(ciclo.gastoCorriente) || 0,
        desviacion,
        desviacionRelativa:
          desviacion === null || !facturado
            ? null
            : Number((desviacion / facturado).toFixed(4)),
      };
    });

    const relativos = items
      .map((item) => item.desviacionRelativa)
      .filter((valor): valor is number => valor !== null)
      .map(Math.abs);

    return {
      ciclos: items,
      errorMedioRelativo: relativos.length
        ? Number(
            (
              relativos.reduce((total, valor) => total + valor, 0) /
              relativos.length
            ).toFixed(4),
          )
        : 0,
      estimatedRecurringSpend: await this.estimateRecurringSpend(usuarioId),
    };
  }

  /**
   * Cierra los ciclos cuyo día de corte es hoy y congela la proyección del mes
   * siguiente. Cada fila termina teniendo el par proyectado/facturado del mismo
   * mes: el proyectado se escribe en el corte anterior, el facturado en el suyo.
   */
  @Cron(CIERRE_CRON, { timeZone: CIERRE_TIMEZONE })
  async cerrarCiclosDelDia(): Promise<void> {
    const hoy = new Date();
    const diaDelMes = hoy.getUTCDate();

    const tarjetas = await this.tarjetasRepository.find({
      where: { tipoTarjeta: TipoTarjeta.CREDITO },
      relations: { usuario: true },
    });

    for (const tarjeta of tarjetas) {
      if (tarjeta.fechaFacturacion !== diaDelMes) {
        continue;
      }

      try {
        await this.cerrarCiclo(tarjeta, hoy);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Cierre de ciclo falló para tarjeta ${tarjeta.id}: ${message}`,
        );
      }
    }
  }

  /** Expuesto para poder forzar un cierre desde un endpoint o un script. */
  async cerrarCiclo(tarjeta: TarjetaBancaria, fechaCorte: Date): Promise<void> {
    const usuarioId = tarjeta.usuario?.id;
    if (!usuarioId) {
      return;
    }

    const mesReferencia = toMonthKeyUtc(fechaCorte);
    const [transactions, cargos] = await Promise.all([
      this.findCreditCardTransactions(usuarioId),
      this.cargosRepository.find({
        where: { usuario: { id: usuarioId }, activo: true },
      }),
    ]);

    const montoFacturado = this.sumBilledMonth(transactions, mesReferencia);
    const gastoCorriente = this.sumCurrentSpend(transactions, mesReferencia);

    await this.upsertCiclo(usuarioId, tarjeta.id, mesReferencia, {
      fechaCorte: this.toDateOnly(fechaCorte),
      fechaVencimiento: this.toDateOnly(
        new Date(fechaCorte.getTime() + DIAS_HASTA_VENCIMIENTO * 86_400_000),
      ),
      montoFacturado: montoFacturado.toFixed(2),
      gastoCorriente: gastoCorriente.toFixed(2),
    });

    // Congelar la proyección del próximo ciclo antes de que ocurra: si se
    // calculara después, ya no sería una predicción.
    const proximoMes = addMonthsToKey(mesReferencia, 1);
    const montoProyectado = this.projectMonthTotal(
      transactions,
      cargos,
      mesReferencia,
      proximoMes,
    );

    await this.upsertCiclo(usuarioId, tarjeta.id, proximoMes, {
      fechaCorte: this.toDateOnly(
        new Date(
          Date.UTC(
            fechaCorte.getUTCFullYear(),
            fechaCorte.getUTCMonth() + 1,
            fechaCorte.getUTCDate(),
          ),
        ),
      ),
      montoProyectado: montoProyectado.toFixed(2),
    });

    this.logger.log(
      `Ciclo ${mesReferencia} cerrado (usuario ${usuarioId}, tarjeta ${tarjeta.id}): ` +
        `facturado ${montoFacturado}, gasto corriente ${gastoCorriente}, ` +
        `proyectado ${proximoMes} ${montoProyectado}.`,
    );
  }

  private async upsertCiclo(
    usuarioId: number,
    tarjetaId: number,
    mesReferencia: string,
    patch: CicloPatch,
  ): Promise<void> {
    const existente = await this.ciclosRepository.findOne({
      where: { usuarioId, tarjetaId, mesReferencia },
    });

    if (existente) {
      await this.ciclosRepository.update(existente.id, {
        ...patch,
        updatedAt: new Date(),
      });
      return;
    }

    await this.ciclosRepository.save(
      this.ciclosRepository.create({
        usuarioId,
        tarjetaId,
        mesReferencia,
        gastoCorriente: '0',
        ...patch,
      }),
    );
  }

  private findCreditCardTransactions(
    usuarioId: number,
  ): Promise<Transaction[]> {
    // Las transacciones cuelgan de la fuente, no de la tarjeta: hoy el modelo
    // no permite separar dos tarjetas de crédito del mismo usuario.
    return this.transactionsRepository.find({
      where: {
        usuario: { id: usuarioId },
        fuente: { tipo: DataSourceType.BANCO_CHILE_TC },
      },
      relations: { fuente: true },
      order: { fecha: 'DESC', id: 'DESC' },
    });
  }

  /** Total facturado del mes: todos los cargos, sin pagos. */
  private sumBilledMonth(
    transactions: Transaction[],
    mesReferencia: string,
  ): number {
    return this.sumBilled(transactions, mesReferencia, () => true);
  }

  /** Gasto corriente: sólo compras en una cuota. Es lo que la proyección no ve. */
  private sumCurrentSpend(
    transactions: Transaction[],
    mesReferencia: string,
  ): number {
    return this.sumBilled(transactions, mesReferencia, (rawData) => {
      const installments = parseInstallments(rawData);
      return installments.total <= 1;
    });
  }

  private sumBilled(
    transactions: Transaction[],
    mesReferencia: string,
    predicate: (rawData: Record<string, unknown>) => boolean,
  ): number {
    let total = 0;

    for (const transaction of transactions) {
      const rawData = toRawDataRecord(transaction.rawData);
      if (toStringValue(rawData.statementType).toLowerCase() !== 'facturados') {
        continue;
      }

      if (resolveMovementMonth(rawData, transaction) !== mesReferencia) {
        continue;
      }

      const cargo = resolveCargoAmount(rawData, transaction);
      const payment = resolvePaymentAmount(rawData, transaction);
      if (resolveIsPayment(rawData, cargo, payment) || cargo <= 0) {
        continue;
      }

      if (!predicate(rawData)) {
        continue;
      }

      total += cargo;
    }

    return Number(total.toFixed(2));
  }

  /** Corre el motor puro y devuelve el total CLP proyectado para un mes. */
  private projectMonthTotal(
    transactions: Transaction[],
    cargos: CargoProgramado[],
    currentMonth: string,
    targetMonth: string,
  ): number {
    const purchases = consolidatePurchases(transactions);
    let total = 0;

    for (const purchase of purchases) {
      for (const dated of collectCrawlerMovements(purchase, currentMonth)) {
        if (dated.month === targetMonth && dated.movement.currency === 'CLP') {
          total += dated.movement.amount;
        }
      }
    }

    const crawlerKeys = new Set(
      purchases.map((purchase) =>
        buildDedupKey(purchase.descripcion, purchase.cuotaTotal),
      ),
    );

    const vinculados = findCargosVinculados(cargos, purchases);

    for (const cargo of cargos) {
      for (const dated of collectManualMovements(
        cargo,
        [targetMonth],
        crawlerKeys,
        vinculados,
      )) {
        if (!dated.movement.duplicado && dated.movement.currency === 'CLP') {
          total += dated.movement.amount;
        }
      }
    }

    return Number(total.toFixed(2));
  }

  private toNullableNumber(value: string | null | undefined): number | null {
    if (value === null || value === undefined) {
      return null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private toDateOnly(date: Date): string {
    return date.toISOString().slice(0, 10);
  }
}
