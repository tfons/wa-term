/**
 * Limitador de tasa para los envíos salientes.
 *
 * **Qué es y qué no es.** Esto no protege de que WhatsApp detecte un uso
 * automatizado: su detección mira muchas más cosas (patrones de conexión,
 * contenido, cuentas nuevas). Lo único que evita es el patrón más obvio y más
 * fácil de corregir: ráfagas de decenas de mensajes en pocos segundos, que es
 * lo que produce un bucle de script mal escrito. Presentarlo como una defensa
 * real sería mentir.
 *
 * Se implementa como una **ventana deslizante de un minuto** sobre los envíos
 * propios. Una ventana deslizante y no un cubo de fichas porque el objetivo es
 * "no más de N en los últimos 60 s", que es exactamente lo que se quiere
 * comprobar, y es más fácil de explicar en el mensaje de error.
 */
export interface RateLimitConfig {
  /** Envíos permitidos por minuto. 0 desactiva el límite. */
  maxPerMinute: number;
}

export interface RateLimitDecision {
  /** Si el envío puede hacerse ahora. */
  allowed: boolean;
  /** Cuántos quedan en la ventana actual (informativo). */
  remaining: number;
  /**
   * Milisegundos que faltan para poder enviar, si `allowed` es `false`. Es el
   * tiempo hasta que el envío más antiguo salga de la ventana.
   */
  retryAfterMs: number;
}

export class RateLimiter {
  /** Marcas de tiempo (ms) de los envíos aceptados, de más antiguo a más nuevo. */
  private readonly stamps: number[] = [];

  constructor(
    private readonly config: RateLimitConfig,
    /** Inyectable para poder probar sin depender del reloj real. */
    private readonly now: () => number = () => Date.now(),
  ) {}

  get limit(): number {
    return this.config.maxPerMinute;
  }

  /** Desactiva o cambia el límite en caliente (usado al recargar la config). */
  setLimit(maxPerMinute: number): void {
    this.config.maxPerMinute = Math.max(0, Math.trunc(maxPerMinute));
  }

  /** Descarta los envíos que ya salieron de la ventana. */
  private purge(nowMs: number): void {
    const cutoff = nowMs - 60_000;
    while (this.stamps.length > 0 && this.stamps[0]! <= cutoff) this.stamps.shift();
  }

  /**
   * Comprueba si se puede enviar **sin consumir cupo**.
   *
   * Está separado de `record()` a propósito: el controlador necesita saber si
   * puede enviar antes de intentarlo (para avisar y no llamar a WhatsApp), pero
   * solo debe consumir cupo cuando el envío se confirma. Consumir en la
   * comprobación haría que un envío fallido gastara cupo.
   */
  check(): RateLimitDecision {
    if (this.config.maxPerMinute <= 0) return { allowed: true, remaining: Infinity, retryAfterMs: 0 };
    const nowMs = this.now();
    this.purge(nowMs);
    const remaining = this.config.maxPerMinute - this.stamps.length;
    if (remaining > 0) return { allowed: true, remaining, retryAfterMs: 0 };
    const oldest = this.stamps[0] ?? nowMs;
    return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, oldest + 60_000 - nowMs) };
  }

  /** Anota un envío confirmado. */
  record(): void {
    if (this.config.maxPerMinute <= 0) return;
    this.stamps.push(this.now());
  }

  /** Cuántos envíos hay contados ahora mismo (para pruebas y diagnóstico). */
  size(): number {
    this.purge(this.now());
    return this.stamps.length;
  }
}

/** Mensaje de aviso al alcanzar el límite, con el tiempo de espera redondeado. */
export function rateLimitMessage(retryAfterMs: number, limit: number): string {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return `Límite de ${limit} mensajes por minuto alcanzado. Reintenta en ${seconds} s.`;
}
