import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import { DataSourceStatus } from 'src/common/enums/data-source-status.enum';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { DataSourcesService } from 'src/data-sources/data-sources.service';
import { GmailSyncService } from 'src/gmail-sync/gmail-sync.service';
import type { JwtUserPayload } from 'src/security/guards/jwt-auth.guard';
import type { User } from 'src/users/entities/user.entity';
import { UsersService } from 'src/users/users.service';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { hashPassword, verifyPassword } from './utils/password.util';

interface AuthenticatedUser extends JwtUserPayload {
  id?: number;
}

interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
}

interface GoogleUserInfoResponse {
  sub: string;
  email: string;
  email_verified?: boolean;
  given_name?: string;
  family_name?: string;
  name?: string;
}

interface GoogleExchangeResult {
  googleUser: GoogleUserInfoResponse;
  refreshToken?: string;
}

export interface AuthResponse {
  accessToken: string;
  user: {
    id: number;
    nombre: string;
    apellido: string;
    email: string;
    rut: string;
    rutPendiente: boolean;
    googleLinked: boolean;
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly dataSourcesService: DataSourcesService,
    private readonly gmailSyncService: GmailSyncService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponse> {
    if (
      !dto.email ||
      !dto.password ||
      !dto.nombre ||
      !dto.apellido ||
      !dto.rut
    ) {
      throw new BadRequestException('Faltan campos obligatorios de registro.');
    }

    const existingUser = await this.usersService.findByEmail(dto.email);
    if (existingUser) {
      throw new ConflictException('El email ya esta registrado.');
    }

    const existingByRut = await this.usersService.findByRut(dto.rut);
    if (existingByRut) {
      throw new ConflictException('El RUT ya esta registrado.');
    }

    const passwordHash = await hashPassword(dto.password);
    const user = await this.usersService.create({
      nombre: dto.nombre,
      apellido: dto.apellido,
      email: dto.email.toLowerCase().trim(),
      rut: dto.rut,
      password: passwordHash,
      rutPendiente: false,
    });

    return this.buildAuthResponse(user, false);
  }

  async login(dto: LoginDto): Promise<AuthResponse> {
    if (!dto.email || !dto.password) {
      throw new BadRequestException('Email y password son obligatorios.');
    }

    const user = await this.usersService.findByEmailWithPassword(
      dto.email.toLowerCase().trim(),
    );

    if (!user) {
      throw new UnauthorizedException('Credenciales invalidas.');
    }

    const isPasswordValid = await verifyPassword(dto.password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Credenciales invalidas.');
    }

    return this.buildAuthResponse(user, Boolean(user.googleSub));
  }

  getGoogleAuthUrl(state?: string): { url: string } {
    const { clientId, redirectUri } = this.getGoogleOAuthConfig();

    const searchParams = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope:
        'openid email profile https://www.googleapis.com/auth/gmail.readonly',
      prompt: 'consent select_account',
      access_type: 'offline',
      include_granted_scopes: 'true',
    });

    if (state) {
      searchParams.set('state', state);
    }

    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${searchParams.toString()}`,
    };
  }

  async getGoogleLinkAuthUrl(
    authUser: AuthenticatedUser,
    state?: string,
  ): Promise<{ url: string }> {
    await this.resolveAuthenticatedUser(authUser);
    return this.getGoogleAuthUrl(state);
  }

  async exchangeGoogleCode(code: string): Promise<AuthResponse> {
    const { googleUser, refreshToken } =
      await this.fetchGoogleUserInfoByCode(code);

    const existingByGoogleSub = await this.usersService.findByGoogleSub(
      googleUser.sub,
    );
    if (existingByGoogleSub) {
      await this.upsertGmailDataSource(
        existingByGoogleSub,
        googleUser.email,
        refreshToken,
      );
      return this.buildAuthResponse(existingByGoogleSub, true);
    }

    const email = googleUser.email.toLowerCase().trim();
    const existingUser = await this.usersService.findByEmailWithPassword(email);

    if (existingUser) {
      if (existingUser.googleSub && existingUser.googleSub !== googleUser.sub) {
        throw new ConflictException(
          'El email ya esta asociado a otra cuenta de Google.',
        );
      }

      const linkedUser = existingUser.googleSub
        ? existingUser
        : await this.usersService.update(existingUser.id, {
            googleSub: googleUser.sub,
          });

      await this.upsertGmailDataSource(
        linkedUser,
        googleUser.email,
        refreshToken,
      );

      return this.buildAuthResponse(linkedUser, true);
    }

    const { nombre, apellido } = this.resolveGoogleNames(googleUser);
    const pseudoRut = await this.generateUniquePseudoRut(googleUser.sub);
    const generatedPasswordHash = await hashPassword(
      randomBytes(32).toString('hex'),
    );

    const createdUser = await this.usersService.create({
      nombre,
      apellido,
      email,
      rut: pseudoRut,
      password: generatedPasswordHash,
      rutPendiente: true,
      googleSub: googleUser.sub,
    });

    await this.upsertGmailDataSource(
      createdUser,
      googleUser.email,
      refreshToken,
    );

    return this.buildAuthResponse(createdUser, true);
  }

  async linkGoogleAccount(
    authUser: AuthenticatedUser,
    code: string,
  ): Promise<AuthResponse> {
    const currentUser = await this.resolveAuthenticatedUser(authUser);
    const currentUserWithSecurity =
      await this.usersService.findByEmailWithPassword(currentUser.email);

    if (!currentUserWithSecurity) {
      throw new NotFoundException('No fue posible resolver tu cuenta actual.');
    }

    const { googleUser, refreshToken } =
      await this.fetchGoogleUserInfoByCode(code);

    const linkedByGoogleSub = await this.usersService.findByGoogleSub(
      googleUser.sub,
    );
    if (linkedByGoogleSub && linkedByGoogleSub.id !== currentUser.id) {
      throw new ConflictException(
        'Esta cuenta de Google ya esta vinculada a otro usuario.',
      );
    }

    const userByGoogleEmail = await this.usersService.findByEmail(
      googleUser.email.toLowerCase().trim(),
    );
    if (userByGoogleEmail && userByGoogleEmail.id !== currentUser.id) {
      throw new ConflictException(
        'El email de Google ya pertenece a otra cuenta en la plataforma.',
      );
    }

    if (
      currentUserWithSecurity.googleSub &&
      currentUserWithSecurity.googleSub !== googleUser.sub
    ) {
      throw new ConflictException(
        'Tu cuenta ya esta vinculada a una cuenta distinta de Google.',
      );
    }

    if (currentUserWithSecurity.googleSub === googleUser.sub) {
      await this.upsertGmailDataSource(
        currentUserWithSecurity,
        googleUser.email,
        refreshToken,
      );
      return this.buildAuthResponse(currentUserWithSecurity, true);
    }

    const updatedUser = await this.usersService.update(currentUser.id, {
      googleSub: googleUser.sub,
    });

    await this.upsertGmailDataSource(
      updatedUser,
      googleUser.email,
      refreshToken,
    );

    return this.buildAuthResponse(updatedUser, true);
  }

  async completeGoogleRut(
    authUser: AuthenticatedUser,
    rut: string,
  ): Promise<AuthResponse> {
    if (!rut?.trim()) {
      throw new BadRequestException(
        'El RUT es obligatorio para completar el perfil.',
      );
    }

    const currentUser = await this.resolveAuthenticatedUser(authUser);
    if (!currentUser.rutPendiente) {
      const linked = await this.resolveGoogleLinkedFlag(currentUser);
      return this.buildAuthResponse(currentUser, linked);
    }

    const existingByRut = await this.usersService.findByRut(rut);
    if (existingByRut && existingByRut.id !== currentUser.id) {
      throw new ConflictException(
        'El RUT ya esta registrado por otro usuario.',
      );
    }

    const updatedUser = await this.usersService.update(currentUser.id, {
      rut,
      rutPendiente: false,
    });
    const linked = await this.resolveGoogleLinkedFlag(updatedUser);
    return this.buildAuthResponse(updatedUser, linked);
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

    const user = await this.usersService.findByResetPasswordToken(
      dto.token.trim(),
    );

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
    user: Pick<
      User,
      | 'id'
      | 'nombre'
      | 'apellido'
      | 'email'
      | 'rut'
      | 'rutPendiente'
      | 'googleSub'
    >,
    googleLinkedHint?: boolean,
  ): AuthResponse {
    const accessToken = this.jwtService.sign({
      sub: user.id,
      email: user.email,
    });

    return {
      accessToken,
      user: {
        id: user.id,
        nombre: user.nombre,
        apellido: user.apellido,
        email: user.email,
        rut: user.rut,
        rutPendiente: Boolean(user.rutPendiente),
        googleLinked:
          typeof googleLinkedHint === 'boolean'
            ? googleLinkedHint
            : Boolean(user.googleSub),
      },
    };
  }

  private getGoogleOAuthConfig(): {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  } {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim();

    if (!clientId || !clientSecret || !redirectUri) {
      throw new InternalServerErrorException(
        'Google OAuth no esta configurado en variables de entorno.',
      );
    }

    return {
      clientId,
      clientSecret,
      redirectUri,
    };
  }

  private resolveGoogleNames(user: Partial<GoogleUserInfoResponse>): {
    nombre: string;
    apellido: string;
  } {
    const givenName = user.given_name?.trim();
    const familyName = user.family_name?.trim();

    if (givenName && familyName) {
      return {
        nombre: givenName,
        apellido: familyName,
      };
    }

    const fullName = user.name?.trim() || 'Usuario Google';
    const [firstName, ...rest] = fullName.split(/\s+/);

    return {
      nombre: givenName || firstName || 'Usuario',
      apellido: familyName || rest.join(' ') || 'Google',
    };
  }

  private async generateUniquePseudoRut(googleSub: string): Promise<string> {
    const seedHex = createHash('sha256').update(googleSub).digest('hex');
    const initialBody =
      (Number.parseInt(seedHex.slice(0, 12), 16) % 90000000) + 10000000;

    for (let attempt = 0; attempt < 200; attempt += 1) {
      const body = ((initialBody + attempt - 10000000) % 90000000) + 10000000;
      const dv = this.calculateRutDv(body);
      const candidateRut = `${body}${dv}`;

      const existingByRut = await this.usersService.findByRut(candidateRut);
      if (!existingByRut) {
        return candidateRut;
      }
    }

    throw new ConflictException(
      'No fue posible generar un RUT unico para OAuth.',
    );
  }

  private calculateRutDv(body: number): string {
    const digits = body.toString();
    let multiplier = 2;
    let sum = 0;

    for (let index = digits.length - 1; index >= 0; index -= 1) {
      sum += Number(digits[index]) * multiplier;
      multiplier = multiplier === 7 ? 2 : multiplier + 1;
    }

    const result = 11 - (sum % 11);
    if (result === 11) {
      return '0';
    }

    if (result === 10) {
      return 'K';
    }

    return String(result);
  }

  private async fetchGoogleUserInfoByCode(
    code: string,
  ): Promise<GoogleExchangeResult> {
    if (!code?.trim()) {
      throw new BadRequestException('El codigo de Google es obligatorio.');
    }

    const { clientId, clientSecret, redirectUri } = this.getGoogleOAuthConfig();

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        code: code.trim(),
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenResponse.ok) {
      throw new UnauthorizedException(
        'No fue posible validar el codigo de Google.',
      );
    }

    const tokenData =
      (await tokenResponse.json()) as Partial<GoogleTokenResponse>;
    if (!tokenData.access_token) {
      throw new UnauthorizedException(
        'Google no devolvio un access token valido.',
      );
    }

    const userInfoResponse = await fetch(
      'https://openidconnect.googleapis.com/v1/userinfo',
      {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
        },
      },
    );

    if (!userInfoResponse.ok) {
      throw new UnauthorizedException(
        'No fue posible obtener el perfil del usuario en Google.',
      );
    }

    const googleUser =
      (await userInfoResponse.json()) as Partial<GoogleUserInfoResponse>;
    if (!googleUser.email || !googleUser.sub) {
      throw new UnauthorizedException(
        'Google no devolvio datos de usuario validos.',
      );
    }

    if (googleUser.email_verified === false) {
      throw new UnauthorizedException('El email de Google no esta verificado.');
    }

    return {
      googleUser: {
        sub: googleUser.sub,
        email: googleUser.email,
        email_verified: googleUser.email_verified,
        given_name: googleUser.given_name,
        family_name: googleUser.family_name,
        name: googleUser.name,
      },
      refreshToken: tokenData.refresh_token,
    };
  }

  private async upsertGmailDataSource(
    user: Pick<User, 'id'>,
    gmailEmail: string,
    refreshToken?: string,
  ): Promise<void> {
    const existing = await this.dataSourcesService.findGmailByUserId(
      user.id,
      true,
    );
    const normalizedEmail = gmailEmail.toLowerCase().trim();
    const normalizedToken = refreshToken?.trim();

    if (!existing) {
      if (!normalizedToken) {
        return;
      }

      const created = await this.dataSourcesService.create({
        usuarioId: user.id,
        tipo: DataSourceType.GMAIL,
        identificador: normalizedEmail,
        oauthToken: normalizedToken,
        estado: DataSourceStatus.ACTIVO,
      });

      // Disparar setup inicial en background
      this.gmailSyncService.setupGmailSourceAsync(created.id);
      return;
    }

    const hasIdentifierChange = existing.identificador !== normalizedEmail;
    const hasTokenChange = Boolean(
      normalizedToken && existing.oauthToken !== normalizedToken,
    );
    const shouldActivate = existing.estado !== DataSourceStatus.ACTIVO;

    if (!hasIdentifierChange && !hasTokenChange && !shouldActivate) {
      return;
    }

    const updated = await this.dataSourcesService.update(existing.id, {
      identificador: normalizedEmail,
      oauthToken: normalizedToken ?? existing.oauthToken ?? null,
      estado: DataSourceStatus.ACTIVO,
    });

    // Disparar setup inicial en background (si hay token nuevo o se reactiva)
    if (normalizedToken || shouldActivate) {
      this.gmailSyncService.setupGmailSourceAsync(updated.id);
    }
  }

  private resolveAuthenticatedUser(authUser: AuthenticatedUser): Promise<User> {
    return this.usersService.resolveByAuthIdentity(authUser);
  }

  private async resolveGoogleLinkedFlag(
    user: Pick<User, 'email'>,
  ): Promise<boolean> {
    const withSecurity = await this.usersService.findByEmailWithPassword(
      user.email,
    );
    return Boolean(withSecurity?.googleSub);
  }
}
