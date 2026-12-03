import "server-only";
import type { PoolClient } from "pg";
import { IMAGE_BYTES, type FullInput } from "./full-registration.ts";
import { fullDatabase } from "./full-workspace.ts";
import { pilotContext } from "./pilot-transport.ts";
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
    const prior=(await client.query<{actor_id:string;ready:boolean;resource:string}>(
      "select actor_id,ready,resource from private.full_registration_staged_uploads where id=$1",[approved.id])).rows[0];
    if(prior && prior.actor_id!==actor) throw new Error("Image owner differs");
    if(complete!==undefined) {
      const {rowCount}=await client.query(`update private.full_registration_staged_uploads set ready=true
        where id=$1 and actor_id=$2 and resource=$3`,[approved.id,actor,complete]);
      if(rowCount!==1)throw new Error("Upload target changed");
      return {id:approved.id};
    }
    if(prior?.ready)return {id:approved.id};
    const target=await pilot.full.stage({...approved,name:"",alt:""});
    const {rowCount}=await client.query(`insert into private.full_registration_staged_uploads(id,actor_id,mime,digest,byte_count,resource)
      values($1,$2,$3,$4,$5,$6) on conflict(id) do update set resource=excluded.resource,created_at=clock_timestamp()
      where full_registration_staged_uploads.actor_id=excluded.actor_id and not full_registration_staged_uploads.ready
        and full_registration_staged_uploads.mime=excluded.mime and full_registration_staged_uploads.byte_count=excluded.byte_count
        and full_registration_staged_uploads.digest=excluded.digest`,
      [approved.id,actor,approved.mime,approved.digest,approved.bytes,target.resourceUrl]);
    if(rowCount!==1)throw new Error("Image upload changed");
    return {id:approved.id,target};
  } finally {client.release();}
}

export async function pilotFiles(client:PoolClient,actor:string,spec:FullInput) {
  const {rows}=await client.query<{id:string;mime:string;digest:string;bytes:number;resource:string}>(`
    select id,mime,digest,byte_count as bytes,resource from private.full_registration_staged_uploads
    where actor_id=$1 and id=any($2::uuid[]) and ready`,[actor,spec.images.map(image=>image.id)]);
  return spec.images.map(image=>{
    const row=rows.find(file=>file.id===image.id);
    if(!row)throw new Error("Unconfirmed Shopify upload");
    return {...row,...image};
  });
}
