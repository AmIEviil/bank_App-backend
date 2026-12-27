import { UnprocessableEntityException } from '@nestjs/common';
import { EstadosCuentaService } from './estados-cuenta.service';
import type { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';
import {
  IngestEstadoCuentaPayload,
  ResumenEstadoCuenta,
} from './estados-cuenta.types';

/**
 * SHA-256 real (hex, 64 caracteres). `validateIngestPayloadShape` exige esa
 * forma desde la ronda de fix final (R27): un `'hash-abc'` cualquiera ya no
 * pasa la validación de forma del endpoint.
 */
const HASH_ARCHIVO_VALIDO =
  'fc154fcecd48e18ffad3025d98fce3614332e17ba8f328b1fe8bab5ec684a508';

/**
 * `POST /estados-cuenta/ingest` — rutas de rechazo (fix ronda 3, punto 1).
 *
 * Antes de este fix, un checksum roto, una tarjeta sin resolver o un hash
 * repetido lanzaban una excepción sin avisar por socket. El frontend (Tarea
 * 5) sube el PDF, recibe `202`, entra en "procesando" y se queda ahí — su
 * único rescate es un timeout de dos minutos. Estos tests verifican que
 * `EstadosCuentaService.ingest` notifica por socket ANTES de lanzar, para
 * las dos rutas de rechazo más comunes: checksum y tarjeta.
 *
 * Se instancia `EstadosCuentaService` directamente con los repositorios y el
 * gateway mockeados — mismo patrón (sin `TestingModule`, sin DB real) que ya
 * usa `estados-cuenta.upload.spec.ts` para `EstadosCuentaImportService`.
 * `typeOrmDataSource`/`transactionsRepo`/`dataSourcesRepo`/`usersRepo` no se
 * llegan a usar en estas dos rutas (ambas lanzan antes de abrir la
 * transacción), así que van como stubs vacíos.
 */
describe('EstadosCuentaService.ingest — notifica antes de lanzar en rutas de rechazo', () => {
  interface ServiceHarness {
    service: EstadosCuentaService;
    notificaciones: { notificarEstadoCuentaProcesado: jest.Mock };
  }

  const buildService = (
    overrides: {
      ciclosRepo?: { findOne: jest.Mock };
      tarjetasRepo?: { findOne: jest.Mock; find: jest.Mock };
    } = {},
  ): ServiceHarness => {
    const ciclosRepo =
      overrides.ciclosRepo ?? { findOne: jest.fn().mockResolvedValue(null) };
    const tarjetasRepo =
      overrides.tarjetasRepo ??
      ({
        findOne: jest.fn().mockResolvedValue(null),
        find: jest.fn().mockResolvedValue([]),
      } as { findOne: jest.Mock; find: jest.Mock });
    const notificaciones = { notificarEstadoCuentaProcesado: jest.fn() };

    const service = new EstadosCuentaService(
      {} as any, // typeOrmDataSource — no se alcanza en estas rutas de rechazo
      ciclosRepo as any,
      {} as any, // transactionsRepo
      {} as any, // dataSourcesRepo
      {} as any, // usersRepo
      tarjetasRepo as any,
      notificaciones as unknown as NotificacionesGateway,
    );

    return { service, notificaciones };
  };

  const buildResumen = (
    overrides: Partial<ResumenEstadoCuenta> = {},
  ): ResumenEstadoCuenta => ({
    emisor: 'Banco de Chile',
    producto: 'Visa Nacional',
    tarjeta: 'XXXX XXX0 0000 0000',
    ultimos4: '0000',
    fechaEstadoCuenta: '2026-08-21',
    periodoFacturado: { desde: '2026-07-24', hasta: '2026-08-21' },
    pagarHasta: '2026-09-07',
    proximoPeriodo: { desde: '2026-08-22', hasta: '2026-09-22' },
    montoTotalFacturado: 1000108,
    montoMinimo: 90008,
    cupos: {
      total: 7620000,
      utilizado: 4984161,
      disponible: 2635839,
      avanceEfectivoTotal: 7239000,
      avanceEfectivoUtilizado: 2238972,
    },
    proyeccionBanco: {},
    totalesSecciones: {},
    checksum: { calculado: 1000108, declarado: 1000108, ok: true },
    ...overrides,
  });

  const buildPayload = (
    overrides: Partial<IngestEstadoCuentaPayload> = {},
  ): IngestEstadoCuentaPayload => ({
    jobId: 'job-1',
    usuarioId: 42,
    tarjetaId: null,
    hashArchivo: HASH_ARCHIVO_VALIDO,
    resumen: buildResumen(),
    movimientos: [],
    ...overrides,
  });

  it('checksum roto: notifica por socket al usuario y lanza 422', async () => {
    const { service, notificaciones } = buildService();
    const payload = buildPayload({
      resumen: buildResumen({
        checksum: { calculado: 1000100, declarado: 1000108, ok: false },
      }),
    });

    await expect(service.ingest(payload)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );

    expect(notificaciones.notificarEstadoCuentaProcesado).toHaveBeenCalledTimes(
      1,
    );
    const [usuarioIdNotificado, evento] =
      notificaciones.notificarEstadoCuentaProcesado.mock.calls[0];
    expect(usuarioIdNotificado).toBe(42);
    expect(evento).toEqual({ error: expect.any(String), jobId: 'job-1' });
  });

  it('tarjeta sin resolver (cero coincidencias): notifica por socket al usuario y lanza 422', async () => {
    const { service, notificaciones } = buildService();
    const payload = buildPayload(); // sin tarjetaId, tarjetasRepo.find → []

    await expect(service.ingest(payload)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );

    expect(notificaciones.notificarEstadoCuentaProcesado).toHaveBeenCalledTimes(
      1,
    );
    const [usuarioIdNotificado, evento] =
      notificaciones.notificarEstadoCuentaProcesado.mock.calls[0];
    expect(usuarioIdNotificado).toBe(42);
    expect(evento).toEqual({ error: expect.any(String), jobId: 'job-1' });
  });

  it('usuarioId ausente: lanza SIN notificar (no hay a quién avisar)', async () => {
    const { service, notificaciones } = buildService();
    const payload = { ...buildPayload(), usuarioId: undefined } as any;

    await expect(service.ingest(payload)).rejects.toThrow(
      'usuarioId es obligatorio.',
    );
    expect(notificaciones.notificarEstadoCuentaProcesado).not.toHaveBeenCalled();
  });

  it('hash ya importado por el mismo usuario: notifica y lanza 409, y el findOne se filtra por usuarioId', async () => {
    const ciclosRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 9, mesReferencia: '2026-07' }),
    };
    const { service, notificaciones } = buildService({ ciclosRepo });
    const payload = buildPayload();

    await expect(service.ingest(payload)).rejects.toBeInstanceOf(Error);

    expect(ciclosRepo.findOne).toHaveBeenCalledWith({
      where: { hashArchivo: HASH_ARCHIVO_VALIDO, usuarioId: 42 },
    });
    expect(notificaciones.notificarEstadoCuentaProcesado).toHaveBeenCalledTimes(
      1,
    );
  });

  /**
   * Validación de forma del body (ronda de fix final, R27).
   *
   * `/ingest` no puede verificar la procedencia del `jobId`: se genera en
   * `estados-cuenta-import.service.ts`, se publica a la cola y no se
   * persiste. La única autoridad del endpoint es el token de ingesta. Lo que
   * sí se puede es exigir la forma exacta de cada campo y achicar la
   * superficie.
   */
  describe('validación de forma del payload', () => {
    it('rechaza un hashArchivo que no es hex de 64 caracteres', async () => {
      const { service } = buildService();
      const payload = buildPayload({ hashArchivo: 'hash-abc' });

      await expect(service.ingest(payload)).rejects.toThrow(
        'hashArchivo debe ser un SHA-256 en hexadecimal (64 caracteres).',
      );
    });

    it('rechaza un hashArchivo hex pero de largo equivocado', async () => {
      const { service } = buildService();
      const payload = buildPayload({
        hashArchivo: HASH_ARCHIVO_VALIDO.slice(0, 63),
      });

      await expect(service.ingest(payload)).rejects.toThrow('hashArchivo');
    });

    it('rechaza un usuarioId no entero o no positivo', async () => {
      const { service } = buildService();

      for (const usuarioId of [0, -3, 4.2]) {
        await expect(
          service.ingest(buildPayload({ usuarioId })),
        ).rejects.toThrow('usuarioId debe ser un entero positivo.');
      }
    });

    it('rechaza movimientos que no son un arreglo', async () => {
      const { service } = buildService();
      const payload = {
        ...buildPayload(),
        movimientos: { '0': 'no soy un arreglo' },
      } as unknown as IngestEstadoCuentaPayload;

      await expect(service.ingest(payload)).rejects.toThrow(
        'movimientos debe ser un arreglo.',
      );
    });
  });
});
