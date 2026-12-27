import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { User } from './users/entities/user.entity';
import { DataSource as FinancialDataSource } from './data-sources/entities/data-source.entity';
import { Transaction } from './transactions/entities/transaction.entity';
import { Category } from './categories/entities/category.entity';
import { TarjetaBancaria } from './tarjetas/entities/tarjeta-bancaria.entity';
import { CargoProgramado } from './cargos-programados/entities/cargo-programado.entity';
import { CicloFacturacion } from './ciclos-facturacion/entities/ciclo-facturacion.entity';
import { CuentaHogar } from './hogar/entities/cuenta-hogar.entity';
import { HogarMesConfig } from './hogar/entities/hogar-mes-config.entity';
import { MovimientoUsoLibre } from './hogar/entities/movimiento-uso-libre.entity';
import { ReservaRetiroHogar } from './hogar/entities/reserva-retiro-hogar.entity';
import { Reserva } from './mercado-pago/entities/reserva.entity';
import { IndicadorEconomico } from './indicadores/entities/indicador-economico.entity';

dotenv.config();

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || '5432'),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  // El runtime usa `autoLoadEntities` en AppModule; este DataSource es sólo
  // para el CLI de migraciones y hay que listarlas a mano. Si falta una, las
  // migraciones generadas no ven su tabla.
  entities: [
    User,
    FinancialDataSource,
    Transaction,
    Category,
    TarjetaBancaria,
    CargoProgramado,
    CicloFacturacion,
    CuentaHogar,
    HogarMesConfig,
    MovimientoUsoLibre,
    ReservaRetiroHogar,
    Reserva,
    IndicadorEconomico,
  ],
  migrations: [__dirname + '/migrations/*{.ts,.js}'],
});
