import { Injectable, Logger } from '@nestjs/common';
import {
  IndicadorCodigo,
  INDICADORES_SINCRONIZADOS,
} from './entities/indicador-economico.entity';

/** Un indicador tal como lo devuelve mindicador.cl. */
export interface MindicadorValor {
  codigo: string;
  nombre: string;
  unidadMedida: string;
  /** Fecha del valor en formato YYYY-MM-DD. */
  fecha: string;
  valor: number;
}

interface MindicadorRawValor {
  codigo?: unknown;
  nombre?: unknown;
  unidad_medida?: unknown;
  fecha?: unknown;
  valor?: unknown;
}

const DEFAULT_API_URL = 'https://mindicador.cl/api';
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 3;

@Injectable()
export class MindicadorClient {
  private readonly logger = new Logger(MindicadorClient.name);
  private readonly apiUrl = process.env.MINDICADOR_API_URL || DEFAULT_API_URL;

  /**
   * Trae el snapshot diario y devuelve solo los códigos que sincronizamos.
   * Un código malformado se descarta sin tumbar el resto.
   */
  async fetchIndicadores(): Promise<MindicadorValor[]> {
    const payload = await this.fetchWithRetry();
    const valores: MindicadorValor[] = [];

    for (const codigo of INDICADORES_SINCRONIZADOS) {
      const parsed = this.parseValor(codigo, payload[codigo]);
      if (parsed) {
        valores.push(parsed);
      } else {
        this.logger.warn(
          `mindicador.cl no devolvió un valor válido para "${codigo}".`,
        );
      }
    }

    return valores;
  }

  private async fetchWithRetry(): Promise<Record<string, unknown>> {
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        return await this.fetchOnce();
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Intento ${attempt}/${MAX_ATTEMPTS} contra mindicador.cl falló: ${message}`,
        );

        if (attempt < MAX_ATTEMPTS) {
          await this.sleep(attempt * 2000);
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('No se pudo consultar mindicador.cl.');
  }

  private async fetchOnce(): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(this.apiUrl, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`mindicador.cl respondió ${response.status}.`);
      }

      const body: unknown = await response.json();
      if (!body || typeof body !== 'object') {
        throw new Error('Respuesta de mindicador.cl no es un objeto JSON.');
      }

      return body as Record<string, unknown>;
    } finally {
      clearTimeout(timeout);
    }
  }

  private parseValor(
    codigo: IndicadorCodigo,
    raw: unknown,
  ): MindicadorValor | null {
    if (!raw || typeof raw !== 'object') {
      return null;
    }

    const item = raw as MindicadorRawValor;
    const valor = Number(item.valor);
    const fecha = this.toDateOnly(item.fecha);

    if (!Number.isFinite(valor) || !fecha) {
      return null;
    }

    return {
      codigo,
      nombre: typeof item.nombre === 'string' ? item.nombre : codigo,
      unidadMedida:
        typeof item.unidad_medida === 'string' ? item.unidad_medida : '',
      fecha,
      valor,
    };
  }

  /**
   * mindicador.cl entrega la fecha en UTC apuntando a medianoche local (-04:00),
   * así que tomamos el día en zona Santiago para no correrlo un día.
   */
  private toDateOnly(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return null;
    }

    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });

    return formatter.format(parsed);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
