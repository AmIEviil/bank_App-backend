import { Injectable, Inject, NotFoundException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClientProxy } from '@nestjs/microservices';
import { Reserva } from './entities/reserva.entity';
import { DataSource } from 'src/data-sources/entities/data-source.entity';
import { User } from 'src/users/entities/user.entity';
import { DataSourceType } from 'src/common/enums/data-source-type.enum';
import { DataSourceStatus } from 'src/common/enums/data-source-status.enum';
import { NotificacionesGateway } from 'src/websockets/notificaciones.gateway';
import { SaveReservesDto } from './dto/save-reserves.dto';

interface MfaSession {
  status: 'pending' | 'completed';
  userId: number;
  createdAt: number;
}

@Injectable()
export class MercadoPagoService {
  private readonly logger = new Logger(MercadoPagoService.name);
  private readonly mfaSessions = new Map<string, MfaSession>();

  constructor(
    @Inject('RABBITMQ_MERCADOPAGO_SERVICE')
    private readonly client: ClientProxy,
    @InjectRepository(Reserva)
    private readonly reservaRepo: Repository<Reserva>,
    @InjectRepository(DataSource)
    private readonly dataSourceRepo: Repository<DataSource>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly notificaciones: NotificacionesGateway,
  ) {}

  triggerSync(userId: number, email: string, password: string) {
    this.client.emit('scrape_mercadopago', { userId, email, password });
    return { status: 'Mensaje enviado a cola-mercadopago' };
  }

  registerMfaChallenge(sessionId: string, userId: number) {
    this.mfaSessions.set(sessionId, {
      status: 'pending',
      userId,
      createdAt: Date.now(),
    });
    this.notificaciones.notificarMfaChallenge(userId, sessionId);
    this.logger.log(
      `MFA challenge registered — session=${sessionId} user=${userId}`,
    );
    return { ok: true };
  }

  getMfaStatus(sessionId: string) {
    const session = this.mfaSessions.get(sessionId);
    if (!session) throw new NotFoundException('MFA session not found');
    return { status: session.status };
  }

  completeMfa(sessionId: string) {
    const session = this.mfaSessions.get(sessionId);
    if (!session) throw new NotFoundException('MFA session not found');
    session.status = 'completed';
    this.logger.log(`MFA completed — session=${sessionId}`);
    return { ok: true };
  }

  async saveReservas(dto: SaveReservesDto): Promise<string> {
    const user = await this.userRepo.findOne({ where: { id: dto.userId } });
    if (!user) throw new NotFoundException(`User ${dto.userId} not found`);

    let fuente = await this.dataSourceRepo.findOne({
      where: {
        usuario: { id: dto.userId },
        tipo: DataSourceType.MERCADO_PAGO,
        identificador: dto.email,
      },
    });

    if (!fuente) {
      fuente = this.dataSourceRepo.create({
        usuario: user,
        tipo: DataSourceType.MERCADO_PAGO,
        identificador: dto.email,
        estado: DataSourceStatus.ACTIVO,
      });
      fuente = await this.dataSourceRepo.save(fuente);
    }

    const reservas = dto.reservas.map((r) => ({
      usuario: { id: user.id } as User,
      fuente: { id: fuente.id } as DataSource,
      nombre: r.nombre,
      monto: String(r.monto),
      updatedAt: new Date(),
    }));

    await this.reservaRepo.upsert(
      reservas as Parameters<typeof this.reservaRepo.upsert>[0],
      {
        conflictPaths: ['usuario', 'fuente', 'nombre'],
        skipUpdateIfNoValuesChanged: false,
      },
    );

    const resumen = `${dto.reservas.length} reserva(s) sincronizadas correctamente.`;
    this.notificaciones.notificarReservasGuardadas(dto.userId, resumen);
    this.logger.log(
      `Reservas guardadas — user=${dto.userId} count=${dto.reservas.length}`,
    );
    return resumen;
  }

  async getMisReservas(userId: number): Promise<Reserva[]> {
    return this.reservaRepo.find({
      where: {
        usuario: { id: userId },
        fuente: { tipo: DataSourceType.MERCADO_PAGO },
      },
      order: { nombre: 'ASC' },
    });
  }
}
