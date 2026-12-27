import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { BancoChileModule } from './banco-chile/banco-chile.module';
import { RabbitMqModule } from './rabbit-mq/rabbit-mq.module';
import { UsersModule } from './users/users.module';
import { DataSourcesModule } from './data-sources/data-sources.module';
import { CategoriesModule } from './categories/categories.module';
import { TransactionsModule } from './transactions/transactions.module';
import { AuthModule } from './auth/auth.module';
import { AiModule } from './ai/ai.module';
import { GmailSyncModule } from './gmail-sync/gmail-sync.module';
import { MercadoPagoModule } from './mercado-pago/mercado-pago.module';
import { TarjetasModule } from './tarjetas/tarjetas.module';
import { HogarModule } from './hogar/hogar.module';
import { CargosProgramadosModule } from './cargos-programados/cargos-programados.module';
import { IndicadoresModule } from './indicadores/indicadores.module';
import { CiclosFacturacionModule } from './ciclos-facturacion/ciclos-facturacion.module';
import { EstadosCuentaModule } from './estados-cuenta/estados-cuenta.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || '5432'),
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      autoLoadEntities: true,
      synchronize: true, // Solo en desarrollo
      // migrationsRun: true,
      extra: {
        max: 10, // <= conexiones máximas por instancia
        idleTimeoutMillis: 30000, // cierra conexiones inactivas tras 30s
      },
      migrations: [__dirname + '/migrations/*{.ts,.js}'],
    }),
    BancoChileModule,
    RabbitMqModule,
    UsersModule,
    DataSourcesModule,
    CategoriesModule,
    TransactionsModule,
    AuthModule,
    AiModule,
    GmailSyncModule,
    MercadoPagoModule,
    TarjetasModule,
    HogarModule,
    CargosProgramadosModule,
    IndicadoresModule,
    CiclosFacturacionModule,
    EstadosCuentaModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
