import type { ProductMeta, ProductRow } from './types';
export function getMeta(product:ProductRow):ProductMeta {
 const rows=product.inventory??[];
 const zones=rows.map(i=>i.locations?.zones??i.zones).filter(z=>z!==null);
 const locationCodes=[...new Set(rows.flatMap(i=>i.locations?[i.locations.code]:[]))];
 const labels=[...new Set(zones.map(z=>z.code+' — '+z.name))];
 const unplaced=rows.some(i=>i.quantity>0&&(!i.locations||i.locations.active===false||!(i.locations.zones??i.zones)||(i.locations.zones??i.zones)?.active===false));
 return {quantity:rows.reduce((n,i)=>n+i.quantity,0),locationCode:locationCodes.join(', ')||null,zoneLabel:labels.join(', ')||null,
 zoneId:zones.length===1?zones[0].id:null,zoneCode:zones.length===1?zones[0].code:null,status:unplaced?'missing':locationCodes.length?'location':zones.length?'zone':'empty'};
}
