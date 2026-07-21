/**
 * Shared types used across all parsers and the validator.
 */

export type Severity = "error" | "warning";

/**
 * A structural finding raised while parsing or validating a message.
 * Designed to be actionable: it tells you which segment, where, what was
 * expected and what was actually found.
 */
export interface Issue {
  severity: Severity;
  /** Stable machine-readable code, e.g. "UNT_COUNT_MISMATCH". */
  code: string;
  /** Human-readable explanation of the problem and how to fix it. */
  message: string;
  /** Segment tag involved, e.g. "UNT", "SE". */
  segment?: string;
  /** 1-based position of the segment within the interchange. */
  position?: number;
  expected?: string;
  found?: string;
}

export function issue(
  severity: Severity,
  code: string,
  message: string,
  extra: Partial<Pick<Issue, "segment" | "position" | "expected" | "found">> = {},
): Issue {
  return { severity, code, message, ...extra };
}

/** True when no error-severity issue is present (warnings are allowed). */
export function isValid(issues: Issue[]): boolean {
  return issues.every((i) => i.severity !== "error");
}
