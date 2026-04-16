import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from 'src/users/users.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { hashPassword, verifyPassword } from './utils/password.util';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { randomBytes } from 'node:crypto';

export interface AuthResponse {
  accessToken: string;
  user: {
    id: number;
    nombre: string;
    apellido: string;
    email: string;
    rut: string;
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponse> {
    if (!dto.email || !dto.password || !dto.nombre || !dto.apellido || !dto.rut) {
      throw new BadRequestException('Faltan campos obligatorios de registro.');
    }

    const existingUser = await this.usersService.findByEmail(dto.email);
    if (existingUser) {
      throw new ConflictException('El email ya está registrado.');
    }

    const existingByRut = await this.usersService.findByRut(dto.rut);
    if (existingByRut) {
      throw new ConflictException('El RUT ya está registrado.');
    }

    const passwordHash = await hashPassword(dto.password);
    const user = await this.usersService.create({
      nombre: dto.nombre,
      apellido: dto.apellido,
      email: dto.email.toLowerCase().trim(),
      rut: dto.rut,
      password: passwordHash,
    });

    return this.buildAuthResponse(
      user.id,
      user.nombre,
      user.apellido,
      user.email,
      user.rut,
    );
  }

  async login(dto: LoginDto): Promise<AuthResponse> {
    if (!dto.email || !dto.password) {
      throw new BadRequestException('Email y password son obligatorios.');
    }

    const user = await this.usersService.findByEmailWithPassword(
      dto.email.toLowerCase().trim(),
    );

    if (!user) {
      throw new UnauthorizedException('Credenciales inválidas.');
    }

    const isPasswordValid = await verifyPassword(dto.password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Credenciales inválidas.');
    }

    return this.buildAuthResponse(
      user.id,
      user.nombre,
      user.apellido,
      user.email,
      user.rut,
    );
  }

  async forgotPassword(
    dto: ForgotPasswordDto,
  ): Promise<{ message: string; resetToken?: string; expiresAt?: string }> {
    if (!dto.email) {
      throw new BadRequestException('El email es obligatorio.');
    }

    const user = await this.usersService.findByEmailWithPassword(
      dto.email.toLowerCase().trim(),
    );

    if (!user) {
      return {
        message:
          'Si el email existe, enviaremos instrucciones para restablecer la password.',
      };
    }

    const resetToken = randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + 1000 * 60 * 15);

    await this.usersService.update(user.id, {
      refreshToken: user.refreshToken || null,
      password: user.password,
      resetPasswordToken: resetToken,
      resetPasswordExpiresAt: expiresAt,
    });

    return {
      message:
        'Se genero un token temporal de reseteo. Integrar envio por correo en la siguiente fase.',
      resetToken,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async resetPassword(
    dto: ResetPasswordDto,
  ): Promise<{ message: string; success: boolean }> {
    if (!dto.token || !dto.newPassword) {
      throw new BadRequestException('Token y nueva password son obligatorios.');
    }

    if (dto.newPassword.length < 8) {
      throw new BadRequestException(
        'La nueva password debe tener al menos 8 caracteres.',
      );
    }

    const user = await this.usersService.findByResetPasswordToken(dto.token.trim());

    if (!user) {
      throw new NotFoundException('Token de reseteo no valido.');
    }

    if (
      !user.resetPasswordExpiresAt ||
      user.resetPasswordExpiresAt.getTime() < Date.now()
    ) {
      throw new UnauthorizedException('Token de reseteo expirado.');
    }

    const passwordHash = await hashPassword(dto.newPassword);
    await this.usersService.update(user.id, {
      password: passwordHash,
      resetPasswordToken: null,
      resetPasswordExpiresAt: null,
    });

    return {
      message: 'Password actualizada correctamente.',
      success: true,
    };
  }

  private buildAuthResponse(
    id: number,
    nombre: string,
    apellido: string,
    email: string,
    rut: string,
  ): AuthResponse {
    const accessToken = this.jwtService.sign({ sub: id, email });

    return {
      accessToken,
      user: {
        id,
        nombre,
        apellido,
        email,
        rut,
      },
    };
  }
}
