/**
 * Cross-standard validation: detect the EDI dialect (EDIFACT, X12, cXML),
 * run the matching structural parser, then layer message-type rules on top
 * (mandatory segments for the common document types).
 *
 * Every finding is actionable: severity, code, segment, position,
 * expected vs found.
 */

import { parseCxml } from "./cxml.js";
import { parseEdifact } from "./edifact.js";
import { type Issue, isValid, issue } from "./types.js";
import { parseX12 } from "./x12.js";

export type DetectedStandard = "EDIFACT" | "X12" | "cXML" | "unknown";

export interface ValidationResult {
  standard: DetectedStandard;
  /** Message/transaction/document types found, e.g. ["ORDERS"] or ["850"]. */
  messageTypes: string[];
  valid: boolean;
  issues: Issue[];
  summary: string;
}

// ---------------------------------------------------------------------------
// Standard detection
// ---------------------------------------------------------------------------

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
// Message-type rules
// ---------------------------------------------------------------------------

interface TypeRule {
  required: string[];
  recommended: string[];
}

const EDIFACT_RULES: Record<string, TypeRule> = {
  ORDERS: { required: ["BGM", "DTM"], recommended: ["NAD", "LIN", "UNS"] },
  ORDRSP: { required: ["BGM"], recommended: ["LIN"] },
  DESADV: { required: ["BGM"], recommended: ["CPS", "LIN", "NAD"] },
  INVOIC: { required: ["BGM", "DTM"], recommended: ["NAD", "MOA"] },
};

const X12_RULES: Record<string, TypeRule> = {
  "850": { required: ["BEG"], recommended: ["PO1", "CTT"] },
  "856": { required: ["BSN", "HL"], recommended: ["CTT"] },
  "810": { required: ["BIG"], recommended: ["IT1", "TDS"] },
  "997": { required: ["AK1", "AK9"], recommended: [] },
};

function checkTypeRules(
  rules: Record<string, TypeRule>,
  type: string | null,
  label: string,
  presentTags: Set<string>,
  issues: Issue[],
): void {
  if (type === null) return;
  const rule = rules[type];
  if (rule === undefined) return;
  for (const tag of rule.required) {
    if (!presentTags.has(tag)) {
      issues.push(
        issue("error", "MISSING_MANDATORY_SEGMENT", `${label} ${type} is missing the mandatory ${tag} segment.`, { segment: tag, expected: tag, found: "absent" }),
      );
    }
  }
  for (const tag of rule.recommended) {
    if (!presentTags.has(tag)) {
      issues.push(
        issue("warning", "MISSING_RECOMMENDED_SEGMENT", `${label} ${type} usually carries a ${tag} segment; none found.`, { segment: tag, expected: tag, found: "absent" }),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Validation entry point
// ---------------------------------------------------------------------------

export function validateMessage(raw: string): ValidationResult {
  const standard = detectStandard(raw);

  switch (standard) {
    case "EDIFACT": {
      const parsed = parseEdifact(raw);
      const issues = [...parsed.issues];
      const types: string[] = [];
      for (const message of parsed.messages) {
        if (message.type !== null) types.push(message.type);
        const presentTags = new Set(message.segments.map((s) => s.tag));
        checkTypeRules(EDIFACT_RULES, message.type, "EDIFACT message", presentTags, issues);
      }
      return summarize("EDIFACT", types, issues, `${parsed.messages.length} message(s), ${parsed.segmentCount} segment(s)`);
    }
    case "X12": {
      const parsed = parseX12(raw);
      const issues = [...parsed.issues];
      const types: string[] = [];
      for (const group of parsed.functionalGroups) {
        for (const tx of group.transactions) {
          if (tx.type !== null) types.push(tx.type);
          const presentTags = new Set(tx.segments.map((s) => s.tag));
          checkTypeRules(X12_RULES, tx.type, "X12 transaction set", presentTags, issues);
        }
      }
      const txCount = parsed.functionalGroups.reduce((n, g) => n + g.transactions.length, 0);
      return summarize("X12", types, issues, `${parsed.functionalGroups.length} group(s), ${txCount} transaction set(s), ${parsed.segmentCount} segment(s)`);
    }
    case "cXML": {
      const parsed = parseCxml(raw);
      const issues = [...parsed.issues];
      if (parsed.documentType === "OrderRequest" && parsed.order !== null) {
        if (parsed.order.orderId === null) {
          issues.push(
            issue("error", "MISSING_ORDER_ID", "OrderRequest has no orderID attribute on OrderRequestHeader.", { segment: "OrderRequestHeader", expected: "orderID attribute", found: "absent" }),
          );
        }
        if (parsed.order.items.length === 0) {
          issues.push(
            issue("error", "EMPTY_ORDER", "OrderRequest contains no ItemOut line.", { segment: "ItemOut", expected: "at least one ItemOut", found: "0" }),
          );
        }
        if (parsed.order.total === null) {
          issues.push(
            issue("warning", "MISSING_TOTAL", "OrderRequestHeader has no Total/Money amount.", { segment: "Total", expected: "Money amount" }),
          );
        }
      }
      if (parsed.documentType === "PunchOutSetupRequest" && parsed.punchOutSetup !== null) {
        if (parsed.punchOutSetup.buyerCookie === null) {
          issues.push(
            issue("error", "MISSING_BUYER_COOKIE", "PunchOutSetupRequest has no BuyerCookie: the supplier cannot correlate the returned cart.", { segment: "BuyerCookie", expected: "BuyerCookie", found: "absent" }),
          );
        }
        if (parsed.punchOutSetup.browserFormPostUrl === null) {
          issues.push(
            issue("warning", "MISSING_BROWSER_FORM_POST", "PunchOutSetupRequest has no BrowserFormPost/URL: the punchout session cannot post the cart back.", { segment: "BrowserFormPost", expected: "URL" }),
          );
        }
      }
      return summarize("cXML", [parsed.documentType], issues, `document type ${parsed.documentType}`);
    }
    case "unknown": {
      const issues = [
        issue(
          "error",
          "UNKNOWN_STANDARD",
          "Could not detect the EDI standard. Expected an X12 interchange (starts with ISA), an EDIFACT interchange (starts with UNA or UNB) or a cXML document (XML with a <cXML> root).",
          { found: raw.trimStart().slice(0, 20) || "(empty input)" },
        ),
      ];
      return summarize("unknown", [], issues, "standard not detected");
    }
  }
}

function summarize(
  standard: DetectedStandard,
  messageTypes: string[],
  issues: Issue[],
  detail: string,
): ValidationResult {
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  const verdict = errors === 0 ? "VALID" : "INVALID";
  const types = messageTypes.length > 0 ? ` [${messageTypes.join(", ")}]` : "";
  return {
    standard,
    messageTypes,
    valid: isValid(issues),
    issues,
    summary: `${verdict} ${standard}${types} — ${detail}; ${errors} error(s), ${warnings} warning(s)`,
  };
}
