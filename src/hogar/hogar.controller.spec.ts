import { Test, TestingModule } from '@nestjs/testing';
import { HogarController } from './hogar.controller';
import { HogarService } from './hogar.service';
import { JwtAuthGuard } from '../security/guards/jwt-auth.guard';
import { ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

describe('HogarController', () => {
  let controller: HogarController;
  let service: HogarService;

  const mockHogarService = {
    getResumenHogar: jest
      .fn()
      .mockResolvedValue({ mes: '2026-04', total: 100 }),
    getReservasDisponibles: jest.fn().mockResolvedValue([]),
    listCuentas: jest.fn().mockResolvedValue([]),
    createCuenta: jest.fn().mockResolvedValue({}),
    listMovimientosUsoLibre: jest.fn().mockResolvedValue([]),
  };

  const mockJwtAuthGuard = {
    canActivate: (context: ExecutionContext) => {
      const req = context.switchToHttp().getRequest<{ user: any }>();
      req.user = { sub: 1, email: 'test@test.com' };
      return true;
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HogarController],
      providers: [
        {
          provide: HogarService,
          useValue: mockHogarService,
        },
        {
          provide: JwtService,
          useValue: {},
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(mockJwtAuthGuard)
      .compile();

    controller = module.get<HogarController>(HogarController);
    service = module.get<HogarService>(HogarService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getResumen', () => {
    it('should call service.getResumenHogar with user id and mes', async () => {
      const req = {
        user: { sub: 1, email: 'test@test.com' },
      } as unknown as any;
      const mes = '2026-04';
      const result = await controller.getResumen(req, mes);

      expect(service.getResumenHogar).toHaveBeenCalledWith(1, mes);
      expect(result).toEqual({ mes: '2026-04', total: 100 });
    });

    it('should use current mes if not provided', async () => {
      const req = {
        user: { sub: 1, email: 'test@test.com' },
      } as unknown as any;
      await controller.getResumen(req, '');

      const d = new Date();
      const expectedMes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      expect(service.getResumenHogar).toHaveBeenCalledWith(1, expectedMes);
    });
  });

  describe('getResume', () => {
    it('should call getResumen', async () => {
      const req = {
        user: { sub: 1, email: 'test@test.com' },
      } as unknown as any;
      const mes = '2026-04';
      const spy = jest
        .spyOn(controller, 'getResumen')
        .mockImplementation(() => Promise.resolve({} as any));
      await controller.getResume(req, mes);
      expect(spy).toHaveBeenCalledWith(req, mes);
      spy.mockRestore();
    });
  });

  describe('getReservasDisponibles', () => {
    it('should call service.getReservasDisponibles with user id', async () => {
      const req = {
        user: { sub: 1, email: 'test@test.com' },
      } as unknown as any;
      await controller.getReservasDisponibles(req);
      expect(service.getReservasDisponibles).toHaveBeenCalledWith(1);
    });
  });

  describe('listCuentas', () => {
    it('should call service.listCuentas with user id', async () => {
      const req = {
        user: { sub: 1, email: 'test@test.com' },
      } as unknown as any;
      await controller.listCuentas(req);
      expect(mockHogarService.listCuentas).toHaveBeenCalledWith(1);
    });
  });

  describe('createCuenta', () => {
    it('should call service.createCuenta with user id and dto', async () => {
      const req = {
        user: { sub: 1, email: 'test@test.com' },
      } as unknown as any;
      const dto = { nombre: 'Test', monto: 100 } as unknown as any;
      await controller.createCuenta(req, dto);
      expect(mockHogarService.createCuenta).toHaveBeenCalledWith(1, dto);
    });
  });

  describe('listMovimientos', () => {
    it('should call service.listMovimientosUsoLibre with user id and mes', async () => {
      const req = {
        user: { sub: 1, email: 'test@test.com' },
      } as unknown as any;
      const mes = '2026-04';
      await controller.listMovimientos(req, mes);
      expect(mockHogarService.listMovimientosUsoLibre).toHaveBeenCalledWith(
        1,
        mes,
      );
    });
  });
});
