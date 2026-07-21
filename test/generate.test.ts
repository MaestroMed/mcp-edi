import { describe, expect, it } from "vitest";

import { generateOrders, type OrdersInput, parseEdifact } from "../src/edifact.js";
import { validateMessage } from "../src/validate.js";

const BASE_INPUT: OrdersInput = {
  orderNumber: "PO-2026-0042",
  orderDate: "2026-07-15",
  deliveryDate: "2026-08-01",
  currency: "EUR",
  sender: { id: "ACMECORP", qualifier: "ZZ" },
  recipient: { id: "GLOBEXSUP", qualifier: "ZZ" },
  buyer: { id: "5450534000024" },
  supplier: { id: "5412345000013" },
  items: [
    { itemNumber: "8718123400015", description: "Industrial widget size M", quantity: 48, unitPrice: 12.5 },
    { itemNumber: "8718123400022", description: "Industrial widget size L", quantity: 24, unit: "PCE", unitPrice: 15.75 },
  ],
  interchangeRef: "ICR0001",
  messageRef: "ME000001",
};

describe("generateOrders — structure", () => {
  it("produces a full UNA + UNB...UNZ interchange", () => {
    const message = generateOrders(BASE_INPUT);
    expect(message.startsWith("UNA:+.? '")).toBe(true);
    expect(message).toContain("UNB+UNOA:4+ACMECORP:ZZ+GLOBEXSUP:ZZ+");
    expect(message).toContain("UNH+ME000001+ORDERS:D:96A:UN'");
    expect(message).toContain("BGM+220+PO-2026-0042+9'");
    expect(message).toContain("DTM+137:20260715:102'");
    expect(message).toContain("DTM+2:20260801:102'");
    expect(message).toContain("CUX+2:EUR:9'");
    expect(message).toContain("QTY+21:48:PCE'");
    expect(message).toContain("PRI+AAA:12.5'");
    expect(message.trimEnd().endsWith("UNZ+1+ICR0001'")).toBe(true);
  });

  it("accepts compact YYYYMMDD dates", () => {
    const message = generateOrders({ ...BASE_INPUT, orderDate: "20260715" });
    expect(message).toContain("DTM+137:20260715:102'");
  });
});

describe("generateOrders — round-trip through parseEdifact", () => {
  it("parses back with zero issues", () => {
    const parsed = parseEdifact(generateOrders(BASE_INPUT));
    expect(parsed.issues).toHaveLength(0);
    expect(parsed.valid).toBe(true);
  });

  it("preserves type, counters and line items", () => {
    const parsed = parseEdifact(generateOrders(BASE_INPUT));
    const message = parsed.messages[0]!;
    expect(message.type).toBe("ORDERS");
    expect(message.declaredSegmentCount).toBe(message.segmentCount);
    const lins = message.segments.filter((s) => s.tag === "LIN");
    expect(lins).toHaveLength(2);
    expect(parsed.trailer!.messageCount).toBe(1);
    expect(parsed.trailer!.controlReference).toBe("ICR0001");
  });

  it("survives full validation including ORDERS type rules", () => {
    const result = validateMessage(generateOrders(BASE_INPUT));
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.messageTypes).toEqual(["ORDERS"]);
  });

  it("escapes separator characters found in data, and they round-trip", () => {
    const tricky = generateOrders({
      ...BASE_INPUT,
      orderNumber: "PO+42:A?B'C",
      items: [{ itemNumber: "111", description: "Widget + spare: 'kit?'", quantity: 1 }],
    });
    const parsed = parseEdifact(tricky);
    expect(parsed.valid).toBe(true);
    const bgm = parsed.messages[0]!.segments.find((s) => s.tag === "BGM")!;
    expect(bgm.elements[1]).toBe("PO+42:A?B'C");
    const imd = parsed.messages[0]!.segments.find((s) => s.tag === "IMD")!;
    expect((imd.elements[2] as string[])[3]).toBe("Widget + spare: 'kit?'");
  });
});

describe("generateOrders — input validation", () => {
  it("rejects an order with no line items", () => {
    expect(() => generateOrders({ ...BASE_INPUT, items: [] })).toThrow(/at least one line/);
  });

  it("rejects a non-positive quantity", () => {
    expect(() =>
      generateOrders({ ...BASE_INPUT, items: [{ itemNumber: "1", quantity: 0 }] }),
    ).toThrow(/positive/);
  });

  it("rejects an unparseable date", () => {
    expect(() => generateOrders({ ...BASE_INPUT, orderDate: "next tuesday" })).toThrow(/YYYYMMDD/);
  });
});
