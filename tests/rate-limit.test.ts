import { describe, expect, it } from 'vitest';
import { RateLimiter, rateLimitMessage } from '../src/app/rate-limit.js';

/** Reloj falso: el limitador recibe `now` por inyección. */
function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('RateLimiter', () => {
  it('permite enviar mientras no se alcanza el límite', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 3 }, clock.now);
    for (let i = 0; i < 3; i++) {
      expect(limiter.check().allowed).toBe(true);
      limiter.record();
    }
    const cuarto = limiter.check();
    expect(cuarto.allowed).toBe(false);
    expect(cuarto.remaining).toBe(0);
  });

  it('check() no consume cupo', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 1 }, clock.now);
    // Veinte comprobaciones seguidas no deben gastar nada.
    for (let i = 0; i < 20; i++) expect(limiter.check().allowed).toBe(true);
    limiter.record();
    expect(limiter.check().allowed).toBe(false);
  });

  it('libera cupo cuando el envío más antiguo sale de la ventana', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 2 }, clock.now);
    limiter.record();
    clock.advance(30_000);
    limiter.record();
    expect(limiter.check().allowed).toBe(false);
    // A los 60 s del primero, ese sale de la ventana y hay sitio para uno.
    clock.advance(30_000);
    expect(limiter.check().allowed).toBe(true);
  });

  it('informa cuánto falta para poder reintentar', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 1 }, clock.now);
    limiter.record();
    clock.advance(10_000);
    const decision = limiter.check();
    expect(decision.allowed).toBe(false);
    // Faltan 50 s para que el único envío cumpla el minuto.
    expect(decision.retryAfterMs).toBe(50_000);
  });

  it('con límite 0 queda desactivado y no cuenta nada', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 0 }, clock.now);
    for (let i = 0; i < 100; i++) {
      expect(limiter.check().allowed).toBe(true);
      limiter.record();
    }
    expect(limiter.size()).toBe(0);
    expect(limiter.check().remaining).toBe(Infinity);
  });

  it('setLimit cambia el límite en caliente', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 5 }, clock.now);
    limiter.setLimit(1);
    expect(limiter.limit).toBe(1);
    limiter.record();
    expect(limiter.check().allowed).toBe(false);
    limiter.setLimit(10);
    expect(limiter.check().allowed).toBe(true);
  });

  it('setLimit normaliza valores negativos o decimales', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 5 }, clock.now);
    limiter.setLimit(-3);
    expect(limiter.limit).toBe(0);
    limiter.setLimit(2.9);
    expect(limiter.limit).toBe(2);
  });

  it('size() descuenta lo que ya expiró', () => {
    const clock = fakeClock();
    const limiter = new RateLimiter({ maxPerMinute: 10 }, clock.now);
    limiter.record();
    limiter.record();
    expect(limiter.size()).toBe(2);
    clock.advance(60_001);
    expect(limiter.size()).toBe(0);
  });
});

describe('rateLimitMessage', () => {
  it('redondea el tiempo de espera hacia arriba', () => {
    expect(rateLimitMessage(1, 20)).toContain('Reintenta en 1 s');
    expect(rateLimitMessage(4_500, 20)).toContain('Reintenta en 5 s');
    expect(rateLimitMessage(60_000, 20)).toContain('Reintenta en 60 s');
  });

  it('nombra el límite configurado', () => {
    expect(rateLimitMessage(1_000, 7)).toContain('Límite de 7 mensajes por minuto');
  });
});
