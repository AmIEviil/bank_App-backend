import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Transaction } from '../entities/transaction.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import {
  CargoProgramado,
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from 'src/cargos-programados/entities/cargo-programado.entity';
import {
  CreditCardCurrency,
  CreditCardProjectionResponse,
  CreditCardScope,
  ProjectionMonth,
  ProjectionMovement,
  ProjectionMovementKind,
  ProjectionTipoCambio,
} from './credit-card.types';
import { IndicadoresService } from 'src/indicadores/indicadores.service';
import { IndicadorCodigo } from 'src/indicadores/entities/indicador-economico.entity';
import {
  addMonthsToKey,
  monthKeyDiff,
  normalizeDescription,
  parseDateFlex,
  parseInstallments,
  resolveCargoAmount,
  resolveCreditCurrency,
  resolveCreditScope,
  resolveIsPayment,
  resolvePaymentAmount,
  toMonthKeyUtc,
  toPositiveNumber,
  toRawDataRecord,
  toStringValue,
} from './credit-card.utils';

export const DEFAULT_PROJECTION_HORIZON = 6;
export const MAX_PROJECTION_HORIZON = 36;

/** Compra en cuotas ya consolidada: un registro por compra, no por mes facturado. */
interface InstallmentPurchase {
  key: string;
  transactionId: number;
  descripcion: string;
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  statementType: string;
  cuotaActual: number;
  cuotaTotal: number;
  valorCuota: number;
  baseMonth: string;
  fechaOrden: number;
  comentarios: string;
}

@Injectable()
export class CreditCardProjectionService {
  constructor(
    @InjectRepository(Transaction)
    private readonly transactionsRepository: Repository<Transaction>,
    @InjectRepository(CargoProgramado)
    private readonly cargosRepository: Repository<CargoProgramado>,
    private readonly indicadoresService: IndicadoresService,
  ) {}

  async getProjectionForUser(
    usuarioId: number,
    horizonMonths: number,
  ): Promise<CreditCardProjectionResponse> {
    const horizon = this.normalizeHorizon(horizonMonths);
    const currentMonth = toMonthKeyUtc(new Date());

    const [transactions, cargos] = await Promise.all([
      this.transactionsRepository.find({
        where: {
          usuario: { id: usuarioId },
          fuente: { tipo: DataSourceType.BANCO_CHILE_TC },
        },
        relations: { fuente: true },
        order: { fecha: 'DESC', id: 'DESC' },
      }),
      this.cargosRepository.find({
        where: { usuario: { id: usuarioId }, activo: true },
        order: { createdAt: 'ASC' },
      }),
    ]);

    const purchases = this.consolidatePurchases(transactions);
    const monthKeys = Array.from({ length: horizon }, (_, index) =>
      addMonthsToKey(currentMonth, index),
    );
    const buckets = new Map<string, ProjectionMovement[]>(
      monthKeys.map((month) => [month, []]),
    );

    for (const purchase of purchases) {
      this.pushCrawlerMovements(buckets, purchase, monthKeys);
    }

    const crawlerKeys = new Set(
      purchases.map((purchase) =>
        this.buildDedupKey(purchase.descripcion, purchase.cuotaTotal),
      ),
    );

    for (const cargo of cargos) {
      this.pushManualMovements(buckets, cargo, monthKeys, crawlerKeys);
    }

    const tipoCambio = await this.resolveTipoCambio();
    const months = monthKeys.map((month) =>
      this.buildMonth(month, buckets.get(month) || [], tipoCambio),
    );

    return {
      currentMonth,
      horizon,
      months,
      tipoCambio,
      totals: this.buildTotals(months),
    };
  }

  /**
   * Un único tipo de cambio para todo el horizonte: no existe FX forward y no
   * vamos a inventar uno. La UI rotula la fecha del dólar aplicado.
   */
  private async resolveTipoCambio(): Promise<ProjectionTipoCambio> {
    const dolar = await this.indicadoresService.getUltimo(
      IndicadorCodigo.DOLAR,
    );

    if (!dolar || dolar.valor <= 0) {
      return {
        disponible: false,
        codigo: IndicadorCodigo.DOLAR,
        nombre: 'Dólar observado',
        valor: 0,
        fecha: '',
      };
    }

    return {
      disponible: true,
      codigo: dolar.codigo,
      nombre: dolar.nombre,
      valor: dolar.valor,
      fecha: dolar.fecha,
    };
  }

  private normalizeHorizon(horizonMonths: number): number {
    const value = Number(horizonMonths);
    if (!Number.isFinite(value) || value <= 0) {
      return DEFAULT_PROJECTION_HORIZON;
    }
    return Math.min(Math.floor(value), MAX_PROJECTION_HORIZON);
  }

  /**
   * Una misma compra aparece facturada mes a mes (cuota 21/24, 22/24, 23/24…).
   * Sin consolidar, cada registro proyectaría sus cuotas restantes y el total
   * quedaría multiplicado. Nos quedamos con la cuota más avanzada de cada compra.
   */
  private consolidatePurchases(
    transactions: Transaction[],
  ): InstallmentPurchase[] {
    const grouped = new Map<string, InstallmentPurchase>();

    for (const transaction of transactions) {
      const purchase = this.toInstallmentPurchase(transaction);
      if (!purchase) {
        continue;
      }

      const existing = grouped.get(purchase.key);
      if (!existing || this.shouldReplacePurchase(existing, purchase)) {
        grouped.set(purchase.key, purchase);
      }
    }

    return Array.from(grouped.values());
  }

  private toInstallmentPurchase(
    transaction: Transaction,
  ): InstallmentPurchase | null {
    const rawData = toRawDataRecord(transaction.rawData);
    const statementType = toStringValue(rawData.statementType).toLowerCase();
    if (statementType !== 'facturados' && statementType !== 'no_facturados') {
      return null;
    }

    const cargo = resolveCargoAmount(rawData, transaction);
    const payment = resolvePaymentAmount(rawData, transaction);
    if (resolveIsPayment(rawData, cargo, payment) || cargo <= 0) {
      return null;
    }

    const installments = parseInstallments(rawData);
    if (installments.total <= 0) {
      return null;
    }

    const scope = resolveCreditScope(rawData.scope);
    const currency = resolveCreditCurrency(rawData, scope, false);
    const isNoFacturado = statementType === 'no_facturados';
    const valorCuota =
      toPositiveNumber(rawData.valorCuota) ||
      (isNoFacturado ? cargo / installments.total : cargo);

    if (valorCuota <= 0) {
      return null;
    }

    const baseDate = parseDateFlex(
      toStringValue(rawData.fechaFacturacion) ||
        toStringValue(rawData.fechaCompra) ||
        transaction.fecha.toISOString(),
    );

    return {
      key: `${normalizeDescription(transaction.nombreComercio)}|${installments.total}|${currency}|${scope}`,
      transactionId: transaction.id,
      descripcion: transaction.nombreComercio,
      scope,
      currency,
      statementType,
      cuotaActual: installments.current,
      cuotaTotal: installments.total,
      valorCuota,
      baseMonth: toMonthKeyUtc(baseDate),
      fechaOrden: transaction.fecha.getTime(),
      comentarios: transaction.comentarios || '',
    };
  }

  private shouldReplacePurchase(
    current: InstallmentPurchase,
    next: InstallmentPurchase,
  ): boolean {
    if (next.cuotaActual !== current.cuotaActual) {
      return next.cuotaActual > current.cuotaActual;
    }

    // A igual cuota, lo ya facturado manda sobre lo no facturado.
    if (next.statementType !== current.statementType) {
      return next.statementType === 'facturados';
    }

    if (next.baseMonth !== current.baseMonth) {
      return next.baseMonth > current.baseMonth;
    }

    return next.fechaOrden > current.fechaOrden;
  }

  private pushCrawlerMovements(
    buckets: Map<string, ProjectionMovement[]>,
    purchase: InstallmentPurchase,
    monthKeys: string[],
  ): void {
    const isNoFacturado = purchase.statementType === 'no_facturados';
    const hasGracePeriod = !isNoFacturado && purchase.cuotaActual === 0;

    // no_facturados: la primera cuota cae en su propio mes base.
    // facturados: la siguiente cuota cae el mes posterior al ya facturado.
    const startOffset = isNoFacturado ? 0 : 1;
    const pendingInstallments =
      isNoFacturado || hasGracePeriod
        ? purchase.cuotaTotal
        : purchase.cuotaTotal - purchase.cuotaActual;

    if (pendingInstallments <= 0) {
      return;
    }

    const lastMonth = monthKeys[monthKeys.length - 1];
    const firstMonth = monthKeys[0];

    for (
      let offset = startOffset;
      offset < startOffset + pendingInstallments;
      offset += 1
    ) {
      const targetMonth = addMonthsToKey(purchase.baseMonth, offset);
      if (targetMonth < firstMonth || targetMonth > lastMonth) {
        continue;
      }

      const cuotaNumero = isNoFacturado
        ? offset + 1
        : Math.min(purchase.cuotaActual + offset, purchase.cuotaTotal);

      buckets.get(targetMonth)?.push({
        id: `tx-${purchase.transactionId}-${offset}`,
        descripcion: purchase.descripcion,
        amount: purchase.valorCuota,
        currency: purchase.currency,
        scope: purchase.scope,
        cuotaLabel: `${cuotaNumero}/${purchase.cuotaTotal}`,
        origen: 'crawler',
        tipo: 'CUOTA',
        duplicado: false,
        notas: purchase.comentarios,
      });
    }
  }

  private pushManualMovements(
    buckets: Map<string, ProjectionMovement[]>,
    cargo: CargoProgramado,
    monthKeys: string[],
    crawlerKeys: Set<string>,
  ): void {
    const amount = Number(cargo.montoCuota);
    if (!Number.isFinite(amount) || amount === 0) {
      return;
    }

    const isRecurrente = cargo.tipo === CargoProgramadoTipo.RECURRENTE;
    const duplicado =
      cargo.tipo === CargoProgramadoTipo.CUOTA &&
      crawlerKeys.has(this.buildDedupKey(cargo.nombre, cargo.cantCuotas));

    for (const month of monthKeys) {
      const offset = monthKeyDiff(cargo.mesReferencia, month);
      if (offset < 0) {
        continue;
      }

      if (isRecurrente) {
        // cantCuotas 0 = suscripción sin fecha de término.
        if (cargo.cantCuotas > 0 && offset >= cargo.cantCuotas) {
          continue;
        }

        buckets.get(month)?.push(
          this.toManualMovement(cargo, amount, offset, 'Mensual', duplicado),
        );
        continue;
      }

      const cuotaNumero = cargo.cuotaActual + offset;
      if (cuotaNumero > cargo.cantCuotas) {
        continue;
      }

      buckets.get(month)?.push(
        this.toManualMovement(
          cargo,
          amount,
          offset,
          `${cuotaNumero}/${cargo.cantCuotas}`,
          duplicado,
        ),
      );
    }
  }

  private toManualMovement(
    cargo: CargoProgramado,
    amount: number,
    offset: number,
    cuotaLabel: string,
    duplicado: boolean,
  ): ProjectionMovement {
    return {
      id: `cargo-${cargo.id}-${offset}`,
      descripcion: cargo.nombre,
      amount,
      currency:
        cargo.moneda === CargoProgramadoMoneda.USD
          ? ('USD' as CreditCardCurrency)
          : ('CLP' as CreditCardCurrency),
      scope: 'nacional',
      cuotaLabel,
      origen: 'manual',
      tipo: this.toMovementKind(cargo.tipo),
      duplicado,
      notas: cargo.notas || '',
    };
  }

  private toMovementKind(tipo: CargoProgramadoTipo): ProjectionMovementKind {
    if (tipo === CargoProgramadoTipo.RECURRENTE) return 'RECURRENTE';
    if (tipo === CargoProgramadoTipo.AJUSTE) return 'AJUSTE';
    return 'CUOTA';
  }

  private buildDedupKey(descripcion: string, cantCuotas: number): string {
    return `${normalizeDescription(descripcion)}|${cantCuotas}`;
  }

  private buildMonth(
    month: string,
    movements: ProjectionMovement[],
    tipoCambio: ProjectionTipoCambio,
  ): ProjectionMonth {
    const computable = movements.filter((movement) => !movement.duplicado);
    const clp = computable.filter((movement) => movement.currency === 'CLP');

    const sum = (items: ProjectionMovement[]): number =>
      Number(
        items.reduce((total, movement) => total + movement.amount, 0).toFixed(2),
      );

    const totalCLP = sum(clp);
    const totalUSD = sum(
      computable.filter((movement) => movement.currency === 'USD'),
    );

    return {
      month,
      totalCLP,
      totalUSD,
      totalCLPConvertido: tipoCambio.disponible
        ? Number((totalCLP + totalUSD * tipoCambio.valor).toFixed(2))
        : totalCLP,
      totalCuotasCLP: sum(clp.filter((movement) => movement.tipo === 'CUOTA')),
      totalRecurrentesCLP: sum(
        clp.filter((movement) => movement.tipo === 'RECURRENTE'),
      ),
      totalAjustesCLP: sum(clp.filter((movement) => movement.tipo === 'AJUSTE')),
      movements: [...movements].sort(
        (a, b) =>
          Math.abs(b.amount) - Math.abs(a.amount) ||
          a.descripcion.localeCompare(b.descripcion),
      ),
    };
  }

  private buildTotals(
    months: ProjectionMonth[],
  ): CreditCardProjectionResponse['totals'] {
    const horizonTotalCLP = months.reduce(
      (total, month) => total + month.totalCLP,
      0,
    );
    const horizonTotalUSD = months.reduce(
      (total, month) => total + month.totalUSD,
      0,
    );
    const horizonTotalCLPConvertido = months.reduce(
      (total, month) => total + month.totalCLPConvertido,
      0,
    );

    return {
      horizonTotalCLP: Number(horizonTotalCLP.toFixed(2)),
      horizonTotalUSD: Number(horizonTotalUSD.toFixed(2)),
      horizonTotalCLPConvertido: Number(horizonTotalCLPConvertido.toFixed(2)),
      promedioMensualCLP: months.length
        ? Number((horizonTotalCLPConvertido / months.length).toFixed(2))
        : 0,
    };
  }
}
