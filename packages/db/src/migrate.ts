/** Applies pending migrations from ./drizzle. `pnpm --filter @desk/db migrate` */
import { join } from "node:path";
import { config } from "dotenv";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./client.js";

config({ path: join(import.meta.dirname, "..", "..", "..", ".env"), quiet: true });
const { db, close } = createDb();
await migrate(db, { migrationsFolder: join(import.meta.dirname, "..", "drizzle") });
console.log("migrations applied");
await close();
