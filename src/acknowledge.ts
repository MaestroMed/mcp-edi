/**
 * Writes the technical acknowledgement a receiver owes the sender: X12 997 or
 * EDIFACT CONTRL. It reports what the envelope and structure checks found; it
 * says nothing about whether the business content is accepted.
 */

import { checkAgainstDirectory } from "./edifact-structure.js";
import { componentAt, type EdifactMessage, parseEdifact } from "./edifact.js";
import type { Issue } from "./types.js";
import { validateMessage } from "./validate.js";
import { elementAt, parseX12, type X12Segment, type X12Transaction } from "./x12.js";

export interface Acknowledgement {
  standard: "X12" | "EDIFACT";
  type: "997" | "CONTRL";
  accepted: boolean;
  text: string;
}

export function acknowledge(raw: string, controlNumber: number, now = new Date()): Acknowledgement {
  const { standard, issues } = validateMessage(raw);
  if (standard === "X12") return write997(raw, issues, controlNumber, now);
  if (standard === "EDIFACT") return writeContrl(raw, controlNumber, now);
  throw new Error("Only X12 and EDIFACT interchanges are acknowledged with a 997 or a CONTRL.");
}

const stamp = (now: Date) => {
  const digits = now.toISOString().replace(/\D/g, "");
  return { long: digits.slice(0, 8), short: digits.slice(2, 8), time: digits.slice(8, 12) };
};

// ---------------------------------------------------------------------------
// X12 997
// ---------------------------------------------------------------------------

/** AK5 codes: X12 element 718. */
const TRANSACTION_ERRORS: Record<string, string> = { TRUNCATED_TRANSACTION: "2", SE_CONTROL_MISMATCH: "3", SE_COUNT_MISMATCH: "4" };
/** Faults inside a segment, reported with AK3 code 8 "segment has data element errors". */
const ELEMENT_ERRORS = new Set(["MISSING_MANDATORY_ELEMENT", "INVALID_DATE", "NOT_NUMERIC", "UNPAIRED_PRODUCT_ID"]);

function write997(raw: string, issues: Issue[], controlNumber: number, now: Date): Acknowledgement {
  const parsed = parseX12(raw);
  const { header, delimiters } = parsed;
  if (header === null || parsed.functionalGroups.length === 0) throw new Error("The interchange has no readable ISA and GS: there is nothing a 997 could acknowledge.");
  if (parsed.interchangeCount > 1) throw new Error("The file holds several interchanges: acknowledge them one at a time.");

  const e = delimiters.element;
  const { long, short, time } = stamp(now);
  const icn = String(controlNumber).padStart(9, "0");
  const lines: string[][] = [];
  const first = parsed.functionalGroups[0];
  const pad = (v: string, n: number) => v.slice(0, n).padEnd(n);
  const usageAndSeparator = [header.usage || "P", delimiters.component];
  // ISA11 is the repetition separator from version 00402, "U" before.
  const isa11 = delimiters.repetition ?? "U";
  lines.push(["ISA", "00", " ".repeat(10), "00", " ".repeat(10), pad(header.receiverQualifier, 2), pad(header.receiverId, 15), pad(header.senderQualifier, 2), pad(header.senderId, 15), short, time, isa11, pad(header.versionNumber, 5), icn, "0", ...usageAndSeparator]);
  lines.push(["GS", "FA", first?.applicationReceiver ?? "", first?.applicationSender ?? "", long, time, String(controlNumber), "X", first?.version ?? "004010"]);

  let accepted = true;
  parsed.functionalGroups.forEach((group, i) => {
    const st = String(i + 1).padStart(4, "0");
    const body: string[][] = [["ST", "997", st], ["AK1", group.functionalId ?? "", group.controlNumber ?? ""]];
    let good = 0;
    for (const tx of group.transactions) {
      const { segmentErrors, codes } = transactionErrors(tx, issues);
      body.push(["AK2", tx.type ?? "", tx.controlNumber ?? ""]);
      for (const { segment, position } of segmentErrors) body.push(["AK3", segment, String(position), "", "8"]);
      if (codes.length === 0) good++;
      body.push(["AK5", codes.length === 0 ? "A" : "R", ...codes.slice(0, 5)]);
    }
    const received = group.transactions.length;
    // AK905: 3 trailer missing, 5 count does not match (X12 element 716).
    const groupCodes = group.declaredTransactionCount === null ? ["3"] : group.declaredTransactionCount !== received ? ["5"] : [];
    const status = groupCodes.length > 0 || good === 0 ? "R" : good < received ? "P" : "A";
    if (status !== "A") accepted = false;
    body.push(["AK9", status, String(group.declaredTransactionCount ?? received), String(received), String(groupCodes.length > 0 ? 0 : good), ...groupCodes]);
    body.push(["SE", String(body.length + 1), st]);
    lines.push(...body);
  });
  lines.push(["GE", String(parsed.functionalGroups.length), String(controlNumber)], ["IEA", "1", icn]);

  const text = lines.map((l) => (l[0] === "ISA" ? l.join(e) : l.join(e).replace(new RegExp(`\\${e}+$`), ""))).join(`${delimiters.segment}\n`) + delimiters.segment;
  return { standard: "X12", type: "997", accepted, text };
}

function transactionErrors(tx: X12Transaction, issues: Issue[]): { segmentErrors: { segment: string; position: number }[]; codes: string[] } {
  const from = (tx.segments[0] as X12Segment).position;
  const last = tx.segments.at(-1) as X12Segment;
  const mine = issues.filter((i) => i.severity === "error" && i.position !== undefined && i.position >= from && i.position <= last.position);
  const codes = new Set<string>();
  if (last.tag !== "SE") codes.add(TRANSACTION_ERRORS["TRUNCATED_TRANSACTION"] as string);
  for (const i of mine) {
    const code = TRANSACTION_ERRORS[i.code];
    if (code !== undefined) codes.add(code);
  }
  const segmentErrors = new Map<number, string>();
  for (const i of mine) if (ELEMENT_ERRORS.has(i.code)) segmentErrors.set((i.position as number) - from + 1, i.segment as string);
  if (elementAt(tx.segments[0] as X12Segment, 0) === null) codes.add("6");
  if (segmentErrors.size > 0) codes.add("5"); // one or more segments in error
  return { segmentErrors: [...segmentErrors].sort((a, b) => a[0] - b[0]).map(([position, segment]) => ({ segment, position })), codes: [...codes] };
}

// ---------------------------------------------------------------------------
// EDIFACT CONTRL (syntax version 3)
// ---------------------------------------------------------------------------

/** Finding → syntax error code (data element 0085). */
const SYNTAX_ERRORS: Record<string, string> = {
  INVALID_VALUE: "12",
  MISSING_MANDATORY_SEGMENT: "13",
  MISSING_MANDATORY_ELEMENT: "13",
  SEGMENT_NOT_IN_MESSAGE: "15",
  SEGMENT_OUT_OF_ORDER: "15",
  TOO_MANY_COMPONENTS: "16",
  TOO_MANY_ELEMENTS: "16",
  TOO_MANY_REPETITIONS: "35",
  NOT_NUMERIC: "37",
  WRONG_LENGTH: "39",
};

function writeContrl(raw: string, controlNumber: number, now: Date): Acknowledgement {
  const parsed = parseEdifact(raw);
  if (parsed.header === null || parsed.header.sender === null || parsed.header.recipient === null) throw new Error("The interchange has no readable UNB: there is nothing a CONTRL could acknowledge.");
  if (parsed.interchangeCount > 1) throw new Error("The file holds several interchanges: acknowledge them one at a time.");
  const unb = parsed.segments.find((s) => s.tag === "UNB");
  const { short, time } = stamp(now);
  const escape = (v: string | null) => (v ?? "").replace(/[?+:']/g, "?$&");
  const party = (index: number) => {
    const parts = [0, 1, 2].map((c) => escape(unb ? componentAt(unb, index, c) : null));
    return parts.join(":").replace(/:+$/, "");
  };
  const sender = party(1);
  const recipient = party(2);
  const reference = escape(parsed.header.controlReference);

  const levelErrors = parsed.issues.filter((i) => i.severity === "error" && ["UNZ_COUNT_MISMATCH", "UNZ_REFERENCE_MISMATCH", "MISSING_UNZ"].includes(i.code));
  const interchangeCode = levelErrors.length === 0 ? null : levelErrors[0]?.code === "UNZ_COUNT_MISMATCH" ? "29" : levelErrors[0]?.code === "MISSING_UNZ" ? "13" : "28";

  const body: string[] = [`UNH+1+CONTRL:D:3:UN`, `UCI+${reference}+${sender}+${recipient}+${interchangeCode === null ? "7" : `4+${interchangeCode}`}`];
  let accepted = interchangeCode === null;
  if (interchangeCode === null) {
    for (const message of parsed.messages) {
      const errors = messageErrors(message, parsed.separators, parsed.header.syntaxVersion);
      const unh = message.segments[0];
      const id = [0, 1, 2, 3, 4].map((c) => escape(unh ? componentAt(unh, 1, c) : null)).join(":").replace(/:+$/, "");
      const own = errors.level === null ? "" : `+${errors.level}`;
      const bad = errors.level !== null || errors.segments.length > 0;
      if (bad) accepted = false;
      body.push(`UCM+${escape(message.referenceNumber)}+${id}+${bad ? "4" : "7"}${own}`);
      for (const [position, code] of errors.segments) body.push(`UCS+${position}+${code}`);
    }
  }
  body.push(`UNT+${body.length + 1}+1`);
  const lines = ["UNA:+.? ", `UNB+UNOC:3+${recipient}+${sender}+${short}:${time}+${controlNumber}`, ...body, `UNZ+1+${controlNumber}`];
  return { standard: "EDIFACT", type: "CONTRL", accepted, text: `${lines.join("'\n")}'` };
}

function messageErrors(message: EdifactMessage, separators: Parameters<typeof checkAgainstDirectory>[1], syntaxVersion: string | null): { level: string | null; segments: [number, string][] } {
  const first = message.segments[0]?.position ?? 1;
  const last = message.segments.at(-1);
  let level: string | null = null;
  if (last?.tag !== "UNT") level = "13";
  else if (message.declaredSegmentCount !== null && message.declaredSegmentCount !== message.segmentCount) level = "29";
  else if (componentAt(last, 1) !== message.referenceNumber) level = "28";
  const segments = new Map<number, string>();
  for (const i of checkAgainstDirectory(message, separators, syntaxVersion).issues) {
    const code = SYNTAX_ERRORS[i.code];
    // UCS counts segments inside the message, UNH being 1.
    if (code !== undefined && i.position !== undefined && !segments.has(i.position - first + 1)) segments.set(i.position - first + 1, code);
  }
  return { level, segments: [...segments].sort((a, b) => a[0] - b[0]) };
}
