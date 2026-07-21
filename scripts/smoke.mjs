#!/usr/bin/env node
/**
 * Smoke test: launch the compiled server on stdio and verify the MCP
 * handshake end to end — initialize, tools/list (all six tools present),
 * and one real tools/call round-trip.
 *
 * Usage: npm run build && npm run smoke
 */

import { spawn } from "node:child_process";
import { once } from "node:events";

const EXPECTED_TOOLS = [
  "parse_edifact",
  "parse_x12",
  "parse_cxml",
  "validate_message",
  "explain_segment",
  "generate_edifact",
];

const SAMPLE_EDIFACT = [
  "UNB+UNOA:4+ACMECORP:ZZ+GLOBEXSUP:ZZ+260715:0930+REF001'",
  "UNH+1+ORDERS:D:96A:UN'",
  "BGM+220+PO-1+9'",
  "DTM+137:20260715:102'",
  "NAD+BY+5450534000024::9'",
  "LIN+1++8718123400015:EN'",
  "QTY+21:5:PCE'",
  "UNS+S'",
  "UNT+8+1'",
  "UNZ+1+REF001'",
].join("\n");

const child = spawn(process.execPath, ["dist/server.js"], {
  stdio: ["pipe", "pipe", "inherit"],
});

const pending = new Map();
let buffer = "";

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line === "") continue;
    const message = JSON.parse(line);
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  }
});

function request(id, method, params) {
  const promise = new Promise((resolve, reject) => {
    pending.set(id, resolve);
    setTimeout(() => reject(new Error(`Timed out waiting for response to ${method}`)), 10_000);
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  return promise;
}

function notify(method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
}

function assert(condition, label) {
  if (!condition) {
    console.error(`FAIL: ${label}`);
    child.kill();
    process.exit(1);
  }
  console.log(`ok - ${label}`);
}

try {
  // 1. initialize
  const init = await request(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-edi-smoke", version: "0.0.0" },
  });
  assert(init.result?.serverInfo?.name === "mcp-edi", "initialize returns serverInfo.name = mcp-edi");
  assert(typeof init.result?.protocolVersion === "string", "initialize negotiates a protocol version");
  notify("notifications/initialized", {});

  // 2. tools/list
  const list = await request(2, "tools/list", {});
  const names = (list.result?.tools ?? []).map((tool) => tool.name).sort();
  assert(
    JSON.stringify(names) === JSON.stringify([...EXPECTED_TOOLS].sort()),
    `tools/list exposes exactly the 6 expected tools (got: ${names.join(", ")})`,
  );

  // 3. one real call
  const call = await request(3, "tools/call", {
    name: "parse_edifact",
    arguments: { message: SAMPLE_EDIFACT },
  });
  const text = call.result?.content?.[0]?.text ?? "";
  const parsed = JSON.parse(text);
  assert(parsed.valid === true, "parse_edifact call returns a valid parse");
  assert(parsed.messages?.[0]?.type === "ORDERS", "parse_edifact recognizes ORDERS");

  console.log("\nSmoke test passed: MCP handshake + 6 tools + live tool call.");
  child.kill();
  process.exit(0);
} catch (error) {
  console.error("FAIL:", error.message ?? error);
  child.kill();
  process.exit(1);
} finally {
  if (!child.killed) {
    child.kill();
    await once(child, "exit").catch(() => {});
  }
}
