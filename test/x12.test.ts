import { describe, expect, it } from "vitest";

import { parseX12 } from "../src/x12.js";

const NOMINAL_850 = [
  "ISA*00*          *00*          *ZZ*ACMECORP       *ZZ*GLOBEXSUP      *260715*0930*U*00401*000000042*0*P*>~",
  "GS*PO*ACMECORP*GLOBEXSUP*20260715*0930*42*X*004010~",
  "ST*850*0001~",
  "BEG*00*NE*PO-1**20260715~",
  "PO1*1*48*EA*12.5**EN*8718123400015~",
  "CTT*1~",
  "SE*5*0001~",
  "GE*1*42~",
  "IEA*1*000000042~",
].join("\n");

describe("parseX12 — nominal", () => {
  it("parses a valid 850 interchange with zero issues", () => {
    const result = parseX12(NOMINAL_850);
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.functionalGroups).toHaveLength(1);
    expect(result.functionalGroups[0]!.transactions).toHaveLength(1);
  });

  it("recognizes the transaction type and functional group", () => {
    const result = parseX12(NOMINAL_850);
    const group = result.functionalGroups[0]!;
    expect(group.functionalId).toBe("PO");
    expect(group.functionalIdDescription).toContain("Purchase Order");
    expect(group.version).toBe("004010");
    const tx = group.transactions[0]!;
    expect(tx.type).toBe("850");
    expect(tx.typeDescription).toBe("Purchase Order");
    expect(tx.controlNumber).toBe("0001");
  });

  it("reads the ISA header with space-padded ids trimmed", () => {
    const header = parseX12(NOMINAL_850).header!;
    expect(header.senderId).toBe("ACMECORP");
    expect(header.receiverId).toBe("GLOBEXSUP");
    expect(header.senderQualifier).toBe("ZZ");
    expect(header.controlNumber).toBe("000000042");
    expect(header.usage).toBe("P");
    expect(header.versionNumber).toBe("00401");
  });

  it("counts segments ST to SE inclusive and matches the SE declaration", () => {
    const tx = parseX12(NOMINAL_850).functionalGroups[0]!.transactions[0]!;
    expect(tx.segmentCount).toBe(5);
    expect(tx.declaredSegmentCount).toBe(5);
  });
});

describe("parseX12 — delimiters deduced from ISA", () => {
  it("reads element, component and segment delimiters from the ISA itself", () => {
    const doc = [
      "ISA|00|          |00|          |ZZ|SND            |ZZ|RCV            |260715|0930|U|00401|000000001|0|P|>~",
      "GS|PO|SND|RCV|20260715|0930|1|X|004010~",
      "ST|850|0001~",
      "BEG|00|NE|PO-1||20260715~",
      "REF|DP|A>B~",
      "SE|4|0001~",
      "GE|1|1~",
      "IEA|1|000000001~",
    ].join("");
    const result = parseX12(doc);
    expect(result.valid).toBe(true);
    expect(result.delimiters).toEqual({ element: "|", component: ">", repetition: null, segment: "~" });
    const ref = result.functionalGroups[0]!.transactions[0]!.segments.find((s) => s.tag === "REF")!;
    expect(ref.elements[1]).toEqual(["A", "B"]);
  });

  it("detects the repetition separator on 00501 interchanges", () => {
    const doc = [
      "ISA*00*          *00*          *ZZ*SND            *ZZ*RCV            *260715*0930*^*00501*000000001*0*P*>~",
      "GS*PO*SND*RCV*20260715*0930*1*X*005010~",
      "ST*850*0001~",
      "BEG*00*NE*PO-1**20260715~",
      "SE*3*0001~",
      "GE*1*1~",
      "IEA*1*000000001~",
    ].join("\n");
    const result = parseX12(doc);
    expect(result.delimiters.repetition).toBe("^");
  });

  it('does not mistake the "U" standards id of 00401 for a repetition separator', () => {
    expect(parseX12(NOMINAL_850).delimiters.repetition).toBeNull();
  });
});

describe("parseX12 — counter and control-number checks", () => {
  it("flags a wrong SE segment count with expected vs found", () => {
    const doc = NOMINAL_850.replace("SE*5*0001~", "SE*9*0001~");
    const result = parseX12(doc);
    expect(result.valid).toBe(false);
    const problem = result.issues.find((i) => i.code === "SE_COUNT_MISMATCH")!;
    expect(problem.segment).toBe("SE");
    expect(problem.expected).toBe("9");
    expect(problem.found).toBe("5");
  });

  it("flags an SE control number that does not match ST", () => {
    const doc = NOMINAL_850.replace("SE*5*0001~", "SE*5*0099~");
    const result = parseX12(doc);
    const problem = result.issues.find((i) => i.code === "SE_CONTROL_MISMATCH")!;
    expect(problem.expected).toBe("0001");
    expect(problem.found).toBe("0099");
  });

  it("flags a wrong GE transaction count", () => {
    const doc = NOMINAL_850.replace("GE*1*42~", "GE*4*42~");
    const result = parseX12(doc);
    expect(result.issues.some((i) => i.code === "GE_COUNT_MISMATCH")).toBe(true);
  });

  it("flags an IEA control number that does not match ISA13", () => {
    const doc = NOMINAL_850.replace("IEA*1*000000042~", "IEA*1*000000999~");
    const result = parseX12(doc);
    const problem = result.issues.find((i) => i.code === "IEA_CONTROL_MISMATCH")!;
    expect(problem.expected).toBe("000000042");
    expect(problem.found).toBe("000000999");
  });
});

describe("parseX12 — truncated input", () => {
  it("reports missing SE, GE and IEA on a cut-off transmission", () => {
    const doc = NOMINAL_850.replace("SE*5*0001~", "").replace("GE*1*42~", "").replace("IEA*1*000000042~", "");
    const result = parseX12(doc);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === "TRUNCATED_TRANSACTION")).toBe(true);
    expect(result.issues.some((i) => i.code === "TRUNCATED_GROUP")).toBe(true);
    expect(result.issues.some((i) => i.code === "MISSING_IEA")).toBe(true);
  });

  it("rejects an ISA header with too few elements", () => {
    const result = parseX12("ISA*00*JUNK~");
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === "BAD_ISA")).toBe(true);
  });

  it("rejects input that is not X12 at all", () => {
    const result = parseX12("UNB+UNOA:4+A+B+260101:0900+R1'");
    expect(result.valid).toBe(false);
    expect(result.issues[0]!.code).toBe("NOT_X12");
  });
});

describe("parseX12 — transaction type recognition", () => {
  it.each([
    ["856", "SH", "BSN*00*S-1*20260728*1405~", "Ship Notice/Manifest (ASN)"],
    ["810", "IN", "BIG*20260805*INV-1**PO-1~", "Invoice"],
    ["997", "FA", "AK1*PO*42~", "Functional Acknowledgment"],
  ])("recognizes a %s transaction", (type, functionalId, bodySegment, description) => {
    const doc = [
      "ISA*00*          *00*          *ZZ*SND            *ZZ*RCV            *260715*0930*U*00401*000000001*0*P*>~",
      `GS*${functionalId}*SND*RCV*20260715*0930*1*X*004010~`,
      `ST*${type}*0001~`,
      bodySegment,
      "SE*3*0001~",
      "GE*1*1~",
      "IEA*1*000000001~",
    ].join("\n");
    const result = parseX12(doc);
    expect(result.valid).toBe(true);
    expect(result.functionalGroups[0]!.transactions[0]!.type).toBe(type);
    expect(result.functionalGroups[0]!.transactions[0]!.typeDescription).toBe(description);
  });
});
