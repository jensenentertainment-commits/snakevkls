"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Barcode, ChevronDown, Plus, Tags } from "lucide-react";
import { Button } from "@/app/components/design-system/Button";
import ProductLabels from "@/app/components/products/ProductLabels";
import type { ProductRow } from "@/app/components/products/types";
import type { RegistrationInput } from "@/lib/product-registration/engine";
import {
  QUICK_REGISTRATION_LIMIT, defaultValues, emptyLine, quickLineForCorrection, resolveQuickLine,
  type Defaults, type QuickLine, type QuickSession,
} from "@/lib/product-registration/quick-registration";

const field = "min-h-9 w-full min-w-0 rounded-snake-control border border-snake-border-default bg-snake-surface px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-snake-focus";
const label = "grid min-w-0 gap-1 text-xs font-semibold text-snake-text-secondary";
const panel = "rounded-snake-card border border-snake-border-default bg-snake-surface-subtle";
const statusText = {
  waiting: "Venter", queued: "I kø", creating: "Avstem opprettelse", created: "Opprettet",
  configuring: "Avstem variant", configured: "Verifisert i katalog", synced: "Klar i Snake",
  failed: "Må korrigeres", conflict: "Konflikt",
};
type Result = { session: QuickSession | null; product?: ProductRow; ok?: boolean };
function formatPrice(minor: number) {
  return new Intl.NumberFormat("nb-NO", { style: "currency", currency: "NOK" }).format(minor / 100);
}
async function request(action: string, variables?: object): Promise<Result> {
  const response = await fetch("/api/products/quick-registration", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...variables }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? "Hurtigregistrering er utilgjengelig.");
  return result;
}

function TaxOptions({ inherit = false }: { inherit?: boolean }) {
  return <>
    {inherit && <option value="inherit">Bruk øktstandard</option>}
    <option value="">Butikkstandard</option><option value="yes">Avgiftspliktig</option><option value="no">Ikke avgiftspliktig</option>
  </>;
}

function LineFields({ line, update, canWriteCost, rowNumber, focus, onComplete }: {
  line: QuickLine; update: (patch: Partial<QuickLine>) => void; canWriteCost: boolean; rowNumber: number;
  focus?: (input: HTMLInputElement | null) => void; onComplete?: () => boolean;
}) {
  const name = useRef<HTMLInputElement>(null);
  const price = useRef<HTMLInputElement>(null);
  const enter = (event: KeyboardEvent<HTMLInputElement>, next?: () => void) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    next?.();
  };
  return <>
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_minmax(7rem,.65fr)]">
      <label className={label}>Strekkode
        <input ref={focus} className={field + " font-mono"} aria-label={`Strekkode, linje ${rowNumber}`}
          placeholder="Skann eller skriv" maxLength={120} value={line.code} autoComplete="off"
          onChange={e => update({ code: e.target.value })} onKeyDown={e => enter(e, () => name.current?.focus())} />
      </label>
      <label className={label}>Produktnavn
        <input ref={name} className={field} aria-label={`Produktnavn, linje ${rowNumber}`} maxLength={255}
          placeholder="Produktnavn" value={line.title} onChange={e => update({ title: e.target.value })}
          onKeyDown={e => enter(e, () => { if (!onComplete?.()) price.current?.focus(); })} />
      </label>
      <label className={label}>Salgspris (NOK)
        <input ref={price} className={field} aria-label={`Salgspris, linje ${rowNumber}`} inputMode="decimal"
          placeholder="Øktstandard" value={line.price ?? ""} onChange={e => update({ price: e.target.value || undefined })}
          onKeyDown={e => enter(e, onComplete)} />
      </label>
    </div>
    <details className="mt-2 text-sm">
      <summary className="inline-flex cursor-pointer items-center gap-1 font-medium text-snake-text-secondary">
        <ChevronDown size={14} aria-hidden /> Linjevalg
      </summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <label className={label}>SKU
          <select className={field} value={line.skuMode ?? "inherit"}
            onChange={e => update({ skuMode: e.target.value === "inherit" ? undefined : e.target.value as QuickLine["skuMode"] })}>
            <option value="inherit">Bruk øktstandard</option><option value="none">Ingen SKU</option>
            <option value="manual">Manuell SKU</option><option value="automatic">Automatisk SKU</option>
          </select>
        </label>
        {line.skuMode === "manual" && <label className={label}>Manuell SKU
          <input className={field} value={line.sku} maxLength={64} onChange={e => update({ sku: e.target.value })} />
        </label>}
        <label className={label}>Ved tom strekkode
          <select className={field} value={line.barcodeMode ?? "inherit"}
            onChange={e => update({ barcodeMode: e.target.value === "inherit" ? undefined : "none" })}>
            <option value="inherit">Bruk øktstandard</option><option value="none">Uten kode</option>
            <option value="automatic" disabled>Automatisk kode (3C sperret)</option>
          </select>
        </label>
        <label className={label}>Avgiftsbehandling
          <select className={field} value={line.tax ?? "inherit"}
            onChange={e => update({ tax: e.target.value === "inherit" ? undefined : e.target.value })}><TaxOptions inherit /></select>
        </label>
        <label className={label}>Tagger
          <input className={field} placeholder={line.tags === undefined ? "Øktstandard" : "Ingen tagger"} value={line.tags ?? ""}
            onChange={e => update({ tags: e.target.value })} />
        </label>
        <button className="self-end pb-2 text-left text-xs underline" type="button"
          onClick={() => update({ tags: line.tags === undefined ? "" : undefined })}>
          {line.tags === undefined ? "Ingen tagger på linjen" : "Tilbakestill til økttagger"}
        </button>
        {canWriteCost && <label className={label}>Innkjøpspris (NOK)
          <input className={field} inputMode="decimal" value={line.cost} onChange={e => update({ cost: e.target.value })} />
        </label>}
      </div>
    </details>
  </>;
}

export default function QuickRegistration({ canReadCost, canWriteCost }: { canReadCost: boolean; canWriteCost: boolean }) {
  const [defaults, setDefaults] = useState<Defaults>(defaultValues);
  const [rows, setRows] = useState([{ key: 0, ...emptyLine() }]);
  const [review, setReview] = useState<{ id: string; lines: RegistrationInput[] } | null>(null);
  const [session, setSession] = useState<QuickSession | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(true);
  const [running, setRunning] = useState(false);
  const [correction, setCorrection] = useState<{ index: number; line: QuickLine } | null>(null);
  const [product, setProduct] = useState<{ index: number; row: ProductRow; labels: boolean } | null>(null);
  const focusFields = useRef(new Map<number, HTMLInputElement>());
  const nextKey = useRef(1);
  const focusNext = useRef<number | null>(null);
  const paused = useRef(false);
  useEffect(() => {
    let current = true;
    void request("status").then(result => { if (current) setSession(result.session); })
      .catch(error => { if (current) setMessage(error.message); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; paused.current = true; };
  }, []);
  useEffect(() => {
    if (focusNext.current !== null) focusFields.current.get(focusNext.current)?.focus();
    focusNext.current = null;
  }, [rows]);

  function updateDefaults(patch: Partial<Defaults>) {
    setDefaults(current => ({ ...current, ...patch }));
    setReview(null);
  }
  function updateRow(key: number, patch: Partial<QuickLine>) {
    setRows(current => current.map(row => row.key === key ? { ...row, ...patch } : row));
    setReview(null);
  }
  function append() {
    if (rows.length >= QUICK_REGISTRATION_LIMIT) return;
    const key = nextKey.current++;
    focusNext.current = key;
    setRows(current => [...current, { key, ...emptyLine() }]);
    setReview(null);
  }
  function next(rowIndex: number) {
    const current = rows[rowIndex];
    if (!current.title.trim() || !(current.price ?? defaults.price)) return false;
    if (rowIndex + 1 < rows.length) {
      focusFields.current.get(rows[rowIndex + 1].key)?.focus();
      return true;
    }
    if (rows.length < QUICK_REGISTRATION_LIMIT) {
      append();
      return true;
    }
    return false;
  }
  function preview() {
    const issues: Record<number, string> = {};
    const lines: RegistrationInput[] = [];
    const used = new Map<string, number>();
    setMessage("");
    for (const row of rows) {
      try {
        const line = resolveQuickLine(row, defaults, canWriteCost);
        const identifiers = [
          ...(line.sku.mode === "manual" ? [["SKU", line.sku.value]] : []),
          ...(line.barcode.mode === "manufacturer" ? [["Strekkode", line.barcode.value]] : []),
        ];
        for (const [kind, value] of identifiers) {
          const key = kind + ":" + value.trim().toUpperCase();
          const previous = used.get(key);
          if (previous !== undefined) {
            issues[previous] = kind + " brukes på flere linjer.";
            issues[row.key] = kind + " brukes på flere linjer.";
          } else used.set(key, row.key);
        }
        lines.push(line);
      }
      catch (error) { issues[row.key] = error instanceof Error ? error.message : "Kontroller linjen."; }
    }
    setErrors(issues);
    setReview(Object.keys(issues).length ? null : { id: crypto.randomUUID(), lines });
  }
  async function process(current: QuickSession, indexes: number[]) {
    paused.current = false;
    setRunning(true);
    try {
      for (const index of indexes) {
        if (paused.current) break;
        const result = await request("process", { id: current.id, index });
        setSession(result.session);
      }
    } finally { setRunning(false); }
  }
  async function action(run: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await run(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Forespørselen feilet."); }
    finally { setBusy(false); }
  }
  async function openProduct(current: QuickSession, index: number, labels: boolean) {
    const result = await request("product", { id: current.id, index });
    if (!result.product) throw new Error("Den verifiserte produktvarianten er utilgjengelig.");
    setProduct({ index, row: result.product, labels });
  }

  const available = session?.rows.filter(row => row.status !== "synced" && row.status !== "conflict" && row.status !== "failed") ?? [];
  const success = session?.rows.filter(row => row.status === "synced").length ?? 0;

  return <section className="min-w-0 overflow-hidden rounded-snake-card border border-snake-border-default bg-snake-surface text-snake-text-primary">
    <header className="flex flex-wrap items-center justify-between gap-3 bg-snake-hero px-4 py-4 text-snake-text-on-dark sm:px-5">
      <div>
        <p className="text-xs font-semibold text-snake-text-on-dark-muted">Produkter</p>
        <h1 className="text-xl font-semibold sm:text-2xl">Hurtigregistrering</h1>
      </div>
      <div className="flex flex-wrap gap-2"><Button href="/products/full-registration" size="sm" variant="secondary">Full registrering</Button>
      <Button href="/products" size="sm" variant="secondary"><span className="inline-flex items-center gap-1.5"><ArrowLeft size={15} aria-hidden /> Produktlisten</span></Button></div>
    </header>
    <div className="grid gap-4 p-3 sm:p-4">
      <p className="text-xs text-snake-text-secondary">Lokalt testmiljø. Shopify simuleres. MVA og Zettle er ikke verifisert.</p>
      {!session && <fieldset disabled={busy} className="grid min-w-0 gap-3">
        <legend className="sr-only">Registreringsøkt</legend>
        <section className={panel + " grid gap-2 p-3"}>
          <h2 className="text-sm font-semibold">Øktstandarder</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-[.7fr_1fr_1.4fr_1fr_1fr]">
            <label className={label}>Salgspris (NOK)<input className={field} inputMode="decimal" placeholder="Pris per linje"
              value={defaults.price} onChange={e => updateDefaults({ price: e.target.value })} /></label>
            <label className={label}>Avgiftsbehandling<select className={field}
              value={defaults.tax} onChange={e => updateDefaults({ tax: e.target.value })}><TaxOptions /></select></label>
            <label className={label + " col-span-2 sm:col-span-1"}>Tagger<input className={field} placeholder="Kommaseparert" value={defaults.tags}
              onChange={e => updateDefaults({ tags: e.target.value })} /></label>
            <label className={label}>SKU<select className={field} value={defaults.sku}
              onChange={e => updateDefaults({ sku: e.target.value as Defaults["sku"] })}>
              <option value="none">Ingen SKU</option><option value="automatic">Automatisk SKU</option></select></label>
            <label className={label}>Ved tom strekkode<select className={field} value={defaults.barcode}
              onChange={() => updateDefaults({ barcode: "none" })}>
              <option value="none">Uten kode</option><option value="automatic" disabled>Automatisk kode (3C sperret)</option></select></label>
          </div>
        </section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold"><Barcode className="mr-1 inline" size={17} aria-hidden /> Produktlinjer</h2>
          <span className="text-xs text-snake-text-secondary">{rows.length} av {QUICK_REGISTRATION_LIMIT} linjer</span>
        </div>
        <ol className="grid gap-2">
          {rows.map((row, index) => <li key={row.key} className={panel + " px-3 py-2"}>
            <div className="mb-1 flex items-center justify-between gap-2 text-xs font-semibold">
              <span>Linje {index + 1}</span>
              {rows.length > 1 && <button type="button" className="underline" aria-label={`Fjern linje ${index + 1}`}
                onClick={() => { setRows(current => current.filter(item => item.key !== row.key)); setReview(null); }}>Fjern</button>}
            </div>
            <LineFields line={row} rowNumber={index + 1} canWriteCost={canWriteCost} update={patch => updateRow(row.key, patch)}
              onComplete={() => next(index)} focus={input => {
                if (input) focusFields.current.set(row.key, input); else focusFields.current.delete(row.key);
              }} />
            {errors[row.key] && <p className="mt-1 text-xs text-snake-danger" role="alert">{errors[row.key]}</p>}
          </li>)}
        </ol>
        <div className="flex flex-wrap justify-between gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={rows.length >= QUICK_REGISTRATION_LIMIT}
            onClick={append}><span className="inline-flex items-center gap-1.5"><Plus size={16} aria-hidden /> Legg til linje</span></Button>
          <Button type="button" size="sm" onClick={preview}>Forhåndsvis registrering</Button>
        </div>
        {review && <section className={panel + " p-3"} aria-label="Forhåndsvisning">
          <h2 className="font-semibold">Forhåndsvisning</h2>
          <p className="text-xs text-snake-text-secondary">Aktiv · upublisert · ingen lagerendring</p>
          <ul className="my-2 divide-y divide-snake-border-default text-sm">
            {review.lines.map((line, index) => <li key={index} className="grid gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <span className="break-words font-medium">{line.title}</span><span>{formatPrice(line.priceMinor)}</span>
              <span className="break-words text-xs text-snake-text-secondary">
                {line.sku.mode === "manual" ? line.sku.value : line.sku.mode === "automatic" ? "Automatisk SKU" : "Ingen SKU"}
                {" · "}{line.barcode.mode === "manufacturer" ? line.barcode.value : "Uten strekkode"}
                {" · "}{line.taxable === undefined ? "Butikkstandard" : line.taxable ? "Avgiftspliktig" : "Ikke avgiftspliktig"}
                {!!line.tags.length && " · " + line.tags.join(", ")}
                {line.costMinor !== undefined && " · Innkjøp " + formatPrice(line.costMinor)}
              </span>
            </li>)}
          </ul>
          <Button type="button" size="sm" onClick={() => void action(async () => {
            const result = await request("start", { id: review.id, lines: review.lines });
            if (!result.session) throw new Error("Oppdraget kunne ikke åpnes.");
            setSession(result.session);
            await process(result.session, result.session.rows.map(line => line.index));
          })}>Bekreft {review.lines.length} {review.lines.length === 1 ? "produkt" : "produkter"}</Button>
        </section>}
      </fieldset>}
      {session && <section className={panel + " grid gap-3 p-3"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Resultat</h2>
          <p className="text-sm" role="status">{success} av {session.rows.length} klare i Snake</p>
        </div>
        <progress className="w-full accent-snake-primary" max={session.rows.length} value={success} aria-label="Produkter klare i Snake" />
        <ol className="divide-y divide-snake-border-default">
          {session.rows.map(line => <li key={line.index} className="grid gap-2 py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{line.input.title}</span>
              <span className={line.error ? "text-snake-danger" : "text-snake-text-secondary"}>{statusText[line.status]}</span>
            </div>
            <p className="text-xs text-snake-text-secondary">{formatPrice(line.input.priceMinor)}
              {canReadCost && line.input.costMinor !== undefined && " · Innkjøp " + formatPrice(line.input.costMinor)}
              {line.sku && " · " + line.sku}{line.input.barcode.mode === "manufacturer" && " · " + line.input.barcode.value}</p>
            {line.error && <p className="text-xs text-snake-danger">{line.error}</p>}
            {line.productId && <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" size="sm" disabled={busy}
                onClick={() => void action(() => openProduct(session, line.index, false))}>Åpne produkt</Button>
              {line.input.barcode.mode === "manufacturer" && <Button type="button" variant="secondary" size="sm" disabled={busy}
                onClick={() => void action(() => openProduct(session, line.index, true))}><span className="inline-flex items-center gap-1.5"><Tags size={15} aria-hidden /> Produktetiketter</span></Button>}
            </div>}
            {line.correctable && <Button className="justify-self-start" type="button" variant="secondary" size="sm" disabled={busy}
              onClick={() => setCorrection({ index: line.index, line: quickLineForCorrection(line.input) })}>Korriger linje {line.index + 1}</Button>}
            {correction?.index === line.index && <fieldset disabled={busy} className="grid min-w-0 gap-2 rounded-snake-control border border-snake-border-default p-2">
              <legend className="px-1 text-xs font-semibold">Korriger linje {line.index + 1}</legend>
              <LineFields line={correction.line} rowNumber={line.index + 1} canWriteCost={canWriteCost}
                update={patch => setCorrection({ ...correction, line: { ...correction.line, ...patch } })} />
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={() => void action(async () => {
                  const result = await request("correct", { id: session.id, index: line.index,
                    line: resolveQuickLine(correction.line, defaultValues, canWriteCost) });
                  if (!result.session) throw new Error("Oppdraget mangler.");
                  setSession(result.session); setCorrection(null);
                  await process(result.session, [line.index]);
                })}>Lagre og prøv linjen på nytt</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setCorrection(null)}>Avbryt</Button>
              </div>
            </fieldset>}
          </li>)}
        </ol>
        <div className="flex flex-wrap gap-2">
          {running && <Button type="button" size="sm" variant="secondary" onClick={() => { paused.current = true; }}>Pause etter denne linjen</Button>}
          {!!available.length && <Button type="button" size="sm" disabled={busy}
            onClick={() => void action(() => process(session, available.map(line => line.index)))}>Fortsett og avstem</Button>}
          {!available.length && !session.rows.some(row => row.correctable) && <Button type="button" size="sm" variant="secondary"
            disabled={busy} onClick={() => { setSession(null); setReview(null); setRows([{ key: nextKey.current++, ...emptyLine() }]); setProduct(null); }}>Ny økt</Button>}
        </div>
      </section>}
      {product && session && <section className={panel + " p-3"}>
        <div className="mb-2 flex justify-between gap-2">
          <h2 className="font-semibold">{product.labels ? "Produktetiketter" : product.row.product_name}</h2>
          <Button type="button" size="sm" variant="ghost" onClick={() => setProduct(null)}>Lukk</Button>
        </div>
        {product.labels ? <ProductLabels key={product.row.id} products={[product.row]} bulk
          verifyRegistrationLabel={async code => (await request("validate-label", { id: session.id, index: product.index, code })).ok === true}
          onSaved={() => void action(() => openProduct(session, product.index, true))} /> :
          <p className="text-sm">{product.row.sku ?? "Ingen SKU"} · {product.row.barcode_values?.join(", ") || "Uten strekkode"} · Bekreftet i lokal katalog</p>}
      </section>}
      {message && <p className="text-sm text-snake-danger" role="alert">{message}</p>}
    </div>
  </section>;
}
