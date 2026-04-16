import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { User } from './users/entities/user.entity';
import { DataSource as FinancialDataSource } from './data-sources/entities/data-source.entity';
import { Transaction } from './transactions/entities/transaction.entity';
import { Category } from './categories/entities/category.entity';

dotenv.config();

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || '5432'),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  entities: [User, FinancialDataSource, Transaction, Category],
  migrations: [__dirname + '/migrations/*{.ts,.js}'],
});
