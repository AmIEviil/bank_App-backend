import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { UsersModule } from 'src/users/users.module';
import { SecurityModule } from 'src/security/security.module';
import { DataSourcesModule } from 'src/data-sources/data-sources.module';
import { GmailSyncModule } from 'src/gmail-sync/gmail-sync.module';

@Module({
  imports: [UsersModule, SecurityModule, DataSourcesModule, GmailSyncModule],
  controllers: [AuthController],
  providers: [AuthService],
})
export class AuthModule {}
