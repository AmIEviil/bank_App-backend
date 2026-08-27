import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CuentaHogar, EstadoCuenta } from './entities/cuenta-hogar.entity';
import { HogarMesConfig } from './entities/hogar-mes-config.entity';
import { ReservaRetiroHogar } from './entities/reserva-retiro-hogar.entity';
import { MovimientoUsoLibre } from './entities/movimiento-uso-libre.entity';
import { Transaction } from 'src/transactions/entities/transaction.entity';
import { Reserva } from 'src/mercado-pago/entities/reserva.entity';
import { TransactionsService } from 'src/transactions/transactions.service';
import { OperationType } from 'src/common/enums/operation-type.enum';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { CreateCuentaDto } from './dto/create-cuenta.dto';
import { UpdateCuentaDto } from './dto/update-cuenta.dto';
import { UpsertConfigDto } from './dto/upsert-config.dto';
import { CreateRetiroDto } from './dto/create-retiro.dto';
import { CreateMovimientoUsoLibreDto } from './dto/create-movimiento-uso-libre.dto';

export interface PersonaUsoLibre {
  index: number;
  nombre: string;
  presupuesto: number;
  movimientos: Array<{
    id: number;
    descripcion: string;
    monto: number;
    tipoOperacion: OperationType;
    fecha: string;
  }>;
  totalGastado: number;
  disponible: number;
}

export interface HogarResumen {
  mes: string;
  presupuesto: {
    sueldo: number;
    abonoKim: number;
    total: number;
  };
  config: {
    ahorroPorcentaje: number;
    personasCount: number;
    personasNombres: string[];
    gastosSemanalesMonto: number | null;
    gastosSemanalesSemanas: number | null;
  };
  montoTarjeta: number;
  cuentas: Array<{
    id: number;
    nombre: string;
    monto: number;
    fechaVencimiento: string | null;
    estado: EstadoCuenta;
    orden: number;
  }>;
  totalCuentas: number;
  retiros: Array<{
    id: number;
    reservaId: number;
    reservaNombre: string;
    montoRetiro: number;
    descripcion: string | null;
  }>;
  totalReservas: number;
  ahorro: number;
  totalGastosSemanales: number;
  usoLibreTotal: number;
  usoLibrePorPersona: number;
  personas: PersonaUsoLibre[];
}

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
    private transactionsService: TransactionsService,
  ) {}

  private prevMes(mes: string): string {
    const [year, month] = mes.split('-').map(Number);
    const d = new Date(year, month - 2, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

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
    const pm = this.prevMes(mes);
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

  private async calcMontoTarjeta(usuarioId: number): Promise<number> {
    const overview =
      await this.transactionsService.getCreditCardOverviewByUser(usuarioId);
    const total = overview.summaries.reduce((sum, s) => {
      if (s.currency === 'CLP') {
        return sum + s.billedCurrentMonth;
      }
      return sum;
    }, 0);
    return Number(total.toFixed(2));
  }

  private async getOrCreateConfig(
    usuarioId: number,
    mes: string,
  ): Promise<HogarMesConfig> {
    let config = await this.configRepo.findOne({
      where: { usuario: { id: usuarioId }, mes },
    });
    if (!config) {
      config = this.configRepo.create({
        usuario: { id: usuarioId } as any,
        mes,
        ahorroPorcentaje: '10',
        personasCount: 1,
        personasNombres: ['Persona 1'],
        gastosSemanalesMonto: null,
        gastosSemanalesSemanas: null,
      });
      await this.configRepo.save(config);
    }
    return config;
  }

  async getResumenHogar(usuarioId: number, mes: string): Promise<HogarResumen> {
    const [presupuesto, config, montoTarjeta, cuentas, retiros] =
      await Promise.all([
        this.calcPresupuesto(usuarioId, mes),
        this.getOrCreateConfig(usuarioId, mes),
        this.calcMontoTarjeta(usuarioId),
        this.cuentasRepo.find({
          where: { usuario: { id: usuarioId } },
          order: { orden: 'ASC', id: 'ASC' },
        }),
        this.retirosRepo.find({
          where: { usuario: { id: usuarioId }, mes },
        }),
      ]);

    const ahorroPct = Number(config.ahorroPorcentaje);
    const ahorro = Number(((presupuesto.total * ahorroPct) / 100).toFixed(2));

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

    const usoLibreTotal = Number(
      (
        presupuesto.total -
        ahorro -
        montoTarjeta -
        totalCuentas -
        totalGastosSemanales -
        totalReservas
      ).toFixed(2),
    );

    const personasCount = config.personasCount;
    const usoLibrePorPersona =
      personasCount > 0
        ? Number((usoLibreTotal / personasCount).toFixed(2))
        : 0;

    const movimientosAll = await this.movimientosRepo.find({
      where: { usuario: { id: usuarioId }, mes },
      order: { fecha: 'DESC', createdAt: 'DESC' },
    });

    const nombres = config.personasNombres?.length
      ? config.personasNombres
      : Array.from({ length: personasCount }, (_, i) => `Persona ${i + 1}`);

    const personas: PersonaUsoLibre[] = Array.from(
      { length: personasCount },
      (_, i) => {
        const movs = movimientosAll.filter((m) => m.personaIndex === i);
        const totalGastado = Number(
          movs
            .filter((m) => m.tipoOperacion === OperationType.GASTO)
            .reduce((s, m) => s + Number(m.monto), 0)
            .toFixed(2),
        );
        const totalIngresado = Number(
          movs
            .filter((m) => m.tipoOperacion === OperationType.INGRESO)
            .reduce((s, m) => s + Number(m.monto), 0)
            .toFixed(2),
        );
        return {
          index: i,
          nombre: nombres[i] ?? `Persona ${i + 1}`,
          presupuesto: usoLibrePorPersona,
          movimientos: movs.map((m) => ({
            id: m.id,
            descripcion: m.descripcion,
            monto: Number(m.monto),
            tipoOperacion: m.tipoOperacion,
            fecha: m.fecha instanceof Date ? m.fecha.toISOString() : m.fecha,
          })),
          totalGastado,
          disponible: Number(
            (usoLibrePorPersona - totalGastado + totalIngresado).toFixed(2),
          ),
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
      },
      montoTarjeta,
      cuentas: cuentas.map((c) => ({
        id: c.id,
        nombre: c.nombre,
        monto: Number(c.monto),
        fechaVencimiento: c.fechaVencimiento
          ? c.fechaVencimiento instanceof Date
            ? c.fechaVencimiento.toISOString().split('T')[0]
            : String(c.fechaVencimiento)
          : null,
        estado: c.estado,
        orden: c.orden,
      })),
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
    };
  }

  async upsertConfig(
    usuarioId: number,
    mes: string,
    dto: UpsertConfigDto,
  ): Promise<HogarMesConfig> {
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
    const cuenta = this.cuentasRepo.create({
      usuario: { id: usuarioId } as any,
      nombre: dto.nombre,
      monto: String(dto.monto),
      fechaVencimiento: dto.fechaVencimiento
        ? new Date(dto.fechaVencimiento)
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
        ? new Date(dto.fechaVencimiento)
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
    const mov = this.movimientosRepo.create({
      usuario: { id: usuarioId } as any,
      mes: dto.mes,
      personaIndex: dto.personaIndex,
      descripcion: dto.descripcion,
      monto: String(dto.monto),
      tipoOperacion: dto.tipoOperacion ?? OperationType.GASTO,
      fecha: dto.fecha ? new Date(dto.fecha) : new Date(),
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
