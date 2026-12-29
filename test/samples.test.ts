import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { checkPunchoutSession } from "../src/punchout.js";
import { validateMessage } from "../src/validate.js";

const SAMPLES = join(fileURLToPath(new URL(".", import.meta.url)), "..", "samples");
const read = (file: string) => readFileSync(join(SAMPLES, file), "utf8");
const filesIn = (dir: string) => readdirSync(join(SAMPLES, dir), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort();

describe("samples", () => {
  it.each(filesIn("."))("%s has no error and no warning", (file) => {
    const result = validateMessage(read(file));
    expect(result.standard).not.toBe("unknown");
    expect(result.issues).toEqual([]);
  });

  it("the four PunchOut samples form one consistent session", () => {
    const result = checkPunchoutSession(["punchout-setup-request.xml", "punchout-setup-response.xml", "punchout-order-message.xml", "order-request.xml"].map(read));
    expect(result.sessionIssues).toEqual([]);
    expect(result.documentIssues).toEqual([]);
    expect(result.summary).toContain("4 of 4 steps");
  });
});

describe("broken samples", () => {
  it.each([
    ["orders.edi", ["GTIN_CHECK_DIGIT", "INVALID_DATE", "LINE_COUNT_MISMATCH", "SEGMENT_OUT_OF_ORDER", "UNT_COUNT_MISMATCH"]],
    ["ship-notice-856.x12", ["GTIN_CHECK_DIGIT", "HL_PARENT_NOT_FOUND", "SE_COUNT_MISMATCH"]],
    ["punchout-order-message.xml", ["INVALID_AMOUNT", "INVALID_UNSPSC", "SECRET_IN_BROWSER"]],
    ["order-request.xml", ["TOTAL_MISMATCH"]],
  ])("%s: every planted fault is found, and nothing else", (file, codes) => {
    expect(validateMessage(read(`broken/${file}`)).issues.map((i) => i.code).sort()).toEqual(codes);
  });

  it("the session check finds what no single document shows", () => {
    const result = checkPunchoutSession([read("punchout-setup-request.xml"), read("broken/punchout-order-message.xml"), read("broken/order-request.xml")]);
    expect(result.valid).toBe(false);
    expect(result.sessionIssues.map((i) => i.code).sort()).toEqual(["AUXILIARY_ID_LOST", "BUYER_COOKIE_MISMATCH", "CREDENTIALS_NOT_SWAPPED", "PRICE_CHANGED"]);
  });
});
