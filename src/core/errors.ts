/**
 * Erro com mensagem pronta para mostrar ao usuário (no site ou no WhatsApp).
 * `code` é um código curto que aparece na resposta e ajuda a achar o problema no log.
 */
export class ConversionError extends Error {
  readonly code: string;
  constructor(message: string, code = 'CONVERSAO') {
    super(message);
    this.name = 'ConversionError';
    this.code = code;
  }
}

/** Falha interna de uma ferramenta (FFmpeg/ffprobe). A mensagem é técnica, só para o log. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

/** Texto seguro para mostrar ao usuário final. */
export function userMessage(error: unknown): string {
  if (error instanceof ConversionError) return error.message;
  return 'Algo deu errado ao criar a figurinha. Tente de novo em instantes.';
}
