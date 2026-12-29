import { describe, expect, it } from "vitest";

import { describeSegment, DIRECTORIES, normalizeDirectory, STRUCTURED_TYPES } from "../src/edifact-structure.js";
import { validateMessage } from "../src/validate.js";
import { edifact } from "./helpers.js";

const codes = (raw: string) => validateMessage(raw).issues.map((i) => i.code);
const errors = (raw: string) => validateMessage(raw).issues.filter((i) => i.severity === "error");

const HEAD = ["BGM+220+PO-1+9", "DTM+137:20260101:102", "NAD+BY+5450534000024::9"];
const LINE = ["LIN+1++8718123400011:EN", "QTY+21:5:PCE"];

describe("segment order against the UN/EDIFACT directory", () => {
  it("bundles 15 directories and 14 message types", () => {
    expect(DIRECTORIES).toHaveLength(15);
    expect(STRUCTURED_TYPES).toHaveLength(14);
  });

  it("accepts a correct order", () => {
    expect(codes(edifact("ORDERS", [...HEAD, ...LINE, "UNS+S", "CNT+2:1"]))).toEqual([]);
  });

  it("reports one misplaced segment once", () => {
    const [found, ...rest] = errors(edifact("ORDERS", [...HEAD, "LIN+1++8718123400011:EN", "QTY+21:5:PCE", "PIA+5+A-1:SA", "PRI+AAA:12.5", "UNS+S"]));
    expect(found).toMatchObject({ code: "SEGMENT_OUT_OF_ORDER", segment: "PIA", position: 8 });
    expect(rest).toEqual([]);
  });

  it("reports a segment the message does not have", () => {
    expect(errors(edifact("ORDERS", [...HEAD, ...LINE, "CPS+1", "UNS+S"]))).toMatchObject([{ code: "SEGMENT_NOT_IN_MESSAGE", segment: "CPS" }]);
  });

  it("reports a missing mandatory segment", () => {
    expect(errors(edifact("ORDERS", [...HEAD, ...LINE]))).toMatchObject([{ code: "MISSING_MANDATORY_SEGMENT", segment: "UNS" }]);
  });

  it("names the group opener that is missing, once, instead of one error per line", () => {
    const found = errors(edifact("DESADV", ["BGM+351+D-1+9", "LIN+1++8718123400011:EN", "QTY+12:5", "LIN+2++8718123400028:EN", "QTY+12:5"]));
    expect(found).toMatchObject([{ code: "MISSING_MANDATORY_SEGMENT", segment: "CPS", position: 4 }]);
  });

  it("reports too many repetitions", () => {
    const found = errors(edifact("ORDERS", ["BGM+220+PO-1+9", "BGM+220+PO-1+9", "DTM+137:20260101:102", "UNS+S"]));
    expect(found).toMatchObject([{ code: "TOO_MANY_REPETITIONS", segment: "BGM" }]);
  });

  it("follows the declared directory: a 40-character description fits D.01B, not D.96A", () => {
    const body = [...HEAD, "LIN+1++8718123400011:EN", `IMD+F++:::${"x".repeat(40)}`, "UNS+S"];
    expect(codes(edifact("ORDERS", body))).toEqual(["WRONG_LENGTH"]);
    expect(codes(edifact("ORDERS", body, "D:01B:UN"))).toEqual([]);
  });

  it("does not apply the UN tables to another agency", () => {
    const result = validateMessage(edifact("ORDERS", [...HEAD, "ZZZ+1", ...LINE, "UNS+S"], "D:96A:XX"));
    expect(result.issues).toEqual([]);
    expect(result.notChecked.join()).toContain("not bundled");
  });
});

describe("elements against the segment definition", () => {
  it.each([
    ["a text longer than allowed", `LIN+1++8718123400011:EN`, `IMD+F++:::${"x".repeat(36)}`, "WRONG_LENGTH"],
    ["letters in a numeric element", `LIN+1++8718123400011:EN`, "QTY+21:FIVE", "NOT_NUMERIC"],
    ["a composite with a missing mandatory part", `LIN+1++8718123400011:EN`, "QTY+21", "MISSING_MANDATORY_ELEMENT"],
    ["an unescaped separator", `LIN+1++8718123400011:EN`, "QTY+21:5:PCE:X", "TOO_MANY_COMPONENTS"],
    ["too many elements", `LIN+1++8718123400011:EN`, "QTY+21:5+EXTRA", "TOO_MANY_ELEMENTS"],
  ])("reports %s", (_label, line, segment, code) => {
    expect(codes(edifact("ORDERS", [...HEAD, line, segment, "UNS+S"]))).toEqual([code]);
  });

  it("does not count the sign and decimal mark in a numeric length", () => {
    expect(codes(edifact("ORDERS", [...HEAD, "LIN+1++8718123400011:EN", "QTY+21:-12345678901234.5", "UNS+S"]))).toEqual([]);
  });
});

describe("describeSegment", () => {
  it("gives the official layout", () => {
    const { directory, lines } = describeSegment("QTY")!;
    expect(directory).toBe("D96A");
    expect(lines[0]).toBe("1. C186 (quantity details): mandatory composite");
    expect(lines[1]).toContain("6063");
  });

  it("knows each bundled segment", () => {
    for (const tag of ["BGM", "QVR", "TDT", "ALC"]) expect(describeSegment(tag)!.lines.length).toBeGreaterThan(0);
    expect(describeSegment("ZZZ")).toBeNull();
  });

  it("reads a directory name however it is written", () => {
    expect([normalizeDirectory("D.01B"), normalizeDirectory("d96a"), normalizeDirectory("24A"), normalizeDirectory("D.55Z")]).toEqual(["D01B", "D96A", "D24A", null]);
  });
});
