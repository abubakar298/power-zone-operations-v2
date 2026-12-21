import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AdditionalItemIdField, AdditionalItemIdList, catalogueFill, findCatalogueEntry, type CatalogueEntry,
} from "../web/components/AdditionalItemIdField.js";

// User, 21 Dec 2026: the C&I "Revise Quotation" window showed no Item ID drop-down for additional items,
// while the new-quotation form did. Every additional item form now uses one shared field and list.
const catalogue: CatalogueEntry[] = [
  { item_id: "CH-ATS-01", payload: { commercialDescription: "ATS panel", technicalDescription: "400 A ATS", unit: "No." } },
  { item_id: "CH-SS-01", payload: { commercialDescription: "Seamless switch", unit: "Nos" } },
];

test("Additional item Item ID: the drop-down lists every catalogue item", () => {
  const html = renderToStaticMarkup(createElement(AdditionalItemIdList, { id: "ids", catalogue }));
  assert.match(html, /<datalist id="ids">/);
  assert.match(html, /<option value="CH-ATS-01">ATS panel<\/option>/);
  assert.match(html, /<option value="CH-SS-01">Seamless switch<\/option>/);
});

test("Additional item Item ID: the field points at the list and keeps the old hints", () => {
  const field = (value: string | undefined, notFoundHint?: string) => renderToStaticMarkup(createElement(AdditionalItemIdField, {
    listId: "ids", catalogue, value, ariaLabel: "Additional item 1 Item ID", scope: "this proposal", notFoundHint, onChange: () => {},
  }));
  assert.match(field(undefined), /list="ids"/);
  assert.match(field(undefined), /placeholder="Existing or new Item ID"/);
  assert.match(field(undefined), /Optional\. Pick an Item ID from the Items database or type a new one\./);
  assert.match(field(" CH-ATS-01 "), /Found in the Items database\. Changes here apply to this proposal only\./);
  assert.match(field("NEW-1"), /Not in the Items database: kept in this proposal only\./);
  assert.match(field("NEW-1", "Direct sale hint"), /Direct sale hint/);
});

test("Additional item Item ID: picking a catalogue item fills description, specification and unit", () => {
  assert.deepEqual(catalogueFill(findCatalogueEntry(catalogue, "CH-ATS-01"), { description: "Additional item", unit: "LS" }),
    { description: "ATS panel", specification: "400 A ATS", unit: "No." });
  assert.deepEqual(catalogueFill(findCatalogueEntry(catalogue, "CH-SS-01"), { description: "x", unit: "LS" }),
    { description: "Seamless switch", specification: "", unit: "Nos" });
  assert.deepEqual(catalogueFill(findCatalogueEntry(catalogue, "NEW-1"), { description: "x", unit: "LS" }), {});
  assert.equal(findCatalogueEntry(catalogue, ""), undefined);
});

test("Additional item Item ID: no form builds its own drop-down (so new and revise forms cannot drift)", () => {
  const files: string[] = [];
  const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.tsx?$/.test(name)) files.push(path); } };
  walk("web");
  // DirectProductFields has its own "Added row (Item ID)" for Direct Product Sale document rows: not an additional item.
  const own = files.filter((f) => !/(AdditionalItemIdField|DirectProductFields)\.tsx$/.test(f) && readFileSync(f, "utf8").includes("Existing or new Item ID"));
  assert.deepEqual(own, [], "Use AdditionalItemIdField instead of a hand-made Item ID box");
  // The C&I screen is opened from dashboard cards with masters={{ customers: [] }}: it must load the catalogue itself.
  assert.match(readFileSync("web/pages/CniProposals.tsx", "utf8"), /useCatalogueEntries\(masters\)/);
});
