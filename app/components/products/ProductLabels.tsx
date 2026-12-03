"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { A4_GAP, A4_MARGIN, a4Layout } from "@/lib/labels/a4";
import { code128, code128FitsLabel } from "@/lib/labels/code128";
import { productLabelSheets } from "@/lib/labels/product-labels";
import { Button } from "../design-system/Button";
import { labelCodeChoice } from "@/lib/labels/product-label-choice";
import LabelPreviewNavigation from "../labels/LabelPreviewNavigation";
import type { ProductRow } from "./types";

type Selection = { product: ProductRow; code: string; copies: number; explicit: boolean };
type PrintDocument = {
  sheets: (Selection & { symbol: ReturnType<typeof code128> })[][];
  width: number; height: number; layout: ReturnType<typeof a4Layout>; includePrice: boolean; pageSize: string;
};
const fieldClass = "h-9 max-w-full rounded-snake-control border border-snake-border-default bg-snake-surface px-2 text-sm";
const buttonClass = "rounded-snake-action border border-snake-border-default px-3 py-2 disabled:opacity-50";

export default function ProductLabels({ products, onSaved, visible = true, lookupCode = "", bulk = false, assignmentId, verifyRegistrationLabel }: {
  products: ProductRow[]; onSaved: () => void; visible?: boolean; lookupCode?: string; bulk?: boolean; assignmentId?: string;
  verifyRegistrationLabel?: (code: string) => Promise<boolean>;
}) {
  const isolated = Boolean(assignmentId || verifyRegistrationLabel);
  const [selection, setSelection] = useState<Record<string, Selection>>(() => isolated
    ? Object.fromEntries(products.slice(0, 500).flatMap(product => {
      const code = product.barcode_values?.[0];
      return code ? [[product.id, { product, code, copies: 1, explicit: true }]] : [];
    })) : {});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<"a4" | "roll">("a4");
  const [width, setWidth] = useState(80);
  const [height, setHeight] = useState(40);
  const [includePrice, setIncludePrice] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);
  const [previewWidth, setPreviewWidth] = useState(0);
  useEffect(() => {
    if (!visible || !previewRef.current) return;
    const observer = new ResizeObserver(([entry]) => setPreviewWidth(entry.contentRect.width));
    observer.observe(previewRef.current);
    return () => observer.disconnect();
  }, [visible]);
  const [previewPage, setPreviewPage] = useState(0);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printDocument, setPrintDocument] = useState<PrintDocument | null>(null);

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
  const currentProducts = new Map(products.map(product => [product.id, product]));
  const selected = Object.values(selection).flatMap(item => {
    const product = currentProducts.get(item.product.id);
    if (!product) return [];
    return [{ ...item, product, symbol: code128(item.code) }];
  });
  const confirmed = selected.every(item => {
    const choice = labelCodeChoice({ codes: item.product.barcode_values ?? [], shared: Boolean(item.product.barcode_duplicate), sharedCodes: item.product.shared_barcode_values,
      explicit: item.explicit ? item.code : undefined });
    return choice.printable.includes(item.code) && (!choice.requiresChoice || item.explicit);
  });
  const total = selected.reduce((sum, item) => sum + item.copies, 0);
  const fits = selected.every(item => code128FitsLabel(item.symbol, width));
  const printable = validSize && fits && confirmed && total >= 1 && total <= 500 &&
    selected.every(item => Number.isInteger(item.copies) && item.copies >= 1 && item.copies <= 99);
  const sheets = visible && printable ? productLabelSheets(selected, layout?.capacity ?? 1) : [];
  const previewScale = Math.min(1, (previewWidth || 360) / ((layout?.pageWidth ?? width) * 96 / 25.4));
  const currentPreviewPage = Math.min(previewPage, Math.max(0, sheets.length - 1));
  const pageSize = mode === "a4" ? (layout?.orientation === "landscape" ? "297mm 210mm" : "210mm 297mm") : width + "mm " + height + "mm";


  async function printLabels() {
    if (!sheets.length || printing) return;
    setPrinting(true);
    setMessage("");
    try {
      const labels = selected.map(item => ({ id: item.product.id, code: item.code }));
      if (verifyRegistrationLabel) {
        if (labels.length !== 1 || !await verifyRegistrationLabel(labels[0].code)) {
          setMessage("Koden er delt eller har endret seg. Oppdater etikettvalget.");
          onSaved();
          return;
        }
      } else {
        const response = await fetch(assignmentId ? "/api/products/barcode-lab" : "/api/products", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(assignmentId ? { action: "validate", id: assignmentId, labels } : labels),
        });
        const result = await response.json();
        if (!response.ok || result.ok !== true) {
          setMessage(result.error ?? "Kunne ikke kontrollere strekkodene før utskrift.");
          if (response.status === 409) onSaved();
          return;
        }
      }
      flushSync(() => setPrintDocument({ sheets, width, height, layout, includePrice, pageSize }));
      try {
        window.print();
      } finally {
        setPrintDocument(null);
      }
    } catch {
      setMessage("Kunne ikke kontrollere strekkodene før utskrift.");
    } finally {
      setPrinting(false);
    }
  }

  function chooseCode(product: ProductRow) {
    const codes = product.barcode_values ?? [];
    const scanned = lookupCode !== "" && codes.includes(lookupCode);
    const choiceKey = JSON.stringify([product.id, lookupCode]);
    const choice = labelCodeChoice({ codes, shared: Boolean(product.barcode_duplicate), sharedCodes: product.shared_barcode_values,
      scanned: scanned ? lookupCode : undefined, preferred: product.preferred_barcode, explicit: choices[choiceKey] });
    return { codes, scanned, choiceKey, ...choice };
  }

  function queueSelected() {
    const entries = products.flatMap(product => {
      const { code, requiresChoice } = chooseCode(product);
      return code && !requiresChoice ? [{ product, code, explicit: false }] : [];
    });
    setSelection(previous => {
      const next = { ...previous };
      for (const item of entries) next[item.product.id] = { ...item, copies: previous[item.product.id]?.copies ?? 1 };
      return next;
    });
    const skipped = products.length - entries.length;
    setMessage(skipped ? skipped + (skipped === 1 ? " variant krever" : " varianter krever") + " valg av en utskrivbar strekkode." : "");
    setPreviewPage(0);
  }

  return <div className="grid gap-4 print:hidden xl:grid-cols-[minmax(0,1fr)_minmax(0,.95fr)]">
    <div className="min-w-0 space-y-3">
    {bulk && products.length > 0 && <button type="button" className={buttonClass} onClick={queueSelected}>Legg valgte i utskriftslisten</button>}
    {products.length > 0 && <ul className="divide-y divide-snake-border-default">
      {products.map(product => {
        const { codes, printable: printableCodes, scanned, choiceKey, code, requiresChoice, blocked } = chooseCode(product);
        const symbol = code ? code128(code) : null;
        const fitsWidth = code128FitsLabel(symbol, width);
        return <li key={product.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0 break-words">
            {isolated ? <span className="font-semibold">{product.product_name}</span> :
              <a className="font-semibold underline" href={"/products/" + product.id}>{product.product_name}</a>}
            {product.variant_name && <span> · {product.variant_name}</span>}
            {product.active === false && <span> · Inaktiv</span>}
            <p className="text-sm">{codes.length ? codes.map(value => JSON.stringify(value)).join(" · ") :
              product.barcode_coverage === "complete" ? "Bekreftet uten strekkode" : "Strekkoder ukjent"}</p>
            {product.barcode_coverage === "legacy" && !!codes.length && <p className="text-sm">Primærkode lest. Full strekkodeliste er ukjent.</p>}
            {!bulk && <p className="text-sm">{product.product_tags_observed ? product.product_tags?.join(" · ") || "Bekreftet uten tagger" : "Produkttagger ukjent"}</p>}
            {scanned && !blocked.has(lookupCode) && !printableCodes.includes(lookupCode) && <p className="text-sm font-semibold">Den skannede koden kan ikke gjengis i Code 128.</p>}
            {symbol && !fitsWidth && <p className="text-sm">Valgt etikettbredde er for liten for denne koden.</p>}
            {requiresChoice && <p className="text-xs font-semibold text-snake-danger">{product.barcode_duplicate ? "Delte koder er sperret for utskrift. Velg en entydig kode hvis tilgjengelig." : "Flere koder. Velg én for etiketten."}</p>}
            {product.barcode_problem && <p className="text-sm font-semibold">Inneholder kode som ikke kan skrives ut</p>}
          </div>
          {!!printableCodes.length && <div className="flex flex-wrap items-center gap-2">
            <select className={fieldClass} aria-label={"Etikettkode for " + product.product_name} value={code}
              onChange={e => {
                const value = e.target.value;
                setChoices(previous => ({ ...previous, [choiceKey]: value }));
                setSelection(previous => { const next = { ...previous }; delete next[product.id]; return next; });
              }}>
              <option value="">Velg kode</option>
              {printableCodes.map(value => <option key={value} value={value}>{JSON.stringify(value)}</option>)}
            </select>
            {!isolated && <button type="button" className={buttonClass} disabled={saving || code === (product.preferred_barcode ?? "")}
              onClick={() => void savePreference(product, code)}>{code ? "Lagre som foretrukket" : "Fjern preferanse"}</button>}
            <button type="button" className={buttonClass} disabled={!code} onClick={() => {
              setSelection(previous => ({ ...previous, [product.id]: { product, code, explicit: requiresChoice, copies: previous[product.id]?.copies ?? 1 } }));
              setPreviewPage(0);
            }}>{selection[product.id] ? "Oppdater i utskriftslisten" : "Velg for utskrift"}</button>
          </div>}
        </li>;
      })}
    </ul>}
    {message && <p role="status">{message}</p>}
    {!!selected.length && <section className="space-y-3 rounded-snake-card border border-snake-border-default bg-snake-surface-subtle p-3">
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
      {!confirmed && <p role="alert">Fjern etiketter med sperret kode eller velg en gyldig strekkode på nytt.</p>}
    </section>}
    </div>
    <aside className="min-w-0 self-start rounded-snake-card border border-snake-border-default bg-snake-surface-subtle p-3 xl:sticky xl:top-3">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div><h3 className="font-semibold">Forhåndsvisning</h3>
          {!!sheets.length && <p className="text-xs text-snake-text-secondary">{total} {total === 1 ? "etikett" : "etiketter"} · {sheets.length} {mode === "a4" ? "ark" : "rullfelt"}</p>}
        </div>
        <Button type="button" size="sm" disabled={!sheets.length} loading={printing} loadingLabel="Kontrollerer …" onClick={() => void printLabels()}>Skriv ut</Button>
      </div>
      <div ref={previewRef} className="min-w-0">
        {!!sheets.length ? <>
          {sheets.length > 1 && <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <LabelPreviewNavigation page={currentPreviewPage} pages={sheets.length}
              unit={mode === "a4" ? "ark" : "rullfelt"} onPage={setPreviewPage} />
          </div>}
          <div className="relative mx-auto overflow-hidden rounded-snake-control border border-snake-border-default bg-snake-surface shadow-snake-card"
            style={{ width: (layout?.pageWidth ?? width) * 96 / 25.4 * previewScale, height: (layout?.pageHeight ?? height) * 96 / 25.4 * previewScale }}>
            <div style={{ transform: "scale(" + previewScale + ")", transformOrigin: "top left" }}>
              <PrintSheet sheet={sheets[currentPreviewPage]} width={width} height={height} layout={layout} includePrice={includePrice} />
            </div>
          </div>
          <p className="mt-2 text-xs text-snake-text-secondary">Bruk riktig papirmål og 100 % skala i utskriftsdialogen.</p>
        </> : <p className="rounded-snake-control border border-dashed border-snake-border-default p-5 text-center text-sm text-snake-text-secondary">
          {selected.length ? "Kontroller etikettmål, strekkode og antall." : "Legg til etiketter for å se forhåndsvisningen."}
        </p>}
      </div>
    </aside>
    {visible && printDocument && createPortal(<div className="product-label-print">
      <style>{`
        .product-label-print { display: none; }
        @media print {
          @page { size: ${printDocument.pageSize}; margin: 0; }
          html:has(.product-label-print), body:has(> .product-label-print) { margin: 0 !important; padding: 0 !important; }
          body:has(> .product-label-print) > :not(.product-label-print) { display: none !important; }
          .product-label-print { display: block; }
          .product-label-print section { break-after: page; break-inside: avoid; }
          .product-label-print section:last-child { break-after: auto; }
        }
      `}</style>
      {printDocument.sheets.map((sheet, index) => <PrintSheet key={index} sheet={sheet}
        width={printDocument.width} height={printDocument.height} layout={printDocument.layout} includePrice={printDocument.includePrice} />)}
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
