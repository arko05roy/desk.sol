import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { RisePerpVenue, toInstructions } from "./rise.js";

const PROGRAM = "11111111111111111111111111111111";
const A = new PublicKey("7vbfWaKiE4U3DMvPTt6E4KVGvc4MHXG9UjU2us2UCPdm");
const B = new PublicKey("HKorCakQCND8eSFwM97xbD9cy3XcuSoZrC7WkfP7aicR");

// Shape per Phoenix OpenAPI `ApiInstructionResponse` (docs, read 2026-12-04).
const fixture = [
  {
    programId: PROGRAM,
    keys: [
      { pubkey: A.toBase58(), isSigner: true, isWritable: true },
      { pubkey: B.toBase58(), isSigner: false, isWritable: false },
    ],
    data: [1, 2, 255, 0],
  },
  { programId: PROGRAM, keys: [], data: [] },
];

describe("toInstructions", () => {
  it("maps Phoenix ApiInstructionResponse[] to web3.js instructions exactly", () => {
    const [a, b] = toInstructions(fixture);
    expect(a!.programId.toBase58()).toBe(PROGRAM);
    expect(a!.keys).toEqual([
      { pubkey: A, isSigner: true, isWritable: true },
      { pubkey: B, isSigner: false, isWritable: false },
    ]);
    expect([...a!.data]).toEqual([1, 2, 255, 0]);
    expect(b!.keys).toEqual([]);
  });
  it("rejects malformed responses", () => {
    expect(() => toInstructions({})).toThrow("not an array");
    expect(() => toInstructions([{ programId: PROGRAM, keys: [] }])).toThrow("malformed");
    expect(() => toInstructions([{ programId: PROGRAM, keys: [], data: [256] }])).toThrow("not bytes");
    expect(() => toInstructions([{ programId: "nope", keys: [], data: [] }])).toThrow();
  });
});

describe("RisePerpVenue.buildOpenIsolated", () => {
  it("sends the documented request and never signs or submits", async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/mark-price")) return new Response(JSON.stringify({ markPrice: { price: 150, slot: 1 } }));
      return new Response(JSON.stringify(fixture));
    }) as typeof fetch;
    // markPrice goes through PhoenixClient (global fetch); stub it for this test.
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl;
    try {
      const venue = new RisePerpVenue({ baseUrl: "https://x", fetchImpl, flightBuilderAuthority: B.toBase58() });
      const r = await venue.buildOpenIsolated({ authority: A, symbol: "NVDA", side: "UP", marginUsdc: 10_000_000n, leverage: 10, delegate: A });
      expect(r.ixs).toHaveLength(2);
      expect(r.positionRef).toBe(`${A.toBase58()}:NVDA:isolated`);
      const post = calls.find((c) => c.url === "https://x/v1/ix/place-isolated-market-order");
      expect(post?.body).toEqual({
        authority: A.toBase58(),
        symbol: "NVDA",
        side: "bid",
        quantity: 100 / 150,
        transferAmount: 10_000_000,
        targetLeverage: 10,
        isReduceOnly: false,
        flightBuilderAuthority: B.toBase58(),
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("refuses delegation until PRD open question 2 is answered", async () => {
    const venue = new RisePerpVenue({ baseUrl: "https://x" });
    await expect(
      venue.buildOpenIsolated({ authority: A, symbol: "NVDA", side: "DOWN", marginUsdc: 1n, leverage: 2, delegate: B }),
    ).rejects.toThrow("delegation");
  });
});
