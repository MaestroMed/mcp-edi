/**
 * Content checks on cXML documents, centred on the PunchOut round trip: what a
 * buyer platform needs in order to accept a cart, and what a supplier needs in
 * order to open a session or book an order.
 */

import type { CxmlItem, CxmlMoney, CxmlParseResult } from "./cxml.js";
import { amountsAgree, isCurrencyCode, money } from "./identifiers.js";
import { type Issue, issue } from "./types.js";

/** cXML numbers use a period; a comma is the usual cause of a refused cart. */
export function cxmlNumber(value: string | null | undefined): number | null {
  return value != null && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
}

const ISO_8601 = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(T([01]\d|2[0-4]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d))?$/;

/** Sum of quantity × unit price, or null when a line cannot be computed. */
export function sumItems(items: CxmlItem[]): number | null {
  let sum = 0;
  for (const item of items) {
    const quantity = cxmlNumber(item.quantity);
    const price = cxmlNumber(item.unitPrice?.amount);
    if (quantity === null || price === null || item.hasPriceBasis) return null;
    sum += quantity * price;
  }
  return items.length === 0 ? null : sum;
}

export function checkCxmlContent(doc: CxmlParseResult): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, message: string, segment: string, extra: Pick<Issue, "expected" | "found"> = {}) =>
    issues.push(issue(severity, code, message, { segment, ...extra }));

  if (doc.documentType === "Unknown") return issues;
  if (doc.timestamp === null) {
    add("error", "MISSING_TIMESTAMP", "The cXML element has no timestamp attribute, which cXML requires.", "cXML", { expected: "ISO 8601 date and time" });
  } else if (!ISO_8601.test(doc.timestamp) || !doc.timestamp.includes("T")) {
    add("warning", "INVALID_TIMESTAMP", `timestamp "${doc.timestamp}" is not an ISO 8601 date and time with a time zone.`, "cXML", { expected: "2026-07-15T09:30:00-05:00", found: doc.timestamp });
  }

  const checkMoney = (value: CxmlMoney | null, where: string) => {
    if (value === null) return;
    if (cxmlNumber(value.amount) === null) add("error", "INVALID_AMOUNT", `${where} "${value.amount}" is not a cXML amount: digits with a period as decimal mark, no thousands separator.`, where, { expected: "1234.56", found: value.amount });
    if (value.currency === null) add("error", "MISSING_CURRENCY", `${where} has no currency attribute.`, where, { expected: "ISO 4217 code" });
    else if (!isCurrencyCode(value.currency)) add("error", "UNKNOWN_CURRENCY", `${where} uses "${value.currency}", which is not an ISO 4217 currency code.`, where, { found: value.currency });
  };

  const checkUrl = (url: string | null, where: string) => {
    if (url === null) return;
    if (!URL.canParse(url)) add("error", "INVALID_URL", `${where} "${url}" is not a complete URL.`, where, { found: url });
    else if (new URL(url).protocol !== "https:") add("warning", "INSECURE_URL", `${where} is not HTTPS: session data travels in clear text and most browsers will warn the user.`, where, { expected: "https", found: new URL(url).protocol.replace(":", "") });
  };

  const checkItems = (items: CxmlItem[], tag: "ItemIn" | "ItemOut") => {
    const currencies = new Set<string>();
    const lineNumbers = new Set<string>();
    items.forEach((item, i) => {
      const where = `${tag} ${item.lineNumber ?? i + 1}`;
      const quantity = cxmlNumber(item.quantity);
      if (quantity === null || quantity <= 0) add("error", "INVALID_QUANTITY", `${where} needs a positive quantity attribute, found "${item.quantity ?? ""}".`, tag, { expected: "a positive number", found: item.quantity ?? "absent" });
      if (item.supplierPartId === null) add("error", "MISSING_PART_ID", `${where} has no ItemID/SupplierPartID.`, tag, { expected: "SupplierPartID", found: "absent" });
      checkMoney(item.unitPrice, `${where} UnitPrice`);
      if (item.unitPrice?.currency) currencies.add(item.unitPrice.currency);
      const missing = [
        item.unitPrice === null && "UnitPrice",
        item.description === null && "Description",
        item.unitOfMeasure === null && "UnitOfMeasure",
        item.classification === null && "Classification",
      ].filter((v): v is string => v !== false);
      if (missing.length > 0) {
        // Mandatory in a cart; an order may omit ItemDetail altogether.
        add(tag === "ItemIn" ? "error" : "warning", "INCOMPLETE_ITEM", `${where} lacks ${missing.join(", ")} in ItemDetail.`, tag, { expected: missing.join(", "), found: "absent" });
      }
      const { domain, value } = item.classification ?? { domain: null, value: null };
      if (domain?.toUpperCase() === "UNSPSC" && !/^\d{8}(\d{2})?$/.test(value ?? "")) {
        add("warning", "INVALID_UNSPSC", `${where} is classified "${value ?? ""}" in UNSPSC, whose codes have 8 digits; the buyer cannot map it to a category.`, tag, { expected: "8 digits", found: value ?? "empty" });
      }
      if (item.lineNumber !== null) {
        if (lineNumbers.has(item.lineNumber)) add("error", "DUPLICATE_LINE_NUMBER", `lineNumber ${item.lineNumber} is used twice.`, tag, { found: item.lineNumber });
        lineNumbers.add(item.lineNumber);
      }
    });
    if (currencies.size > 1) add("warning", "MIXED_CURRENCIES", `The lines use several currencies (${[...currencies].join(", ")}); most buyer platforms refuse that in one cart.`, tag, { found: [...currencies].join(", ") });
  };

  const checkTotal = (total: CxmlMoney | null, items: CxmlItem[], severity: Issue["severity"]) => {
    const declared = cxmlNumber(total?.amount);
    const sum = sumItems(items);
    if (declared !== null && sum !== null && !amountsAgree(sum, declared, items.length)) {
      add(severity, "TOTAL_MISMATCH", `The lines add up to ${money(sum)}, but Total says ${total?.amount}. Total excludes tax and shipping.`, "Total", { expected: money(sum), found: total?.amount ?? "" });
    }
  };

  if (doc.punchOutSetup !== null) {
    const { operation, buyerCookie, browserFormPostUrl, itemCount } = doc.punchOutSetup;
    if (operation === null || !["create", "edit", "inspect", "source"].includes(operation)) {
      add("error", "INVALID_OPERATION", `PunchOutSetupRequest operation must be create, edit, inspect or source, found "${operation ?? ""}".`, "PunchOutSetupRequest", { expected: "create, edit, inspect or source", found: operation ?? "absent" });
    } else if ((operation === "edit" || operation === "inspect") && itemCount === 0) {
      add("error", "MISSING_ITEMS", `Operation "${operation}" reopens an existing cart, so the request must carry its ItemOut lines.`, "ItemOut", { expected: "at least one ItemOut", found: "0" });
    }
    if (buyerCookie === null) add("error", "MISSING_BUYER_COOKIE", "PunchOutSetupRequest has no BuyerCookie: the buyer cannot match the returned cart to its session.", "BuyerCookie", { expected: "BuyerCookie", found: "absent" });
    if (browserFormPostUrl === null) add("warning", "MISSING_BROWSER_FORM_POST", "PunchOutSetupRequest has no BrowserFormPost/URL: the supplier site does not know where to return the cart.", "BrowserFormPost", { expected: "URL" });
    checkUrl(browserFormPostUrl, "BrowserFormPost URL");
  }

  if (doc.response !== null) {
    const { statusCode, statusText, startPageUrl } = doc.response;
    if (statusCode === null) add("error", "MISSING_STATUS", "Response has no Status code.", "Status", { expected: "Status with a code attribute" });
    else if (!statusCode.startsWith("2")) add("error", "ERROR_STATUS", `The other side answered ${statusCode}${statusText ? ` "${statusText}"` : ""}: the request was refused.`, "Status", { expected: "200", found: statusCode });
    else if (doc.documentType === "PunchOutSetupResponse" && startPageUrl === null) add("error", "MISSING_START_PAGE", "PunchOutSetupResponse has no StartPage/URL: the buyer's browser has nowhere to go.", "StartPage", { expected: "URL", found: "absent" });
    checkUrl(startPageUrl, "StartPage URL");
  }

  if (doc.cart !== null) {
    const { cart } = doc;
    if (cart.buyerCookie === null) add("error", "MISSING_BUYER_COOKIE", "PunchOutOrderMessage has no BuyerCookie: the buyer cannot match the cart to its session.", "BuyerCookie", { expected: "the BuyerCookie of the PunchOutSetupRequest", found: "absent" });
    if (cart.operationAllowed === null || !["create", "edit", "inspect"].includes(cart.operationAllowed)) {
      add("error", "INVALID_OPERATION", `PunchOutOrderMessageHeader operationAllowed must be create, edit or inspect, found "${cart.operationAllowed ?? ""}".`, "PunchOutOrderMessageHeader", { expected: "create, edit or inspect", found: cart.operationAllowed ?? "absent" });
    }
    if (cart.total === null) add("error", "MISSING_TOTAL", "PunchOutOrderMessageHeader has no Total/Money amount.", "Total", { expected: "Money amount", found: "absent" });
    if (cart.items.length === 0) add("warning", "EMPTY_CART", "The cart has no ItemIn: the buyer will read it as a cancelled session.", "ItemIn", { expected: "at least one ItemIn", found: "0" });
    if (doc.sender?.sharedSecretPresent) add("error", "SECRET_IN_BROWSER", "The Sender carries a SharedSecret, but this document is posted by the user's browser: anyone at that browser can read it. Remove it, and change the secret if this went live.", "SharedSecret", { expected: "no SharedSecret in PunchOutOrderMessage", found: "present" });
    checkMoney(cart.total, "Total");
    checkMoney(cart.shipping, "Shipping");
    checkMoney(cart.tax, "Tax");
    checkItems(cart.items, "ItemIn");
    checkTotal(cart.total, cart.items, "error");
  }

  if (doc.order !== null) {
    const { order } = doc;
    if (order.orderId === null) add("error", "MISSING_ORDER_ID", "OrderRequest has no orderID attribute on OrderRequestHeader.", "OrderRequestHeader", { expected: "orderID attribute", found: "absent" });
    if (order.orderDate === null || !ISO_8601.test(order.orderDate)) add("warning", "INVALID_ORDER_DATE", `orderDate "${order.orderDate ?? ""}" is not an ISO 8601 date.`, "OrderRequestHeader", { expected: "2026-07-15T09:30:00-05:00", found: order.orderDate ?? "absent" });
    if (order.orderType !== null && !["new", "update", "delete"].includes(order.orderType)) add("error", "INVALID_ORDER_TYPE", `OrderRequestHeader type must be new, update or delete, found "${order.orderType}".`, "OrderRequestHeader", { expected: "new, update or delete", found: order.orderType });
    if (order.items.length === 0) add("error", "EMPTY_ORDER", "OrderRequest contains no ItemOut line.", "ItemOut", { expected: "at least one ItemOut", found: "0" });
    if (order.total === null) add("warning", "MISSING_TOTAL", "OrderRequestHeader has no Total/Money amount.", "Total", { expected: "Money amount", found: "absent" });
    checkMoney(order.total, "Total");
    checkMoney(order.shipping, "Shipping");
    checkMoney(order.tax, "Tax");
    checkItems(order.items, "ItemOut");
    checkTotal(order.total, order.items, "warning");
  }
  return issues;
}
