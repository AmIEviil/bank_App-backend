import {
  Injectable,
  Logger,
  NestMiddleware,
  UnauthorizedException,
} from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from 'src/users/entities/user.entity';

@Injectable()
export class JwtValidationMiddleware implements NestMiddleware {
  private readonly logger = new Logger(JwtValidationMiddleware.name);

  constructor(
    private readonly jwtService: JwtService,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  async use(req: Request, res: Response, next: NextFunction) {
    const routePath = req.originalUrl.split('?')[0];

    // Log client IP address
    const clientIp =
      req.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ||
      req.ip ||
      req.socket.remoteAddress;
    this.logger.log(`[${req.method}] ${routePath} - IP: ${clientIp}`);

    if (this.isPublicRoute(routePath)) {
      return next();
    }

    if (this.isSystemRoute(routePath)) {
      return next();
    }

    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException({
        statusCode: 401,
        message: 'No token provided',
        error: 'Unauthorized',
      });
    }

    const token = authHeader.substring(7);

    try {
      const payload = this.jwtService.verify<{ sub?: number; email?: string }>(
        token,
      );
      const { email, sub } = payload;

      if (!email) {
        throw new UnauthorizedException({
          statusCode: 401,
          message: 'Invalid token payload',
          error: 'Unauthorized',
        });
      }

      const user = await this.userRepository.findOne({
        where: { email },
      });

      if (!user) {
        throw new UnauthorizedException({
          statusCode: 401,
          message: 'User not found',
          error: 'Unauthorized',
        });
      }

      // Attach normalized identity for downstream handlers.
      req['user'] = {
        id: sub || user.id,
        email: user.email,
        nombre: user.nombre,
        apellido: user.apellido,
      };

      next();
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      throw new UnauthorizedException({
        statusCode: 401,
        message: 'Invalid or expired token',
        error: 'Unauthorized',
        details: error.message,
      });
    }
  }

  private isPublicRoute(path: string): boolean {
    const publicRoutes = [
      '/api/auth/login',
      '/api/auth/register',
      '/api/auth/google/url',
      '/api/auth/google/exchange',
      '/api/auth/forgot-password',
      '/api/auth/reset-password',
      '/api/banco-chile/save-data',
      '/api/banco-chile/get-data/:rut',
      '/api/rabbitmq/enviar',
    ];

    const normalize = (p: string) =>
      (p.split('?')[0].replace(/\/+$/, '') || '/').replace(
        /^\/api\/v\d+\//,
        '/api/',
      );

    const routeToRegex = (route: string) => {
      const r = route
        .replaceAll(/\/+$/g, '')
        .replaceAll(/:[^/]+/g, '[^/]+');
      return new RegExp(`^${r}(?:/)?$`);
    };

    const p = normalize(path);
    return publicRoutes.some((route) => routeToRegex(route).test(p));
  }

  private isSystemRoute(path: string): boolean {
    const systemRoutes = ['/api/health', '/api/status', '/favicon.ico', '/api'];

    return systemRoutes.some((route) => path.startsWith(route));
  }
}

