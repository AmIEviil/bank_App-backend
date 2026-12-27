import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Repository } from 'typeorm';
import { CuentaHogar, EstadoCuenta } from './entities/cuenta-hogar.entity';
import { HogarMesConfig } from './entities/hogar-mes-config.entity';
import { ReservaRetiroHogar } from './entities/reserva-retiro-hogar.entity';
import { MovimientoUsoLibre } from './entities/movimiento-uso-libre.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { Reserva } from 'src/mercado-pago/entities/reserva.entity';
import { CiclosFacturacionService } from 'src/ciclos-facturacion/ciclos-facturacion.service';
import { CreditCardProjectionService } from 'src/transactions/credit-card/credit-card-projection.service';
import {
  addMonthsToKey,
  isMonthKey,
  monthKeyDiff,
  toMonthKeyUtc,
} from 'src/transactions/credit-card/credit-card.utils';
import {
  calcularSemanas,
  calcularUsoLibre,
  gastoNeto,
  OrigenTarjeta,
  redondear,
} from './hogar.calculos';
import { OperationType } from 'src/common/enums/operation-type.enum';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { HogarResumen, MovimientoHogar, PersonaUsoLibre } from './hogar.types';
import { CreateCuentaDto } from './dto/create-cuenta.dto';
import { UpdateCuentaDto } from './dto/update-cuenta.dto';
import { UpsertConfigDto } from './dto/upsert-config.dto';
import { CreateRetiroDto } from './dto/create-retiro.dto';
import { CreateMovimientoUsoLibreDto } from './dto/create-movimiento-uso-libre.dto';

@Injectable()
export class HogarService {
  constructor(
    @InjectRepository(CuentaHogar)
    private cuentasRepo: Repository<CuentaHogar>,
    @InjectRepository(HogarMesConfig)
    private configRepo: Repository<HogarMesConfig>,
    @InjectRepository(ReservaRetiroHogar)
    private retirosRepo: Repository<ReservaRetiroHogar>,
    @InjectRepository(MovimientoUsoLibre)
    private movimientosRepo: Repository<MovimientoUsoLibre>,
    @InjectRepository(Transaction)
    private transactionsRepo: Repository<Transaction>,
    @InjectRepository(Reserva)
    private reservasRepo: Repository<Reserva>,
    private ciclosFacturacionService: CiclosFacturacionService,
    private projectionService: CreditCardProjectionService,
  ) {}

  private mesDateRange(mes: string): { start: Date; end: Date } {
    const [year, month] = mes.split('-').map(Number);
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));
    end.setUTCMilliseconds(-1);
    return { start, end };
  }

  private async calcPresupuesto(
    usuarioId: number,
    mes: string,
  ): Promise<{ sueldo: number; abonoKim: number; total: number }> {
    const pm = addMonthsToKey(mes, -1);
    const { start, end } = this.mesDateRange(pm);

    const transactions = await this.transactionsRepo
      .createQueryBuilder('t')
      .leftJoin('t.fuente', 'fuente')
      .where('t.usuario_id = :uid', { uid: usuarioId })
      .andWhere('t.tipoOperacion = :tipo', { tipo: OperationType.INGRESO })
      .andWhere('fuente.tipo != :tc', { tc: DataSourceType.BANCO_CHILE_TC })
      .andWhere('t.fecha >= :start', { start })
      .andWhere('t.fecha <= :end', { end })
      .select(['t.id', 't.nombreComercio', 't.monto'])
      .getMany();

    let sueldo = 0;
    let abonoKim = 0;

    for (const t of transactions) {
      const nombre = t.nombreComercio?.toLowerCase() ?? '';
      const monto = Number(t.monto);
      if (nombre.includes('kabeli internacional')) {
        sueldo += monto;
      } else if (nombre.includes('kimberly') && nombre.includes('torres')) {
        abonoKim += monto;
      }
    }

    return {
      sueldo: Number(sueldo.toFixed(2)),
      abonoKim: Number(abonoKim.toFixed(2)),
      total: Number((sueldo + abonoKim).toFixed(2)),
    };
  }

  /**
   * En el mes M se paga lo facturado en M-1. Manda el PDF; después el monto
   * manual, lo que trajo el crawler y, si aún no se factura, la proyección.
   */
  private async calcTarjetaNacional(
    usuarioId: number,
    mes: string,
    tarjetaManual: number | null,
  ): Promise<{ monto: number; origen: OrigenTarjeta }> {
    const mesFacturado = addMonthsToKey(mes, -1);
    const facturado = await this.ciclosFacturacionService.getMontoFacturado(
      usuarioId,
      mesFacturado,
    );

    if (facturado?.origen === 'pdf') return facturado;
    if (tarjetaManual !== null) {
      return { monto: tarjetaManual, origen: 'manual' };
    }
    if (facturado) return facturado;

    const offset = monthKeyDiff(toMonthKeyUtc(new Date()), mesFacturado);
    if (offset >= 0) {
      const proyeccion = await this.projectionService.getProjectionForUser(
        usuarioId,
        offset + 1,
      );
      const bucket = proyeccion.months.find((m) => m.month === mesFacturado);
      if (bucket) {
        return { monto: bucket.totalCLPConvertido, origen: 'proyeccion' };
      }
    }

    return { monto: 0, origen: 'sin_datos' };
  }

  /** Cuentas del mes; si no tiene, las del último mes anterior que sí. */
  private async resolverCuentas(
    usuarioId: number,
    mes: string,
  ): Promise<{ cuentas: CuentaHogar[]; heredadas: boolean }> {
    const buscar = (filtro: string | null) =>
      this.cuentasRepo.find({
        where: { usuario: { id: usuarioId }, mes: filtro ?? IsNull() },
        order: { orden: 'ASC', id: 'ASC' },
      });

    const propias = await buscar(mes);
    if (propias.length > 0) return { cuentas: propias, heredadas: false };

    const anterior = await this.cuentasRepo.findOne({
      where: { usuario: { id: usuarioId }, mes: LessThan(mes) },
      order: { mes: 'DESC' },
    });
    const cuentas = await buscar(anterior?.mes ?? null);
    return { cuentas, heredadas: cuentas.length > 0 };
  }

  async copiarCuentas(usuarioId: number, mes: string): Promise<CuentaHogar[]> {
    this.assertMes(mes);
    const { cuentas, heredadas } = await this.resolverCuentas(usuarioId, mes);
    if (!heredadas) return cuentas;

    return this.cuentasRepo.save(
      cuentas.map((c) =>
        this.cuentasRepo.create({
          usuario: { id: usuarioId } as any,
          mes,
          nombre: c.nombre,
          monto: c.monto,
          fechaVencimiento: null,
          estado: EstadoCuenta.PENDIENTE,
          orden: c.orden,
        }),
      ),
    );
  }

  private assertMes(mes: unknown): void {
    if (!isMonthKey(mes)) {
      throw new BadRequestException('mes debe tener formato YYYY-MM.');
    }
  }

  private assertMonto(monto: unknown, campo: string): number {
    if (typeof monto !== 'number' || !Number.isFinite(monto)) {
      throw new BadRequestException(`${campo} debe ser un número.`);
    }
    return monto;
  }

  private assertFecha(fecha: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      throw new BadRequestException('fecha debe tener formato YYYY-MM-DD.');
    }
    return fecha;
  }

  private async getOrCreateConfig(
    usuarioId: number,
    mes: string,
  ): Promise<HogarMesConfig> {
    let config = await this.configRepo.findOne({
      where: { usuario: { id: usuarioId }, mes },
    });
    if (!config) {
      // Un mes nuevo parte con la estructura del anterior; los montos propios
      // de cada mes (ingresos y tarjeta) no se arrastran.
      const anterior = await this.configRepo.findOne({
        where: { usuario: { id: usuarioId }, mes: LessThan(mes) },
        order: { mes: 'DESC' },
      });
      config = this.configRepo.create({
        usuario: { id: usuarioId } as any,
        mes,
        ahorroPorcentaje: anterior?.ahorroPorcentaje ?? '10',
        personasCount: anterior?.personasCount ?? 1,
        personasNombres: anterior?.personasNombres ?? ['Persona 1'],
        gastosSemanalesMonto: anterior?.gastosSemanalesMonto ?? null,
        gastosSemanalesSemanas: anterior?.gastosSemanalesSemanas ?? null,
        ingresoManual: null,
        otrosIngresos: [],
        tarjetaManual: null,
        tarjetaInternacional: null,
      });
      await this.configRepo.save(config);
    }
    return config;
  }

  async getResumenHogar(usuarioId: number, mes: string): Promise<HogarResumen> {
    this.assertMes(mes);
    const config = await this.getOrCreateConfig(usuarioId, mes);
    const ingresoManual = this.toNumero(config.ingresoManual);
    const tarjetaManual = this.toNumero(config.tarjetaManual);
    const tarjetaInternacional = this.toNumero(config.tarjetaInternacional);
    const otrosIngresos = config.otrosIngresos ?? [];

    const [detectado, nacional, { cuentas, heredadas }, retiros] =
      await Promise.all([
        ingresoManual === null
          ? this.calcPresupuesto(usuarioId, mes)
          : { sueldo: ingresoManual, abonoKim: 0, total: ingresoManual },
        this.calcTarjetaNacional(usuarioId, mes, tarjetaManual),
        this.resolverCuentas(usuarioId, mes),
        this.retirosRepo.find({
          where: { usuario: { id: usuarioId }, mes },
        }),
      ]);

    const presupuesto = {
      ...detectado,
      otrosIngresos,
      total: redondear(
        otrosIngresos.reduce((total, o) => total + o.monto, detectado.total),
      ),
    };
    const montoTarjeta = redondear(
      nacional.monto + (tarjetaInternacional ?? 0),
    );
    const ahorroPct = Number(config.ahorroPorcentaje);

    const gastosSemanalesMonto = config.gastosSemanalesMonto
      ? Number(config.gastosSemanalesMonto)
      : null;
    const gastosSemanalesSemanas = config.gastosSemanalesSemanas ?? null;
    const totalGastosSemanales =
      gastosSemanalesMonto && gastosSemanalesSemanas
        ? Number((gastosSemanalesMonto * gastosSemanalesSemanas).toFixed(2))
        : 0;

    const totalCuentas = Number(
      cuentas.reduce((s, c) => s + Number(c.monto), 0).toFixed(2),
    );
    const totalReservas = Number(
      retiros.reduce((s, r) => s + Number(r.montoRetiro), 0).toFixed(2),
    );

    const { ahorro, usoLibre: usoLibreTotal } = calcularUsoLibre({
      presupuesto: presupuesto.total,
      ahorroPorcentaje: ahorroPct,
      tarjeta: montoTarjeta,
      cuentas: totalCuentas,
      gastosSemanales: totalGastosSemanales,
      reservas: totalReservas,
    });

    const personasCount = config.personasCount;
    const usoLibrePorPersona =
      personasCount > 0
        ? Number((usoLibreTotal / personasCount).toFixed(2))
        : 0;

    const movimientosAll = await this.listMovimientosUsoLibre(usuarioId, mes);
    const toMovimiento = (m: MovimientoUsoLibre): MovimientoHogar => ({
      id: m.id,
      descripcion: m.descripcion,
      monto: Number(m.monto),
      tipoOperacion: m.tipoOperacion,
      fecha: m.fecha,
    });
    const movimientosCasa = movimientosAll
      .filter((m) => m.personaIndex === null)
      .map(toMovimiento);

    const nombres = config.personasNombres?.length
      ? config.personasNombres
      : Array.from({ length: personasCount }, (_, i) => `Persona ${i + 1}`);

    const personas: PersonaUsoLibre[] = Array.from(
      { length: personasCount },
      (_, i) => {
        const movimientos = movimientosAll
          .filter((m) => m.personaIndex === i)
          .map(toMovimiento);
        return {
          index: i,
          nombre: nombres[i] ?? `Persona ${i + 1}`,
          presupuesto: usoLibrePorPersona,
          movimientos,
          totalGastado: gastoNeto(
            movimientos.filter((m) => m.tipoOperacion === OperationType.GASTO),
          ),
          disponible: redondear(usoLibrePorPersona - gastoNeto(movimientos)),
        };
      },
    );

    return {
      mes,
      presupuesto,
      config: {
        ahorroPorcentaje: ahorroPct,
        personasCount,
        personasNombres: nombres,
        gastosSemanalesMonto,
        gastosSemanalesSemanas,
        ingresoManual,
        otrosIngresos,
        tarjetaManual,
        tarjetaInternacional,
      },
      montoTarjeta,
      tarjeta: {
        nacional: nacional.monto,
        internacional: tarjetaInternacional ?? 0,
        origen: nacional.origen,
      },
      cuentas: cuentas.map((c) => ({
        id: c.id,
        nombre: c.nombre,
        monto: Number(c.monto),
        fechaVencimiento: c.fechaVencimiento,
        estado: c.estado,
        orden: c.orden,
      })),
      cuentasHeredadas: heredadas,
      totalCuentas,
      retiros: retiros.map((r) => ({
        id: r.id,
        reservaId: r.reserva?.id,
        reservaNombre: r.reserva?.nombre ?? '',
        montoRetiro: Number(r.montoRetiro),
        descripcion: r.descripcion ?? null,
      })),
      totalReservas,
      ahorro,
      totalGastosSemanales,
      usoLibreTotal,
      usoLibrePorPersona,
      personas,
      casa: {
        semanas: calcularSemanas(
          mes,
          gastosSemanalesSemanas ?? 0,
          gastosSemanalesMonto ?? 0,
          movimientosCasa,
        ),
        movimientos: movimientosCasa,
      },
    };
  }

  private toNumero(valor: string | null | undefined): number | null {
    return valor === null || valor === undefined ? null : Number(valor);
  }

  async upsertConfig(
    usuarioId: number,
    mes: string,
    dto: UpsertConfigDto,
  ): Promise<HogarMesConfig> {
    this.assertMes(mes);
    const config = await this.getOrCreateConfig(usuarioId, mes);

    if (dto.ahorroPorcentaje !== undefined)
      config.ahorroPorcentaje = String(dto.ahorroPorcentaje);
    if (dto.personasCount !== undefined)
      config.personasCount = dto.personasCount;
    if (dto.personasNombres !== undefined)
      config.personasNombres = dto.personasNombres;
    if (dto.gastosSemanalesMonto !== undefined)
      config.gastosSemanalesMonto =
        dto.gastosSemanalesMonto !== null
          ? String(dto.gastosSemanalesMonto)
          : null;
    if (dto.gastosSemanalesSemanas !== undefined)
      config.gastosSemanalesSemanas = dto.gastosSemanalesSemanas ?? null;
    for (const campo of [
      'ingresoManual',
      'tarjetaManual',
      'tarjetaInternacional',
    ] as const) {
      const valor = dto[campo];
      if (valor !== undefined)
        config[campo] =
          valor === null ? null : String(this.assertMonto(valor, campo));
    }
    if (dto.otrosIngresos !== undefined) {
      if (!Array.isArray(dto.otrosIngresos))
        throw new BadRequestException('otrosIngresos debe ser una lista.');
      config.otrosIngresos = dto.otrosIngresos.map((o) => ({
        nombre: String(o?.nombre ?? '').slice(0, 120),
        monto: this.assertMonto(o?.monto, 'otrosIngresos.monto'),
      }));
    }

    return this.configRepo.save(config);
  }

  async listCuentas(usuarioId: number): Promise<CuentaHogar[]> {
    return this.cuentasRepo.find({
      where: { usuario: { id: usuarioId } },
      order: { orden: 'ASC', id: 'ASC' },
    });
  }

  async createCuenta(
    usuarioId: number,
    dto: CreateCuentaDto,
  ): Promise<CuentaHogar> {
    if (dto.mes) this.assertMes(dto.mes);
    const cuenta = this.cuentasRepo.create({
      usuario: { id: usuarioId } as any,
      mes: dto.mes ?? null,
      nombre: dto.nombre,
      monto: String(dto.monto),
      fechaVencimiento: dto.fechaVencimiento
        ? this.assertFecha(dto.fechaVencimiento)
        : null,
      estado: dto.estado ?? EstadoCuenta.PENDIENTE,
      orden: dto.orden ?? 0,
    });
    return this.cuentasRepo.save(cuenta);
  }

  async updateCuenta(
    usuarioId: number,
    id: number,
    dto: UpdateCuentaDto,
  ): Promise<CuentaHogar> {
    const cuenta = await this.cuentasRepo.findOne({
      where: { id },
      relations: { usuario: true },
    });
    if (!cuenta) throw new NotFoundException('Cuenta no encontrada');
    if (cuenta.usuario.id !== usuarioId) throw new ForbiddenException();

    if (dto.nombre !== undefined) cuenta.nombre = dto.nombre;
    if (dto.monto !== undefined) cuenta.monto = String(dto.monto);
    if (dto.fechaVencimiento !== undefined)
      cuenta.fechaVencimiento = dto.fechaVencimiento
        ? this.assertFecha(dto.fechaVencimiento)
        : null;
    if (dto.estado !== undefined) cuenta.estado = dto.estado;
    if (dto.orden !== undefined) cuenta.orden = dto.orden;

    return this.cuentasRepo.save(cuenta);
  }

  async deleteCuenta(usuarioId: number, id: number): Promise<void> {
    const cuenta = await this.cuentasRepo.findOne({
      where: { id },
      relations: { usuario: true },
    });
    if (!cuenta) throw new NotFoundException('Cuenta no encontrada');
    if (cuenta.usuario.id !== usuarioId) throw new ForbiddenException();
    await this.cuentasRepo.remove(cuenta);
  }

  async createRetiro(
    usuarioId: number,
    dto: CreateRetiroDto,
  ): Promise<ReservaRetiroHogar> {
    const reserva = await this.reservasRepo.findOne({
      where: { id: dto.reservaId, usuario: { id: usuarioId } },
    });
    if (!reserva) throw new NotFoundException('Reserva no encontrada');

    const retiro = this.retirosRepo.create({
      usuario: { id: usuarioId } as any,
      mes: dto.mes,
      reserva,
      montoRetiro: String(dto.montoRetiro),
      descripcion: dto.descripcion ?? null,
    });
    return this.retirosRepo.save(retiro);
  }

  async deleteRetiro(usuarioId: number, id: number): Promise<void> {
    const retiro = await this.retirosRepo.findOne({
      where: { id },
      relations: { usuario: true },
    });
    if (!retiro) throw new NotFoundException('Retiro no encontrado');
    if (retiro.usuario.id !== usuarioId) throw new ForbiddenException();
    await this.retirosRepo.remove(retiro);
  }

  async listMovimientosUsoLibre(
    usuarioId: number,
    mes: string,
  ): Promise<MovimientoUsoLibre[]> {
    return this.movimientosRepo.find({
      where: { usuario: { id: usuarioId }, mes },
      order: { fecha: 'DESC', createdAt: 'DESC' },
    });
  }

  async createMovimientoUsoLibre(
    usuarioId: number,
    dto: CreateMovimientoUsoLibreDto,
  ): Promise<MovimientoUsoLibre> {
    this.assertMes(dto.mes);
    const fecha = dto.fecha
      ? this.assertFecha(dto.fecha)
      : new Date().toLocaleDateString('en-CA', {
          timeZone: 'America/Santiago',
        });
    if (!fecha.startsWith(dto.mes))
      throw new BadRequestException('fecha debe pertenecer al mes indicado.');
    const mov = this.movimientosRepo.create({
      usuario: { id: usuarioId } as any,
      mes: dto.mes,
      personaIndex: dto.personaIndex ?? null,
      descripcion: dto.descripcion,
      monto: String(this.assertMonto(dto.monto, 'monto')),
      tipoOperacion: dto.tipoOperacion ?? OperationType.GASTO,
      fecha,
    });
    return this.movimientosRepo.save(mov);
  }

  async deleteMovimientoUsoLibre(usuarioId: number, id: number): Promise<void> {
    const mov = await this.movimientosRepo.findOne({
      where: { id },
      relations: { usuario: true },
    });
    if (!mov) throw new NotFoundException('Movimiento no encontrado');
    if (mov.usuario.id !== usuarioId) throw new ForbiddenException();
    await this.movimientosRepo.remove(mov);
  }

  async getReservasDisponibles(usuarioId: number): Promise<Reserva[]> {
    return this.reservasRepo.find({
      where: { usuario: { id: usuarioId } },
      order: { nombre: 'ASC' },
    });
  }
}
