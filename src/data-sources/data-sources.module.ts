import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from './entities/data-source.entity';
import { DataSourcesService } from './data-sources.service';
import { DataSourcesController } from './data-sources.controller';
import { User } from 'src/users/entities/user.entity';
import { SecurityModule } from 'src/security/security.module';

@Module({
  imports: [TypeOrmModule.forFeature([DataSource, User]), SecurityModule],
  providers: [DataSourcesService],
  controllers: [DataSourcesController],
  exports: [DataSourcesService, TypeOrmModule],
})
export class DataSourcesModule {}
