import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from 'src/users/entities/user.entity';
import { TarjetaBancaria } from 'src/tarjetas/entities/tarjeta-bancaria.entity';
import { SecurityModule } from 'src/security/security.module';
import { CargoProgramado } from './entities/cargo-programado.entity';
import { CargosProgramadosService } from './cargos-programados.service';
import { CargosProgramadosController } from './cargos-programados.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([CargoProgramado, User, TarjetaBancaria]),
    SecurityModule,
  ],
  providers: [CargosProgramadosService],
  controllers: [CargosProgramadosController],
  exports: [TypeOrmModule],
})
export class CargosProgramadosModule {}
