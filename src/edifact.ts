/**
 * UN/EDIFACT parser and generator, written by hand — no parsing library.
 *
 * The tokenizer honours the UNA "service string advice": custom component,
 * element and segment separators, decimal notation and the release
 * (escape) character. Envelope integrity is verified end to end:
 * UNT segment counters, UNH/UNT reference pairing, UNZ message count and
 * UNB/UNZ interchange reference pairing.
 */

import { type Issue, isValid, issue } from "./types.js";

// ---------------------------------------------------------------------------
// Separators
// ---------------------------------------------------------------------------

export interface EdifactSeparators {
  /** Separates components inside a composite element. Default ":" */
  component: string;
  /** Separates data elements inside a segment. Default "+" */
  element: string;
  /** Decimal mark declared in UNA. Default "." */
  decimal: string;
  /** Release (escape) character. Default "?" */
  release: string;
  /** Repetition separator (syntax 4). Default "*" — often unused. */
  repetition: string;
  /** Segment terminator. Default "'" */
  segment: string;
}

export const DEFAULT_SEPARATORS: EdifactSeparators = {
  component: ":",
  element: "+",
  decimal: ".",
  release: "?",
  repetition: "*",
  segment: "'",
};

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

/** A data element: simple (string) or composite (array of components). */
export type EdifactElement = string | string[];

export interface EdifactSegment {
  tag: string;
  elements: EdifactElement[];
  /** Raw segment content, release sequences intact, terminator stripped. */
  raw: string;
  /** 1-based position within the interchange (UNB = 1). */
  position: number;
}

export interface EdifactParty {
  id: string;
  qualifier: string | null;
}

export interface EdifactInterchangeHeader {
  syntaxIdentifier: string | null;
  syntaxVersion: string | null;
  sender: EdifactParty | null;
  recipient: EdifactParty | null;
  /** YYMMDD as transmitted. */
  date: string | null;
  /** HHMM as transmitted. */
  time: string | null;
  controlReference: string | null;
}

export interface EdifactMessage {
  /** UNH 0062 message reference number. */
  referenceNumber: string | null;
  /** Message type, e.g. "ORDERS". */
  type: string | null;
  /** Human-readable name when the type is a well-known one. */
  typeDescription: string | null;
  /** e.g. "D" */
  version: string | null;
  /** e.g. "96A" */
  release: string | null;
  /** Controlling agency, e.g. "UN". */
  agency: string | null;
  /** All segments from UNH to UNT inclusive. */
  segments: EdifactSegment[];
  /** Actual segment count (UNH and UNT included). */
  segmentCount: number;
  /** Count declared in UNT, when present and numeric. */
  declaredSegmentCount: number | null;
}

export interface EdifactTrailer {
  /** Message count declared in UNZ. */
  messageCount: number | null;
  controlReference: string | null;
}

export interface EdifactParseResult {
  standard: "EDIFACT";
  unaPresent: boolean;
  separators: EdifactSeparators;
  header: EdifactInterchangeHeader | null;
  messages: EdifactMessage[];
  trailer: EdifactTrailer | null;
  /** All segments of the interchange, in order. */
  segments: EdifactSegment[];
  segmentCount: number;
  issues: Issue[];
  valid: boolean;
}

const MESSAGE_TYPES: Record<string, string> = {
  ORDERS: "Purchase order message",
  ORDRSP: "Purchase order response message",
  ORDCHG: "Purchase order change request message",
  DESADV: "Despatch advice message (ASN)",
  RECADV: "Receiving advice message",
  INVOIC: "Invoice message",
  PRICAT: "Price/sales catalogue message",
  DELFOR: "Delivery schedule message",
  IFTMIN: "Instruction message (transport booking)",
  SLSRPT: "Sales data report message",
  INVRPT: "Inventory report message",
  REMADV: "Remittance advice message",
  APERAK: "Application error and acknowledgement message",
  CONTRL: "Syntax and service report message",
};

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

/**
 * Split `input` on `separator`, honouring the release character:
 * a separator preceded by the release character is data, not structure.
 * Release sequences are preserved (unescaping happens at the leaf level).
 */
function splitPreservingRelease(input: string, separator: string, release: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === release && i + 1 < input.length) {
      current += ch + input[i + 1];
      i++;
    } else if (ch === separator) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

/** Resolve release sequences: "?+" becomes "+", "??" becomes "?". */
function unescapeValue(value: string, release: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === release && i + 1 < value.length) {
      out += value[i + 1];
      i++;
    } else {
      out += ch;
    }
  }
  return out;
}

function parseSegment(raw: string, position: number, sep: EdifactSeparators): EdifactSegment {
  const rawElements = splitPreservingRelease(raw, sep.element, sep.release);
  const tag = rawElements[0] ?? "";
  const elements: EdifactElement[] = rawElements.slice(1).map((el) => {
    const components = splitPreservingRelease(el, sep.component, sep.release).map((c) =>
      unescapeValue(c, sep.release),
    );
    return components.length === 1 ? (components[0] as string) : components;
  });
  return { tag, elements, raw, position };
}

// ---------------------------------------------------------------------------
// Element helpers
// ---------------------------------------------------------------------------

/** First component of element `index` (0-based, tag excluded), or null. */
export function componentAt(
  segment: EdifactSegment,
  elementIndex: number,
  componentIndex = 0,
): string | null {
  const el = segment.elements[elementIndex];
  if (el === undefined) return null;
  if (typeof el === "string") return componentIndex === 0 && el !== "" ? el : null;
  const c = el[componentIndex];
  return c !== undefined && c !== "" ? c : null;
}

function parseCount(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  return Number.parseInt(value, 10);
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export function parseEdifact(raw: string): EdifactParseResult {
  const issues: Issue[] = [];
  let separators = { ...DEFAULT_SEPARATORS };
  let unaPresent = false;

  let body = raw.replace(/^\uFEFF/, "").trimStart();

  if (body.startsWith("UNA")) {
    if (body.length < 9) {
      issues.push(
        issue("error", "UNA_TRUNCATED", "UNA service string advice must be followed by exactly 6 separator characters.", { segment: "UNA" }),
      );
    } else {
      separators = {
        component: body[3] as string,
        element: body[4] as string,
        decimal: body[5] as string,
        release: body[6] as string,
        repetition: body[7] as string,
        segment: body[8] as string,
      };
      unaPresent = true;
      body = body.slice(9);
    }
  }

  const afterUna = body.trimStart();
  if (!afterUna.startsWith("UNB") && !afterUna.startsWith("UNH")) {
    issues.push(
      issue("error", "NOT_EDIFACT", "Input does not look like EDIFACT: expected the interchange to start with UNA, UNB or UNH.", {
        found: afterUna.slice(0, 12) || "(empty input)",
      }),
    );
    return finalize(unaPresent, separators, null, [], null, [], issues);
  }

  // Split into segments, tolerating newlines used as visual formatting.
  const rawSegments = splitPreservingRelease(body, separators.segment, separators.release)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const segments: EdifactSegment[] = rawSegments.map((s, i) => parseSegment(s, i + 1, separators));

  // ---- Envelope walk ----
  let header: EdifactInterchangeHeader | null = null;
  let trailer: EdifactTrailer | null = null;
  const messages: EdifactMessage[] = [];
  let open: { unh: EdifactSegment; segments: EdifactSegment[] } | null = null;

  for (const seg of segments) {
    switch (seg.tag) {
      case "UNB": {
        header = {
          syntaxIdentifier: componentAt(seg, 0, 0),
          syntaxVersion: componentAt(seg, 0, 1),
          sender: partyFrom(seg, 1),
          recipient: partyFrom(seg, 2),
          date: componentAt(seg, 3, 0),
          time: componentAt(seg, 3, 1),
          controlReference: componentAt(seg, 4),
        };
        break;
      }
      case "UNH": {
        if (open !== null) {
          issues.push(
            issue("error", "UNTERMINATED_MESSAGE", `UNH found at position ${seg.position} while message "${componentAt(open.unh, 0) ?? "?"}" is still open. Missing UNT?`, { segment: "UNH", position: seg.position, expected: "UNT" }),
          );
          messages.push(closeMessage(open.unh, open.segments, null, issues));
        }
        open = { unh: seg, segments: [seg] };
        break;
      }
      case "UNT": {
        if (open === null) {
          issues.push(
            issue("error", "ORPHAN_UNT", `UNT at position ${seg.position} without a matching UNH.`, { segment: "UNT", position: seg.position, expected: "UNH before UNT" }),
          );
          break;
        }
        open.segments.push(seg);
        messages.push(closeMessage(open.unh, open.segments, seg, issues));
        open = null;
        break;
      }
      case "UNZ": {
        trailer = {
          messageCount: parseCount(componentAt(seg, 0)),
          controlReference: componentAt(seg, 1),
        };
        break;
      }
      default: {
        if (open !== null) {
          open.segments.push(seg);
        } else if (seg.tag !== "UNG" && seg.tag !== "UNE") {
          issues.push(
            issue("warning", "SEGMENT_OUTSIDE_MESSAGE", `Segment ${seg.tag} at position ${seg.position} sits outside any UNH/UNT message envelope.`, { segment: seg.tag, position: seg.position }),
          );
        }
      }
    }
  }

  if (open !== null) {
    const openRef = componentAt(open.unh, 0) ?? "?";
    issues.push(
      issue("error", "TRUNCATED_MESSAGE", `Interchange ends while message "${openRef}" is still open: UNT trailer is missing. The transmission is likely truncated.`, { segment: "UNT", expected: "UNT", found: "end of input" }),
    );
    messages.push(closeMessage(open.unh, open.segments, null, issues));
  }

  // ---- Interchange-level controls ----
  if (header === null) {
    issues.push(
      issue("warning", "MISSING_UNB", "No UNB interchange header found. Standalone messages parse, but a full interchange requires UNB...UNZ.", { segment: "UNB" }),
    );
  }
  if (trailer === null) {
    issues.push(
      issue("error", "MISSING_UNZ", "No UNZ interchange trailer found: the interchange is not properly closed (possible truncation).", { segment: "UNZ", expected: "UNZ", found: "end of input" }),
    );
  } else {
    if (trailer.messageCount !== null && trailer.messageCount !== messages.length) {
      issues.push(
        issue("error", "UNZ_COUNT_MISMATCH", `UNZ declares ${trailer.messageCount} message(s) but the interchange contains ${messages.length}.`, { segment: "UNZ", expected: String(trailer.messageCount), found: String(messages.length) }),
      );
    }
    if (
      header?.controlReference != null &&
      trailer.controlReference != null &&
      header.controlReference !== trailer.controlReference
    ) {
      issues.push(
        issue("error", "UNZ_REFERENCE_MISMATCH", `UNZ control reference "${trailer.controlReference}" does not match UNB reference "${header.controlReference}".`, { segment: "UNZ", expected: header.controlReference, found: trailer.controlReference }),
      );
    }
  }

  return finalize(unaPresent, separators, header, messages, trailer, segments, issues);
}

function partyFrom(seg: EdifactSegment, elementIndex: number): EdifactParty | null {
  const id = componentAt(seg, elementIndex, 0);
  if (id === null) return null;
  return { id, qualifier: componentAt(seg, elementIndex, 1) };
}

function closeMessage(
  unh: EdifactSegment,
  msgSegments: EdifactSegment[],
  unt: EdifactSegment | null,
  issues: Issue[],
): EdifactMessage {
  const referenceNumber = componentAt(unh, 0);
  const type = componentAt(unh, 1, 0);
  const message: EdifactMessage = {
    referenceNumber,
    type,
    typeDescription: type !== null ? (MESSAGE_TYPES[type] ?? null) : null,
    version: componentAt(unh, 1, 1),
    release: componentAt(unh, 1, 2),
    agency: componentAt(unh, 1, 3),
    segments: msgSegments,
    segmentCount: msgSegments.length,
    declaredSegmentCount: unt !== null ? parseCount(componentAt(unt, 0)) : null,
  };

  if (unt !== null) {
    if (message.declaredSegmentCount !== null && message.declaredSegmentCount !== message.segmentCount) {
      issues.push(
        issue("error", "UNT_COUNT_MISMATCH", `UNT declares ${message.declaredSegmentCount} segment(s) but message "${referenceNumber ?? "?"}" contains ${message.segmentCount} (UNH and UNT included).`, { segment: "UNT", position: unt.position, expected: String(message.declaredSegmentCount), found: String(message.segmentCount) }),
      );
    }
    const untRef = componentAt(unt, 1);
    if (untRef !== null && referenceNumber !== null && untRef !== referenceNumber) {
      issues.push(
        issue("error", "UNT_REFERENCE_MISMATCH", `UNT reference "${untRef}" does not match UNH message reference "${referenceNumber}".`, { segment: "UNT", position: unt.position, expected: referenceNumber, found: untRef }),
      );
    }
  }
  return message;
}

function finalize(
  unaPresent: boolean,
  separators: EdifactSeparators,
  header: EdifactInterchangeHeader | null,
  messages: EdifactMessage[],
  trailer: EdifactTrailer | null,
  segments: EdifactSegment[],
  issues: Issue[],
): EdifactParseResult {
  return {
    standard: "EDIFACT",
    unaPresent,
    separators,
    header,
    messages,
    trailer,
    segments,
    segmentCount: segments.length,
    issues,
    valid: isValid(issues),
  };
}

// ---------------------------------------------------------------------------
// Generator — ORDERS D.96A
// ---------------------------------------------------------------------------

export interface OrdersPartyInput {
  /** Party identification, typically a GLN. */
  id: string;
  /** Code list responsible agency, defaults to "9" (EAN/GLN). */
  agency?: string;
  name?: string;
}

export interface OrdersLineInput {
  /** Item identifier, e.g. an EAN/GTIN or supplier part number. */
  itemNumber: string;
  /** Item number type: "EN" (EAN/GTIN), "SA" (supplier's article number), "BP" (buyer's part number). Default "EN". */
  itemNumberType?: string;
  description?: string;
  quantity: number;
  /** Unit of measure, default "PCE". */
  unit?: string;
  /** Net unit price (PRI+AAA). */
  unitPrice?: number;
}

export interface OrdersInput {
  orderNumber: string;
  /** Order date: "YYYYMMDD" or "YYYY-MM-DD". */
  orderDate: string;
  /** Requested delivery date: "YYYYMMDD" or "YYYY-MM-DD". */
  deliveryDate?: string;
  /** ISO 4217 currency code, e.g. "EUR". */
  currency?: string;
  sender: { id: string; qualifier?: string };
  recipient: { id: string; qualifier?: string };
  buyer?: OrdersPartyInput;
  supplier?: OrdersPartyInput;
  deliveryParty?: OrdersPartyInput;
  items: OrdersLineInput[];
  freeText?: string;
  /** Interchange control reference (UNB/UNZ). Default "1". */
  interchangeRef?: string;
  /** Message reference number (UNH/UNT). Default "1". */
  messageRef?: string;
}

class OrdersInputError extends Error {}

function normalizeDate(value: string, field: string): string {
  const compact = value.replaceAll("-", "");
  if (!/^\d{8}$/.test(compact)) {
    throw new OrdersInputError(`${field} must be "YYYYMMDD" or "YYYY-MM-DD", got "${value}".`);
  }
  return compact;
}

/** Escape separator characters occurring in data with the release character. */
function esc(value: string, sep: EdifactSeparators): string {
  let out = "";
  for (const ch of value) {
    if (
      ch === sep.release ||
      ch === sep.component ||
      ch === sep.element ||
      ch === sep.segment
    ) {
      out += sep.release;
    }
    out += ch;
  }
  return out;
}

function formatNumber(value: number, field: string): string {
  if (!Number.isFinite(value)) {
    throw new OrdersInputError(`${field} must be a finite number, got "${value}".`);
  }
  return String(value);
}

/**
 * Generate a syntactically valid EDIFACT ORDERS D.96A interchange
 * (UNA + UNB...UNZ) from a simple JSON description.
 * The output round-trips through parseEdifact with zero issues.
 */
export function generateOrders(input: OrdersInput): string {
  const sep = DEFAULT_SEPARATORS;
  if (!input.orderNumber) throw new OrdersInputError("orderNumber is required.");
  if (!input.sender?.id) throw new OrdersInputError("sender.id is required.");
  if (!input.recipient?.id) throw new OrdersInputError("recipient.id is required.");
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new OrdersInputError("items must contain at least one line.");
  }

  const orderDate = normalizeDate(input.orderDate, "orderDate");
  const deliveryDate = input.deliveryDate ? normalizeDate(input.deliveryDate, "deliveryDate") : null;
  const icr = input.interchangeRef ?? "1";
  const msgRef = input.messageRef ?? "1";

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const unbDate = `${pad(now.getUTCFullYear() % 100)}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const unbTime = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;

  const e = (v: string) => esc(v, sep);
  const seg = (...elements: string[]) => elements.join(sep.element) + sep.segment;

  const lines: string[] = [];
  // Conventional service string advice: the 5th position (repetition) is
  // transmitted as a space, as in the canonical "UNA:+.? '".
  lines.push(`UNA${sep.component}${sep.element}${sep.decimal}${sep.release} ${sep.segment}`);
  lines.push(
    seg(
      "UNB",
      `UNOA${sep.component}4`,
      input.sender.qualifier ? `${e(input.sender.id)}${sep.component}${e(input.sender.qualifier)}` : e(input.sender.id),
      input.recipient.qualifier ? `${e(input.recipient.id)}${sep.component}${e(input.recipient.qualifier)}` : e(input.recipient.id),
      `${unbDate}${sep.component}${unbTime}`,
      e(icr),
    ),
  );

  const message: string[] = [];
  message.push(seg("UNH", e(msgRef), `ORDERS${sep.component}D${sep.component}96A${sep.component}UN`));
  message.push(seg("BGM", "220", e(input.orderNumber), "9"));
  message.push(seg("DTM", `137${sep.component}${orderDate}${sep.component}102`));
  if (deliveryDate !== null) {
    message.push(seg("DTM", `2${sep.component}${deliveryDate}${sep.component}102`));
  }
  if (input.freeText) {
    message.push(seg("FTX", "AAI", "", "", e(input.freeText)));
  }
  if (input.currency) {
    message.push(seg("CUX", `2${sep.component}${e(input.currency)}${sep.component}9`));
  }

  const party = (qualifier: string, p: OrdersPartyInput) => {
    const agency = p.agency ?? "9";
    const idPart = `${e(p.id)}${sep.component}${sep.component}${e(agency)}`;
    return p.name ? seg("NAD", qualifier, idPart, "", e(p.name)) : seg("NAD", qualifier, idPart);
  };
  if (input.buyer) message.push(party("BY", input.buyer));
  if (input.supplier) message.push(party("SU", input.supplier));
  if (input.deliveryParty) message.push(party("DP", input.deliveryParty));

  input.items.forEach((item, i) => {
    if (!item.itemNumber) throw new OrdersInputError(`items[${i}].itemNumber is required.`);
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new OrdersInputError(`items[${i}].quantity must be a positive number.`);
    }
    const type = item.itemNumberType ?? "EN";
    message.push(seg("LIN", String(i + 1), "", `${e(item.itemNumber)}${sep.component}${e(type)}`));
    if (item.description) {
      message.push(seg("IMD", "F", "", `${sep.component}${sep.component}${sep.component}${e(item.description)}`));
    }
    message.push(seg("QTY", `21${sep.component}${formatNumber(item.quantity, `items[${i}].quantity`)}${sep.component}${e(item.unit ?? "PCE")}`));
    if (item.unitPrice !== undefined) {
      message.push(seg("PRI", `AAA${sep.component}${formatNumber(item.unitPrice, `items[${i}].unitPrice`)}`));
    }
  });

  message.push(seg("UNS", "S"));
  message.push(seg("CNT", `2${sep.component}${input.items.length}`));
  // +1 for the UNT segment itself.
  message.push(seg("UNT", String(message.length + 1), e(msgRef)));

  lines.push(...message);
  lines.push(seg("UNZ", "1", e(icr)));
  return lines.join("\n");
}
