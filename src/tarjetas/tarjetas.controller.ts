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
import { TarjetasService } from './tarjetas.service';
import { CreateTarjetaDto } from './dto/create-tarjeta.dto';
import { UpdateTarjetaDto } from './dto/update-tarjeta.dto';
import {
  JwtAuthGuard,
  type JwtUserPayload,
} from 'src/security/guards/jwt-auth.guard';

interface AuthenticatedRequest {
  user: JwtUserPayload;
}

@Controller('tarjetas')
@UseGuards(JwtAuthGuard)
export class TarjetasController {
  constructor(private readonly tarjetasService: TarjetasService) {}

  @Get('me')
  findAll(@Req() req: AuthenticatedRequest) {
    return this.tarjetasService.findAllForUser(req.user);
  }

  @Post('me')
  create(@Req() req: AuthenticatedRequest, @Body() dto: CreateTarjetaDto) {
    return this.tarjetasService.create(req.user, dto);
  }

  @Patch('me/:id')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTarjetaDto,
  ) {
    return this.tarjetasService.update(req.user, id, dto);
  }

  @Delete('me/:id')
  remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.tarjetasService.remove(req.user, id);
  }
}
