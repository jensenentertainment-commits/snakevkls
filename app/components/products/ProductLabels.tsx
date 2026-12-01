"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { A4_GAP, A4_MARGIN, a4Layout } from "@/lib/labels/a4";
import { code128, code128FitsLabel, isPrintableBarcode } from "@/lib/labels/code128";
import { productLabelSheets } from "@/lib/labels/product-labels";
import LabelPreviewNavigation from "../labels/LabelPreviewNavigation";
import type { ProductRow } from "./types";

type Selection = { product: ProductRow; code: string; copies: number };
const fieldClass = "max-w-full rounded-snake-action border border-snake-border-default bg-snake-surface p-2";
const buttonClass = "rounded-snake-action border border-snake-border-default px-3 py-2 disabled:opacity-50";

export default function ProductLabels({ products, onSaved, visible = true, lookupCode = "" }: { products: ProductRow[]; onSaved: () => void; visible?: boolean; lookupCode?: string }) {
  const [selection, setSelection] = useState<Record<string, Selection>>({});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<"a4" | "roll">("a4");
  const [width, setWidth] = useState(80);
  const [height, setHeight] = useState(40);
  const [includePrice, setIncludePrice] = useState(false);
  const [preview, setPreview] = useState(false);
  const [previewPage, setPreviewPage] = useState(0);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  async function savePreference(product: ProductRow, code: string) {
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: product.id, code: code || null }),
      });
      if (!response.ok) throw new Error("Kunne ikke lagre foretrukket kode.");
      setMessage("Etikettvalg lagret.");
      onSaved();
    } catch {
      setMessage("Kunne ikke lagre foretrukket kode. Prøv igjen.");
    } finally {
      setSaving(false);
    }
  }

  const layout = mode === "a4" ? a4Layout(width, height) : null;
  const validSize = mode === "a4" ? Boolean(layout) : width >= 30 && width <= 102 && height >= 30 && height <= 150;
  const selected = Object.values(selection).map(item => ({ ...item, symbol: code128(item.code) }));
  const total = selected.reduce((sum, item) => sum + item.copies, 0);
  const fits = selected.every(item => code128FitsLabel(item.symbol, width));
  const printable = validSize && fits && total >= 1 && total <= 500 &&
    selected.every(item => Number.isInteger(item.copies) && item.copies >= 1 && item.copies <= 99);
  const sheets = visible && preview && printable ? productLabelSheets(selected, layout?.capacity ?? 1) : [];
  const currentPreviewPage = Math.min(previewPage, Math.max(0, sheets.length - 1));
  const pageSize = mode === "a4" ? (layout?.orientation === "landscape" ? "297mm 210mm" : "210mm 297mm") : width + "mm " + height + "mm";

  return <div className="space-y-4">
    {products.length > 0 && <ul className="divide-y divide-snake-border-default">
      {products.map(product => {
        const codes = product.barcode_values ?? [];
        const printableCodes = codes.filter(isPrintableBarcode);
        const scanned = lookupCode !== "" && codes.includes(lookupCode);
        const defaultCode = scanned
          ? printableCodes.includes(lookupCode) ? lookupCode : ""
          : product.preferred_barcode ?? (printableCodes.length === 1 ? printableCodes[0] : "");
        const choiceKey = JSON.stringify([product.id, lookupCode]);
        const code = choices[choiceKey] ?? defaultCode;
        const symbol = code ? code128(code) : null;
        const fitsWidth = code128FitsLabel(symbol, width);
        return <li key={product.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0 break-words">
            <a className="font-semibold underline" href={"/products/" + product.id}>{product.product_name}</a>
            {product.variant_name && <span> · {product.variant_name}</span>}
            {product.active === false && <span> · Inaktiv</span>}
            <p className="text-sm">{codes.length ? codes.map(value => JSON.stringify(value)).join(" · ") :
              product.barcode_coverage === "complete" ? "Bekreftet uten strekkode" : "Strekkoder ukjent"}</p>
            {product.barcode_coverage === "legacy" && !!codes.length && <p className="text-sm">Primærkode lest. Full strekkodeliste er ukjent.</p>}
            <p className="text-sm">{product.product_tags_observed
              ? product.product_tags?.join(" · ") || "Bekreftet uten tagger"
              : "Produkttagger ukjent"}</p>
            {scanned && !printableCodes.includes(lookupCode) && <p className="text-sm font-semibold">Den skannede koden kan ikke gjengis i Code 128.</p>}
            {symbol && !fitsWidth && <p className="text-sm">Valgt etikettbredde er for liten for denne koden.</p>}
            {product.barcode_duplicate && <p className="text-sm font-semibold">Kode delt med en annen variant</p>}
            {product.barcode_problem && <p className="text-sm font-semibold">Inneholder kode som ikke kan skrives ut</p>}
          </div>
          {!!printableCodes.length && <div className="flex flex-wrap items-center gap-2">
            <select className={fieldClass} aria-label={"Etikettkode for " + product.product_name} value={code}
              onChange={e => {
                const value = e.target.value;
                setChoices(previous => ({ ...previous, [choiceKey]: value }));
              }}>
              <option value="">Velg kode</option>
              {printableCodes.map(value => <option key={value} value={value}>{JSON.stringify(value)}</option>)}
            </select>
            <button type="button" className={buttonClass} disabled={saving || code === (product.preferred_barcode ?? "")}
              onClick={() => void savePreference(product, code)}>{code ? "Lagre som foretrukket" : "Fjern preferanse"}</button>
            <button type="button" className={buttonClass} disabled={!code} onClick={() => {
              setSelection(previous => ({ ...previous, [product.id]: { product, code, copies: previous[product.id]?.copies ?? 1 } }));
              setPreview(false);
            }}>{selection[product.id] ? "Oppdater i utskriftslisten" : "Velg for utskrift"}</button>
          </div>}
        </li>;
      })}
    </ul>}
    {message && <p role="status">{message}</p>}
    {!!selected.length && <section className="space-y-3 rounded-snake-action border border-snake-border-default p-4">
      <h3 className="font-semibold">Utskriftsliste</h3>
      <ul className="space-y-2">
        {selected.map(item => <li key={item.product.id} className="flex flex-wrap items-center gap-3">
          <span>{item.product.product_name}{item.product.variant_name && " · " + item.product.variant_name} · {JSON.stringify(item.code)}</span>
          <label>Antall <input className={fieldClass + " w-20"} type="number" min={1} max={99} value={item.copies || ""}
            onChange={e => {
              const copies = Number(e.target.value);
              setSelection(previous => ({ ...previous, [item.product.id]: { ...item, copies } }));
            }} /></label>
          <button type="button" className={buttonClass} onClick={() => setSelection(previous => {
            const next = { ...previous };
            delete next[item.product.id];
            return next;
          })}>Fjern</button>
        </li>)}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <label>Format <select className={fieldClass} value={mode} onChange={e => {
          const roll = e.target.value === "roll";
          setMode(roll ? "roll" : "a4");
          setWidth(roll ? 62 : 80);
          setHeight(40);
        }}>
          <option value="a4">A4</option>
          <option value="roll">Rull (Brother QL-1100 / termisk)</option>
        </select></label>
        <label>Bredde (mm) <input type="number" className={fieldClass + " w-24"} value={width || ""} onChange={e => setWidth(Number(e.target.value))} /></label>
        <label>Høyde (mm) <input type="number" className={fieldClass + " w-24"} value={height || ""} onChange={e => setHeight(Number(e.target.value))} /></label>
        <label><input type="checkbox" checked={includePrice} onChange={e => setIncludePrice(e.target.checked)} /> Vis salgspris</label>
      </div>
      {!validSize && <p role="alert">Velg et gyldig etikettmål for formatet.</p>}
      {validSize && !fits && <p role="alert">Øk bredden slik at strekkoden og frisonene får plass.</p>}
      {(total > 500 || selected.some(item => !Number.isInteger(item.copies) || item.copies < 1 || item.copies > 99)) &&
        <p role="alert">Velg 1–99 kopier per variant og maksimalt 500 etiketter samlet.</p>}
      <button type="button" className={buttonClass} disabled={!printable} onClick={() => { setPreview(!preview); setPreviewPage(0); }}>
        {preview ? "Lukk forhåndsvisning" : "Forhåndsvis etiketter"}
      </button>
      {!!sheets.length && <div className="space-y-2 overflow-auto">
        <p>{total} etiketter · {sheets.length} {mode === "a4" ? "ark" : "rullfelt"}</p>
        <p>Velg riktig papirmål, 100 % skala og slå av topp- og bunntekst i utskriftsdialogen.</p>
        <button type="button" className={buttonClass} onClick={() => window.print()}>Skriv ut</button>
        {sheets.length > 1 && <div className="flex flex-wrap items-center gap-2">
          <LabelPreviewNavigation page={currentPreviewPage} pages={sheets.length}
            unit={mode === "a4" ? "ark" : "rullfelt"} onPage={setPreviewPage} />
        </div>}
        <PrintSheet sheet={sheets[currentPreviewPage]} width={width} height={height} layout={layout} includePrice={includePrice} />
      </div>}
    </section>}
    {!!sheets.length && createPortal(<div className="product-label-print">
      <style>{`
        .product-label-print { display: none; }
        @media print {
          @page { size: ${pageSize}; margin: 0; }
          html:has(.product-label-print), body:has(> .product-label-print) { margin: 0 !important; padding: 0 !important; }
          body:has(> .product-label-print) > :not(.product-label-print) { display: none !important; }
          .product-label-print { display: block; }
          .product-label-print section { break-after: page; break-inside: avoid; }
          .product-label-print section:last-child { break-after: auto; }
        }
      `}</style>
      {sheets.map((sheet, index) => <PrintSheet key={index} sheet={sheet}
        width={width} height={height} layout={layout} includePrice={includePrice} />)}
    </div>, document.body)}
  </div>;
}

function PrintSheet({ sheet, width, height, layout, includePrice }: {
  sheet: (Selection & { symbol: ReturnType<typeof code128> })[];
  width: number;
  height: number;
  layout: ReturnType<typeof a4Layout>;
  includePrice: boolean;
}) {
  return <section aria-label={layout ? "A4-ark" : "Rulletikett"} style={{
    width: (layout?.pageWidth ?? width) + "mm",
    height: (layout?.pageHeight ?? height) + "mm",
    padding: (layout ? A4_MARGIN : 0) + "mm",
    gap: (layout ? A4_GAP : 0) + "mm",
    gridTemplateColumns: "repeat(" + (layout?.columns ?? 1) + ", " + width + "mm)",
    gridAutoRows: height + "mm", display: "grid", alignContent: "start", background: "white", color: "black",
  }}>
    {sheet.map(({ product, code, symbol }, index) => symbol && <article key={index} style={{
      display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
      overflow: "hidden", padding: "1mm 3mm", textAlign: "center", fontSize: "2.6mm", lineHeight: 1.2,
      outline: "1px solid #bbb", outlineOffset: "-1px",
    }}>
      <strong className="line-clamp-2">{product.product_name}</strong>
      {product.variant_name && <span className="line-clamp-1">{product.variant_name}</span>}
      <svg role="img" aria-label={"Code 128 " + code} width={symbol.widthMm + "mm"} height="11mm"
        style={{ flexShrink: 0 }} viewBox={"0 0 " + symbol.modules + " 11"} preserveAspectRatio="none">
        {symbol.bars.map(bar => <rect key={bar.x} x={bar.x} width={bar.width} height={11} fill="black" />)}
      </svg>
      <span style={{ whiteSpace: "pre" }}>{code}</span>
      {includePrice && product.shopify_price_minor != null && product.shopify_price_currency === "NOK" &&
        <span>{new Intl.NumberFormat("nb-NO", { style: "currency", currency: "NOK" }).format(product.shopify_price_minor / 100)}</span>}
    </article>)}
  </section>;
}
