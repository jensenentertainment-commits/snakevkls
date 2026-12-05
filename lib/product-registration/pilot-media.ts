import "server-only";
import type { PoolClient } from "pg";
import { IMAGE_BYTES, type FullInput } from "./full-registration.ts";
import { fullDatabase } from "./full-workspace.ts";
import { pilotContext } from "./pilot-transport.ts";
import { stagePilotImage } from "./pilot-media-journal.ts";
import { requireRegistrant } from "./store.ts";

export async function pilotUpload(actor:string, input:{digest:string;mime:string;bytes:number}, complete?:string){
  if(!/^[0-9a-f]{64}$/.test(input.digest) || !["image/png","image/webp","image/jpeg"].includes(input.mime) ||
    !Number.isSafeInteger(input.bytes)||input.bytes<1||input.bytes>IMAGE_BYTES) throw new Error("Invalid media details");
  const pilot=await pilotContext(actor);
  if(!pilot) throw new Error("Pilot unavailable");
  const approved=pilot.approveImage(input);
  const client=await fullDatabase().connect();
  try {
    await client.query("select private.guard_product_registration_v1()");
    await requireRegistrant(client,actor);
    return await stagePilotImage(client, actor, approved,
      () => pilot.full.stage({...approved,name:"",alt:""}), complete);
  } finally {client.release();}
}

export async function pilotFiles(client:PoolClient,actor:string,spec:FullInput) {
  const {rows}=await client.query<{id:string;mime:string;digest:string;bytes:number;resource:string}>(`
    select id,mime,digest,byte_count as bytes,resource from private.full_registration_staged_uploads
    where actor_id=$1 and id=any($2::uuid[]) and ready and resource<>''`,[actor,spec.images.map(image=>image.id)]);
  return spec.images.map(image=>{
    const row=rows.find(file=>file.id===image.id);
    if(!row)throw new Error("Unconfirmed Shopify upload");
    return {...row,...image};
  });
}
