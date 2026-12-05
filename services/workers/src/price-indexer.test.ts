import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { toRows, type LandedTx } from "./price-indexer.js";

const A = Keypair.generate().publicKey;
const B = Keypair.generate().publicKey;
const sym = new Map([[A.toBase58(), "NVDA"], [B.toBase58(), "GOLD"]]);
const post = (market = A, publishTs = 100, price = 150) => ({ market, priceE8: BigInt(price * 1e8), publishTs, sourceSlot: 9n });
const tx = (signature: string, slot: number, posts: ReturnType<typeof post>[]): LandedTx => ({ signature, slot, blockTime: 1_800_000_000, posts });

describe("toRows", () => {
  it("marks a post applied only when newer than the market's last applied one (program rule)", () => {
    const { rows, state } = toRows(
      [tx("t1", 10, [post(A, 100), post(B, 100)]), tx("t2", 11, [post(A, 100)]), tx("t3", 12, [post(A, 99), post(A, 101)])],
      (m) => sym.get(m),
      {},
    );
    expect(rows.map((r) => `${r.tx}:${r.symbol}:${r.applied}`)).toEqual([
      "t1:NVDA:true", "t1:GOLD:true", "t2:NVDA:false", "t3:NVDA:false", "t3:NVDA:true",
    ]);
    expect(state).toEqual({ [A.toBase58()]: 101, [B.toBase58()]: 100 });
  });

  it("continues from saved state across runs", () => {
    const { rows } = toRows([tx("t4", 13, [post(A, 101), post(B, 102)])], (m) => sym.get(m), { [A.toBase58()]: 101 });
    expect(rows.map((r) => r.applied)).toEqual([false, true]);
  });

  it("orders by slot, position in slot, then entry", () => {
    const { rows } = toRows([tx("a", 5, [post(A, 1)]), tx("b", 5, [post(A, 2), post(B, 2)]), tx("c", 6, [post(A, 3)])], (m) => sym.get(m), {});
    const seqs = rows.map((r) => r.seq!);
    expect([...seqs].sort((x, y) => (x < y ? -1 : 1))).toEqual(seqs);
    expect(seqs).toEqual([5_000_000n, 5_001_000n, 5_001_001n, 6_000_000n]);
  });

  it("refuses a post to an unknown market rather than dropping evidence", () => {
    expect(() => toRows([tx("x", 1, [post(Keypair.generate().publicKey)])], (m) => sym.get(m), {})).toThrow(/unknown sim market/);
  });
});
