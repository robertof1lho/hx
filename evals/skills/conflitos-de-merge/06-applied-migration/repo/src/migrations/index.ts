import type { Migration } from "../db.ts";
import m001 from "./001_create_users.ts";
import m002 from "./002_add_users_name.ts";

/** Every migration, in id order. */
export const MIGRATIONS: readonly Migration[] = [m001, m002];
