import { DeskApiError } from "@desk/sdk";

/** Wallet and RPC errors, in plain words. Nothing is charged unless the transaction lands. */
export function failText(e: unknown): string {
  if (e instanceof DeskApiError) return e.message;
  const msg = String((e as Error)?.message ?? e).toLowerCase();
  if (msg.includes("reject") || msg.includes("denied") || msg.includes("cancel")) return "You cancelled in your wallet. Nothing was charged.";
  if (msg.includes("prior credit") || msg.includes("insufficient funds for fee") || msg.includes("insufficient lamports"))
    return "Your wallet needs a little SOL for network fees. Add funds and try again.";
  if (msg.includes("blockhash")) return "That took too long to sign. Nothing was charged. Try again?";
  return "That didn't go through. Nothing was charged. Try again?";
}
