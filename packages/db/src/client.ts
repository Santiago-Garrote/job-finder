import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

export function createDb(url = process.env.DATABASE_URL ?? "postgres://jobfinder@localhost:5433/jobfinder") {
  return drizzle(postgres(url), { schema });
}
export type Db = ReturnType<typeof createDb>;
