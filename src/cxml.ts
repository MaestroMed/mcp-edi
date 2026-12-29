/**
 * cXML e-procurement parser: the four documents of a PunchOut round trip
 * (PunchOutSetupRequest, PunchOutSetupResponse, PunchOutOrderMessage,
 * OrderRequest).
 *
 * Built on a minimal hand-written XML reader (recursive descent) — enough
 * for well-formed cXML payloads: elements, attributes, text, CDATA,
 * comments, processing instructions, DOCTYPE and the five predefined
 * entities. Not a general-purpose XML parser, and it does not need to be.
 *
 * Security note: SharedSecret values are detected but never echoed back.
 */

import { type Issue, isValid, issue } from "./types.js";

// ---------------------------------------------------------------------------
// Minimal XML reader
// ---------------------------------------------------------------------------

export interface XmlNode {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  /** Concatenated direct text content, trimmed. */
  text: string;
}

export class XmlParseError extends Error {
  constructor(
    message: string,
    public readonly offset: number,
  ) {
    super(`${message} (at offset ${offset})`);
    this.name = "XmlParseError";
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9A-Fa-f]+|[A-Za-z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    }
    if (body.startsWith("#")) {
      return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    }
    return ENTITIES[body] ?? whole;
  });
}

/** Deeper than any real cXML; keeps hostile input from exhausting the stack. */
const MAX_DEPTH = 200;

class XmlReader {
  private pos = 0;
  private depth = 0;
  constructor(private readonly input: string) {}

  /** Parse the document and return its root element. */
  parse(): XmlNode {
    this.skipProlog();
    const root = this.parseElement();
    this.skipMisc();
    if (this.pos < this.input.length) {
      throw new XmlParseError("Unexpected content after the root element", this.pos);
    }
    return root;
  }

  private skipWhitespace(): void {
    while (this.pos < this.input.length && /\s/.test(this.input[this.pos] as string)) this.pos++;
  }

  private skipProlog(): void {
    // BOM, XML declaration, comments, PIs, DOCTYPE — anything before the root.
    if (this.input.startsWith("\uFEFF")) this.pos = 1;
    for (;;) {
      this.skipWhitespace();
      if (this.input.startsWith("<?", this.pos)) {
        this.skipUntil("?>");
      } else if (this.input.startsWith("<!--", this.pos)) {
        this.skipUntil("-->");
      } else if (this.input.startsWith("<!DOCTYPE", this.pos)) {
        this.skipDoctype();
      } else {
        return;
      }
    }
  }

  private skipMisc(): void {
    for (;;) {
      this.skipWhitespace();
      if (this.input.startsWith("<!--", this.pos)) {
        this.skipUntil("-->");
      } else if (this.input.startsWith("<?", this.pos)) {
        this.skipUntil("?>");
      } else {
        return;
      }
    }
  }

  private skipUntil(closer: string): void {
    const end = this.input.indexOf(closer, this.pos);
    if (end === -1) throw new XmlParseError(`Unterminated "${closer}" construct`, this.pos);
    this.pos = end + closer.length;
  }

  private skipDoctype(): void {
    // DOCTYPE may contain an internal subset in [ ... ].
    let depth = 0;
    for (let i = this.pos; i < this.input.length; i++) {
      const ch = this.input[i];
      if (ch === "[") depth++;
      else if (ch === "]") depth--;
      else if (ch === ">" && depth === 0) {
        this.pos = i + 1;
        return;
      }
    }
    throw new XmlParseError("Unterminated DOCTYPE declaration", this.pos);
  }

  private parseName(): string {
    const match = /^[A-Za-z_:][\w.:-]*/.exec(this.input.slice(this.pos));
    if (match === null) throw new XmlParseError("Expected an XML name", this.pos);
    this.pos += match[0].length;
    return match[0];
  }

  private parseAttributes(): Record<string, string> {
    const attributes: Record<string, string> = {};
    for (;;) {
      this.skipWhitespace();
      const ch = this.input[this.pos];
      if (ch === undefined) throw new XmlParseError("Unterminated start tag", this.pos);
      if (ch === ">" || ch === "/" || ch === "?") return attributes;
      const name = this.parseName();
      this.skipWhitespace();
      if (this.input[this.pos] !== "=") throw new XmlParseError(`Attribute "${name}" is missing "="`, this.pos);
      this.pos++;
      this.skipWhitespace();
      const quote = this.input[this.pos];
      if (quote !== '"' && quote !== "'") {
        throw new XmlParseError(`Attribute "${name}" value must be quoted`, this.pos);
      }
      this.pos++;
      const end = this.input.indexOf(quote, this.pos);
      if (end === -1) throw new XmlParseError(`Unterminated value for attribute "${name}"`, this.pos);
      attributes[name] = decodeEntities(this.input.slice(this.pos, end));
      this.pos = end + 1;
    }
  }

  private parseElement(): XmlNode {
    if (this.input[this.pos] !== "<") throw new XmlParseError("Expected an element", this.pos);
    if (++this.depth > MAX_DEPTH) throw new XmlParseError(`Elements are nested more than ${MAX_DEPTH} levels deep`, this.pos);
    this.pos++;
    const name = this.parseName();
    const attributes = this.parseAttributes();
    const node: XmlNode = { name, attributes, children: [], text: "" };

    this.skipWhitespace();
    if (this.input.startsWith("/>", this.pos)) {
      this.pos += 2;
      this.depth--;
      return node;
    }
    if (this.input[this.pos] !== ">") throw new XmlParseError(`Malformed start tag <${name}>`, this.pos);
    this.pos++;

    const textParts: string[] = [];
    for (;;) {
      if (this.pos >= this.input.length) {
        throw new XmlParseError(`Unclosed element <${name}>`, this.pos);
      }
      if (this.input.startsWith("</", this.pos)) {
        this.pos += 2;
        const closing = this.parseName();
        if (closing !== name) {
          throw new XmlParseError(`Mismatched closing tag: expected </${name}>, found </${closing}>`, this.pos);
        }
        this.skipWhitespace();
        if (this.input[this.pos] !== ">") throw new XmlParseError(`Malformed closing tag </${name}>`, this.pos);
        this.pos++;
        node.text = textParts.join("").trim();
        this.depth--;
        return node;
      }
      if (this.input.startsWith("<!--", this.pos)) {
        this.skipUntil("-->");
      } else if (this.input.startsWith("<![CDATA[", this.pos)) {
        const end = this.input.indexOf("]]>", this.pos);
        if (end === -1) throw new XmlParseError("Unterminated CDATA section", this.pos);
        textParts.push(this.input.slice(this.pos + 9, end));
        this.pos = end + 3;
      } else if (this.input.startsWith("<?", this.pos)) {
        this.skipUntil("?>");
      } else if (this.input[this.pos] === "<") {
        node.children.push(this.parseElement());
      } else {
        const next = this.input.indexOf("<", this.pos);
        const end = next === -1 ? this.input.length : next;
        textParts.push(decodeEntities(this.input.slice(this.pos, end)));
        this.pos = end;
      }
    }
  }
}

export function parseXml(input: string): XmlNode {
  return new XmlReader(input).parse();
}

// ---------------------------------------------------------------------------
// cXML model
// ---------------------------------------------------------------------------

export interface CxmlCredential {
  domain: string | null;
  identity: string | null;
}

export interface CxmlSender extends CxmlCredential {
  userAgent: string | null;
  /** True when a SharedSecret element is present. The value is never exposed. */
  sharedSecretPresent: boolean;
}

export interface CxmlMoney {
  /** Kept as a string: money should never ride in a float. */
  amount: string;
  currency: string | null;
}

export interface CxmlAddress {
  name: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface CxmlItem {
  lineNumber: string | null;
  quantity: string | null;
  supplierPartId: string | null;
  supplierPartAuxiliaryId: string | null;
  unitPrice: CxmlMoney | null;
  description: string | null;
  unitOfMeasure: string | null;
  /** True when the price is for a pack or another unit than the quantity. */
  hasPriceBasis: boolean;
  classification: { domain: string | null; value: string | null } | null;
}

export interface CxmlParseResult {
  standard: "cXML";
  payloadId: string | null;
  timestamp: string | null;
  /** e.g. "PunchOutSetupRequest", "PunchOutOrderMessage", "OrderRequest". */
  documentType: string;
  /** "production" or "test", from Request, Response or Message. */
  deploymentMode: string | null;
  from: CxmlCredential | null;
  to: CxmlCredential | null;
  sender: CxmlSender | null;
  punchOutSetup: {
    operation: string | null;
    buyerCookie: string | null;
    browserFormPostUrl: string | null;
    /** Number of ItemOut lines sent back for an edit or inspect session. */
    itemCount: number;
  } | null;
  /** The cart a supplier site returns to the buyer. */
  cart: {
    buyerCookie: string | null;
    operationAllowed: string | null;
    total: CxmlMoney | null;
    shipping: CxmlMoney | null;
    tax: CxmlMoney | null;
    items: CxmlItem[];
  } | null;
  order: {
    orderId: string | null;
    orderDate: string | null;
    orderType: string | null;
    total: CxmlMoney | null;
    shipping: CxmlMoney | null;
    tax: CxmlMoney | null;
    shipTo: CxmlAddress | null;
    billTo: CxmlAddress | null;
    items: CxmlItem[];
  } | null;
  response: {
    statusCode: string | null;
    statusText: string | null;
    startPageUrl: string | null;
  } | null;
  issues: Issue[];
  valid: boolean;
}

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------

function child(node: XmlNode | null, name: string): XmlNode | null {
  return node?.children.find((c) => c.name === name) ?? null;
}

function children(node: XmlNode | null, name: string): XmlNode[] {
  return node?.children.filter((c) => c.name === name) ?? [];
}

function textOf(node: XmlNode | null): string | null {
  const t = node?.text ?? "";
  return t === "" ? null : t;
}

function descend(node: XmlNode | null, ...path: string[]): XmlNode | null {
  let current = node;
  for (const name of path) current = child(current, name);
  return current;
}

// ---------------------------------------------------------------------------
// cXML interpretation
// ---------------------------------------------------------------------------

function readCredential(node: XmlNode | null): CxmlCredential | null {
  const credential = child(node, "Credential");
  if (credential === null) return null;
  return {
    domain: credential.attributes["domain"] ?? null,
    identity: textOf(child(credential, "Identity")),
  };
}

function readMoney(node: XmlNode | null): CxmlMoney | null {
  const money = child(node, "Money");
  if (money === null || money.text === "") return null;
  return { amount: money.text, currency: money.attributes["currency"] ?? null };
}

function readAddress(node: XmlNode | null): CxmlAddress | null {
  if (node === null) return null;
  const address = child(node, "Address");
  const postal = descend(address, "PostalAddress");
  return {
    name: textOf(descend(address, "Name")),
    street: textOf(child(postal, "Street")),
    city: textOf(child(postal, "City")),
    state: textOf(child(postal, "State")),
    postalCode: textOf(child(postal, "PostalCode")),
    country: textOf(child(postal, "Country")),
  };
}

function readItem(itemOut: XmlNode): CxmlItem {
  const itemId = child(itemOut, "ItemID");
  const detail = child(itemOut, "ItemDetail");
  return {
    lineNumber: itemOut.attributes["lineNumber"] ?? null,
    quantity: itemOut.attributes["quantity"] ?? null,
    supplierPartId: textOf(child(itemId, "SupplierPartID")),
    supplierPartAuxiliaryId: textOf(child(itemId, "SupplierPartAuxiliaryID")),
    unitPrice: readMoney(child(detail, "UnitPrice")),
    description: textOf(child(detail, "Description")),
    unitOfMeasure: textOf(child(detail, "UnitOfMeasure")),
    hasPriceBasis: child(detail, "PriceBasisQuantity") !== null,
    classification: (() => {
      const c = child(detail, "Classification");
      return c === null ? null : { domain: c.attributes["domain"] ?? null, value: textOf(c) };
    })(),
  };
}

export function parseCxml(raw: string): CxmlParseResult {
  const issues: Issue[] = [];
  const fail = (documentType: string): CxmlParseResult => ({
    standard: "cXML",
    payloadId: null,
    timestamp: null,
    documentType,
    deploymentMode: null,
    from: null,
    to: null,
    sender: null,
    punchOutSetup: null,
    cart: null,
    order: null,
    response: null,
    issues,
    valid: isValid(issues),
  });

  let root: XmlNode;
  try {
    root = parseXml(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    issues.push(issue("error", "MALFORMED_XML", `The document is not well-formed XML: ${detail}`));
    return fail("Unknown");
  }

  if (root.name !== "cXML") {
    issues.push(
      issue("error", "NOT_CXML", `Root element is <${root.name}>, expected <cXML>.`, { expected: "cXML", found: root.name }),
    );
    return fail("Unknown");
  }

  const payloadId = root.attributes["payloadID"] ?? null;
  const timestamp = root.attributes["timestamp"] ?? null;
  if (payloadId === null) {
    issues.push(
      issue("warning", "MISSING_PAYLOAD_ID", "The cXML element has no payloadID attribute; receivers use it for de-duplication.", { segment: "cXML", expected: "payloadID attribute" }),
    );
  }

  // --- Header credentials ---
  // Requests must carry From/To/Sender; Responses ride on the HTTP reply
  // and legitimately have no Header.
  const header = child(root, "Header");
  const isRequest = child(root, "Request") !== null || child(root, "Message") !== null;
  let from: CxmlCredential | null = null;
  let to: CxmlCredential | null = null;
  let sender: CxmlSender | null = null;
  if (header === null) {
    if (isRequest) {
      issues.push(
        issue("error", "MISSING_HEADER", "No <Header> element: cXML requests and messages must carry From/To/Sender credentials.", { segment: "Header", expected: "Header with From, To and Sender" }),
      );
    }
  } else {
    from = readCredential(child(header, "From"));
    to = readCredential(child(header, "To"));
    const senderNode = child(header, "Sender");
    const senderCredential = readCredential(senderNode);
    const credentialNode = child(senderNode, "Credential");
    sender = {
      domain: senderCredential?.domain ?? null,
      identity: senderCredential?.identity ?? null,
      userAgent: textOf(child(senderNode, "UserAgent")),
      sharedSecretPresent: child(credentialNode, "SharedSecret") !== null,
    };
    for (const [name, value] of [
      ["From", from],
      ["To", to],
      ["Sender", senderCredential],
    ] as const) {
      if (value === null) {
        issues.push(
          issue("error", "MISSING_CREDENTIAL", `Header is missing the <${name}> credential.`, { segment: name, expected: `${name}/Credential/Identity` }),
        );
      }
    }
  }

  // --- Body ---
  let documentType = "Unknown";
  let punchOutSetup: CxmlParseResult["punchOutSetup"] = null;
  let cart: CxmlParseResult["cart"] = null;
  let order: CxmlParseResult["order"] = null;
  let response: CxmlParseResult["response"] = null;

  const request = child(root, "Request");
  const responseNode = child(root, "Response");
  const messageNode = child(root, "Message");

  if (request !== null) {
    const posr = child(request, "PunchOutSetupRequest");
    const orderRequest = child(request, "OrderRequest");
    if (posr !== null) {
      documentType = "PunchOutSetupRequest";
      punchOutSetup = {
        operation: posr.attributes["operation"] ?? null,
        buyerCookie: textOf(child(posr, "BuyerCookie")),
        browserFormPostUrl: textOf(descend(posr, "BrowserFormPost", "URL")),
        itemCount: children(posr, "ItemOut").length,
      };
    } else if (orderRequest !== null) {
      documentType = "OrderRequest";
      const orderHeader = child(orderRequest, "OrderRequestHeader");
      order = {
        orderId: orderHeader?.attributes["orderID"] ?? null,
        orderDate: orderHeader?.attributes["orderDate"] ?? null,
        orderType: orderHeader?.attributes["type"] ?? null,
        total: readMoney(child(orderHeader, "Total")),
        shipping: readMoney(child(orderHeader, "Shipping")),
        tax: readMoney(child(orderHeader, "Tax")),
        shipTo: readAddress(child(orderHeader, "ShipTo")),
        billTo: readAddress(child(orderHeader, "BillTo")),
        items: children(orderRequest, "ItemOut").map(readItem),
      };
    } else {
      documentType = request.children[0]?.name ?? "Request";
      issues.push(
        issue("warning", "UNSUPPORTED_REQUEST", `Request payload <${documentType}> is not one of the deeply-parsed types (PunchOutSetupRequest, OrderRequest): only the header was checked.`, { segment: documentType }),
      );
    }
  } else if (responseNode !== null) {
    const status = child(responseNode, "Status");
    const posResponse = child(responseNode, "PunchOutSetupResponse");
    documentType = posResponse !== null ? "PunchOutSetupResponse" : "Response";
    response = {
      statusCode: status?.attributes["code"] ?? null,
      statusText: status?.attributes["text"] ?? null,
      startPageUrl: textOf(descend(posResponse, "StartPage", "URL")),
    };
  } else if (messageNode !== null) {
    const pom = child(messageNode, "PunchOutOrderMessage");
    documentType = messageNode.children.find((c) => c.name !== "Status")?.name ?? "Message";
    if (pom !== null) {
      const cartHeader = child(pom, "PunchOutOrderMessageHeader");
      cart = {
        buyerCookie: textOf(child(pom, "BuyerCookie")),
        operationAllowed: cartHeader?.attributes["operationAllowed"] ?? null,
        total: readMoney(child(cartHeader, "Total")),
        shipping: readMoney(child(cartHeader, "Shipping")),
        tax: readMoney(child(cartHeader, "Tax")),
        items: children(pom, "ItemIn").map(readItem),
      };
    } else {
      issues.push(
        issue("warning", "UNSUPPORTED_MESSAGE", `Message payload <${documentType}> is not PunchOutOrderMessage: only the header was checked.`, { segment: documentType }),
      );
    }
  } else {
    issues.push(
      issue("error", "MISSING_BODY", "cXML document contains none of <Request>, <Response> or <Message>.", { segment: "cXML", expected: "Request, Response or Message" }),
    );
  }

  return {
    standard: "cXML",
    payloadId,
    timestamp,
    documentType,
    deploymentMode: (request ?? responseNode ?? messageNode)?.attributes["deploymentMode"] ?? null,
    from,
    to,
    sender,
    punchOutSetup,
    cart,
    order,
    response,
    issues,
    valid: isValid(issues),
  };
}
