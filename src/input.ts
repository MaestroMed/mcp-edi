/**
 * Where a message comes from: the text itself, or a file in a folder the user
 * opened on purpose with --allow-dir. Without that option no file is ever read.
 */

import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

const MAX_BYTES = 50 * 1024 * 1024;

export function parseAllowedDirs(argv: string[]): string[] {
  const dirs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--allow-dir") {
      const dir = argv[++i];
      if (dir === undefined) throw new Error("--allow-dir needs a folder.");
      dirs.push(realpathSync(resolve(dir)));
    } else if (arg.startsWith("--allow-dir=")) {
      dirs.push(realpathSync(resolve(arg.slice("--allow-dir=".length))));
    } else {
      throw new Error(`Unknown option "${arg}". Usage: mcp-edi [--allow-dir <folder>]...`);
    }
  }
  return dirs;
}

export function readInput(input: { message?: string | undefined; file?: string | undefined }, allowedDirs: string[]): string {
  if (input.message !== undefined && input.file !== undefined) throw new Error('Give either "message" or "file", not both.');
  if (input.message !== undefined) return input.message;
  if (input.file === undefined) throw new Error(allowedDirs.length > 0 ? 'Give the text in "message", or a path in "file".' : 'Give the text in "message".');
  if (allowedDirs.length === 0) throw new Error("Reading files is off. Start the server with --allow-dir <folder> to allow one folder.");

  const outside = `"${input.file}" is not a readable file inside the allowed folder(s).`;
  let path: string;
  try {
    // Links are resolved first, so none can lead out of the folder.
    path = realpathSync(isAbsolute(input.file) ? input.file : resolve(allowedDirs[0] as string, input.file));
  } catch {
    throw new Error(outside);
  }
  const inside = allowedDirs.some((dir) => {
    const rel = relative(dir, path);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  });
  if (!inside || !statSync(path).isFile()) throw new Error(outside);
  if (statSync(path).size > MAX_BYTES) throw new Error(`The file is larger than ${MAX_BYTES / 1024 / 1024} MB.`);

  const bytes = readFileSync(path);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString("latin1"); // UNOC and most X12 traffic
  }
}
