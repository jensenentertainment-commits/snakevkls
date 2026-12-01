"use client";

import Image from "next/image";

import { placementRequest, type PlacementAction } from "@/lib/inventory/placement";
import { useCallback, useEffect, useState, useRef } from "react";
import { useParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import ProductLabels from "../../components/products/ProductLabels";
import RoleGate from "../../components/auth/RoleGate";
import QuantityDiff from "../../components/products/QuantityDiff";
import { getMeta } from "../../components/products/utils";
import type { ProductRow } from "../../components/products/types";
import ActivityItemCard, { type ActivityItem } from "../../components/activity/ActivityItemCard";
import { LagerHero } from "../../components/lager/LagerHero";
import EditPlacementModal from "../../components/products/EditPlacementModal";
import StockMovementModal from "../../components/products/StockMovementModal";
import type {
  LocationOption,
  ZoneOption,
} from "../../components/products/types";

function ProductPageContent() {
 
  const [product, setProduct] = useState<ProductRow|null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loadError,setLoadError]=useState<string|null>(null);
  const [activityError,setActivityError]=useState(false);
  const [inventoryId,setInventoryId]=useState('');
  const sequence=useRef(0);
  const [loading, setLoading] = useState(true);
  const params = useParams();
const id = Array.isArray(params.id) ? params.id[0] : params.id;
const [showPlacementModal, setShowPlacementModal] = useState(false);
const [showMovementModal, setShowMovementModal] = useState(false);

const [zones, setZones] = useState<ZoneOption[]>([]);
const [locations, setLocations] = useState<LocationOption[]>([]);

const [newLocation, setNewLocation] = useState("");
const [newQuantity, setNewQuantity] = useState("0");

const [movementQty, setMovementQty] = useState("");
const [movementReason, setMovementReason] = useState("manual_sale");
const [movementNote, setMovementNote] = useState("");

const [saveSaving, setSaveSaving] = useState(false);
const [placementError, setPlacementError] = useState<string | null>(null);










async function handleSavePlacement(action: PlacementAction) {
 if (!product?.id || !newLocation || saveSaving) return;
 setSaveSaving(true); setPlacementError(null);
 try {
  const response = await fetch("/api/inventory/placement", {
   method: "POST", headers: { "Content-Type": "application/json" },
   body: JSON.stringify(placementRequest(product.id, inv, newLocation, newQuantity, action)),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Kunne ikke lagre plassering");
  setShowPlacementModal(false); await load();
 } catch(error) { setPlacementError(error instanceof Error ? error.message : "Kunne ikke lagre plassering"); }
 finally { setSaveSaving(false); }
}

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);

    const current=++sequence.current;setLoadError(null);
    try {
      const response=await fetch('/api/products?'+new URLSearchParams({id:String(id)}),{cache:'no-store'});
      const data=await response.json();if(!response.ok)throw Error(data.error||'Kunne ikke hente produkt');
      if(current!==sequence.current)return;
      const loaded=data.products[0] as ProductRow|undefined;
      setProduct(loaded??null);setZones(data.zones);setLocations(data.locations);
      const row=loaded?.inventory.length===1?loaded.inventory[0]:undefined;
      setInventoryId(row?.id??'');setNewLocation(row?.locations?.id??'');setNewQuantity(String(row?.quantity??0));
    } catch(error){if(current===sequence.current){setLoadError(error instanceof Error?error.message:'Kunne ikke hente produkt');setLoading(false);}return;}

   const productId = Array.isArray(id) ? id[0] : id;

try {
const { data: activityData, error: activityLoadError } = await supabase
  .from("activity_log")
  .select(`
    id,
    entity_type,
    entity_id,
    action,
    title,
    description,
    metadata,
    actor_email,
    actor_name,
    created_at
  `)
  .or(`metadata->>product_id.eq.${productId},metadata->>productId.eq.${productId}`)
  .order("created_at", { ascending: false })
  .limit(30);

    if(current!==sequence.current)return;
    setActivityError(!!activityLoadError);setActivity(activityData ?? []);
    } catch { if(current===sequence.current){setActivityError(true);setActivity([]);} }
    finally { if(current===sequence.current)setLoading(false); }
  }, [id]);
  useEffect(() => {
    // External request lifecycle; loading belongs to the fetch, not derived display state.
    void load();
    const invalidate = () => { sequence.current++; };
    return invalidate;
  }, [load]);

  const inv=product?.inventory.find(i=>i.id===inventoryId);
  function selectInventory(id:string){const row=product?.inventory.find(i=>i.id===id);setInventoryId(id);setNewLocation(row?.locations?.id??"");setNewQuantity(String(row?.quantity??0));}
  if(loadError)return <div role="alert" className="p-6">{loadError} <button className="underline" onClick={()=>void load()}>Prøv igjen</button></div>;
  if (loading) {
    return (
      <div className="rounded-snake-card bg-snake-surface p-8 text-snake-text-muted">
        Laster produkt...
      </div>
    );
  }

  if (!product) {
    return (
      <div className="rounded-snake-card bg-snake-surface p-8 text-snake-text-primary">
        Produkt ikke funnet.
      </div>
    );
  }

  const meta=getMeta(product);
  const lagerQty=meta.quantity;
  const shopifyQty=product.shopify_quantity;
  const diff=shopifyQty===null?null:shopifyQty-lagerQty;
 





  return (
    <>
        <section className="overflow-hidden rounded-snake-card bg-snake-surface text-snake-text-primary shadow-snake-overlay sm:rounded-snake-shell">
          <LagerHero
  eyebrow="Snake / Produkt"
  title={product.product_name}
  description={
    product.variant_name
      ? `${product.variant_name}${product.sku ? ` · SKU ${product.sku}` : ""}`
      : product.sku
        ? `SKU ${product.sku}`
        : "Produkt uten SKU"
  }
  backHref="/products"
  backLabel="Tilbake til produkter"
  right={
    product.image_url ? (
      <div className="flex justify-end">
        <div className="h-32 w-32 overflow-hidden rounded-snake-card border border-snake-border-on-dark-default bg-snake-app-elevated shadow-2xl">
          <Image unoptimized width={128} height={128}
            src={product.image_url}
            alt={product.product_name}
            className="h-full w-full object-cover"
          />
          <section className="space-y-2 px-5 py-4">
            <h2 className="font-semibold">Strekkoder, tagger og etiketter</h2>
            <ProductLabels key={product.id} products={[product]} onSaved={load} />
          </section>
        </div>
      </div>
    ) : undefined
  }
/>

          <div className="grid gap-5 border-t border-snake-border-default bg-snake-surface px-5 py-6 sm:px-8 lg:grid-cols-5">
            <InfoCard label="SKU" value={product.sku || "Uten SKU"} />
            <InfoCard label="Lager" value={lagerQty} />
            <InfoCard label="Shopify" value={shopifyQty??"Ukjent"} />
            <InfoCard
              label="Diff"
              value={diff===null?"Ukjent":`${diff > 0 ? "+" : ""}${diff}`}
              tone="neutral"
            />
            <InfoCard
              label="Lokasjon"
              value={meta.locationCode??"Ingen lokasjon"}
              tone="neutral"
            />
          </div>
<div className="border-t border-snake-border-default bg-snake-surface px-5 py-5 sm:px-8">
  <div className="flex flex-col gap-4 rounded-snake-card border border-snake-border-default bg-snake-surface-subtle/80 p-4 sm:flex-row sm:items-center sm:justify-between">
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-snake-text-muted">
        Handlinger
      </p>

      <p className="mt-1 text-sm text-snake-text-secondary">
        Oppdater plassering eller registrer lagerbevegelse.
      </p>
    </div>

    <div className="flex flex-col gap-2 sm:flex-row">
      <button
        onClick={() => setShowPlacementModal(true)}
        className="rounded-snake-action bg-snake-primary px-5 py-3 text-sm font-semibold text-snake-text-on-dark shadow-snake-card transition hover:bg-snake-primary-hover"
      >
        Endre plassering
      </button>

      <button
        onClick={() => setShowMovementModal(true)}
        className="rounded-snake-action border border-snake-brand/25 bg-snake-brand/10 px-5 py-3 text-sm font-semibold text-snake-warning transition hover:bg-snake-brand/15"
      >
        Registrer uttak
      </button>
    </div>
  </div>
</div>
          <div className="grid gap-5 border-t border-snake-border-default bg-snake-surface-subtle px-5 py-6 sm:px-8 lg:grid-cols-2">
            <section className="rounded-snake-card border border-snake-border-default bg-snake-surface p-6">
              <h2 className="text-lg font-semibold tracking-tight">
                Plassering
              </h2>

              <div className="mt-4 space-y-3 text-sm">
                {product.inventory.length===0?<p>Ingen registrerte lagerposter.</p>:product.inventory.map(row=><div key={row.id} className="rounded-snake-action bg-snake-surface-subtle p-3"><strong>{row.locations?.code??'Uten konkret lokasjon'}</strong> · {row.quantity} enheter<br/><span>{(row.locations?.zones??row.zones)?.name??'Uten sone'}</span></div>)}
                <QuantityDiff product={product} meta={meta}/>
              </div>
            </section>

            

            <section className="rounded-snake-card border border-snake-border-default bg-snake-surface p-6">
              <h2 className="text-lg font-semibold tracking-tight">
                Siste aktivitet
              </h2>

              {activityError?<p role="alert" className="mt-4">Kunne ikke hente aktivitet. <button onClick={()=>void load()}>Prøv igjen</button></p>:activity.length === 0 ? (
                <p className="mt-4 text-sm text-snake-text-muted">
                  Ingen aktivitet registrert på dette produktet.
                </p>
              ) : (
                <div className="mt-4 space-y-3">
                  {activity.map((item) => (
  <ActivityItemCard
    key={item.id}
    item={item}
    showProductLink={false}
  />
))}
                </div>
              )}
            </section>
          </div>
        </section>
{showPlacementModal && (
  <EditPlacementModal
 error={placementError}
    editing={product}
    inventoryId={inventoryId}
    onInventoryChange={selectInventory}
    locations={locations}
    zones={zones}
    newLocation={newLocation}
    setNewLocation={setNewLocation}
    newQuantity={newQuantity}
    setNewQuantity={setNewQuantity}
    saveSaving={saveSaving}
    onClose={() => setShowPlacementModal(false)}
    onSave={handleSavePlacement}
  />
)}

{showMovementModal && (
  <StockMovementModal
    product={product}
    movementQty={movementQty}
    setMovementQty={setMovementQty}
    movementReason={movementReason}
    setMovementReason={setMovementReason}
    movementNote={movementNote}
    setMovementNote={setMovementNote}
    movementSaving={false}
    onClose={() => setShowMovementModal(false)}
    onComplete={async()=>{setShowMovementModal(false);await load();}}
  />
)}
    </>
  );
}

function InfoCard({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: string | number;
  tone?: "neutral" | "ok" | "warn";
}) {
  const toneClass = {
    neutral: "border-snake-border-default bg-snake-surface text-snake-text-primary",
    ok: "border-snake-success/25 bg-snake-success/8 text-snake-success",
    warn: "border-snake-brand-strong/20 bg-snake-brand-strong/10 text-snake-warning",
  }[tone];

  return (
    <div className={`rounded-snake-action border p-4 ${toneClass}`}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] opacity-60">
        {label}
      </p>

      <p className="mt-2 truncate text-lg font-semibold">{value}</p>
    </div>
  );
}

export default function ProductPage(){return <RoleGate allowedRoles={["admin","user","warehouse"]} withinAppShell><ProductPageContent/></RoleGate>;}
