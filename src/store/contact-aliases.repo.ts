import type { Db } from './db.js';

/**
 * Alias de identidad de contacto.
 *
 * WhatsApp identifica a una misma persona de dos formas: por teléfono
 * (`<numero>@s.whatsapp.net`) y por LID (`<id>@lid`), un identificador estable
 * que no revela el número. Según por dónde llegue el mensaje, la misma persona
 * aparece como dos chats distintos.
 *
 * Esta tabla guarda la equivalencia, pero **solo a partir de evidencia que
 * WhatsApp haya enviado** (un contacto que trae `phoneNumber` y `lid` juntos, o
 * un mapeo explícito `pn`↔`lid`). Nunca se deduce por parecido de nombre ni de
 * número: un alias inventado fusionaría dos personas distintas, y eso no se
 * puede deshacer sin saber qué mensajes eran de quién.
 */
export interface ContactAlias {
  /** El JID que hay que resolver (normalmente el LID). */
  jid: string;
  /** El JID canónico al que apunta (normalmente el de teléfono). */
  canonicalJid: string;
  /** De dónde salió la equivalencia: 'lid' o 'mapping'. */
  source: string;
  updatedAt: number;
}

interface AliasRow {
  jid: string;
  canonical_jid: string;
  source: string;
  updated_at: number;
}

export class ContactAliasRepo {
  constructor(private readonly db: Db) {}

  /**
   * Registra que `jid` y `canonicalJid` son la misma persona.
   *
   * Se ignoran las parejas vacías o idénticas: un alias de un JID consigo mismo
   * crearía un ciclo inofensivo pero inútil, y una cadena de alias haría que la
   * resolución dependiera del orden de inserción.
   */
  set(jid: string, canonicalJid: string, source = 'lid'): void {
    if (!jid || !canonicalJid || jid === canonicalJid) return;
    this.db
      .prepare(
        `INSERT INTO contact_aliases (jid, canonical_jid, source, updated_at)
         VALUES (@jid, @canonicalJid, @source, @updatedAt)
         ON CONFLICT(jid) DO UPDATE SET
           canonical_jid = excluded.canonical_jid,
           source = excluded.source,
           updated_at = excluded.updated_at`,
      )
      .run({ jid, canonicalJid, source, updatedAt: Date.now() });
  }

  setMany(pairs: Array<{ jid: string; canonicalJid: string }>, source = 'lid'): void {
    const tx = this.db.transaction((items: Array<{ jid: string; canonicalJid: string }>) => {
      for (const p of items) this.set(p.jid, p.canonicalJid, source);
    });
    tx(pairs);
  }

  get(jid: string): ContactAlias | null {
    const row = this.db.prepare('SELECT * FROM contact_aliases WHERE jid = ?').get(jid) as AliasRow | undefined;
    if (!row) return null;
    return { jid: row.jid, canonicalJid: row.canonical_jid, source: row.source, updatedAt: row.updated_at };
  }

  /**
   * Resuelve un JID a su forma canónica siguiendo los alias.
   *
   * Un alias apunta a un JID, que a su vez puede tener otro alias (por ejemplo,
   * si primero se aprendió LID→teléfono y luego teléfono→LID desde otra fuente).
   * Se sigue la cadena con un tope de saltos y un conjunto de visitados: sin
   * ellos, un par de alias mutuos colgaría la aplicación en cada mensaje.
   */
  resolve(jid: string, maxHops = 4): string {
    let current = jid;
    const seen = new Set<string>([current]);
    for (let i = 0; i < maxHops; i++) {
      const alias = this.get(current);
      if (!alias) break;
      const next = alias.canonicalJid;
      if (seen.has(next)) break;
      seen.add(next);
      current = next;
    }
    return current;
  }

  /** Todos los alias que apuntan a un canónico (para renombrar en bloque). */
  listByCanonical(canonicalJid: string): ContactAlias[] {
    const rows = this.db
      .prepare('SELECT * FROM contact_aliases WHERE canonical_jid = ? ORDER BY updated_at DESC')
      .all(canonicalJid) as AliasRow[];
    return rows.map((row) => ({ jid: row.jid, canonicalJid: row.canonical_jid, source: row.source, updatedAt: row.updated_at }));
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM contact_aliases').get() as { n: number };
    return row.n;
  }
}
