/**
 * Checks that need no trading-partner guide: GS1 check digits, calendar dates,
 * numbers and currency codes.
 */

/** GS1 modulo-10 check digit, shared by GTIN, GLN, UPC and SSCC. */
export function hasValidCheckDigit(digits: string): boolean {
  if (!/^\d{2,}$/.test(digits)) return false;
  return checkDigit(digits.slice(0, -1)) === Number(digits.at(-1));
}

export function checkDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    // Weights alternate 3,1,3... starting from the digit next to the check digit.
    sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

const inRange = (value: string, low: number, high: number) => Number(value) >= low && Number(value) <= high;

/** Gregorian calendar date, `year` in four digits. */
export function isCalendarDate(year: string, month: string, day: string): boolean {
  if (!/^\d{4}$/.test(year) || !/^\d{2}$/.test(month) || !/^\d{2}$/.test(day)) return false;
  if (!inRange(month, 1, 12) || Number(day) < 1) return false;
  return Number(day) <= new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
}

/** CCYYMMDD or YYMMDD (two-digit years are read as 20YY, enough for leap days). */
export function isCompactDate(value: string): boolean {
  if (/^\d{8}$/.test(value)) return isCalendarDate(value.slice(0, 4), value.slice(4, 6), value.slice(6));
  if (/^\d{6}$/.test(value)) return isCalendarDate(`20${value.slice(0, 2)}`, value.slice(2, 4), value.slice(4));
  return false;
}

/** HHMM, optionally followed by seconds and decimal seconds. */
export function isCompactTime(value: string): boolean {
  if (!/^\d{4}(\d{2}(\d{1,2})?)?$/.test(value)) return false;
  return inRange(value.slice(0, 2), 0, 24) && inRange(value.slice(2, 4), 0, 59) && (value.length < 6 || inRange(value.slice(4, 6), 0, 60));
}

/**
 * EDIFACT 2379 date format codes this tool can verify. Each pattern letter is
 * one digit: C century, Y year, M month, D day, H hour, N minute, S second.
 */
const DATE_FORMATS: Record<string, string> = {
  "2": "DDMMYY",
  "3": "MMDDYY",
  "101": "YYMMDD",
  "102": "CCYYMMDD",
  "201": "YYMMDDHHNN",
  "202": "YYMMDDHHNNSS",
  "203": "CCYYMMDDHHNN",
  "204": "CCYYMMDDHHNNSS",
  "401": "HHNN",
  "402": "HHNNSS",
  "602": "CCYY",
  "609": "YYMM",
  "610": "CCYYMM",
  "713": "YYMMDDHHNN-YYMMDDHHNN",
  "717": "YYMMDD-YYMMDD",
  "718": "CCYYMMDD-CCYYMMDD",
  "719": "CCYYMMDDHHNN-CCYYMMDDHHNN",
};

/** null when the format code is not one we can verify. */
export function checkFormattedDate(value: string, formatCode: string): { ok: boolean; pattern: string } | null {
  const pattern = DATE_FORMATS[formatCode];
  if (pattern === undefined) return null;
  const compactPattern = pattern.replace("-", "");
  // The two dates of a period are commonly sent with or without the hyphen.
  const compact = pattern.includes("-") ? value.replace("-", "") : value;
  const shown = pattern.replaceAll("N", "M");
  if (compact.length !== compactPattern.length || !/^\d+$/.test(compact)) return { ok: false, pattern: shown };

  const half = pattern.includes("-") ? compactPattern.length / 2 : compactPattern.length;
  for (let start = 0; start < compactPattern.length; start += half) {
    const part = compact.slice(start, start + half);
    const mask = compactPattern.slice(start, start + half);
    const pick = (letters: string) => [...part].filter((_, i) => letters.includes(mask[i] as string)).join("");
    const year = pick("CY");
    const month = pick("M");
    const day = pick("D");
    const hour = pick("H");
    if (month !== "" && !isCalendarDate(year.length === 4 ? year : `20${year}`, month, day || "01")) return { ok: false, pattern: shown };
    if (hour !== "" && !isCompactTime(hour + pick("N") + pick("S"))) return { ok: false, pattern: shown };
  }
  return { ok: true, pattern: shown };
}

/** EDI number: optional minus sign, digits, "." or "," as decimal mark. */
export function parseNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !/^-?(\d+([.,]\d*)?|[.,]\d+)$/.test(value)) return null;
  return Number(value.replace(",", "."));
}

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
export function isCurrencyCode(code: string): boolean {
  return CURRENCIES.has(code);
}

export const money = (value: number): string => (Math.round(value * 100) / 100).toString();
/** True when two amounts agree, allowing half a cent of rounding per line. */
export function amountsAgree(a: number, b: number, lines = 1): boolean {
  return Math.abs(a - b) <= 0.005 * Math.max(2, lines) + 1e-9;
}
