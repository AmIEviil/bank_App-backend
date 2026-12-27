import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/security/guards/jwt-auth.guard';
import { IndicadoresService } from './indicadores.service';
import { INDICADORES_SINCRONIZADOS } from './entities/indicador-economico.entity';

const CODIGOS_VALIDOS = new Set<string>(INDICADORES_SINCRONIZADOS);
const DATE_ONLY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

@Controller('indicadores')
@UseGuards(JwtAuthGuard)
export class IndicadoresController {
  constructor(private readonly indicadoresService: IndicadoresService) {}

  @Get()
  getUltimos() {
    return this.indicadoresService.getUltimos();
  }

  @Post('sync')
  sync() {
    return this.indicadoresService.sincronizar();
  }

  @Get(':codigo')
  getHistorico(
    @Param('codigo') codigo: string,
    @Query('desde') desde?: string,
    @Query('hasta') hasta?: string,
  ) {
    const codigoNormalizado = this.assertCodigo(codigo);
    const desdeValido = this.assertFechaOpcional(desde, 'desde');
    const hastaValido = this.assertFechaOpcional(hasta, 'hasta');

    if (Boolean(desdeValido) !== Boolean(hastaValido)) {
      throw new BadRequestException(
        'Los parámetros "desde" y "hasta" deben enviarse juntos.',
      );
    }

    if (desdeValido && hastaValido && desdeValido > hastaValido) {
      throw new BadRequestException(
        '"desde" no puede ser posterior a "hasta".',
      );
    }

    return this.indicadoresService.getHistorico(
      codigoNormalizado,
      desdeValido,
      hastaValido,
    );
  }

  private assertCodigo(codigo: string): string {
    const normalizado = (codigo || '').trim().toLowerCase();
    if (!CODIGOS_VALIDOS.has(normalizado)) {
      throw new BadRequestException(
        `Código inválido. Permitidos: ${INDICADORES_SINCRONIZADOS.join(', ')}.`,
      );
    }
    return normalizado;
  }

  private assertFechaOpcional(
    value: string | undefined,
    campo: string,
  ): string | undefined {
    if (value === undefined || value === '') {
      return undefined;
    }

    if (!DATE_ONLY.test(value)) {
      throw new BadRequestException(
        `"${campo}" debe tener formato YYYY-MM-DD.`,
      );
    }

    return value;
  }
}
