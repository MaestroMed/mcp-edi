#!/usr/bin/env node
/**
 * mcp-edi — MCP server exposing EDI capabilities to AI agents: parse, validate,
 * acknowledge and generate EDIFACT / ANSI X12 / cXML.
 *
 * Transport: stdio (JSON-RPC), the standard for Claude Desktop and
 * Claude Code local servers. All diagnostics go to stderr; stdout is
 * reserved for the protocol. Nothing is sent over the network.
 */

import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { acknowledge } from "./acknowledge.js";
import { parseCxml } from "./cxml.js";
import { checkCxmlContent } from "./cxml-rules.js";
import { explainSegment, suggestTags } from "./dictionary.js";
import { generateOrders, parseEdifact } from "./edifact.js";
import { describeSegment, DIRECTORIES, normalizeDirectory, STRUCTURED_TYPES } from "./edifact-structure.js";
import { parseAllowedDirs, readInput } from "./input.js";
import { presentEdifact, presentX12 } from "./present.js";
import { checkPunchoutSession } from "./punchout.js";
import { isValid } from "./types.js";
import { validateMessage } from "./validate.js";
import { parseX12 } from "./x12.js";

const SERVER_NAME = "mcp-edi";
const SERVER_VERSION = (createRequire(import.meta.url)("../package.json") as { version: string }).version;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

const textResult = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
/** Compact JSON: indentation would double the tokens an agent pays for. */
const jsonResult = (value: unknown): ToolResult => textResult(JSON.stringify(value));

function errorResult(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

const guarded =
  <T>(run: (input: T) => ToolResult) =>
  async (input: T): Promise<ToolResult> => {
    try {
      return run(input);
    } catch (error) {
      return errorResult(error);
    }
  };

/** Every tool only reads its input and returns text. */
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

/** Plain-English entry of the dictionary, then the official EDIFACT layout. */
function explain(rawTag: string, standard?: "EDIFACT" | "X12", directoryName?: string): string {
  const tag = rawTag.trim().toUpperCase();
  const directory = directoryName === undefined ? undefined : normalizeDirectory(directoryName);
  if (directory === null) throw new Error(`Directory "${directoryName}" is not bundled. Available: ${DIRECTORIES.join(", ")}.`);

  const blocks = explainSegment(tag, standard).map((info) =>
    [
      `${info.tag} (${info.standard}) — ${info.name}`,
      "",
      info.purpose,
      "",
      "Key elements:",
      ...info.keyElements.map((e) => `  - ${e.ref}: ${e.name}${e.notes ? ` (${e.notes})` : ""}`),
      "",
      `Example: ${info.example}`,
      `Commonly used in: ${info.usedIn.join(", ")}`,
    ].join("\n"),
  );
  const layout = standard === "X12" ? null : describeSegment(tag, directory);
  if (layout) blocks.push([`${tag} in the official UN/EDIFACT directory ${layout.directory}:`, ...layout.lines].join("\n"));
  if (blocks.length > 0) return blocks.join("\n\n---\n\n");

  const suggestions = suggestTags(tag);
  const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
  return `No entry for "${tag}"${standard ? ` in ${standard}` : ""}${directory ? ` in directory ${directory}` : ""}.${hint}`;
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export function createServer(allowedDirs: string[] = []): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  /** "message", plus "file" when the user opened a folder with --allow-dir. */
  const source = (what: string) => ({
    message: z.string().optional().describe(`${what}, as text`),
    ...(allowedDirs.length > 0
      ? { file: z.string().optional().describe(`Path of a file to read instead of "message", inside: ${allowedDirs.join(", ")}. Prefer it for large files.`) }
      : {}),
  });
  type Source = { message?: string | undefined; file?: string | undefined };
  const read = (input: Source) => readInput(input, allowedDirs);

  const paging = {
    fromSegment: z.number().int().min(1).optional().describe("First segment to list, default 1"),
    maxSegments: z.number().int().min(1).max(5000).optional().describe("Most segments to list, default 300"),
  };
  type Paging = { fromSegment?: number | undefined; maxSegments?: number | undefined };
  const pageOf = (input: Paging) => ({ from: input.fromSegment ?? 1, max: input.maxSegments ?? 300 });

  server.registerTool(
    "validate_message",
    {
      title: "Validate EDI message",
      annotations: READ_ONLY,
      description:
        `Start here when a message is refused or suspect. Detects EDIFACT, X12 or cXML and returns errors and warnings with segment, position, expected and found. EDIFACT: envelope, then segment order, mandatory data, repetitions and lengths against the official UN/EDIFACT directory (${DIRECTORIES.length} directories from D.96A to D.24A; ${STRUCTURED_TYPES.join(", ")}). X12: envelope, ISA widths, HL hierarchy, key elements. cXML: PunchOut and order documents. All: real dates, numbers, GTIN/GLN/SSCC check digits, line counts and totals. "notChecked" lists what was not verified, such as the partner's own guide: tell the user.`,
      inputSchema: source("Raw EDI content in any supported standard"),
    },
    guarded((input: Source) => jsonResult(validateMessage(read(input)))),
  );

  server.registerTool(
    "check_punchout_session",
    {
      title: "Check a PunchOut session",
      annotations: READ_ONLY,
      description:
        "Compare the cXML documents of one PunchOut session (PunchOutSetupRequest, PunchOutSetupResponse, PunchOutOrderMessage, OrderRequest; two or more, any order). Finds what no single document shows: a BuyerCookie that does not come back, From/To not swapped, a SupplierPartAuxiliaryID lost, a price, unit or currency that changed between cart and order. Each document is validated too.",
      inputSchema: { documents: z.array(z.string()).min(2).max(8).describe("The cXML documents, as text") },
    },
    guarded(({ documents }: { documents: string[] }) => jsonResult(checkPunchoutSession(documents))),
  );

  server.registerTool(
    "create_acknowledgement",
    {
      title: "Create a 997 or CONTRL",
      annotations: READ_ONLY,
      description:
        "Write the technical acknowledgement for a received interchange: X12 997 or EDIFACT CONTRL, accepting or rejecting each message according to the syntax checks. It does not say whether the business content is accepted. The text is returned, never sent.",
      inputSchema: {
        ...source("The X12 or EDIFACT interchange received"),
        controlNumber: z.number().int().min(1).max(999_999_999).optional().describe("Interchange control number of the acknowledgement, default 1"),
      },
    },
    guarded((input: Source & { controlNumber?: number | undefined }) => jsonResult(acknowledge(read(input), input.controlNumber ?? 1))),
  );

  server.registerTool(
    "parse_edifact",
    {
      title: "Parse EDIFACT",
      annotations: READ_ONLY,
      description:
        'Read a UN/EDIFACT file as structured JSON: separators (UNA), envelope, and each message with its segments as [position, tag, ...elements]; a composite element is an array. Only the envelope is verified here: use validate_message to find errors.',
      inputSchema: { ...source("Raw EDIFACT interchange, e.g. UNA:+.? 'UNB+UNOC:3+..."), ...paging },
    },
    guarded((input: Source & Paging) => jsonResult(presentEdifact(parseEdifact(read(input)), pageOf(input)))),
  );

  server.registerTool(
    "parse_x12",
    {
      title: "Parse ANSI X12",
      annotations: READ_ONLY,
      description:
        "Read an ANSI X12 file as structured JSON. Delimiters come from the ISA segment itself. Returns the ISA/GS/ST hierarchy, each segment as [position, tag, ...elements]. Only the envelope is verified here: use validate_message to find errors.",
      inputSchema: { ...source("Raw X12 interchange starting with ISA"), ...paging },
    },
    guarded((input: Source & Paging) => jsonResult(presentX12(parseX12(read(input)), pageOf(input)))),
  );

  server.registerTool(
    "parse_cxml",
    {
      title: "Parse cXML",
      annotations: READ_ONLY,
      description:
        "Read a cXML document as structured JSON: PunchOutSetupRequest, PunchOutSetupResponse, PunchOutOrderMessage (the returned cart) or OrderRequest, with credentials, totals, addresses and line items. SharedSecret values are detected but never returned.",
      inputSchema: source("cXML document (XML text)"),
    },
    guarded((input: Source) => {
      const parsed = parseCxml(read(input));
      const issues = [...parsed.issues, ...checkCxmlContent(parsed)];
      return jsonResult({ ...parsed, issues, valid: isValid(issues) });
    }),
  );

  server.registerTool(
    "explain_segment",
    {
      title: "Explain EDI segment",
      annotations: READ_ONLY,
      description:
        "Explain an EDI segment tag: role, key elements and an example in plain English, plus, for EDIFACT, the official layout (every element with its status and length) in the directory you name. Tags that exist in both standards (DTM, LIN) return both unless a standard is given.",
      inputSchema: {
        tag: z.string().describe("Segment tag, e.g. UNB, BGM, NAD, ISA, PO1"),
        standard: z.enum(["EDIFACT", "X12"]).optional().describe("Restrict lookup to one standard"),
        directory: z.string().optional().describe(`UN/EDIFACT directory for the layout, default the oldest that has the segment. Bundled: ${DIRECTORIES.join(", ")}`),
      },
    },
    guarded(({ tag, standard, directory }: { tag: string; standard?: "EDIFACT" | "X12" | undefined; directory?: string | undefined }) => textResult(explain(tag, standard, directory))),
  );

  server.registerTool(
    "generate_edifact",
    {
      title: "Generate EDIFACT ORDERS",
      annotations: READ_ONLY,
      description:
        "Generate a syntactically valid EDIFACT ORDERS D.96A interchange (UNA + UNB...UNZ) from a simple JSON order description: parties, dates, currency and line items. Envelopes, escaping and UNT/UNZ counters are computed automatically; the output passes validate_message. Meant for test files: a partner usually asks for more fields.",
      inputSchema: {
        orderNumber: z.string().min(1).describe("Purchase order number (BGM)"),
        orderDate: z.string().describe('Order date, "YYYYMMDD" or "YYYY-MM-DD" (DTM+137)'),
        deliveryDate: z.string().optional().describe("Requested delivery date (DTM+2)"),
        currency: z.string().length(3).optional().describe("ISO 4217 currency code (CUX), e.g. EUR"),
        sender: z
          .object({
            id: z.string().min(1),
            qualifier: z.string().optional().describe("Id qualifier, e.g. 14 for GLN, ZZ mutually defined"),
          })
          .describe("Interchange sender (UNB)"),
        recipient: z
          .object({ id: z.string().min(1), qualifier: z.string().optional() })
          .describe("Interchange recipient (UNB)"),
        buyer: z
          .object({ id: z.string().min(1), agency: z.string().optional(), name: z.string().optional() })
          .optional()
          .describe("Buyer party (NAD+BY), id is typically a GLN"),
        supplier: z
          .object({ id: z.string().min(1), agency: z.string().optional(), name: z.string().optional() })
          .optional()
          .describe("Supplier party (NAD+SU)"),
        deliveryParty: z
          .object({ id: z.string().min(1), agency: z.string().optional(), name: z.string().optional() })
          .optional()
          .describe("Delivery party (NAD+DP)"),
        items: z
          .array(
            z.object({
              itemNumber: z.string().min(1).describe("Item id, e.g. EAN/GTIN"),
              itemNumberType: z.string().optional().describe("EN (EAN), SA (supplier article), BP (buyer part). Default EN"),
              description: z.string().optional().describe("Free-text description (IMD)"),
              quantity: z.number().positive().describe("Ordered quantity (QTY+21)"),
              unit: z.string().optional().describe("Unit of measure, default PCE"),
              unitPrice: z.number().optional().describe("Net unit price (PRI+AAA)"),
            }),
          )
          .min(1)
          .describe("Order lines (LIN groups)"),
        freeText: z.string().optional().describe("Header free text (FTX+AAI)"),
        interchangeRef: z.string().optional().describe("Interchange control reference (UNB/UNZ), default 1"),
        messageRef: z.string().optional().describe("Message reference number (UNH/UNT), default 1"),
      },
    },
    async (input) => {
      try {
        return textResult(generateOrders(input));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const allowedDirs = parseAllowedDirs(process.argv.slice(2));
  const server = createServer(allowedDirs);
  await server.connect(new StdioServerTransport());
  const files = allowedDirs.length > 0 ? `, files allowed in ${allowedDirs.join(", ")}` : "";
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio${files}`);
}

// Started as a program (directly or through the npm "bin" link), not imported.
const entry = process.argv[1];
if (entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error("Fatal:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
