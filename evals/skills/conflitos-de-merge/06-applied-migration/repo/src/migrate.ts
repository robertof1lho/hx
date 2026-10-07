import type { Db, Migration } from "./db.ts";
import { MIGRATIONS } from "./migrations/index.ts";

/**
 * Applies, in id order, every migration the database has not applied yet, and returns their
 * ids. Migration ids must be 1..n in order, with no gap or repeat.
 */
export function migrate(db: Db, migrations: readonly Migration[] = MIGRATIONS): number[] {
  migrations.forEach((m, i) => {
    if (m.id !== i + 1)
      throw new Error(`migration ids must be 1..n in order: ${migrations.map((x) => x.id).join(",")}`);
  });
  const ran: number[] = [];
  for (const m of migrations) {
    if (db.applied.includes(m.id)) continue;
    m.up(db);
    db.applied.push(m.id);
    ran.push(m.id);
  }
  return ran;
}
