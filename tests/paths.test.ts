import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isValidProfileName, resolvePaths } from '../src/config/paths.js';

describe('isValidProfileName', () => {
  it('acepta nombres razonables', () => {
    for (const name of ['trabajo', 'personal', 'cuenta-2', 'a', 'Cliente_2025', 'x'.repeat(32)]) {
      expect(isValidProfileName(name), name).toBe(true);
    }
  });

  it('rechaza lo que podría escapar de la carpeta de datos', () => {
    // Cada uno de estos, si se aceptara, escribiría fuera de ~/.wa-term o
    // apuntaría a una ruta arbitraria del sistema.
    for (const name of ['../otro', '..', '.', 'a/b', 'a\\b', '/etc', 'C:\\Users', '~/x', '']) {
      expect(isValidProfileName(name), name).toBe(false);
    }
  });

  it('rechaza nombres reservados de Windows', () => {
    for (const name of ['con', 'CON', 'prn', 'aux', 'nul', 'com1', 'COM9', 'lpt1']) {
      expect(isValidProfileName(name), name).toBe(false);
    }
  });

  it('rechaza nombres que empiezan por guion o son demasiado largos', () => {
    expect(isValidProfileName('-cuenta')).toBe(false);
    expect(isValidProfileName('_cuenta')).toBe(false);
    expect(isValidProfileName('x'.repeat(33))).toBe(false);
  });

  it('rechaza caracteres raros aunque el resto sea válido', () => {
    expect(isValidProfileName('tra bajo')).toBe(false);
    expect(isValidProfileName('año')).toBe(false);
    expect(isValidProfileName('cuenta;rm -rf /')).toBe(false);
  });
});

describe('resolvePaths', () => {
  it('usa ~/.wa-term por defecto', () => {
    const paths = resolvePaths({});
    expect(paths.home).toBe(join(homedir(), '.wa-term'));
    expect(paths.profile).toBeNull();
    expect(paths.dbFile).toBe(join(homedir(), '.wa-term', 'cache.db'));
  });

  it('aparta cada perfil en su propia carpeta', () => {
    const trabajo = resolvePaths({}, 'trabajo');
    const personal = resolvePaths({}, 'personal');
    expect(trabajo.home).toBe(join(homedir(), '.wa-term', 'profiles', 'trabajo'));
    expect(personal.home).toBe(join(homedir(), '.wa-term', 'profiles', 'personal'));
    // Las credenciales y la caché de dos cuentas no deben tocarse nunca.
    expect(trabajo.authDir).not.toBe(personal.authDir);
    expect(trabajo.dbFile).not.toBe(personal.dbFile);
    expect(trabajo.profile).toBe('trabajo');
  });

  it('WA_TERM_HOME gana sobre el perfil', () => {
    // Quien aísla una sesión con una ruta absoluta espera esa carpeta exacta,
    // no una subcarpeta suya.
    const paths = resolvePaths({ WA_TERM_HOME: '/tmp/caja' }, 'trabajo');
    expect(paths.home).toBe('/tmp/caja');
  });

  it('ignora un perfil inválido en vez de escribir fuera de sitio', () => {
    const paths = resolvePaths({}, '../otro');
    expect(paths.home).toBe(join(homedir(), '.wa-term'));
    expect(paths.profile).toBeNull();
  });

  it('WA_TERM_HOME vacío o con espacios no cuenta', () => {
    expect(resolvePaths({ WA_TERM_HOME: '' }).home).toBe(join(homedir(), '.wa-term'));
    expect(resolvePaths({ WA_TERM_HOME: '   ' }).home).toBe(join(homedir(), '.wa-term'));
  });
});
