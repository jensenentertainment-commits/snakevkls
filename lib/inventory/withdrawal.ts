const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type Withdrawal = {operationId:string;productId:string;inventoryId:string;locationId:string;quantity:number;reason:string;note:string|null};
export function parseWithdrawal(input: unknown): Withdrawal {
  if(!input||typeof input!=='object'||Array.isArray(input)) throw Error('Ugyldig uttak');
  const b=input as Record<string,unknown>;
  for(const key of ['operationId','productId','inventoryId','locationId']) if(typeof b[key]!=='string'||!uuid.test(b[key] as string)) throw Error('Velg en konkret lagerpost. Last eldre klienter på nytt.');
  if(typeof b.quantity!=='number'||!Number.isInteger(b.quantity)||b.quantity<1||b.quantity>2147483647) throw Error('Antall må være et positivt heltall');
  if(!['manual_sale','waste','internal_use','correction','other'].includes(String(b.reason))) throw Error('Ugyldig årsak');
  if(b.note!==null&&b.note!==undefined&&(typeof b.note!=='string'||b.note.length>2000)) throw Error('Ugyldig kommentar');
  return {operationId:b.operationId as string,productId:b.productId as string,inventoryId:b.inventoryId as string,locationId:b.locationId as string,quantity:b.quantity,reason:b.reason as string,note:typeof b.note==='string'?b.note.trim()||null:null};
}
