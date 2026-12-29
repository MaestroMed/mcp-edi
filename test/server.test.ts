import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";

import { parseAllowedDirs } from "../src/input.js";
import { createServer } from "../src/server.js";

const read = (file: string) => readFileSync(new URL(`../samples/${file}`, import.meta.url), "utf8");

async function connect(allowedDirs: string[] = []): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([createServer(allowedDirs).connect(a), client.connect(b)]);
  return client;
}
async function call(client: Client, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  return { text: (result.content as { text: string }[])[0]!.text, isError: result.isError === true };
}

describe("tools", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect();
  });

  it("lists eight read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["check_punchout_session", "create_acknowledgement", "explain_segment", "generate_edifact", "parse_cxml", "parse_edifact", "parse_x12", "validate_message"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("parses into compact rows, well under the size of the 0.1 output", async () => {
    const message = read("orders.edi");
    const { text } = await call(client, "parse_edifact", { message });
    expect(JSON.parse(text).messages[0].segments[1]).toEqual([3, "BGM", "220", "PO-2026-0042", "9"]);
    expect(text.length).toBeLessThan(message.length * 2.5);
  });

  it("pages through a long message", async () => {
    const { text } = await call(client, "parse_x12", { message: read("purchase-order-850.x12"), maxSegments: 3 });
    expect(JSON.parse(text).truncated).toContain("fromSegment=6");
  });

  it("never returns a shared secret", async () => {
    const message = read("punchout-setup-request.xml");
    for (const name of ["parse_cxml", "validate_message"]) expect((await call(client, name, { message })).text).not.toContain("not-a-real-secret");
  });

  it("generates an order that passes validation", async () => {
    const order = { orderNumber: "PO-9", orderDate: "2026-07-15", currency: "EUR", sender: { id: "A" }, recipient: { id: "B" }, buyer: { id: "5450534000024" }, supplier: { id: "5412345000013" }, items: [{ itemNumber: "8718123400011", quantity: 2, unitPrice: 3.5 }] };
    const { text } = await call(client, "generate_edifact", order);
    expect(JSON.parse((await call(client, "validate_message", { message: text })).text).issues).toEqual([]);
  });

  it("explains a segment and gives its layout in the directory asked for", async () => {
    const { text } = await call(client, "explain_segment", { tag: "imd", directory: "D.01B" });
    expect(text).toContain("IMD (EDIFACT)");
    expect(text).toContain("official UN/EDIFACT directory D01B");
    expect(text).toContain("an..256");
    expect((await call(client, "explain_segment", { tag: "IMD", directory: "D.55Z" })).isError).toBe(true);
    expect((await call(client, "explain_segment", { tag: "BGN" })).text).toContain("Did you mean");
  });

  it("returns an error, not a crash, on absurd input", async () => {
    for (const message of ["", "ISA", "UNB", "<cXML", "UNB+UNOC:3'", `<cXML>${"<a>".repeat(5000)}`]) {
      const { text } = await call(client, "validate_message", { message });
      expect(JSON.parse(text).valid).toBe(false);
    }
  });
});

describe("reading files", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mcp-edi-")));
  const open = join(root, "open");
  mkdirSync(open);
  writeFileSync(join(open, "order.edi"), read("orders.edi"));
  writeFileSync(join(root, "private.edi"), read("orders.edi"));
  symlinkSync(join(root, "private.edi"), join(open, "link.edi"));

  it("is off unless a folder was allowed", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "validate_message")!.inputSchema.properties).not.toHaveProperty("file");
    expect((await call(client, "validate_message", { file: join(open, "order.edi") })).isError).toBe(true);
  });

  it("reads inside the folder and nowhere else, links included", async () => {
    const client = await connect(parseAllowedDirs(["--allow-dir", open]));
    expect((await call(client, "validate_message", { file: "order.edi" })).text).toContain('"valid":true');
    for (const file of ["../private.edi", join(root, "private.edi"), "link.edi", "missing.edi", open]) {
      const { text, isError } = await call(client, "validate_message", { file });
      expect(isError, file).toBe(true);
      expect(text).toContain("not a readable file inside the allowed folder");
    }
  });

  it("refuses an unknown option", () => {
    expect(() => parseAllowedDirs(["--alow-dir", open])).toThrow(/Unknown option/);
  });
});
