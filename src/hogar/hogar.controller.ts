import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { HogarService } from './hogar.service';
import { CreateCuentaDto } from './dto/create-cuenta.dto';
import { UpdateCuentaDto } from './dto/update-cuenta.dto';
import { UpsertConfigDto } from './dto/upsert-config.dto';
import { CreateRetiroDto } from './dto/create-retiro.dto';
import { CreateMovimientoUsoLibreDto } from './dto/create-movimiento-uso-libre.dto';
import {
  JwtAuthGuard,
  JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';

interface AuthenticatedRequest {
  user: JwtUserPayload & { id?: number };
}

function resolveId(user: JwtUserPayload & { id?: number }): number {
  if (!user) return 0; // Guard against undefined user if UseGuards somehow fails or is bypassed
  return user.id ?? user.sub;
}

@Controller('hogar')
@UseGuards(JwtAuthGuard)
export class HogarController {
  constructor(private readonly hogarService: HogarService) {}

  @Get('resumen')
  getResumen(@Req() req: AuthenticatedRequest, @Query('mes') mes: string) {
    const currentMes =
      mes ||
      (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      })();
    return this.hogarService.getResumenHogar(resolveId(req.user), currentMes);
  }

  @Get('resume')
  getResume(@Req() req: AuthenticatedRequest, @Query('mes') mes: string) {
    return this.getResumen(req, mes);
  }

  @Put('config')
  upsertConfig(
    @Req() req: AuthenticatedRequest,
    @Query('mes') mes: string,
    @Body() dto: UpsertConfigDto,
  ) {
    const currentMes =
      mes ||
      (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      })();
    return this.hogarService.upsertConfig(resolveId(req.user), currentMes, dto);
  }

  @Get('cuentas')
  listCuentas(@Req() req: AuthenticatedRequest) {
    return this.hogarService.listCuentas(resolveId(req.user));
  }

  @Post('cuentas')
  createCuenta(@Req() req: AuthenticatedRequest, @Body() dto: CreateCuentaDto) {
    return this.hogarService.createCuenta(resolveId(req.user), dto);
  }

  /** Crea las cuentas del mes a partir de las del último mes con cuentas. */
  @Post('cuentas/copiar')
  copiarCuentas(@Req() req: AuthenticatedRequest, @Query('mes') mes: string) {
    return this.hogarService.copiarCuentas(resolveId(req.user), mes);
  }

  @Patch('cuentas/:id')
  updateCuenta(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCuentaDto,
  ) {
    return this.hogarService.updateCuenta(resolveId(req.user), id, dto);
  }

  @Delete('cuentas/:id')
  deleteCuenta(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.hogarService.deleteCuenta(resolveId(req.user), id);
  }

  @Get('reservas-disponibles')
  getReservasDisponibles(@Req() req: AuthenticatedRequest) {
    return this.hogarService.getReservasDisponibles(resolveId(req.user));
  }

  @Post('reserva-retiros')
  createRetiro(@Req() req: AuthenticatedRequest, @Body() dto: CreateRetiroDto) {
    return this.hogarService.createRetiro(resolveId(req.user), dto);
  }

  @Delete('reserva-retiros/:id')
  deleteRetiro(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.hogarService.deleteRetiro(resolveId(req.user), id);
  }

  @Get('uso-libre')
  listMovimientos(@Req() req: AuthenticatedRequest, @Query('mes') mes: string) {
    const currentMes =
      mes ||
      (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      })();
    return this.hogarService.listMovimientosUsoLibre(
      resolveId(req.user),
      currentMes,
    );
  }

  @Post('uso-libre')
  createMovimiento(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateMovimientoUsoLibreDto,
  ) {
    return this.hogarService.createMovimientoUsoLibre(resolveId(req.user), dto);
  }

  @Delete('uso-libre/:id')
  deleteMovimiento(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.hogarService.deleteMovimientoUsoLibre(resolveId(req.user), id);
  }
}
