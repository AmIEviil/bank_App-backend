import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  TarjetaBancaria,
  TipoTarjeta,
} from './entities/tarjeta-bancaria.entity';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { CreateTarjetaDto } from './dto/create-tarjeta.dto';
import { UpdateTarjetaDto } from './dto/update-tarjeta.dto';
import type { JwtUserPayload } from 'src/security/guards/jwt-auth.guard';

@Injectable()
export class TarjetasService {
  constructor(
    @InjectRepository(TarjetaBancaria)
    private readonly tarjetasRepo: Repository<TarjetaBancaria>,
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @InjectRepository(DataSource)
    private readonly dataSourcesRepo: Repository<DataSource>,
  ) {}

  async findAllForUser(jwtUser: JwtUserPayload): Promise<TarjetaBancaria[]> {
    return this.tarjetasRepo.find({
      where: { usuario: { id: jwtUser.sub } },
      relations: { dataSource: true },
      order: { createdAt: 'ASC' },
    });
  }

  async create(
    jwtUser: JwtUserPayload,
    dto: CreateTarjetaDto,
  ): Promise<TarjetaBancaria> {
    const user = await this.usersRepo.findOneOrFail({
      where: { id: jwtUser.sub },
    });

    let dataSource: DataSource | null = null;
    let dataSourceId: number | null = null;
    if (dto.dataSourceId) {
      const dsId = Number(dto.dataSourceId);
      dataSource = await this.dataSourcesRepo.findOne({
        where: { id: dsId, usuario: { id: jwtUser.sub } },
      });
      if (!dataSource) {
        throw new NotFoundException(
          `DataSource ${dsId} no existe o no pertenece al usuario.`,
        );
      }
      dataSourceId = dataSource.id;
    }

    const tarjeta = this.tarjetasRepo.create({
      usuario: user,
      dataSource,
      dataSourceId,
      nombre: dto.nombre,
      nroTarjeta: dto.nroTarjeta,
      tipoTarjeta: dto.tipoTarjeta,
      montoTotal:
        dto.tipoTarjeta === TipoTarjeta.CREDITO
          ? dto.montoTotal !== null && dto.montoTotal !== undefined
            ? Number(dto.montoTotal)
            : null
          : null,
      montoUtilizado:
        dto.tipoTarjeta === TipoTarjeta.CREDITO
          ? dto.montoUtilizado !== null && dto.montoUtilizado !== undefined
            ? Number(dto.montoUtilizado)
            : null
          : null,
      fechaFacturacion:
        dto.tipoTarjeta === TipoTarjeta.CREDITO
          ? dto.fechaFacturacion !== null && dto.fechaFacturacion !== undefined
            ? Number(dto.fechaFacturacion)
            : null
          : null,
    });

    return this.tarjetasRepo.save(tarjeta);
  }

  async update(
    jwtUser: JwtUserPayload,
    id: number,
    dto: UpdateTarjetaDto,
  ): Promise<TarjetaBancaria> {
    const tarjeta = await this.tarjetasRepo.findOne({
      where: { id },
      relations: { usuario: true, dataSource: true },
    });

    if (!tarjeta) throw new NotFoundException(`Tarjeta ${id} no existe.`);
    if (tarjeta.usuario.id !== jwtUser.sub) throw new ForbiddenException();

    if (dto.nombre !== undefined) tarjeta.nombre = dto.nombre;
    if (dto.nroTarjeta !== undefined) tarjeta.nroTarjeta = dto.nroTarjeta;

    if (dto.tipoTarjeta !== undefined) {
      tarjeta.tipoTarjeta = dto.tipoTarjeta;
      if (dto.tipoTarjeta === TipoTarjeta.DEBITO) {
        tarjeta.montoTotal = null;
        tarjeta.montoUtilizado = null;
        tarjeta.fechaFacturacion = null;
      }
    }

    const isCredito = tarjeta.tipoTarjeta === TipoTarjeta.CREDITO;
    if (isCredito) {
      if (dto.montoTotal !== undefined) {
        tarjeta.montoTotal =
          dto.montoTotal !== null ? Number(dto.montoTotal) : null;
      }
      if (dto.montoUtilizado !== undefined) {
        tarjeta.montoUtilizado =
          dto.montoUtilizado !== null ? Number(dto.montoUtilizado) : null;
      }
      if (dto.fechaFacturacion !== undefined) {
        tarjeta.fechaFacturacion =
          dto.fechaFacturacion !== null ? Number(dto.fechaFacturacion) : null;
      }
    }

    if (dto.dataSourceId !== undefined) {
      if (dto.dataSourceId === null) {
        tarjeta.dataSource = null;
        tarjeta.dataSourceId = null;
      } else {
        const dsId = Number(dto.dataSourceId);
        const ds = await this.dataSourcesRepo.findOne({
          where: { id: dsId, usuario: { id: jwtUser.sub } },
        });
        if (!ds) throw new NotFoundException(`DataSource ${dsId} no existe.`);
        tarjeta.dataSource = ds;
        tarjeta.dataSourceId = ds.id;
      }
    }

    tarjeta.updatedAt = new Date();
    return this.tarjetasRepo.save(tarjeta);
  }

  async remove(
    jwtUser: JwtUserPayload,
    id: number,
  ): Promise<{ deleted: boolean }> {
    const tarjeta = await this.tarjetasRepo.findOne({
      where: { id },
      relations: { usuario: true },
    });

    if (!tarjeta) throw new NotFoundException(`Tarjeta ${id} no existe.`);
    if (tarjeta.usuario.id !== jwtUser.sub) throw new ForbiddenException();

    await this.tarjetasRepo.remove(tarjeta);
    return { deleted: true };
  }
}
