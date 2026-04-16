import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Transaction } from './entities/transaction.entity';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Category } from 'src/categories/entities/category.entity';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import { OperationType } from 'src/common/enums/operation-type.enum';
import { JwtUserPayload } from 'src/security/guards/jwt-auth.guard';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';

type CreditCardScope = 'nacional' | 'internacional';
type CreditCardCurrency = 'CLP' | 'USD';

export interface CreditCardScopeSummary {
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  billedCurrentMonth: number;
  paymentsCurrentMonth: number;
  pendingNoFacturado: number;
  netBilledCurrentMonth: number;
  billingDate: string;
  payUntil: string;
  minimumPayment: number;
}

export interface CreditCardProjectionItem {
  month: string;
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  projectedCharge: number;
}

export interface CreditCardRecentPayment {
  id: number;
  fecha: string;
  descripcion: string;
  montoPago: number;
  currency: CreditCardCurrency;
  scope: CreditCardScope;
  statementType: string;
}

export interface CreditCardOverview {
  currentMonth: string;
  summaries: CreditCardScopeSummary[];
  projections: CreditCardProjectionItem[];
  recentPayments: CreditCardRecentPayment[];
}

interface CreditCardProjectionContext {
  scope: CreditCardScope;
  currency: CreditCardCurrency;
  statementType: string;
  currentMonth: string;
  cargo: number;
  isPayment: boolean;
}

@Injectable()
export class TransactionsService {
  constructor(
    @InjectRepository(Transaction)
    private readonly transactionsRepository: Repository<Transaction>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(DataSource)
    private readonly dataSourcesRepository: Repository<DataSource>,
    @InjectRepository(Category)
    private readonly categoriesRepository: Repository<Category>,
  ) {}

  async create(dto: CreateTransactionDto): Promise<Transaction> {
    if (
      !dto.usuarioId ||
      !dto.fuenteId ||
      !dto.fecha ||
      !dto.nombreComercio ||
      dto.monto === undefined ||
      !dto.tipoOperacion
    ) {
      throw new BadRequestException('Faltan datos obligatorios para la transacción.');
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
        throw new NotFoundException(`Categoría con id ${dto.categoriaId} no existe.`);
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
    return this.transactionsRepository.save(transaction);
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

  async findAllByAuthUser(
    authUser: JwtUserPayload & { id?: number },
  ): Promise<Transaction[]> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.findAllByUser(usuarioId);
  }

  async getMetricsByUser(usuarioId: number): Promise<{
    totalIngresos: number;
    totalGastos: number;
    balance: number;
    cantidadMovimientos: number;
    ticketPromedio: number;
    gastoMensualPromedio: number;
  }> {
    const transactions = await this.findAllByUser(usuarioId);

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
          ? Number(((totalIngresos + totalGastos) / transactions.length).toFixed(2))
          : 0,
      gastoMensualPromedio: Number(gastoMensualPromedio.toFixed(2)),
    };
  }

  async getMetricsByAuthUser(
    authUser: JwtUserPayload & { id?: number },
  ): Promise<{
    totalIngresos: number;
    totalGastos: number;
    balance: number;
    cantidadMovimientos: number;
    ticketPromedio: number;
    gastoMensualPromedio: number;
  }> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.getMetricsByUser(usuarioId);
  }

  async getResumenByUser(usuarioId: number): Promise<{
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
    const transactions = await this.findAllByUser(usuarioId);

    const categoryMap = new Map<string, number>();
    const sourceMap = new Map<string, number>();

    for (const transaction of transactions) {
      const amount = Number(transaction.monto);
      const categoryLabel = transaction.categoria?.nombre || 'Sin categoria';
      const sourceLabel = transaction.fuente?.identificador || 'Fuente desconocida';

      categoryMap.set(categoryLabel, (categoryMap.get(categoryLabel) || 0) + amount);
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
    return this.getResumenByUser(usuarioId);
  }

  async getCreditCardOverviewByAuthUser(
    authUser: JwtUserPayload & { id?: number },
  ): Promise<CreditCardOverview> {
    const usuarioId = await this.resolveUserIdFromAuth(authUser);
    return this.getCreditCardOverviewByUser(usuarioId);
  }

  async getCreditCardOverviewByUser(usuarioId: number): Promise<CreditCardOverview> {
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

    const currentMonth = this.toMonthKeyUtc(new Date());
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
      .sort((a, b) => a.scope.localeCompare(b.scope) || a.currency.localeCompare(b.currency));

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
    const rawData = this.toRawDataRecord(transaction.rawData);
    const scope = this.resolveCreditScope(rawData.scope);
    const statementType =
      typeof rawData.statementType === 'string'
        ? rawData.statementType.toLowerCase()
        : '';

    const cargo = this.resolveCargoAmount(rawData, transaction);
    const payment = this.resolvePaymentAmount(rawData, transaction);
    const isPayment = this.resolveIsPayment(rawData, cargo, payment);
    const currency = this.resolveCreditCurrency(rawData, scope, isPayment);
    const summaryKey = `${scope}|${currency}`;
    const summary = this.ensureSummary(summaryMap, summaryKey, scope, currency);
    const movementMonth = this.resolveMovementMonth(rawData, transaction);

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

    this.addInstallmentProjection(
      projectionMap,
      rawData,
      transaction,
      {
        scope,
        currency,
        statementType,
        currentMonth,
        cargo,
        isPayment,
      },
    );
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
        throw new NotFoundException(`Usuario con id ${dto.usuarioId} no existe.`);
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
    const billingDateText = this.toStringValue(rawData.fechaFacturacion);
    const payUntilText = this.toStringValue(rawData.fechaVencimientoPago);
    const minimumPayment = this.toPositiveNumber(rawData.pagoMinimoResumen);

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

  private resolveMovementMonth(
    rawData: Record<string, unknown>,
    transaction: Transaction,
  ): string {
    const dateSource =
      this.toStringValue(rawData.fechaFacturacion) ||
      this.toStringValue(rawData.fechaCompra) ||
      transaction.fecha.toISOString();

    return this.toMonthKeyUtc(this.parseDateFlex(dateSource));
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
      fecha: transaction.fecha.toISOString(),
      descripcion: transaction.nombreComercio,
      montoPago: Number(payment.toFixed(2)),
      currency,
      scope,
      statementType,
    });
  }

  private toRawDataRecord(
    rawData: Record<string, unknown> | null | undefined,
  ): Record<string, unknown> {
    return rawData || {};
  }

  private toStringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
  }

  private toPositiveNumber(value: unknown): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.abs(value);
    }

    if (typeof value === 'string') {
      const normalized = value
        .replaceAll(/[^0-9,.-]/g, '')
        .replaceAll('.', '')
        .replaceAll(',', '.');
      const parsed = Number(normalized);
      if (Number.isFinite(parsed)) {
        return Math.abs(parsed);
      }
    }

    return 0;
  }

  private parseDateFlex(value: string): Date {
    const trimmed = value.trim();

    return (
      this.parseLatinDateTime(trimmed) ||
      this.parseIsoLikeDate(trimmed) ||
      new Date('1970-01-01T00:00:00.000Z')
    );
  }

  private parseLatinDateTime(value: string): Date | null {
    const latinSplitMatch =
      /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](.+))?$/i.exec(value);
    if (!latinSplitMatch) {
      return null;
    }

    const [, day, month, year, rawTimePart] = latinSplitMatch;
    const { hour, minute, second } = this.parseTimePart(rawTimePart);

    return new Date(
      `${year}-${month}-${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}-03:00`,
    );
  }

  private parseIsoLikeDate(value: string): Date | null {
    const normalizedIsoLike = value
      .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, '$1T$2')
      .replace(/([+-]\d{2})$/, '$1:00');

    const direct = new Date(normalizedIsoLike);
    if (Number.isNaN(direct.getTime())) {
      return null;
    }

    return direct;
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

  private toMonthKeyUtc(date: Date): string {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  private addMonthsUtc(date: Date, offset: number): Date {
    return new Date(
      Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth() + offset,
        1,
      ),
    );
  }

  private resolveCreditScope(scopeValue: unknown): CreditCardScope {
    return scopeValue === 'internacional' ? 'internacional' : 'nacional';
  }

  private resolveCreditCurrency(
    rawData: Record<string, unknown>,
    scope: CreditCardScope,
    isPayment: boolean,
  ): CreditCardCurrency {
    const primary = this.toStringValue(rawData.currency).toUpperCase();
    const byFlow = this.toStringValue(
      isPayment ? rawData.pagoCurrency : rawData.cargoCurrency,
    ).toUpperCase();

    if (primary === 'USD' || byFlow === 'USD') {
      return 'USD';
    }

    if (primary === 'CLP' || byFlow === 'CLP') {
      return 'CLP';
    }

    return scope === 'internacional' ? 'USD' : 'CLP';
  }

  private resolveCargoAmount(
    rawData: Record<string, unknown>,
    transaction: Transaction,
  ): number {
    const cargo = this.toPositiveNumber(rawData.montoCargo ?? rawData.cargo);
    if (cargo > 0) {
      return cargo;
    }

    return transaction.tipoOperacion === OperationType.GASTO
      ? Number(transaction.monto)
      : 0;
  }

  private resolvePaymentAmount(
    rawData: Record<string, unknown>,
    transaction: Transaction,
  ): number {
    const payment = this.toPositiveNumber(rawData.montoPago ?? rawData.pago);
    if (payment > 0) {
      return payment;
    }

    return transaction.tipoOperacion === OperationType.INGRESO
      ? Number(transaction.monto)
      : 0;
  }

  private resolveIsPayment(
    rawData: Record<string, unknown>,
    cargo: number,
    payment: number,
  ): boolean {
    if (rawData.isPayment === true || rawData.movementKind === 'payment') {
      return true;
    }

    const movementType = this.toStringValue(rawData.tipoMovimiento).toLowerCase();
    const description = this.toStringValue(rawData.descripcion).toLowerCase();

    if (movementType.includes('pago')) {
      return true;
    }

    if (payment > 0 && cargo <= 0) {
      return true;
    }

    return description.startsWith('pago ') && payment > 0;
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

  private parseInstallments(
    rawData: Record<string, unknown>,
  ): { current: number; total: number } {
    const current = Number(rawData.cuotaNumero || 0);
    const total = Number(rawData.cuotaTotal || 0);
    if (current > 0 && total > 0) {
      return { current, total };
    }

    const cuotasText = this.toStringValue(rawData.cuotas);
    const match = /^(\d{1,3})\s*\/\s*(\d{1,3})$/.exec(cuotasText);
    if (!match) {
      return { current: 0, total: 0 };
    }

    return {
      current: Number(match[1]),
      total: Number(match[2]),
    };
  }

  private addInstallmentProjection(
    projectionMap: Map<string, CreditCardProjectionItem>,
    rawData: Record<string, unknown>,
    transaction: Transaction,
    context: CreditCardProjectionContext,
  ): void {
    const {
      scope,
      currency,
      statementType,
      currentMonth,
      cargo,
      isPayment,
    } = context;

    if (isPayment || cargo <= 0) {
      return;
    }

    const installments = this.parseInstallments(rawData);
    const remainingInstallments = installments.total - installments.current;
    if (remainingInstallments <= 0) {
      return;
    }

    const valuePerInstallment =
      this.toPositiveNumber(rawData.valorCuota) ||
      (installments.total > 0 ? cargo / installments.total : cargo);

    if (valuePerInstallment <= 0) {
      return;
    }

    const baseDate = this.parseDateFlex(
      this.toStringValue(rawData.fechaFacturacion) ||
        this.toStringValue(rawData.fechaCompra) ||
        transaction.fecha.toISOString(),
    );

    const isNoFacturado = statementType === 'no_facturados';
    const startOffset = isNoFacturado ? 0 : 1;
    const installmentsToProject = isNoFacturado
      ? remainingInstallments + 1
      : remainingInstallments;

    for (let offset = startOffset; offset < startOffset + installmentsToProject; offset += 1) {
      const targetMonth = this.toMonthKeyUtc(this.addMonthsUtc(baseDate, offset));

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
