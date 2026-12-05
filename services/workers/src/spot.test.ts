import { describe, expect, it } from "vitest";
import type { PhoenixCalendar } from "@desk/shared";
import equities from "../../../packages/shared/src/fixtures/us_equities_extended.json" with { type: "json" };
import { equitySessionOpen } from "./spot.js";

const EQ = equities as unknown as PhoenixCalendar;

describe("equitySessionOpen", () => {
  it("follows Phoenix's external windows", () => {
    expect(equitySessionOpen(EQ, new Date("2026-12-10T15:00:00Z"))).toBe(true); // Thu 10:00 ET, cash
    expect(equitySessionOpen(EQ, new Date("2026-12-12T15:00:00Z"))).toBe(false); // Sat, internal
    expect(equitySessionOpen(EQ, new Date("2026-12-13T18:00:00Z"))).toBe(false); // Sun 13:00 ET, internal
  });
  it("no calendar means closed (wider spread)", () => {
    expect(equitySessionOpen(null, new Date("2026-12-10T15:00:00Z"))).toBe(false);
  });
});
