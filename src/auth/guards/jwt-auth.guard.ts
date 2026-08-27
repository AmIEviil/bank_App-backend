import { Injectable } from '@nestjs/common';
import { JwtAuthGuard as SecurityJwtAuthGuard } from 'src/security/guards/jwt-auth.guard';
import { JwtService } from '@nestjs/jwt';

@Injectable()
export class JwtAuthGuard extends SecurityJwtAuthGuard {
  constructor(jwtService: JwtService) {
    super(jwtService);
  }
}
