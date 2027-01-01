import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CatalogueEntry } from "./AdditionalItemIdField.js";

const shown = 50;
/** The Item ID drop-down of one row. Nothing is chosen until the user picks it, and the whole list opens again on a
 * row that already has an Item ID. The list is a popover, so the scrolling table around it cannot cut it off. */
export function ItemIdPicker({ value, catalogue, disabled, label, onPick }: {
  value?: string;
  catalogue: CatalogueEntry[];
  disabled?: boolean;
  label: string;
  onPick: (entry: CatalogueEntry) => void;
}) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [active, setActive] = useState(0);
  const box = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null), listId = useId();
  const close = () => { setOpen(false); setQuery(""); setActive(0); };
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = !open ? [] : catalogue.filter((item) => {
    const text = `${item.item_id} ${item.payload.commercialDescription ?? ""} ${item.payload.technicalDescription ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const options = matches.slice(0, shown);
  useLayoutEffect(() => {
    const panel = list.current, input = box.current;
    if (!open || !panel || !input) return;
    panel.showPopover?.();
    const place = () => {
      const at = input.getBoundingClientRect(), width = Math.min(Math.max(at.width, 340), innerWidth - 16);
      const below = innerHeight - at.bottom - 12, above = at.top - 12, up = below < 240 && above > below;
      Object.assign(panel.style, {
        width: `${width}px`, left: `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`, maxHeight: `${Math.min(320, up ? above : below)}px`,
        top: up ? "auto" : `${at.bottom + 4}px`, bottom: up ? `${innerHeight - at.top + 4}px` : "auto",
      });
    };
    place();
    const outside = (e: Event) => { if (e.target instanceof Node && !panel.contains(e.target) && !input.contains(e.target)) close(); };
    addEventListener("scroll", place, true); addEventListener("resize", place); document.addEventListener("pointerdown", outside);
    return () => { removeEventListener("scroll", place, true); removeEventListener("resize", place); document.removeEventListener("pointerdown", outside); };
  }, [open]);
  useEffect(() => { if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, open]);
  const pick = (entry: CatalogueEntry) => { onPick(entry); close(); };
  return (
    <>
      <input ref={box} role="combobox" aria-label={label} aria-expanded={open} aria-controls={listId} aria-autocomplete="list" autoComplete="off"
        aria-activedescendant={open && options.length ? `${listId}-${active}` : undefined} title={value}
        disabled={disabled} value={open ? query : value ?? ""} placeholder={value && open ? value : "Select Item ID"}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={(e) => { if (!list.current?.contains(e.relatedTarget as Node | null)) close(); }}
        onChange={(e) => { setOpen(true); setQuery(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) setOpen(true); else setActive(Math.max(0, Math.min(options.length - 1, active + (e.key === "ArrowDown" ? 1 : -1))));
          } else if (e.key === "Enter" && open) { e.preventDefault(); if (options[active]) pick(options[active]); }
        }} />
      {open && (
        <div ref={list} popover="manual" className="item-id-list" onMouseDown={(e) => e.preventDefault()}>
          <div id={listId} role="listbox" aria-label="Item IDs">
            {options.map((item, index) => (
              <div key={item.item_id} id={`${listId}-${index}`} role="option" aria-selected={index === active} onClick={() => pick(item)}>
                <strong>{item.item_id}</strong><span>{item.payload.commercialDescription}</span>
              </div>
            ))}
          </div>
          {!matches.length && <p role="status">{catalogue.length ? "No Item ID matches." : "Loading Item IDs…"}</p>}
          {matches.length > shown && <p>Showing {shown} of {matches.length}. Type to narrow the list.</p>}
        </div>
      )}
    </>
  );
}
