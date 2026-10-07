import { type Migration, addColumn } from "../db.ts";

const migration: Migration = {
  id: 3,
  name: "add_users_locale",
  up(db) {
    addColumn(db, "users", "locale", () => "en");
  },
};

export default migration;
