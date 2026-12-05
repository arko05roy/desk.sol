import { describe, expect, it } from "vitest";
import { referenceAt, resolveHour, touch, type Post } from "./resolve.js";

const S = 1_796_486_400; // an hour start
const E = S + 3600;
let n = 0n;
const p = (blockTime: number, price: number): Post => ({ priceE8: BigInt(price) * 100_000_000n, blockTime, phoenixTs: blockTime - 2, mainnetSlot: 1n, tx: `tx${blockTime}`, seq: ++n });
const open = p(S + 3, 100);

describe("close reference", () => {
  it("first post at or after the boundary within 60 s", () => {
    const r = referenceAt([p(E - 5, 99), p(E + 4, 101), p(E + 20, 102)], E);
    expect(r).toMatchObject({ priceE8: "10100000000", pick: "at_or_after", tx: `tx${E + 4}` });
  });
  it("a post exactly at the boundary counts as at-or-after", () => {
    expect(referenceAt([p(E - 1, 99), p(E, 103)], E)).toMatchObject({ priceE8: "10300000000", pick: "at_or_after" });
  });
  it("nothing within 60 s → the last post before", () => {
    const r = referenceAt([p(E - 30, 98), p(E - 10, 97), p(E + 61, 120)], E);
    expect(r).toMatchObject({ priceE8: "9700000000", pick: "before" });
  });
});

describe("Up/Down", () => {
  const rule = "r";
  it("close above open → Up (YES)", () => {
    expect(resolveHour({ rule, startS: S, endS: E, open, posts: [open, p(E + 2, 101)] }).updown).toBe("yes");
  });
  it("close below open → Down (NO)", () => {
    expect(resolveHour({ rule, startS: S, endS: E, open, posts: [open, p(E + 2, 99)] }).updown).toBe("no");
  });
  it("tie → Down (NO)", () => {
    const ev = resolveHour({ rule, startS: S, endS: E, open, posts: [open, p(E + 2, 100)] });
    expect(ev.updown).toBe("no");
    expect(ev.open.pick).toBe("opening_tx");
  });
  it("no post near the close → the open itself is the last before, a tie → NO", () => {
    expect(resolveHour({ rule, startS: S, endS: E, open, posts: [open] }).updown).toBe("no");
  });
});

describe("touch", () => {
  const posts = [p(S - 10, 90), open, p(S + 600, 97), p(S + 1200, 95), p(E + 1, 80)];
  it("down level touched at or below, only inside the hour", () => {
    const t = touch(posts, S, E, "down", 9_700_000_000n);
    expect(t.side).toBe("yes");
    expect(t.firstTouch?.tx).toBe(`tx${S + 600}`);
  });
  it("posts before the start or after the end don't count", () => {
    const t = touch([p(S - 10, 90), open, p(E + 1, 80)], S, E, "down", 9_700_000_000n);
    expect(t).toMatchObject({ side: "no", firstTouch: null, extremeE8: "10000000000" });
  });
  it("up level", () => {
    expect(touch([open, p(S + 5, 104)], S, E, "up", 10_400_000_000n).side).toBe("yes");
    expect(touch([open, p(S + 5, 103)], S, E, "up", 10_400_000_000n).side).toBe("no");
  });
});
