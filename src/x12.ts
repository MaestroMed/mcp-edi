/**
 * ANSI ASC X12 parser, written by hand — no parsing library.
 *
 * Delimiters are never assumed: the element separator is read from the
 * 4th character of ISA, the component separator from ISA16, and the
 * segment terminator from the character that follows ISA16. Envelope
 * integrity is verified at all three levels: SE segment counts and
 * ST/SE control number pairing, GE transaction counts and GS/GE pairing,
 * IEA group counts and ISA/IEA pairing.
 */

import { type Issue, isValid, issue } from "./types.js";

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

export interface X12Delimiters {
  element: string;
  component: string;
  /** Repetition separator (ISA11, version 00402+). Null when not in use. */
  repetition: string | null;
  segment: string;
}

/** A data element: simple (string) or composite (array of components). */
export type X12Element = string | string[];

export interface X12Segment {
  tag: string;
  elements: X12Element[];
  raw: string;
  /** 1-based position within the interchange (ISA = 1). */
  position: number;
}

export interface X12InterchangeHeader {
  authorizationQualifier: string;
  securityQualifier: string;
  senderQualifier: string;
  /** ISA06, trailing pad spaces removed. */
  senderId: string;
  receiverQualifier: string;
  /** ISA08, trailing pad spaces removed. */
  receiverId: string;
  /** YYMMDD */
  date: string;
  /** HHMM */
  time: string;
  /** ISA12, e.g. "00401". */
  versionNumber: string;
  controlNumber: string;
  acknowledgmentRequested: string;
  /** "P" production, "T" test, "I" information. */
  usage: string;
}

export interface X12Transaction {
  /** ST01, e.g. "850". */
  type: string | null;
  typeDescription: string | null;
  /** ST02 control number. */
  controlNumber: string | null;
  /** All segments from ST to SE inclusive. */
  segments: X12Segment[];
  segmentCount: number;
  /** SE01 declared count, when present and numeric. */
  declaredSegmentCount: number | null;
}

export interface X12FunctionalGroup {
  /** GS01 functional identifier code, e.g. "PO". */
  functionalId: string | null;
  functionalIdDescription: string | null;
  applicationSender: string | null;
  applicationReceiver: string | null;
  date: string | null;
  time: string | null;
  controlNumber: string | null;
  agency: string | null;
  /** GS08 version/release, e.g. "004010". */
  version: string | null;
  transactions: X12Transaction[];
  /** GE01 declared transaction count, when present and numeric. */
  declaredTransactionCount: number | null;
}

export interface X12ParseResult {
  standard: "X12";
  /** A file may hold several interchanges; delimiters and header describe the first. */
  interchangeCount: number;
  delimiters: X12Delimiters;
  header: X12InterchangeHeader | null;
  functionalGroups: X12FunctionalGroup[];
  /** IEA01 declared group count, when present and numeric. */
  declaredGroupCount: number | null;
  segments: X12Segment[];
  segmentCount: number;
  issues: Issue[];
  valid: boolean;
}

const TRANSACTION_TYPES: Record<string, string> = {
  "810": "Invoice",
  "820": "Payment Order / Remittance Advice",
  "824": "Application Advice",
  "830": "Planning Schedule with Release Capability",
  "846": "Inventory Inquiry/Advice",
  "850": "Purchase Order",
  "855": "Purchase Order Acknowledgment",
  "856": "Ship Notice/Manifest (ASN)",
  "860": "Purchase Order Change Request",
  "861": "Receiving Advice/Acceptance Certificate",
  "864": "Text Message",
  "940": "Warehouse Shipping Order",
  "945": "Warehouse Shipping Advice",
  "997": "Functional Acknowledgment",
};

const FUNCTIONAL_IDS: Record<string, string> = {
  PO: "Purchase Order (850)",
  PR: "Purchase Order Acknowledgment (855)",
  PC: "Purchase Order Change (860)",
  SH: "Ship Notice/Manifest (856)",
  IN: "Invoice (810)",
  FA: "Functional Acknowledgment (997)",
  RA: "Payment Order/Remittance Advice (820)",
  PS: "Planning Schedule (830)",
  IB: "Inventory Inquiry/Advice (846)",
  OW: "Warehouse Shipping Order (940)",
  SW: "Warehouse Shipping Advice (945)",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function elementAt(segment: X12Segment, index: number): string | null {
  const el = segment.elements[index];
  if (el === undefined) return null;
  const value = typeof el === "string" ? el : (el[0] ?? "");
  return value === "" ? null : value;
}

function parseCount(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  return Number.parseInt(value, 10);
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export function parseX12(raw: string): X12ParseResult {
  const parts: X12ParseResult[] = [];
  let rest = raw.replace(/^\uFEFF/, "").trimStart();
  let offset = 0;
  do {
    const { result, remainder } = parseInterchange(rest, offset);
    parts.push(result);
    offset += result.segmentCount;
    rest = remainder;
  } while (rest !== "");
  const first = parts[0] as X12ParseResult;
  if (parts.length === 1) return first;

  const issues = parts.flatMap((p) => p.issues);
  const segments = parts.flatMap((p) => p.segments);
  return {
    ...first,
    interchangeCount: parts.length,
    functionalGroups: parts.flatMap((p) => p.functionalGroups),
    segments,
    segmentCount: segments.length,
    issues,
    valid: isValid(issues),
  };
}

/** Parse up to the end of the first interchange; `remainder` starts at the next one. */
function parseInterchange(input: string, offset: number): { result: X12ParseResult; remainder: string } {
  const issues: Issue[] = [];

  const emptyResult = (delims: X12Delimiters): X12ParseResult => ({
    standard: "X12",
    interchangeCount: 1,
    delimiters: delims,
    header: null,
    functionalGroups: [],
    declaredGroupCount: null,
    segments: [],
    segmentCount: 0,
    issues,
    valid: isValid(issues),
  });
  const empty = (delims: X12Delimiters) => ({ result: emptyResult(delims), remainder: "" });

  if (!input.startsWith("ISA")) {
    issues.push(
      issue("error", "NOT_X12", "Input does not look like X12: an interchange must start with an ISA segment.", {
        found: input.slice(0, 12) || "(empty input)",
      }),
    );
    return empty({ element: "*", component: ">", repetition: null, segment: "~" });
  }

  // --- Deduce delimiters from the ISA segment itself ---
  const elementSep = input[3];
  if (elementSep === undefined || /[A-Za-z0-9]/.test(elementSep)) {
    issues.push(
      issue("error", "BAD_ISA", "Cannot read the element separator: character 4 of ISA must be a delimiter, not alphanumeric data.", { segment: "ISA", position: 1, found: elementSep ?? "(end of input)" }),
    );
    return empty({ element: "*", component: ">", repetition: null, segment: "~" });
  }

  // Locate the 16th element separator after "ISA": ISA16 is the single
  // character that follows it, and the segment terminator comes right after.
  let sepCount = 0;
  let idx16 = -1;
  for (let i = 3; i < input.length; i++) {
    if (input[i] === elementSep) {
      sepCount++;
      if (sepCount === 16) {
        idx16 = i;
        break;
      }
    }
  }
  if (idx16 === -1 || idx16 + 2 >= input.length) {
    issues.push(
      issue("error", "BAD_ISA", `ISA must contain 16 elements; found ${sepCount}. The interchange header is malformed or truncated.`, { segment: "ISA", position: 1, expected: "16 elements", found: `${sepCount} element separator(s)` }),
    );
    return empty({ element: elementSep, component: ">", repetition: null, segment: "~" });
  }

  const componentSep = input[idx16 + 1] as string;
  const segmentTerminator = input[idx16 + 2] as string;

  const isaFields = input.slice(4, idx16).split(elementSep);
  const isa11 = isaFields[10] ?? "";
  const versionNumber = isaFields[11] ?? "";
  const repetition =
    isa11.length === 1 && !/[A-Za-z0-9 ]/.test(isa11) && versionNumber >= "00402" ? isa11 : null;

  const delimiters: X12Delimiters = {
    element: elementSep,
    component: componentSep,
    repetition,
    segment: segmentTerminator,
  };

  // --- Split into segments ---
  const rawSegments: string[] = [];
  let remainder = "";
  let consumed = 0;
  for (const piece of input.split(segmentTerminator)) {
    const text = piece.trim();
    if (rawSegments.length > 0 && text.startsWith("ISA")) {
      remainder = input.slice(consumed).trimStart();
      break;
    }
    if (text.length > 0) rawSegments.push(text);
    consumed += piece.length + 1;
  }

  const segments: X12Segment[] = rawSegments.map((rawSeg, i) => {
    const parts = rawSeg.split(elementSep);
    const tag = parts[0] ?? "";
    const elements: X12Element[] = parts.slice(1).map((el) => {
      if (componentSep !== elementSep && el.includes(componentSep)) {
        return el.split(componentSep);
      }
      return el;
    });
    return { tag, elements, raw: rawSeg, position: offset + i + 1 };
  });

  // --- ISA header (fixed structure, 16 elements) ---
  // isaFields holds ISA01..ISA15; ISA16 is the component separator read above.
  let header: X12InterchangeHeader | null = null;
  if (isaFields.length >= 15) {
    header = {
      authorizationQualifier: (isaFields[0] ?? "").trim(),
      securityQualifier: (isaFields[2] ?? "").trim(),
      senderQualifier: (isaFields[4] ?? "").trim(),
      senderId: (isaFields[5] ?? "").trimEnd(),
      receiverQualifier: (isaFields[6] ?? "").trim(),
      receiverId: (isaFields[7] ?? "").trimEnd(),
      date: (isaFields[8] ?? "").trim(),
      time: (isaFields[9] ?? "").trim(),
      versionNumber: versionNumber.trim(),
      controlNumber: (isaFields[12] ?? "").trim(),
      acknowledgmentRequested: (isaFields[13] ?? "").trim(),
      usage: (isaFields[14] ?? "").trim(),
    };
  } else {
    issues.push(
      issue("error", "BAD_ISA", `ISA must contain 16 elements; found ${isaFields.length}.`, { segment: "ISA", position: 1, expected: "16", found: String(isaFields.length) }),
    );
  }

  // --- Envelope walk: GS/GE and ST/SE pairing, IEA closure ---
  const functionalGroups: X12FunctionalGroup[] = [];
  let declaredGroupCount: number | null = null;
  let ieaSeen = false;
  let openGroup: X12FunctionalGroup | null = null;
  let openTx: { st: X12Segment; segments: X12Segment[] } | null = null;

  const closeTransaction = (se: X12Segment | null): X12Transaction | null => {
    if (openTx === null) return null;
    const st = openTx.st;
    const txSegments = openTx.segments;
    if (se !== null) txSegments.push(se);
    const type = elementAt(st, 0);
    const controlNumber = elementAt(st, 1);
    const declared = se !== null ? parseCount(elementAt(se, 0)) : null;
    const tx: X12Transaction = {
      type,
      typeDescription: type !== null ? (TRANSACTION_TYPES[type] ?? null) : null,
      controlNumber,
      segments: txSegments,
      segmentCount: txSegments.length,
      declaredSegmentCount: declared,
    };
    if (se !== null) {
      if (declared !== null && declared !== tx.segmentCount) {
        issues.push(
          issue("error", "SE_COUNT_MISMATCH", `SE declares ${declared} segment(s) but transaction ${controlNumber ?? "?"} contains ${tx.segmentCount} (ST and SE included).`, { segment: "SE", position: se.position, expected: String(declared), found: String(tx.segmentCount) }),
        );
      }
      const seRef = elementAt(se, 1);
      if (seRef !== null && controlNumber !== null && seRef !== controlNumber) {
        issues.push(
          issue("error", "SE_CONTROL_MISMATCH", `SE control number "${seRef}" does not match ST control number "${controlNumber}".`, { segment: "SE", position: se.position, expected: controlNumber, found: seRef }),
        );
      }
    } else {
      issues.push(
        issue("error", "TRUNCATED_TRANSACTION", `Transaction set ${controlNumber ?? "?"} (${type ?? "?"}) is never closed: SE trailer is missing.`, { segment: "SE", expected: "SE", found: "end of transaction scope" }),
      );
    }
    openTx = null;
    return tx;
  };

  const closeGroup = (ge: X12Segment | null): void => {
    if (openGroup === null) return;
    const leftover = closeTransaction(null);
    if (leftover !== null) openGroup.transactions.push(leftover);
    if (ge !== null) {
      const declared = parseCount(elementAt(ge, 0));
      openGroup.declaredTransactionCount = declared;
      if (declared !== null && declared !== openGroup.transactions.length) {
        issues.push(
          issue("error", "GE_COUNT_MISMATCH", `GE declares ${declared} transaction set(s) but group ${openGroup.controlNumber ?? "?"} contains ${openGroup.transactions.length}.`, { segment: "GE", position: ge.position, expected: String(declared), found: String(openGroup.transactions.length) }),
        );
      }
      const geRef = elementAt(ge, 1);
      if (geRef !== null && openGroup.controlNumber !== null && geRef !== openGroup.controlNumber) {
        issues.push(
          issue("error", "GE_CONTROL_MISMATCH", `GE control number "${geRef}" does not match GS control number "${openGroup.controlNumber}".`, { segment: "GE", position: ge.position, expected: openGroup.controlNumber, found: geRef }),
        );
      }
    } else {
      issues.push(
        issue("error", "TRUNCATED_GROUP", `Functional group ${openGroup.controlNumber ?? "?"} is never closed: GE trailer is missing.`, { segment: "GE", expected: "GE", found: "end of group scope" }),
      );
    }
    functionalGroups.push(openGroup);
    openGroup = null;
  };

  for (const seg of segments) {
    switch (seg.tag) {
      case "ISA":
        break;
      case "GS": {
        if (openGroup !== null) closeGroup(null);
        const functionalId = elementAt(seg, 0);
        openGroup = {
          functionalId,
          functionalIdDescription: functionalId !== null ? (FUNCTIONAL_IDS[functionalId] ?? null) : null,
          applicationSender: elementAt(seg, 1),
          applicationReceiver: elementAt(seg, 2),
          date: elementAt(seg, 3),
          time: elementAt(seg, 4),
          controlNumber: elementAt(seg, 5),
          agency: elementAt(seg, 6),
          version: elementAt(seg, 7),
          transactions: [],
          declaredTransactionCount: null,
        };
        break;
      }
      case "ST": {
        if (openTx !== null) {
          const leftover = closeTransaction(null);
          if (leftover !== null && openGroup !== null) openGroup.transactions.push(leftover);
        }
        if (openGroup === null) {
          issues.push(
            issue("warning", "ST_OUTSIDE_GROUP", `ST at position ${seg.position} appears outside any GS/GE functional group.`, { segment: "ST", position: seg.position }),
          );
          openGroup = {
            functionalId: null,
            functionalIdDescription: null,
            applicationSender: null,
            applicationReceiver: null,
            date: null,
            time: null,
            controlNumber: null,
            agency: null,
            version: null,
            transactions: [],
            declaredTransactionCount: null,
          };
        }
        openTx = { st: seg, segments: [seg] };
        break;
      }
      case "SE": {
        if (openTx === null) {
          issues.push(
            issue("error", "ORPHAN_SE", `SE at position ${seg.position} without a matching ST.`, { segment: "SE", position: seg.position, expected: "ST before SE" }),
          );
          break;
        }
        const tx = closeTransaction(seg);
        if (tx !== null && openGroup !== null) openGroup.transactions.push(tx);
        break;
      }
      case "GE": {
        if (openGroup === null) {
          issues.push(
            issue("error", "ORPHAN_GE", `GE at position ${seg.position} without a matching GS.`, { segment: "GE", position: seg.position, expected: "GS before GE" }),
          );
          break;
        }
        closeGroup(seg);
        break;
      }
      case "IEA": {
        ieaSeen = true;
        closeGroup(null);
        declaredGroupCount = parseCount(elementAt(seg, 0));
        if (declaredGroupCount !== null && declaredGroupCount !== functionalGroups.length) {
          issues.push(
            issue("error", "IEA_COUNT_MISMATCH", `IEA declares ${declaredGroupCount} functional group(s) but the interchange contains ${functionalGroups.length}.`, { segment: "IEA", position: seg.position, expected: String(declaredGroupCount), found: String(functionalGroups.length) }),
          );
        }
        const ieaRef = elementAt(seg, 1);
        if (ieaRef !== null && header !== null && ieaRef !== header.controlNumber) {
          issues.push(
            issue("error", "IEA_CONTROL_MISMATCH", `IEA control number "${ieaRef}" does not match ISA control number "${header.controlNumber}".`, { segment: "IEA", position: seg.position, expected: header.controlNumber, found: ieaRef }),
          );
        }
        break;
      }
      default: {
        if (openTx !== null) {
          openTx.segments.push(seg);
        } else if (openGroup !== null) {
          issues.push(
            issue("warning", "SEGMENT_OUTSIDE_TRANSACTION", `Segment ${seg.tag} at position ${seg.position} sits inside a functional group but outside any ST/SE transaction set.`, { segment: seg.tag, position: seg.position }),
          );
        } else {
          issues.push(
            issue("warning", "SEGMENT_OUTSIDE_ENVELOPE", `Segment ${seg.tag} at position ${seg.position} sits outside the interchange envelope.`, { segment: seg.tag, position: seg.position }),
          );
        }
      }
    }
  }

  // Close anything still dangling, then check the interchange trailer.
  if (openTx !== null || openGroup !== null) closeGroup(null);
  if (!ieaSeen) {
    issues.push(
      issue("error", "MISSING_IEA", "No IEA interchange trailer found: the interchange is not properly closed (possible truncation).", { segment: "IEA", expected: "IEA", found: "end of input" }),
    );
  }

  const result: X12ParseResult = {
    standard: "X12",
    interchangeCount: 1,
    delimiters,
    header,
    functionalGroups,
    declaredGroupCount,
    segments,
    segmentCount: segments.length,
    issues,
    valid: isValid(issues),
  };
  return { result, remainder };
}
