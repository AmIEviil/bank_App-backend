import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  JwtAuthGuard,
  type JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';
import { EstadosCuentaService } from './estados-cuenta.service';
import { EstadosCuentaImportService } from './estados-cuenta-import.service';
import { IngestTokenGuard } from './guards/ingest-token.guard';
import { IngestEstadoCuentaDto } from './dto/ingest-estado-cuenta.dto';
import { ImportEstadoCuentaDto } from './dto/import-estado-cuenta.dto';
import { UploadedPdfFile } from './estados-cuenta.types';

interface AuthenticatedRequest {
  user: JwtUserPayload;
}

/** Límite de tamaño del PDF subido — CONTRATO.md / task-3-brief.md. */
const MAX_PDF_SIZE_BYTES = 5 * 1024 * 1024;

@Controller('estados-cuenta')
export class EstadosCuentaController {
  constructor(
    private readonly estadosCuentaService: EstadosCuentaService,
    private readonly estadosCuentaImportService: EstadosCuentaImportService,
  ) {}

  /**
   * Endpoint de retorno del worker que parsea el PDF. Protegido por
   * `IngestTokenGuard`, no por JWT — no hay un usuario autenticado en esta
   * request, el `usuarioId` viene del job que el propio backend encoló.
   */
  @Post('ingest')
  @UseGuards(IngestTokenGuard)
  ingest(@Body() dto: IngestEstadoCuentaDto) {
    return this.estadosCuentaService.ingest(dto);
  }

  /**
   * Subida del PDF del estado de cuenta. El archivo NO se guarda en disco:
   * `FileInterceptor` sin `storage` usa `MemoryStorage`, así que sólo vive
   * en `archivo.buffer` durante esta request; el servicio se queda con el
   * hash y encola el base64 a RabbitMQ.
   *
   * `fileFilter` deja `archivo` en `undefined` cuando el mimetype no es
   * `application/pdf` — el 400 correspondiente lo lanza el servicio al ver
   * `archivo` vacío, no este handler.
   *
   * Delega en `EstadosCuentaImportService`, no en `EstadosCuentaService`:
   * ver el comentario de cabecera de ese archivo (límite de 600 líneas).
   */
  @Post('import')
  @HttpCode(202)
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('archivo', {
      limits: { fileSize: MAX_PDF_SIZE_BYTES },
      fileFilter: (_req, file, cb) => {
        cb(null, file.mimetype === 'application/pdf');
      },
    }),
  )
  importEstadoCuenta(
    @Req() req: AuthenticatedRequest,
    @UploadedFile() archivo: UploadedPdfFile | undefined,
    @Body() dto: ImportEstadoCuentaDto,
  ) {
    return this.estadosCuentaImportService.importPdf(
      req.user.sub,
      archivo,
      dto,
    );
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  findMisCiclos(@Req() req: AuthenticatedRequest) {
    return this.estadosCuentaService.findImportedCyclesForUser(req.user.sub);
  }

  @Get('me/:id/diff')
  @UseGuards(JwtAuthGuard)
  findDiff(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.estadosCuentaService.findDiffForUser(req.user.sub, id);
  }
}
