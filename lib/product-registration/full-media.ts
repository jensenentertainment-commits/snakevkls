import "server-only";
import { createHash } from "node:crypto";
import { IMAGE_BYTES } from "./full-registration.ts";
import { fullDatabase, imageSignature } from "./full-workspace.ts";
import { requireRegistrant } from "./store.ts";

function dimensions(bytes:Buffer,mime:string):[number,number]|null {
  if(mime==="image/png") return bytes.length>=24 && bytes.toString("ascii",12,16)==="IHDR" ?
    [bytes.readUInt32BE(16),bytes.readUInt32BE(20)] : null;
  if(mime==="image/webp"){
    if(bytes.length<30) return null;
    const chunk=bytes.toString("ascii",12,16);
    if(chunk==="VP8X") return [1+bytes.readUIntLE(24,3),1+bytes.readUIntLE(27,3)];
    if(chunk==="VP8L" && bytes[20]===0x2f) {
      const header=bytes.readUInt32LE(21);
      return [1+(header&0x3fff),1+((header>>>14)&0x3fff)];
    }
    if(chunk==="VP8 " && bytes.subarray(23,26).equals(Buffer.from([0x9d,1,0x2a]))) {
      return [bytes.readUInt16LE(26)&0x3fff,bytes.readUInt16LE(28)&0x3fff];
    }
    return null;
  }
  const frame=new Set([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf]);
  for(let offset=2;offset+3<bytes.length;){
    if(bytes[offset++]!==0xff)return null;
    while(bytes[offset]===0xff)offset++;
    const marker=bytes[offset++];
    if(marker===0xda||marker===0xd9||offset+2>bytes.length)return null;
    const size=bytes.readUInt16BE(offset);
    if(size<2||offset+size>bytes.length)return null;
    if(frame.has(marker)&&size>=7)return [bytes.readUInt16BE(offset+5),bytes.readUInt16BE(offset+3)];
    offset+=size;
  }
  return null;
}

export async function localUpload(actor:string,id:string,mime:string,bytes:Buffer) {
  if (!bytes.length || bytes.length>IMAGE_BYTES || mime!=="image/"+imageSignature(bytes)) throw new Error("Ugyldig bildefil.");
  const [width,height]=dimensions(bytes,mime)??[0,0];
  if (!width || !height || width*height>20_000_000 || Math.max(width,height)/Math.min(width,height)>100) {
    throw new Error("Bildets dimensjoner er utenfor grensen.");
  }
  const digest=createHash("sha256").update(bytes).digest("hex");
  const client=await fullDatabase().connect();
  try {
    await client.query("select private.guard_product_registration_v1()");
    await requireRegistrant(client,actor);
    const {rowCount}=await client.query(`insert into private.full_registration_uploads(id,actor_id,mime,digest,bytes)
      values($1,$2,$3,$4,$5) on conflict(id) do update set digest=excluded.digest
      where full_registration_uploads.actor_id=excluded.actor_id and full_registration_uploads.digest=excluded.digest
      and full_registration_uploads.mime=excluded.mime`,[id,actor,mime,digest,bytes]);
    if(rowCount!==1) throw new Error("Bildereferansen er i bruk.");
  } finally {client.release();}
}

export async function localImage(actor:string,id:string) {
  const client=await fullDatabase().connect();
  try {
    await client.query("select private.guard_product_registration_v1()");
    await requireRegistrant(client,actor);
    return (await client.query<{mime:string;bytes:Buffer}>(
      "select mime,bytes from private.full_registration_uploads where id=$1 and actor_id=$2",[id,actor])).rows[0];
  } finally {client.release();}
}
