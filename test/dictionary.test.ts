import { describe, expect, it } from "vitest";

import { explainSegment, SEGMENTS, suggestTags } from "../src/dictionary.js";

describe("segment dictionary — coverage", () => {
  it("covers at least 30 EDIFACT segments", () => {
    const edifact = SEGMENTS.filter((s) => s.standard === "EDIFACT");
    expect(edifact.length).toBeGreaterThanOrEqual(30);
  });

  it("covers at least 15 X12 segments", () => {
    const x12 = SEGMENTS.filter((s) => s.standard === "X12");
    expect(x12.length).toBeGreaterThanOrEqual(15);
  });

  it("every entry has a purpose, key elements and an example", () => {
    for (const segment of SEGMENTS) {
      expect(segment.purpose.length, segment.tag).toBeGreaterThan(20);
      expect(segment.keyElements.length, segment.tag).toBeGreaterThan(0);
      expect(segment.example.length, segment.tag).toBeGreaterThan(3);
    }
  });
});

describe("explainSegment", () => {
  it("explains an EDIFACT segment", () => {
    const [bgm] = explainSegment("BGM");
    expect(bgm!.standard).toBe("EDIFACT");
    expect(bgm!.name).toBe("Beginning of Message");
    expect(bgm!.purpose).toContain("document");
  });

  it("explains an X12 segment", () => {
    const [isa] = explainSegment("ISA");
    expect(isa!.standard).toBe("X12");
    expect(isa!.purpose).toContain("delimiters");
  });

  it("is case-insensitive and trims input", () => {
    expect(explainSegment(" nad ")).toHaveLength(1);
    expect(explainSegment("po1")[0]!.tag).toBe("PO1");
  });

  it("returns both standards for ambiguous tags like DTM and LIN", () => {
    const dtm = explainSegment("DTM");
    expect(dtm).toHaveLength(2);
    expect(new Set(dtm.map((d) => d.standard))).toEqual(new Set(["EDIFACT", "X12"]));
    expect(explainSegment("LIN")).toHaveLength(2);
  });

  it("narrows ambiguous tags when a standard is given", () => {
    const [dtm] = explainSegment("DTM", "X12");
    expect(dtm!.standard).toBe("X12");
    expect(explainSegment("DTM", "EDIFACT")).toHaveLength(1);
  });

  it("returns no match for unknown tags, with close suggestions available", () => {
    expect(explainSegment("UNBB")).toHaveLength(0);
    expect(suggestTags("UNBB")).toContain("UNB");
  });
});
