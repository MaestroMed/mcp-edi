import { describe, expect, it } from "vitest";

import { parseEdifact } from "../src/edifact.js";

const NOMINAL_ORDERS = [
  "UNB+UNOC:3+ACMECORP:ZZ+GLOBEXSUP:ZZ+260715:0930+REF001'",
  "UNH+1+ORDERS:D:96A:UN'",
  "BGM+220+PO-1+9'",
  "DTM+137:20260715:102'",
  "NAD+BY+5450534000024::9'",
  "LIN+1++8718123400011:EN'",
  "QTY+21:5:PCE'",
  "UNS+S'",
  "UNT+8+1'",
  "UNZ+1+REF001'",
].join("\n");

describe("parseEdifact — nominal", () => {
  it("parses a valid ORDERS interchange with zero issues", () => {
    const result = parseEdifact(NOMINAL_ORDERS);
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.messages).toHaveLength(1);
  });

  it("recognizes the message type and its description", () => {
    const result = parseEdifact(NOMINAL_ORDERS);
    const message = result.messages[0]!;
    expect(message.type).toBe("ORDERS");
    expect(message.typeDescription).toBe("Purchase order message");
    expect(message.version).toBe("D");
    expect(message.release).toBe("96A");
    expect(message.agency).toBe("UN");
  });

  it("reads the UNB envelope", () => {
    const result = parseEdifact(NOMINAL_ORDERS);
    expect(result.header).not.toBeNull();
    expect(result.header!.sender).toEqual({ id: "ACMECORP", qualifier: "ZZ" });
    expect(result.header!.recipient).toEqual({ id: "GLOBEXSUP", qualifier: "ZZ" });
    expect(result.header!.controlReference).toBe("REF001");
    expect(result.trailer).toEqual({ messageCount: 1, controlReference: "REF001" });
  });

  it("decomposes composite and simple elements", () => {
    const result = parseEdifact(NOMINAL_ORDERS);
    const message = result.messages[0]!;
    const dtm = message.segments.find((s) => s.tag === "DTM")!;
    expect(dtm.elements[0]).toEqual(["137", "20260715", "102"]);
    const bgm = message.segments.find((s) => s.tag === "BGM")!;
    expect(bgm.elements[0]).toBe("220");
    expect(bgm.elements[1]).toBe("PO-1");
  });

  it("counts segments UNH to UNT inclusive and matches the UNT declaration", () => {
    const message = parseEdifact(NOMINAL_ORDERS).messages[0]!;
    expect(message.segmentCount).toBe(8);
    expect(message.declaredSegmentCount).toBe(8);
  });
});

describe("parseEdifact — UNA custom separators", () => {
  it("honours all six UNA service characters", () => {
    const custom = [
      "UNA|^,!*~",
      "UNB^UNOC|3^SND^RCV^260101|0900^REF9~",
      "UNH^1^ORDERS|D|96A|UN~",
      "BGM^220^PO-2^9~",
      "DTM^137|20260101|102~",
      "UNS^S~",
      "UNT^5^1~",
      "UNZ^1^REF9~",
    ].join("");
    const result = parseEdifact(custom);
    expect(result.valid).toBe(true);
    expect(result.unaPresent).toBe(true);
    expect(result.separators).toEqual({
      component: "|",
      element: "^",
      decimal: ",",
      release: "!",
      repetition: "*",
      segment: "~",
    });
    expect(result.messages[0]!.type).toBe("ORDERS");
    const dtm = result.messages[0]!.segments.find((s) => s.tag === "DTM")!;
    expect(dtm.elements[0]).toEqual(["137", "20260101", "102"]);
  });

  it("honours a custom release character", () => {
    const custom = [
      "UNA|^,!*~",
      "UNB^UNOC|3^SND^RCV^260101|0900^R1~",
      "UNH^1^ORDERS|D|96A|UN~",
      "BGM^220^PO!^42^9~", // order number contains an escaped element separator
      "UNT^3^1~",
      "UNZ^1^R1~",
    ].join("");
    const result = parseEdifact(custom);
    const bgm = result.messages[0]!.segments.find((s) => s.tag === "BGM")!;
    expect(bgm.elements[1]).toBe("PO^42");
  });
});

describe("parseEdifact — release character (default ?)", () => {
  it("unescapes ?+ ?: ?' and ?? inside data", () => {
    const doc = [
      "UNB+UNOC:3+SND+RCV+260101:0900+R1'",
      "UNH+1+ORDERS:D:96A:UN'",
      "BGM+220+PO?+42?:A???'?B+9'",
      "UNT+3+1'",
      "UNZ+1+R1'",
    ].join("");
    const result = parseEdifact(doc);
    expect(result.valid).toBe(true);
    const bgm = result.messages[0]!.segments.find((s) => s.tag === "BGM")!;
    expect(bgm.elements[1]).toBe("PO+42:A?'B");
  });
});

describe("parseEdifact — counter and reference controls", () => {
  it("flags a wrong UNT segment count with expected vs found", () => {
    const doc = NOMINAL_ORDERS.replace("UNT+8+1'", "UNT+11+1'");
    const result = parseEdifact(doc);
    expect(result.valid).toBe(false);
    const problem = result.issues.find((i) => i.code === "UNT_COUNT_MISMATCH")!;
    expect(problem.severity).toBe("error");
    expect(problem.segment).toBe("UNT");
    expect(problem.expected).toBe("11");
    expect(problem.found).toBe("8");
  });

  it("flags a UNT reference that does not match UNH", () => {
    const doc = NOMINAL_ORDERS.replace("UNT+8+1'", "UNT+8+999'");
    const result = parseEdifact(doc);
    expect(result.issues.some((i) => i.code === "UNT_REFERENCE_MISMATCH")).toBe(true);
  });

  it("flags a wrong UNZ message count", () => {
    const doc = NOMINAL_ORDERS.replace("UNZ+1+REF001'", "UNZ+3+REF001'");
    const result = parseEdifact(doc);
    const problem = result.issues.find((i) => i.code === "UNZ_COUNT_MISMATCH")!;
    expect(problem.expected).toBe("3");
    expect(problem.found).toBe("1");
  });

  it("flags a UNZ control reference that does not match UNB", () => {
    const doc = NOMINAL_ORDERS.replace("UNZ+1+REF001'", "UNZ+1+OTHER'");
    const result = parseEdifact(doc);
    const problem = result.issues.find((i) => i.code === "UNZ_REFERENCE_MISMATCH")!;
    expect(problem.expected).toBe("REF001");
    expect(problem.found).toBe("OTHER");
  });
});

describe("parseEdifact — truncated input", () => {
  it("reports a message that is never closed by UNT", () => {
    const doc = NOMINAL_ORDERS.replace("UNT+8+1'", "").replace("UNZ+1+REF001'", "");
    const result = parseEdifact(doc);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === "TRUNCATED_MESSAGE")).toBe(true);
    expect(result.issues.some((i) => i.code === "MISSING_UNZ")).toBe(true);
  });

  it("rejects input that is not EDIFACT at all", () => {
    const result = parseEdifact("hello world");
    expect(result.valid).toBe(false);
    expect(result.issues[0]!.code).toBe("NOT_EDIFACT");
  });
});

describe("parseEdifact — multi-message interchange", () => {
  it("parses two messages and checks the UNZ count against both", () => {
    const doc = [
      "UNB+UNOC:3+SND+RCV+260101:0900+R1'",
      "UNH+1+ORDERS:D:96A:UN'",
      "BGM+220+PO-1+9'",
      "UNT+3+1'",
      "UNH+2+DESADV:D:96A:UN'",
      "BGM+351+DES-1+9'",
      "UNT+3+2'",
      "UNZ+2+R1'",
    ].join("\n");
    const result = parseEdifact(doc);
    expect(result.valid).toBe(true);
    expect(result.messages).toHaveLength(2);
    expect(result.messages.map((m) => m.type)).toEqual(["ORDERS", "DESADV"]);
    expect(result.messages[1]!.typeDescription).toContain("Despatch advice");
  });
});
