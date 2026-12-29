import { describe, expect, it } from "vitest";

import { parseEdifact } from "../src/edifact.js";
import { validateMessage } from "../src/validate.js";
import { parseX12 } from "../src/x12.js";
import { edifact } from "./helpers.js";

const ORDER = edifact("ORDERS", ["BGM+220+PO-1+9", "DTM+137:20260101:102", "NAD+BY+5450534000024::9", "LIN+1++8718123400011:EN", "UNS+S"]);

describe("files that hold more than one interchange", () => {
  it("reads two EDIFACT interchanges one after the other", () => {
    const second = ORDER.replaceAll("+R1'", "+R2'");
    const result = parseEdifact(`${ORDER}\n${second}`);
    expect(result.interchangeCount).toBe(2);
    expect(result.messages).toHaveLength(2);
    expect(validateMessage(`${ORDER}\n${second}`).issues).toEqual([]);
  });

  it("reads two X12 interchanges, each with its own counters", () => {
    const one = (n: string) =>
      [`ISA*00*          *00*          *ZZ*SND            *ZZ*RCV            *260715*0930*U*00401*00000000${n}*0*P*>`, `GS*PO*SND*RCV*20260715*0930*${n}*X*004010`, "ST*850*0001", "BEG*00*NE*PO-1**20260715", "PO1*1*5*EA*9.99", "CTT*1", "SE*5*0001", `GE*1*${n}`, `IEA*1*00000000${n}`].map((s) => `${s}~`).join("\n");
    expect(parseX12(`${one("1")}\n${one("2")}`).interchangeCount).toBe(2);
    expect(validateMessage(`${one("1")}\n${one("2")}`).issues).toEqual([]);
  });
});

describe("EDIFACT functional groups", () => {
  const grouped = (une: string, unz: string) =>
    ORDER.replace("UNH+1", "UNG+ORDERS+SND+RCV+260101:0900+G1+UN+D:96A'\nUNH+1").replace("UNZ+1+R1'", `${une}'\n${unz}'`);

  it("accepts UNG/UNE and counts groups in UNZ", () => {
    expect(validateMessage(grouped("UNE+1+G1", "UNZ+1+R1")).issues).toEqual([]);
  });

  it("checks the UNE counter and reference", () => {
    expect(validateMessage(grouped("UNE+2+G9", "UNZ+1+R1")).issues.map((i) => i.code).sort()).toEqual(["UNE_COUNT_MISMATCH", "UNE_REFERENCE_MISMATCH"]);
  });
});
