import { describe, expect, it } from "vitest";

import { parseCxml, parseXml } from "../src/cxml.js";

const PUNCHOUT_SETUP_REQUEST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE cXML SYSTEM "http://xml.cxml.org/schemas/cXML/1.2.014/cXML.dtd">
<cXML payloadID="20260715093000.42@acme.example" timestamp="2026-07-15T09:30:00-05:00">
  <Header>
    <From><Credential domain="NetworkID"><Identity>AN01000000001</Identity></Credential></From>
    <To><Credential domain="NetworkID"><Identity>AN01000000002</Identity></Credential></To>
    <Sender>
      <Credential domain="NetworkID">
        <Identity>AN01000000001</Identity>
        <SharedSecret>S3CRET-VALUE</SharedSecret>
      </Credential>
      <UserAgent>Acme Procurement 9.1</UserAgent>
    </Sender>
  </Header>
  <Request deploymentMode="test">
    <PunchOutSetupRequest operation="create">
      <BuyerCookie>1CX3-2026-07-15-42</BuyerCookie>
      <BrowserFormPost><URL>https://procurement.acme.example/punchout/return</URL></BrowserFormPost>
      <SupplierSetup><URL>https://store.globex.example/punchout</URL></SupplierSetup>
    </PunchOutSetupRequest>
  </Request>
</cXML>`;

const ORDER_REQUEST = `<?xml version="1.0"?>
<cXML payloadID="20260715120000.7@acme.example" timestamp="2026-07-15T12:00:00-05:00">
  <Header>
    <From><Credential domain="NetworkID"><Identity>AN01000000001</Identity></Credential></From>
    <To><Credential domain="NetworkID"><Identity>AN01000000002</Identity></Credential></To>
    <Sender>
      <Credential domain="NetworkID"><Identity>AN01000000001</Identity><SharedSecret>S3CRET-VALUE</SharedSecret></Credential>
      <UserAgent>Acme Procurement 9.1</UserAgent>
    </Sender>
  </Header>
  <Request>
    <OrderRequest>
      <OrderRequestHeader orderID="PO-2026-0042" orderDate="2026-07-15" type="new">
        <Total><Money currency="EUR">978.00</Money></Total>
        <ShipTo>
          <Address>
            <Name xml:lang="en">ACME Corp Distribution Center</Name>
            <PostalAddress>
              <Street>100 Industrial Way</Street>
              <City>Springfield</City>
              <State>IL</State>
              <PostalCode>62704</PostalCode>
              <Country isoCountryCode="US">United States</Country>
            </PostalAddress>
          </Address>
        </ShipTo>
      </OrderRequestHeader>
      <ItemOut quantity="48" lineNumber="1">
        <ItemID><SupplierPartID>W-1001</SupplierPartID></ItemID>
        <ItemDetail>
          <UnitPrice><Money currency="EUR">12.50</Money></UnitPrice>
          <Description xml:lang="en">Industrial widget size M</Description>
          <UnitOfMeasure>EA</UnitOfMeasure>
          <Classification domain="UNSPSC">31201600</Classification>
        </ItemDetail>
      </ItemOut>
      <ItemOut quantity="24" lineNumber="2">
        <ItemID><SupplierPartID>W-1002</SupplierPartID></ItemID>
        <ItemDetail>
          <UnitPrice><Money currency="EUR">15.75</Money></UnitPrice>
          <Description xml:lang="en">Industrial widget size L</Description>
          <UnitOfMeasure>EA</UnitOfMeasure>
        </ItemDetail>
      </ItemOut>
    </OrderRequest>
  </Request>
</cXML>`;

const PUNCHOUT_SETUP_RESPONSE = `<?xml version="1.0"?>
<cXML payloadID="20260715093001.9@globex.example" timestamp="2026-07-15T09:30:01-05:00">
  <Response>
    <Status code="200" text="OK"/>
    <PunchOutSetupResponse>
      <StartPage><URL>https://store.globex.example/punchout/session/abc123</URL></StartPage>
    </PunchOutSetupResponse>
  </Response>
</cXML>`;

describe("parseCxml — PunchOutSetupRequest", () => {
  it("identifies the document type and payload attributes", () => {
    const result = parseCxml(PUNCHOUT_SETUP_REQUEST);
    expect(result.valid).toBe(true);
    expect(result.documentType).toBe("PunchOutSetupRequest");
    expect(result.payloadId).toBe("20260715093000.42@acme.example");
    expect(result.timestamp).toBe("2026-07-15T09:30:00-05:00");
  });

  it("reads From/To/Sender credentials", () => {
    const result = parseCxml(PUNCHOUT_SETUP_REQUEST);
    expect(result.from).toEqual({ domain: "NetworkID", identity: "AN01000000001" });
    expect(result.to).toEqual({ domain: "NetworkID", identity: "AN01000000002" });
    expect(result.sender!.userAgent).toBe("Acme Procurement 9.1");
    expect(result.sender!.sharedSecretPresent).toBe(true);
  });

  it("never echoes the SharedSecret value", () => {
    const result = parseCxml(PUNCHOUT_SETUP_REQUEST);
    expect(JSON.stringify(result)).not.toContain("S3CRET-VALUE");
  });

  it("extracts the punchout session data", () => {
    const result = parseCxml(PUNCHOUT_SETUP_REQUEST);
    expect(result.punchOutSetup).toEqual({
      operation: "create",
      buyerCookie: "1CX3-2026-07-15-42",
      itemCount: 0,
      browserFormPostUrl: "https://procurement.acme.example/punchout/return",
    });
  });
});

describe("parseCxml — OrderRequest", () => {
  it("reads the order header, total and ship-to address", () => {
    const result = parseCxml(ORDER_REQUEST);
    expect(result.valid).toBe(true);
    expect(result.documentType).toBe("OrderRequest");
    expect(result.order!.orderId).toBe("PO-2026-0042");
    expect(result.order!.total).toEqual({ amount: "978.00", currency: "EUR" });
    expect(result.order!.shipTo).toEqual({
      name: "ACME Corp Distribution Center",
      street: "100 Industrial Way",
      city: "Springfield",
      state: "IL",
      postalCode: "62704",
      country: "United States",
    });
  });

  it("reads line items with quantities, prices and classification", () => {
    const items = parseCxml(ORDER_REQUEST).order!.items;
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      hasPriceBasis: false,
      lineNumber: "1",
      quantity: "48",
      supplierPartId: "W-1001",
      supplierPartAuxiliaryId: null,
      unitPrice: { amount: "12.50", currency: "EUR" },
      description: "Industrial widget size M",
      unitOfMeasure: "EA",
      classification: { domain: "UNSPSC", value: "31201600" },
    });
    expect(items[1]!.quantity).toBe("24");
    expect(items[1]!.unitPrice).toEqual({ amount: "15.75", currency: "EUR" });
  });
});

describe("parseCxml — PunchOutSetupResponse", () => {
  it("reads the status and start page URL", () => {
    const result = parseCxml(PUNCHOUT_SETUP_RESPONSE);
    expect(result.valid).toBe(true);
    expect(result.documentType).toBe("PunchOutSetupResponse");
    expect(result.response).toEqual({
      statusCode: "200",
      statusText: "OK",
      startPageUrl: "https://store.globex.example/punchout/session/abc123",
    });
  });
});

describe("parseCxml — error handling", () => {
  it("reports malformed XML with a helpful message", () => {
    const result = parseCxml("<cXML><Header></cXML>");
    expect(result.valid).toBe(false);
    expect(result.issues[0]!.code).toBe("MALFORMED_XML");
    expect(result.issues[0]!.message).toContain("Mismatched closing tag");
  });

  it("rejects XML whose root is not cXML", () => {
    const result = parseCxml("<Order><Item/></Order>");
    expect(result.valid).toBe(false);
    expect(result.issues[0]!.code).toBe("NOT_CXML");
  });

  it("flags a missing Header on requests", () => {
    const doc = `<cXML payloadID="p1" timestamp="t"><Request><PunchOutSetupRequest operation="create"><BuyerCookie>c</BuyerCookie></PunchOutSetupRequest></Request></cXML>`;
    const result = parseCxml(doc);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.code === "MISSING_HEADER")).toBe(true);
  });
});

describe("minimal XML reader", () => {
  it("handles CDATA, comments and entities", () => {
    const node = parseXml(
      `<a note="x &amp; y"><!-- comment --><b><![CDATA[1 < 2]]></b><c>&#65;&lt;tag&gt;</c></a>`,
    );
    expect(node.attributes["note"]).toBe("x & y");
    expect(node.children[0]!.text).toBe("1 < 2");
    expect(node.children[1]!.text).toBe("A<tag>");
  });
});
