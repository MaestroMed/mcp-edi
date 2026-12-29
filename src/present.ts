/**
 * Compact views of parse results. A raw parse repeats every segment three times
 * (interchange, message, raw text), which costs an agent twenty times the size
 * of the message. Here each segment is one short array: [position, tag, ...elements].
 */

import type { EdifactParseResult } from "./edifact.js";
import type { X12ParseResult } from "./x12.js";

export interface Page {
  /** First segment to list, 1-based position in the file. */
  from: number;
  max: number;
}
interface Seg {
  position: number;
  tag: string;
  elements: (string | string[])[];
}

function pageOf(segments: Seg[], page: Page, state: { listed: number; next: number | null }) {
  const rows: (string | number | string[])[][] = [];
  for (const s of segments) {
    if (s.position < page.from) continue;
    if (state.listed >= page.max) {
      state.next ??= s.position;
      break;
    }
    state.listed++;
    rows.push([s.position, s.tag, ...s.elements]);
  }
  return rows;
}

const paging = (state: { next: number | null }, total: number) =>
  state.next === null ? {} : { truncated: `Listed up to segment ${state.next - 1} of ${total}. Call again with fromSegment=${state.next} for the rest.` };

export function presentEdifact(p: EdifactParseResult, page: Page): unknown {
  const state = { listed: 0, next: null as number | null };
  return {
    standard: p.standard,
    valid: p.valid,
    issues: p.issues,
    interchangeCount: p.interchangeCount,
    header: p.header,
    separators: p.separators,
    messages: p.messages.map((m) => ({
      reference: m.referenceNumber,
      type: m.type,
      description: m.typeDescription,
      directory: [m.version, m.release].filter(Boolean).join("."),
      segmentCount: m.segmentCount,
      segments: pageOf(m.segments, page, state),
    })),
    trailer: p.trailer,
    ...paging(state, p.segmentCount),
  };
}

export function presentX12(p: X12ParseResult, page: Page): unknown {
  const state = { listed: 0, next: null as number | null };
  return {
    standard: p.standard,
    valid: p.valid,
    issues: p.issues,
    interchangeCount: p.interchangeCount,
    header: p.header,
    delimiters: p.delimiters,
    functionalGroups: p.functionalGroups.map(({ transactions, ...group }) => ({
      ...group,
      transactions: transactions.map((t) => ({
        type: t.type,
        description: t.typeDescription,
        controlNumber: t.controlNumber,
        segmentCount: t.segmentCount,
        segments: pageOf(t.segments, page, state),
      })),
    })),
    ...paging(state, p.segmentCount),
  };
}
