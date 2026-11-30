import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { parseWithdrawal, type Withdrawal } from "@/lib/inventory/withdrawal";
import type { ProductRow } from "./types";

type Props = {
  product: ProductRow;
  movementQty: string;
  setMovementQty: (value: string) => void;
  movementReason: string;
  setMovementReason: (value: string) => void;
  movementNote: string;
  setMovementNote: (value: string) => void;
  movementSaving: boolean;
  onClose: () => void;
  onComplete: () => Promise<void>;
};

export default function StockMovementModal({
  product,
  movementQty,
  setMovementQty,
  movementReason,
  setMovementReason,
  movementNote,
  setMovementNote,
  movementSaving: parentSaving,
  onClose,
  onComplete,
}: Props) {
 const [inventoryId,setInventoryId]=useState('');
 const [pending,setPending]=useState<Withdrawal|null>(null);
 const [storageKey,setStorageKey]=useState<string|null>(null);
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState<string|null>(null);
 const busy=useRef(false);
 const movementSaving=saving||parentSaving;
 useEffect(()=>{let live=true;(async()=>{
  try {const {data,error}=await supabase.auth.getUser();if(error||!data.user)throw Error('Logg inn på nytt før uttak.');
   const key='snake.withdrawal.v1:'+data.user.id+':'+product.id;
   const stored=localStorage.getItem(key);const request=stored?parseWithdrawal(JSON.parse(stored)):null;
   if(request&&request.productId!==product.id)throw Error('Lagret operasjon har feil produkt.');
   if(live){setStorageKey(key);setPending(request);if(request){setInventoryId(request.inventoryId);setMovementQty(String(request.quantity));setMovementReason(request.reason);setMovementNote(request.note??'');setError('Et tidligere uttak er uavklart. Kontroller samme operasjon før et nytt uttak.');}}
  }catch(e){if(live)setError(e instanceof Error?e.message:'Kunne ikke lese lagret operasjon.');}
 })();return()=>{live=false;};},[product.id,setMovementQty,setMovementReason,setMovementNote]);
 async function save(){
  if(busy.current||!storageKey)return;
  busy.current=true;setSaving(true);setError(null);
  try {
   const row=product.inventory.find(i=>i.id===inventoryId);
   const request=pending??parseWithdrawal({operationId:crypto.randomUUID(),productId:product.id,inventoryId,locationId:row?.locations?.id,quantity:Number(movementQty),reason:movementReason,note:movementNote});
   // Persist BEFORE sending. A reload/closed dialog retains the exact payload and identity.
   localStorage.setItem(storageKey,JSON.stringify(request));setPending(request);
   const controller=new AbortController();
   const timeout=setTimeout(()=>controller.abort(),30000);
   let response:Response,result;
   try {
    response=await fetch('/api/inventory/stock-movement',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),signal:controller.signal});
    result=await response.json();
   } finally {clearTimeout(timeout);}
   if(!response.ok){if(result.uncertain===false||response.status===400){localStorage.removeItem(storageKey);setPending(null);}throw Error(result.error||'Utfallet er uavklart. Kontroller samme operasjon på nytt.');}
   if(result.ok!==true||result.operationId!==request.operationId||!result.movementId)throw Error('Svaret kunne ikke bekreftes. Kontroller samme operasjon på nytt.');
   localStorage.removeItem(storageKey);setPending(null);await onComplete();
  }catch(e){setError(e instanceof Error&&e.name!=='AbortError'?e.message:'Utfallet er uavklart. Kontroller samme operasjon på nytt før du registrerer et nytt uttak.');}
  finally{busy.current=false;setSaving(false);}
 }
 return (
  <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4">
    <div className="max-h-[95dvh] overflow-y-auto w-full rounded-t-[28px] border border-white/10 bg-white text-neutral-950 shadow-2xl sm:max-w-md sm:rounded-[28px]">
      <div className="border-b border-neutral-200 bg-[#fbf6e8] px-6 py-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8a6704]">
          Lagerbevegelse
        </p>

        <h2 className="mt-2 text-2xl font-semibold tracking-tight">
          Registrer uttak
        </h2>

        <p className="mt-2 line-clamp-2 text-sm leading-6 text-neutral-600">
          {product.product_name}
        </p>
      </div>

      <div className="px-6 py-5">
        {pending&&<p className="mb-3 text-xs break-all">Operasjon: {pending.operationId}</p>}
        <label className="block text-sm">Fysisk lagerpost<select aria-label="Fysisk lagerpost" value={inventoryId} disabled={movementSaving||!!pending} onChange={e=>setInventoryId(e.target.value)} className="my-2 w-full rounded-xl border p-3"><option value="">Velg lagerpost</option>{product.inventory.map(i=><option key={i.id} value={i.id} disabled={!i.locations||i.locations.active===false||i.quantity<=0}>{i.locations?.code??'Uten lokasjon'} · {i.quantity} enheter · {i.id.slice(0,8)}</option>)}</select></label>
        <fieldset disabled={movementSaving||!!pending}>
        <label className="block text-xs font-semibold uppercase tracking-[0.12em] text-neutral-500">
          Antall
        </label>

        <input
          type="number"
          min="1"
          value={movementQty}
          onChange={(e) => setMovementQty(e.target.value)}
          className="mt-2 w-full rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-sm font-semibold text-neutral-800 shadow-sm outline-none transition focus:border-[#b58a14]/50 focus:ring-2 focus:ring-[#b58a14]/10"
        />

        <label className="mt-4 block text-xs font-semibold uppercase tracking-[0.12em] text-neutral-500">
          Årsak
        </label>

        <select
          value={movementReason}
          onChange={(e) => setMovementReason(e.target.value)}
          className="mt-2 w-full rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-sm font-semibold text-neutral-800 shadow-sm outline-none transition focus:border-[#b58a14]/50 focus:ring-2 focus:ring-[#b58a14]/10"
        >
          <option value="manual_sale">Solgt manuelt</option>
          <option value="waste">Svinn</option>
          <option value="internal_use">Intern bruk</option>
          <option value="correction">Korrigering</option>
          <option value="other">Annet</option>
        </select>

        <label className="mt-4 block text-xs font-semibold uppercase tracking-[0.12em] text-neutral-500">
          Kommentar
        </label>

        <textarea
          value={movementNote}
          onChange={(e) => setMovementNote(e.target.value)}
          className="mt-2 min-h-[100px] w-full rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-800 shadow-sm outline-none transition focus:border-[#b58a14]/50 focus:ring-2 focus:ring-[#b58a14]/10"
          placeholder="Kommentar, valgfritt"
        />
        </fieldset>
        {error&&<p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      </div>

      <div className="grid grid-cols-2 gap-2 border-t border-neutral-200 bg-neutral-50 px-6 py-5">
        <button
          onClick={onClose}
          disabled={movementSaving}
          className="rounded-2xl border border-neutral-300 bg-white px-5 py-3 text-sm font-semibold text-neutral-700 transition hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Avbryt
        </button>

        <button
          onClick={()=>void save()}
          disabled={movementSaving||!storageKey||(!pending&&!product.inventory.some(i=>i.id===inventoryId&&i.locations&&i.locations.active!==false&&i.quantity>0))}
          className="rounded-2xl bg-[#b58a14] px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[#a77e05] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {movementSaving ? "Kontrollerer …" : pending ? "Kontroller samme uttak" : "Registrer"}
        </button>
      </div>
    </div>
  </div>
);
}
