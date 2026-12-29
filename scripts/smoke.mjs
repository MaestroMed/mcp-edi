#!/usr/bin/env node
/**
 * Smoke test: launch the compiled server on stdio and verify the MCP
 * handshake end to end — initialize, tools/list, and two real tools/call
 * round-trips.
 *
 * Usage: npm run build && npm run smoke
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";

const EXPECTED_TOOLS = [
  "validate_message",
  "check_punchout_session",
  "create_acknowledgement",
  "parse_edifact",
  "parse_x12",
  "parse_cxml",
  "explain_segment",
  "generate_edifact",
];

const sample = (name) => readFileSync(new URL(`../samples/${name}`, import.meta.url), "utf8");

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
    `tools/list exposes the ${EXPECTED_TOOLS.length} expected tools (got: ${names.join(", ")})`,
  );

  // 3. two real calls
  const validate = async (id, name) => {
    const call = await request(id, "tools/call", { name: "validate_message", arguments: { message: sample(name) } });
    return JSON.parse(call.result?.content?.[0]?.text ?? "{}");
  };
  assert((await validate(3, "orders.edi")).valid === true, "validate_message accepts samples/orders.edi");
  const broken = await validate(4, "broken/orders.edi");
  assert(broken.valid === false && broken.issues.length === 5, "validate_message finds the 5 faults of samples/broken/orders.edi");

  console.log(`\nSmoke test passed: MCP handshake, ${EXPECTED_TOOLS.length} tools, live calls.`);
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
