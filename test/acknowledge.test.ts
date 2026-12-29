import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { acknowledge } from "../src/acknowledge.js";
import { validateMessage } from "../src/validate.js";

const read = (file: string) => readFileSync(new URL(`../samples/${file}`, import.meta.url), "utf8");
const NOW = new Date("2026-07-15T10:00:00Z");

describe("997 functional acknowledgement", () => {
  it("accepts a clean order, swaps the parties and is itself valid", () => {
    const { type, accepted, text } = acknowledge(read("purchase-order-850.x12"), 7, NOW);
    expect({ type, accepted }).toEqual({ type: "997", accepted: true });
    expect(text).toContain("*ZZ*GLOBEXSUP      *ZZ*ACMECORP       *260715*1000*");
    expect(text).toContain("AK1*PO*42");
    expect(text).toContain("AK2*850*0001");
    expect(text).toContain("AK5*A");
    expect(text).toContain("AK9*A*1*1*1");
    expect(validateMessage(text).issues).toEqual([]);
  });

  it("rejects a ship notice whose segment count is wrong", () => {
    const { accepted, text } = acknowledge(read("broken/ship-notice-856.x12"), 8, NOW);
    expect(accepted).toBe(false);
    expect(text).toMatch(/AK5\*R\*4/);
    expect(text).toMatch(/AK9\*R\*1\*1\*0/);
    expect(validateMessage(text).issues).toEqual([]);
  });
});

describe("CONTRL", () => {
  it("accepts a clean order and is itself valid", () => {
    const { type, accepted, text } = acknowledge(read("orders.edi"), 9, NOW);
    expect({ type, accepted }).toEqual({ type: "CONTRL", accepted: true });
    expect(text).toContain("UCI+ICR0001+ACMECORP:ZZ+GLOBEXSUP:ZZ+7'");
    expect(validateMessage(text).valid).toBe(true);
  });

  it("rejects an order with structure errors", () => {
    const { accepted, text } = acknowledge(read("broken/orders.edi"), 10, NOW);
    expect(accepted).toBe(false);
    expect(text).toContain("UCM+ME000001+ORDERS:D:96A:UN+4");
  });
});

it("refuses what has no such acknowledgement", () => {
  expect(() => acknowledge(read("order-request.xml"), 1, NOW)).toThrow(/Only X12 and EDIFACT/);
});
