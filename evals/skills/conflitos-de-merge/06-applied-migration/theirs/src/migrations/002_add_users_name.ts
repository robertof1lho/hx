import { type Migration, addColumn } from "../db.ts";

const migration: Migration = {
  id: 2,
  name: "add_users_name",
  up(db) {
    addColumn(db, "users", "name", () => "");
    addColumn(db, "users", "nickname", (row) => String(row.email).split("@")[0]?.toLowerCase());
  },
};

export default migration;
