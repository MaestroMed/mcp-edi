/**
 * Checks an EDIFACT message against the official UN/EDIFACT directory it
 * declares in UNH: segment order, mandatory segments, repetitions, and for each
 * segment the mandatory elements, types and maximum lengths.
 *
 * The tables in ./data are generated from the UNECE pages by
 * scripts/build-structures.mjs.
 */

import messageTables from "./data/edifact-messages.json" with { type: "json" };
import segmentTables from "./data/edifact-segments.json" with { type: "json" };
import type { EdifactMessage, EdifactSegment, EdifactSeparators } from "./edifact.js";
import { type Issue, issue } from "./types.js";

const MESSAGES = messageTables as Record<string, Record<string, string>>;
const SEGMENTS = segmentTables.directories as Record<string, Record<string, string>>;
const NAMES = segmentTables.names as Record<string, string>;

export const DIRECTORIES = Object.keys(MESSAGES);
export const STRUCTURED_TYPES = Object.keys(MESSAGES["D96A"] ?? {});

// ---------------------------------------------------------------------------
// Message structure
// ---------------------------------------------------------------------------

interface SegmentNode {
  tag: string;
  mandatory: boolean;
  max: number;
  children?: undefined;
}
interface GroupNode {
  /** Tag of the first segment, which opens each repetition of the group. */
  tag: string;
  mandatory: boolean;
  max: number;
  children: Node[];
}
type Node = SegmentNode | GroupNode;

const treeCache = new Map<string, GroupNode>();

function loadTree(directory: string, type: string): GroupNode | null {
  const source = MESSAGES[directory]?.[type];
  if (source === undefined) return null;
  const key = `${directory}/${type}`;
  const cached = treeCache.get(key);
  if (cached) return cached;

  const root: GroupNode = { tag: type, mandatory: true, max: 1, children: [] };
  const stack = [root];
  for (const token of source.replaceAll("]", " ]").split(" ")) {
    const top = stack.at(-1) as GroupNode;
    if (token === "]") {
      top.tag = (top.children[0] as Node).tag;
      stack.pop();
    } else if (token.startsWith("[")) {
      const group: GroupNode = { tag: "", mandatory: token[1] === "!", max: Number(token.slice(2)), children: [] };
      top.children.push(group);
      stack.push(group);
    } else {
      top.children.push({ tag: token.slice(0, 3), mandatory: token[3] === "!", max: Number(token.slice(4)) });
    }
  }
  treeCache.set(key, root);
  return root;
}

interface Frame {
  node: GroupNode;
  /** Index of the child matched last. */
  at: number;
  /** Occurrences of each child so far. */
  counts: number[];
}
const openFrame = (node: GroupNode): Frame => ({ node, at: 0, counts: node.children.map(() => 0) });

/**
 * Walks the message through its segment table. A segment found out of place is
 * reported once and the walk resumes from it, so one mistake gives one finding.
 */
function checkOrder(message: EdifactMessage, tree: GroupNode, known: Set<string>, label: string): Issue[] {
  const issues: Issue[] = [];
  const stack: Frame[] = [openFrame(tree)];
  let previous = "";

  const missing = (frame: Frame, position: number) => {
    frame.node.children.forEach((node, i) => {
      if (!node.mandatory || (frame.counts[i] as number) > 0) return;
      const where = frame.node === tree ? `${message.type}` : `the ${frame.node.tag} group of ${message.type}`;
      issues.push(
        issue("error", "MISSING_MANDATORY_SEGMENT", `${label} requires a ${node.tag} segment in ${where}; it is absent.`, { segment: node.tag, position, expected: node.tag, found: "absent" }),
      );
    });
  };

  const take = (depth: number, index: number, position: number) => {
    while (stack.length - 1 > depth) missing(stack.pop() as Frame, position);
    const frame = stack[depth] as Frame;
    frame.at = index;
    frame.counts[index] = (frame.counts[index] as number) + 1;
    const node = frame.node.children[index] as Node;
    if (node.children) {
      const inner = openFrame(node);
      inner.counts[0] = 1;
      stack.push(inner);
    }
  };

  /** Deepest open level first; `mode` widens the search step by step. */
  const find = (tag: string, mode: "forward" | "over-limit" | "anywhere"): [number, number] | null => {
    for (let depth = stack.length - 1; depth >= 0; depth--) {
      const frame = stack[depth] as Frame;
      for (let i = mode === "anywhere" ? 0 : frame.at; i < frame.node.children.length; i++) {
        const node = frame.node.children[i] as Node;
        if (node.tag !== tag) continue;
        if (mode === "forward" && (frame.counts[i] as number) >= node.max) continue;
        return [depth, i];
      }
    }
    return null;
  };

  /**
   * Path to a tag inside a group that was never opened: LIN when its CPS is
   * absent, QTY when its INV is. Nearest open level first, shortest path first.
   */
  const findInsideUnopened = (tag: string): { depth: number; path: number[]; openers: string[] } | null => {
    for (let depth = stack.length - 1; depth >= 0; depth--) {
      const frame = stack[depth] as Frame;
      let level = frame.node.children.map((node, i) => ({ node, path: [i], openers: [] as string[] })).slice(frame.at);
      while (level.length > 0) {
        const hit = level.find((entry) => entry.openers.length > 0 && entry.node.tag === tag);
        if (hit) return { depth, path: hit.path, openers: hit.openers };
        level = level.flatMap(({ node, path, openers }) =>
          (node.children ?? []).slice(1).map((child, i) => ({ node: child, path: [...path, i + 1], openers: [...openers, node.tag] })),
        );
      }
    }
    return null;
  };

  for (const segment of message.segments) {
    const { tag, position } = segment;
    if (!known.has(tag)) {
      issues.push(
        issue("error", "SEGMENT_NOT_IN_MESSAGE", `${tag} is not part of ${label}.`, { segment: tag, position }),
      );
      continue;
    }
    const forward = find(tag, "forward");
    if (forward) {
      take(...forward, position);
    } else {
      const over = find(tag, "over-limit");
      if (over) {
        const node = (stack[over[0]] as Frame).node.children[over[1]] as Node;
        issues.push(
          issue("error", "TOO_MANY_REPETITIONS", `${tag} may occur at most ${node.max} time(s) here in ${label}.`, { segment: tag, position, expected: `at most ${node.max}`, found: String(((stack[over[0]] as Frame).counts[over[1]] as number) + 1) }),
        );
        take(...over, position);
      } else {
        const back = find(tag, "anywhere");
        const inside = back ? null : findInsideUnopened(tag);
        if (inside) {
          const openers = inside.openers.join(" and ");
          issues.push(
            issue("error", "MISSING_MANDATORY_SEGMENT", `${tag} needs a ${openers} segment before it here: ${label} only allows it inside the ${inside.openers.at(-1)} group.`, { segment: inside.openers.at(-1) as string, position, expected: openers, found: `${tag} after ${previous}` }),
          );
          inside.path.forEach((index, i) => take(inside.depth + i, index, position));
        } else {
          issues.push(
            issue("error", "SEGMENT_OUT_OF_ORDER", `${tag} is misplaced: ${label} does not allow it after ${previous}.`, { segment: tag, position, found: `${tag} after ${previous}` }),
          );
          if (back) take(...back, position);
        }
      }
    }
    previous = tag;
  }
  const last = message.segments.at(-1)?.position ?? 0;
  // A message cut before UNT is reported as truncated by the parser.
  if (message.segments.at(-1)?.tag === "UNT") while (stack.length > 0) missing(stack.pop() as Frame, last);
  return issues;
}

// ---------------------------------------------------------------------------
// Elements inside a segment
// ---------------------------------------------------------------------------

interface Format {
  code: string;
  mandatory: boolean;
  type: "a" | "n" | "an";
  max: number;
  exact: boolean;
}
interface ElementDef {
  code: string;
  mandatory: boolean;
  /** Elements that repeat shift the ones after them; checks stop there. */
  repeats: boolean;
  parts: Format[];
  composite: boolean;
}

const definitionCache = new Map<string, ElementDef[]>();

function loadDefinition(directory: string, tag: string): ElementDef[] | null {
  const source = SEGMENTS[directory]?.[tag];
  if (source === undefined) return null;
  const key = `${directory}/${tag}`;
  const cached = definitionCache.get(key);
  if (cached) return cached;

  const format = (text: string): Format => {
    const m = /^(\d{4})([!?])(?:\*\d+:)?(an|a|n)(\.\.)?(\d+)$/.exec(text) as RegExpExecArray;
    return { code: m[1] as string, mandatory: m[2] === "!", type: m[3] as Format["type"], exact: m[4] === undefined, max: Number(m[5]) };
  };
  const definition: ElementDef[] = (source.match(/C\d{3}[!?](?:\*\d+)?\([^)]*\)|\S+/g) ?? []).map((token) => {
    const composite = /^(C\d{3})([!?])(\*\d+)?\(([^)]*)\)$/.exec(token);
    if (composite) {
      return { code: composite[1] as string, mandatory: composite[2] === "!", repeats: composite[3] !== undefined, composite: true, parts: (composite[4] as string).split(" ").map(format) };
    }
    const simple = format(token);
    return { code: simple.code, mandatory: simple.mandatory, repeats: token.includes("*"), composite: false, parts: [simple] };
  });
  definitionCache.set(key, definition);
  return definition;
}

const nameOf = (code: string) => (NAMES[code] ? `${code} (${NAMES[code]})` : code);
const show = (value: string) => (value.length > 60 ? `${value.slice(0, 57)}...` : value);

function checkElements(segment: EdifactSegment, definition: ElementDef[], label: string, repetition: string | null): Issue[] {
  const issues: Issue[] = [];
  const at = { segment: segment.tag, position: segment.position };
  const values = segment.elements.map((e) => (typeof e === "string" ? [e] : e));
  const stop = definition.findIndex((d) => d.repeats);

  definition.forEach((def, i) => {
    if (stop !== -1 && i > stop) return;
    const value = values[i] ?? [];
    const used = value.some((v) => v !== "");
    if (!used) {
      if (def.mandatory) {
        issues.push(issue("error", "MISSING_MANDATORY_ELEMENT", `${segment.tag} lacks its mandatory element ${nameOf(def.code)}, element ${i + 1} (${label}).`, { ...at, expected: nameOf(def.code), found: "empty" }));
      }
      return;
    }
    if (repetition !== null && value.some((v) => v.includes(repetition))) return;
    if (value.length > def.parts.length && value.slice(def.parts.length).some((v) => v !== "")) {
      issues.push(issue("error", "TOO_MANY_COMPONENTS", `${segment.tag} element ${i + 1} (${nameOf(def.code)}) has ${value.length} components; ${label} allows ${def.parts.length}. An unescaped separator in the data is the usual cause.`, { ...at, expected: String(def.parts.length), found: String(value.length) }));
    }
    def.parts.forEach((part, j) => {
      const text = value[j] ?? "";
      if (text === "") {
        if (part.mandatory) issues.push(issue("error", "MISSING_MANDATORY_ELEMENT", `${segment.tag} lacks ${nameOf(part.code)}, mandatory in element ${i + 1} (${label}).`, { ...at, expected: nameOf(part.code), found: "empty" }));
        return;
      }
      const numeric = part.type === "n";
      if (numeric && !/^-?(\d+([.,]\d*)?|[.,]\d+)$/.test(text)) {
        issues.push(issue("error", "NOT_NUMERIC", `${segment.tag} ${nameOf(part.code)} must be a number, found "${show(text)}".`, { ...at, expected: "number", found: show(text) }));
        return;
      }
      // The sign and the decimal mark do not count towards a numeric length.
      const length = numeric ? text.replace(/[-.,]/g, "").length : [...text].length;
      if (length > part.max || (part.exact && length !== part.max)) {
        issues.push(issue("error", "WRONG_LENGTH", `${segment.tag} ${nameOf(part.code)} is ${length} characters long; ${label} allows ${part.exact ? "exactly" : "at most"} ${part.max}.`, { ...at, expected: `${part.exact ? "" : "≤ "}${part.max}`, found: `${length} ("${show(text)}")` }));
      }
    });
  });

  if (stop === -1 && values.slice(definition.length).some((v) => v.some((c) => c !== ""))) {
    issues.push(issue("error", "TOO_MANY_ELEMENTS", `${segment.tag} has ${values.length} elements; ${label} allows ${definition.length}. An unescaped separator in the data is the usual cause.`, { ...at, expected: String(definition.length), found: String(values.length) }));
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** `checked` is null when the declared directory or message type is not bundled. */
export function checkAgainstDirectory(
  message: EdifactMessage,
  separators: EdifactSeparators,
  syntaxVersion: string | null,
): { checked: string | null; issues: Issue[] } {
  const directory = `${message.version ?? ""}${message.release ?? ""}`.toUpperCase();
  const type = message.type ?? "";
  // Another agency (Odette, EDIFICE...) may reuse the same names differently.
  const tree = message.agency === "UN" ? loadTree(directory, type) : null;
  if (tree === null) return { checked: null, issues: [] };

  const label = `UN/EDIFACT ${directory} ${type}`;
  const known = new Set(MESSAGES[directory]?.[type]?.match(/[A-Z]{3}(?=[!?])/g) ?? []);
  const issues = checkOrder(message, tree, known, label);
  const repetition = syntaxVersion === "4" && separators.repetition.trim() !== "" ? separators.repetition : null;
  for (const segment of message.segments) {
    const definition = loadDefinition(directory, segment.tag);
    if (definition) issues.push(...checkElements(segment, definition, directory.replace(/^D/, "D."), repetition));
  }
  return { checked: label, issues: issues.sort((a, b) => (a.position ?? 0) - (b.position ?? 0)) };
}

const YEAR = (directory: string) => (Number(directory.slice(1, 3)) > 80 ? 1900 : 2000) + Number(directory.slice(1, 3));

/** "d.96a", "D96A" and "96A" all name the same directory. Null when it is not bundled. */
export function normalizeDirectory(name: string): string | null {
  const key = name.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^(?!D)/, "D");
  return DIRECTORIES.includes(key) ? key : null;
}

/**
 * Official layout of a segment, one line per element. Without a directory, the
 * oldest one that has the segment is used: D.96A is still the most common.
 */
export function describeSegment(tag: string, directory?: string): { directory: string; lines: string[] } | null {
  const candidates = directory !== undefined ? [directory] : [...DIRECTORIES].sort((a, b) => YEAR(a) - YEAR(b) || a.localeCompare(b));
  const found = candidates.find((d) => SEGMENTS[d]?.[tag] !== undefined);
  if (found === undefined) return null;
  const format = (f: Format) => `${f.type}${f.exact ? "" : ".."}${f.max}`;
  const status = (mandatory: boolean) => (mandatory ? "mandatory" : "optional");
  const lines = (loadDefinition(found, tag) as ElementDef[]).flatMap((def, i) => {
    const repeats = def.repeats ? ", may repeat" : "";
    const first = def.parts[0] as Format;
    if (!def.composite) return [`${i + 1}. ${nameOf(def.code)}: ${status(def.mandatory)}, ${format(first)}${repeats}`];
    return [
      `${i + 1}. ${nameOf(def.code)}: ${status(def.mandatory)} composite${repeats}`,
      ...def.parts.map((part, j) => `   ${i + 1}.${j + 1} ${nameOf(part.code)}: ${status(part.mandatory)}, ${format(part)}`),
    ];
  });
  return { directory: found, lines };
}
