import { useState, type Dispatch, type SetStateAction } from "react";
import Link from "next/link";
import Image from "next/image";
import { shopifyObservation } from "@/lib/inventory/shopify-observation";
import { getMeta } from "./utils";
import type { ProductRow } from "./types";

const grid = "grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)_2rem] gap-x-2 gap-y-0.5 lg:grid-cols-[1.5rem_minmax(10rem,2.1fr)_minmax(4rem,.7fr)_minmax(6rem,1.1fr)_minmax(3.5rem,.5fr)_minmax(4rem,.65fr)_minmax(4rem,.8fr)_2rem] lg:items-center";
const menuItem = "block w-full rounded px-3 py-2 text-left hover:bg-snake-surface-subtle";

export function selectProductRows(current: Record<string, ProductRow>, rows: ProductRow[], checked: boolean) {
  const next = { ...current };
  for (const row of rows) {
    if (checked) next[row.id] = row;
    else delete next[row.id];
  }
  return next;
}

export default function CompactProductList({ products, selected, loading, failed, highlight, sort, canWrite,
  onSort, onSelect, onEdit, onWithdraw, onLabel }: {
  products: ProductRow[]; selected: Record<string, ProductRow>; loading: boolean; failed: boolean;
  highlight: boolean; sort: "az" | "za"; canWrite: boolean;
  onSort: () => void; onSelect: Dispatch<SetStateAction<Record<string, ProductRow>>>;
  onEdit: (product: ProductRow) => void; onWithdraw: (product: ProductRow) => void; onLabel: (product: ProductRow) => void;
}) {
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const pageChecked = products.length > 0 && products.every(row => selected[row.id]);
  return <div className={highlight ? "ring-2 ring-inset ring-snake-brand/35" : ""}>
    <div className={grid + " hidden bg-snake-surface-subtle px-4 py-2 text-xs font-semibold text-snake-text-muted lg:grid"}>
      <input type="checkbox" aria-label="Velg alle på denne siden" checked={pageChecked} disabled={!products.length}
        onChange={e => onSelect(current => selectProductRows(current, products, e.target.checked))} />
      <button type="button" className="text-left" onClick={onSort}>Produkt {sort === "az" ? "A–Å" : "Å–A"}</button>
      <span>SKU</span><span>Strekkode</span><span>Snake</span><span>Shopify</span><span>Lokasjon</span>
      <span className="sr-only">Handlinger</span>
    </div>
    <div className="flex items-center gap-3 bg-snake-surface-subtle px-4 py-2 text-xs lg:hidden">
      <label className="flex gap-2"><input type="checkbox" checked={pageChecked} disabled={!products.length}
        onChange={e => onSelect(current => selectProductRows(current, products, e.target.checked))} /> Velg siden</label>
      <button type="button" onClick={onSort}>Produkt {sort === "az" ? "A–Å" : "Å–A"}</button>
    </div>
    {products.length === 0 && <p className="p-4 text-sm">{loading ? "Laster produkter …" : failed ? "Produktlisten er utilgjengelig." : "Ingen treff."}</p>}
    <ul aria-label="Produktliste" className="divide-y divide-snake-border-default text-sm">
      {products.map(product => {
        const meta = getMeta(product);
        const observation = shopifyObservation(product);
        const codes = (product.barcode_values ?? []).filter(code => code.trim());
        const shownCode = product.preferred_barcode ?? codes[0];
        const menuOpen = activeMenu === product.id;
        return <li key={product.id} className={grid + " px-3 py-1.5 hover:bg-snake-surface-subtle sm:px-4"}>
          <input type="checkbox" className="self-center justify-self-start" aria-label={"Velg " + product.product_name + (product.variant_name ? " " + product.variant_name : "")}
            checked={!!selected[product.id]} onChange={e => onSelect(current => selectProductRows(current, [product], e.target.checked))} />
          <Link href={"/products/" + product.id} prefetch={false} className="col-span-2 flex min-w-0 items-center gap-2 lg:col-span-1">
            <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg border border-snake-border-default bg-snake-surface-subtle text-snake-text-muted">
              {product.image_url ? <Image src={product.image_url} alt="" unoptimized width={36} height={36} className="size-8 object-cover" /> : "–"}
            </span>
            <span className="min-w-0"><strong className="block truncate font-semibold">{product.product_name}</strong>
              <span className="block truncate text-xs text-snake-text-muted">{[product.variant_name, product.active === false ? "Inaktiv" : ""].filter(Boolean).join(" · ")}</span>
            </span>
          </Link>
          <span className="col-start-2 row-start-2 truncate text-xs text-snake-text-secondary lg:col-auto lg:row-auto"><span className="lg:sr-only">SKU </span>{product.sku ?? "—"}</span>
          <div className="col-start-3 row-start-2 min-w-0 lg:col-auto lg:row-auto">
            <span className={"block truncate text-xs " + (shownCode ? "font-mono font-medium" : "text-snake-text-secondary")} title={codes.join(" · ")}>{shownCode ?? (product.barcode_coverage === "complete" ? "Uten kode" : "Ukjent")}{codes.length > 1 && " +" + (codes.length - 1)}</span>
            {(product.barcode_duplicate || product.barcode_problem) && <span className="rounded-snake-sm bg-snake-danger-surface px-1 text-[11px] font-semibold text-snake-danger">{product.barcode_duplicate ? "Delt kode" : "Sjekk kode"}</span>}
          </div>
          <span className="col-start-2 row-start-3 text-xs tabular-nums lg:col-auto lg:row-auto"><span className="lg:sr-only">Snake </span><strong className="font-semibold">{product.inventory.length ? meta.quantity : "—"}</strong></span>
          <span className="col-start-3 row-start-3 text-xs tabular-nums lg:col-auto lg:row-auto"><span className="lg:sr-only">Shopify </span>
            <strong className="font-semibold">{observation.quantity ?? "Ukjent"}</strong>
            {observation.state === "stale" && <span className="ml-1 text-snake-text-muted" title={observation.label ?? undefined}>Utdatert</span>}
            {observation.state === "undated" && <span className="ml-1 text-snake-text-muted">Udatert</span>}
          </span>
          <span className="col-span-2 col-start-2 row-start-4 truncate text-xs lg:col-span-1 lg:col-auto lg:row-auto" title={meta.locationCode ?? meta.zoneLabel ?? undefined}>
            {meta.locationCode ?? meta.zoneLabel ?? "—"}
          </span>
          <div className="relative col-start-4 row-start-1 justify-self-end lg:col-start-auto lg:row-start-auto"
            onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setActiveMenu(null); }}>
            <button type="button" className="size-8 rounded-snake-action border border-snake-border-default"
              aria-label={"Handlinger for " + product.product_name} aria-expanded={menuOpen}
              onClick={() => setActiveMenu(menuOpen ? null : product.id)}>⋯</button>
            {menuOpen && <div className="absolute right-0 z-10 mt-1 min-w-44 rounded-snake-action border border-snake-border-default bg-snake-surface p-1 shadow-snake-card"
              onKeyDown={event => { if (event.key === "Escape") { setActiveMenu(null); (event.currentTarget.previousElementSibling as HTMLElement)?.focus(); } }}>
              <Link href={"/products/" + product.id} className={menuItem}>Produktdetaljer</Link>
              <button type="button" className={menuItem} onClick={() => { setActiveMenu(null); onLabel(product); }}>Produktetikett</button>
              {canWrite && <button type="button" className={menuItem} onClick={() => { setActiveMenu(null); onEdit(product); }}>Endre plassering</button>}
              {canWrite && meta.quantity > 0 && <button type="button" className={menuItem} onClick={() => { setActiveMenu(null); onWithdraw(product); }}>Registrer uttak</button>}
            </div>}
          </div>
        </li>;
      })}
    </ul>
  </div>;
}
