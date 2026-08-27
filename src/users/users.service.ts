import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './entities/user.entity';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { isValidRut, normalizeRut } from 'src/utils/rut.utils';

interface AuthIdentity {
  sub?: number;
  id?: number;
  email?: string;
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  async create(dto: CreateUserDto): Promise<User> {
    if (
      !dto.email ||
      !dto.password ||
      !dto.nombre ||
      !dto.apellido ||
      !dto.rut
    ) {
      throw new BadRequestException(
        'Datos obligatorios de usuario incompletos.',
      );
    }

    const normalizedRut = normalizeRut(dto.rut);
    if (!isValidRut(normalizedRut)) {
      throw new BadRequestException('El RUT ingresado no es válido.');
    }

    const user = this.usersRepository.create({
      ...dto,
      email: dto.email.toLowerCase().trim(),
      rut: normalizedRut,
    });

    return this.usersRepository.save(user);
  }

  findAll(): Promise<User[]> {
    return this.usersRepository.find({
      order: { id: 'ASC' },
    });
  }

  async findOne(id: number): Promise<User> {
    const user = await this.usersRepository.findOne({ where: { id } });

    if (!user) {
      throw new NotFoundException(`Usuario con id ${id} no existe.`);
    }

    return user;
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.usersRepository.findOne({
      where: { email: email.toLowerCase().trim() },
    });
  }

  findByEmailWithPassword(email: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')
      .addSelect([
        'user.password',
        'user.refreshToken',
        'user.resetPasswordToken',
        'user.resetPasswordExpiresAt',
        'user.googleSub',
      ])
      .where('LOWER(user.email) = LOWER(:email)', { email })
      .getOne();
  }

  findByGoogleSub(googleSub: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')
      .addSelect(['user.googleSub'])
      .where('user.googleSub = :googleSub', { googleSub })
      .getOne();
  }

  findByRut(rut: string): Promise<User | null> {
    return this.usersRepository.findOne({
      where: { rut: normalizeRut(rut) },
    });
  }

  findByResetPasswordToken(token: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')
      .addSelect([
        'user.password',
        'user.refreshToken',
        'user.resetPasswordToken',
        'user.resetPasswordExpiresAt',
        'user.googleSub',
      ])
      .where('user.resetPasswordToken = :token', { token })
      .getOne();
  }

  async resolveByAuthIdentity(auth: AuthIdentity): Promise<User> {
    if (typeof auth.sub === 'number') {
      const bySub = await this.usersRepository.findOne({
        where: { id: auth.sub },
      });
      if (bySub) {
        return bySub;
      }
    }

    if (typeof auth.id === 'number') {
      const byId = await this.usersRepository.findOne({
        where: { id: auth.id },
      });
      if (byId) {
        return byId;
      }
    }

    if (auth.email) {
      const byEmail = await this.findByEmail(auth.email);
      if (byEmail) {
        return byEmail;
      }
    }

    throw new NotFoundException(
      'No fue posible resolver el usuario autenticado.',
    );
  }

  async update(id: number, dto: UpdateUserDto): Promise<User> {
    const user = await this.findOne(id);

    if (dto.email) {
      dto.email = dto.email.toLowerCase().trim();
    }

    if (dto.rut) {
      const normalizedRut = normalizeRut(dto.rut);
      if (!isValidRut(normalizedRut)) {
        throw new BadRequestException('El RUT ingresado no es válido.');
      }

      dto.rut = normalizedRut;
    }

    Object.assign(user, dto);
    return this.usersRepository.save(user);
  }

  async remove(id: number): Promise<{ deleted: boolean }> {
    const user = await this.findOne(id);
    await this.usersRepository.remove(user);
    return { deleted: true };
  }
}
