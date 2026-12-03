"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Search, SlidersHorizontal, Tags } from "lucide-react";
import { Button } from "../components/design-system/Button";
import SnakeToast from "../components/SnakeToast";
import { useSearchParams } from "next/navigation";
import BarcodeLab from "./barcode-lab/BarcodeLab";
import { useRef } from "react";
import ProductLabels from "../components/products/ProductLabels";
import CatalogSyncAdmin from "../components/products/CatalogSyncAdmin";
import CompactProductList from "../components/products/CompactProductList";
import type {
  ProductRow,
  ZoneOption,
  LocationOption,
} from "../components/products/types";
import EditPlacementModal from "../components/products/EditPlacementModal";
import StockMovementModal from "../components/products/StockMovementModal";
import { useProductsActions } from "../components/products/useProductsActions";
import RoleGate from "../components/auth/RoleGate";
import type { Role } from "@/lib/auth/roles";

function ProductsPageContent() {
  const [page,setPage]=useState(1);
  const [matchedTotal,setMatchedTotal]=useState(0);
  const [summary,setSummary]=useState({
    total:0, barcodePresent:0, barcodeMissing:0, barcodeUnknown:0, barcodeDuplicate:0,
  });
  const [tags, setTags] = useState<string[]>([]);
  const [tag, setTag] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [searchMode, setSearchMode] = useState("product");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [inactive, setInactive] = useState(false);
  const [selected, setSelected] = useState<Record<string, ProductRow>>({});
  const [barcode, setBarcode] = useState("");
  const [barcodeStatus, setBarcodeStatus] = useState("all");
  const [barcodeMatches, setBarcodeMatches] = useState(0);
  const [showLabels, setShowLabels] = useState(false);
  const [showAssignment, setShowAssignment] = useState(false);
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

const [canRegister, setCanRegister] = useState(false);
const [role, setRole] = useState<Role | null>(null);

useEffect(() => {
  let active = true;
  async function loadRole() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data } = await supabase.from("profiles").select("role, active").eq("id", user.id).single();
    if (active) setRole(data?.active ? (data.role as Role) : null);
    if (data?.active && (process.env.NODE_ENV !== "development" || process.env.NEXT_PUBLIC_QUICK_REGISTRATION === "1")) {
      const response = await fetch("/api/products/quick-registration", { cache: "no-store" }).catch(() => null);
      if (active) setCanRegister(response?.ok === true);
    }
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
      const params=new URLSearchParams({q:query,status:statusFilter,zone:zoneFilter,location:locationFilter,collection:collectionFilter,sort:sortMode,page:String(page),inactive:inactive ? "1" : "0"});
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
  },[query,statusFilter,zoneFilter,locationFilter,collectionFilter,sortMode,page,barcode,barcodeStatus,tag,inactive]);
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

  function updateStatus(status: string) {
    setPage(1);
    const url = new URL(window.location.href);
    if (status === "all") url.searchParams.delete("status");
    else url.searchParams.set("status", status);
    window.history.replaceState(null, "", url);
  }

  function resetFilters() {
    updateStatus("all");
    setSearchInput(""); setQuery(""); setBarcode(""); setSearchMode("product");
    setTag(""); setBarcodeStatus("all"); setZoneFilter("all"); setLocationFilter("all");
    setCollectionFilter("all"); setInactive(false);
  }

  const selectedRows = Object.values(selected).map(row => products.find(product => product.id === row.id) ?? row);
  const field = "h-9 min-w-0 rounded-snake-control border border-snake-border-default bg-snake-surface px-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-snake-focus";
  const activeFilters = Number(inactive) + (barcode ? 0 : [barcodeStatus, collectionFilter, zoneFilter, locationFilter, statusFilter].filter(value => value !== "all").length + Number(Boolean(tag)));
  const button = field + " font-medium hover:bg-snake-surface-subtle disabled:opacity-50";
  const filterOptions = [
    ["all", "Alle strekkodestatuser"], ["present", "Med strekkode"], ["missing", "Uten strekkode"],
    ["unknown", "Ukjent strekkode"], ["duplicate", "Konflikter"], ["problem", "Problematiske koder"],
  ];
  const metrics = [
    ["all", "Aktive varianter", summary.total], ["present", "Med strekkode", summary.barcodePresent],
    ["missing", "Uten strekkode", summary.barcodeMissing], ["unknown", "Ukjent", summary.barcodeUnknown],
    ["duplicate", "Konflikter", summary.barcodeDuplicate],
  ] as const;

  if (process.env.NODE_ENV === "development" && role === "admin" && showAssignment) {
    return <BarcodeLab selected={selectedRows} onBack={() => { setShowAssignment(false); void loadData(); }} />;
  }

  return (
    <>
      <section className="min-w-0 rounded-snake-card border border-snake-border-default bg-snake-surface text-snake-text-primary">
        <header className="flex flex-wrap items-end justify-between gap-3 rounded-t-snake-card bg-snake-hero px-3 py-3 text-snake-text-on-dark sm:px-5 sm:py-4">
          <h1 className="text-[length:var(--snake-text-display-page-mobile-size)] leading-tight font-semibold tracking-tight">Produkter</h1>
          {canRegister &&
            <Button href="/products/quick-registration" size="sm" variant="secondary">Nytt produkt</Button>}
          <form role="search" className="flex w-full flex-wrap items-center gap-2 sm:w-auto" onSubmit={event => {
            event.preventDefault();
            setPage(1);
            setBarcode(searchMode === "barcode" ? searchInput : "");
            setQuery(searchMode === "product" ? searchInput : "");
          }}>
            <select aria-label="Søketype" className={field + " text-snake-text-primary"} value={searchMode}
              onChange={e => { setSearchMode(e.target.value); setPage(1); setBarcode(""); setQuery(""); setSearchInput(""); }}>
              <option value="product">Produkt</option><option value="barcode">Strekkode</option>
            </select>
            <input type="search" value={searchInput} onChange={e => setSearchInput(e.target.value)} autoComplete="off"
              spellCheck={false} maxLength={searchMode === "barcode" ? 250 : 200}
              aria-label={searchMode === "barcode" ? "Skann eller skriv strekkode" : "Søk produkter"}
              placeholder={searchMode === "barcode" ? "Skann eller skriv strekkode" : "Navn, SKU, sone eller lokasjon"}
              className={field + " flex-1 text-snake-text-primary sm:w-64"} />
            <Button size="sm" type="submit"><span className="inline-flex items-center gap-1.5"><Search size={16} aria-hidden="true" />Søk</span></Button>
          </form>
        </header>
        {role === "admin" && <CatalogSyncAdmin onProgress={loadData} />}
        <div className="grid grid-cols-5 divide-x divide-snake-border-subtle border-b border-snake-border-default bg-snake-surface-subtle px-1 sm:px-3">
          {metrics.map(([value, label, count]) => <button key={value} type="button"
            aria-pressed={!barcode && barcodeStatus === value}
            className="flex min-w-0 flex-col items-start justify-center gap-0.5 px-1.5 py-2 text-left hover:bg-snake-surface aria-pressed:bg-snake-surface aria-pressed:shadow-[inset_0_-2px_var(--snake-color-action-primary)] sm:px-3"
            onClick={() => { resetFilters(); setBarcodeStatus(value); }}>
            <strong className={"text-base leading-none font-semibold tabular-nums sm:text-xl " + (value === "duplicate" && count ? "text-snake-danger" : "text-snake-text-primary")}>{count}</strong><span className="text-[10px] leading-3 text-snake-text-secondary sm:text-xs">{label}</span>
          </button>)}
        </div>
        <div className="flex items-center justify-between gap-2 border-b border-snake-border-subtle px-3 py-1.5 md:hidden">
          <Button variant="secondary" size="sm" aria-expanded={filtersOpen} aria-controls="advanced-product-filters"
            onClick={() => setFiltersOpen(!filtersOpen)}>
            <span className="inline-flex items-center gap-1.5"><SlidersHorizontal size={15} aria-hidden="true" />Filtre{activeFilters > 0 && " · " + activeFilters}</span>
          </Button>
          {activeFilters > 0 && <Button size="sm" variant="ghost" onClick={resetFilters}>Nullstill</Button>}
        </div>
        <div id="advanced-product-filters" className={(filtersOpen ? "grid " : "hidden ") + "grid-cols-2 items-center gap-1.5 px-3 py-2 md:flex md:flex-wrap md:px-4"}>
          {!barcode && <>
            <select aria-label="Strekkodestatus" value={barcodeStatus} className={field}
              onChange={e => { setBarcodeStatus(e.target.value); setPage(1); }}>
              {filterOptions.map(([value,label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <label className="sr-only" htmlFor="tag-filter">Søk eller velg tagg</label>
            <input id="tag-filter" list="product-tag-options" className={field + " w-full sm:w-40"} placeholder="Søk etter tagg"
              value={tag} maxLength={250} onChange={e => { setTag(e.target.value); setPage(1); }} />
            <datalist id="product-tag-options">{tags.map(value => <option key={value} value={value} />)}</datalist>
            <select aria-label="Samling" className={field + " sm:max-w-36"} value={collectionFilter}
              onChange={e => { setCollectionFilter(e.target.value); setPage(1); }}>
              <option value="all">Alle samlinger</option>
              {collections.map(({title}) => <option key={title}>{title}</option>)}
            </select>
            <select aria-label="Sone" className={field} value={zoneFilter} onChange={e => { setZoneFilter(e.target.value); setPage(1); }}>
              <option value="all">Alle soner</option>{zones.map(zone => <option key={zone.id} value={zone.id}>{zone.code}</option>)}
            </select>
            <select aria-label="Lokasjon" className={field} value={locationFilter}
              onChange={e => { setLocationFilter(e.target.value); setPage(1); }}>
              <option value="all">Alle lokasjoner</option>{locations.map(location => <option key={location.id} value={location.id}>{location.code}</option>)}
            </select>
            <select aria-label="Lagerstatus" className={field} value={statusFilter} onChange={e => updateStatus(e.target.value)}>
              <option value="all">Alle lagerstatuser</option><option value="missing">Mangler plassering</option>
              <option value="zone">Har sone</option><option value="location">Har lokasjon</option><option value="diff">Beholdningsforskjell</option>
            </select>
          </>}
          <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" checked={inactive}
            onChange={e => { setInactive(e.target.checked); setPage(1); }} /> Inkluder inaktive</label>
          <Button size="sm" variant="ghost" className="hidden md:inline-flex" onClick={resetFilters}>Nullstill{activeFilters > 0 && " · " + activeFilters}</Button>
        </div>
        {barcode && !loading && !loadError && <p role="status" className="border-t border-snake-border-default px-4 py-2 text-sm">
          {barcodeMatches > 1 ? barcodeMatches + " varianter deler koden. Velg variant manuelt." :
            barcodeMatches === 1 ? "Én variant har denne koden." : "Ingen treff blant synkroniserte koder."}
          {matchedTotal !== barcodeMatches && " Inkluder inaktive for å se alle treff."}
        </p>}
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-snake-border-default bg-snake-surface-subtle px-4 py-2">
          <span className="text-sm" aria-live="polite">{loading ? "Henter …" : matchedTotal + " treff"} · {selectedRows.length} varianter valgt</span>
          <div className="flex flex-wrap items-center gap-2">
            {process.env.NODE_ENV === "development" && role === "admin" &&
              <Button type="button" size="sm" variant="secondary" onClick={() => setShowAssignment(true)}>Tildel strekkoder</Button>}
            {!!selectedRows.length && <button type="button" className={button} onClick={() => { setSelected({}); setShowLabels(false); }}>Fjern valg</button>}
            <Button size="sm" variant="secondary" disabled={!selectedRows.length}
              aria-expanded={showLabels} aria-controls="product-labels-panel"
              onClick={() => setShowLabels(!showLabels)}><span className="inline-flex items-center gap-1.5"><Tags size={16} aria-hidden="true" />{showLabels ? "Tilbake til produktlisten" : "Produktetiketter"}</span></Button>
          </div>
        </div>
        {loadError && <p role="alert" className="px-4 py-2 text-sm text-snake-danger">{loadError} <button onClick={() => void loadData()} className="underline">Prøv igjen</button></p>}
        <div id="product-labels-panel" hidden={!showLabels} className="px-4 py-3">
          <ProductLabels bulk products={selectedRows} visible={showLabels} lookupCode={barcode} onSaved={loadData} />
        </div>
        {!showLabels && <>
          <CompactProductList products={loading || loadError ? [] : products} selected={selected} canWrite={canWrite}
            loading={loading} failed={Boolean(loadError)} highlight={recentlyUpdated} sort={sortMode}
            onSort={() => { setPage(1); setSortMode(sortMode === "az" ? "za" : "az"); }}
            onSelect={setSelected} onEdit={openModal} onWithdraw={setMovementProduct}
            onLabel={product => { setSelected(current => ({ ...current, [product.id]: product })); setShowLabels(true); }} />
          {!loadError && <nav aria-label="Produktsider" className="flex items-center justify-end gap-2 border-t border-snake-border-default px-4 py-2 text-sm">
            <button className={button} disabled={loading || page <= 1} onClick={() => setPage(page - 1)}>Forrige</button>
            <span aria-live="polite">Side {page} av {Math.max(1, Math.ceil(matchedTotal / 50))}</span>
            <button className={button} disabled={loading || page * 50 >= matchedTotal} onClick={() => setPage(page + 1)}>Neste</button>
          </nav>}
        </>}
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
  

export default function ProductsPage() {
  return (
    <RoleGate allowedRoles={["admin", "user", "warehouse"]} withinAppShell>
      <Suspense fallback={null}>
        <ProductsPageContent />
      </Suspense>
    </RoleGate>
  );
}
