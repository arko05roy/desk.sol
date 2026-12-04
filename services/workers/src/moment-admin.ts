/**
 * Admin override for an earnings date the press-release scan didn't confirm (PRD §8:
 * "an admin can override a date, with the change logged"). Every call writes audit_log.
 *
 *   tsx src/moment-admin.ts confirm   <moment-id> --source <url> --by <name> [--date YYYY-MM-DD --timing BMO|AMC]
 *   tsx src/moment-admin.ts unconfirm <moment-id> --by <name> --reason <text>
 *
 * A confirmation stands until calendar-sync sees the date move. Only UPCOMING moments change.
 */
import { eq } from "drizzle-orm";
import { auditLog, createDb, moments } from "@desk/db";
import { log } from "./lib/chain.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const [cmd, id] = process.argv.slice(2);
const by = arg("by");
if (!id || !by || (cmd !== "confirm" && cmd !== "unconfirm")) {
  console.error("usage: moment-admin.ts confirm|unconfirm <moment-id> --by <name> [--source <url>] [--reason <text>]");
  process.exit(2);
}

const { db, close } = createDb();
try {
  const [m] = await db.select().from(moments).where(eq(moments.id, id));
  if (!m) throw new Error(`no moment ${id}`);
  if (m.status !== "UPCOMING") throw new Error(`${id} is ${m.status}; only UPCOMING moments can change`);
  if (cmd === "confirm") {
    const source = arg("source");
    if (!source) throw new Error("--source <url> is required: link the company's own announcement");
    const date = arg("date");
    if (date && date !== m.eventDate) throw new Error(`date ${date} differs from ${m.eventDate}; fix the date source first, then confirm`);
    const confirmation = { method: "admin", source, by, at: new Date().toISOString() };
    await db.transaction(async (tx) => {
      await tx.update(moments).set({ dateConfirmed: true, confirmation, updatedAt: new Date() }).where(eq(moments.id, id));
      await tx.insert(auditLog).values({ entity: "moment", entityId: id, action: "admin-confirm", payload: { date: m.eventDate, timing: m.timing, ...confirmation }, actor: by });
    });
  } else {
    const reason = arg("reason") ?? "";
    await db.transaction(async (tx) => {
      await tx.update(moments).set({ dateConfirmed: false, confirmation: null, updatedAt: new Date() }).where(eq(moments.id, id));
      await tx.insert(auditLog).values({ entity: "moment", entityId: id, action: "admin-unconfirm", payload: { reason }, actor: by });
    });
  }
  log("moment-admin", cmd, { id, by });
} finally {
  await close();
}
