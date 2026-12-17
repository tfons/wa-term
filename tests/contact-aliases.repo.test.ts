import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ContactAliasRepo } from '../src/store/contact-aliases.repo.js';
import { openDatabase, type Db } from '../src/store/db.js';

const PN = '5491133333333@s.whatsapp.net';
const LID = '99887766554433@lid';
const OTRO_PN = '5491144444444@s.whatsapp.net';
const OTRO_LID = '11223344556677@lid';

describe('ContactAliasRepo', () => {
  let db: Db;
  let repo: ContactAliasRepo;

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new ContactAliasRepo(db);
  });

  afterEach(() => {
    db.close();
  });

  it('guarda y devuelve un alias', () => {
    repo.set(LID, PN, 'lid');
    const alias = repo.get(LID);
    expect(alias).not.toBeNull();
    expect(alias?.canonicalJid).toBe(PN);
    expect(alias?.source).toBe('lid');
    expect(alias?.updatedAt).toBeGreaterThan(0);
  });

  it('actualiza el destino si el mismo jid aprende un canónico nuevo', () => {
    repo.set(LID, PN);
    repo.set(LID, OTRO_PN, 'mapping');
    expect(repo.count()).toBe(1);
    expect(repo.get(LID)?.canonicalJid).toBe(OTRO_PN);
    expect(repo.get(LID)?.source).toBe('mapping');
  });

  it('ignora alias vacíos o de un jid consigo mismo', () => {
    repo.set('', PN);
    repo.set(LID, '');
    repo.set(LID, LID);
    expect(repo.count()).toBe(0);
  });

  it('resuelve del lid al teléfono', () => {
    repo.set(LID, PN);
    expect(repo.resolve(LID)).toBe(PN);
  });

  it('devuelve el mismo jid cuando no hay alias', () => {
    expect(repo.resolve(OTRO_PN)).toBe(OTRO_PN);
  });

  it('sigue una cadena de alias hasta el final', () => {
    repo.set(LID, PN);
    repo.set(PN, OTRO_PN);
    expect(repo.resolve(LID)).toBe(OTRO_PN);
  });

  it('no se cuelga con un ciclo de alias mutuos', () => {
    // Sin el tope de saltos y el conjunto de visitados esto sería un bucle
    // infinito dentro del manejador de cada mensaje entrante.
    repo.set(LID, PN);
    repo.set(PN, LID);
    const resultado = repo.resolve(LID, 8);
    expect([LID, PN]).toContain(resultado);
  });

  it('setMany registra todos los pares en una transacción', () => {
    repo.setMany([
      { jid: LID, canonicalJid: PN },
      { jid: OTRO_LID, canonicalJid: OTRO_PN },
    ]);
    expect(repo.count()).toBe(2);
    expect(repo.resolve(OTRO_LID)).toBe(OTRO_PN);
  });

  it('listByCanonical encuentra los lid que apuntan a un teléfono', () => {
    repo.set(LID, PN, 'lid');
    repo.set(OTRO_LID, PN, 'mapping');
    const lista = repo.listByCanonical(PN);
    expect(lista.map((a) => a.jid).sort()).toEqual([LID, OTRO_LID].sort());
  });

  it('un jid solo puede apuntar a un canónico: la última evidencia gana', () => {
    // La tabla tiene `jid` como clave primaria, así que dos evidencia distintas
    // sobre el mismo origen no se acumulan. Si WhatsApp cambiara el teléfono
    // asociado a un LID, lo correcto es quedarse con lo último que dijo, no
    // arrastrar un destino obsoleto.
    repo.set(LID, PN, 'lid');
    repo.set(LID, OTRO_PN, 'mapping');
    expect(repo.resolve(LID)).toBe(OTRO_PN);
    expect(repo.listByCanonical(PN)).toEqual([]);
    expect(repo.listByCanonical(OTRO_PN).map((a) => a.jid)).toEqual([LID]);
  });

  it('sobrevive a la reapertura de la base de datos', () => {
    const home = mkdtempSync(join(tmpdir(), 'wa-term-alias-'));
    const file = join(home, 'cache.db');
    try {
      const primera = openDatabase(file);
      new ContactAliasRepo(primera).set(LID, PN, 'lid');
      primera.close();

      const segunda = openDatabase(file);
      expect(new ContactAliasRepo(segunda).resolve(LID)).toBe(PN);
      segunda.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
