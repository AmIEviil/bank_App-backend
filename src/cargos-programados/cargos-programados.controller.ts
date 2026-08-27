import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  JwtAuthGuard,
  type JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';
import { CargosProgramadosService } from './cargos-programados.service';
import { CreateCargoProgramadoDto } from './dto/create-cargo-programado.dto';
import { UpdateCargoProgramadoDto } from './dto/update-cargo-programado.dto';

interface AuthenticatedRequest {
  user: JwtUserPayload;
}

@Controller('cargos-programados')
@UseGuards(JwtAuthGuard)
export class CargosProgramadosController {
  constructor(private readonly cargosService: CargosProgramadosService) {}

  @Get('me')
  findAll(@Req() req: AuthenticatedRequest) {
    return this.cargosService.findAllForUser(req.user);
  }

  @Post('me')
  create(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateCargoProgramadoDto,
  ) {
    return this.cargosService.create(req.user, dto);
  }

  @Patch('me/:id')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCargoProgramadoDto,
  ) {
    return this.cargosService.update(req.user, id, dto);
  }

  @Delete('me/:id')
  remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.cargosService.remove(req.user, id);
  }
}
