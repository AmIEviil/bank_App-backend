import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { BancoChileService, FormattedBancoChile } from './banco-chile.service';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';

@Controller('banco-chile')
export class BancoChileController {
  constructor(
    private readonly bancoChileService: BancoChileService,
    private readonly notificaciones: NotificacionesGateway,
  ) {}

  @Post('save-data')
  async saveData(
    @Body()
    body: {
      rut: string;
      movimientos: unknown;
      sourceType?: string;
      interface?: string;
    },
  ): Promise<{ token: string }> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const { rut, movimientos, sourceType } = body;
    const token = await this.bancoChileService.saveData(
      rut,
      movimientos,
      sourceType,
    );
    this.notificaciones.notificarScrapingTerminado(
      rut,
      'Los datos se han guardado correctamente.',
    );
    return { token };
  }

  @Get('get-data/:rut')
  async getData(
    @Param('rut') rut: string,
    @Query('sourceType') sourceType?: string,
  ): Promise<FormattedBancoChile> {
    const data = await this.bancoChileService.getData(rut, sourceType);
    if (!data) {
      throw new NotFoundException(`No se encontraron datos para el RUT: ${rut}`);
    }
    return data;
  }
}
