import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull, Not } from 'typeorm';
import { Transaction } from './entities/transaction.entity';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Category } from 'src/categories/entities/category.entity';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import { OperationType } from 'src/common/enums/operation-type.enum';
import { JwtUserPayload } from 'src/security/guards/jwt-auth.guard';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';

import {
  CreditCardProjectionService,
  DEFAULT_PROJECTION_HORIZON,
} from './credit-card/credit-card-projection.service';
import type { ProjectionHorizonInput } from './credit-card/credit-card-projection.service';
import { CiclosFacturacionService } from 'src/ciclos-facturacion/ciclos-facturacion.service';
import type { CicloAccuracyResponse } from 'src/ciclos-facturacion/ciclos-facturacion.service';
import type {
  CreditCardCurrency,
  CreditCardOverview,
  CreditCardProjectionContext,
  CreditCardProjectionResponse,
  CreditCardProjectionItem,
  CreditCardRecentPayment,
  CreditCardScope,
  CreditCardScopeSummary,
} from './credit-card/credit-card.types';
import {
  addMonthsToKey,
  parseDateFlex,
  parseInstallments,
  resolveCargoAmount,
  resolveCreditCurrency,
  resolveCreditScope,
  resolveIsPayment,
  resolveMovementMonth,
  resolvePaymentAmount,
  toMonthKeyUtc,
  toPositiveNumber,
  toRawDataRecord,
  toStringValue,
} from './credit-card/credit-card.utils';

export type {
  CreditCardCurrency,
  CreditCardOverview,
  CreditCardProjectionResponse,
  CreditCardProjectionItem,
  CreditCardRecentPayment,
  CreditCardScope,
  CreditCardScopeSummary,
};

import { AiService } from '../ai/ai.service';

@Injectable()
export class TransactionsService {
  private readonly logger = new Logger(TransactionsService.name);

  constructor(
    @InjectRepository(Transaction)
    private readonly transactionsRepository: Repository<Transaction>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(DataSource)
    private readonly dataSourcesRepository: Repository<DataSource>,
    @InjectRepository(Category)
    private readonly categoriesRepository: Repository<Category>,
    private readonly aiService: AiService,
    private readonly projectionService: CreditCardProjectionService,
    private readonly ciclosFacturacionService: CiclosFacturacionService,
  ) {}

  async getCreditCardProjectionByAuthUser(
    authUser: JwtUserPayload & { id?: number },
    months?: ProjectionHorizonInput,
  ): Promise<CreditCardProjectionResponse> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.projectionService.getProjectionForUser(
      usuarioId,
      months ?? DEFAULT_PROJECTION_HORIZON,
    );
  }

  async getCreditCardProjectionAccuracyByAuthUser(
    authUser: JwtUserPayload & { id?: number },
  ): Promise<CicloAccuracyResponse> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.ciclosFacturacionService.getAccuracyForUser(usuarioId);
  }

  async categorizeWithAi(id: number): Promise<Transaction> {
    const transaction = await this.findOne(id);
    const categories = await this.categoriesRepository.find();
    const categoryNames = categories.map((c) => c.nombre);

    const result = await this.aiService.categorizarMovimiento(
      transaction.nombreComercio,
      categoryNames,
    );

    this.logger.debug(
      `Resultado de categorización AI para transacción ${id}: ${JSON.stringify(result)}`,
    );

    if (result.nombre && result.nombre !== 'Sin Categorizar') {
      let category = categories.find((c) => c.nombre === result.nombre);

      if (!category) {
        this.logger.debug(`Creando nueva categoría: ${result.nombre}`);
        category = await this.categoriesRepository.save({
          nombre: result.nombre,
          colorHex: result.colorHex,
          palabrasClave: result.palabrasClave,
        });
      } else if (
        result.palabrasClave.length > 0 &&
        (!category.palabrasClave || category.palabrasClave.length === 0)
      ) {
        this.logger.debug(
          `Actualizando palabras clave para categoría existente: ${category.nombre}`,
        );
        category.palabrasClave = result.palabrasClave;
        category = await this.categoriesRepository.save(category);
      }

      transaction.categoria = category;
      return this.transactionsRepository.save(transaction);
    }

    return transaction;
  }

  async bulkCategorizeWithAi(): Promise<{ processed: number; errors: number }> {
    const transactions = await this.transactionsRepository.find({
      where: { categoria: IsNull() },
      select: { id: true, nombreComercio: true },
    });

    if (transactions.length === 0) {
      return { processed: 0, errors: 0 };
    }

    const categories = await this.categoriesRepository.find();
    const categoryNames = categories.map((c) => c.nombre);

    const movementsToProcess = transactions.map((t) => ({
      id: t.id,
      descripcion: t.nombreComercio,
    }));

    this.logger.log(
      `Iniciando categorización masiva optimizada para ${transactions.length} transacciones.`,
    );

    const batchResults = await this.aiService.categorizarLoteMovimientos(
      movementsToProcess,
      categoryNames,
    );

    let processed = 0;
    let errors = 0;

    const categoriesMap = new Map<string, Category>();
    categories.forEach((c) => categoriesMap.set(c.nombre, c));

    for (const result of batchResults) {
      try {
        const transaction = transactions.find((t) => t.id === result.id);
        if (!transaction) continue;

        let category = categoriesMap.get(result.nombre);

        if (!category) {
          this.logger.debug(
            `Creando nueva categoría desde lote: ${result.nombre}`,
          );
          category = await this.categoriesRepository.save({
            nombre: result.nombre,
            colorHex: result.colorHex,
            palabrasClave: result.palabrasClave,
          });
          categoriesMap.set(category.nombre, category);
        }

        await this.transactionsRepository.update(transaction.id, {
          categoria: { id: category.id } as any,
        });
        processed++;
      } catch (error) {
        this.logger.error(
          `Error procesando resultado de lote para ID ${result.id}:`,
          error,
        );
        errors++;
      }
    }

    const missingCount = transactions.length - batchResults.length;
    if (missingCount > 0) {
      errors += missingCount;
      this.logger.warn(
        `${missingCount} transacciones no fueron devueltas por la IA.`,
      );
    }

    return { processed, errors };
  }

  async create(dto: CreateTransactionDto): Promise<Transaction> {
    if (
      !dto.usuarioId ||
      !dto.fuenteId ||
      !dto.fecha ||
      !dto.nombreComercio ||
      dto.monto === undefined ||
      !dto.tipoOperacion
    ) {
      throw new BadRequestException(
        'Faltan datos obligatorios para la transacción.',
      );
    }

    const [usuario, fuente] = await Promise.all([
      this.usersRepository.findOne({ where: { id: dto.usuarioId } }),
      this.dataSourcesRepository.findOne({ where: { id: dto.fuenteId } }),
    ]);

    if (!usuario) {
      throw new NotFoundException(`Usuario con id ${dto.usuarioId} no existe.`);
    }

    if (!fuente) {
      throw new NotFoundException(`Fuente con id ${dto.fuenteId} no existe.`);
    }

    let categoria: Category | null = null;
    if (dto.categoriaId) {
      categoria = await this.categoriesRepository.findOne({
        where: { id: dto.categoriaId },
      });

      if (!categoria) {
        throw new NotFoundException(
          `Categoría con id ${dto.categoriaId} no existe.`,
        );
      }
    }

    const transaction = this.transactionsRepository.create({
      usuario,
      fuente,
      categoria,
      fecha: new Date(dto.fecha),
      nombreComercio: dto.nombreComercio,
      monto: Number(dto.monto).toFixed(2),
      tipoOperacion: dto.tipoOperacion,
      rawData: dto.rawData,
    });

    const savedTransaction =
      await this.transactionsRepository.save(transaction);

    // Si no tiene categoría, intentar categorizar con IA automáticamente
    if (!categoria) {
      try {
        return await this.categorizeWithAi(savedTransaction.id);
      } catch (error) {
        this.logger.error(
          `Error en categorización automática IA para transacción ${savedTransaction.id}:`,
          error,
        );
      }
    }

    return savedTransaction;
  }

  findAll(): Promise<Transaction[]> {
    return this.transactionsRepository.find({
      relations: {
        usuario: true,
        fuente: true,
        categoria: true,
      },
      order: { fecha: 'DESC', id: 'DESC' },
    });
  }

  findUncategorized(): Promise<Transaction[]> {
    return this.transactionsRepository.find({
      where: {
        categoria: IsNull(),
      },
      relations: {
        usuario: true,
        fuente: true,
        categoria: true,
      },
      order: { fecha: 'DESC', id: 'DESC' },
    });
  }

  findAllByUser(usuarioId: number): Promise<Transaction[]> {
    return this.transactionsRepository.find({
      where: {
        usuario: { id: usuarioId },
      },
      relations: {
        usuario: true,
        fuente: true,
        categoria: true,
      },
      order: { fecha: 'DESC', id: 'DESC' },
    });
  }

  private findAllByUserExcludingTC(
    usuarioId: number,
    month?: string,
  ): Promise<Transaction[]> {
    const query = this.transactionsRepository
      .createQueryBuilder('transaction')
      .leftJoinAndSelect('transaction.fuente', 'fuente')
      .leftJoinAndSelect('transaction.categoria', 'categoria')
      .where('transaction.usuario_id = :usuarioId', { usuarioId })
      .andWhere('fuente.tipo != :tcType', {
        tcType: DataSourceType.BANCO_CHILE_TC,
      })
      .orderBy('transaction.fecha', 'DESC')
      .addOrderBy('transaction.id', 'DESC');

    if (month) {
      // month format: YYYY-MM
      const [year, m] = month.split('-').map(Number);
      const startDate = new Date(Date.UTC(year, m - 1, 1));
      const endDate = new Date(Date.UTC(year, m, 1));

      query.andWhere('transaction.fecha >= :startDate', { startDate });
      query.andWhere('transaction.fecha < :endDate', { endDate });
    }

    return query.getMany();
  }

  async findAllByAuthUser(
    authUser: JwtUserPayload & { id?: number },
  ): Promise<Transaction[]> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.findAllByUser(usuarioId);
  }

  async getMetricsByUser(
    usuarioId: number,
    month?: string,
  ): Promise<{
    totalIngresos: number;
    totalGastos: number;
    balance: number;
    cantidadMovimientos: number;
    ticketPromedio: number;
    gastoMensualPromedio: number;
  }> {
    const transactions = await this.findAllByUserExcludingTC(usuarioId, month);

    let totalIngresos = 0;
    let totalGastos = 0;

    for (const transaction of transactions) {
      const amount = Number(transaction.monto);
      if (transaction.tipoOperacion === OperationType.INGRESO) {
        totalIngresos += amount;
      } else {
        totalGastos += amount;
      }
    }

    const monthlySpending = new Map<string, number>();
    for (const transaction of transactions) {
      if (transaction.tipoOperacion !== OperationType.GASTO) {
        continue;
      }

      const monthKey = `${transaction.fecha.getUTCFullYear()}-${String(
        transaction.fecha.getUTCMonth() + 1,
      ).padStart(2, '0')}`;
      const current = monthlySpending.get(monthKey) || 0;
      monthlySpending.set(monthKey, current + Number(transaction.monto));
    }

    const gastoMensualPromedio =
      monthlySpending.size > 0
        ? Array.from(monthlySpending.values()).reduce(
            (acc, value) => acc + value,
            0,
          ) / monthlySpending.size
        : 0;

    return {
      totalIngresos: Number(totalIngresos.toFixed(2)),
      totalGastos: Number(totalGastos.toFixed(2)),
      balance: Number((totalIngresos - totalGastos).toFixed(2)),
      cantidadMovimientos: transactions.length,
      ticketPromedio:
        transactions.length > 0
          ? Number(
              ((totalIngresos + totalGastos) / transactions.length).toFixed(2),
            )
          : 0,
      gastoMensualPromedio: Number(gastoMensualPromedio.toFixed(2)),
    };
  }

  async getMetricsByAuthUser(
    authUser: JwtUserPayload & { id?: number },
    month?: string,
  ): Promise<{
    totalIngresos: number;
    totalGastos: number;
    balance: number;
    cantidadMovimientos: number;
    ticketPromedio: number;
    gastoMensualPromedio: number;
  }> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.getMetricsByUser(usuarioId, month);
  }

  async getResumenByUser(
    usuarioId: number,
    month?: string,
  ): Promise<{
    byCategory: Array<{ label: string; amount: number }>;
    bySource: Array<{ label: string; amount: number }>;
    recent: Array<{
      id: number;
      fecha: string;
      nombreComercio: string;
      tipoOperacion: OperationType;
      monto: number;
      categoria: string;
      fuente: string;
    }>;
  }> {
    const transactions = await this.findAllByUserExcludingTC(usuarioId, month);

    const categoryMap = new Map<string, number>();
    const sourceMap = new Map<string, number>();

    for (const transaction of transactions) {
      const amount = Number(transaction.monto);
      const categoryLabel = transaction.categoria?.nombre || 'Sin categoria';
      const sourceLabel =
        transaction.fuente?.identificador || 'Fuente desconocida';

      categoryMap.set(
        categoryLabel,
        (categoryMap.get(categoryLabel) || 0) + amount,
      );
      sourceMap.set(sourceLabel, (sourceMap.get(sourceLabel) || 0) + amount);
    }

    const byCategory = Array.from(categoryMap.entries())
      .map(([label, amount]) => ({ label, amount: Number(amount.toFixed(2)) }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 8);

    const bySource = Array.from(sourceMap.entries())
      .map(([label, amount]) => ({ label, amount: Number(amount.toFixed(2)) }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 8);

    const recent = transactions.slice(0, 10).map((transaction) => ({
      id: transaction.id,
      fecha: transaction.fecha.toISOString(),
      nombreComercio: transaction.nombreComercio,
      tipoOperacion: transaction.tipoOperacion,
      monto: Number(transaction.monto),
      categoria: transaction.categoria?.nombre || 'Sin categoria',
      fuente: transaction.fuente?.identificador || 'Fuente desconocida',
    }));

    return {
      byCategory,
      bySource,
      recent,
    };
  }

  async getResumenByAuthUser(
    authUser: JwtUserPayload & { id?: number },
    month?: string,
  ): Promise<{
    byCategory: Array<{ label: string; amount: number }>;
    bySource: Array<{ label: string; amount: number }>;
    recent: Array<{
      id: number;
      fecha: string;
      nombreComercio: string;
      tipoOperacion: OperationType;
      monto: number;
      categoria: string;
      fuente: string;
    }>;
  }> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.getResumenByUser(usuarioId, month);
  }

  async getCreditCardOverviewByAuthUser(
    authUser: JwtUserPayload & { id?: number },
  ): Promise<CreditCardOverview> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.getCreditCardOverviewByUser(usuarioId);
  }

  async getCreditCardOverviewByUser(
    usuarioId: number,
  ): Promise<CreditCardOverview> {
    const transactions = await this.transactionsRepository.find({
      where: {
        usuario: { id: usuarioId },
        fuente: { tipo: DataSourceType.BANCO_CHILE_TC },
      },
      relations: {
        fuente: true,
      },
      order: {
        fecha: 'DESC',
        id: 'DESC',
      },
    });

    const currentMonth = toMonthKeyUtc(new Date());
    const summaryMap = new Map<string, CreditCardScopeSummary>();
    const projectionMap = new Map<string, CreditCardProjectionItem>();
    const recentPayments: CreditCardRecentPayment[] = [];

    for (const transaction of transactions) {
      this.processCreditCardTransaction(
        transaction,
        currentMonth,
        summaryMap,
        projectionMap,
        recentPayments,
      );
    }

    const summaries = Array.from(summaryMap.values())
      .map((item) => ({
        ...item,
        billedCurrentMonth: Number(item.billedCurrentMonth.toFixed(2)),
        paymentsCurrentMonth: Number(item.paymentsCurrentMonth.toFixed(2)),
        pendingNoFacturado: Number(item.pendingNoFacturado.toFixed(2)),
        netBilledCurrentMonth: Number(
          (item.billedCurrentMonth - item.paymentsCurrentMonth).toFixed(2),
        ),
        minimumPayment: Number(item.minimumPayment.toFixed(2)),
      }))
      .sort(
        (a, b) =>
          a.scope.localeCompare(b.scope) ||
          a.currency.localeCompare(b.currency),
      );

    const projections = Array.from(projectionMap.values())
      .map((item) => ({
        ...item,
        projectedCharge: Number(item.projectedCharge.toFixed(2)),
      }))
      .sort((a, b) => a.month.localeCompare(b.month));

    return {
      currentMonth,
      summaries,
      projections,
      recentPayments: recentPayments.slice(0, 20),
    };
  }

  private processCreditCardTransaction(
    transaction: Transaction,
    currentMonth: string,
    summaryMap: Map<string, CreditCardScopeSummary>,
    projectionMap: Map<string, CreditCardProjectionItem>,
    recentPayments: CreditCardRecentPayment[],
  ): void {
    const rawData = toRawDataRecord(transaction.rawData);
    const scope = resolveCreditScope(rawData.scope);
    const statementType =
      typeof rawData.statementType === 'string'
        ? rawData.statementType.toLowerCase()
        : '';

    const cargo = resolveCargoAmount(rawData, transaction);
    const payment = resolvePaymentAmount(rawData, transaction);
    const isPayment = resolveIsPayment(rawData, cargo, payment);
    const currency = resolveCreditCurrency(rawData, scope, isPayment);
    const summaryKey = `${scope}|${currency}`;
    const summary = this.ensureSummary(summaryMap, summaryKey, scope, currency);
    const movementMonth = resolveMovementMonth(rawData, transaction);

    this.updateSummaryMetadata(summary, rawData);
    this.updateSummaryAmounts(
      summary,
      statementType,
      movementMonth,
      currentMonth,
      isPayment,
      cargo,
      payment,
    );
    this.addRecentPayment(
      recentPayments,
      transaction,
      scope,
      currency,
      statementType,
      payment,
      isPayment,
    );

    this.addInstallmentProjection(projectionMap, rawData, transaction, {
      scope,
      currency,
      statementType,
      currentMonth,
      cargo,
      isPayment,
    });
  }

  async findOne(id: number): Promise<Transaction> {
    const transaction = await this.transactionsRepository.findOne({
      where: { id },
      relations: {
        usuario: true,
        fuente: true,
        categoria: true,
      },
    });

    if (!transaction) {
      throw new NotFoundException(`Transacción con id ${id} no existe.`);
    }

    return transaction;
  }

  async update(id: number, dto: UpdateTransactionDto): Promise<Transaction> {
    const transaction = await this.findOne(id);

    await this.updateTransactionRelations(transaction, dto);
    this.updateTransactionFields(transaction, dto);

    return this.transactionsRepository.save(transaction);
  }

  private async updateTransactionRelations(
    transaction: Transaction,
    dto: UpdateTransactionDto,
  ): Promise<void> {
    if (dto.usuarioId) {
      const user = await this.usersRepository.findOne({
        where: { id: dto.usuarioId },
      });
      if (!user) {
        throw new NotFoundException(
          `Usuario con id ${dto.usuarioId} no existe.`,
        );
      }
      transaction.usuario = user;
    }

    if (dto.fuenteId) {
      const source = await this.dataSourcesRepository.findOne({
        where: { id: dto.fuenteId },
      });
      if (!source) {
        throw new NotFoundException(`Fuente con id ${dto.fuenteId} no existe.`);
      }
      transaction.fuente = source;
    }

    if (dto.categoriaId !== undefined) {
      if (dto.categoriaId === null) {
        transaction.categoria = null;
      } else {
        const category = await this.categoriesRepository.findOne({
          where: { id: dto.categoriaId },
        });

        if (!category) {
          throw new NotFoundException(
            `Categoría con id ${dto.categoriaId} no existe.`,
          );
        }

        transaction.categoria = category;
      }
    }
  }

  private updateTransactionFields(
    transaction: Transaction,
    dto: UpdateTransactionDto,
  ): void {
    if (dto.fecha) {
      transaction.fecha = new Date(dto.fecha);
    }

    if (dto.nombreComercio) {
      transaction.nombreComercio = dto.nombreComercio;
    }

    if (dto.monto !== undefined) {
      transaction.monto = Number(dto.monto).toFixed(2);
    }

    if (dto.tipoOperacion) {
      transaction.tipoOperacion = dto.tipoOperacion;
    }

    if (dto.rawData !== undefined) {
      transaction.rawData = dto.rawData;
    }

    if (dto.comentarios !== undefined) {
      transaction.comentarios = dto.comentarios;
    }
  }

  async remove(id: number): Promise<{ deleted: boolean }> {
    const transaction = await this.findOne(id);
    await this.transactionsRepository.remove(transaction);
    return { deleted: true };
  }

  private updateSummaryMetadata(
    summary: CreditCardScopeSummary,
    rawData: Record<string, unknown>,
  ): void {
    const billingDateText = toStringValue(rawData.fechaFacturacion);
    const payUntilText = toStringValue(rawData.fechaVencimientoPago);
    const minimumPayment = toPositiveNumber(rawData.pagoMinimoResumen);

    if (billingDateText && !summary.billingDate) {
      summary.billingDate = billingDateText;
    }

    if (payUntilText && !summary.payUntil) {
      summary.payUntil = payUntilText;
    }

    if (minimumPayment > 0 && summary.minimumPayment === 0) {
      summary.minimumPayment = minimumPayment;
    }
  }

  private updateSummaryAmounts(
    summary: CreditCardScopeSummary,
    statementType: string,
    movementMonth: string,
    currentMonth: string,
    isPayment: boolean,
    cargo: number,
    payment: number,
  ): void {
    if (statementType === 'facturados' && movementMonth === currentMonth) {
      summary.billedCurrentMonth += cargo;
      summary.paymentsCurrentMonth += payment;
    }

    if (statementType === 'no_facturados' && !isPayment) {
      summary.pendingNoFacturado += cargo;
    }

    if (isPayment && movementMonth === currentMonth) {
      summary.paymentsCurrentMonth += payment;
    }
  }

  private addRecentPayment(
    recentPayments: CreditCardRecentPayment[],
    transaction: Transaction,
    scope: CreditCardScope,
    currency: CreditCardCurrency,
    statementType: string,
    payment: number,
    isPayment: boolean,
  ): void {
    if (!isPayment || payment <= 0) {
      return;
    }

    recentPayments.push({
      id: transaction.id,
      // `fecha` se guarda con offset fijo -03:00: en invierno (-04:00) cae a las
      // 23:00 del día anterior. El día que publicó el banco no tiene ese problema.
      fecha:
        toStringValue(toRawDataRecord(transaction.rawData).fechaCompra) ||
        transaction.fecha.toISOString(),
      descripcion: transaction.nombreComercio,
      montoPago: Number(payment.toFixed(2)),
      currency,
      scope,
      statementType,
    });
  }

  private ensureSummary(
    summaryMap: Map<string, CreditCardScopeSummary>,
    summaryKey: string,
    scope: CreditCardScope,
    currency: CreditCardCurrency,
  ): CreditCardScopeSummary {
    const existing = summaryMap.get(summaryKey);
    if (existing) {
      return existing;
    }

    const created: CreditCardScopeSummary = {
      scope,
      currency,
      billedCurrentMonth: 0,
      paymentsCurrentMonth: 0,
      pendingNoFacturado: 0,
      netBilledCurrentMonth: 0,
      billingDate: '',
      payUntil: '',
      minimumPayment: 0,
    };

    summaryMap.set(summaryKey, created);
    return created;
  }

  private addInstallmentProjection(
    projectionMap: Map<string, CreditCardProjectionItem>,
    rawData: Record<string, unknown>,
    transaction: Transaction,
    context: CreditCardProjectionContext,
  ): void {
    const { scope, currency, statementType, currentMonth, cargo, isPayment } =
      context;

    if (isPayment || cargo <= 0) {
      return;
    }

    const installments = parseInstallments(rawData);
    const remainingInstallments = installments.total - installments.current;
    if (remainingInstallments <= 0) {
      return;
    }

    const valuePerInstallment =
      toPositiveNumber(rawData.valorCuota) ||
      (installments.total > 0 ? cargo / installments.total : cargo);

    if (valuePerInstallment <= 0) {
      return;
    }

    const baseDate = parseDateFlex(
      toStringValue(rawData.fechaFacturacion) ||
        toStringValue(rawData.fechaCompra) ||
        transaction.fecha.toISOString(),
    );

    const isNoFacturado = statementType === 'no_facturados';

    // `no_facturados` = compra posterior al corte: su primera cuota entra en el
    // PRÓXIMO ciclo, no en el mes del corte. Anclar en `baseDate` con un
    // `remainingInstallments + 1` cobraba una cuota extra en el mes actual.
    // Misma regla que `collectCrawlerMovements` en
    // credit-card-projection.builders.ts.
    const anchorMonth = isNoFacturado
      ? addMonthsToKey(currentMonth, 1)
      : toMonthKeyUtc(baseDate);
    const startOffset = isNoFacturado ? 0 : 1;

    for (let index = 0; index < remainingInstallments; index += 1) {
      const targetMonth = addMonthsToKey(anchorMonth, startOffset + index);

      // Keep only current/future projection buckets.
      if (targetMonth < currentMonth) {
        continue;
      }

      const key = `${targetMonth}|${scope}|${currency}`;
      const existing = projectionMap.get(key);

      if (existing) {
        existing.projectedCharge += valuePerInstallment;
        continue;
      }

      projectionMap.set(key, {
        month: targetMonth,
        scope,
        currency,
        projectedCharge: valuePerInstallment,
      });
    }
  }

  private async resolveUserIdFromAuth(
    authUser: JwtUserPayload & { id?: number },
  ): Promise<number> {
    if (typeof authUser.sub === 'number') {
      const bySub = await this.usersRepository.findOne({
        where: { id: authUser.sub },
      });
      if (bySub) {
        return bySub.id;
      }
    }

    if (typeof authUser.id === 'number') {
      const byId = await this.usersRepository.findOne({
        where: { id: authUser.id },
      });
      if (byId) {
        return byId.id;
      }
    }

    if (authUser.email) {
      const byEmail = await this.usersRepository.findOne({
        where: { email: authUser.email.toLowerCase().trim() },
      });
      if (byEmail) {
        return byEmail.id;
      }
    }

    throw new NotFoundException(
      'No fue posible resolver el usuario autenticado para consultar transacciones.',
    );
  }
}
