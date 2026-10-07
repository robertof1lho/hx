import { expect, test } from "bun:test";
import { emptyDb, insert, table } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";
import { MIGRATIONS } from "../src/migrations/index.ts";

test("a fresh database runs every migration once", () => {
  const db = emptyDb();
  expect(migrate(db)).toEqual([1, 2, 3, 4]);
  expect(migrate(db)).toEqual([]);
});

test("existing users get an empty name", () => {
  const db = emptyDb();
  migrate(db, MIGRATIONS.slice(0, 1));
  insert(db, "users", { id: 1, email: "ana@example.com" });
  migrate(db);
  expect(table(db, "users").rows[0]?.name).toBe("");
});

test("existing users get the default locale", () => {
  const db = emptyDb();
  migrate(db, MIGRATIONS.slice(0, 2));
  insert(db, "users", { id: 1, email: "ana@example.com", name: "Ana" });
  migrate(db);
  expect(table(db, "users").rows[0]?.locale).toBe("en");
});

test("existing users get a nickname from their email", () => {
  const db = emptyDb();
  migrate(db, MIGRATIONS.slice(0, 1));
  insert(db, "users", { id: 1, email: "Ana.Banana@example.com" });
  migrate(db);
  expect(table(db, "users").rows[0]?.nickname).toBe("ana.banana");
});
