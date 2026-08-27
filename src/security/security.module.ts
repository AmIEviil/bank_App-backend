import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

const jwtExpiresInSeconds = Number(
  process.env.JWT_EXPIRES_IN_SECONDS || '3600',
);

@Module({
  imports: [
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'dev-jwt-secret-change-me',
      signOptions: {
        expiresIn: Number.isFinite(jwtExpiresInSeconds)
          ? jwtExpiresInSeconds
          : 3600,
      },
    }),
  ],
  providers: [JwtAuthGuard],
  exports: [JwtModule, JwtAuthGuard],
})
export class SecurityModule {}
