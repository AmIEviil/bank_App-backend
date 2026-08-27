import { Test, TestingModule } from '@nestjs/testing';
import { AiService } from './ai.service';

const mockFetch = jest.fn();
global.fetch = mockFetch;

const CATEGORIAS = [
  'Supermercados',
  'Restaurantes',
  'Transporte',
  'Salud',
  'Entretenimiento',
];

function mockOkResponse(content: string) {
  mockFetch.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] }),
  });
}

describe('AiService', () => {
  let service: AiService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [AiService],
    }).compile();

    service = module.get<AiService>(AiService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('retorna objeto de categorización correcto para comercio reconocible', async () => {
    mockOkResponse(
      JSON.stringify({
        nombre: 'Supermercados',
        colorHex: '#00FF00',
        palabrasClave: ['supermercado', 'alimentos'],
      }),
    );
    const result = await service.categorizarMovimiento(
      'LIDER SUPERMERCADO',
      CATEGORIAS,
    );
    expect(result.nombre).toBe('Supermercados');
    expect(result.colorHex).toBe('#00FF00');
    expect(result.palabrasClave).toContain('supermercado');
  });

  it('retorna "Sin Categorizar" cuando IA responde JSON vacío o inválido', async () => {
    mockOkResponse('{}');
    const result = await service.categorizarMovimiento(
      'XQZW CORP 99 DESCONOCIDO',
      CATEGORIAS,
    );
    expect(result.nombre).toBe('Sin Categorizar');
  });

  it('llama a NVIDIA NIM con el modelo minimaxai/minimax-m2.5', async () => {
    mockOkResponse(
      JSON.stringify({
        nombre: 'Salud',
        colorHex: '#FF0000',
        palabrasClave: [],
      }),
    );
    await service.categorizarMovimiento('FARMACIA AHUMADA', CATEGORIAS);

    const [, options] = mockFetch.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(options.body as string);
    expect(body.model).toBe('minimaxai/minimax-m2.5');
  });

  it('categoriza lote de movimientos correctamente', async () => {
    const movimientos = [
      { id: 1, descripcion: 'LIDER' },
      { id: 2, descripcion: 'SHELL' },
    ];
    mockOkResponse(
      JSON.stringify([
        {
          id: 1,
          nombre: 'Supermercado',
          colorHex: '#010101',
          palabrasClave: ['kw1'],
        },
        {
          id: 2,
          nombre: 'Combustible',
          colorHex: '#020202',
          palabrasClave: ['kw2'],
        },
      ]),
    );

    const results = await service.categorizarLoteMovimientos(
      movimientos,
      CATEGORIAS,
    );
    expect(results).toHaveLength(2);
    expect(results[0].id).toBe(1);
    expect(results[0].nombre).toBe('Supermercado');
    expect(results[1].id).toBe(2);
    expect(results[1].nombre).toBe('Combustible');
  });
});
