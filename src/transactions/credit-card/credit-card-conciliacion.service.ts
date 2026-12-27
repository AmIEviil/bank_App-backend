import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CargoProgramado,
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from 'src/cargos-programados/entities/cargo-programado.entity';
import { CiclosFacturacionService } from 'src/ciclos-facturacion/ciclos-facturacion.service';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { Transaction } from '../entities/transaction.entity';
import {
  cargoToItem,
  ItemConciliable,
  vincular,
} from './credit-card-conciliacion';
import { collectManualMovements } from './credit-card-projection.builders';
import {
  addMonthsToKey,
  isMonthKey,
  parseInstallments,
  resolveCargoAmount,
  resolveCreditCurrency,
  resolveCreditScope,
  resolveIsPayment,
  resolveMovementMonth,
  resolvePaymentAmount,
  toPositiveNumber,
  toRawDataRecord,
  toStringValue,
} from './credit-card.utils';

export interface CobroConciliacion {
  id: number;
  descripcion: string;
  monto: number;
  cuotaLabel: string;
}

export interface ConciliacionTarjeta {
  mes: string;
  /** Monto facturado y de dónde sale. null = aún no hay datos del banco. */
  facturado: { monto: number; origen: 'pdf' | 'transacciones' } | null;
  totalRegistrado: number;
  /** facturado - registrado, sin contar reembolsos de terceros. */
  diferencia: number | null;
  conciliados: Array<{
    registro: CobroConciliacion;
    banco: CobroConciliacion[];
  }>;
  soloBanco: CobroConciliacion[];
  soloRegistro: CobroConciliacion[];
}

@Injectable()
export class CreditCardConciliacionService {
  constructor(
    @InjectRepository(Transaction)
    private readonly transactionsRepository: Repository<Transaction>,
    @InjectRepository(CargoProgramado)
    private readonly cargosRepository: Repository<CargoProgramado>,
    private readonly ciclosFacturacionService: CiclosFacturacionService,
  ) {}

  async getConciliacion(
    usuarioId: number,
    mes: string | undefined,
  ): Promise<ConciliacionTarjeta> {
    if (!isMonthKey(mes)) {
      throw new BadRequestException('mes debe tener formato YYYY-MM.');
    }

    const [transactions, cargos, facturado] = await Promise.all([
      this.transactionsRepository.find({
        where: {
          usuario: { id: usuarioId },
          fuente: { tipo: DataSourceType.BANCO_CHILE_TC },
        },
        order: { fecha: 'ASC', id: 'ASC' },
      }),
      this.cargosRepository.find({
        where: {
          usuario: { id: usuarioId },
          activo: true,
          moneda: CargoProgramadoMoneda.CLP,
        },
        order: { id: 'ASC' },
      }),
      this.ciclosFacturacionService.getMontoFacturado(usuarioId, mes),
    ]);

    const banco = transactions.flatMap((t) => this.toCobro(t, mes) ?? []);
    const registros = cargos
      // Un AJUSTE es plata que devuelve un tercero: el banco nunca lo cobra.
      .filter((cargo) => cargo.tipo !== CargoProgramadoTipo.AJUSTE)
      .flatMap((cargo) => this.toRegistro(cargo, mes) ?? []);

    const vinculos = vincular(
      registros.map((r) => r.item),
      banco.map((b) => b.item),
    );
    const usados = new Set([...vinculos.values()].flat());
    const cobroPorId = new Map(banco.map((b) => [b.cobro.id, b.cobro]));
    const totalRegistrado = registros.reduce((t, r) => t + r.cobro.monto, 0);

    return {
      mes,
      facturado,
      totalRegistrado,
      diferencia: facturado ? facturado.monto - totalRegistrado : null,
      conciliados: registros
        .filter((r) => vinculos.has(r.cobro.id))
        .map((r) => ({
          registro: r.cobro,
          banco: vinculos.get(r.cobro.id)!.map((id) => cobroPorId.get(id)!),
        })),
      soloBanco: banco
        .filter((b) => !usados.has(b.cobro.id))
        .map((b) => b.cobro),
      soloRegistro: registros
        .filter((r) => !vinculos.has(r.cobro.id))
        .map((r) => r.cobro),
    };
  }

  private toCobro(
    transaction: Transaction,
    mes: string,
  ): { item: ItemConciliable; cobro: CobroConciliacion } | null {
    const rawData = toRawDataRecord(transaction.rawData);
    const scope = resolveCreditScope(rawData.scope);
    const cargo = resolveCargoAmount(rawData, transaction);
    const pago = resolvePaymentAmount(rawData, transaction);

    if (
      toStringValue(rawData.statementType).toLowerCase() !== 'facturados' ||
      resolveMovementMonth(rawData, transaction) !== mes ||
      resolveCreditCurrency(rawData, scope, false) !== 'CLP' ||
      resolveIsPayment(rawData, cargo, pago) ||
      cargo <= 0
    ) {
      return null;
    }

    const cuotas = parseInstallments(rawData);
    // 00/NN en un estado facturado es período de gracia: este mes no se cobra.
    if (cuotas.total > 1 && cuotas.current === 0) return null;

    const cuotaTotal = Math.max(cuotas.total, 1);
    const cuotaActual = Math.max(cuotas.current, 1);
    const monto = toPositiveNumber(rawData.valorCuota) || cargo;
    return {
      item: {
        id: transaction.id,
        descripcion: transaction.nombreComercio,
        monto,
        cuotaTotal,
        inicio: addMonthsToKey(mes, 1 - cuotaActual),
      },
      cobro: {
        id: transaction.id,
        descripcion: transaction.nombreComercio,
        monto,
        cuotaLabel: `${cuotaActual}/${cuotaTotal}`,
      },
    };
  }

  private toRegistro(
    cargo: CargoProgramado,
    mes: string,
  ): { item: ItemConciliable; cobro: CobroConciliacion } | null {
    const [delMes] = collectManualMovements(cargo, [mes], new Set());
    if (!delMes) return null;

    const { amount, cuotaLabel } = delMes.movement;
    return {
      // Un recurrente llega al banco como una compra suelta de cada mes.
      item:
        cargo.tipo === CargoProgramadoTipo.RECURRENTE
          ? {
              id: cargo.id,
              descripcion: cargo.nombre,
              monto: amount,
              cuotaTotal: 1,
              inicio: mes,
            }
          : cargoToItem(cargo),
      cobro: {
        id: cargo.id,
        descripcion: cargo.nombre,
        monto: amount,
        cuotaLabel,
      },
    };
  }
}
