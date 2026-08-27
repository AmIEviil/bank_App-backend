import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DataSource } from './entities/data-source.entity';
import { User } from 'src/users/entities/user.entity';
import { CreateDataSourceDto } from './dto/create-data-source.dto';
import { UpdateDataSourceDto } from './dto/update-data-source.dto';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { DataSourceStatus } from 'src/common/enums/data-source-status.enum';

@Injectable()
export class DataSourcesService {
  constructor(
    @InjectRepository(DataSource)
    private readonly dataSourcesRepository: Repository<DataSource>,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  async create(dto: CreateDataSourceDto): Promise<DataSource> {
    if (!dto.usuarioId || !dto.tipo || !dto.identificador) {
      throw new BadRequestException(
        'usuarioId, tipo e identificador son obligatorios.',
      );
    }

    const user = await this.usersRepository.findOne({
      where: { id: dto.usuarioId },
    });

    if (!user) {
      throw new NotFoundException(`Usuario con id ${dto.usuarioId} no existe.`);
    }

    const dataSource = this.dataSourcesRepository.create({
      usuario: user,
      tipo: dto.tipo,
      identificador: dto.identificador,
      oauthToken: dto.oauthToken,
      estado: dto.estado,
    });
    return this.dataSourcesRepository.save(dataSource);
  }

  findAll(): Promise<DataSource[]> {
    return this.dataSourcesRepository.find({
      relations: { usuario: true },
      order: { id: 'ASC' },
    });
  }

  async findOne(id: number): Promise<DataSource> {
    const dataSource = await this.dataSourcesRepository.findOne({
      where: { id },
      relations: { usuario: true },
    });

    if (!dataSource) {
      throw new NotFoundException(`DataSource con id ${id} no existe.`);
    }

    return dataSource;
  }

  async update(id: number, dto: UpdateDataSourceDto): Promise<DataSource> {
    const dataSource = await this.findOne(id);

    if (dto.usuarioId) {
      const user = await this.usersRepository.findOne({
        where: { id: dto.usuarioId },
      });

      if (!user) {
        throw new NotFoundException(
          `Usuario con id ${dto.usuarioId} no existe.`,
        );
      }

      dataSource.usuario = user;
    }

    if (dto.tipo) {
      dataSource.tipo = dto.tipo;
    }

    if (dto.identificador) {
      dataSource.identificador = dto.identificador;
    }

    if (dto.oauthToken !== undefined) {
      dataSource.oauthToken = dto.oauthToken;
    }

    if (dto.estado) {
      dataSource.estado = dto.estado;
    }

    return this.dataSourcesRepository.save(dataSource);
  }

  async remove(id: number): Promise<{ deleted: boolean }> {
    const dataSource = await this.findOne(id);
    await this.dataSourcesRepository.remove(dataSource);
    return { deleted: true };
  }

  findByUserId(userId: number): Promise<DataSource[]> {
    return this.dataSourcesRepository.find({
      where: { usuario: { id: userId } },
      order: { tipo: 'ASC', id: 'ASC' },
    });
  }

  findGmailByUserId(
    userId: number,
    includeOAuthToken = false,
  ): Promise<DataSource | null> {
    const query = this.dataSourcesRepository
      .createQueryBuilder('dataSource')
      .leftJoinAndSelect('dataSource.usuario', 'usuario')
      .where('dataSource.tipo = :tipo', { tipo: DataSourceType.GMAIL })
      .andWhere('usuario.id = :userId', { userId });

    if (includeOAuthToken) {
      query.addSelect('dataSource.oauthToken');
    }

    return query.getOne();
  }

  findActiveGmailSourcesWithToken(): Promise<DataSource[]> {
    return this.dataSourcesRepository
      .createQueryBuilder('dataSource')
      .addSelect('dataSource.oauthToken')
      .leftJoinAndSelect('dataSource.usuario', 'usuario')
      .where('dataSource.tipo = :tipo', { tipo: DataSourceType.GMAIL })
      .andWhere('dataSource.estado = :estado', {
        estado: DataSourceStatus.ACTIVO,
      })
      .andWhere('dataSource.oauthToken IS NOT NULL')
      .getMany();
  }

  findGmailSourceByEmail(email: string): Promise<DataSource | null> {
    return this.dataSourcesRepository
      .createQueryBuilder('dataSource')
      .addSelect('dataSource.oauthToken')
      .leftJoinAndSelect('dataSource.usuario', 'usuario')
      .where('dataSource.tipo = :tipo', { tipo: DataSourceType.GMAIL })
      .andWhere('dataSource.estado = :estado', {
        estado: DataSourceStatus.ACTIVO,
      })
      .andWhere('dataSource.identificador = :email', { email })
      .getOne();
  }

  async updateGmailHistoryId(id: number, historyId: string): Promise<void> {
    await this.dataSourcesRepository.update(id, { gmailHistoryId: historyId });
  }
}
