"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, ImagePlus, Layers3, Plus } from "lucide-react";
import { Button } from "@/app/components/design-system/Button";
import ProductLabels from "@/app/components/products/ProductLabels";
import type { ProductRow } from "@/app/components/products/types";
import { combinations, FULL_IMAGES, FULL_VARIANTS, IMAGE_BYTES, MAX_OPTION_AXES, resolveMatrixDefaults, variantName,
  type CategoryChoice, type FullImage, type FullInput, type FullProgress, type FullResult } from "@/lib/product-registration/full-registration";
import { defaultValues, emptyLine, resolveQuickLine, type QuickLine } from "@/lib/product-registration/quick-registration";

const field = "min-h-9 w-full rounded-snake-control border border-snake-border-default bg-snake-surface px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-snake-focus";
const label = "grid min-w-0 content-start gap-1 text-xs font-semibold text-snake-text-secondary";
const panel = "min-w-0 rounded-snake-card border border-snake-border-default bg-snake-surface-subtle p-3 sm:p-4";
const blank = { title: "", description: "", vendor: "", category: "", productType: "", tags: "" };
type DraftAxis = { id: string; name: string; values: string };
type MatrixLine = QuickLine & { costMode?: "inherit" | "none" | "own" };
type DraftImage = FullImage & { file: File; progress: number; state: "uploading" | "ready" | "failed" };
type Reply = { progress?: FullProgress; categories?: CategoryChoice[]; result?: FullResult | null; product?: ProductRow; ok?: boolean; error?: string; details?: Pick<FullInput, "description" | "category"> & { images: (FullImage & {url?:string})[] } };

async function send(payload: object): Promise<Reply> {
  const response = await fetch("/api/products/full-registration", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const reply = await response.json().catch(() => null);
  if (!response.ok) throw new Error(reply?.error ?? "Kunne ikke hente registreringen.");
  return reply;
}

const uploadUrl = (id: string) => "/api/products/full-registration/upload?id=" + encodeURIComponent(id);

function transfer(url: string, method: "PUT"|"POST", data: File|FormData, progress: (value: number) => void): Promise<void> {
  return new Promise((resolve,reject) => {
    const request=new XMLHttpRequest();
    request.open(method,url);
    request.timeout=60_000;
    if(data instanceof File)request.setRequestHeader("Content-Type",data.type);
    request.upload.onprogress=event=>{if(event.lengthComputable)progress(Math.floor(event.loaded/event.total*100));};
    request.onload=()=>request.status>=200 && request.status<300?resolve():reject(new Error("Bildet ble avvist."));
    request.onerror=request.ontimeout=()=>reject(new Error("Bildeopplastingen ble avbrutt."));
    request.send(data);
  });
}
export default function FullRegistration({ canWriteCost, livePilot }: { canWriteCost: boolean; livePilot: boolean }) {
  const [details, setDetails] = useState(blank);
  const [price, setPrice] = useState("");
  const [cost, setCost] = useState("");
  const [skuDefault, setSkuDefault] = useState<"none" | "automatic">("none");
  const [categoryQuery, setCategoryQuery] = useState("");
  const [categories, setCategories] = useState<CategoryChoice[]>([]);
  const [shopifyCategory, setShopifyCategory] = useState<CategoryChoice>();
  const [progress, setProgress] = useState<FullProgress>();
  const [tax, setTax] = useState("");
  const [axes, setAxes] = useState<DraftAxis[]>([]);
  const [edits, setEdits] = useState<Record<string, MatrixLine>>({});
  const [images, setImages] = useState<DraftImage[]>([]);
  const [review, setReview] = useState<{ id: string; input: FullInput }>();
  const [result, setResult] = useState<FullResult>();
  const [opened, setOpened] = useState<Reply>();
  const product = opened?.product;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const normalizedAxes = axes.map(axis => ({ name: axis.name.trim(), values: axis.values.split(",").map(v => v.trim()).filter(Boolean) }));
  const rows = combinations(normalizedAxes);
  const rowKey = (values: string[]) => JSON.stringify(axes.map((axis, i) => [axis.id, values[i]]));
  const update = (key: string, change: Partial<MatrixLine>) =>
    setEdits(previous => ({ ...previous, [key]: { ...(previous[key] ?? emptyLine()), ...change } }));

  useEffect(() => {
    let current = true;
    const pending = sessionStorage.getItem("snake-full-registration-pending");
    if (!pending) {
      void Promise.resolve().then(() => { if (current) setChecking(false); });
    } else {
      void send({ id: pending }).then(reply => {
        if (!current) return;
        if (reply.result) setResult(reply.result);
        else if (reply.progress) setProgress(reply.progress);
        else setError("Fant ingen fullført registrering med forrige ID. Kontroller at du bruker samme testkonto.");
      }).catch(() => { if (current) setError("Kunne ikke bekrefte forrige registrering. Hent siste resultat før du fortsetter."); })
        .finally(() => { if (current) setChecking(false); });
    }
    return () => { current = false; };
  }, []);

  async function upload(image: DraftImage) {
    const patch = (fields: Partial<DraftImage>) => setImages(previous => previous.map(item=>item.id===image.id?{...item,...fields}:item));
    patch({state:"uploading",progress:0});
    try {
      const updateProgress=(value:number)=>patch({progress:value});
      if (!livePilot) {
        await transfer(uploadUrl(image.id),"PUT",image.file,updateProgress);
        patch({state:"ready",progress:100});
        return;
      }
      const hash=await crypto.subtle.digest("SHA-256",await image.file.arrayBuffer());
      const metadata={digest:Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,"0")).join(""),
        mime:image.file.type,bytes:image.file.size};
      const stage=async(complete?:string)=>{
        const response=await fetch(uploadUrl(image.id),{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({...metadata,complete})});
        if(!response.ok)throw new Error("Shopify-opplasting er ikke bekreftet.");
        return response.json() as Promise<{id:string;target?:{url:string;resourceUrl:string;fields:{name:string;value:string}[]}}>;
      };
      const {id,target}=await stage();
      if(target){
        const form=new FormData();
        for(const field of target.fields)form.append(field.name,field.value);
        form.append("file",image.file);
        await transfer(target.url,"POST",form,updateProgress);
        await stage(target.resourceUrl);
      }
      patch({id,state:"ready",progress:100});
    }
    catch { patch({state:"failed"}); }
  }

  async function addImages(files: File[]) {
    setError("");
    if (files.length + images.length > FULL_IMAGES || files.some(file => file.size < 1 || file.size > IMAGE_BYTES ||
        !["image/png", "image/jpeg", "image/webp"].includes(file.type))) {
      setError("Velg opptil ti JPG-, PNG- eller WebP-bilder på maksimalt 10 MB hver.");
      return;
    }
    const added=files.map(file=>({id:crypto.randomUUID(),file,name:file.name,alt:"",state:"uploading" as const,progress:0}));
    setImages(previous=>[...previous,...added]);
    for(const image of added) await upload(image);
  }

  async function advanceRegistration(id: string) {
    for (let turn=0; turn<FULL_VARIANTS + FULL_IMAGES*2 + 2; turn++) {
      const reply=await send({id,advance:true});
      if(reply.result){setResult(reply.result);setProgress(undefined);return;}
      if(!reply.progress) throw new Error("Fant ingen pågående registrering.");
      setProgress(reply.progress);
      if(reply.progress.state!=="running")return;
    }
  }
  function preview() {
    setError("");
    try {
      if (!rows.length || normalizedAxes.some(axis => !axis.name)) throw new Error("Skriv inn variantvalg og verdier. Matrisen kan ha opptil 50 varianter.");
      const unique = (values: string[]) => new Set(values.map(v => v.toUpperCase())).size === values.length;
      if (!unique(normalizedAxes.map(axis => axis.name)) || normalizedAxes.some(axis => !unique(axis.values))) {
        throw new Error("Variantvalg og verdier må være entydige.");
      }
      if (images.some(image=>image.state!=="ready")) throw new Error("Fullfør bildeopplastingene eller fjern avviste bilder.");
      if (new Set(images.map(image=>image.id)).size!==images.length) throw new Error("Fjern doble bildefiler.");
      const variants = rows.map(values => {
        const line = resolveMatrixDefaults(edits[rowKey(values)] ?? emptyLine(),{cost,sku:skuDefault},canWriteCost);
        return resolveQuickLine({ ...line, title: details.title }, { ...defaultValues, price, tax }, canWriteCost);
      });
      const codes = variants.flatMap(v => v.barcode.mode === "manufacturer" ? [v.barcode.value.trim()] : []);
      const skus = variants.flatMap(v => v.sku.mode === "manual" ? [v.sku.value.trim()] : []);
      if (!unique(codes) || !unique(skus)) throw new Error("SKU og strekkode må være entydige i matrisen.");
      setReview({ id: crypto.randomUUID(), input: { ...details,
        tags: details.tags.split(",").map(t => t.trim()).filter(Boolean), axes: normalizedAxes, variants, shopifyCategoryId: shopifyCategory?.id,
        images: images.map(({id,name,alt})=>({id,name,alt})) } });
    } catch (issue) { setError(issue instanceof Error ? issue.message : "Kontroller produktfeltene."); }
  }

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : "Registreringen kunne ikke fullføres."); }
    finally { setBusy(false); }
  }

  return <section className="min-w-0 overflow-hidden rounded-snake-card border border-snake-border-default bg-snake-surface text-snake-text-primary">
    <header className="flex flex-wrap items-center justify-between gap-3 bg-snake-hero p-3 text-snake-text-on-dark sm:px-5 sm:py-4">
      <div className="flex items-center gap-2"><Layers3 size={21} aria-hidden /><h1 className="text-xl font-semibold sm:text-2xl">Full produktregistrering</h1></div>
      <Button href="/products/quick-registration" size="sm" variant="secondary"><span className="inline-flex items-center gap-1.5"><ArrowLeft size={15} aria-hidden /> Hurtigregistrering</span></Button>
    </header>
    <div className="grid gap-4 p-3 sm:p-4">
      <p className="text-xs text-snake-text-secondary">{livePilot ? "Avgrenset registreringsvindu." : "Lokalt testmiljø med simulert katalog."} MVA og Zettle gjenstår å verifisere.</p>
      {error && <p role="alert" className="rounded-snake-control border border-current px-3 py-2 text-sm text-red-700 dark:text-red-300">{error}</p>}
      {!review && !result && !progress && <fieldset disabled={busy || checking} className="grid min-w-0 gap-3">
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section className={panel + " grid gap-3"}>
            <h2 className="font-semibold">Produktinformasjon</h2>
            <label className={label}>Produktnavn<input className={field} value={details.title} maxLength={255} onChange={e => setDetails({ ...details, title: e.target.value })} /></label>
            <div className="grid gap-2 sm:grid-cols-2">
              {([["vendor","Leverandør"],["category","Kategori (lokal)"],["productType","Produkttype"],["tags","Tagger"]] as const).map(([key, name]) =>
                <label key={key} className={label}>{name}<input className={field} maxLength={key === "tags" ? 3000 : 255} value={details[key]}
                  placeholder={key === "tags" ? "Kommaseparert" : undefined} onChange={e => setDetails({ ...details, [key]: e.target.value })}/></label>)}
            </div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
              <label className={label}>Søk i Shopify-kategorier<input className={field} value={categoryQuery} maxLength={100}
                onChange={e=>setCategoryQuery(e.target.value)} /></label>
              <Button type="button" variant="secondary" className="self-end" onClick={()=>void act(async()=>{
                const reply=await send({categorySearch:categoryQuery});setCategories(reply.categories??[]);
                if(!reply.categories?.length)setError("Ingen kategorier funnet.");
              })}>Søk</Button>
            </div>
            {(categories.length>0 || shopifyCategory) && <label className={label}>Shopify-kategori
              <select className={field} value={shopifyCategory?.id??""} onChange={e=>setShopifyCategory(categories.find(entry=>entry.id===e.target.value))}>
                <option value="">Ingen Shopify-kategori</option>
                {shopifyCategory && !categories.some(entry=>entry.id===shopifyCategory.id) &&
                  <option value={shopifyCategory.id}>{shopifyCategory.name}</option>}
                {categories.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select></label>}
            <label className={label}>Beskrivelse<textarea className={field + " min-h-20 py-2"} value={details.description} maxLength={10000} rows={3}
              onChange={e => setDetails({ ...details, description: e.target.value })} /></label>
          </section>
          <section className={panel + " grid gap-3"}>
            <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">Produktbilder</h2><span className="text-xs">{images.length} av {FULL_IMAGES}</span></div>
            <label className="flex cursor-pointer items-center gap-2 rounded-snake-control border border-dashed border-snake-border-default p-3 text-sm">
              <ImagePlus size={18} aria-hidden /><span>Legg til bilder</span>
              <input type="file" className="sr-only" multiple accept="image/jpeg,image/png,image/webp" disabled={images.length >= FULL_IMAGES}
                onChange={e => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) void addImages(files); }} />
            </label>
            {images.map((image, index) => <div key={image.id} className="grid grid-cols-[4rem_minmax(0,1fr)] gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- User-selected local raster preview */}
              {image.state==="ready" && !livePilot ? <img className="h-16 w-16 rounded-snake-control object-cover" src={uploadUrl(image.id)} alt={image.alt || image.name} /> : <span className="text-xs" role="status">{image.state==="failed" ? "Avvist" : image.state==="ready" ? "Opplastet" : image.progress + " %"}</span>}
              <div className="min-w-0"><label className={label}>{index === 0 ? "Hovedbilde · alt-tekst" : "Alt-tekst"}
                <input className={field} value={image.alt} maxLength={255} onChange={e => setImages(images.map((item, i) => i === index ? { ...item, alt: e.target.value } : item))} />
              </label>{image.state==="failed" && <button type="button" className="mr-2 text-xs underline" onClick={()=>void upload(image)}>Prøv igjen</button>}
              <button type="button" disabled={image.state==="uploading"} className="mt-1 text-xs underline" onClick={() => setImages(images.filter((_, i) => i !== index))}>Fjern bilde {index + 1}</button></div>
            </div>)}
            <p className="text-xs text-snake-text-secondary">JPG, PNG eller WebP. Opptil 10 MB per bilde.</p>
          </section>
        </div>
        <section className={panel + " grid gap-3"}>
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Variantmatrise</h2>
            <Button size="sm" variant="secondary" type="button" disabled={axes.length >= MAX_OPTION_AXES}
              onClick={() => setAxes([...axes, { id: crypto.randomUUID(), name: "", values: "" }])}>
              <span className="inline-flex items-center gap-1"><Plus size={15} aria-hidden /> Variantvalg</span></Button></div>
          {axes.map((axis, index) => <div key={axis.id} className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
            <label className={label}>Valgnavn {index + 1}<input className={field} maxLength={50} placeholder="Farge"
              value={axis.name} onChange={e => setAxes(axes.map(item => item.id === axis.id ? { ...item, name: e.target.value } : item))} /></label>
            <label className={label}>Verdier {index + 1}<input className={field} maxLength={5100} placeholder="Svart, Blå"
              value={axis.values} onChange={e => setAxes(axes.map(item => item.id === axis.id ? { ...item, values: e.target.value } : item))} /></label>
            <Button size="sm" variant="secondary" type="button" onClick={() => setAxes(axes.filter(item => item.id !== axis.id))}>Fjern valg {index + 1}</Button>
          </div>)}
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={label}>Felles salgspris (NOK)<input className={field} inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} /></label>
            <label className={label}>Avgiftsbehandling<select className={field} value={tax} onChange={e => setTax(e.target.value)}>
              <option value="">Butikkstandard</option><option value="yes">Avgiftspliktig</option><option value="no">Ikke avgiftspliktig</option>
            </select></label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={label}>Felles SKU-strategi<select className={field} value={skuDefault}
              onChange={e=>setSkuDefault(e.target.value as "none"|"automatic")}>
              <option value="none">Ingen SKU</option><option value="automatic">Automatisk SKU</option></select></label>
            {canWriteCost && <label className={label}>Felles innkjøpspris (NOK)<input className={field} inputMode="decimal"
              value={cost} onChange={e=>setCost(e.target.value)} /></label>}
          </div>
          <p className="text-xs text-snake-text-secondary">{rows.length ? rows.length + " av " + FULL_VARIANTS + " varianter" : "Fyll ut variantvalgene og hold matrisen under eller lik 50 varianter."} · Automatisk strekkode er sperret.</p>
          {rows.map((values, index) => {
            const key = rowKey(values);
            const line: MatrixLine = edits[key] ?? emptyLine();
            return <fieldset key={key} className="grid min-w-0 gap-2 rounded-snake-control border border-snake-border-default p-2 sm:grid-cols-2 xl:grid-cols-4">
              <legend className="mx-1 px-1 text-sm font-semibold">{variantName(values)}</legend>
              <label className={label}>Produsentstrekkode<input aria-label={"Produsentstrekkode, variant " + (index + 1)} className={field + " font-mono"} maxLength={120} value={line.code} placeholder="Skann eller skriv"
                onChange={e => update(key,{ code: e.target.value })} /></label>
              <label className={label}>Salgspris (NOK)<input className={field} inputMode="decimal" placeholder={price || "Bruk felles pris"}
                value={line.price ?? ""} onChange={e => update(key,{ price: e.target.value || undefined })} /></label>
              <label className={label}>SKU<select className={field} value={line.skuMode ?? "inherit"} onChange={e => update(key,{ skuMode: e.target.value==="inherit"?undefined:e.target.value as QuickLine["skuMode"] })}>
                <option value="inherit">Bruk felles strategi</option><option value="none">Ingen SKU</option><option value="manual">Manuell SKU</option><option value="automatic">Automatisk SKU</option>
              </select></label>
              {line.skuMode === "manual" && <label className={label}>Manuell SKU<input className={field} maxLength={64} value={line.sku} onChange={e => update(key,{ sku: e.target.value })} /></label>}
                            {canWriteCost && <label className={label}>Innkjøpspris<select className={field} value={line.costMode??"inherit"}
                onChange={e=>update(key,{costMode:e.target.value as MatrixLine["costMode"]})}>
                <option value="inherit">Bruk felles innkjøpspris</option><option value="none">Ingen innkjøpspris</option>
                <option value="own">Egen innkjøpspris</option></select></label>}
              {canWriteCost && line.costMode==="own" && <label className={label}>Innkjøpspris (NOK)<input className={field} inputMode="decimal" value={line.cost}
                onChange={e => update(key,{ cost: e.target.value })} /></label>}
            </fieldset>;
          })}
        </section>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={preview} disabled={!rows.length || busy || checking}>Forhåndsvis registrering</Button>
          <Button type="button" variant="secondary" onClick={() => void act(async () => {
            const reply = await send({}); if (reply.result) setResult(reply.result); else if(reply.progress)setProgress(reply.progress); else setError("Fant ingen tidligere fullregistrering.");
          })}>Hent siste resultat</Button>
        </div>
      </fieldset>}
      {review && !result && !progress && <section className={panel + " grid gap-3"}>
        <h2 className="font-semibold">Bekreft registrering av {review.input.title}</h2>
        <p className="text-sm">Aktivt, upublisert produkt · {review.input.variants.length} varianter · {review.input.images.length} bilder</p>
        <ul className="grid gap-1 text-sm">
          {review.input.variants.map((variant, index) => <li key={index} className="rounded-snake-control border border-snake-border-default p-2">
            <strong>{variantName(rows[index])}</strong> · {new Intl.NumberFormat("nb-NO", { style: "currency", currency: "NOK" }).format(variant.priceMinor / 100)}
            {variant.barcode.mode === "manufacturer" && " · " + variant.barcode.value}
            {variant.sku.mode === "manual" && " · " + variant.sku.value}
            {variant.sku.mode === "automatic" && " · Automatisk SKU"}
          </li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void act(async () => {
            sessionStorage.setItem("snake-full-registration-pending", review.id);
            const reply = await send(review);
            if (reply.result) setResult(reply.result);
            else if(reply.progress){setProgress(reply.progress);sessionStorage.setItem("snake-full-registration-pending",reply.progress.id);await advanceRegistration(reply.progress.id);}
            else throw new Error("Fant ingen bekreftet registrering.");
          })}>{busy ? "Registrerer …" : "Bekreft registrering"}</Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setReview(undefined)}>Tilbake til produktet</Button>
        </div>
      </section>}
      {progress && !result && <section className={panel + " grid gap-3"} aria-live="polite">
        <h2 className="font-semibold">{progress.title}</h2>
        <p className="text-sm">{progress.variants.verified} av {progress.variants.total} varianter verifisert · {progress.images.verified} av {progress.images.total} bilder verifisert</p>
        <p className="text-sm">{progress.state==="waiting" ? "Avventer avstemming. Samme steg skrives ikke på nytt." :
          progress.state==="rejected" ? "Avvik funnet. Registreringen krever manuell avklaring." : "Registreringen kan fortsette."}</p>
        {progress.state!=="rejected" && <Button type="button" disabled={busy}
          onClick={()=>void act(()=>advanceRegistration(progress.id))}>{busy ? "Kontrollerer …" : "Gjenoppta registrering"}</Button>}
      </section>}
      {result && <section className={panel + " grid gap-3"}>
        <h2 className="font-semibold">{result.title} er klar i Snake</h2>
        <ul className="grid gap-2">{result.variants.map(variant => <li key={variant.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-snake-control border border-snake-border-default p-2 text-sm">
          <div><strong>{variant.name}</strong>{variant.sku && " · " + variant.sku}{variant.barcode && " · " + variant.barcode}
            {variant.costMinor !== undefined && " · Innkjøp " + (variant.costMinor / 100).toLocaleString("nb-NO", { style: "currency", currency: "NOK" })}</div>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void act(async () => {
            setOpened(await send({ id: result.id, variant: variant.id }));
          })}>{variant.barcode ? "Produkt og etikett" : "Åpne produkt"}</Button>
        </li>)}</ul>
        {product && <div className="grid gap-2"><h3 className="font-semibold">{product.product_name} {product.variant_name}</h3>
          {product.vendor && <p className="text-sm">Leverandør: {product.vendor}</p>}
          {opened?.details?.category && <p className="text-sm">Kategori: {opened?.details.category}</p>}
          {opened?.details?.description && <p className="whitespace-pre-wrap text-sm">{opened?.details.description}</p>}
          {opened?.details?.images.filter(image=>image.url || (!livePilot && image.id)).map((image, index) => <div key={index}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Persisted local raster preview */}
            <img className="max-h-36 rounded-snake-control object-contain" src={image.url ?? uploadUrl(image.id)} alt={image.alt || image.name} />
          </div>)}
          {!!product.barcode_values?.length && <ProductLabels key={product.id} products={[product]} onSaved={() => {}}
            verifyRegistrationLabel={async code => (await send({ id: result.id, variant: product.id, code })).ok === true} />}
        </div>}
        <Button type="button" variant="secondary" onClick={() => {
          sessionStorage.removeItem("snake-full-registration-pending");
          setResult(undefined); setOpened(undefined); setReview(undefined); setDetails(blank);
          setEdits({}); setAxes([]); setImages([]); setPrice(""); setTax(""); setCost(""); setSkuDefault("none");
          setShopifyCategory(undefined); setCategories([]); setCategoryQuery(""); setError("");
        }}>Registrer nytt produkt</Button>
      </section>}
    </div>
  </section>;
}
