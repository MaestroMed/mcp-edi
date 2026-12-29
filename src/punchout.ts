/**
 * Follows one PunchOut session across its documents:
 *
 *   PunchOutSetupRequest  → the buyer opens a session on the supplier site
 *   PunchOutSetupResponse → the supplier gives the start page
 *   PunchOutOrderMessage  → the supplier returns the cart through the browser
 *   OrderRequest          → the buyer sends the purchase order
 *
 * Each document can be valid on its own while the session is broken: a lost
 * cookie, a dropped auxiliary id, a price that changed between cart and order.
 */

import { checkCxmlContent, cxmlNumber } from "./cxml-rules.js";
import { type CxmlItem, type CxmlParseResult, parseCxml } from "./cxml.js";
import { type Issue, isValid, issue } from "./types.js";

const STEPS = ["PunchOutSetupRequest", "PunchOutSetupResponse", "PunchOutOrderMessage", "OrderRequest"] as const;
type Step = (typeof STEPS)[number];

export interface PunchoutSessionResult {
  valid: boolean;
  summary: string;
  steps: { step: Step; provided: boolean; payloadId: string | null; timestamp: string | null }[];
  /** Findings between documents: the reason to use this tool. */
  sessionIssues: Issue[];
  /** Findings inside each document. */
  documentIssues: { step: string; issues: Issue[] }[];
}

const sameNumber = (a: string | null | undefined, b: string | null | undefined) => {
  const [x, y] = [cxmlNumber(a), cxmlNumber(b)];
  return x !== null && y !== null ? x === y : (a ?? null) === (b ?? null);
};
const partKey = (item: CxmlItem) => item.supplierPartId ?? "";
const partName = (item: CxmlItem) => `"${item.supplierPartId ?? "?"}"`;

export function checkPunchoutSession(rawDocuments: string[]): PunchoutSessionResult {
  const session: Issue[] = [];
  const documents = rawDocuments.map((raw) => parseCxml(raw));
  const byStep = new Map<Step, CxmlParseResult>();
  const documentIssues: PunchoutSessionResult["documentIssues"] = [];

  documents.forEach((doc, i) => {
    documentIssues.push({ step: doc.documentType, issues: [...doc.issues, ...checkCxmlContent(doc)] });
    const step = STEPS.find((s) => s === doc.documentType);
    if (step === undefined) session.push(issue("warning", "NOT_A_PUNCHOUT_DOCUMENT", `Document ${i + 1} is "${doc.documentType}", which is not a step of a PunchOut session.`, { found: doc.documentType }));
    else if (byStep.has(step)) session.push(issue("warning", "DUPLICATE_STEP", `Several ${step} documents were given; only the first is compared.`, { segment: step }));
    else byStep.set(step, doc);
  });

  const request = byStep.get("PunchOutSetupRequest");
  const message = byStep.get("PunchOutOrderMessage");
  const order = byStep.get("OrderRequest");

  // --- The cookie ties the cart to the session ---
  const sent = request?.punchOutSetup?.buyerCookie ?? null;
  const returned = message?.cart?.buyerCookie ?? null;
  if (sent !== null && returned !== null && sent !== returned) {
    session.push(issue("error", "BUYER_COOKIE_MISMATCH", `The cart returns BuyerCookie "${returned}", but the session was opened with "${sent}": the buyer platform will not find the requisition.`, { segment: "BuyerCookie", expected: sent, found: returned }));
  }

  // --- The cart travels back: From and To are swapped ---
  if (request?.from?.identity && request.to?.identity && message?.from?.identity && message.to?.identity) {
    if (message.from.identity === request.from.identity && message.to.identity === request.to.identity && request.from.identity !== request.to.identity) {
      session.push(issue("error", "CREDENTIALS_NOT_SWAPPED", `The cart keeps the From and To of the request. It travels from the supplier to the buyer, so From must be "${request.to.identity}" and To "${request.from.identity}".`, { segment: "From", expected: request.to.identity, found: message.from.identity }));
    } else if (message.to.identity !== request.from.identity) {
      session.push(issue("warning", "UNEXPECTED_RECIPIENT", `The cart is addressed to "${message.to.identity}", but the session was opened by "${request.from.identity}".`, { segment: "To", expected: request.from.identity, found: message.to.identity }));
    }
  }
  if (request?.to?.identity && order?.to?.identity && order.to.identity !== request.to.identity) {
    session.push(issue("warning", "UNEXPECTED_RECIPIENT", `The order goes to "${order.to.identity}", but the session was opened with "${request.to.identity}".`, { segment: "To", expected: request.to.identity, found: order.to.identity }));
  }

  // --- Every document needs its own payloadID ---
  const payloads = new Map<string, string>();
  const ordered = STEPS.map((step) => byStep.get(step)).filter((d) => d !== undefined);
  for (const doc of ordered) {
    if (doc.payloadId === null) continue;
    const owner = payloads.get(doc.payloadId);
    if (owner !== undefined) session.push(issue("error", "PAYLOAD_ID_REUSED", `${doc.documentType} reuses the payloadID of ${owner}: a receiver may drop it as a duplicate.`, { segment: "cXML", expected: "a unique payloadID", found: doc.payloadId }));
    else payloads.set(doc.payloadId, doc.documentType);
  }
  for (let i = 1; i < ordered.length; i++) {
    const [before, after] = [ordered[i - 1] as CxmlParseResult, ordered[i] as CxmlParseResult];
    const [t0, t1] = [Date.parse(before.timestamp ?? ""), Date.parse(after.timestamp ?? "")];
    if (t0 > t1) session.push(issue("warning", "TIMESTAMPS_OUT_OF_ORDER", `${after.documentType} is dated before ${before.documentType}: check the clocks and time zones, or whether these documents belong together.`, { segment: "cXML", expected: `after ${before.timestamp}`, found: after.timestamp ?? "" }));
  }

  // --- Cart against order ---
  if (message?.cart && order?.order) {
    if (message.deploymentMode !== null && order.deploymentMode !== null && message.deploymentMode !== order.deploymentMode) {
      session.push(issue("warning", "DEPLOYMENT_MODE_CHANGED", `The cart is in ${message.deploymentMode} mode, the order in ${order.deploymentMode} mode.`, { segment: "Request", expected: message.deploymentMode, found: order.deploymentMode }));
    }
    compareItems(message.cart.items, order.order.items, session);
  }

  const missing = STEPS.filter((s) => !byStep.has(s));
  const inside = documentIssues.flatMap((d) => d.issues);
  const errors = [...session, ...inside].filter((i) => i.severity === "error").length;
  const warnings = session.length + inside.length - errors;
  const valid = isValid(session) && isValid(inside);
  return {
    valid,
    summary: `${valid ? "CONSISTENT" : "BROKEN"} PunchOut session — ${byStep.size} of 4 steps given${missing.length > 0 ? ` (missing: ${missing.join(", ")})` : ""}; ${errors} error(s), ${warnings} warning(s)`,
    steps: STEPS.map((step) => ({ step, provided: byStep.has(step), payloadId: byStep.get(step)?.payloadId ?? null, timestamp: byStep.get(step)?.timestamp ?? null })),
    sessionIssues: session,
    documentIssues: documentIssues.filter((d) => d.issues.length > 0),
  };
}

function compareItems(cart: CxmlItem[], order: CxmlItem[], issues: Issue[]): void {
  const left = [...order];
  for (const item of cart) {
    const same = left.filter((o) => partKey(o) === partKey(item));
    // The same part can appear twice with different configurations.
    const match = same.find((o) => o.supplierPartAuxiliaryId === item.supplierPartAuxiliaryId) ?? same[0];
    if (match === undefined) {
      issues.push(issue("warning", "ITEM_NOT_ORDERED", `Part ${partName(item)} is in the cart but not in the order (removed by an approver, or lost).`, { segment: "ItemOut", expected: item.supplierPartId ?? "", found: "absent" }));
      continue;
    }
    left.splice(left.indexOf(match), 1);
    if (item.supplierPartAuxiliaryId !== null && match.supplierPartAuxiliaryId !== item.supplierPartAuxiliaryId) {
      issues.push(issue("error", "AUXILIARY_ID_LOST", `Part ${partName(item)}: the order ${match.supplierPartAuxiliaryId === null ? "drops" : "changes"} the SupplierPartAuxiliaryID of the cart. The supplier uses it to find the exact configuration or quote.`, { segment: "SupplierPartAuxiliaryID", expected: item.supplierPartAuxiliaryId, found: match.supplierPartAuxiliaryId ?? "absent" }));
    }
    if (match.unitPrice !== null && !sameNumber(item.unitPrice?.amount, match.unitPrice.amount)) {
      issues.push(issue("error", "PRICE_CHANGED", `Part ${partName(item)}: the cart says ${item.unitPrice?.amount ?? "no price"}, the order ${match.unitPrice.amount}.`, { segment: "UnitPrice", expected: item.unitPrice?.amount ?? "", found: match.unitPrice.amount }));
    }
    if (match.unitPrice?.currency && item.unitPrice?.currency && match.unitPrice.currency !== item.unitPrice.currency) {
      issues.push(issue("error", "CURRENCY_CHANGED", `Part ${partName(item)}: the cart is in ${item.unitPrice.currency}, the order in ${match.unitPrice.currency}.`, { segment: "Money", expected: item.unitPrice.currency, found: match.unitPrice.currency }));
    }
    if (match.unitOfMeasure !== null && item.unitOfMeasure !== null && match.unitOfMeasure !== item.unitOfMeasure) {
      issues.push(issue("error", "UNIT_CHANGED", `Part ${partName(item)}: the cart counts in ${item.unitOfMeasure}, the order in ${match.unitOfMeasure}.`, { segment: "UnitOfMeasure", expected: item.unitOfMeasure, found: match.unitOfMeasure }));
    }
    if (!sameNumber(item.quantity, match.quantity)) {
      issues.push(issue("warning", "QUANTITY_CHANGED", `Part ${partName(item)}: ${item.quantity} in the cart, ${match.quantity} in the order (an approver may change it).`, { segment: "ItemOut", expected: item.quantity ?? "", found: match.quantity ?? "" }));
    }
  }
  for (const extra of left) {
    issues.push(issue("warning", "ITEM_NOT_IN_CART", `Part ${partName(extra)} is ordered but was not in the cart.`, { segment: "ItemOut", found: extra.supplierPartId ?? "" }));
  }
}
