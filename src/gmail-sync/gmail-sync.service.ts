import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OAuth2Client } from 'google-auth-library';
import { google, gmail_v1 } from 'googleapis';
import { createHash } from 'node:crypto';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Category } from 'src/categories/entities/category.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { OperationType } from 'src/common/enums/operation-type.enum';
import { DataSourcesService } from 'src/data-sources/data-sources.service';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';

type ParserId =
  | 'credit-card-purchase'
  | 'account-charge'
  | 'transfer-sent-mercadolibre'
  | 'credit-line-payment'
  | 'third-party-transfer'
  | 'incoming-transfer';

interface ParsedMovement {
  parserId: ParserId;
  amount: number;
  merchant: string;
  date: Date;
  operationType: OperationType;
  metadata?: Record<string, unknown>;
}

interface SyncStats {
  scanned: number;
  stored: number;
  duplicated: number;
  skipped: number;
}

@Injectable()
export class GmailSyncService {
  private readonly logger = new Logger(GmailSyncService.name);
  private syncRunning = false;

  constructor(
    private readonly dataSourcesService: DataSourcesService,
    @InjectRepository(Transaction)
    private readonly transactionRepository: Repository<Transaction>,
    @InjectRepository(Category)
    private readonly categoryRepository: Repository<Category>,
    private readonly notificaciones: NotificacionesGateway,
  ) {}

  async setupGmailSourceAsync(sourceId: number): Promise<void> {
    // Ejecutamos en background
    setImmediate(async () => {
      try {
        const dataSource = await this.dataSourcesService.findOne(sourceId);
        const refreshToken = this.extractRefreshToken(dataSource.oauthToken);
        if (!refreshToken) return;

        this.logger.log(
          `Iniciando setup inicial para DataSource Gmail ${sourceId}`,
        );

        // 1. Intentar configurar Watch
        if (
          (process.env.GMAIL_PUSH_ENABLED || 'false').toLowerCase() === 'true'
        ) {
          try {
            await this.watchGmailSource(dataSource);
          } catch (err) {
            this.logger.error(
              `Error configurando watch inicial para DataSource ${sourceId}`,
              err,
            );
          }
        }

        // 2. Sincronización Inicial
        const categories = await this.categoryRepository.find();
        const stats = await this.syncGmailSource(
          dataSource.id,
          refreshToken,
          categories,
        );

        // 3. Notificar via WebSocket
        this.notificaciones.notificarGmailSyncTerminado(
          dataSource.usuario.id,
          stats,
        );

        this.logger.log(
          `Setup inicial finalizado para DataSource ${sourceId}. Stats: ${JSON.stringify(stats)}`,
        );
      } catch (err) {
        this.logger.error(
          `Error crítico en setup inicial de Gmail para DataSource ${sourceId}`,
          err,
        );
      }
    });
  }

  async watchGmailSource(dataSource: DataSource): Promise<void> {
    const topic = process.env.GMAIL_PUBSUB_TOPIC;
    if (!topic) {
      this.logger.warn(
        'GMAIL_PUBSUB_TOPIC no configurado. Push notifications desactivadas.',
      );
      return;
    }

    const refreshToken = this.extractRefreshToken(dataSource.oauthToken);
    if (!refreshToken) return;

    const gmailClient = this.createGmailClient(refreshToken);
    const response = await gmailClient.users.watch({
      userId: 'me',
      requestBody: { topicName: topic, labelIds: ['INBOX'] },
    });

    if (response.data.historyId) {
      await this.dataSourcesService.updateGmailHistoryId(
        dataSource.id,
        response.data.historyId,
      );
      this.logger.log(
        `Watch activo para DataSource ${dataSource.id}, historyId inicial: ${response.data.historyId}`,
      );
    }
  }

  // Gmail watch expira a los 7 días — se renueva cada 6 días.
  @Cron('0 0 */6 * *')
  async renewAllWatches(): Promise<void> {
    if ((process.env.GMAIL_PUSH_ENABLED || 'false').toLowerCase() !== 'true')
      return;

    const sources =
      await this.dataSourcesService.findActiveGmailSourcesWithToken();
    for (const source of sources) {
      try {
        await this.watchGmailSource(source);
      } catch (err) {
        this.logger.error(
          `Error renovando watch para DataSource ${source.id}`,
          err,
        );
      }
    }
  }

  private async processHistoryMessage(
    dataSource: DataSource,
    messageId: string,
    gmailClient: gmail_v1.Gmail,
    categories: Category[],
  ): Promise<boolean> {
    const alreadySaved = await this.existsByGmailMessageId(
      dataSource.id,
      messageId,
    );
    if (alreadySaved) return false;

    const detail = await gmailClient.users.messages.get({
      userId: 'me',
      id: messageId,
      format: 'full',
    });

    const rawMessage = detail.data;
    const subject = this.getHeader(rawMessage.payload?.headers, 'Subject');
    const combinedText = this.extractMessageText(
      rawMessage.payload,
      rawMessage.snippet,
    );
    const fallbackDate = this.resolveInternalDate(rawMessage.internalDate);
    const parsed = this.parseMovement(subject, combinedText, fallbackDate);

    if (!parsed) return false;

    const category = this.matchCategory(parsed, subject, categories);
    return this.saveMovementIfNotDuplicated(
      dataSource,
      rawMessage,
      subject,
      parsed,
      category,
    );
  }

  async processHistoryUpdate(
    emailAddress: string,
    historyId: string,
  ): Promise<void> {
    const dataSource =
      await this.dataSourcesService.findGmailSourceByEmail(emailAddress);
    if (!dataSource) {
      this.logger.warn(
        `No se encontró DataSource GMAIL activo para ${emailAddress}`,
      );
      return;
    }

    const refreshToken = this.extractRefreshToken(dataSource.oauthToken);
    if (!refreshToken) return;

    const startHistoryId = dataSource.gmailHistoryId;
    if (!startHistoryId) {
      this.logger.warn(
        `DataSource ${dataSource.id} sin historyId base. Ejecutando sync completo.`,
      );
      const categories = await this.categoryRepository.find();
      await this.syncGmailSource(dataSource.id, refreshToken, categories);
      await this.dataSourcesService.updateGmailHistoryId(
        dataSource.id,
        historyId,
      );
      return;
    }

    const gmailClient = this.createGmailClient(refreshToken);
    const categories = await this.categoryRepository.find();

    const historyResponse = await gmailClient.users.history.list({
      userId: 'me',
      startHistoryId,
      historyTypes: ['messageAdded'],
    });

    const historyItems = historyResponse.data.history || [];
    let stored = 0;

    for (const item of historyItems) {
      const messageIds = (item.messagesAdded || [])
        .map((a) => a.message?.id)
        .filter((id): id is string => Boolean(id));

      for (const messageId of messageIds) {
        const saved = await this.processHistoryMessage(
          dataSource,
          messageId,
          gmailClient,
          categories,
        );
        if (saved) stored++;
      }
    }

    const latestHistoryId = historyResponse.data.historyId ?? historyId;
    await this.dataSourcesService.updateGmailHistoryId(
      dataSource.id,
      latestHistoryId,
    );
    this.logger.log(
      `Push procesado para ${emailAddress}: ${stored} movimientos nuevos. historyId → ${latestHistoryId}`,
    );
  }

  @Cron(process.env.GMAIL_SYNC_CRON || '*/15 * * * *')
  async runScheduledSync(): Promise<void> {
    if ((process.env.GMAIL_SYNC_ENABLED || 'true').toLowerCase() !== 'true') {
      return;
    }

    if (this.syncRunning) {
      this.logger.warn(
        'Sincronizacion Gmail omitida porque aun hay una ejecucion activa.',
      );
      return;
    }

    this.syncRunning = true;
    try {
      await this.syncAllGmailSources();
    } finally {
      this.syncRunning = false;
    }
  }

  async syncAllGmailSources(): Promise<void> {
    const dataSources =
      await this.dataSourcesService.findActiveGmailSourcesWithToken();
    if (dataSources.length === 0) {
      this.logger.log(
        'No hay DataSource GMAIL activo con token para sincronizar.',
      );
      return;
    }

    const categories = await this.categoryRepository.find();
    const totals: SyncStats = {
      scanned: 0,
      stored: 0,
      duplicated: 0,
      skipped: 0,
    };

    for (const dataSource of dataSources) {
      const refreshToken = this.extractRefreshToken(dataSource.oauthToken);
      if (!refreshToken) {
        this.logger.warn(
          `DataSource GMAIL ${dataSource.id} sin refresh token valido. Se omite.`,
        );
        continue;
      }

      const sourceStats = await this.syncGmailSource(
        dataSource.id,
        refreshToken,
        categories,
      );
      totals.scanned += sourceStats.scanned;
      totals.stored += sourceStats.stored;
      totals.duplicated += sourceStats.duplicated;
      totals.skipped += sourceStats.skipped;
    }

    this.logger.log(
      `Sync Gmail finalizado. Escaneados=${totals.scanned}, guardados=${totals.stored}, duplicados=${totals.duplicated}, omitidos=${totals.skipped}.`,
    );
  }

  private async syncGmailSource(
    sourceId: number,
    refreshToken: string,
    categories: Category[],
  ): Promise<SyncStats> {
    const source = await this.dataSourcesService.findOne(sourceId);
    const stats: SyncStats = {
      scanned: 0,
      stored: 0,
      duplicated: 0,
      skipped: 0,
    };

    const gmailClient = this.createGmailClient(refreshToken);
    const query =
      process.env.GMAIL_SYNC_QUERY ||
      'newer_than:7d ("compra por" OR "transferencia" OR "comprobante" OR "linea de credito")';
    const maxResults = this.resolveMaxResults();

    const messageList = await gmailClient.users.messages.list({
      userId: 'me',
      q: query,
      maxResults,
    });

    const messages = messageList.data.messages || [];
    for (const messageItem of messages) {
      if (!messageItem.id) {
        continue;
      }

      stats.scanned += 1;
      const alreadySaved = await this.existsByGmailMessageId(
        source.id,
        messageItem.id,
      );
      if (alreadySaved) {
        stats.duplicated += 1;
        continue;
      }

      const detail = await gmailClient.users.messages.get({
        userId: 'me',
        id: messageItem.id,
        format: 'full',
      });

      const rawMessage = detail.data;
      const subject = this.getHeader(rawMessage.payload?.headers, 'Subject');
      const combinedText = this.extractMessageText(
        rawMessage.payload,
        rawMessage.snippet,
      );
      const fallbackDate = this.resolveInternalDate(rawMessage.internalDate);
      const parsed = this.parseMovement(subject, combinedText, fallbackDate);

      if (!parsed) {
        stats.skipped += 1;
        continue;
      }

      const category = this.matchCategory(parsed, subject, categories);
      const saved = await this.saveMovementIfNotDuplicated(
        source,
        rawMessage,
        subject,
        parsed,
        category,
      );

      if (saved) {
        stats.stored += 1;
      } else {
        stats.duplicated += 1;
      }
    }

    return stats;
  }

  private createGmailClient(refreshToken: string): gmail_v1.Gmail {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim();

    if (!clientId || !clientSecret || !redirectUri) {
      throw new Error('Google OAuth no esta configurado para Gmail Sync.');
    }

    const auth = new OAuth2Client(clientId, clientSecret, redirectUri);
    auth.setCredentials({ refresh_token: refreshToken });

    return google.gmail({ version: 'v1', auth });
  }

  private resolveMaxResults(): number {
    const value = Number(process.env.GMAIL_SYNC_MAX_RESULTS || '30');
    if (!Number.isFinite(value) || value <= 0) {
      return 30;
    }

    return Math.min(Math.floor(value), 200);
  }

  private extractRefreshToken(tokenValue?: string | null): string | null {
    if (!tokenValue) {
      return null;
    }

    const trimmed = tokenValue.trim();
    if (!trimmed) {
      return null;
    }

    try {
      const parsed = JSON.parse(trimmed) as {
        refreshToken?: string;
        refresh_token?: string;
      };
      const refresh = parsed.refreshToken || parsed.refresh_token;
      if (refresh?.trim()) {
        return refresh.trim();
      }
    } catch {
      // Si no es JSON, se asume string plano con refresh token.
    }

    return trimmed;
  }

  private async existsByGmailMessageId(
    sourceId: number,
    gmailMessageId: string,
  ): Promise<boolean> {
    const count = await this.transactionRepository
      .createQueryBuilder('transaction')
      .where('transaction.fuente_id = :sourceId', { sourceId })
      .andWhere("transaction.raw_data ->> 'gmailMessageId' = :gmailMessageId", {
        gmailMessageId,
      })
      .getCount();

    return count > 0;
  }

  private async saveMovementIfNotDuplicated(
    source: DataSource,
    message: gmail_v1.Schema$Message,
    subject: string,
    parsed: ParsedMovement,
    category: Category | null,
  ): Promise<boolean> {
    const fingerprint = createHash('sha256')
      .update(
        [
          source.id,
          parsed.parserId,
          parsed.merchant,
          parsed.amount.toFixed(2),
          parsed.date.toISOString(),
          message.id || '',
        ].join('|'),
      )
      .digest('hex');

    const transaction = this.transactionRepository.create({
      usuario: source.usuario,
      fuente: source,
      categoria: category,
      fecha: parsed.date,
      nombreComercio: parsed.merchant,
      monto: parsed.amount.toFixed(2),
      tipoOperacion: parsed.operationType,
      rawData: {
        sourceType: DataSourceType.GMAIL,
        parserId: parsed.parserId,
        gmailMessageId: message.id || null,
        gmailThreadId: message.threadId || null,
        gmailSnippet: message.snippet || null,
        gmailSubject: subject,
        gmailFingerprint: fingerprint,
        ...parsed.metadata,
      },
    });

    try {
      await this.transactionRepository.save(transaction);
      return true;
    } catch {
      return false;
    }
  }

  private parseMovement(
    subject: string,
    content: string,
    fallbackDate: Date,
  ): ParsedMovement | null {
    const text = `${subject}\n${content}`.replaceAll(/\s+/g, ' ').trim();
    const normalized = this.normalizeText(text);
    const parserBySubject = this.resolveParserBySubject(
      this.normalizeText(subject),
    );

    const purchaseOrCharge = this.parsePurchaseOrAccountCharge(
      text,
      normalized,
      parserBySubject,
      fallbackDate,
    );
    if (purchaseOrCharge) {
      return purchaseOrCharge;
    }

    const transferSent = this.parseTransferSentByMercadoLibre(
      text,
      normalized,
      parserBySubject,
      fallbackDate,
    );
    if (transferSent) {
      return transferSent;
    }

    const creditLinePayment = this.parseCreditLinePayment(
      text,
      normalized,
      parserBySubject,
      fallbackDate,
    );
    if (creditLinePayment) {
      return creditLinePayment;
    }

    const incomingTransfer = this.parseIncomingTransfer(
      text,
      normalized,
      parserBySubject,
      fallbackDate,
    );
    if (incomingTransfer) {
      return incomingTransfer;
    }

    return this.parseThirdPartyTransfer(
      text,
      normalized,
      parserBySubject,
      fallbackDate,
    );
  }

  private parseIncomingTransfer(
    text: string,
    normalized: string,
    parserBySubject: ParserId | null,
    fallbackDate: Date,
  ): ParsedMovement | null {
    const isIncoming =
      normalized.includes('transferencia de terceros') ||
      normalized.includes('recibiste una transferencia');

    if (!isIncoming) {
      return null;
    }

    const amountRegex = /Monto\s+\$\s*([\d.,]+)/i;
    const amountMatch = amountRegex.exec(text);
    const amount = amountMatch ? this.parseAmount(amountMatch[1]) : null;
    if (amount === null) {
      return null;
    }

    const senderRegex = /Nombre\s+y\s+Apellido\s+([^\n\r]+)/i;
    const sender = senderRegex.exec(text)?.[1]?.trim();

    return {
      parserId: 'incoming-transfer',
      amount,
      merchant: sender
        ? `Transferencia de ${this.normalizeMerchantName(sender)}`
        : 'Transferencia recibida',
      date: fallbackDate,
      operationType: OperationType.INGRESO,
    };
  }

  private parsePurchaseOrAccountCharge(
    text: string,
    normalized: string,
    parserBySubject: ParserId | null,
    fallbackDate: Date,
  ): ParsedMovement | null {
    const purchaseRegex =
      /compra\s+por\s+\$\s*([\d.,]+).*?en\s+(.+?)\s+el\s+(\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2})/i;
    const match = purchaseRegex.exec(text);
    if (!match) {
      return null;
    }

    const amount = this.parseAmount(match[1]);
    if (amount === null) {
      return null;
    }

    const merchantRaw = match[2];
    const date = this.parseChileanDateTime(match[3]) || fallbackDate;
    const isAccountCharge =
      parserBySubject === 'account-charge' ||
      normalized.includes('cargo a cuenta');

    return {
      parserId: isAccountCharge ? 'account-charge' : 'credit-card-purchase',
      amount,
      merchant: this.normalizeMerchantName(merchantRaw),
      date,
      operationType: OperationType.GASTO,
    };
  }

  private parseTransferSentByMercadoLibre(
    text: string,
    normalized: string,
    parserBySubject: ParserId | null,
    fallbackDate: Date,
  ): ParsedMovement | null {
    const matchesBySubject = parserBySubject === 'transfer-sent-mercadolibre';
    const matchesByBody =
      normalized.includes('tu transferencia fue enviada') ||
      normalized.includes('ya enviamos tu transferencia');

    if (!matchesBySubject && !matchesByBody) {
      return null;
    }

    const transferRegex = /transferencia\s+de\s+\$\s*([\d.,]+)/i;
    const amountMatch = transferRegex.exec(text);
    const amount = amountMatch ? this.parseAmount(amountMatch[1]) : null;
    if (amount === null) {
      return null;
    }

    return {
      parserId: 'transfer-sent-mercadolibre',
      amount,
      merchant: 'Transferencia Mercado Libre',
      date: fallbackDate,
      operationType: OperationType.GASTO,
    };
  }

  private parseCreditLinePayment(
    text: string,
    normalized: string,
    parserBySubject: ParserId | null,
    fallbackDate: Date,
  ): ParsedMovement | null {
    const matchesBySubject = parserBySubject === 'credit-line-payment';
    const matchesByBody = normalized.includes('pago de linea de credito');
    if (!matchesBySubject && !matchesByBody) {
      return null;
    }

    const amountRegex = /Monto\s+\$\s*([\d.,]+)/i;
    const amountMatch = amountRegex.exec(text);
    const amount = amountMatch ? this.parseAmount(amountMatch[1]) : null;
    if (amount === null) {
      return null;
    }

    return {
      parserId: 'credit-line-payment',
      amount,
      merchant: 'Pago de Linea de Credito Banco de Chile',
      date: fallbackDate,
      operationType: OperationType.GASTO,
    };
  }

  private parseThirdPartyTransfer(
    text: string,
    normalized: string,
    parserBySubject: ParserId | null,
    fallbackDate: Date,
  ): ParsedMovement | null {
    const matchesBySubject = parserBySubject === 'third-party-transfer';
    const matchesByBody = normalized.includes('transferencia a terceros');
    if (!matchesBySubject && !matchesByBody) {
      return null;
    }

    const amountRegex = /Monto\s+\$\s*([\d.,]+)/i;
    const amountMatch = amountRegex.exec(text);
    const amount = amountMatch ? this.parseAmount(amountMatch[1]) : null;
    if (amount === null) {
      return null;
    }

    const recipientRegex = /Nombre\s+y\s+Apellido\s+([^\n\r]+)/i;
    const recipient = recipientRegex.exec(text)?.[1]?.trim();

    return {
      parserId: 'third-party-transfer',
      amount,
      merchant: recipient
        ? `Transferencia a ${this.normalizeMerchantName(recipient)}`
        : 'Transferencia a terceros',
      date: fallbackDate,
      operationType: OperationType.GASTO,
    };
  }

  private parseAmount(value: string): number | null {
    const normalized = value.replaceAll(/[^\d,.-]/g, '').replaceAll('.', '');
    const decimalNormalized = normalized.replace(',', '.');
    const parsed = Number(decimalNormalized);
    if (!Number.isFinite(parsed)) {
      return null;
    }

    return Math.abs(parsed);
  }

  private parseChileanDateTime(value: string): Date | null {
    const chileanDateRegex = /(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})/;
    const match = chileanDateRegex.exec(value);
    if (!match) {
      return null;
    }

    const day = Number(match[1]);
    const month = Number(match[2]) - 1;
    const year = Number(match[3]);
    const hours = Number(match[4]);
    const minutes = Number(match[5]);

    const date = new Date(year, month, day, hours, minutes, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  private resolveInternalDate(rawValue?: string | null): Date {
    const parsed = rawValue ? new Date(Number(rawValue)) : new Date();
    if (Number.isNaN(parsed.getTime())) {
      return new Date();
    }

    return parsed;
  }

  private normalizeMerchantName(raw: string): string {
    const cleaned = raw.replaceAll(/\s+/g, ' ').trim();
    const normalized = this.normalizeText(cleaned);

    if (normalized.includes('muni de santiago')) {
      return 'Municipalidad de Santiago';
    }

    if (normalized.includes('mercadopago')) {
      return cleaned
        .replaceAll('*', ' ')
        .replaceAll(/\s+/g, ' ')
        .replace(/^MERCADOPAGO\s*/i, 'Mercado Pago ')
        .trim();
    }

    return cleaned;
  }

  private normalizeText(value: string): string {
    return value
      .normalize('NFD')
      .replaceAll(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  private resolveParserBySubject(subject: string): ParserId | null {
    if (subject.includes('compra con tarjeta de credito')) {
      return 'credit-card-purchase';
    }

    if (subject.includes('cargo en cuenta')) {
      return 'account-charge';
    }

    if (subject.includes('tu transferencia fue enviada')) {
      return 'transfer-sent-mercadolibre';
    }

    if (subject.includes('comprobante de pago linea de credito')) {
      return 'credit-line-payment';
    }

    if (subject.includes('comprobante de transferencia a terceros')) {
      return 'third-party-transfer';
    }

    return null;
  }

  private matchCategory(
    movement: ParsedMovement,
    subject: string,
    categories: Category[],
  ): Category | null {
    const normalizedHaystack = this.normalizeText(
      `${movement.merchant} ${subject} ${movement.parserId}`,
    );

    for (const category of categories) {
      const keywords = category.palabrasClave || [];
      if (keywords.length === 0) {
        continue;
      }

      const match = keywords.some((keyword) => {
        const cleanedKeyword = this.normalizeText(keyword || '');
        return (
          cleanedKeyword.length > 0 &&
          normalizedHaystack.includes(cleanedKeyword)
        );
      });

      if (match) {
        return category;
      }
    }

    return null;
  }

  private getHeader(
    headers: gmail_v1.Schema$MessagePartHeader[] | null | undefined,
    name: string,
  ): string {
    const target = (headers || []).find(
      (header) => header.name?.toLowerCase() === name.toLowerCase(),
    );
    return target?.value || '';
  }

  private extractMessageText(
    payload: gmail_v1.Schema$MessagePart | null | undefined,
    snippet?: string | null,
  ): string {
    const parts = this.collectBodies(payload);
    const decoded = parts
      .map((encoded) => this.decodeBase64Url(encoded))
      .filter(Boolean)
      .join('\n');

    if (!decoded.trim()) {
      return snippet || '';
    }

    const noHtml = decoded.replaceAll(/<[^>]*>/g, ' ');
    return `${snippet || ''}\n${noHtml}`.trim();
  }

  private collectBodies(
    payload: gmail_v1.Schema$MessagePart | null | undefined,
  ): string[] {
    if (!payload) {
      return [];
    }

    const result: string[] = [];
    const mimeType = payload.mimeType || '';

    if (
      payload.body?.data &&
      (mimeType === 'text/plain' || mimeType === 'text/html')
    ) {
      result.push(payload.body.data);
    }

    for (const part of payload.parts || []) {
      result.push(...this.collectBodies(part));
    }

    return result;
  }

  private decodeBase64Url(value: string): string {
    const normalized = value.replaceAll('-', '+').replaceAll('_', '/');
    const padding = normalized.length % 4;
    const withPadding =
      padding === 0 ? normalized : `${normalized}${'='.repeat(4 - padding)}`;
    return Buffer.from(withPadding, 'base64').toString('utf8');
  }
}
