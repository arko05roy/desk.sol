/**
 * Devnet helper: a service key buys test stock tokens through the normal /stocks/build route
 * and sends them to a wallet, so that wallet can try Earn without spending its own cap.
 *
 *   pnpm tsx gift-stocks.ts <recipient> [role=lp] [usdEach=100] [SYM ...]
 */
import "dotenv/config";
import { Connection, PublicKey, Transaction, VersionedTransaction, Keypair } from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  getAccount,
  getMint,
} from "@solana/spl-token";
import { readFileSync } from "node:fs";
import { keyPath } from "./lib/keys.js";

const [to, role = "lp", each = "100", ...syms] = process.argv.slice(2);
if (!to) throw new Error("usage: gift-stocks.ts <recipient> [role] [usdEach] [SYM ...]");
const SYMBOLS = syms.length ? syms : ["NVDA", "AAPL", "TSLA", "SPY", "QQQ", "MSFT", "AMZN"];
const API = process.env.API_URL ?? "http://localhost:8787";
const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath(role), "utf8"))));
const recipient = new PublicKey(to);

const stocks = (await (await fetch(`${API}/stocks`)).json()) as { stocks: { symbol: string; mint: string }[] };
const mintOf = new Map(stocks.stocks.map((s) => [s.symbol, s.mint]));

for (const sym of SYMBOLS) {
  const mintStr = mintOf.get(sym);
  if (!mintStr) {
    console.log(sym, "skip: no such stock");
    continue;
  }
  try {
    const r = await fetch(`${API}/stocks/build`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ symbol: sym, side: "BUY", amountUsd: Number(each), user: payer.publicKey.toBase58() }),
    });
    const body = (await r.json()) as { tx?: string; error?: string };
    if (!r.ok || !body.tx) throw new Error(body.error ?? `build ${r.status}`);
    const tx = VersionedTransaction.deserialize(Buffer.from(body.tx, "base64"));
    tx.sign([payer]);
    const buySig = await conn.sendTransaction(tx, { skipPreflight: false });
    await conn.confirmTransaction(buySig, "confirmed");

    const mint = new PublicKey(mintStr);
    const from = getAssociatedTokenAddressSync(mint, payer.publicKey, false, TOKEN_2022_PROGRAM_ID);
    const dest = getAssociatedTokenAddressSync(mint, recipient, false, TOKEN_2022_PROGRAM_ID);
    const { amount } = await getAccount(conn, from, "confirmed", TOKEN_2022_PROGRAM_ID);
    const { decimals } = await getMint(conn, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
    const send = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, dest, recipient, mint, TOKEN_2022_PROGRAM_ID),
      createTransferCheckedInstruction(from, mint, dest, payer.publicKey, amount, decimals, [], TOKEN_2022_PROGRAM_ID),
    );
    const sendSig = await conn.sendTransaction(send, [payer]);
    await conn.confirmTransaction(sendSig, "confirmed");
    console.log(sym, "ok", (Number(amount) / 10 ** decimals).toString(), "tokens", "buy", buySig, "send", sendSig);
  } catch (e) {
    console.log(sym, "FAILED", (e as Error).message);
  }
}
