import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { createHash } from 'node:crypto';
import { EstadosCuentaImportService } from './estados-cuenta-import.service';
import { RabbitMqService } from 'src/rabbit-mq/rabbit-mq.service';
import { ImportEstadoCuentaDto } from './dto/import-estado-cuenta.dto';
import { UploadedPdfFile } from './estados-cuenta.types';

/**
 * `POST /api/estados-cuenta/import` — subida del PDF (Tarea 3). Se
 * instancian `EstadosCuentaImportService` y `RabbitMqService` directamente,
 * con repositorios y `ClientProxy` mockeados: no se levanta Nest completo ni
 * hay infraestructura real (ver task-3-brief.md "Tests").
 *
 * El mimetype inválido se prueba a nivel de servicio, no de
 * `FileInterceptor`: `fileFilter` deja `archivo` en `undefined` cuando el
 * mimetype no calza (ver el controller), así que ese caso es
 * `importPdf(usuarioId, undefined, dto)`.
 */
describe('EstadosCuentaImportService.importPdf (subida de PDF)', () => {
  const buildArchivo = (
    contenido = 'contenido de prueba',
  ): UploadedPdfFile => ({
    fieldname: 'archivo',
    originalname: 'estado.pdf',
    encoding: '7bit',
    mimetype: 'application/pdf',
    size: Buffer.byteLength(contenido),
    buffer: Buffer.from(contenido),
  });

  interface ServiceHarness {
    service: EstadosCuentaImportService;
    ciclosRepo: { findOne: jest.Mock };
    tarjetasRepo: { findOne: jest.Mock };
    pdfClient: { emit: jest.Mock };
  }

  const buildService = (
    overrides: {
      ciclosRepo?: { findOne: jest.Mock };
      tarjetasRepo?: { findOne: jest.Mock };
    } = {},
  ): ServiceHarness => {
    const ciclosRepo =
      overrides.ciclosRepo ?? { findOne: jest.fn().mockResolvedValue(null) };
    const tarjetasRepo =
      overrides.tarjetasRepo ?? { findOne: jest.fn().mockResolvedValue(null) };

    const bancoChileClient = { emit: jest.fn() } as unknown as ClientProxy;
    const pdfClient = { emit: jest.fn() };
    const rabbitMq = new RabbitMqService(
      bancoChileClient,
      pdfClient as unknown as ClientProxy,
    );

    const service = new EstadosCuentaImportService(
      ciclosRepo as any,
      tarjetasRepo as any,
      rabbitMq,
    );

    return { service, ciclosRepo, tarjetasRepo, pdfClient };
  };

  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('1. rechaza con 400 cuando fileFilter dejó el archivo en undefined (mimetype != application/pdf)', async () => {
    const { service, pdfClient } = buildService();
    const dto: ImportEstadoCuentaDto = {};

    await expect(service.importPdf(1, undefined, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(pdfClient.emit).not.toHaveBeenCalled();
  });

  it('2. rechaza con 409 cuando el hash ya fue importado y NO emite a la cola', async () => {
    const ciclosRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 5, mesReferencia: '2026-07' }),
    };
    const { service, pdfClient } = buildService({ ciclosRepo });

    await expect(
      service.importPdf(1, buildArchivo(), {}),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(pdfClient.emit).not.toHaveBeenCalled();
  });

  it('3. rechaza con 404 cuando tarjetaId no pertenece al usuario del JWT', async () => {
    const tarjetasRepo = { findOne: jest.fn().mockResolvedValue(null) };
    const { service, pdfClient } = buildService({ tarjetasRepo });

    await expect(
      service.importPdf(1, buildArchivo(), { tarjetaId: '99' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tarjetasRepo.findOne).toHaveBeenCalledWith({
      where: { id: 99, usuario: { id: 1 } },
    });
    expect(pdfClient.emit).not.toHaveBeenCalled();
  });

  it('4. el mensaje emitido a la cola tiene exactamente la forma de CONTRATO.md §3', async () => {
    const tarjetasRepo = { findOne: jest.fn().mockResolvedValue({ id: 7 }) };
    const { service, pdfClient } = buildService({ tarjetasRepo });
    const archivo = buildArchivo('contenido-pdf-de-prueba');
    const hashEsperado = createHash('sha256')
      .update(archivo.buffer)
      .digest('hex');

    const resultado = await service.importPdf(3, archivo, {
      tarjetaId: '7',
      password: 'clave-secreta',
    });

    expect(resultado).toEqual({ jobId: expect.any(String), ciclo: null });
    expect(pdfClient.emit).toHaveBeenCalledTimes(1);

    const [pattern, data] = pdfClient.emit.mock.calls[0];
    expect(pattern).toBe('procesar_estado_cuenta');
    expect(data).toEqual({
      jobId: resultado.jobId,
      usuarioId: 3,
      tarjetaId: 7,
      hashArchivo: hashEsperado,
      password: 'clave-secreta',
      archivoBase64: archivo.buffer.toString('base64'),
    });
  });

  it('4b. tarjetaId y password ausentes se emiten como null, no undefined', async () => {
    const { service, pdfClient } = buildService();
    const archivo = buildArchivo();

    await service.importPdf(9, archivo, {});

    const [, data] = pdfClient.emit.mock.calls[0];
    expect(data.tarjetaId).toBeNull();
    expect(data.password).toBeNull();
  });

  it('5. el log del encolado no contiene archivoBase64 ni password', async () => {
    const tarjetasRepo = { findOne: jest.fn().mockResolvedValue({ id: 7 }) };
    const { service } = buildService({ tarjetasRepo });
    const archivo = buildArchivo(
      'contenido-secreto-del-pdf-que-no-debe-logearse',
    );
    const password = 'password-super-secreta-que-no-debe-logearse';

    await service.importPdf(3, archivo, { tarjetaId: '7', password });

    const base64 = archivo.buffer.toString('base64');
    const loggedText = logSpy.mock.calls
      .map((call) => JSON.stringify(call))
      .join('\n');

    expect(logSpy).toHaveBeenCalled();
    expect(loggedText).not.toContain(base64);
    expect(loggedText).not.toContain(password);
  });
});
