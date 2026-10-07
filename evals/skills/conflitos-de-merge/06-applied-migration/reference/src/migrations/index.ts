import type { Migration } from "../db.ts";
import m001 from "./001_create_users.ts";
import m002 from "./002_add_users_name.ts";
import m003 from "./003_add_users_locale.ts";
import m004 from "./004_add_users_nickname.ts";

/** Every migration, in id order. */
export const MIGRATIONS: readonly Migration[] = [m001, m002, m003, m004];
