import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

/** Venía en `.env.example` y en el código: cualquiera podría firmar con ella. */
const CLAVE_PUBLICA = 'dev-jwt-secret-change-me';

export function crearJwtOptions(config: ConfigService): JwtModuleOptions {
  const secret = config.get<string>('JWT_SECRET')?.trim();
  if (!secret || secret === CLAVE_PUBLICA) {
    throw new Error('Define JWT_SECRET en .env con una clave propia.');
  }

  const expiresIn = Number(config.get('JWT_EXPIRES_IN_SECONDS') || 3600);
  return {
    secret,
    signOptions: { expiresIn: Number.isFinite(expiresIn) ? expiresIn : 3600 },
  };
}

@Module({
  imports: [
    // Async: al importar este archivo ConfigModule aún no carga el `.env`.
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: crearJwtOptions,
    }),
  ],
  providers: [JwtAuthGuard],
  exports: [JwtModule, JwtAuthGuard],
})
export class SecurityModule {}
