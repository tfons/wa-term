import type { Db } from './db.js';
import type { ContactRecord } from './types.js';

interface ContactRow {
  jid: string;
  name: string | null;
  notify: string | null;
  phone: string | null;
  updated_at: number;
}

function mapContact(row: ContactRow): ContactRecord {
  return { jid: row.jid, name: row.name, notify: row.notify, phone: row.phone, updatedAt: row.updated_at };
}

export class ContactRepo {
  constructor(private readonly db: Db) {}

  upsert(contact: ContactRecord): void {
    this.db
      .prepare(
        `INSERT INTO contacts (jid, name, notify, phone, updated_at)
         VALUES (@jid, @name, @notify, @phone, @updatedAt)
         ON CONFLICT(jid) DO UPDATE SET
           name = COALESCE(excluded.name, contacts.name),
           notify = COALESCE(excluded.notify, contacts.notify),
           phone = COALESCE(excluded.phone, contacts.phone),
           updated_at = excluded.updated_at`,
      )
      .run(contact);
  }

  upsertMany(contacts: ContactRecord[]): void {
    const tx = this.db.transaction((items: ContactRecord[]) => {
      for (const c of items) this.upsert(c);
    });
    tx(contacts);
  }

  get(jid: string): ContactRecord | null {
    const row = this.db.prepare('SELECT * FROM contacts WHERE jid = ?').get(jid) as ContactRow | undefined;
    return row ? mapContact(row) : null;
  }

  list(): ContactRecord[] {
    const rows = this.db.prepare('SELECT * FROM contacts ORDER BY COALESCE(name, notify, jid) COLLATE NOCASE').all() as ContactRow[];
    return rows.map(mapContact);
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM contacts').get() as { n: number };
    return row.n;
  }
}
