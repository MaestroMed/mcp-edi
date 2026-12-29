/**
 * Cross-standard validation: detect the EDI dialect (EDIFACT, X12, cXML), run
 * the matching parser, then the checks that apply to it.
 *
 * Every finding is actionable: severity, code, segment, position, expected vs
 * found. Every result also says what was checked and what was not, so that
 * "valid" is never read as "your partner will accept it".
 */

import { checkCxmlContent } from "./cxml-rules.js";
import { parseCxml } from "./cxml.js";
import { checkEdifactContent, checkEdifactInterchange } from "./edifact-rules.js";
import { checkAgainstDirectory } from "./edifact-structure.js";
import { parseEdifact } from "./edifact.js";
import { type Issue, isValid, issue } from "./types.js";
import { checkX12Content } from "./x12-rules.js";
import { parseX12 } from "./x12.js";

export type DetectedStandard = "EDIFACT" | "X12" | "cXML" | "unknown";

export interface ValidationResult {
  standard: DetectedStandard;
  /** Message/transaction/document types found, e.g. ["ORDERS"] or ["850"]. */
  messageTypes: string[];
  valid: boolean;
  summary: string;
  issues: Issue[];
  /** Set when a file has more findings than MAX_ISSUES: how many were left out. */
  omittedIssues?: number;
  checked: string[];
  notChecked: string[];
}

/** A file with one systematic fault can raise thousands of identical findings. */
export const MAX_ISSUES = 100;

export function detectStandard(raw: string): DetectedStandard {
  const input = raw.replace(/^\uFEFF/, "").trimStart();
  if (input.startsWith("ISA")) return "X12";
  if (input.startsWith("UNA") || input.startsWith("UNB") || input.startsWith("UNH")) return "EDIFACT";
  if (input.startsWith("<")) {
    // XML-ish: accept prologs, DOCTYPE and comments before the root element.
    return /<cXML[\s>]/.test(input) ? "cXML" : "unknown";
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Minimum rules for the types whose official structure is not bundled
// ---------------------------------------------------------------------------

interface TypeRule {
  required: string[];
  recommended: string[];
}

const EDIFACT_RULES: Record<string, TypeRule> = {
  ORDERS: { required: ["BGM", "DTM", "UNS"], recommended: ["NAD", "LIN"] },
  ORDCHG: { required: ["BGM", "DTM"], recommended: ["NAD", "LIN"] },
  ORDRSP: { required: ["BGM"], recommended: ["LIN"] },
  DESADV: { required: ["BGM"], recommended: ["CPS", "LIN", "NAD"] },
  INVOIC: { required: ["BGM", "DTM"], recommended: ["NAD", "MOA"] },
};

const X12_RULES: Record<string, TypeRule> = {
  "850": { required: ["BEG"], recommended: ["PO1", "CTT"] },
  "855": { required: ["BAK"], recommended: ["PO1"] },
  "856": { required: ["BSN", "HL"], recommended: ["CTT"] },
  "810": { required: ["BIG", "TDS"], recommended: ["IT1"] },
  "997": { required: ["AK1", "AK9"], recommended: [] },
};

function checkTypeRules(rule: TypeRule | undefined, label: string, tags: Set<string>, issues: Issue[], only?: "recommended"): void {
  if (rule === undefined) return;
  if (only === undefined) {
    for (const tag of rule.required) {
      if (tags.has(tag)) continue;
      issues.push(issue("error", "MISSING_MANDATORY_SEGMENT", `${label} is missing the mandatory ${tag} segment.`, { segment: tag, expected: tag, found: "absent" }));
    }
  }
  for (const tag of rule.recommended) {
    if (tags.has(tag)) continue;
    issues.push(issue("warning", "MISSING_RECOMMENDED_SEGMENT", `${label} usually carries a ${tag} segment; none found.`, { segment: tag, expected: tag, found: "absent" }));
  }
}

// ---------------------------------------------------------------------------
// Validation entry point
// ---------------------------------------------------------------------------

const PARTNER = "the partner's own implementation guide (allowed codes, extra mandatory fields)";

export function validateMessage(raw: string): ValidationResult {
  const standard = detectStandard(raw);

  switch (standard) {
    case "EDIFACT": {
      const parsed = parseEdifact(raw);
      const issues = [...parsed.issues, ...checkEdifactInterchange(parsed)];
      const types = new Set<string>();
      const directories = new Set<string>();
      const unknown = new Set<string>();
      for (const message of parsed.messages) {
        const type = message.type ?? "?";
        types.add(type);
        const structure = checkAgainstDirectory(message, parsed.separators, parsed.header?.syntaxVersion ?? null);
        const tags = new Set(message.segments.map((s) => s.tag));
        if (structure.checked !== null) {
          directories.add(structure.checked);
          issues.push(...structure.issues);
          checkTypeRules(EDIFACT_RULES[type], `EDIFACT message ${type}`, tags, issues, "recommended");
        } else {
          unknown.add([type, message.version, message.release, message.agency].filter(Boolean).join(" "));
          checkTypeRules(EDIFACT_RULES[type], `EDIFACT message ${type}`, tags, issues);
        }
        issues.push(...checkEdifactContent(message));
      }
      const checked = ["envelope, counters and references"];
      if (directories.size > 0) checked.push(`segment order, mandatory data, repetitions, types and lengths against ${[...directories].join(", ")}`);
      checked.push("dates, numbers, GLN/GTIN/SSCC check digits, currency codes, line count, invoice arithmetic");
      const notChecked = [PARTNER, "code list values"];
      if (unknown.size > 0) notChecked.unshift(`segment order and lengths of ${[...unknown].join(", ")}: this directory or message type is not bundled`);
      return summarize("EDIFACT", [...types], issues, `${count(parsed.interchangeCount, "interchange")}, ${count(parsed.messages.length, "message")}, ${count(parsed.segmentCount, "segment")}`, checked, notChecked);
    }
    case "X12": {
      const parsed = parseX12(raw);
      const issues = [...parsed.issues];
      const types = new Set<string>();
      let transactions = 0;
      for (const group of parsed.functionalGroups) {
        for (const tx of group.transactions) {
          transactions++;
          if (tx.type !== null) types.add(tx.type);
          checkTypeRules(X12_RULES[tx.type ?? ""], `X12 transaction set ${tx.type}`, new Set(tx.segments.map((s) => s.tag)), issues);
        }
      }
      if (parsed.header !== null) issues.push(...checkX12Content(parsed));
      return summarize("X12", [...types], issues, `${count(parsed.interchangeCount, "interchange")}, ${count(transactions, "transaction set")}, ${count(parsed.segmentCount, "segment")}`, [
        "envelope, counters, control numbers and fixed ISA widths",
        "key mandatory elements, dates, numbers, GTIN/SSCC check digits, currency codes",
        "line count, HL hierarchy, order and invoice totals",
      ], [PARTNER, "segment order, repetitions and code list values (X12 guides are licensed)"]);
    }
    case "cXML": {
      const parsed = parseCxml(raw);
      const issues = [...parsed.issues, ...checkCxmlContent(parsed)];
      return summarize("cXML", [parsed.documentType], issues, `document type ${parsed.documentType}`, [
        "well-formed XML, header credentials, payloadID and timestamp",
        "mandatory fields per document type, amounts, currencies, cart and order totals",
      ], ["the buyer's own requirements (contracts, extrinsics, category mapping)", "full DTD validation"]);
    }
    case "unknown": {
      const issues = [
        issue("error", "UNKNOWN_STANDARD", "Could not detect the EDI standard. Expected an X12 interchange (starts with ISA), an EDIFACT interchange (starts with UNA or UNB) or a cXML document (XML with a <cXML> root).", { found: raw.trimStart().slice(0, 20) || "(empty input)" }),
      ];
      return summarize("unknown", [], issues, "standard not detected", [], ["everything: the standard was not recognised"]);
    }
  }
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function summarize(standard: DetectedStandard, messageTypes: string[], all: Issue[], detail: string, checked: string[], notChecked: string[]): ValidationResult {
  // The same fault can be seen by the directory check and by a content check.
  const seen = new Set<string>();
  const issues = all.filter((i) => {
    const key = `${i.code}/${i.position ?? i.segment ?? ""}/${i.found ?? ""}`;
    if (i.position !== undefined && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.length - errors;
  const verdict = errors > 0 ? "INVALID" : warnings > 0 ? "VALID WITH WARNINGS" : "VALID";
  const types = messageTypes.length > 0 ? ` [${messageTypes.join(", ")}]` : "";
  const listed = [...issues.filter((i) => i.severity === "error"), ...issues.filter((i) => i.severity === "warning")].slice(0, MAX_ISSUES);
  return {
    standard,
    messageTypes,
    valid: isValid(issues),
    summary: `${verdict} ${standard}${types} — ${detail}; ${count(errors, "error")}, ${count(warnings, "warning")}`,
    issues: listed,
    ...(issues.length > listed.length ? { omittedIssues: issues.length - listed.length } : {}),
    checked,
    notChecked,
  };
}
