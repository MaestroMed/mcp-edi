/**
 * Content checks on X12 interchanges that hold whatever the trading partner:
 * fixed ISA widths, real dates, numbers, GS1 check digits, line counts,
 * hierarchical levels and order or invoice arithmetic.
 *
 * X12 implementation guides are licensed, so segment order and code lists are
 * not checked here.
 */

import { amountsAgree, hasValidCheckDigit, isCompactDate, isCompactTime, isCurrencyCode, money, parseNumber } from "./identifiers.js";
import { type Issue, issue } from "./types.js";
import { elementAt, type X12ParseResult, type X12Segment, type X12Transaction } from "./x12.js";

/** Lengths of ISA01 to ISA15: the only fixed-width segment of X12. */
const ISA_WIDTHS = [2, 10, 2, 10, 2, 15, 2, 15, 6, 4, 1, 5, 9, 1, 1] as const;

/** Transaction sets carried by each functional group (GS01). */
const GROUP_SETS: Record<string, string> = { PO: "850", PR: "855", PC: "860", SH: "856", IN: "810", FA: "997", RA: "820", PS: "830", IB: "846", OW: "940", SW: "945" };

/** Elements each segment needs to mean anything (1-based). "2|3": one of them. */
const REQUIRED: Record<string, string[]> = {
  BEG: ["1", "2", "3", "5"],
  BAK: ["1", "2", "3", "4"],
  BIG: ["1", "2"],
  BSN: ["1", "2", "3", "4"],
  N1: ["1", "2|3"],
  REF: ["1", "2|3"],
  DTM: ["1", "2|3|5"],
  HL: ["1", "3"],
  SN1: ["2", "3"],
  CTT: ["1"],
  TDS: ["1"],
  CUR: ["1", "2"],
  AK1: ["1", "2"],
  AK9: ["1", "2", "3", "4"],
};
const DATES: Record<string, number> = { BEG: 5, BAK: 4, BIG: 1, BSN: 3, DTM: 2 };
const NUMBERS: Record<string, number[]> = { PO1: [2, 4], IT1: [2, 4], SN1: [2], CTT: [1, 2], TDS: [1], AMT: [2], SLN: [4, 6] };
/** Product id qualifiers that announce a GS1 number, with its length. */
const GS1_ITEMS: Record<string, number> = { UP: 12, EN: 13, UK: 14, EO: 8 };
/** Position of the first "qualifier, value" pair of product ids. */
const ITEM_PAIRS: Record<string, number> = { PO1: 6, IT1: 6, LIN: 2, SLN: 9 };

const at = (s: X12Segment) => ({ segment: s.tag, position: s.position });
const el = (s: X12Segment, n: number) => elementAt(s, n - 1);

export function checkX12Content(parsed: X12ParseResult): Issue[] {
  const issues: Issue[] = [];
  for (const segment of parsed.segments) {
    if (segment.tag === "ISA") checkIsa(segment, parsed.delimiters.element, issues);
    if (segment.tag === "GS") {
      const date = el(segment, 4);
      const time = el(segment, 5);
      if (date !== null && !isCompactDate(date)) issues.push(issue("error", "INVALID_DATE", `GS04 "${date}" is not a real date (CCYYMMDD).`, { ...at(segment), found: date }));
      if (time !== null && !isCompactTime(time)) issues.push(issue("error", "INVALID_TIME", `GS05 "${time}" is not a real time (HHMM).`, { ...at(segment), found: time }));
    }
  }
  for (const group of parsed.functionalGroups) {
    const expected = GROUP_SETS[group.functionalId ?? ""];
    const seen = new Set<string>();
    for (const tx of group.transactions) {
      const st = tx.segments[0] as X12Segment;
      if (expected !== undefined && tx.type !== null && tx.type !== expected && !(expected === "997" && tx.type === "999")) {
        issues.push(issue("error", "GROUP_TYPE_MISMATCH", `Transaction set ${tx.type} sits in a "${group.functionalId}" functional group, which carries ${expected}.`, { ...at(st), expected, found: tx.type }));
      }
      if (tx.controlNumber !== null) {
        if (seen.has(tx.controlNumber)) issues.push(issue("error", "DUPLICATE_CONTROL_NUMBER", `ST control number ${tx.controlNumber} is used twice in the same functional group.`, { ...at(st), found: tx.controlNumber }));
        seen.add(tx.controlNumber);
      }
      checkTransaction(tx, issues);
    }
  }
  return issues;
}

function checkIsa(isa: X12Segment, separator: string, issues: Issue[]): void {
  const fields = isa.raw.split(separator).slice(1);
  ISA_WIDTHS.forEach((width, i) => {
    const value = fields[i];
    if (value === undefined || value.length === width) return;
    issues.push(issue("error", "ISA_FIELD_LENGTH", `ISA${String(i + 1).padStart(2, "0")} must be exactly ${width} characters, padded if needed; "${value}" has ${value.length}. Most translators read ISA by position and reject the file.`, { ...at(isa), expected: String(width), found: String(value.length) }));
  });
  const date = (fields[8] ?? "").trim();
  const time = (fields[9] ?? "").trim();
  if (date.length === 6 && !isCompactDate(date)) issues.push(issue("error", "INVALID_DATE", `ISA09 "${date}" is not a real date (YYMMDD).`, { ...at(isa), found: date }));
  if (time.length === 4 && !isCompactTime(time)) issues.push(issue("error", "INVALID_TIME", `ISA10 "${time}" is not a real time (HHMM).`, { ...at(isa), found: time }));
  const usage = (fields[14] ?? "").trim();
  if (usage.length === 1 && !"PTI".includes(usage)) issues.push(issue("error", "INVALID_USAGE", `ISA15 must be P (production), T (test) or I (information), found "${usage}".`, { ...at(isa), expected: "P, T or I", found: usage }));
}

function checkTransaction(tx: X12Transaction, issues: Issue[]): void {
  const levels = new Map<string, X12Segment>();
  for (const segment of tx.segments) {
    const name = (n: string | number) => `${segment.tag}${String(n).padStart(2, "0")}`;
    for (const rule of REQUIRED[segment.tag] ?? []) {
      const options = rule.split("|");
      if (options.every((n) => el(segment, Number(n)) === null)) {
        issues.push(issue("error", "MISSING_MANDATORY_ELEMENT", `${segment.tag} at position ${segment.position} lacks ${options.map(name).join(" or ")}.`, { ...at(segment), expected: options.map(name).join(" or "), found: "empty" }));
      }
    }
    const dateAt = DATES[segment.tag];
    const date = dateAt === undefined ? null : el(segment, dateAt);
    if (date !== null && !isCompactDate(date)) issues.push(issue("error", "INVALID_DATE", `${name(dateAt as number)} "${date}" is not a real date (CCYYMMDD).`, { ...at(segment), expected: "CCYYMMDD", found: date }));
    for (const n of NUMBERS[segment.tag] ?? []) {
      const value = el(segment, n);
      if (value !== null && (parseNumber(value) === null || value.includes(","))) issues.push(issue("error", "NOT_NUMERIC", `${name(n)} "${value}" is not a number.`, { ...at(segment), expected: "number", found: value }));
    }
    const pairsFrom = ITEM_PAIRS[segment.tag];
    if (pairsFrom !== undefined) {
      for (let n = pairsFrom; n <= segment.elements.length; n += 2) {
        const qualifier = el(segment, n);
        const value = el(segment, n + 1);
        if ((qualifier === null) !== (value === null)) {
          issues.push(issue("error", "UNPAIRED_PRODUCT_ID", `${name(n)} and ${name(n + 1)} go together: a product id needs its qualifier.`, { ...at(segment), found: qualifier ?? value ?? "" }));
          continue;
        }
        const length = GS1_ITEMS[qualifier ?? ""];
        if (length === undefined || value === null) continue;
        if (!/^\d+$/.test(value) || value.length !== length) {
          issues.push(issue("warning", "GTIN_LENGTH", `${name(n + 1)} "${value}" is declared as ${qualifier}, which has ${length} digits.`, { ...at(segment), expected: `${length} digits`, found: value }));
        } else if (!hasValidCheckDigit(value)) {
          issues.push(issue("error", "GTIN_CHECK_DIGIT", `${name(n + 1)} "${value}" has a wrong check digit.`, { ...at(segment), found: value }));
        }
      }
    }
    if (segment.tag === "CUR") {
      const code = el(segment, 2);
      if (code !== null && !isCurrencyCode(code)) issues.push(issue("error", "UNKNOWN_CURRENCY", `"${code}" is not an ISO 4217 currency code.`, { ...at(segment), found: code }));
    }
    if (segment.tag === "MAN" && el(segment, 1) === "GM") {
      // GM carries the SSCC, usually with its "00" application identifier.
      const value = (el(segment, 2) ?? "").replace(/^\(?00\)?(?=\d{18}$)/, "");
      if (!/^\d{18}$/.test(value) || !hasValidCheckDigit(value)) issues.push(issue("error", "SSCC_CHECK_DIGIT", `MAN02 "${el(segment, 2) ?? ""}" is not a valid SSCC: 18 digits ending with a GS1 check digit are expected, after an optional 00.`, { ...at(segment), found: el(segment, 2) ?? "empty" }));
    }
    if (segment.tag === "HL") {
      const id = el(segment, 1);
      const parent = el(segment, 2);
      if (id !== null && levels.has(id)) issues.push(issue("error", "DUPLICATE_HL", `HL01 "${id}" is used twice in the same transaction.`, { ...at(segment), found: id }));
      if (parent !== null && !levels.has(parent)) issues.push(issue("error", "HL_PARENT_NOT_FOUND", `HL "${id ?? "?"}" points to parent "${parent}", which no earlier HL defines.`, { ...at(segment), expected: "the HL01 of an earlier level", found: parent }));
      if (id !== null) levels.set(id, segment);
    }
  }
  checkTotals(tx, issues);
}

/** Segments that carry one line item, per transaction set. */
const LINE_TAG: Record<string, string> = { "850": "PO1", "855": "PO1", "860": "POC", "810": "IT1", "856": "HL", "846": "LIN" };

function checkTotals(tx: X12Transaction, issues: Issue[]): void {
  const find = (tag: string) => tx.segments.find((s) => s.tag === tag);
  const all = (tag: string) => tx.segments.filter((s) => s.tag === tag);

  const ctt = find("CTT");
  const lineTag = LINE_TAG[tx.type ?? ""];
  const declared = ctt ? parseNumber(el(ctt, 1)) : null;
  if (ctt !== undefined && declared !== null && lineTag !== undefined) {
    const actual = all(lineTag).length;
    if (declared !== actual) issues.push(issue("error", "LINE_COUNT_MISMATCH", `CTT01 declares ${declared} but the transaction contains ${actual} ${lineTag} segment(s).`, { ...at(ctt), expected: String(declared), found: String(actual) }));
  }

  if (tx.type !== "850" && tx.type !== "810") return;
  const lines = all(tx.type === "850" ? "PO1" : "IT1");
  // A price basis (PO105) other than "each" changes the arithmetic: skip.
  const amounts = lines.map((s) => {
    const quantity = parseNumber(el(s, 2));
    const price = parseNumber(el(s, 4));
    return quantity === null || price === null || el(s, 5) !== null ? null : quantity * price;
  });
  if (lines.length === 0 || amounts.includes(null)) return;
  const sum = (amounts as number[]).reduce((a, b) => a + b, 0);

  if (tx.type === "850") {
    const total = tx.segments.find((s) => s.tag === "AMT" && el(s, 1) === "TT");
    const value = total ? parseNumber(el(total, 2)) : null;
    if (total !== undefined && value !== null && find("SAC") === undefined && !amountsAgree(sum, value, lines.length)) {
      issues.push(issue("warning", "ORDER_TOTAL_MISMATCH", `The lines add up to ${money(sum)}, but AMT*TT says ${value}.`, { ...at(total), expected: money(sum), found: String(value) }));
    }
    return;
  }

  const tds = find("TDS");
  const cents = tds ? parseNumber(el(tds, 1)) : null;
  if (tds === undefined || cents === null) return;
  // SAC05 has two implied decimals; A is an allowance, C a charge.
  const adjustments = all("SAC").reduce((acc, s) => acc + ((parseNumber(el(s, 5)) ?? 0) / 100) * (el(s, 1) === "A" ? -1 : 1), 0);
  const taxes = all("TXI").reduce((acc, s) => acc + (parseNumber(el(s, 2)) ?? 0), 0);
  const expected = sum + adjustments + taxes;
  if (!amountsAgree(expected, cents / 100, lines.length)) {
    const hint = (el(tds, 1) ?? "").includes(".") ? " TDS01 has two implied decimals: 125.00 is written 12500." : "";
    issues.push(issue("warning", "INVOICE_TOTAL_MISMATCH", `Lines, charges and taxes add up to ${money(expected)}, but TDS01 says ${money(cents / 100)}.${hint}`, { ...at(tds), expected: String(Math.round(expected * 100)), found: el(tds, 1) ?? "" }));
  }
}
