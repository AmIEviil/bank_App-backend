/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BancoChile } from './entity/bancoChile.entity';
import { Repository } from 'typeorm';
import {
  formatMovimientos,
  Movimiento,
} from 'src/utils/formatMovimientos.utils';

export interface FormattedBancoChile {
  id: number;
  rut: string;
  movimientos: Movimiento[];
}

@Injectable()
export class BancoChileService {
  @InjectRepository(BancoChile)
  private readonly bancoChileRepository: Repository<BancoChile>;

  async saveData(rut: string, movimientos: any): Promise<string> {
    const existing = await this.bancoChileRepository.findOne({
      where: { rut },
    });
    if (existing) {
      existing.movimientos = JSON.stringify(movimientos);
      const updated = await this.bancoChileRepository.save(existing);
      console.log(`Updated BancoChile entity with ID: ${updated.id}`);
      return `Data updated for RUT: ${updated.rut}`;
    }

    const saved = await this.bancoChileRepository.save({
      rut,
      movimientos: JSON.stringify(movimientos),
    });
    console.log(`Saved BancoChile entity with ID: ${saved.id}`);
    return `Data saved with RUT: ${saved.rut}`;
  }

  async getData(rut: string): Promise<FormattedBancoChile | null> {
    const data = await this.bancoChileRepository.findOne({
      where: { rut },
    });

    const formattedData = data
      ? {
          id: data.id,
          rut: data.rut,
          movimientos: formatMovimientos(data.movimientos),
        }
      : null;
    return formattedData;
  }
}
