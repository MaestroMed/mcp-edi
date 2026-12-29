#!/usr/bin/env node
/**
 * Build src/data/edifact-messages.json and edifact-segments.json from the
 * official UN/EDIFACT directories (UNECE, public and free of charge):
 *   https://service.unece.org/trade/untdid/<directory>/trmd/<message>_{s,c}.htm
 *   https://service.unece.org/trade/untdid/<directory>/trsd/trsd<segment>.htm
 *
 * Usage: node scripts/build-structures.mjs <folder holding D96A/trmd/*.htm ...>
 *
 * Each message becomes one compact string. "TAG!n" is a mandatory segment that
 * may repeat n times, "TAG?n" a conditional one, "[!n ...]" / "[?n ...]" a
 * segment group. Example: "UNH!1 BGM!1 DTM!35 [?10 RFF!1 DTM?5] UNT!1".
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MESSAGES = [
  "APERAK", "DELFOR", "DELJIT", "DESADV", "IFTMIN", "IFTSTA", "INVOIC", "INVRPT",
  "ORDCHG", "ORDERS", "ORDRSP", "PRICAT", "RECADV", "REMADV", "SLSRPT",
];

const root = process.argv[2];
if (!root) {
  console.error("Usage: node scripts/build-structures.mjs <UNECE folder>");
  process.exit(2);
}

// The older pages draw the group brackets with DOS box characters, the later
// ones with ASCII. Reduce both to: "|" group still open, "+" corner or junction.
const normalize = (line) => line.replace(/\xC4/g, "-").replace(/\xB3/g, "|").replace(/[\xBF\xD9\xC1\xB4\xC2\xC5\xC3\xD8]/g, "+");

function parseTable(file) {
  const text = readFileSync(file, "latin1").replace(/<[^>]*>/g, "");
  const lines = text.split(/\r?\n/).map(normalize);
  let from = -1;
  lines.forEach((l, i) => { if (/^\s*Pos\s+Tag\s+Name/i.test(l)) from = i; });
  if (from < 0) return null;

  const out = [];
  let depth = 0;
  for (const line of lines.slice(from + 1)) {
    const group = /^\d{4,5}[^-]*-+ Segment group (\d+)\s*-*\s*([MC])\s+(\d+)(.*)$/.exec(line);
    if (group) {
      out.push(`[${group[2] === "M" ? "!" : "?"}${group[3]}`);
      depth += 1;
      continue;
    }
    const seg = /^\d{4,5}.{0,4}\s([A-Z]{3})\s.*?\s([MC])\s+(\d+)(.*)$/.exec(line);
    if (!seg) continue;
    out.push(`${seg[1]}${seg[2] === "M" ? "!" : "?"}${seg[3]}`);
    // A bracket that ends on this row closes its group: "5----++" closes two.
    const closes = (/^-*([+|]*)/.exec(seg[4].trim())?.[1].match(/\+/g) ?? []).length;
    for (let i = 0; i < closes; i++) out.push("]");
    depth -= closes;
    if (depth < 0) throw new Error(`${file}: more groups closed than opened at "${line}"`);
    if (seg[1] === "UNT") break;
  }
  if (depth !== 0) throw new Error(`${file}: ${depth} group(s) never closed`);
  return out.join(" ").replaceAll(" ]", "]");
}

/**
 * Segment definitions: https://service.unece.org/trade/untdid/<dir>/trsd/trsd<tag>.htm
 * "3035!an..3 C082?(3039!an..35 1131?an..3)". "*n" marks an element that repeats.
 */
function parseSegment(file, names) {
  const text = readFileSync(file, "latin1").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ");
  const rows = [];
  let row = null;
  for (const line of text.split(/\r?\n/)) {
    if (rows.length > 0 && /^\s*(Segment \S+ is used in|Copyright|NOTES?:)/i.test(line)) break;
    const start = /^(\d{3})?[\s+*#|X-]*(C\d{3}|\d{4})\s+(\S.*)$/.exec(line);
    if (start && (start[1] !== undefined || /^\s/.test(line))) {
      row = { top: start[1] !== undefined, code: start[2], rest: start[3] };
      rows.push(row);
    } else if (row && /^\s+\S/.test(line)) {
      row.rest += ` ${line.trim()}`; // name wrapped on the next line
    } else if (line.trim() === "") {
      row = null;
    }
  }
  const out = [];
  let open = false;
  for (const { top, code, rest } of rows) {
    // The tail after the format is the rest of a name wrapped on the next line.
    const m =
      /^(.*?)\s+([MC])(?:\s+(\d+))?\s+(an|a|n)(\.\.)?(\d+)(?:\s+\D.*)?$/.exec(rest) ??
      /^(.*?)\s+([MC])(?:\s+(\d+))?\s*$/.exec(rest);
    if (!m) throw new Error(`${file}: cannot read "${code} ${rest}"`);
    const composite = code.startsWith("C") && m[4] === undefined;
    if (!composite && m[4] === undefined) throw new Error(`${file}: ${code} has no format`);
    if (top && open) { out.push(")"); open = false; }
    if (!top && !open) throw new Error(`${file}: component ${code} outside a composite`);
    const flag = m[2] === "M" ? "!" : "?";
    const repeat = top && m[3] !== undefined && m[3] !== "1" ? `*${m[3]}` : "";
    if (!names.has(code)) names.set(code, m[1].replace(/\s+/g, " ").toLowerCase());
    if (composite) { out.push(`${code}${flag}${repeat}(`); open = true; }
    else out.push(`${code}${flag}${repeat}${repeat ? ":" : ""}${m[4]}${m[5] ?? ""}${m[6]}`);
  }
  if (open) out.push(")");
  if (out.length === 0) throw new Error(`${file}: no element found`);
  return out.join(" ").replaceAll("( ", "(").replaceAll(" )", ")");
}

const year = (d) => (Number(d.slice(1, 3)) > 80 ? 1900 : 2000) + Number(d.slice(1, 3));
const messagesOut = {};
const segmentsOut = {};
const names = new Map();
// Newest directory first, so an element carries its current name.
const directories = readdirSync(root)
  .filter((d) => /^D\d\d[A-Z]$/.test(d))
  .sort((a, b) => year(b) - year(a) || b.localeCompare(a));
for (const dir of directories) {
  const messages = {};
  const used = new Set();
  for (const type of MESSAGES) {
    const file = ["s", "c"].map((k) => join(root, dir, "trmd", `${type.toLowerCase()}_${k}.htm`)).find(existsSync);
    if (!file) continue;
    const table = parseTable(file);
    if (table === null || !table.startsWith("UNH!1 ") || !table.endsWith("UNT!1")) throw new Error(`${file}: unexpected table`);
    messages[type] = table;
    for (const [tag] of table.matchAll(/[A-Z]{3}(?=[!?])/g)) used.add(tag);
  }
  messagesOut[dir] = messages;
  segmentsOut[dir] = {};
  for (const tag of [...used].sort()) {
    if (tag.startsWith("UN")) continue; // service segments belong to ISO 9735
    const file = join(root, dir, "trsd", `trsd${tag.toLowerCase()}.htm`);
    if (existsSync(file)) segmentsOut[dir][tag] = parseSegment(file, names);
  }
}

const write = (name, value) => writeFileSync(new URL(`../src/data/${name}`, import.meta.url), `${JSON.stringify(value, null, 1)}\n`);
write("edifact-messages.json", messagesOut);
write("edifact-segments.json", { names: Object.fromEntries([...names].sort()), directories: segmentsOut });
for (const d of directories) console.log(d, Object.keys(messagesOut[d]).length, "messages", Object.keys(segmentsOut[d]).length, "segments");
