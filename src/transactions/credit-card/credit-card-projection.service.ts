import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Transaction } from '../entities/transaction.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { CargoProgramado } from 'src/cargos-programados/entities/cargo-programado.entity';
import {
  CreditCardProjectionResponse,
  ProjectionMovement,
  ProjectionTipoCambio,
} from './credit-card.types';
import { IndicadoresService } from 'src/indicadores/indicadores.service';
import { IndicadorCodigo } from 'src/indicadores/entities/indicador-economico.entity';
import { CiclosFacturacionService } from 'src/ciclos-facturacion/ciclos-facturacion.service';
import { addMonthsToKey, toMonthKeyUtc } from './credit-card.utils';
import {
  buildDedupKey,
  buildMonth,
  buildTotals,
  collectCrawlerMovements,
  collectManualMovements,
  computeAutoHorizon,
  consolidatePurchases,
  findCargosVinculados,
  normalizeHorizon,
  resolveFirstProjectedMonth,
} from './credit-card-projection.builders';

export {
  DEFAULT_PROJECTION_HORIZON,
  MAX_PROJECTION_HORIZON,
} from './credit-card-projection.builders';

/** Horizonte pedido por el cliente. `'auto'` = hasta liquidar el último compromiso. */
export type ProjectionHorizonInput = number | 'auto';

@Injectable()
export class CreditCardProjectionService {
  constructor(
    @InjectRepository(Transaction)
    private readonly transactionsRepository: Repository<Transaction>,
    @InjectRepository(CargoProgramado)
    private readonly cargosRepository: Repository<CargoProgramado>,
    private readonly indicadoresService: IndicadoresService,
    private readonly ciclosFacturacionService: CiclosFacturacionService,
  ) {}

  async getProjectionForUser(
    usuarioId: number,
    horizonMonths: ProjectionHorizonInput,
  ): Promise<CreditCardProjectionResponse> {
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

    const purchases = consolidatePurchases(transactions);

    // El horizonte 'auto' depende de los datos, así que los buckets se arman
    // recién acá y no antes de leer la BD.
    const horizon =
      horizonMonths === 'auto'
        ? computeAutoHorizon(purchases, cargos, currentMonth)
        : normalizeHorizon(horizonMonths);

    const monthKeys = Array.from({ length: horizon }, (_, index) =>
      addMonthsToKey(currentMonth, index),
    );
    const buckets = new Map<string, ProjectionMovement[]>(
      monthKeys.map((month) => [month, []]),
    );

    for (const purchase of purchases) {
      for (const dated of collectCrawlerMovements(purchase, currentMonth)) {
        buckets.get(dated.month)?.push(dated.movement);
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
        monthKeys,
        crawlerKeys,
        vinculados,
      )) {
        buckets.get(dated.month)?.push(dated.movement);
      }
    }

    const [tipoCambio, estimatedRecurringSpend] = await Promise.all([
      this.resolveTipoCambio(),
      this.ciclosFacturacionService.estimateRecurringSpend(usuarioId),
    ]);

    const months = monthKeys.map((month) =>
      buildMonth(month, buckets.get(month) || [], tipoCambio),
    );

    return {
      currentMonth,
      firstProjectedMonth: resolveFirstProjectedMonth(months),
      horizon,
      estimatedRecurringSpend,
      months,
      tipoCambio,
      totals: buildTotals(months),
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
}
