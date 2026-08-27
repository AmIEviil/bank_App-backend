import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SecurityModule } from 'src/security/security.module';
import { IndicadorEconomico } from './entities/indicador-economico.entity';
import { IndicadoresService } from './indicadores.service';
import { IndicadoresController } from './indicadores.controller';
import { MindicadorClient } from './mindicador.client';

@Module({
  imports: [TypeOrmModule.forFeature([IndicadorEconomico]), SecurityModule],
  providers: [IndicadoresService, MindicadorClient],
  controllers: [IndicadoresController],
  exports: [IndicadoresService],
})
export class IndicadoresModule {}
