/** The in-memory database the migrations run against (the real one speaks the same shape). */
export type Row = Record<string, unknown>;

export interface Table {
  columns: string[];
  rows: Row[];
}

export interface Db {
  tables: Record<string, Table>;
  /** Ids of the migrations already applied to this database. */
  applied: number[];
}

export interface Migration {
  id: number;
  name: string;
  up(db: Db): void;
}

export function emptyDb(): Db {
  return { tables: {}, applied: [] };
}

export function table(db: Db, name: string): Table {
  const t = db.tables[name];
  if (!t) throw new Error(`no table ${name}`);
  return t;
}

export function insert(db: Db, tableName: string, row: Row): void {
  table(db, tableName).rows.push(row);
}

/** Adds a column; `fill` gives its value for every existing row. */
export function addColumn(db: Db, tableName: string, column: string, fill: (row: Row) => unknown) {
  const t = table(db, tableName);
  if (t.columns.includes(column)) throw new Error(`column ${tableName}.${column} already exists`);
  t.columns.push(column);
  for (const r of t.rows) r[column] = fill(r);
}
