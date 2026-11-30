// Display policy, not a real-time stock promise or an inventory-error definition.
export const OBSERVATION_MAX_AGE_MS=24*60*60*1000;
export function shopifyObservation(p:{shopify_quantity:number|null;shopify_inventory_observed_at?:string|null},now=Date.now()) {
  const time=p.shopify_inventory_observed_at?Date.parse(p.shopify_inventory_observed_at):NaN;
  return {quantity:p.shopify_quantity,state:p.shopify_quantity===null?'unknown':!Number.isFinite(time)?'undated':now-time>OBSERVATION_MAX_AGE_MS?'stale':'observed',
    label:Number.isFinite(time)?new Intl.DateTimeFormat('nb-NO',{timeZone:'Europe/Oslo',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(time):null};
}
