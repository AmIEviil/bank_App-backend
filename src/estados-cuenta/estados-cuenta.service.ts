import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource as TypeOrmDataSource,
  IsNull,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { CicloFacturacion } from 'src/ciclos-facturacion/entities/ciclo-facturacion.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { DataSource as DataSourceEntity } from 'src/data-sources/entities/data-source.entity';
import { User } from 'src/users/entities/user.entity';
import {
  TarjetaBancaria,
  TipoTarjeta,
} from 'src/tarjetas/entities/tarjeta-bancaria.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { DataSourceStatus } from 'src/common/enums/data-source-status.enum';
import { normalizeRut } from 'src/utils/rut.utils';
import {
  parseInstallments,
  resolveMovementMonth,
  toPositiveNumber,
  toRawDataRecord,
  toStringValue,
} from 'src/transactions/credit-card/credit-card.utils';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';
import { IngestEstadoCuentaDto } from './dto/ingest-estado-cuenta.dto';
import {
  EstadoCuentaProcesadoEvent,
  ImportReporte,
} from './estados-cuenta.types';
import {
  CandidateTransaction,
  mapMovimientoToTransactionInput,
  propagateValorCuotaCorrections,
  PurchaseSiblingRow,
  reconcileMovimientos,
  validateChecksum,
} from './reconciliacion';
import { planInsertions } from './reconciliacion.insercion';
import { validateIngestPayloadShape } from './ingest-payload.validation';

/**
 * Nombre real del índice único parcial sobre `(usuario_id, hash_archivo)`
 * (ver la entidad). Compuesto, no sólo `hash_archivo` — ronda de fix 3,
 * punto 2: los estados de cuenta son personales, así que el mismo archivo
 * importado por dos usuarios distintos no debe chocar entre ellos.
 */
const HASH_ARCHIVO_CONSTRAINT = 'uq_ciclo_facturacion_hash_archivo';

@Injectable()
export class EstadosCuentaService {
  private readonly logger = new Logger(EstadosCuentaService.name);

  constructor(
    @InjectDataSource()
    private readonly typeOrmDataSource: TypeOrmDataSource,
    @InjectRepository(CicloFacturacion)
    private readonly ciclosRepo: Repository<CicloFacturacion>,
    @InjectRepository(Transaction)
    private readonly transactionsRepo: Repository<Transaction>,
    @InjectRepository(DataSourceEntity)
    private readonly dataSourcesRepo: Repository<DataSourceEntity>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @InjectRepository(TarjetaBancaria)
    private readonly tarjetasRepo: Repository<TarjetaBancaria>,
    private readonly notificaciones: NotificacionesGateway,
  ) {}

  /**
   * Recibe el payload del worker (`POST /ingest`), reconcilia contra lo que
   * ya existe y persiste todo en una única transacción de base de datos.
   *
   * El `usuarioId` es lo único que determina a quién avisar por socket si
   * algo falla. Si no viene o no es un número, no hay a quién notificar: se
   * lanza directo, sin pasar por `ingestForKnownUsuario`. Con el `usuarioId`
   * ya resuelto, TODO lo demás pasa por el `try/catch` de acá — ronda de fix
   * 3, punto 1: antes, un checksum roto, una tarjeta sin resolver o un hash
   * repetido lanzaban sin avisar, y el frontend (Tarea 5) se quedaba
   * esperando el socket que nunca llegaba hasta que su propio timeout de dos
   * minutos lo rescataba. Ver `notifyRejection`.
   */
  async ingest(
    payload: IngestEstadoCuentaDto,
  ): Promise<EstadoCuentaProcesadoEvent> {
    if (
      !payload ||
      typeof payload !== 'object' ||
      !Number.isFinite(payload.usuarioId)
    ) {
      throw new BadRequestException('usuarioId es obligatorio.');
    }

    try {
      return await this.ingestForKnownUsuario(payload);
    } catch (error: unknown) {
      this.notifyRejection(payload.usuarioId, payload.jobId, error);
      throw error;
    }
  }

  /**
   * Cuerpo real de `ingest()`, sólo alcanzable con un `usuarioId` numérico
   * ya validado. Orden de guardas (CONTRATO.md §4 y task-2-brief.md "Guardas
   * del import"): primero el caso `{ error }` del worker —se resuelve antes
   * que el checksum porque, a diferencia del brief, cuando el worker reporta
   * un fallo de parseo `resumen` puede no venir en el body, y el guard de
   * checksum asume que existe—, luego checksum, reimportación por hash
   * (camino rápido: la defensa real es el índice único, ver
   * `isUniqueViolation` y `upsertCiclo`) y resolución de tarjeta. Ninguna de
   * esas cuatro escribe nada; sólo el bloque final, dentro de
   * `typeOrmDataSource.transaction`, escribe.
   */
  private async ingestForKnownUsuario(
    payload: IngestEstadoCuentaDto,
  ): Promise<EstadoCuentaProcesadoEvent> {
    validateIngestPayloadShape(payload);

    if (payload.error) {
      this.logger.error(
        `Import de estado de cuenta falló en el worker (jobId=${payload.jobId}, usuario=${payload.usuarioId}): ${payload.error}`,
      );
      const evento: EstadoCuentaProcesadoEvent = {
        error: payload.error,
        jobId: payload.jobId,
      };
      this.notificaciones.notificarEstadoCuentaProcesado(
        payload.usuarioId,
        evento,
      );
      return evento;
    }

    const resumen = payload.resumen!;
    const movimientos = payload.movimientos ?? [];

    validateChecksum(resumen.checksum, resumen.totalesSecciones);

    // Camino rápido, no la única defensa: hay una ventana entre este
    // `findOne` y el `INSERT`/`UPDATE` final donde dos `/ingest` con el
    // mismo hash (reintento del worker, redelivery del mensaje) podrían
    // pasar ambos. La defensa real es el índice único parcial
    // `uq_ciclo_facturacion_hash_archivo` sobre `(usuario_id, hash_archivo)`,
    // capturado más abajo dentro de la transacción. Filtrado por
    // `usuarioId` (ronda de fix 3, punto 2): los estados de cuenta son
    // personales, así que el mismo hash de dos usuarios distintos no debe
    // bloquear al segundo ni decirle que "alguien más" ya lo importó.
    const existingByHash = await this.ciclosRepo.findOne({
      where: { hashArchivo: payload.hashArchivo, usuarioId: payload.usuarioId },
    });
    if (existingByHash) {
      throw new ConflictException(
        `El estado de cuenta (hash ${payload.hashArchivo}) ya fue importado como ciclo ${existingByHash.mesReferencia}.`,
      );
    }

    const tarjeta = await this.resolveTarjeta(
      payload.usuarioId,
      payload.tarjetaId,
      resumen.ultimos4,
    );

    const reporte = await this.typeOrmDataSource.transaction(
      async (manager) => {
        const transactionsRepo = manager.getRepository(Transaction);
        const ciclosRepo = manager.getRepository(CicloFacturacion);
        const dataSourcesRepo = manager.getRepository(DataSourceEntity);
        const usersRepo = manager.getRepository(User);

        const { user, dataSource } =
          await this.getOrCreateBancoChileTcDataSource(
            payload.usuarioId,
            usersRepo,
            dataSourcesRepo,
          );

        const mesReferencia = resumen.fechaEstadoCuenta.slice(0, 7);

        // Se trae TODO el historial de la fuente una sola vez: además de
        // filtrar el ciclo actual para el calce, sirve para buscar las
        // cuotas de otros ciclos de una compra cuando hay que propagar una
        // corrección de `valorCuota` (punto 1 de la ronda de fix 1).
        const allTransactions = await transactionsRepo.find({
          where: { usuario: { id: user.id }, fuente: { id: dataSource.id } },
          order: { fecha: 'DESC', id: 'DESC' },
        });
        const existingTransactions = allTransactions.filter(
          (transaction) =>
            resolveMovementMonth(
              toRawDataRecord(transaction.rawData),
              transaction,
            ) === mesReferencia,
        );

        const candidates: CandidateTransaction[] = existingTransactions.map(
          (transaction) => this.toCandidate(transaction),
        );

        const result = reconcileMovimientos(candidates, movimientos);
        // Se congela ANTES de propagar: `propagateValorCuotaCorrections`
        // agrega a `result.enrichments` las filas hermanas de otros ciclos,
        // y esas no cuentan como "enriquecidas por una fila del PDF de este
        // ciclo" — su conteo va aparte, en `filasPropagadas` por discrepancia.
        const enriquecidasEnCiclo = result.enrichments.length;

        // `allRows`/`rawDataById`: mismo historial completo de la fuente que
        // `allTransactions`, reducido a lo que necesita la función pura de
        // propagación (punto 1 de la ronda de fix 1).
        const allRows = allTransactions.map((transaction) =>
          this.toSiblingRow(transaction),
        );
        const rawDataById = new Map(
          allTransactions.map((transaction) => [
            transaction.id,
            toRawDataRecord(transaction.rawData),
          ]),
        );
        const propagationWarnings = propagateValorCuotaCorrections(
          result.corrections,
          candidates,
          allRows,
          rawDataById,
          result.enrichments,
        );
        for (const warning of propagationWarnings) {
          this.logger.warn(warning);
        }

        for (const enrichment of result.enrichments) {
          // `save()` en vez de `update()`: TypeORM tipa `update()` con
          // `_QueryDeepPartialEntity`, que no acepta un `Record<string,
          // unknown>` genérico para una columna jsonb. `save()` con el id
          // hace el mismo UPDATE parcial sin ese problema de tipos.
          await transactionsRepo.save({
            id: enrichment.transactionId,
            rawData: enrichment.rawData,
          });
        }

        // Segunda pasada antes de insertar (ronda de fix final, C3): las
        // filas que no calzaron EN EL CICLO se contrastan contra todo el
        // historial de la fuente, y las que igual se insertan lo hacen con el
        // nombre de comercio completo si el historial lo tiene — el PDF lo
        // trunca a 23 caracteres y ese nombre truncado esquiva
        // `uq_transaction_dedup` y parte la clave de `buildPurchaseKey`.
        const insertionPlan = planInsertions(result.toInsert, allRows);

        let insertadas = 0;
        let duplicadasEnInsercion = 0;
        for (const { movimiento, nombreComercio } of insertionPlan.inserts) {
          const fields = mapMovimientoToTransactionInput(
            movimiento,
            nombreComercio,
          );
          const entity = transactionsRepo.create({
            usuario: user,
            fuente: dataSource,
            ...fields,
          });

          try {
            await transactionsRepo.save(entity);
            insertadas += 1;
          } catch (error: unknown) {
            // Dos filas nuevas del PDF con el mismo comercio/monto/fecha
            // dentro del ciclo chocan con `uq_transaction_dedup`. No es un
            // fallo del import: se cuenta como duplicada y se sigue.
            if (this.isUniqueViolation(error, 'uq_transaction_dedup')) {
              duplicadasEnInsercion += 1;
              continue;
            }
            throw error;
          }
        }

        for (const transaction of existingTransactions) {
          if (!result.soloEnPortalIds.includes(transaction.id)) {
            continue;
          }
          const rawData = toRawDataRecord(transaction.rawData);
          await transactionsRepo.save({
            id: transaction.id,
            rawData: { ...rawData, soloEnPortal: true },
          });
        }

        const reporteImport: ImportReporte = {
          ciclo: mesReferencia,
          enriquecidas: enriquecidasEnCiclo,
          insertadas,
          soloEnPortal: result.soloEnPortalIds.length,
          discrepancias: result.discrepancias,
          checksum: resumen.checksum,
          proyeccionBanco: resumen.proyeccionBanco,
          duplicadasEnInsercion,
          duplicadasEnHistorial: insertionPlan.yaEnHistorial.length,
          movimientosInternacionalesOmitidos:
            resumen.movimientosInternacionalesOmitidos ?? 0,
        };

        await this.upsertCiclo(
          ciclosRepo,
          user.id,
          tarjeta.id,
          mesReferencia,
          payload.hashArchivo,
          resumen,
          reporteImport,
        );

        return reporteImport;
      },
    );

    this.logger.log(
      `Import estado de cuenta ciclo=${reporte.ciclo} usuario=${payload.usuarioId} ` +
        `tarjeta=${tarjeta.id} enriquecidas=${reporte.enriquecidas} ` +
        `insertadas=${reporte.insertadas} soloEnPortal=${reporte.soloEnPortal} ` +
        `duplicadasEnInsercion=${reporte.duplicadasEnInsercion} ` +
        `duplicadasEnHistorial=${reporte.duplicadasEnHistorial} ` +
        `internacionalesOmitidos=${reporte.movimientosInternacionalesOmitidos} ` +
        `discrepancias=${reporte.discrepancias.length}`,
    );

    this.notificaciones.notificarEstadoCuentaProcesado(
      payload.usuarioId,
      reporte,
    );

    return reporte;
  }

  /** `GET /me` — ciclos que tienen un reporte de import de PDF. */
  async findImportedCyclesForUser(usuarioId: number): Promise<CicloFacturacion[]> {
    return this.ciclosRepo.find({
      where: { usuarioId, reporteImport: Not(IsNull()) },
      order: { mesReferencia: 'DESC' },
    });
  }

  /**
   * `GET /me/:id/diff` — el ciclo debe pertenecer al usuario del JWT. Un JWT
   * válido no basta: si el ciclo es de otro usuario o no existe, se responde
   * 404 en ambos casos para no filtrar la existencia del recurso.
   */
  async findDiffForUser(
    usuarioId: number,
    cicloId: number,
  ): Promise<ImportReporte> {
    const ciclo = await this.ciclosRepo.findOne({ where: { id: cicloId } });

    if (!ciclo || ciclo.usuarioId !== usuarioId || !ciclo.reporteImport) {
      throw new NotFoundException('Ciclo no encontrado.');
    }

    return ciclo.reporteImport as unknown as ImportReporte;
  }

  /**
   * Notifica por socket antes de que `ingest()` relance el error — para que
   * el frontend (Tarea 5) no se quede esperando indefinidamente un socket
   * que nunca iba a llegar. Misma forma que ya usa la rama `{ error }` del
   * worker (`EstadoCuentaProcesadoEvent` sin envoltura): la Tarea 5 ya
   * distingue un evento de fallo por la presencia de `error`, así que no
   * hace falta un contrato nuevo.
   */
  private notifyRejection(
    usuarioId: number,
    jobId: string | undefined,
    error: unknown,
  ): void {
    const message = error instanceof Error ? error.message : String(error);
    const evento: EstadoCuentaProcesadoEvent = {
      error: message,
      jobId: jobId ?? '',
    };
    this.notificaciones.notificarEstadoCuentaProcesado(usuarioId, evento);
  }

  private async resolveTarjeta(
    usuarioId: number,
    tarjetaId: number | null | undefined,
    ultimos4: string,
  ): Promise<TarjetaBancaria> {
    if (tarjetaId) {
      const tarjeta = await this.tarjetasRepo.findOne({
        where: { id: tarjetaId, usuario: { id: usuarioId } },
      });
      if (!tarjeta) {
        throw new UnprocessableEntityException(
          `La tarjeta ${tarjetaId} no existe o no pertenece al usuario ${usuarioId}.`,
        );
      }
      return tarjeta;
    }

    const candidatas = await this.tarjetasRepo.find({
      where: { usuario: { id: usuarioId }, tipoTarjeta: TipoTarjeta.CREDITO },
    });
    const coincidencias = candidatas.filter((tarjeta) =>
      tarjeta.nroTarjeta.endsWith(ultimos4),
    );

    if (coincidencias.length !== 1) {
      throw new UnprocessableEntityException(
        `No se pudo resolver una única tarjeta de crédito terminada en ${ultimos4} ` +
          `(usuario ${usuarioId}): ${coincidencias.length} coincidencias.`,
      );
    }

    return coincidencias[0];
  }

  private async getOrCreateBancoChileTcDataSource(
    usuarioId: number,
    usersRepo: Repository<User>,
    dataSourcesRepo: Repository<DataSourceEntity>,
  ): Promise<{ user: User; dataSource: DataSourceEntity }> {
    const user = await usersRepo.findOne({ where: { id: usuarioId } });
    if (!user) {
      throw new NotFoundException(`No existe un usuario con id ${usuarioId}.`);
    }

    const identificador = normalizeRut(user.rut);
    const existing = await dataSourcesRepo.findOne({
      where: {
        usuario: { id: user.id },
        tipo: DataSourceType.BANCO_CHILE_TC,
        identificador,
      },
    });
    if (existing) {
      return { user, dataSource: existing };
    }

    const created = dataSourcesRepo.create({
      usuario: user,
      tipo: DataSourceType.BANCO_CHILE_TC,
      identificador,
      estado: DataSourceStatus.ACTIVO,
    });

    return { user, dataSource: await dataSourcesRepo.save(created) };
  }

  private toCandidate(transaction: Transaction): CandidateTransaction {
    const rawData = toRawDataRecord(transaction.rawData);
    const installments = parseInstallments(rawData);
    const operacionId = toStringValue(rawData.operacionId);
    const valorCuota =
      toPositiveNumber(rawData.valorCuota) || Number(transaction.monto) || 0;

    return {
      id: transaction.id,
      descripcion: transaction.nombreComercio,
      cuotaNumero: installments.current,
      cuotaTotal: installments.total,
      valorCuota,
      operacionId: operacionId || null,
      rawData,
    };
  }

  /** Misma forma que `toCandidate`, pero para `planValorCuotaPropagation`. */
  private toSiblingRow(transaction: Transaction): PurchaseSiblingRow {
    const rawData = toRawDataRecord(transaction.rawData);
    const installments = parseInstallments(rawData);
    const operacionId = toStringValue(rawData.operacionId);

    return {
      id: transaction.id,
      descripcion: transaction.nombreComercio,
      cuotaNumero: installments.current,
      cuotaTotal: installments.total,
      fechaCompra: toStringValue(rawData.fechaCompra),
      valorCuota:
        toPositiveNumber(rawData.valorCuota) || Number(transaction.monto) || 0,
      operacionId: operacionId || null,
    };
  }

  /**
   * `true` si `error` es una violación de unicidad de Postgres (23505) del
   * índice/constraint indicado. TypeORM copia `code` y `constraint` del
   * driver `pg` directamente sobre la instancia de `QueryFailedError` (no
   * quedan anidados bajo `.driverError`) — ver
   * `node_modules/typeorm/error/QueryFailedError.js`.
   */
  private isUniqueViolation(error: unknown, constraintName: string): boolean {
    if (!(error instanceof QueryFailedError)) {
      return false;
    }
    const pgError = error as QueryFailedError & {
      code?: string;
      constraint?: string;
    };
    if (pgError.code !== '23505') {
      return false;
    }
    return pgError.constraint === constraintName;
  }

  private async upsertCiclo(
    ciclosRepo: Repository<CicloFacturacion>,
    usuarioId: number,
    tarjetaId: number,
    mesReferencia: string,
    hashArchivo: string,
    resumen: IngestEstadoCuentaDto['resumen'],
    reporteImport: ImportReporte,
  ): Promise<void> {
    const summary = resumen!;
    const existente = await ciclosRepo.findOne({
      where: { usuarioId, tarjetaId, mesReferencia },
    });

    const patch = {
      fechaCorte: summary.periodoFacturado.hasta || summary.fechaEstadoCuenta,
      fechaVencimiento: summary.pagarHasta,
      montoFacturado: summary.montoTotalFacturado.toFixed(2),
      gastoCorriente: (summary.totalesSecciones.D_una_cuota ?? 0).toFixed(2),
      hashArchivo,
      montoMinimo: summary.montoMinimo.toFixed(2),
      cupoTotal: summary.cupos.total.toFixed(2),
      cupoUtilizado: summary.cupos.utilizado.toFixed(2),
      proyeccionBanco: summary.proyeccionBanco,
      totalesSecciones: summary.totalesSecciones,
      reporteImport: reporteImport as unknown as Record<string, unknown>,
      origen: (existente ? 'crawler+pdf' : 'pdf') as
        | 'crawler'
        | 'pdf'
        | 'crawler+pdf',
    };

    try {
      if (existente) {
        // `save()` en vez de `update()`: ver el comentario equivalente sobre
        // `rawData` más arriba — mismo problema de tipos con las columnas
        // jsonb (`proyeccionBanco`, `totalesSecciones`, `reporteImport`).
        await ciclosRepo.save({
          id: existente.id,
          ...patch,
          updatedAt: new Date(),
        });
        return;
      }

      await ciclosRepo.save(
        ciclosRepo.create({
          usuarioId,
          tarjetaId,
          mesReferencia,
          ...patch,
        }),
      );
    } catch (error: unknown) {
      // Defensa real contra la reimportación concurrente del MISMO usuario
      // (punto 2 de la ronda de fix 1, índice compuesto desde la ronda de
      // fix 3): el `findOne` por hash en `ingest()` es sólo el camino
      // rápido, esto es lo que realmente lo impide bajo carrera.
      if (this.isUniqueViolation(error, HASH_ARCHIVO_CONSTRAINT)) {
        throw new ConflictException(
          `El estado de cuenta (hash ${hashArchivo}) ya fue importado (import concurrente detectado).`,
        );
      }
      throw error;
    }
  }
}
