import { describe, expect, it } from "vitest";

import { SEGMENTS } from "../src/dictionary.js";
import { amountsAgree, checkDigit, checkFormattedDate, hasValidCheckDigit, isCurrencyCode, parseNumber } from "../src/identifiers.js";
import { validateMessage } from "../src/validate.js";
import { edifact } from "./helpers.js";

const codes = (raw: string) => validateMessage(raw).issues.map((i) => i.code);

describe("identifiers", () => {
  it("computes GS1 check digits for every key length", () => {
    // Published GS1 examples: GTIN-13, GTIN-8, GTIN-14 and SSCC.
    for (const key of ["4006381333931", "96385074", "10614141000415", "106141411234567897"]) {
      expect(hasValidCheckDigit(key)).toBe(true);
      expect(checkDigit(key.slice(0, -1))).toBe(Number(key.at(-1)));
      expect(hasValidCheckDigit(key.slice(0, -1) + ((Number(key.at(-1)) + 1) % 10))).toBe(false);
    }
  });

  it("knows real dates", () => {
    expect(checkFormattedDate("20240229", "102")?.ok).toBe(true);
    expect(checkFormattedDate("20260229", "102")?.ok).toBe(false);
    expect(checkFormattedDate("202601012460", "203")?.ok).toBe(false);
    expect(checkFormattedDate("anything", "999")).toBeNull();
  });

  it("reads numbers and currencies", () => {
    expect(parseNumber("12,5")).toBe(12.5);
    expect(parseNumber("-3")).toBe(-3);
    expect(parseNumber("1.234,5")).toBeNull();
    expect(isCurrencyCode("EUR")).toBe(true);
    expect(isCurrencyCode("EUX")).toBe(false);
    expect(amountsAgree(10, 10.01)).toBe(true);
    expect(amountsAgree(10, 11)).toBe(false);
  });
});

describe("EDIFACT content", () => {
  const invoice = (over: Record<string, string> = {}) =>
    edifact(
      "INVOIC",
      Object.values({
        bgm: "BGM+380+INV-1+9", dtm: "DTM+137:20260101:102", by: "NAD+BY+5450534000024::9", su: "NAD+SU+5412345000013::9", cux: "CUX+2:EUR:4",
        lin: "LIN+1++8718123400011:EN", qty: "QTY+47:48", moa: "MOA+203:600", pri: "PRI+AAA:12.5", uns: "UNS+S",
        net: "MOA+79:600", taxable: "MOA+125:600", total: "MOA+128:726", tax: "TAX+7+VAT+++:::21", vat: "MOA+124:126", ...over,
      }),
    );

  it("accepts an invoice that adds up", () => expect(codes(invoice())).toEqual([]));

  it.each([
    ["a date that does not exist", { dtm: "DTM+137:20260231:102" }, "INVALID_DATE"],
    ["a GLN with a wrong check digit", { by: "NAD+BY+5450534000025::9" }, "GLN_CHECK_DIGIT"],
    ["an unknown currency", { cux: "CUX+2:EUX:4" }, "UNKNOWN_CURRENCY"],
    ["a line amount that is not quantity x price", { moa: "MOA+203:660", net: "MOA+79:660", taxable: "MOA+125:660", total: "MOA+128:786" }, "LINE_AMOUNT_MISMATCH"],
    ["lines that do not add up to the total", { net: "MOA+79:610", taxable: "MOA+125:610", total: "MOA+128:736" }, "LINE_TOTAL_MISMATCH"],
  ])("reports %s", (_label, over, code) => {
    expect(codes(invoice(over))).toContain(code);
  });
});

describe("X12 content", () => {
  const x12 = (set: string, functionalId: string, body: string[], isa = "ISA*00*          *00*          *ZZ*SND            *ZZ*RCV            *260715*0930*U*00401*000000001*0*P*>") =>
    [isa, `GS*${functionalId}*SND*RCV*20260715*0930*1*X*004010`, `ST*${set}*0001`, ...body, `SE*${body.length + 2}*0001`, "GE*1*1", "IEA*1*000000001"].map((s) => `${s}~`).join("\n");
  const ORDER = ["BEG*00*NE*PO-1**20260715", "PO1*1*48*EA*12.5**EN*8718123400011", "CTT*1", "AMT*TT*600"];

  it("accepts an order that adds up", () => expect(codes(x12("850", "PO", ORDER))).toEqual([]));

  it.each([
    ["a wrong total", ["BEG*00*NE*PO-1**20260715", "PO1*1*48*EA*12.5**EN*8718123400011", "CTT*1", "AMT*TT*610"], "ORDER_TOTAL_MISMATCH"],
    ["a wrong line count", ["BEG*00*NE*PO-1**20260715", "PO1*1*48*EA*12.5**EN*8718123400011", "CTT*2"], "LINE_COUNT_MISMATCH"],
    ["an impossible date", ["BEG*00*NE*PO-1**20261315", "PO1*1*48*EA*12.5**EN*8718123400011", "CTT*1"], "INVALID_DATE"],
    ["a quantity that is not a number", ["BEG*00*NE*PO-1**20260715", "PO1*1*4B*EA*12.5**EN*8718123400011", "CTT*1"], "NOT_NUMERIC"],
  ])("reports %s", (_label, body, code) => {
    expect(codes(x12("850", "PO", body))).toEqual([code]);
  });

  it("reports an invoice sent in the wrong functional group", () => {
    expect(codes(x12("850", "IN", ORDER))).toEqual(["GROUP_TYPE_MISMATCH"]);
  });

  it("reports an HL that points to no parent", () => {
    const found = codes(x12("856", "SH", ["BSN*00*S-1*20260728*1405", "HL*1**S", "HL*2*9*O", "CTT*2"]));
    expect(found).toEqual(["HL_PARENT_NOT_FOUND"]);
  });
});

describe("dictionary examples", () => {
  it("carry no wrong check digit", () => {
    for (const { example } of SEGMENTS) {
      for (const [key] of example.matchAll(/(?<!\d)(\d{18}|\d{13})(?!\d)/g)) expect(hasValidCheckDigit(key), example).toBe(true);
    }
  });
});
