import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { MercadoPagoService } from './mercado-pago.service';
import { SaveReservesDto } from './dto/save-reserves.dto';
import { TriggerSyncDto } from './dto/trigger-sync.dto';
import {
  JwtAuthGuard,
  type JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';
import { Public } from 'src/auth/decorators/public.decorator';

interface AuthenticatedRequest {
  user: JwtUserPayload;
}

@Controller('mercado-pago')
export class MercadoPagoController {
  constructor(private readonly mercadoPagoService: MercadoPagoService) {}

  @Post('sync')
  @UseGuards(JwtAuthGuard)
  triggerSync(@Body() dto: TriggerSyncDto, @Req() req: AuthenticatedRequest) {
    return this.mercadoPagoService.triggerSync(
      req.user.sub,
      dto.email,
      dto.password,
    );
  }

  @Get('mis-reservas')
  @UseGuards(JwtAuthGuard)
  async getMisReservas(@Req() req: AuthenticatedRequest) {
    return this.mercadoPagoService.getMisReservas(req.user.sub);
  }

  @Post('mfa-continue/:sessionId')
  @UseGuards(JwtAuthGuard)
  completeMfa(@Param('sessionId') sessionId: string) {
    return this.mercadoPagoService.completeMfa(sessionId);
  }

  // --- Crawler endpoints (no JWT — called from Python) ---

  @Public()
  @Post('save-reserves')
  async saveReserves(@Body() dto: SaveReservesDto) {
    const resumen = await this.mercadoPagoService.saveReservas(dto);
    return { message: resumen };
  }

  @Public()
  @Post('mfa-challenge')
  registerMfaChallenge(@Body() body: { sessionId: string; userId: number }) {
    return this.mercadoPagoService.registerMfaChallenge(
      body.sessionId,
      body.userId,
    );
  }

  @Public()
  @Get('mfa-status/:sessionId')
  getMfaStatus(@Param('sessionId') sessionId: string) {
    return this.mercadoPagoService.getMfaStatus(sessionId);
  }
}
