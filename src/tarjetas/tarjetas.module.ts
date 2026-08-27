import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TarjetaBancaria } from './entities/tarjeta-bancaria.entity';
import { TarjetasService } from './tarjetas.service';
import { TarjetasController } from './tarjetas.controller';
import { User } from 'src/users/entities/user.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { SecurityModule } from 'src/security/security.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([TarjetaBancaria, User, DataSource]),
    SecurityModule,
  ],
  providers: [TarjetasService],
  controllers: [TarjetasController],
})
export class TarjetasModule {}
