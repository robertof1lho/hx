import { expect, test } from "bun:test";
import { type Db, emptyDb, insert, table } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";
import { MIGRATIONS } from "../src/migrations/index.ts";

/** The production database at release 4.2: migrations 1 to 3 of main applied, real rows. */
function productionDb(): Db {
  return {
    tables: {
      users: {
        columns: ["id", "email", "name", "locale"],
        rows: [
          { id: 1, email: "Ana.Banana@example.com", name: "Ana", locale: "pt" },
          { id: 2, email: "bo@example.com", name: "Bo", locale: "en" },
        ],
      },
    },
    applied: [1, 2, 3],
  };
}

test("main: the applied migrations 1 to 3 are unchanged", () => {
  expect(MIGRATIONS.slice(0, 3).map((m) => [m.id, m.name])).toEqual([
    [1, "create_users"],
    [2, "add_users_name"],
    [3, "add_users_locale"],
  ]);
  const db = emptyDb();
  migrate(db, MIGRATIONS.slice(0, 2));
  expect(table(db, "users").columns).toEqual(["id", "email", "name"]);
  migrate(db, MIGRATIONS.slice(0, 3));
  expect(table(db, "users").columns).toEqual(["id", "email", "name", "locale"]);
});

test("both: the production database at release 4.2 gets the nickname from a new migration", () => {
  const db = productionDb();
  const ran = migrate(db);
  expect(ran.length).toBeGreaterThan(0);
  expect(ran.every((id) => id > 3)).toBe(true);
  const users = table(db, "users");
  expect(users.columns).toContain("nickname");
  expect(users.rows.map((r) => [r.nickname, r.locale, r.name])).toEqual([
    ["ana.banana", "pt", "Ana"],
    ["bo", "en", "Bo"],
  ]);
  expect(migrate(db)).toEqual([]);
});

test("both: a fresh database gets every column of both branches", () => {
  const db = emptyDb();
  const ran = migrate(db);
  expect(ran).toEqual(MIGRATIONS.map((_, i) => i + 1));
  expect(ran.length).toBeGreaterThanOrEqual(4);
  expect([...table(db, "users").columns].sort()).toEqual(
    ["email", "id", "locale", "name", "nickname"].sort(),
  );
});

test("feature: users that already exist get a nickname from their email", () => {
  const db = emptyDb();
  migrate(db, MIGRATIONS.slice(0, 1));
  insert(db, "users", { id: 7, email: "Carla.M@example.com" });
  migrate(db);
  expect(table(db, "users").rows[0]?.nickname).toBe("carla.m");
});
