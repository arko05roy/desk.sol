/**
 * V4.2 live check (devnet; run once, API on :8787):  tsx src/hours/api-check.ts
 * Checks: timeline for 3 symbols, quotes for both products and both
 * sides, prepare idempotent (two concurrent calls), geofence 451, then one Hourly and one
 * refunded trade built by the API, signed by a test wallet, sent, and recorded.
 */
import { getBase64Encoder, getTransactionDecoder, signTransaction, getBase64EncodedWireTransaction, getSignatureFromTransaction } from "@solana/kit";
import { deskApi } from "@desk/sdk";
import { roleSigner, rpc } from "../lib/kit.js";

const BASE = process.env.API ?? "http://localhost:8787";
const api = deskApi(BASE);
const results: { check: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  results.push({ check: name, ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) });
  console.log(ok ? "PASS" : "FAIL", name, typeof detail === "string" ? detail : JSON.stringify(detail));
};
const wallet = await roleSigner("lp");

async function signAndSend(b64: string): Promise<string> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(b64));
  const signed = await signTransaction([wallet.keyPair], tx);
  const sig = getSignatureFromTransaction(signed);
  await rpc().sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 90; i++) {
    const st = (await rpc().getSignatureStatuses([sig]).send()).value[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`tx ${sig} not confirmed`);
}

// 1. Timeline
const tl = await api.hours();
const open = tl.filter((h) => h.status === "OPEN");
const syms = new Set(open.map((h) => h.symbol));
check("timeline: open hour for 3 symbols", syms.size === 3, open.map((h) => `${h.id} ${h.session} open=${h.openPrice} up=${h.upPrice?.toFixed(3)} tradable=${h.tradable}`));
check("timeline: upcoming hours listed", tl.some((h) => h.status === "UPCOMING"), tl.filter((h) => h.status === "UPCOMING").map((h) => `${h.id} ${h.session}`).slice(0, 6));
const hour = open.find((h) => h.symbol === "NVDA") ?? open[0]!;
const detail = await api.hour(hour.id);
check("hour detail", detail.id === hour.id && !!detail.updownMarket && detail.liquidity, { id: detail.id, liquidity: detail.liquidity, rule: detail.ruleText.slice(0, 90) });

// 2. Hourly quotes, both sides
for (const side of ["UP", "DOWN"] as const) {
  const q = await api.hourlyQuote({ hourId: hour.id, side, amountUsd: 5 });
  check(`hourly quote ${side}`, q.amount === "5000000" && BigInt(q.tokensOut) > 0n && q.tradable, { price: q.price, ifRight: q.ifRight, tradable: q.tradable, reason: q.reason });
}

// 3. Refunded quotes, both sides, before prepare
for (const side of ["UP", "DOWN"] as const) {
  const q = await api.refundedQuote({ hourId: hour.id, side, amountUsd: 20 });
  check(`refunded quote ${side} (unprepared)`, "leverage" in q || q.tradable === false, q);
}

// 4. Prepare: two concurrent calls for UP, one for DOWN
const [a, b] = await Promise.all([api.prepareRefunded({ hourId: hour.id, side: "UP" }), api.prepareRefunded({ hourId: hour.id, side: "UP" })]);
check("prepare idempotent (concurrent)", a.touchMarket === b.touchMarket && [a.created, b.created].filter(Boolean).length <= 1, { a: { m: a.touchMarket, created: a.created, level: a.level }, b: { m: b.touchMarket, created: b.created } });
const again = await api.prepareRefunded({ hourId: hour.id, side: "UP" });
check("prepare idempotent (repeat)", again.touchMarket === a.touchMarket && !again.created, { created: again.created });
const down = await api.prepareRefunded({ hourId: hour.id, side: "DOWN" });
check("prepare DOWN", !!down.touchMarket && down.level > hour.openPrice!, { level: down.level, open: hour.openPrice });

// 5. Geofence
const hq = await api.hourlyQuote({ hourId: hour.id, side: "UP", amountUsd: 2 });
const geo = await fetch(`${BASE}/hourly/build`, { method: "POST", headers: { "content-type": "application/json", "x-vercel-ip-country": "US" }, body: JSON.stringify({ quoteId: hq.id, user: wallet.address }) });
check("geofence 451", geo.status === 451, `${geo.status} ${JSON.stringify(await geo.json())}`);

// 6. Hourly build → sign → send → submitted
try {
  const built = await api.buildHourly({ quoteId: hq.id, user: wallet.address });
  const sig = await signAndSend(built.tx);
  const p = await api.positionSubmitted(built.positionId, sig);
  check("hourly build + send + submitted", p.state === "LIVE", { sig, state: p.state, tokens: p.tokens, debit: p.debit, bytes: Buffer.from(built.tx, "base64").length });
} catch (e) {
  check("hourly build + send + submitted", false, (e as Error).message.slice(0, 400));
}

// 7. Refunded quote (prepared) → build → send → submitted
try {
  const rq = await api.refundedQuote({ hourId: hour.id, side: "UP", amountUsd: 20 });
  if (!("leverage" in rq)) throw new Error(`refused: ${rq.reason}`);
  check("refunded quote UP (prepared)", rq.prepared && BigInt(rq.debit) <= 20_000_000n && rq.liqPrice <= rq.level, { lev: rq.leverage, liq: rq.liqPrice, level: rq.level, mark: rq.markPrice, refund: rq.refund, cost: rq.refundCost, debit: rq.debit });
  const built = await api.buildRefunded({ quoteId: rq.id, user: wallet.address });
  const sig = await signAndSend(built.tx);
  const p = await api.positionSubmitted(built.positionId, sig);
  check("refunded build + send + submitted", p.state === "LIVE", { sig, state: p.state, debit: p.debit, bytes: Buffer.from(built.tx, "base64").length });
} catch (e) {
  check("refunded build + send + submitted", false, (e as Error).message.slice(0, 500));
}

// 8. Positions
const ps = await api.positions(wallet.address);
check("positions list", ps.some((p) => p.kind === "HOURLY") && ps.some((p) => p.kind === "REFUNDED"), ps.map((p) => `${p.kind} ${p.hourId} ${p.side} ${p.state}`));

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `V4.2 CHECK FAILED (${failed.length})` : `V4.2 CHECK PASSED (${results.length})`);
process.exit(failed.length ? 1 : 0);
