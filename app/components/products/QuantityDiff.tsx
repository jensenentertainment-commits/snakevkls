import { shopifyObservation } from '@/lib/inventory/shopify-observation';
export default function QuantityDiff({product,meta}:{product:{shopify_quantity:number|null;shopify_inventory_observed_at?:string|null};meta:{quantity:number}}) {
 const observation=shopifyObservation(product);const diff=observation.quantity===null?null:observation.quantity-meta.quantity;
 return <div className="flex min-h-[58px] flex-col justify-center gap-1">
 <span className="text-sm font-semibold text-neutral-950">Snake {meta.quantity}</span>
 <span className="text-xs text-neutral-600">Shopify: {observation.quantity??'Ukjent'}</span>
 <span className="text-xs text-neutral-500">{observation.label?'Observert '+observation.label:'Observasjonstidspunkt ukjent'}{observation.state==='stale'?' · Utdatert (over 24 timer)':''}</span>
 {diff!==null&&diff!==0&&<span className="text-xs text-neutral-600">Registrert forskjell: {diff>0?'+':''}{diff}. Ikke bekreftet lagerfeil.</span>}
 </div>;
}
