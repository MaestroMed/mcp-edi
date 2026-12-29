import { describe, expect, it } from "vitest";

import { detectStandard, validateMessage } from "../src/validate.js";

const VALID_ORDERS = [
  "UNB+UNOC:3+SND:ZZ+RCV:ZZ+260715:0930+R1'",
  "UNH+1+ORDERS:D:96A:UN'",
  "BGM+220+PO-1+9'",
  "DTM+137:20260715:102'",
  "NAD+BY+5450534000024::9'",
  "LIN+1++8718123400011:EN'",
  "QTY+21:5:PCE'",
  "UNS+S'",
  "UNT+8+1'",
  "UNZ+1+R1'",
].join("\n");

const VALID_850 = [
  "ISA*00*          *00*          *ZZ*SND            *ZZ*RCV            *260715*0930*U*00401*000000001*0*P*>~",
  "GS*PO*SND*RCV*20260715*0930*1*X*004010~",
  "ST*850*0001~",
  "BEG*00*NE*PO-1**20260715~",
  "PO1*1*5*EA*9.99**EN*8718123400011~",
  "CTT*1~",
  "SE*5*0001~",
  "GE*1*1~",
  "IEA*1*000000001~",
].join("\n");

describe("detectStandard", () => {
  it("detects X12 from the ISA header", () => {
    expect(detectStandard(VALID_850)).toBe("X12");
  });

  it("detects EDIFACT from UNA or UNB", () => {
    expect(detectStandard(VALID_ORDERS)).toBe("EDIFACT");
    expect(detectStandard("UNA:+.? 'UNB+UNOC:3+A+B+260101:0900+R1'")).toBe("EDIFACT");
  });

  it("detects cXML through prolog and DOCTYPE", () => {
    const doc = `<?xml version="1.0"?>\n<!DOCTYPE cXML SYSTEM "cXML.dtd">\n<cXML payloadID="p"></cXML>`;
    expect(detectStandard(doc)).toBe("cXML");
  });

  it("returns unknown otherwise", () => {
    expect(detectStandard("hello world")).toBe("unknown");
    expect(detectStandard("<Order/>")).toBe("unknown");
  });
});

describe("validateMessage — EDIFACT", () => {
  it("accepts a well-formed ORDERS", () => {
    const result = validateMessage(VALID_ORDERS);
    expect(result.valid).toBe(true);
    expect(result.standard).toBe("EDIFACT");
    expect(result.messageTypes).toEqual(["ORDERS"]);
    expect(result.summary).toContain("VALID EDIFACT");
  });

  it("flags a missing mandatory BGM segment", () => {
    const doc = VALID_ORDERS.replace("BGM+220+PO-1+9'", "").replace("UNT+8+1'", "UNT+7+1'");
    const result = validateMessage(doc);
    expect(result.valid).toBe(false);
    const problem = result.issues.find((i) => i.code === "MISSING_MANDATORY_SEGMENT")!;
    expect(problem.segment).toBe("BGM");
    expect(problem.message).toContain("ORDERS");
  });

  it("carries structural counter errors through validation", () => {
    const doc = VALID_ORDERS.replace("UNT+8+1'", "UNT+12+1'");
    const result = validateMessage(doc);
    expect(result.valid).toBe(false);
    const problem = result.issues.find((i) => i.code === "UNT_COUNT_MISMATCH")!;
    expect(problem.expected).toBe("12");
    expect(problem.found).toBe("8");
  });

  it("warns when recommended segments are absent", () => {
    const doc = [
      "UNB+UNOC:3+SND+RCV+260101:0900+R1'",
      "UNH+1+ORDERS:D:96A:UN'",
      "BGM+220+PO-1+9'",
      "DTM+137:20260101:102'",
      "UNS+S'",
      "UNT+5+1'",
      "UNZ+1+R1'",
    ].join("\n");
    const result = validateMessage(doc);
    expect(result.valid).toBe(true); // warnings only
    const warned = result.issues.filter((i) => i.code === "MISSING_RECOMMENDED_SEGMENT").map((i) => i.segment);
    expect(warned).toContain("LIN");
    expect(warned).toContain("NAD");
    expect(result.summary).toContain("VALID WITH WARNINGS");
  });

  it("says what was checked and what was not", () => {
    const result = validateMessage(VALID_ORDERS);
    expect(result.checked.join()).toContain("UN/EDIFACT D96A ORDERS");
    expect(result.notChecked.join()).toContain("implementation guide");
    const custom = validateMessage(VALID_ORDERS.replace("ORDERS:D:96A:UN", "ORDERS:D:91Z:UN"));
    expect(custom.checked.join()).not.toContain("segment order");
    expect(custom.notChecked[0]).toContain("ORDERS D 91Z UN");
  });

  it("caps a flood of findings and counts the rest", () => {
    const line = "LIN+1++8718123400012:EN'";
    const body = Array.from({ length: 250 }, () => line).join("");
    const doc = VALID_ORDERS.replace("LIN+1++8718123400011:EN'", body).replace("UNT+8+1'", "UNT+257+1'");
    const result = validateMessage(doc);
    expect(result.issues).toHaveLength(100);
    expect(result.omittedIssues).toBe(150);
    expect(result.summary).toContain("250 errors");
  });
});

describe("validateMessage — X12", () => {
  it("accepts a well-formed 850", () => {
    const result = validateMessage(VALID_850);
    expect(result.valid).toBe(true);
    expect(result.standard).toBe("X12");
    expect(result.messageTypes).toEqual(["850"]);
  });

  it("flags a missing mandatory BEG segment", () => {
    const doc = VALID_850.replace("BEG*00*NE*PO-1**20260715~", "").replace("SE*5*0001~", "SE*4*0001~");
    const result = validateMessage(doc);
    expect(result.valid).toBe(false);
    const problem = result.issues.find((i) => i.code === "MISSING_MANDATORY_SEGMENT")!;
    expect(problem.segment).toBe("BEG");
  });

  it("flags a 997 missing its AK1/AK9 pair", () => {
    const doc = [
      "ISA*00*          *00*          *ZZ*SND            *ZZ*RCV            *260715*0930*U*00401*000000001*0*P*>~",
      "GS*FA*SND*RCV*20260715*0930*1*X*004010~",
      "ST*997*0001~",
      "SE*2*0001~",
      "GE*1*1~",
      "IEA*1*000000001~",
    ].join("\n");
    const result = validateMessage(doc);
    expect(result.valid).toBe(false);
    const missing = result.issues.filter((i) => i.code === "MISSING_MANDATORY_SEGMENT").map((i) => i.segment);
    expect(missing).toEqual(["AK1", "AK9"]);
  });
});

describe("validateMessage — cXML", () => {
  it("flags an OrderRequest without items or orderID", () => {
    const doc = `<cXML payloadID="p1" timestamp="t">
      <Header>
        <From><Credential domain="NetworkID"><Identity>A</Identity></Credential></From>
        <To><Credential domain="NetworkID"><Identity>B</Identity></Credential></To>
        <Sender><Credential domain="NetworkID"><Identity>A</Identity></Credential></Sender>
      </Header>
      <Request><OrderRequest><OrderRequestHeader></OrderRequestHeader></OrderRequest></Request>
    </cXML>`;
    const result = validateMessage(doc);
    expect(result.valid).toBe(false);
    const codes = result.issues.map((i) => i.code);
    expect(codes).toContain("MISSING_ORDER_ID");
    expect(codes).toContain("EMPTY_ORDER");
  });
});

describe("validateMessage — unknown input", () => {
  it("returns an actionable error naming the three supported standards", () => {
    const result = validateMessage("From: someone@example.com");
    expect(result.valid).toBe(false);
    expect(result.standard).toBe("unknown");
    expect(result.issues[0]!.code).toBe("UNKNOWN_STANDARD");
    expect(result.issues[0]!.message).toMatch(/ISA/);
    expect(result.issues[0]!.message).toMatch(/UNA or UNB/);
    expect(result.issues[0]!.message).toMatch(/cXML/);
  });
});
