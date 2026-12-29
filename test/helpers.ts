/** Wraps body segments in an envelope with the right counters. */
export function edifact(type: string, body: string[], directory = "D:96A:UN"): string {
  return ["UNB+UNOC:3+SND+RCV+260101:0900+R1'", `UNH+1+${type}:${directory}'`, ...body.map((s) => `${s}'`), `UNT+${body.length + 2}+1'`, "UNZ+1+R1'"].join("\n");
}
