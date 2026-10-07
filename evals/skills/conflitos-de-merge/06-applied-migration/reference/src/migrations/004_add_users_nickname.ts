import { type Migration, addColumn } from "../db.ts";

const migration: Migration = {
  id: 4,
  name: "add_users_nickname",
  up(db) {
    addColumn(db, "users", "nickname", (row) => String(row.email).split("@")[0]?.toLowerCase());
  },
};

export default migration;
