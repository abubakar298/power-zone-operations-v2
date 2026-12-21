import { useEffect, useState } from "react";
import { api } from "../api.js";

/** An Item ID database entry, as `/masters` lists it under `catalogue`. */
export type CatalogueEntry = { item_id: string; payload: { commercialDescription?: string; technicalDescription?: string; unit?: string } };

/** The Item ID suggestions for additional items. Every additional item form reads them here, so a screen
 * opened without the Items database (e.g. the C&I revise window from a dashboard card, which gets
 * `masters={{ customers: [] }}`) loads it itself instead of quietly showing no drop-down (user, 21 Dec 2026). */
export function useCatalogueEntries(masters: { catalogue?: CatalogueEntry[] } | undefined): CatalogueEntry[] {
  const given = masters?.catalogue;
  const [loaded, setLoaded] = useState<CatalogueEntry[]>();
  useEffect(() => {
    if (given || loaded) return;
    let live = true;
    api<{ catalogue?: CatalogueEntry[] }>("/masters")
      .then((m) => { if (live) setLoaded(m.catalogue ?? []); })
      .catch(() => { if (live) setLoaded([]); });
    return () => { live = false; };
  }, [given, loaded]);
  return given ?? loaded ?? [];
}

export const findCatalogueEntry = (catalogue: CatalogueEntry[], itemId: string | undefined) =>
  itemId?.trim() ? catalogue.find((i) => i.item_id === itemId.trim()) : undefined;

/** The fields an Item ID from the Items database fills in. Every field stays editable afterwards and the
 * database itself is never changed. */
export function catalogueFill(stock: CatalogueEntry | undefined, current: { description?: string; unit?: string }) {
  if (!stock) return {};
  return {
    description: stock.payload.commercialDescription || current.description || "",
    specification: stock.payload.technicalDescription || "",
    unit: (stock.payload.unit || current.unit || "").slice(0, 20),
  };
}

/** The drop-down list itself: render once per form, then point each Item ID box at `id`. */
export function AdditionalItemIdList({ id, catalogue }: { id: string; catalogue: CatalogueEntry[] }) {
  return (
    <datalist id={id}>
      {catalogue.map((i) => (
        <option key={i.item_id} value={i.item_id}>{i.payload.commercialDescription}</option>
      ))}
    </datalist>
  );
}

/** One additional item's Item ID box with its drop-down and hint: the same on BOQ and C&I forms. */
export function AdditionalItemIdField({
  listId, catalogue, value, ariaLabel, scope, notFoundHint, onChange,
}: {
  listId: string;
  catalogue: CatalogueEntry[];
  value: string | undefined;
  ariaLabel: string;
  /** "this BOQ" or "this proposal". */
  scope: string;
  notFoundHint?: string;
  onChange: (itemId: string, stock: CatalogueEntry | undefined) => void;
}) {
  return (
    <label>
      Additional item Item ID
      <input
        aria-label={ariaLabel}
        list={listId}
        value={value ?? ""}
        maxLength={100}
        placeholder="Existing or new Item ID"
        onChange={(e) => onChange(e.target.value, findCatalogueEntry(catalogue, e.target.value))}
      />
      <small>
        {!value?.trim()
          ? "Optional. Pick an Item ID from the Items database or type a new one."
          : findCatalogueEntry(catalogue, value)
            ? `Found in the Items database. Changes here apply to ${scope} only.`
            : notFoundHint ?? `Not in the Items database: kept in ${scope} only.`}
      </small>
    </label>
  );
}
