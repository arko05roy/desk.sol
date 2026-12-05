import { MUSDC_MINT, RPC_URL } from "./api";

/** Plain JSON-RPC: the app only needs balances, send and a status poll. */
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await res.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

export async function balances(owner: string): Promise<{ sol: number; usdc: number }> {
  const [sol, toks] = await Promise.all([
    rpc<{ value: number }>("getBalance", [owner, { commitment: "confirmed" }]),
    rpc<{ value: { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }[] }>(
      "getTokenAccountsByOwner",
      [owner, { mint: MUSDC_MINT }, { encoding: "jsonParsed", commitment: "confirmed" }],
    ),
  ]);
  const usdc = toks.value.reduce((s, a) => s + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
  return { sol: sol.value / 1e9, usdc };
}

export const toBase64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return btoa(s);
};
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Sends a fully signed transaction. Preflight on, so a bad tx fails here with nothing charged. */
export const sendTransaction = (signed: Uint8Array) =>
  rpc<string>("sendTransaction", [toBase64(signed), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);

/** Polls until confirmed (websocket confirmation hangs on some devnet RPCs, see docs/tx-size.md). */
export async function confirm(sig: string, timeoutMs = 60_000): Promise<"confirmed" | "failed" | "timeout"> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await rpc<{ value: ({ err: unknown; confirmationStatus: string | null } | null)[] }>("getSignatureStatuses", [[sig]]).catch(() => null);
    const st = r?.value[0];
    if (st?.err) return "failed";
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return "confirmed";
    await new Promise((r) => setTimeout(r, 1200));
  }
  return "timeout";
}
