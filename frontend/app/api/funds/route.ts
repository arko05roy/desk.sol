/**
 * "Add funds" on the test network (PRD F2): 1,000 test USDC from the pm-AMM devnet faucet
 * (once per hour per wallet) and, if the wallet can't pay network fees yet, a small SOL
 * airdrop. Server-side so the browser never hits the faucet directly (CORS, rate limits).
 */
const FAUCET = process.env.MUSDC_FAUCET_URL ?? "https://pm-amm-devnet.vercel.app/api/faucet";
const RPC = process.env.RPC_URL ?? process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com";
const PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Enough for a few hundred trades' network fees. */
const AIRDROP_LAMPORTS = 200_000_000;
const MIN_SOL_LAMPORTS = 20_000_000;

type Part = "sent" | "skipped" | "wait" | "failed";

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { wallet?: unknown };
  const wallet = typeof body.wallet === "string" ? body.wallet : "";
  if (!PUBKEY.test(wallet)) return Response.json({ error: "That isn't a Solana address." }, { status: 400 });

  const usdc: Part = await fetch(FAUCET, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet }),
  })
    .then((r) => (r.ok ? "sent" : r.status === 429 ? "wait" : "failed"))
    .catch(() => "failed" as const);

  let sol: Part = "skipped";
  try {
    const { value } = await rpc<{ value: number }>("getBalance", [wallet, { commitment: "confirmed" }]);
    if (value < MIN_SOL_LAMPORTS) {
      await rpc<string>("requestAirdrop", [wallet, AIRDROP_LAMPORTS]);
      sol = "sent";
    }
  } catch {
    sol = "failed";
  }

  return Response.json({ usdc, sol });
}
