// src/ai/ai.service.ts
import { Injectable } from '@nestjs/common';
import { GoogleGenerativeAI } from '@google/generative-ai';

@Injectable()
export class AiService {
  // Inicializamos el cliente de IA con tu API Key (idealmente desde variables de entorno)
  private genAI = new GoogleGenerativeAI(
    process.env.GEMINI_API_KEY || 'TU_API_KEY',
  );

  /**
   * Toma la descripción de un gasto y devuelve la categoría correcta.
   */
  async categorizarMovimiento(
    descripcionComercio: string,
    categoriasExistentes: string[],
  ): Promise<string> {
    // Usamos un modelo rápido y eficiente
    const model = this.genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });

    // Armamos un "Prompt" (instrucción) estricto para que la IA no alucine
    const prompt = `
      Eres un asistente financiero experto. Tu tarea es categorizar un gasto bancario.
      
      Gasto a categorizar: "${descripcionComercio}"
      Categorías disponibles: [${categoriasExistentes.join(', ')}]
      
      Reglas:
      1. Debes elegir la categoría que mejor se adapte al gasto.
      2. Si no estás seguro, responde exactamente "Sin Categorizar".
      3. IMPORTANTE: Responde ÚNICAMENTE con el nombre de la categoría. No agregues puntos, ni comillas, ni explicaciones.
    `;

    try {
      const result = await model.generateContent(prompt);
      const categoriaSugerida = result.response.text().trim();
      return categoriaSugerida;
    } catch (error) {
      console.error('Error al consultar a la IA:', error);
      return 'Sin Categorizar';
    }
  }
}
