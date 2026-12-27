import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomUUID, createHash } from 'node:crypto';
import { CicloFacturacion } from 'src/ciclos-facturacion/entities/ciclo-facturacion.entity';
import { TarjetaBancaria } from 'src/tarjetas/entities/tarjeta-bancaria.entity';
import { RabbitMqService } from 'src/rabbit-mq/rabbit-mq.service';
import { ImportEstadoCuentaDto } from './dto/import-estado-cuenta.dto';
import {
  ImportEstadoCuentaResponse,
  UploadedPdfFile,
} from './estados-cuenta.types';

/**
 * `POST /import` — subida multipart del PDF del estado de cuenta y encolado
 * a RabbitMQ para que el worker Python lo parsee. Separado de
 * `EstadosCuentaService` (reconciliación de `/ingest`) sólo para no superar
 * el límite de 600 líneas por archivo (CLAUDE.md "File size") — misma
 * responsabilidad de módulo, sin dependencia cruzada: este servicio no toca
 * transacciones ni reconciliación.
 */
@Injectable()
export class EstadosCuentaImportService {
  private readonly logger = new Logger(EstadosCuentaImportService.name);

  constructor(
    @InjectRepository(CicloFacturacion)
    private readonly ciclosRepo: Repository<CicloFacturacion>,
    @InjectRepository(TarjetaBancaria)
    private readonly tarjetasRepo: Repository<TarjetaBancaria>,
    private readonly rabbitMq: RabbitMqService,
  ) {}

  /**
   * Recibe el PDF por multipart, lo encola a RabbitMQ para que el worker lo
   * parsee, y responde de inmediato. El archivo NO se guarda en disco ni en
   * base: sólo su hash y, en la cola, su base64 (que el worker consume y
   * descarta). Orden de las guardas — CONTRATO.md §3 y task-3-brief.md
   * "Endpoint de subida":
   *
   * 1. `archivo` vacío (fileFilter rechazó el mimetype) → 400.
   * 2. Hash ya importado → 409, camino rápido antes de gastar un viaje por
   *    la cola (la defensa real sigue siendo el índice único de `ingest`,
   *    ver `EstadosCuentaService.upsertCiclo`).
   * 3. `tarjetaId` que no es del usuario del JWT → 404.
   *
   * El `usuarioId` viene siempre del JWT (`req.user.sub` en el controller),
   * nunca del body — a diferencia de `/ingest`, acá sí hay un usuario
   * autenticado en la request.
   */
  async importPdf(
    usuarioId: number,
    archivo: UploadedPdfFile | undefined,
    dto: ImportEstadoCuentaDto,
  ): Promise<ImportEstadoCuentaResponse> {
    if (!archivo) {
      throw new BadRequestException(
        'El archivo es obligatorio y debe ser un PDF (application/pdf).',
      );
    }

    const tarjetaId = this.parseTarjetaId(dto.tarjetaId);
    const hashArchivo = createHash('sha256')
      .update(archivo.buffer)
      .digest('hex');

    // Camino rápido, no la única defensa — mismo criterio que en
    // `EstadosCuentaService.ingest()`: el índice único parcial compuesto
    // sobre `(usuario_id, hash_archivo)` es lo que realmente impide la
    // reimportación bajo carrera. Filtrado por `usuarioId` (ronda de fix 3,
    // punto 2): los estados de cuenta son personales — sin este filtro, el
    // mismo PDF importado por otro usuario bloquearía a éste sin
    // explicación posible, y de paso le filtraría que ese archivo exacto ya
    // lo importó "alguien más".
    const existente = await this.ciclosRepo.findOne({
      where: { hashArchivo, usuarioId },
    });
    if (existente) {
      throw new ConflictException(
        `El estado de cuenta (hash ${hashArchivo}) ya fue importado como ciclo ${existente.mesReferencia}.`,
      );
    }

    if (tarjetaId !== null) {
      const tarjeta = await this.tarjetasRepo.findOne({
        where: { id: tarjetaId, usuario: { id: usuarioId } },
      });
      if (!tarjeta) {
        throw new NotFoundException(
          `La tarjeta ${tarjetaId} no existe o no pertenece al usuario.`,
        );
      }
    }

    const jobId = randomUUID();

    this.rabbitMq.emitirProcesarEstadoCuenta({
      jobId,
      usuarioId,
      tarjetaId,
      hashArchivo,
      password: dto.password || null,
      archivoBase64: archivo.buffer.toString('base64'),
    });

    this.logger.log(
      `Import de estado de cuenta encolado jobId=${jobId} usuario=${usuarioId} ` +
        `tarjetaId=${tarjetaId ?? 'auto'} hash=${hashArchivo}`,
    );

    // El ciclo todavía no se conoce: lo determina el parser del worker al
    // leer la fecha del estado de cuenta. No se infiere del mes actual.
    return { jobId, ciclo: null };
  }

  /**
   * `tarjetaId` llega como `string` (o vacío/ausente) desde un campo de
   * `multipart/form-data`. `undefined`/`''` significa "no vino" → se
   * resuelve por `ultimos4` más adelante, en `/ingest`; acá en `/import`
   * sólo importa la propiedad, así que un valor ausente es simplemente "sin
   * filtrar".
   */
  private parseTarjetaId(raw: string | undefined): number | null {
    if (raw === undefined || raw === null || raw.trim() === '') {
      return null;
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new BadRequestException('tarjetaId debe ser un entero positivo.');
    }
    return parsed;
  }
}
