"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { LagerDropdown } from "../components/lager/LagerDropdown";
import { LagerToolbar } from "../components/lager/LagerToolbar";
import { LagerHero } from "../components/lager/LagerHero";
import { LagerViewTabs } from "../components/lager/LagerViewTabs";
import SnakeToast from "../components/SnakeToast";
import { useSearchParams } from "next/navigation";
import { useRef } from "react";
import ProductLabels from "../components/products/ProductLabels";
import CatalogSyncAdmin from "../components/products/CatalogSyncAdmin";
import ProductIdentity from "../components/products/ProductIdentity";
import QuantityDiff from "../components/products/QuantityDiff";
import PlacementDisplay from "../components/products/PlacementDisplay";
import { ZONE_STYLES } from "../components/products/constants";
import MobileProductCard from "../components/products/MobileProductCard";
import type {
  ProductRow,
  ZoneOption,
  LocationOption,
} from "../components/products/types";
import { getMeta } from "../components/products/utils";
import EditPlacementModal from "../components/products/EditPlacementModal";
import StockMovementModal from "../components/products/StockMovementModal";
import { useProductsActions } from "../components/products/useProductsActions";
import RoleGate from "../components/auth/RoleGate";
import type { Role } from "@/lib/auth/roles";



function ProductsPageContent() {
  const [page,setPage]=useState(1);
  const [matchedTotal,setMatchedTotal]=useState(0);
  const [summary,setSummary]=useState({
    total:0, missing:0, diff:0, barcodePresent:0, barcodeMissing:0, barcodeUnknown:0, tagsUnknown:0, barcodeDuplicate:0, barcodeProblem:0,
  });
  const [tags, setTags] = useState<string[]>([]);
  const [tag, setTag] = useState("");
  const [barcodeInput, setBarcodeInput] = useState("");
  const [barcode, setBarcode] = useState("");
  const [barcodeStatus, setBarcodeStatus] = useState("all");
  const [barcodeMatches, setBarcodeMatches] = useState(0);
  const [showLabels, setShowLabels] = useState(false);
  const [collections,setCollections]=useState<{title:string;handle:string|null}[]>([]);
  const [loadError,setLoadError]=useState<string|null>(null);
  const [inventoryId,setInventoryId]=useState('');
  const [locationFilter,setLocationFilter]=useState('all');
  const requestSequence=useRef(0);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [zones, setZones] = useState<ZoneOption[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [sortMode, setSortMode] = useState<"az" | "za">("az");
  const [editing, setEditing] = useState<ProductRow | null>(null);
  const [movementProduct, setMovementProduct] = useState<ProductRow | null>(null);
  const [movementQty, setMovementQty] = useState("1");
  const [movementReason, setMovementReason] = useState("manual_sale");
  const [movementNote, setMovementNote] = useState("");

  const [newLocation, setNewLocation] = useState("");
  const [newQuantity, setNewQuantity] = useState("0");
  const [saveSaving, setSaveSaving] = useState(false);
  const [toast, setToast] = useState<{
  message: string;
  tone: "success" | "error";
} | null>(null);
  const [recentlyUpdated, setRecentlyUpdated] = useState(false);
  const searchParams = useSearchParams();
  const tableRef = useRef<HTMLDivElement | null>(null);

const [role, setRole] = useState<Role | null>(null);

useEffect(() => {
  let active = true;
  async function loadRole() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data } = await supabase.from("profiles").select("role, active").eq("id", user.id).single();
    if (active) setRole(data?.active ? (data.role as Role) : null);
  }
  void loadRole();
  return () => { active = false; };
}, []);

const canWrite =
  role === "admin" ||
  role === "user" ||
  role === "warehouse";



  const statusParam = searchParams.get("status");
  const statusFilter = statusParam && ['missing','zone','location','diff'].includes(statusParam) ? statusParam as 'missing'|'zone'|'location'|'diff' : 'all';

  const [zoneFilter, setZoneFilter] = useState("all");
  const [collectionFilter, setCollectionFilter] = useState("all");


function showToast(message: string, tone: "success" | "error" = "success") {
  setToast({ message, tone });
  setTimeout(() => setToast(null), 3200);
}





  const loadData=useCallback(async()=>{
    const sequence=++requestSequence.current;setLoading(true);setLoadError(null);
    try {
      const params=new URLSearchParams({q:query,status:statusFilter,zone:zoneFilter,location:locationFilter,collection:collectionFilter,sort:sortMode,page:String(page)});
      if (barcode) {
        // An exact scan searches the whole register, independent of stock and tag filters.
        for (const key of ["q", "status", "zone", "location", "collection"]) params.delete(key);
        params.set("barcode", barcode);
      } else {
        params.set("tag", tag);
        params.set("barcodeStatus", barcodeStatus);
      }
      const response=await fetch('/api/products?'+params,{cache:'no-store'});const data=await response.json();
      if(!response.ok)throw Error(data.error||'Kunne ikke hente produkter');
      if(sequence!==requestSequence.current)return;
      setProducts(data.products);setLocations(data.locations);setZones(data.zones);setCollections(data.collections);setSummary(data.summary);setMatchedTotal(data.total);setPage(data.page);
      setTags(data.tags);setBarcodeMatches(data.barcodeMatches);
    } catch(error) {if(sequence===requestSequence.current){setLoadError(error instanceof Error?error.message:'Kunne ikke hente produkter');setProducts([]);}}
    finally {if(sequence===requestSequence.current)setLoading(false);}
  },[query,statusFilter,zoneFilter,locationFilter,collectionFilter,sortMode,page,barcode,barcodeStatus,tag]);
  useEffect(() => {
    // Fetch lifecycle: mark a new request loading and invalidate its result on cleanup.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadData();
    const invalidate = () => { requestSequence.current++; };
    return invalidate;
  }, [loadData]);
  function selectInventory(product:ProductRow,id:string){const row=product.inventory.find(i=>i.id===id);setInventoryId(id);setNewLocation(row?.locations?.id??'');setNewQuantity(String(row?.quantity??0));}

function openModal(product: ProductRow) {
  setEditing(product);
  selectInventory(product,product.inventory.length===1?product.inventory[0].id:"");
}

const filtered=products;
const total=summary.total,missingCount=summary.missing,diffCount=summary.diff;

const {
  handleSave,
} = useProductsActions({




  editing,
  inventoryId,
  setEditing,
  newLocation,
  setNewLocation,
  newQuantity,
  setNewQuantity,
  saveSaving,
  setSaveSaving,


  loadData,
  showToast,
  setRecentlyUpdated,
});

  return (
    <>
  <section className="overflow-hidden rounded-snake-card bg-snake-surface text-snake-text-primary shadow-snake-overlay sm:rounded-snake-shell">
  <LagerHero
    eyebrow="SNAKE / Produkter"
    title="Varesøk"
    description="Velg en konkret lagerlokasjon. Sonen bestemmes automatisk av lokasjonen."
    searchValue={query}
    onSearchChange={value=>{setPage(1);setQuery(value);}}
    searchPlaceholder="SKU, produktnavn, sone eller lokasjon"
  />



{role === "admin" && <CatalogSyncAdmin onProgress={loadData} />}
<LagerToolbar
  left={
    <LagerViewTabs
      activeId={statusFilter}
      ariaLabel="Produktvisning"
      items={[
        { id: "all", label: "Alle" },
        { id: "missing", label: "Mangler" },
        { id: "zone", label: "Har sone" },
        { id: "location", label: "Har lokasjon" },
        { id: "diff", label: "Beholdningsforskjeller" },
      ]}
      onChange={(id) => {
        const key = id as
          | "all"
          | "missing"
          | "zone"
          | "location"
          | "diff";
        setPage(1);
        const url = new URL(window.location.href);
        url.searchParams.set("status", key);
        window.history.replaceState(null, "", url.toString());
      }}
    />
  }
  right={
    <>
      <LagerDropdown
      variant="dark"
        value={collectionFilter}
        onChange={v=>{setPage(1);setCollectionFilter(v);}}
        width="w-full sm:w-[240px]"
        options={[
          { value: "all", label: "Alle collections" },
          ...collections.map((collection) => ({
            value: collection.title,
            label: collection.title,
          })),
        ]}
      />

      <LagerDropdown variant="dark" value={locationFilter} onChange={v=>{setPage(1);setLocationFilter(v);}} options={[{value:'all',label:'Alle lokasjoner'},...locations.map(l=>({value:l.id,label:l.code}))]} />
      <LagerDropdown
      variant="dark"
        value={zoneFilter}
        onChange={v=>{setPage(1);setZoneFilter(v);}}
        width="w-full sm:w-[200px]"
        options={[
          { value: "all", label: "Alle soner" },
          ...zones.map((zone) => ({
            value: zone.id,
            label: `${zone.code} — ${zone.name}`,
          })),
        ]}
      />
    </>
  }
/>
<section className="space-y-3 border-t border-snake-border-default px-5 py-4">
  <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
    event.preventDefault();
    setPage(1);
    setBarcode(barcodeInput);
    setShowLabels(true);
  }}>
    <label className="grid gap-1 text-sm">Skann eller skriv strekkode
      <input type="text" autoComplete="off" spellCheck={false} maxLength={250}
        className="rounded-snake-action border border-snake-border-default p-2"
        value={barcodeInput} onChange={event => setBarcodeInput(event.target.value)} />
    </label>
    <button type="submit" className="rounded-snake-action border border-snake-border-default p-2">Finn strekkode</button>
    {barcode && <button type="button" className="rounded-snake-action border border-snake-border-default p-2"
      onClick={() => { setBarcode(""); setBarcodeInput(""); setPage(1); }}>Avslutt oppslag</button>}
  </form>
  {barcode && !loading && !loadError && <p role="status">
    {barcodeMatches === 0 ? "Ingen treff blant strekkodene som er synkronisert til Snake." :
      barcodeMatches === 1 ? "Én variant har denne strekkoden." :
      barcodeMatches + " varianter har denne strekkoden. Kontroller produkt og variant før du velger."}
  </p>}
  {!barcode && <div className="flex flex-wrap items-end gap-3">
    <label className="grid gap-1 text-sm">Strekkodestatus
      <select className="rounded-snake-action border border-snake-border-default p-2" value={barcodeStatus}
        onChange={event => { setBarcodeStatus(event.target.value); setPage(1); setShowLabels(true); }}>
        <option value="all">Alle aktive varianter</option>
        <option value="present">Med kode</option>
        <option value="missing">Bekreftet uten kode</option>
        <option value="unknown">Ukjent strekkodestatus</option>
        <option value="duplicate">Duplikater</option>
        <option value="problem">Problematiske</option>
      </select>
    </label>
    <label className="grid gap-1 text-sm">Produkttagg
      <select className="max-w-60 rounded-snake-action border border-snake-border-default p-2" value={tag}
        onChange={event => { setTag(event.target.value); setPage(1); }}>
        <option value="">Alle tagger</option>
        {tags.map(value => <option key={value}>{value}</option>)}
      </select>
    </label>
  </div>}
  {!loading && !loadError && !barcode && <p className="text-sm text-snake-text-secondary">
    {summary.barcodePresent} med kode · {summary.barcodeMissing} bekreftet uten kode · {summary.barcodeUnknown} med ukjent strekkodestatus · {summary.tagsUnknown} med ukjent taggstatus · {summary.barcodeDuplicate} med duplikat · {summary.barcodeProblem} med problematiske koder
    {barcodeStatus !== "all" && " · Inkludert inaktive varianter"}
  </p>}
  <button type="button" aria-expanded={showLabels} aria-controls="product-labels-panel" onClick={() => setShowLabels(!showLabels)}
    className="rounded-snake-action border border-snake-border-default p-2">Strekkoder og produktetiketter</button>
  <div id="product-labels-panel" hidden={!showLabels}>
    <ProductLabels lookupCode={barcode} visible={showLabels} products={showLabels && !loading && !loadError ? products : []} onSaved={loadData} />
  </div>
</section>
{!loading&&!loadError&&<div className="px-5 py-3 text-sm text-snake-text-secondary">{total} {barcode || barcodeStatus !== "all" ? "varianter" : "aktive varianter"} · {missingCount} med positiv beholdning uten gyldig lokasjon · {diffCount} med registrert beholdningsforskjell (ikke bekreftede lagerfeil).</div>}
{loadError&&<div role="alert" className="p-5 text-snake-danger">{loadError} <button className="underline" onClick={()=>void loadData()}>Prøv igjen</button></div>}
  <div
  ref={tableRef}
  className="border-t border-snake-border-default bg-snake-surface px-5 py-6 sm:px-8 sm:py-7"
>
            <div
  className={`overflow-hidden rounded-snake-action border border-snake-border-default bg-snake-surface shadow-snake-card transition duration-500 ${
    recentlyUpdated ? "ring-2 ring-snake-brand/35" : ""
  }`}
>
           <div className="flex flex-col gap-3 border-b border-snake-border-default bg-snake-surface-subtle px-5 py-5 sm:flex-row sm:items-start sm:justify-between sm:px-6">
  <div>
    <h2 className="text-lg font-semibold tracking-tight text-snake-text-primary">
      Produktliste
    </h2>

    <p className="mt-1 text-sm text-snake-text-secondary">
      {loading?'Henter produkter …':loadError?'Produktdata er utilgjengelige.':'Samlet Snake-beholdning inkluderer alle registrerte lagerposter.'}
    </p>
  </div>

  <div className="flex flex-col gap-2 sm:items-end">
    <p className="shrink-0 text-xs font-semibold uppercase tracking-[0.14em] text-snake-text-disabled sm:pt-1 sm:text-right">
      {loading
        ? "Henter produkter"
        : loadError ? "Henting feilet" : `Viser ${filtered.length} av ${matchedTotal} treff · ${total} varianter totalt`}
    </p>

    {query && (
      <button
        onClick={() => setQuery("")}
        className="w-full rounded-snake-action border border-snake-border-strong bg-snake-surface px-4 py-3 text-sm font-semibold text-snake-text-secondary transition hover:bg-snake-surface-subtle sm:w-auto sm:py-2"
      >
        Nullstill søk
      </button>
    )}
  </div>
</div>

              <div className="divide-y divide-neutral-100 lg:hidden">
                {loading ? (
                  <Empty text="Laster produkter..." />
                ) : filtered.length === 0 ? (
                  <Empty text={loadError?"Kunne ikke hente produktlisten.":"Ingen treff."} />
                ) : (
                  filtered.map((product) => (
                    <MobileProductCard
                    
  key={product.id}
  product={product}
  meta={getMeta(product)}
  canWrite={canWrite}
  onEdit={() => {
  if (!canWrite) return;
  openModal(product);
}}
  
/>
                  ))
                )}
              </div>

              <div className="hidden min-h-[680px] overflow-x-auto lg:block">
                <table className="min-w-full table-fixed border-collapse">
                  <thead className="bg-snake-surface text-left text-xs uppercase tracking-[0.14em] text-snake-text-muted">
                    <tr>
  <th className="px-5 py-4 font-semibold">
    <button
      onClick={() => {setPage(1);setSortMode((current) => (current === "az" ? "za" : "az"));}}
      className="inline-flex items-center gap-1 uppercase tracking-[0.14em] hover:text-snake-link"
    >
      Produkt {sortMode === "az" ? "A–Å" : "Å–A"}
    </button>
  </th>

  <th className="w-[150px] px-5 py-4 font-semibold">SKU</th>
  <th className="w-[155px] px-5 py-4 font-semibold">Antall</th>
  <th className="w-[190px] px-5 py-4 font-semibold">Sone</th>
  <th className="w-[100px] px-5 py-4 font-semibold">Lokasjon</th>
</tr>
                  </thead>

                  <tbody>
                    {loading ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="px-5 py-12 text-sm text-snake-text-muted"
                        >
                          Laster produkter...
                        </td>
                      </tr>
                    ) : filtered.length === 0 ? (
                      <tr>
                        <td
                        colSpan={5}
                          className="px-5 py-12 text-sm text-snake-text-muted"
                        >
                          {loadError?"Kunne ikke hente produktlisten.":"Ingen treff."}
                        </td>
                      </tr>
                    ) : (
                      filtered.map((product) => {
                        const meta = getMeta(product);

                        return (
                          <tr
  key={product.id}
  onDoubleClick={() => {
  window.location.href = `/products/${product.id}`;
}}
  className={`h-[104px] cursor-pointer border-t transition ${
  meta.status === "missing"
      ? "border-l-4 border-l-snake-brand/45 border-t-snake-border-subtle bg-snake-warning-surface/38"
      : "border-l-4 border-l-transparent border-t-snake-border-subtle bg-snake-surface"
} hover:bg-snake-primary/[0.025]`}
>
<td className="px-5 py-5 align-middle text-sm text-snake-text-primary">
  <ProductIdentity product={product} />
</td>

<td className="w-[150px] px-5 py-5 align-middle text-xs font-semibold text-snake-text-secondary">
  {product.sku ? (
    <span className="block truncate">{product.sku}</span>
  ) : (
    <span className="block truncate text-snake-danger">Mangler SKU</span>
  )}
</td>

<td className="w-[170px] px-5 py-5 align-middle text-sm font-medium text-snake-text-primary">
  <div className="flex flex-col gap-2">
    <QuantityDiff product={product} meta={meta} />

{canWrite && (
    <button
      onClick={(e) => {
        e.stopPropagation();
        setMovementProduct(product);
      }}
      className="w-fit text-xs font-semibold text-snake-brand-strong underline-offset-4 hover:underline"
    >
      Registrer uttak
    </button>
    )}
  </div>
</td>

<td className="w-[190px] px-5 py-5 align-middle text-sm">
  {meta.zoneLabel ? (
  <span
    className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
      meta.zoneCode && ZONE_STYLES[meta.zoneCode]
        ? ZONE_STYLES[meta.zoneCode]
        : "border-snake-primary/20 bg-snake-primary/5 text-snake-link"
    }`}
  >
    {meta.zoneLabel}
  </span>
) : (
  <span className="text-xs font-semibold text-snake-text-disabled">
    Ingen sone
  </span>
)}
</td>

<td className="w-[140px] px-5 py-5 align-middle text-sm">
  {meta.locationCode ? (
    <PlacementDisplay meta={meta} />
  ) : canWrite ? (
  <button
      onClick={(e) => {
        e.stopPropagation();
        openModal(product);
      }}
      className="text-xs font-semibold text-snake-link underline"
    >
      Sett lokasjon
    </button>
  ) : (
    <span className="text-xs text-snake-text-disabled">Ingen lokasjon</span>
  )}
</td>             
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        {!loadError&&<nav aria-label="Produktsider" className="flex items-center justify-center gap-4 p-4"><button disabled={loading||page<=1} onClick={()=>setPage(p=>p-1)}>Forrige</button><span aria-live="polite">Side {page} av {Math.max(1,Math.ceil(matchedTotal/50))}</span><button disabled={loading||page*50>=matchedTotal} onClick={()=>setPage(p=>p+1)}>Neste</button></nav>}
        </section>


<SnakeToast message={toast?.message ?? null} tone={toast?.tone ?? "success"} />
      {canWrite && editing && (
  <EditPlacementModal
    editing={editing}
    inventoryId={inventoryId}
    onInventoryChange={id=>selectInventory(editing,id)}
    locations={locations}
    zones={zones}
    newLocation={newLocation}
    setNewLocation={setNewLocation}
    newQuantity={newQuantity}
    setNewQuantity={setNewQuantity}
    saveSaving={saveSaving}
    onClose={() => {
      setEditing(null);
      setNewLocation("");
      setNewQuantity("0");
    }}
    onSave={handleSave}
  />
)}

{canWrite && movementProduct && (
  <StockMovementModal
    product={movementProduct}
    movementQty={movementQty}
    setMovementQty={setMovementQty}
    movementReason={movementReason}
    setMovementReason={setMovementReason}
    movementNote={movementNote}
    setMovementNote={setMovementNote}
    movementSaving={false}
    onClose={() => {
      setMovementProduct(null);
    }}
    onComplete={async()=>{setMovementProduct(null);await loadData();}}
  />
)}
    </>
  );
}
  


function Empty({ text }: { text: string }) {
  return <div className="px-5 py-10 text-sm text-snake-text-muted">{text}</div>;
}

export default function ProductsPage() {
  return (
    <RoleGate allowedRoles={["admin", "user", "warehouse"]} withinAppShell>
      <Suspense fallback={null}>
        <ProductsPageContent />
      </Suspense>
    </RoleGate>
  );
}
