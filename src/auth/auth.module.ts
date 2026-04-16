import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { UsersModule } from 'src/users/users.module';
import { SecurityModule } from 'src/security/security.module';
import { DataSourcesModule } from 'src/data-sources/data-sources.module';

@Module({
  imports: [UsersModule, SecurityModule, DataSourcesModule],
  controllers: [AuthController],
  providers: [AuthService],
})
export class AuthModule {}
