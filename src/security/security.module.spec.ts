import { ConfigService } from '@nestjs/config';
import { crearJwtOptions } from './security.module';

describe('crearJwtOptions', () => {
  const crear = (env: Record<string, string>) =>
    crearJwtOptions({ get: (key: string) => env[key] } as ConfigService);

  it('usa la clave configurada y una hora por defecto', () => {
    expect(crear({ JWT_SECRET: 'propia' })).toEqual({
      secret: 'propia',
      signOptions: { expiresIn: 3600 },
    });
  });

  it.each([
    {},
    { JWT_SECRET: ' ' },
    { JWT_SECRET: 'dev-jwt-secret-change-me' },
  ])('no arranca con una clave ausente o pública: %j', (env) => {
    expect(() => crear(env as Record<string, string>)).toThrow('JWT_SECRET');
  });
});
