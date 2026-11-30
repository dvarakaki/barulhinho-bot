/** Fila simples: no máximo `concurrency` conversões ao mesmo tempo (FFmpeg é pesado). */
export class WorkQueue {
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly concurrency: number;
  private readonly maxWaiting: number;

  constructor(concurrency: number, maxWaiting = 50) {
    this.concurrency = Math.max(1, concurrency);
    this.maxWaiting = maxWaiting;
  }

  get pending(): number { return this.waiting.length; }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) {
      if (this.waiting.length >= this.maxWaiting) throw new QueueFullError();
      await new Promise<void>(resolve => this.waiting.push(resolve));
    }
    this.running++;
    try { return await work(); }
    finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}

export class QueueFullError extends Error {
  constructor() { super('Muita gente criando figurinha agora. Tente de novo em um minuto.'); }
}

/** No máximo `limit` ações por chave (pessoa, IP, grupo) numa janela de tempo. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  hit(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter(t => t > now - this.windowMs);
    if (recent.length >= this.limit) { this.hits.set(key, recent); return false; }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000)
      for (const [k, times] of this.hits) if (!times.some(t => t > now - this.windowMs)) this.hits.delete(k);
    return true;
  }
}
