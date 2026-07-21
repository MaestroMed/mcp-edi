#!/usr/bin/env node
/**
 * mcp-edi — MCP server exposing EDI capabilities to AI agents:
 * parse, validate and generate EDIFACT / ANSI X12 / cXML.
 *
 * Transport: stdio (JSON-RPC), the standard for Claude Desktop and
 * Claude Code local servers. All diagnostics go to stderr; stdout is
 * reserved for the protocol.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { generateOrders, parseEdifact } from "./edifact.js";
import { parseCxml } from "./cxml.js";
import { explainSegment, SEGMENTS, suggestTags } from "./dictionary.js";
import { validateMessage } from "./validate.js";
import { parseX12 } from "./x12.js";

const SERVER_NAME = "mcp-edi";
const SERVER_VERSION = "0.1.0";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

function jsonResult(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function textResult(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

function errorResult(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  server.registerTool(
    "parse_edifact",
    {
      title: "Parse EDIFACT",
      description:
        "Parse a raw UN/EDIFACT interchange into structured JSON: UNA-declared separators, UNB/UNZ envelope, one entry per UNH/UNT message with decomposed segments (composite and simple elements), message type recognition (ORDERS, DESADV, INVOIC, ORDRSP...) and UNT/UNZ counter verification. Returns issues with segment, position, expected and found values.",
      inputSchema: {
        message: z.string().describe("Raw EDIFACT interchange, e.g. UNA:+.? 'UNB+UNOA:4+...'"),
      },
    },
    async ({ message }) => {
      try {
        return jsonResult(parseEdifact(message));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "parse_x12",
    {
      title: "Parse ANSI X12",
      description:
        "Parse a raw ANSI X12 interchange into structured JSON. Delimiters are deduced from the ISA segment itself (element separator = 4th character, component separator = ISA16, segment terminator = the character after ISA16). Returns the ISA/GS/ST hierarchy with decomposed segments, transaction type recognition (850, 856, 810, 997...) and SE/GE/IEA counter and control-number verification.",
      inputSchema: {
        message: z.string().describe("Raw X12 interchange starting with ISA"),
      },
    },
    async ({ message }) => {
      try {
        return jsonResult(parseX12(message));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "parse_cxml",
    {
      title: "Parse cXML",
      description:
        "Parse a cXML e-procurement document (PunchOutSetupRequest, PunchOutSetupResponse, OrderRequest) into structured JSON: From/To/Sender credentials, punchout session data, order header with totals and addresses, and line items with quantities and prices. SharedSecret values are detected but never echoed.",
      inputSchema: {
        message: z.string().describe("cXML document (XML text)"),
      },
    },
    async ({ message }) => {
      try {
        return jsonResult(parseCxml(message));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "validate_message",
    {
      title: "Validate EDI message",
      description:
        "Detect the EDI standard (EDIFACT, X12 or cXML), verify the envelope structure, the mandatory segments for the recognized message type, and all control counters. Returns an actionable list of errors and warnings — each with segment, position, expected and found — plus a one-line summary.",
      inputSchema: {
        message: z.string().describe("Raw EDI content in any supported standard"),
      },
    },
    async ({ message }) => {
      try {
        return jsonResult(validateMessage(message));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "explain_segment",
    {
      title: "Explain EDI segment",
      description:
        `Explain an EDI segment tag in plain English: role, key elements and a realistic example. Covers ${SEGMENTS.filter((s) => s.standard === "EDIFACT").length} EDIFACT segments (UNB, BGM, DTM, NAD, LIN, QTY...) and ${SEGMENTS.filter((s) => s.standard === "X12").length} X12 segments (ISA, ST, BEG, N1, PO1, HL...). Tags that exist in both standards (DTM, LIN) return both entries unless a standard is specified.`,
      inputSchema: {
        tag: z.string().describe("Segment tag, e.g. UNB, BGM, NAD, ISA, PO1"),
        standard: z.enum(["EDIFACT", "X12"]).optional().describe("Restrict lookup to one standard"),
      },
    },
    async ({ tag, standard }) => {
      try {
        const matches = explainSegment(tag, standard);
        if (matches.length === 0) {
          const suggestions = suggestTags(tag);
          const hint = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : "";
          return textResult(`No dictionary entry for "${tag.trim().toUpperCase()}"${standard ? ` in ${standard}` : ""}.${hint}`);
        }
        const blocks = matches.map((info) => {
          const elements = info.keyElements
            .map((e) => `  - ${e.ref}: ${e.name}${e.notes ? ` (${e.notes})` : ""}`)
            .join("\n");
          return [
            `${info.tag} (${info.standard}) — ${info.name}`,
            "",
            info.purpose,
            "",
            "Key elements:",
            elements,
            "",
            `Example: ${info.example}`,
            `Commonly used in: ${info.usedIn.join(", ")}`,
          ].join("\n");
        });
        return textResult(blocks.join("\n\n---\n\n"));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "generate_edifact",
    {
      title: "Generate EDIFACT ORDERS",
      description:
        "Generate a syntactically valid EDIFACT ORDERS D.96A interchange (UNA + UNB...UNZ) from a simple JSON order description: parties, dates, currency and line items. Envelopes, escaping and UNT/UNZ counters are computed automatically; the output round-trips through parse_edifact with zero issues.",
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
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio`);
}

main().catch((error: unknown) => {
  console.error("Fatal:", error);
  process.exit(1);
});
