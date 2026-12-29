# mcp-edi

**Ask Claude why a trading partner refused your EDI file, and get the segment, the position and the reason.**

An [MCP](https://modelcontextprotocol.io) server that checks EDIFACT, ANSI X12 and cXML the way an EDI analyst does. The model does the talking; the checks are plain code, so counters, dates, check digits and totals are computed, not guessed.

![CI](https://github.com/MaestroMed/mcp-edi/actions/workflows/ci.yml/badge.svg)
![Node](https://img.shields.io/badge/node-%E2%89%A522-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

## What it finds

This order looks fine at first sight ([samples/broken/orders.edi](samples/broken/orders.edi)). `validate_message` returns:

| Position | Finding |
|---|---|
| 5 | `DTM` value `20260231` is not a real date |
| 13 | `IMD` is misplaced: UN/EDIFACT D.96A ORDERS does not allow it after `QTY` |
| 15 | Item `8718123400023` is not a valid GTIN: its check digit is wrong |
| 20 | `CNT+2` declares 3 lines, the message contains 2 |
| 21 | `UNT` declares 19 segments, the message contains 20 |

And this is a PunchOut session where the cart never reaches the requisition ([samples/broken](samples/broken)). Each document looks plausible; `check_punchout_session` compares them:

- the cart returns a `BuyerCookie` that differs from the one the session was opened with;
- `From` and `To` were not swapped on the way back;
- the purchase order drops the `SupplierPartAuxiliaryID` of the cart, so the supplier cannot find the configuration;
- the price changed between cart and order;
- the cart carries a `SharedSecret` although it travels through the user's browser.

## Install

Needs Node.js 22 or later.

**Claude Code**

```bash
claude mcp add edi -- npx -y github:MaestroMed/mcp-edi
```

**Claude Desktop** and other clients: add this to the MCP configuration, then restart.

```json
{
  "mcpServers": {
    "edi": {
      "command": "npx",
      "args": ["-y", "github:MaestroMed/mcp-edi"]
    }
  }
}
```

To let it read files from one folder instead of pasting them, add `"--allow-dir", "/path/to/edi-files"` to `args`. Without that option it reads no file at all.

## Tools

| Tool | What it does |
|---|---|
| `validate_message` | Detects the standard and lists errors and warnings with segment, position, expected and found. Also says what it did **not** check. |
| `check_punchout_session` | Compares the cXML documents of one PunchOut session: setup request, response, returned cart, purchase order. |
| `create_acknowledgement` | Writes the X12 997 or EDIFACT CONTRL for a received interchange. Returned as text, never sent. |
| `parse_edifact` `parse_x12` `parse_cxml` | Raw message to compact JSON, with paging for long files. `SharedSecret` values are never returned. |
| `explain_segment` | What a segment is for, with an example, plus its official layout in the UN/EDIFACT directory you name. |
| `generate_edifact` | A valid ORDERS D.96A from a simple JSON order, for tests. |

## What is checked, and what is not

| | Checked | Not checked |
|---|---|---|
| **EDIFACT** | Envelopes (`UNB`, `UNG`, `UNH`), counters, references. Segment order, mandatory data, repetitions, types and lengths against the official UN directory. | Code list values. Directories and messages that are not bundled get the envelope and content checks only. |
| **X12** | Envelopes (`ISA`, `GS`, `ST`), fixed ISA widths, control numbers, key mandatory elements, `HL` hierarchy, order and invoice totals. | Segment order, repetitions and code lists: the X12 guides are licensed and cannot be bundled. |
| **cXML** | Credentials, mandatory fields, amounts, currencies, totals, and the four steps of a PunchOut session. | The full DTD. |
| **All** | Real dates, numbers, GTIN, GLN and SSCC check digits, line counts. | **Your partner's own implementation guide.** A message can be valid here and still be refused by a partner who wants more. |

Bundled UN/EDIFACT directories: D.96A, D.97A, D.99B, D.00B, D.01B, D.02B, D.05A, D.08A, D.10A, D.13B, D.16B, D.18B, D.20B, D.21B, D.24A.
Bundled messages: APERAK, DELFOR, DELJIT, DESADV, IFTMIN, IFTSTA, INVOIC, INVRPT, ORDERS, ORDRSP, PRICAT, RECADV, REMADV, SLSRPT.

## Your data

The server runs on your machine, opens no network connection and writes no file. The text of a message does go through the AI model you use, like anything else in the conversation: remove personal data first if your agreement with the model provider does not cover it.

## Development

```bash
npm install     # also builds
npm test        # unit tests, every sample, planted faults, file access
npm run smoke   # starts the built server and talks MCP to it
```

- The parsers are written by hand; the only runtime dependencies are the official MCP SDK and zod.
- `samples/` holds fictional messages that must validate without a single warning, and `samples/broken/` the same ones with planted faults that must all be found.
- `src/data/` is generated from the public [UNECE directories](https://unece.org/trade/uncefact/unedifact/download) by `npm run structures -- <folder>`.

Found a message it misreads? Open an issue with an anonymised extract.

## License

[MIT](LICENSE) — Mehdi Nafaa. UN/EDIFACT directories © United Nations Economic Commission for Europe.
