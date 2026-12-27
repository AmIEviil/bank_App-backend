import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from 'src/users/entities/user.entity';
import { TarjetaBancaria } from 'src/tarjetas/entities/tarjeta-bancaria.entity';
import type { JwtUserPayload } from 'src/security/guards/jwt-auth.guard';
import { isMonthKey } from 'src/transactions/credit-card/credit-card.utils';
import {
  CargoProgramado,
  CargoProgramadoMoneda,
  CargoProgramadoTipo,
} from './entities/cargo-programado.entity';
import { CreateCargoProgramadoDto } from './dto/create-cargo-programado.dto';
import { UpdateCargoProgramadoDto } from './dto/update-cargo-programado.dto';

@Injectable()
export class CargosProgramadosService {
  constructor(
    @InjectRepository(CargoProgramado)
    private readonly cargosRepo: Repository<CargoProgramado>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @InjectRepository(TarjetaBancaria)
    private readonly tarjetasRepo: Repository<TarjetaBancaria>,
  ) {}

  async findAllForUser(jwtUser: JwtUserPayload): Promise<CargoProgramado[]> {
    return this.cargosRepo.find({
      where: { usuario: { id: jwtUser.sub } },
      order: { activo: 'DESC', createdAt: 'DESC' },
    });
  }

  async create(
    jwtUser: JwtUserPayload,
    dto: CreateCargoProgramadoDto,
  ): Promise<CargoProgramado> {
    const user = await this.usersRepo.findOneOrFail({
      where: { id: jwtUser.sub },
    });

    const tipo = this.assertTipo(dto.tipo);
    const mesReferencia = this.assertMonthKey(dto.mesReferencia);
    const montoCuota = this.assertMonto(dto.montoCuota, tipo);
    const { cuotaActual, cantCuotas } = this.normalizeInstallments(
      tipo,
      dto.cuotaActual,
      dto.cantCuotas,
    );

    const tarjeta = await this.resolveTarjeta(jwtUser, dto.tarjetaId ?? null);

    const cargo = this.cargosRepo.create({
      usuario: user,
      tarjeta,
      tarjetaId: tarjeta ? tarjeta.id : null,
      nombre: dto.nombre.trim(),
      montoCuota: montoCuota.toFixed(2),
      cuotaActual,
      cantCuotas,
      mesReferencia,
      tipo,
      moneda: dto.moneda ?? CargoProgramadoMoneda.CLP,
      activo: dto.activo ?? true,
      notas: dto.notas ?? null,
    });

    return this.cargosRepo.save(cargo);
  }

  async update(
    jwtUser: JwtUserPayload,
    id: number,
    dto: UpdateCargoProgramadoDto,
  ): Promise<CargoProgramado> {
    const cargo = await this.findOwned(jwtUser, id);

    if (dto.nombre !== undefined) cargo.nombre = dto.nombre.trim();
    if (dto.tipo !== undefined) cargo.tipo = this.assertTipo(dto.tipo);
    if (dto.mesReferencia !== undefined) {
      cargo.mesReferencia = this.assertMonthKey(dto.mesReferencia);
    }
    if (dto.montoCuota !== undefined) {
      cargo.montoCuota = this.assertMonto(dto.montoCuota, cargo.tipo).toFixed(
        2,
      );
    }
    if (dto.cuotaActual !== undefined || dto.cantCuotas !== undefined) {
      const { cuotaActual, cantCuotas } = this.normalizeInstallments(
        cargo.tipo,
        dto.cuotaActual ?? cargo.cuotaActual,
        dto.cantCuotas ?? cargo.cantCuotas,
      );
      cargo.cuotaActual = cuotaActual;
      cargo.cantCuotas = cantCuotas;
    }
    if (dto.moneda !== undefined) cargo.moneda = dto.moneda;
    if (dto.activo !== undefined) cargo.activo = dto.activo;
    if (dto.notas !== undefined) cargo.notas = dto.notas;

    if (dto.tarjetaId !== undefined) {
      const tarjeta = await this.resolveTarjeta(jwtUser, dto.tarjetaId);
      cargo.tarjeta = tarjeta;
      cargo.tarjetaId = tarjeta ? tarjeta.id : null;
    }

    // Un cambio de tipo puede invertir el signo aunque no se reenvíe el monto.
    cargo.montoCuota = this.assertMonto(
      Number(cargo.montoCuota),
      cargo.tipo,
    ).toFixed(2);

    cargo.updatedAt = new Date();
    return this.cargosRepo.save(cargo);
  }

  async remove(
    jwtUser: JwtUserPayload,
    id: number,
  ): Promise<{ deleted: boolean }> {
    const cargo = await this.findOwned(jwtUser, id);
    await this.cargosRepo.remove(cargo);
    return { deleted: true };
  }

  private async findOwned(
    jwtUser: JwtUserPayload,
    id: number,
  ): Promise<CargoProgramado> {
    const cargo = await this.cargosRepo.findOne({
      where: { id },
      relations: { usuario: true },
    });

    if (!cargo) {
      throw new NotFoundException(`Cargo programado ${id} no existe.`);
    }
    if (cargo.usuario.id !== jwtUser.sub) {
      throw new ForbiddenException();
    }

    return cargo;
  }

  private async resolveTarjeta(
    jwtUser: JwtUserPayload,
    tarjetaId: number | null,
  ): Promise<TarjetaBancaria | null> {
    if (!tarjetaId) {
      return null;
    }

    const tarjeta = await this.tarjetasRepo.findOne({
      where: { id: Number(tarjetaId), usuario: { id: jwtUser.sub } },
    });

    if (!tarjeta) {
      throw new NotFoundException(
        `Tarjeta ${tarjetaId} no existe o no pertenece al usuario.`,
      );
    }

    return tarjeta;
  }

  private assertTipo(tipo: CargoProgramadoTipo): CargoProgramadoTipo {
    if (!Object.values(CargoProgramadoTipo).includes(tipo)) {
      throw new BadRequestException(`Tipo de cargo inválido: ${String(tipo)}.`);
    }
    return tipo;
  }

  private assertMonthKey(value: string): string {
    if (!isMonthKey(value)) {
      throw new BadRequestException(
        `mesReferencia debe tener formato YYYY-MM. Recibido: ${String(value)}.`,
      );
    }
    return value;
  }

  private assertMonto(monto: number, tipo: CargoProgramadoTipo): number {
    const value = Number(monto);
    if (!Number.isFinite(value) || value === 0) {
      throw new BadRequestException(
        'montoCuota debe ser un número distinto de 0.',
      );
    }

    // AJUSTE siempre resta; el resto siempre suma.
    return tipo === CargoProgramadoTipo.AJUSTE
      ? -Math.abs(value)
      : Math.abs(value);
  }

  private normalizeInstallments(
    tipo: CargoProgramadoTipo,
    cuotaActual: number | undefined,
    cantCuotas: number | undefined,
  ): { cuotaActual: number; cantCuotas: number } {
    if (tipo === CargoProgramadoTipo.RECURRENTE) {
      // Sin término salvo que el usuario declare un total.
      return {
        cuotaActual: 0,
        cantCuotas: Math.max(Number(cantCuotas ?? 0) || 0, 0),
      };
    }

    const total = Math.max(Number(cantCuotas ?? 1) || 1, 1);
    const current = Math.min(Math.max(Number(cuotaActual ?? 1) || 1, 1), total);

    return { cuotaActual: current, cantCuotas: total };
  }
}
