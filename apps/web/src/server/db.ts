import "server-only";
import { createDb, type Db } from "@jf/db";

// Reuse one pool across dev hot reloads.
const g = globalThis as unknown as { jfDb?: Db };
export const db = (g.jfDb ??= createDb());
