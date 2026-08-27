import { Injectable } from '@nestjs/common';
import { Logger } from '@nestjs/common';

interface NvidiaChoice {
  message: { content: string };
}

interface NvidiaResponse {
  choices: NvidiaChoice[];
}

export interface CategorizacionResultado {
  nombre: string;
  colorHex: string;
  palabrasClave: string[];
}

export interface BatchCategorizacionItem extends CategorizacionResultado {
  id: number;
}

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly apiKey = process.env.NVIDIA_API_KEY ?? '';
  private readonly baseUrl = 'https://integrate.api.nvidia.com/v1';
  private readonly model = 'minimaxai/minimax-m2.5';

  private cleanJsonResponse(content: string): string {
    // Eliminar etiquetas de razonamiento <think>...</think>
    const cleaned = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

    // Buscar el primer { y el último } para extraer solo el bloque JSON
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    const firstBracket = cleaned.indexOf('[');
    const lastBracket = cleaned.lastIndexOf(']');

    // Determinar si es objeto o array basándose en qué aparece primero/último
    let start = -1;
    let end = -1;

    if (
      firstBrace !== -1 &&
      (firstBracket === -1 || firstBrace < firstBracket)
    ) {
      start = firstBrace;
      end = lastBrace;
    } else if (firstBracket !== -1) {
      start = firstBracket;
      end = lastBracket;
    }

    if (start !== -1 && end !== -1 && end > start) {
      return cleaned.substring(start, end + 1);
    }

    return cleaned;
  }

  async categorizarMovimiento(
    descripcionComercio: string,
    categoriasExistentes: string[],
  ): Promise<CategorizacionResultado> {
    const prompt = `Eres un asistente financiero experto con conocimiento del mercado chileno y global. Tu tarea es categorizar un gasto bancario analizando el comercio.

Gasto a categorizar: "${descripcionComercio}"
Categorías existentes: [${categoriasExistentes.join(', ')}]

Reglas de Oro:
1. IDENTIFICACIÓN DE RUBRO: Investiga o deduce el rubro del comercio. Ejemplo: "DUOC" o "UC" -> Educación/Estudios, "LIDER" o "JUMBO" -> Supermercado, "SHELL" -> Combustible.
2. PRIORIDAD: Si el rubro coincide con una categoría existente, úsala. Si no existe, crea una nueva lógica basada en el rubro (ej: "Suscripciones", "Salud", "Transporte").
3. COLOR: Asigna un color hexadecimal coherente (ej: verde para ingresos/ahorro, rojo para deudas, azul para servicios).
4. PALABRAS CLAVE: Genera 3-5 términos técnicos o etiquetas que definan al comercio (ej: "universidad", "educacion", "arancel").
5. FALLBACK: Si el comercio es críptico, usa la categoría que más sentido haga por contexto.

Responde ÚNICAMENTE con este JSON:
{
  "nombre": "Nombre Categoría",
  "colorHex": "#RRGGBB",
  "palabrasClave": ["kw1", "kw2"]
}`;

    try {
      this.logger.debug(
        `Enviando prompt a NVIDIA NIM (${this.model}): ${prompt}`,
      );
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.1,
          max_tokens: 300,
          response_format: { type: 'json_object' },
        }),
      });

      if (!response.ok) {
        throw new Error(`NVIDIA NIM error: ${response.status}`);
      }

      const data = (await response.json()) as NvidiaResponse;
      const rawContent = data.choices[0]?.message?.content ?? '{}';
      const content = this.cleanJsonResponse(rawContent);
      const parsed = JSON.parse(content) as CategorizacionResultado;

      return {
        nombre: parsed.nombre || 'Sin Categorizar',
        colorHex: parsed.colorHex || '#999999',
        palabrasClave: parsed.palabrasClave || [],
      };
    } catch (error) {
      this.logger.error('Error al consultar NVIDIA NIM:', error);
      return {
        nombre: 'Sin Categorizar',
        colorHex: '#999999',
        palabrasClave: [],
      };
    }
  }

  async categorizarLoteMovimientos(
    movimientos: Array<{ id: number; descripcion: string }>,
    categoriasExistentes: string[],
  ): Promise<BatchCategorizacionItem[]> {
    const prompt = `Eres un asistente financiero experto. Categoriza la siguiente lista de movimientos bancarios.

Movimientos a procesar:
${JSON.stringify(movimientos)}

Categorías existentes: [${categoriasExistentes.join(', ')}]

Reglas:
1. Para cada movimiento, identifica el rubro y asigna una categoría (existente o nueva).
2. Genera colorHex y palabrasClave para cada categoría asignada.
3. Responde ÚNICAMENTE con un array JSON de objetos, manteniendo el "id" original de cada movimiento.

Formato esperado:
[
  {
    "id": 123,
    "nombre": "Categoría",
    "colorHex": "#RRGGBB",
    "palabrasClave": ["kw1", "kw2"]
  },
  ...
]`;

    try {
      this.logger.debug(
        `Enviando lote de ${movimientos.length} movimientos a NVIDIA NIM (${this.model})`,
      );
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.1,
          max_tokens: 3000,
          response_format: { type: 'json_object' },
        }),
      });

      if (!response.ok) {
        throw new Error(`NVIDIA NIM error: ${response.status}`);
      }

      const data = (await response.json()) as NvidiaResponse;
      const rawContent = data.choices[0]?.message?.content ?? '[]';
      const content = this.cleanJsonResponse(rawContent);

      let result = JSON.parse(content);
      if (!Array.isArray(result) && result.items) result = result.items;
      if (!Array.isArray(result) && result.categorizaciones)
        result = result.categorizaciones;

      return Array.isArray(result) ? result : [];
    } catch (error) {
      this.logger.error('Error en categorización por lote:', error);
      return [];
    }
  }
}
