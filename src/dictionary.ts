/**
 * Built-in EDI segment dictionary: UN/EDIFACT and ANSI X12.
 *
 * Written for humans (and agents) who need to read raw EDI without a
 * standards PDF open in the other window. Each entry carries the segment's
 * role, its key elements and a realistic example.
 */

export type DictionaryStandard = "EDIFACT" | "X12";

export interface SegmentElementInfo {
  /** Element reference, e.g. "DTM01" or "C507.2005". */
  ref: string;
  name: string;
  notes?: string;
}

export interface SegmentInfo {
  tag: string;
  standard: DictionaryStandard;
  name: string;
  purpose: string;
  keyElements: SegmentElementInfo[];
  example: string;
  /** Message/transaction types where the segment commonly appears. */
  usedIn: string[];
}

export const SEGMENTS: SegmentInfo[] = [
  // =========================================================================
  // EDIFACT — service segments
  // =========================================================================
  {
    tag: "UNA",
    standard: "EDIFACT",
    name: "Service String Advice",
    purpose:
      "Declares the six service characters used in the interchange: component separator, element separator, decimal mark, release (escape) character, repetition separator and segment terminator. Optional; when absent the defaults :+.?* and ' apply.",
    keyElements: [
      { ref: "pos 1", name: "Component data element separator", notes: 'default ":"' },
      { ref: "pos 2", name: "Data element separator", notes: 'default "+"' },
      { ref: "pos 3", name: "Decimal notation", notes: 'default "."' },
      { ref: "pos 4", name: "Release character", notes: 'default "?" — escapes separators in data' },
      { ref: "pos 6", name: "Segment terminator", notes: `default "'"` },
    ],
    example: "UNA:+.? '",
    usedIn: ["all interchanges"],
  },
  {
    tag: "UNB",
    standard: "EDIFACT",
    name: "Interchange Header",
    purpose:
      "Opens the interchange: syntax identifier and version, sender and recipient identification, preparation date/time and the interchange control reference echoed by UNZ.",
    keyElements: [
      { ref: "S001", name: "Syntax identifier", notes: 'e.g. "UNOC:3"' },
      { ref: "S002", name: "Interchange sender", notes: "id + qualifier (e.g. GLN with qualifier 14)" },
      { ref: "S003", name: "Interchange recipient" },
      { ref: "S004", name: "Date/time of preparation", notes: "YYMMDD:HHMM" },
      { ref: "0020", name: "Interchange control reference", notes: "must match UNZ" },
    ],
    example: "UNB+UNOC:3+5450534000024:14+5412345000013:14+260715:0930+ICR0001'",
    usedIn: ["all interchanges"],
  },
  {
    tag: "UNZ",
    standard: "EDIFACT",
    name: "Interchange Trailer",
    purpose:
      "Closes the interchange. Carries the count of messages (or functional groups) it contains and repeats the UNB control reference so receivers can detect truncated or corrupted transmissions.",
    keyElements: [
      { ref: "0036", name: "Interchange control count", notes: "number of messages/groups" },
      { ref: "0020", name: "Interchange control reference", notes: "must equal UNB 0020" },
    ],
    example: "UNZ+1+ICR0001'",
    usedIn: ["all interchanges"],
  },
  {
    tag: "UNG",
    standard: "EDIFACT",
    name: "Functional Group Header",
    purpose:
      "Optionally groups messages of the same type inside an interchange (rarely used in modern EDIFACT). Paired with UNE.",
    keyElements: [
      { ref: "0038", name: "Functional group identification", notes: 'e.g. "ORDERS"' },
      { ref: "0048", name: "Functional group reference number", notes: "must match UNE" },
    ],
    example: "UNG+ORDERS+SENDER+RECIPIENT+260715:0930+GRP1+UN+D:96A'",
    usedIn: ["grouped interchanges"],
  },
  {
    tag: "UNE",
    standard: "EDIFACT",
    name: "Functional Group Trailer",
    purpose: "Closes a UNG functional group with the message count and the group reference number.",
    keyElements: [
      { ref: "0060", name: "Number of messages in the group" },
      { ref: "0048", name: "Functional group reference number", notes: "must equal UNG 0048" },
    ],
    example: "UNE+3+GRP1'",
    usedIn: ["grouped interchanges"],
  },
  {
    tag: "UNH",
    standard: "EDIFACT",
    name: "Message Header",
    purpose:
      "Opens one message: unique message reference number and the message type identifier (type, version, release, controlling agency), e.g. ORDERS D.96A UN.",
    keyElements: [
      { ref: "0062", name: "Message reference number", notes: "must match UNT" },
      { ref: "S009", name: "Message identifier", notes: 'type:version:release:agency, e.g. "ORDERS:D:96A:UN"' },
    ],
    example: "UNH+ME000001+ORDERS:D:96A:UN'",
    usedIn: ["all messages"],
  },
  {
    tag: "UNT",
    standard: "EDIFACT",
    name: "Message Trailer",
    purpose:
      "Closes one message. Carries the total segment count (UNH and UNT included) and repeats the UNH message reference — the primary integrity check at message level.",
    keyElements: [
      { ref: "0074", name: "Number of segments in the message", notes: "UNH and UNT included" },
      { ref: "0062", name: "Message reference number", notes: "must equal UNH 0062" },
    ],
    example: "UNT+20+ME000001'",
    usedIn: ["all messages"],
  },
  {
    tag: "UNS",
    standard: "EDIFACT",
    name: "Section Control",
    purpose:
      'Separates the detail section from the summary section of a message ("S") or the header from the detail ("D"). In ORDERS and INVOIC, UNS+S marks the start of totals.',
    keyElements: [{ ref: "0081", name: "Section identification", notes: '"D" detail, "S" summary' }],
    example: "UNS+S'",
    usedIn: ["ORDERS", "INVOIC", "DESADV"],
  },

  // =========================================================================
  // EDIFACT — business segments
  // =========================================================================
  {
    tag: "BGM",
    standard: "EDIFACT",
    name: "Beginning of Message",
    purpose:
      "Identifies the business document: document type code (220 = order, 380 = commercial invoice, 351 = despatch advice), the document number and the message function (9 = original, 4 = change, 1 = cancellation).",
    keyElements: [
      { ref: "C002.1001", name: "Document name code", notes: "220 order, 380 invoice, 351 despatch advice" },
      { ref: "1004", name: "Document number" },
      { ref: "1225", name: "Message function code", notes: "9 original, 4 change, 1 cancellation" },
    ],
    example: "BGM+220+PO-2026-0042+9'",
    usedIn: ["ORDERS", "INVOIC", "DESADV", "ORDRSP"],
  },
  {
    tag: "DTM",
    standard: "EDIFACT",
    name: "Date/Time/Period",
    purpose:
      "Carries any date or period, qualified by a function code: 137 document date, 2 requested delivery date, 35 actual delivery date, 11 despatch date. Format qualifier 102 = CCYYMMDD.",
    keyElements: [
      { ref: "C507.2005", name: "Date function qualifier", notes: "137 document, 2 delivery requested, 35 delivered" },
      { ref: "C507.2380", name: "Date value" },
      { ref: "C507.2379", name: "Format qualifier", notes: "102 = CCYYMMDD, 203 = CCYYMMDDHHMM" },
    ],
    example: "DTM+137:20260715:102'",
    usedIn: ["ORDERS", "INVOIC", "DESADV", "ORDRSP"],
  },
  {
    tag: "NAD",
    standard: "EDIFACT",
    name: "Name and Address",
    purpose:
      "Identifies a party by qualifier: BY buyer, SU supplier, DP delivery party, IV invoicee, SF ship-from, ST ship-to. Best practice is a coded identification (GLN, agency 9) rather than free-text name and address.",
    keyElements: [
      { ref: "3035", name: "Party function qualifier", notes: "BY, SU, DP, IV, SF, ST" },
      { ref: "C082.3039", name: "Party identification", notes: "typically a GLN" },
      { ref: "C082.3055", name: "Code list agency", notes: "9 = EAN (GS1)" },
    ],
    example: "NAD+BY+5450534000024::9'",
    usedIn: ["ORDERS", "INVOIC", "DESADV"],
  },
  {
    tag: "LIN",
    standard: "EDIFACT",
    name: "Line Item",
    purpose:
      "Opens one order/invoice/despatch line: line number and main product identification (EN = EAN/GTIN, SA = supplier article, BP = buyer part).",
    keyElements: [
      { ref: "1082", name: "Line item number" },
      { ref: "C212.7140", name: "Item number", notes: "usually the GTIN" },
      { ref: "C212.7143", name: "Item number type", notes: "EN, SA, BP" },
    ],
    example: "LIN+1++8718123400011:EN'",
    usedIn: ["ORDERS", "INVOIC", "DESADV", "ORDRSP"],
  },
  {
    tag: "PIA",
    standard: "EDIFACT",
    name: "Additional Product Id",
    purpose:
      "Adds product identifiers beyond the LIN main id: 1 = additional identification, 5 = product identification. Lets both sides keep their own article numbers on the same line.",
    keyElements: [
      { ref: "4347", name: "Product id function", notes: "1 additional, 5 product id" },
      { ref: "C212.7140", name: "Item number" },
      { ref: "C212.7143", name: "Item number type", notes: "SA supplier's, BP buyer's, MF manufacturer's" },
    ],
    example: "PIA+5+ART-778:SA'",
    usedIn: ["ORDERS", "INVOIC", "DESADV"],
  },
  {
    tag: "IMD",
    standard: "EDIFACT",
    name: "Item Description",
    purpose:
      'Describes the product in free text or coded form. IMD+F carries a free-text description in composite C273 (the description sits in the 4th component, hence the classic "IMD+F++:::text" shape).',
    keyElements: [
      { ref: "7077", name: "Description type", notes: "F free-form, C coded, S structured" },
      { ref: "C273.7008", name: "Item description text" },
    ],
    example: "IMD+F++:::Industrial widget size M'",
    usedIn: ["ORDERS", "INVOIC", "ORDRSP"],
  },
  {
    tag: "QTY",
    standard: "EDIFACT",
    name: "Quantity",
    purpose:
      "Any quantity with a qualifier: 21 ordered, 12 despatched, 47 invoiced, 113 to-be-delivered. Third component is the unit of measure (PCE, KGM, MTR...).",
    keyElements: [
      { ref: "C186.6063", name: "Quantity qualifier", notes: "21 ordered, 12 despatched, 47 invoiced" },
      { ref: "C186.6060", name: "Quantity value" },
      { ref: "C186.6411", name: "Unit of measure", notes: "PCE, KGM, LTR, MTR" },
    ],
    example: "QTY+21:48:PCE'",
    usedIn: ["ORDERS", "INVOIC", "DESADV", "ORDRSP"],
  },
  {
    tag: "PRI",
    standard: "EDIFACT",
    name: "Price Details",
    purpose:
      "Unit price for the line: AAA = calculation net (after discounts), AAB = calculation gross. Optionally price basis and unit.",
    keyElements: [
      { ref: "C509.5125", name: "Price qualifier", notes: "AAA net, AAB gross" },
      { ref: "C509.5118", name: "Price amount" },
    ],
    example: "PRI+AAA:12.5'",
    usedIn: ["ORDERS", "INVOIC", "ORDRSP"],
  },
  {
    tag: "MOA",
    standard: "EDIFACT",
    name: "Monetary Amount",
    purpose:
      "Any monetary amount with a qualifier: 203 line amount, 79 total line items, 125 taxable amount, 124 tax amount, 128 total incl. tax, 9 amount due.",
    keyElements: [
      { ref: "C516.5025", name: "Amount qualifier", notes: "203 line, 79 lines total, 124 tax, 128 grand total" },
      { ref: "C516.5004", name: "Amount value" },
    ],
    example: "MOA+203:600'",
    usedIn: ["INVOIC", "ORDERS", "REMADV"],
  },
  {
    tag: "CUX",
    standard: "EDIFACT",
    name: "Currencies",
    purpose:
      "Declares the currency for the monetary amounts: qualifier 2 = reference currency, ISO 4217 code, and usage 9 = order currency / 4 = invoicing currency.",
    keyElements: [
      { ref: "C504.6347", name: "Currency usage qualifier", notes: "2 reference currency" },
      { ref: "C504.6345", name: "Currency code", notes: "ISO 4217, e.g. EUR" },
      { ref: "C504.6343", name: "Currency qualifier", notes: "9 order currency, 4 invoicing currency" },
    ],
    example: "CUX+2:EUR:9'",
    usedIn: ["ORDERS", "INVOIC"],
  },
  {
    tag: "RFF",
    standard: "EDIFACT",
    name: "Reference",
    purpose:
      "Cross-references another document or number: ON order number, IV invoice number, DQ despatch note, CT contract, VN vendor order number.",
    keyElements: [
      { ref: "C506.1153", name: "Reference qualifier", notes: "ON, IV, DQ, CT, VN" },
      { ref: "C506.1154", name: "Reference number" },
    ],
    example: "RFF+ON:PO-2026-0042'",
    usedIn: ["INVOIC", "DESADV", "ORDRSP"],
  },
  {
    tag: "FTX",
    standard: "EDIFACT",
    name: "Free Text",
    purpose:
      "Free-form or coded text: AAI general information, DEL delivery instructions, PUR purchasing note. Use sparingly — free text defeats automation.",
    keyElements: [
      { ref: "4451", name: "Text subject qualifier", notes: "AAI general, DEL delivery" },
      { ref: "C108.4440", name: "Text value(s)" },
    ],
    example: "FTX+DEL+++Deliver to dock 4 - morning slot'",
    usedIn: ["ORDERS", "INVOIC", "DESADV"],
  },
  {
    tag: "CTA",
    standard: "EDIFACT",
    name: "Contact Information",
    purpose: "Names a contact for the party or document: OC order contact, PD purchasing contact, AD accounting.",
    keyElements: [
      { ref: "3139", name: "Contact function", notes: "OC order contact, PD purchasing" },
      { ref: "C056.3412", name: "Contact name" },
    ],
    example: "CTA+OC+:Jane Smith'",
    usedIn: ["ORDERS", "INVOIC"],
  },
  {
    tag: "COM",
    standard: "EDIFACT",
    name: "Communication Contact",
    purpose: "Communication channel for the preceding CTA: TE telephone, EM e-mail, FX fax.",
    keyElements: [
      { ref: "C076.3148", name: "Communication number" },
      { ref: "C076.3155", name: "Channel qualifier", notes: "TE, EM, FX" },
    ],
    example: "COM+jane.smith@acme.example:EM'",
    usedIn: ["ORDERS", "INVOIC"],
  },
  {
    tag: "TDT",
    standard: "EDIFACT",
    name: "Details of Transport",
    purpose:
      "Describes a transport stage: qualifier 20 = main carriage, mode of transport (30 = road), carrier identification.",
    keyElements: [
      { ref: "8051", name: "Transport stage qualifier", notes: "20 main carriage" },
      { ref: "C220.8067", name: "Mode of transport", notes: "30 road, 40 air, 10 maritime" },
    ],
    example: "TDT+20++30+31'",
    usedIn: ["DESADV", "ORDERS"],
  },
  {
    tag: "LOC",
    standard: "EDIFACT",
    name: "Place/Location Identification",
    purpose: "Identifies a location by qualifier: 7 place of delivery, 9 place of loading, 11 place of discharge.",
    keyElements: [
      { ref: "3227", name: "Location qualifier", notes: "7 delivery, 9 loading" },
      { ref: "C517.3225", name: "Location code", notes: "often a GLN or UN/LOCODE" },
    ],
    example: "LOC+7+5450534000109::9'",
    usedIn: ["DESADV", "ORDERS", "IFTMIN"],
  },
  {
    tag: "TOD",
    standard: "EDIFACT",
    name: "Terms of Delivery or Transport",
    purpose: "Delivery terms, typically Incoterms: 6 = delivery condition, coded value like DDP, EXW, FCA.",
    keyElements: [
      { ref: "4055", name: "Terms of delivery function", notes: "6 delivery condition" },
      { ref: "C100.4053", name: "Terms code", notes: "Incoterms: DDP, EXW, FCA, CIF" },
    ],
    example: "TOD+6++DDP'",
    usedIn: ["ORDERS", "DESADV"],
  },
  {
    tag: "PAC",
    standard: "EDIFACT",
    name: "Package",
    purpose: "Number and type of packages: CT carton, PX pallet, BX box (UN/ECE rec 21 codes).",
    keyElements: [
      { ref: "7224", name: "Number of packages" },
      { ref: "C202.7065", name: "Package type", notes: "CT carton, PX pallet" },
    ],
    example: "PAC+2++CT'",
    usedIn: ["DESADV"],
  },
  {
    tag: "PCI",
    standard: "EDIFACT",
    name: "Package Identification",
    purpose: "How packages are marked: qualifier 33E = marked with serial shipping container code (SSCC).",
    keyElements: [{ ref: "4233", name: "Marking instructions", notes: "33E SSCC marking" }],
    example: "PCI+33E'",
    usedIn: ["DESADV"],
  },
  {
    tag: "MEA",
    standard: "EDIFACT",
    name: "Measurements",
    purpose: "Physical measurements: AAE gross weight, AAA net weight, with unit (KGM, MTR).",
    keyElements: [
      { ref: "6311", name: "Measurement purpose", notes: "AAE dimensions/weight" },
      { ref: "C502.6313", name: "Measured attribute", notes: "AAB gross weight, AAA net" },
      { ref: "C174.6411", name: "Unit", notes: "KGM, MTR, LTR" },
    ],
    example: "MEA+AAE+AAB+KGM:124.5'",
    usedIn: ["DESADV"],
  },
  {
    tag: "CPS",
    standard: "EDIFACT",
    name: "Consignment Packing Sequence",
    purpose:
      "Builds the packing hierarchy of a despatch advice: each CPS node (shipment → pallet → carton) owns the PAC/LIN segments that follow, with a parent pointer to nest levels.",
    keyElements: [
      { ref: "7164", name: "Hierarchical id" },
      { ref: "7166", name: "Parent hierarchical id" },
    ],
    example: "CPS+2+1'",
    usedIn: ["DESADV"],
  },
  {
    tag: "GIN",
    standard: "EDIFACT",
    name: "Goods Identity Number",
    purpose:
      "Serial-level identification: BJ = serial shipping container code (SSCC), BN = serial number, BX = batch number.",
    keyElements: [
      { ref: "7405", name: "Identity number qualifier", notes: "BJ SSCC, BN serial, BX batch" },
      { ref: "C208.7402", name: "Identity number" },
    ],
    example: "GIN+BJ+340123450000000017'",
    usedIn: ["DESADV"],
  },
  {
    tag: "ALC",
    standard: "EDIFACT",
    name: "Allowance or Charge",
    purpose:
      "Declares a discount (A = allowance) or surcharge (C = charge) at header or line level, detailed by following PCD/MOA segments.",
    keyElements: [
      { ref: "5463", name: "Allowance/charge qualifier", notes: "A allowance, C charge" },
      { ref: "C214.7161", name: "Special service code", notes: "DI discount, FC freight charge" },
    ],
    example: "ALC+A++++DI'",
    usedIn: ["INVOIC", "ORDERS"],
  },
  {
    tag: "PCD",
    standard: "EDIFACT",
    name: "Percentage Details",
    purpose: "Percentage tied to the preceding ALC or PAT: 3 = allowance/charge percentage, 12 = discount.",
    keyElements: [
      { ref: "C501.5245", name: "Percentage qualifier", notes: "3 allowance/charge" },
      { ref: "C501.5482", name: "Percentage value" },
    ],
    example: "PCD+3:2.5'",
    usedIn: ["INVOIC", "ORDERS"],
  },
  {
    tag: "PAT",
    standard: "EDIFACT",
    name: "Payment Terms Basis",
    purpose:
      "Payment terms: type 1 = basic, then terms in composite C112 (e.g. 5:3:D:30 = 30 days after invoice date). Followed by PCD for early-payment discount.",
    keyElements: [
      { ref: "4279", name: "Payment terms type", notes: "1 basic, 3 fixed date" },
      { ref: "C112", name: "Terms time information", notes: "e.g. 5:3:D:30 = due 30 days after invoice" },
    ],
    example: "PAT+1++5:3:D:30'",
    usedIn: ["INVOIC"],
  },
  {
    tag: "TAX",
    standard: "EDIFACT",
    name: "Duty/Tax/Fee Details",
    purpose: "Tax information: qualifier 7 = tax, type VAT, and the rate in composite C243 (5th component).",
    keyElements: [
      { ref: "5283", name: "Duty/tax function", notes: "7 tax" },
      { ref: "C241.5153", name: "Tax type", notes: "VAT, GST" },
      { ref: "C243.5278", name: "Tax rate percentage" },
    ],
    example: "TAX+7+VAT+++:::21'",
    usedIn: ["INVOIC"],
  },
  {
    tag: "CNT",
    standard: "EDIFACT",
    name: "Control Total",
    purpose:
      "Application-level checksum in the summary section: 2 = number of line items in the message. Cheap insurance against dropped lines.",
    keyElements: [
      { ref: "C270.6069", name: "Control qualifier", notes: "2 = number of lines" },
      { ref: "C270.6066", name: "Control value" },
    ],
    example: "CNT+2:2'",
    usedIn: ["ORDERS", "INVOIC", "DESADV"],
  },

  // =========================================================================
  // X12 — envelope segments
  // =========================================================================
  {
    tag: "ISA",
    standard: "X12",
    name: "Interchange Control Header",
    purpose:
      "Opens the interchange. The only fixed-width segment in X12 (16 elements): sender/receiver ids (15 chars, space-padded), date/time, version, a 9-digit control number echoed by IEA, usage (P/T), and — structurally — it defines the delimiters: element separator is the 4th character, ISA16 is the component separator, and the character after ISA16 is the segment terminator.",
    keyElements: [
      { ref: "ISA05/06", name: "Sender qualifier + id", notes: "ZZ mutually defined, 01 DUNS, 14 GLN" },
      { ref: "ISA07/08", name: "Receiver qualifier + id" },
      { ref: "ISA13", name: "Interchange control number", notes: "must match IEA02" },
      { ref: "ISA15", name: "Usage indicator", notes: "P production, T test" },
      { ref: "ISA16", name: "Component element separator" },
    ],
    example: "ISA*00*          *00*          *ZZ*ACMECORP       *ZZ*GLOBEXSUP      *260715*0930*U*00401*000000042*0*P*>~",
    usedIn: ["all interchanges"],
  },
  {
    tag: "IEA",
    standard: "X12",
    name: "Interchange Control Trailer",
    purpose:
      "Closes the interchange: number of functional groups included and the ISA13 control number repeated for integrity checking.",
    keyElements: [
      { ref: "IEA01", name: "Number of included functional groups" },
      { ref: "IEA02", name: "Interchange control number", notes: "must equal ISA13" },
    ],
    example: "IEA*1*000000042~",
    usedIn: ["all interchanges"],
  },
  {
    tag: "GS",
    standard: "X12",
    name: "Functional Group Header",
    purpose:
      "Groups transaction sets of the same kind: functional id (PO = purchase orders, IN = invoices, SH = ship notices, FA = acknowledgments), application sender/receiver, group control number echoed by GE, and the version (e.g. 004010).",
    keyElements: [
      { ref: "GS01", name: "Functional identifier code", notes: "PO, IN, SH, FA" },
      { ref: "GS06", name: "Group control number", notes: "must match GE02" },
      { ref: "GS08", name: "Version/release code", notes: "e.g. 004010, 005010" },
    ],
    example: "GS*PO*ACMECORP*GLOBEXSUP*20260715*0930*42*X*004010~",
    usedIn: ["all interchanges"],
  },
  {
    tag: "GE",
    standard: "X12",
    name: "Functional Group Trailer",
    purpose: "Closes a functional group: number of transaction sets included and the GS06 control number repeated.",
    keyElements: [
      { ref: "GE01", name: "Number of transaction sets included" },
      { ref: "GE02", name: "Group control number", notes: "must equal GS06" },
    ],
    example: "GE*1*42~",
    usedIn: ["all interchanges"],
  },
  {
    tag: "ST",
    standard: "X12",
    name: "Transaction Set Header",
    purpose:
      "Opens one transaction set: the transaction id (850 purchase order, 810 invoice, 856 ship notice, 997 acknowledgment) and a control number echoed by SE.",
    keyElements: [
      { ref: "ST01", name: "Transaction set identifier", notes: "850, 810, 856, 997" },
      { ref: "ST02", name: "Transaction set control number", notes: "must match SE02" },
    ],
    example: "ST*850*0001~",
    usedIn: ["all transactions"],
  },
  {
    tag: "SE",
    standard: "X12",
    name: "Transaction Set Trailer",
    purpose:
      "Closes one transaction set: total segment count (ST and SE included) and the ST02 control number repeated — the message-level integrity check.",
    keyElements: [
      { ref: "SE01", name: "Number of included segments", notes: "ST and SE included" },
      { ref: "SE02", name: "Transaction set control number", notes: "must equal ST02" },
    ],
    example: "SE*14*0001~",
    usedIn: ["all transactions"],
  },

  // =========================================================================
  // X12 — business segments
  // =========================================================================
  {
    tag: "BEG",
    standard: "X12",
    name: "Beginning Segment for Purchase Order",
    purpose:
      "Opens an 850: transaction purpose (00 = original), order type (NE = new order), the purchase order number and order date.",
    keyElements: [
      { ref: "BEG01", name: "Transaction set purpose", notes: "00 original, 01 cancellation" },
      { ref: "BEG02", name: "Purchase order type", notes: "NE new order, SA stand-alone" },
      { ref: "BEG03", name: "Purchase order number" },
      { ref: "BEG05", name: "Order date", notes: "CCYYMMDD" },
    ],
    example: "BEG*00*NE*PO-2026-0042**20260715~",
    usedIn: ["850"],
  },
  {
    tag: "BSN",
    standard: "X12",
    name: "Beginning Segment for Ship Notice",
    purpose: "Opens an 856 ASN: purpose code, shipment identification number, and shipment date/time.",
    keyElements: [
      { ref: "BSN01", name: "Transaction set purpose", notes: "00 original" },
      { ref: "BSN02", name: "Shipment identification" },
      { ref: "BSN03/04", name: "Shipment date and time" },
    ],
    example: "BSN*00*DES-2026-0107*20260728*1405~",
    usedIn: ["856"],
  },
  {
    tag: "BIG",
    standard: "X12",
    name: "Beginning Segment for Invoice",
    purpose: "Opens an 810: invoice date and number, plus the purchase order date and number being invoiced.",
    keyElements: [
      { ref: "BIG01", name: "Invoice date", notes: "CCYYMMDD" },
      { ref: "BIG02", name: "Invoice number" },
      { ref: "BIG04", name: "Purchase order number" },
    ],
    example: "BIG*20260805*INV-2026-0233**PO-2026-0042~",
    usedIn: ["810"],
  },
  {
    tag: "REF",
    standard: "X12",
    name: "Reference Identification",
    purpose: "Any cross-reference: DP department, BM bill of lading, PO purchase order, VN vendor order number.",
    keyElements: [
      { ref: "REF01", name: "Reference qualifier", notes: "BM, DP, PO, VN" },
      { ref: "REF02", name: "Reference value" },
    ],
    example: "REF*BM*BOL-88231~",
    usedIn: ["850", "856", "810"],
  },
  {
    tag: "PER",
    standard: "X12",
    name: "Administrative Communications Contact",
    purpose: "A contact person and how to reach them: BD buyer contact, IC information contact; TE telephone, EM e-mail.",
    keyElements: [
      { ref: "PER01", name: "Contact function", notes: "BD buyer, IC information" },
      { ref: "PER02", name: "Contact name" },
      { ref: "PER03/04", name: "Channel qualifier + number", notes: "TE, EM, FX" },
    ],
    example: "PER*BD*Jane Smith*TE*555-0100~",
    usedIn: ["850", "810"],
  },
  {
    tag: "N1",
    standard: "X12",
    name: "Party Identification",
    purpose:
      "Names a party by qualifier: ST ship-to, BT bill-to, SF ship-from, VN vendor. Prefer a coded id (N103 = 92 assigned by buyer, 1 DUNS, UL GLN) over the free-text name.",
    keyElements: [
      { ref: "N101", name: "Entity identifier", notes: "ST, BT, SF, VN" },
      { ref: "N102", name: "Name" },
      { ref: "N103/04", name: "Id qualifier + code", notes: "92 buyer-assigned, 1 DUNS, UL GLN" },
    ],
    example: "N1*ST*ACME Corp Distribution Center*92*DC-04~",
    usedIn: ["850", "856", "810"],
  },
  {
    tag: "N3",
    standard: "X12",
    name: "Party Location (Address)",
    purpose: "Street address line(s) for the preceding N1 party.",
    keyElements: [{ ref: "N301", name: "Address information" }],
    example: "N3*100 Industrial Way~",
    usedIn: ["850", "856", "810"],
  },
  {
    tag: "N4",
    standard: "X12",
    name: "Geographic Location",
    purpose: "City, state/province, postal code and country for the preceding N1 party.",
    keyElements: [
      { ref: "N401", name: "City" },
      { ref: "N402", name: "State/province" },
      { ref: "N403", name: "Postal code" },
      { ref: "N404", name: "Country code" },
    ],
    example: "N4*Springfield*IL*62704*US~",
    usedIn: ["850", "856", "810"],
  },
  {
    tag: "PO1",
    standard: "X12",
    name: "Baseline Item Data",
    purpose:
      "One purchase order line: line number, quantity, unit, unit price, and product ids as qualifier/value pairs (EN EAN/GTIN, VP vendor part, BP buyer part, UP UPC).",
    keyElements: [
      { ref: "PO101", name: "Line number" },
      { ref: "PO102", name: "Quantity ordered" },
      { ref: "PO103", name: "Unit of measure", notes: "EA, CA, LB" },
      { ref: "PO104", name: "Unit price" },
      { ref: "PO106+", name: "Product id qualifier/value pairs", notes: "EN, VP, BP, UP" },
    ],
    example: "PO1*1*48*EA*12.5**EN*8718123400011~",
    usedIn: ["850"],
  },
  {
    tag: "IT1",
    standard: "X12",
    name: "Baseline Item Data (Invoice)",
    purpose: "One invoice line, mirroring PO1: quantity invoiced, unit, unit price and product identifiers.",
    keyElements: [
      { ref: "IT102", name: "Quantity invoiced" },
      { ref: "IT103", name: "Unit of measure" },
      { ref: "IT104", name: "Unit price" },
      { ref: "IT106+", name: "Product id qualifier/value pairs" },
    ],
    example: "IT1*1*48*EA*12.5**EN*8718123400011~",
    usedIn: ["810"],
  },
  {
    tag: "PID",
    standard: "X12",
    name: "Product/Item Description",
    purpose: 'Describes the item, usually free-form: PID01 = "F", description in PID05.',
    keyElements: [
      { ref: "PID01", name: "Item description type", notes: "F free-form, S structured" },
      { ref: "PID05", name: "Description" },
    ],
    example: "PID*F****Industrial widget size M~",
    usedIn: ["850", "856", "810"],
  },
  {
    tag: "DTM",
    standard: "X12",
    name: "Date/Time Reference",
    purpose:
      "Qualified dates: 002 requested delivery, 011 shipped, 017 estimated delivery, 035 delivered. Same role as the EDIFACT DTM, different code lists.",
    keyElements: [
      { ref: "DTM01", name: "Date qualifier", notes: "002 delivery requested, 011 shipped" },
      { ref: "DTM02", name: "Date", notes: "CCYYMMDD" },
    ],
    example: "DTM*002*20260801~",
    usedIn: ["850", "856", "810"],
  },
  {
    tag: "TD1",
    standard: "X12",
    name: "Carrier Details (Quantity and Weight)",
    purpose: "Packaging and weight for the shipment: packaging code (CTN carton), lading quantity, weight and unit.",
    keyElements: [
      { ref: "TD101", name: "Packaging code", notes: "CTN25, PLT" },
      { ref: "TD102", name: "Lading quantity" },
      { ref: "TD106/07", name: "Weight qualifier + weight" },
    ],
    example: "TD1*CTN*2~",
    usedIn: ["856"],
  },
  {
    tag: "TD5",
    standard: "X12",
    name: "Carrier Details (Routing)",
    purpose: "Routing and carrier: routing sequence, id qualifier (2 = SCAC), carrier code, transport method (M motor).",
    keyElements: [
      { ref: "TD502", name: "Id code qualifier", notes: "2 = SCAC" },
      { ref: "TD503", name: "Carrier code", notes: "SCAC, e.g. FEDX" },
      { ref: "TD504", name: "Transportation method", notes: "M motor, A air" },
    ],
    example: "TD5*B*2*FEDX*M~",
    usedIn: ["856", "850"],
  },
  {
    tag: "HL",
    standard: "X12",
    name: "Hierarchical Level",
    purpose:
      "Backbone of the 856 ASN: builds the shipment → order → (tare/pack) → item tree. Each HL has an id, a parent id, and a level code (S shipment, O order, T tare, P pack, I item).",
    keyElements: [
      { ref: "HL01", name: "Hierarchical id number" },
      { ref: "HL02", name: "Parent id number" },
      { ref: "HL03", name: "Level code", notes: "S, O, T, P, I" },
    ],
    example: "HL*3*2*I~",
    usedIn: ["856"],
  },
  {
    tag: "LIN",
    standard: "X12",
    name: "Item Identification",
    purpose:
      "Product identification as qualifier/value pairs (EN EAN/GTIN, VP vendor part, LT lot). In the 856 it identifies the item at an HL item level. Same tag as the EDIFACT LIN, different structure.",
    keyElements: [
      { ref: "LIN02", name: "Product id qualifier", notes: "EN, VP, UP, LT" },
      { ref: "LIN03", name: "Product id" },
    ],
    example: "LIN**EN*8718123400011~",
    usedIn: ["856", "810"],
  },
  {
    tag: "SN1",
    standard: "X12",
    name: "Item Detail (Shipment)",
    purpose: "Quantity shipped for the item at this HL level, with unit of measure.",
    keyElements: [
      { ref: "SN102", name: "Number of units shipped" },
      { ref: "SN103", name: "Unit of measure", notes: "EA, CA" },
    ],
    example: "SN1**48*EA~",
    usedIn: ["856"],
  },
  {
    tag: "PRF",
    standard: "X12",
    name: "Purchase Order Reference",
    purpose: "Links an 856 order level (HL*O) back to the purchase order being fulfilled.",
    keyElements: [
      { ref: "PRF01", name: "Purchase order number" },
      { ref: "PRF04", name: "Order date", notes: "CCYYMMDD" },
    ],
    example: "PRF*PO-2026-0042~",
    usedIn: ["856"],
  },
  {
    tag: "CTT",
    standard: "X12",
    name: "Transaction Totals",
    purpose:
      "Summary control: number of line items (850: PO1 count; 856: HL count). Optional hash total in CTT02. Cheap protection against dropped lines.",
    keyElements: [
      { ref: "CTT01", name: "Number of line items" },
      { ref: "CTT02", name: "Hash total", notes: "optional" },
    ],
    example: "CTT*2~",
    usedIn: ["850", "856", "810"],
  },
  {
    tag: "TDS",
    standard: "X12",
    name: "Total Monetary Value Summary",
    purpose: "Invoice totals in implied 2-decimal format: TDS01 = total invoice amount (72600 = 726.00).",
    keyElements: [{ ref: "TDS01", name: "Total invoice amount", notes: "implied 2 decimals: 72600 = 726.00" }],
    example: "TDS*72600~",
    usedIn: ["810"],
  },
  {
    tag: "AK1",
    standard: "X12",
    name: "Functional Group Response Header",
    purpose: "In a 997, identifies the functional group being acknowledged: its functional id code and control number.",
    keyElements: [
      { ref: "AK101", name: "Functional id code of the acknowledged group", notes: "PO, IN, SH" },
      { ref: "AK102", name: "Group control number being acknowledged" },
    ],
    example: "AK1*PO*42~",
    usedIn: ["997"],
  },
  {
    tag: "AK9",
    standard: "X12",
    name: "Functional Group Response Trailer",
    purpose:
      "In a 997, the verdict: A accepted, E accepted with errors, R rejected — plus counts of included/received/accepted transaction sets.",
    keyElements: [
      { ref: "AK901", name: "Acknowledgment code", notes: "A, E, P, R" },
      { ref: "AK902-04", name: "Included / received / accepted counts" },
    ],
    example: "AK9*A*1*1*1~",
    usedIn: ["997"],
  },
];

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/** Case-insensitive lookup. Returns every entry matching the tag (a tag like DTM or LIN exists in both standards). */
export function explainSegment(tag: string, standard?: DictionaryStandard): SegmentInfo[] {
  const wanted = tag.trim().toUpperCase();
  return SEGMENTS.filter(
    (s) => s.tag === wanted && (standard === undefined || s.standard === standard),
  );
}

/** Suggestions for unknown tags: same first letter or one-edit-away tags. */
export function suggestTags(tag: string): string[] {
  const wanted = tag.trim().toUpperCase();
  const all = [...new Set(SEGMENTS.map((s) => s.tag))];
  const scored = all
    .map((candidate) => ({ candidate, distance: editDistance(wanted, candidate) }))
    .filter(({ distance }) => distance <= 1)
    .sort((a, b) => a.distance - b.distance)
    .map(({ candidate }) => candidate);
  return scored.slice(0, 5);
}

function editDistance(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) (dp[i] as number[])[0] = i;
  for (let j = 0; j <= b.length; j++) (dp[0] as number[])[j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      (dp[i] as number[])[j] = Math.min(
        (dp[i - 1] as number[])[j]! + 1,
        (dp[i] as number[])[j - 1]! + 1,
        (dp[i - 1] as number[])[j - 1]! + cost,
      );
    }
  }
  return (dp[a.length] as number[])[b.length]!;
}
