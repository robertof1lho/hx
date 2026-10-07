import type { Migration } from "../db.ts";

const migration: Migration = {
  id: 1,
  name: "create_users",
  up(db) {
    db.tables.users = { columns: ["id", "email"], rows: [] };
  },
};

export default migration;
