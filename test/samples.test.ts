import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { validateMessage } from "../src/validate.js";

const SAMPLES_DIR = join(fileURLToPath(new URL(".", import.meta.url)), "..", "samples");

describe("bundled samples", () => {
  const files = readdirSync(SAMPLES_DIR).sort();

  it("ships the six advertised sample messages", () => {
    expect(files).toEqual([
      "desadv.edi",
      "invoic.edi",
      "orders.edi",
      "punchout-setup-request.xml",
      "purchase-order-850.x12",
      "ship-notice-856.x12",
    ]);
  });

  it.each(files)("%s validates with zero errors and zero warnings", (file) => {
    const content = readFileSync(join(SAMPLES_DIR, file), "utf8");
    const result = validateMessage(content);
    expect(result.standard).not.toBe("unknown");
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });
});
