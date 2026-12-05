/**
 * "Add funds" on the test network (PRD F2): 1,000 test USDC from the pm-AMM devnet faucet
 * (once per hour per wallet). SOL for network fees is the user's to get (faucet.solana.com).
 * Server-side so the browser never hits the faucet directly (CORS, rate limits).
 */
const FAUCET = process.env.MUSDC_FAUCET_URL ?? "https://pm-amm-devnet.vercel.app/api/faucet";
const PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

type Part = "sent" | "skipped" | "wait" | "failed";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { wallet?: unknown };
  const wallet = typeof body.wallet === "string" ? body.wallet : "";
  if (!PUBKEY.test(wallet))
    return Response.json({ error: "That isn't a Solana address." }, { status: 400 });

  const usdc: Part = await fetch(FAUCET, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet }),
  })
    .then((r) => (r.ok ? "sent" : r.status === 429 ? "wait" : "failed"))
    .catch(() => "failed" as const);

  return Response.json({ usdc });
}
