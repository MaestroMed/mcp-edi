/**
 * Content checks on EDIFACT messages that hold whatever the trading partner:
 * real dates, GS1 check digits, line counts and invoice arithmetic.
 */

import { componentAt, type EdifactMessage, type EdifactParseResult, type EdifactSegment } from "./edifact.js";
import { amountsAgree, checkFormattedDate, hasValidCheckDigit, isCompactDate, isCompactTime, isCurrencyCode, money, parseNumber } from "./identifiers.js";
import { type Issue, issue } from "./types.js";

const at = (s: EdifactSegment) => ({ segment: s.tag, position: s.position });

function checkGln(value: string, where: string, segment: EdifactSegment, issues: Issue[]): void {
  if (!/^\d+$/.test(value) || value.length !== 13) {
    issues.push(issue("warning", "GLN_LENGTH", `${where} "${value}" is declared as a GS1 GLN, which has 13 digits.`, { ...at(segment), expected: "13 digits", found: value }));
  } else if (!hasValidCheckDigit(value)) {
    issues.push(issue("error", "GLN_CHECK_DIGIT", `${where} "${value}" is not a valid GLN: its check digit is wrong.`, { ...at(segment), found: value }));
  }
}

function checkGtin(value: string, segment: EdifactSegment, issues: Issue[]): void {
  if (!/^\d+$/.test(value) || ![8, 12, 13, 14].includes(value.length)) {
    issues.push(issue("warning", "GTIN_LENGTH", `Item number "${value}" is declared as an EAN/GTIN, which has 8, 12, 13 or 14 digits.`, { ...at(segment), expected: "8, 12, 13 or 14 digits", found: value }));
  } else if (!hasValidCheckDigit(value)) {
    issues.push(issue("error", "GTIN_CHECK_DIGIT", `Item number "${value}" is not a valid GTIN: its check digit is wrong.`, { ...at(segment), found: value }));
  }
}

/** Interchange header: date, time and GLN addresses. */
export function checkEdifactInterchange(parsed: EdifactParseResult): Issue[] {
  const issues: Issue[] = [];
  for (const unb of parsed.segments.filter((s) => s.tag === "UNB")) {
    const date = componentAt(unb, 3, 0);
    const time = componentAt(unb, 3, 1);
    if (date !== null && !isCompactDate(date)) issues.push(issue("error", "INVALID_DATE", `UNB preparation date "${date}" is not a real date (YYMMDD, or CCYYMMDD in syntax version 4).`, { ...at(unb), found: date }));
    if (time !== null && !isCompactTime(time)) issues.push(issue("error", "INVALID_TIME", `UNB preparation time "${time}" is not a real time (HHMM).`, { ...at(unb), found: time }));
    for (const [index, name] of [[1, "UNB sender"], [2, "UNB recipient"]] as const) {
      const id = componentAt(unb, index, 0);
      if (id !== null && componentAt(unb, index, 1) === "14") checkGln(id, name, unb, issues);
    }
  }
  return issues;
}

export function checkEdifactContent(message: EdifactMessage): Issue[] {
  const issues: Issue[] = [];
  for (const segment of message.segments) {
    const value = (element: number, component = 0) => componentAt(segment, element, component);
    switch (segment.tag) {
      case "DTM": {
        const text = value(0, 1);
        const code = value(0, 2);
        const result = text !== null && code !== null ? checkFormattedDate(text, code) : null;
        if (result !== null && !result.ok) {
          issues.push(issue("error", "INVALID_DATE", `DTM value "${text}" is not a real date in format ${code} (${result.pattern}).`, { ...at(segment), expected: result.pattern, found: text as string }));
        }
        break;
      }
      case "NAD": {
        const id = value(1, 0);
        if (id !== null && value(1, 2) === "9") checkGln(id, `${value(0) ?? "Party"} identification`, segment, issues);
        break;
      }
      case "LIN": {
        const id = value(2, 0);
        if (id !== null && ["EN", "SRV", "UP"].includes(value(2, 1) ?? "")) checkGtin(id, segment, issues);
        break;
      }
      case "PIA": {
        for (let i = 1; i < segment.elements.length; i++) {
          const id = value(i, 0);
          if (id !== null && ["EN", "SRV", "UP"].includes(value(i, 1) ?? "")) checkGtin(id, segment, issues);
        }
        break;
      }
      case "GIN": {
        if (value(0) !== "BJ") break;
        for (let i = 1; i < segment.elements.length; i++) {
          for (const id of [value(i, 0), value(i, 1)]) {
            if (id === null) continue;
            if (!/^\d{18}$/.test(id) || !hasValidCheckDigit(id)) {
              issues.push(issue("error", "SSCC_CHECK_DIGIT", `"${id}" is not a valid SSCC: 18 digits ending with a GS1 check digit are expected.`, { ...at(segment), expected: "18 digits", found: id }));
            }
          }
        }
        break;
      }
      case "CUX": {
        const code = value(0, 1);
        if (code !== null && !isCurrencyCode(code)) issues.push(issue("error", "UNKNOWN_CURRENCY", `"${code}" is not an ISO 4217 currency code.`, { ...at(segment), found: code }));
        break;
      }
      case "QTY":
      case "MOA":
      case "PRI":
      case "CNT": {
        const amount = value(0, 1);
        if (amount !== null && parseNumber(amount) === null) {
          issues.push(issue("error", "NOT_NUMERIC", `${segment.tag} value "${amount}" is not a number.`, { ...at(segment), expected: "number", found: amount }));
        }
        break;
      }
    }
  }
  checkLineCount(message, issues);
  if (message.type === "INVOIC") checkInvoiceTotals(message, issues);
  return issues;
}

/** CNT+2 is "number of line items in message". */
function checkLineCount(message: EdifactMessage, issues: Issue[]): void {
  const control = message.segments.find((s) => s.tag === "CNT" && componentAt(s, 0, 0) === "2");
  const declared = control ? parseNumber(componentAt(control, 0, 1)) : null;
  if (control === undefined || declared === null) return;
  const lines = message.segments.filter((s) => s.tag === "LIN");
  // Sub-lines (LIN element 1222/1229 configurations) are counted by some partners only.
  const mainLines = lines.filter((s) => componentAt(s, 3, 0) === null);
  if (declared !== lines.length && declared !== mainLines.length) {
    issues.push(issue("error", "LINE_COUNT_MISMATCH", `CNT+2 declares ${declared} line item(s) but the message contains ${lines.length} LIN segment(s).`, { ...at(control), expected: String(declared), found: String(lines.length) }));
  }
}

function checkInvoiceTotals(message: EdifactMessage, issues: Issue[]): void {
  const segments = message.segments;
  const split = segments.findIndex((s) => s.tag === "UNS");
  if (split === -1) return;
  const amount = (s: EdifactSegment, qualifier: string) =>
    s.tag === "MOA" && componentAt(s, 0, 0) === qualifier ? parseNumber(componentAt(s, 0, 1)) : null;

  // --- Lines: quantity × net price = line amount, when nothing else applies ---
  const lineStarts = segments.flatMap((s, i) => (s.tag === "LIN" && i < split ? [i] : []));
  let lineSum = 0;
  let linesWithAmount = 0;
  lineStarts.forEach((start, n) => {
    const line = segments.slice(start, lineStarts[n + 1] ?? split);
    const moa = line.find((s) => amount(s, "203") !== null);
    if (moa === undefined) return;
    const lineAmount = amount(moa, "203") as number;
    lineSum += lineAmount;
    linesWithAmount++;
    if (line.some((s) => s.tag === "ALC")) return;
    const quantity = parseNumber(componentAt(line.find((s) => s.tag === "QTY" && componentAt(s, 0, 0) === "47") ?? moa, 0, 1));
    const price = line.find((s) => s.tag === "PRI" && componentAt(s, 0, 0) === "AAA");
    if (price === undefined || quantity === null || !line.some((s) => s.tag === "QTY" && componentAt(s, 0, 0) === "47")) return;
    const unit = parseNumber(componentAt(price, 0, 1));
    const basis = parseNumber(componentAt(price, 0, 4)) ?? 1;
    if (unit === null || basis === 0) return;
    const expected = (quantity * unit) / basis;
    if (!amountsAgree(Math.abs(expected), Math.abs(lineAmount))) {
      issues.push(issue("warning", "LINE_AMOUNT_MISMATCH", `Line ${componentAt(line[0] as EdifactSegment, 0) ?? n + 1}: ${quantity} × ${unit}${basis === 1 ? "" : ` / ${basis}`} = ${money(expected)}, but MOA+203 says ${lineAmount}.`, { ...at(moa), expected: money(expected), found: String(lineAmount) }));
    }
  });

  // --- Totals ---
  const summary = segments.slice(split + 1);
  const firstTax = summary.findIndex((s) => s.tag === "TAX");
  const totals = firstTax === -1 ? summary : summary.slice(0, firstTax);
  const total = (qualifier: string) => {
    const segment = totals.find((s) => amount(s, qualifier) !== null);
    return segment ? { segment, value: amount(segment, qualifier) as number } : null;
  };

  const lineTotal = total("79");
  if (lineTotal !== null && linesWithAmount === lineStarts.length && linesWithAmount > 0 && !amountsAgree(lineSum, lineTotal.value, linesWithAmount)) {
    issues.push(issue("error", "LINE_TOTAL_MISMATCH", `MOA+79 (total line items amount) says ${lineTotal.value}, but the ${linesWithAmount} line amount(s) add up to ${money(lineSum)}.`, { ...at(lineTotal.segment), expected: money(lineSum), found: String(lineTotal.value) }));
  }

  // --- Tax: one TAX group per rate, base × rate = tax ---
  let taxFromGroups: number | null = null;
  const taxStarts = summary.flatMap((s, i) => (s.tag === "TAX" ? [i] : []));
  taxStarts.forEach((start, n) => {
    const next = summary.findIndex((s, i) => i > start && s.tag === "ALC");
    const group = summary.slice(start, taxStarts[n + 1] ?? (next === -1 ? summary.length : next));
    const taxSegment = group.find((s) => amount(s, "124") !== null);
    if (taxSegment === undefined) return;
    const tax = amount(taxSegment, "124") as number;
    taxFromGroups = (taxFromGroups ?? 0) + tax;
    const rate = parseNumber(componentAt(group[0] as EdifactSegment, 4, 3));
    const baseSegment = group.find((s) => amount(s, "125") !== null);
    const base =
      (baseSegment ? amount(baseSegment, "125") : null) ??
      parseNumber(componentAt(group[0] as EdifactSegment, 3)) ??
      (taxStarts.length === 1 ? (total("125")?.value ?? null) : null);
    if (rate === null || base === null) return;
    const expected = (base * rate) / 100;
    if (!amountsAgree(expected, tax, 2 + linesWithAmount)) {
      issues.push(issue("warning", "TAX_AMOUNT_MISMATCH", `${base} at ${rate}% gives ${money(expected)}, but MOA+124 says ${tax}.`, { ...at(taxSegment), expected: money(expected), found: String(tax) }));
    }
  });

  const net = total("125");
  const tax = total("176")?.value ?? total("124")?.value ?? taxFromGroups;
  if (net !== null && tax !== null) {
    for (const qualifier of ["77", "128"]) {
      const grand = total(qualifier);
      if (grand !== null && !amountsAgree(net.value + tax, grand.value, 2 + linesWithAmount)) {
        issues.push(issue("warning", "INVOICE_TOTAL_MISMATCH", `Taxable amount ${net.value} + tax ${tax} = ${money(net.value + tax)}, but MOA+${qualifier} says ${grand.value}.`, { ...at(grand.segment), expected: money(net.value + tax), found: String(grand.value) }));
      }
    }
  }
}
