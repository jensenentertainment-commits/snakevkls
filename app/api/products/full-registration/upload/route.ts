import { NextResponse, type NextRequest } from "next/server";
import { requireProductRegistrant } from "@/lib/auth/require-permission";
import { registrationIdPattern } from "@/lib/product-registration/engine";
import { IMAGE_BYTES } from "@/lib/product-registration/full-registration";
import { localImage, localUpload } from "@/lib/product-registration/full-media";
import { localRegistrationConfigured, registrationRequestAllowed } from "@/lib/product-registration/runtime";

import { pilotSelected } from "@/lib/product-registration/pilot-transport";
import { pilotUpload } from "@/lib/product-registration/pilot-media";

export const runtime="nodejs";
export async function PUT(request:NextRequest){
  const id=request.nextUrl.searchParams.get("id");
  if(pilotSelected()||!registrationRequestAllowed(request)||!id||!registrationIdPattern.test(id)) return new NextResponse(null,{status:404});
  const auth=await requireProductRegistrant();
  if(!auth.ok) return auth.response;
  const mime=request.headers.get("content-type")??"";
  if(!["image/jpeg","image/png","image/webp"].includes(mime)) return new NextResponse(null,{status:415});
  if(Number(request.headers.get("content-length"))>IMAGE_BYTES) return new NextResponse(null,{status:413});
  const reader=request.body?.getReader();
  if(!reader) return new NextResponse(null,{status:400});
  const chunks:Uint8Array[]=[];
  let length=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.length;
      if(length>IMAGE_BYTES){await reader.cancel();return new NextResponse(null,{status:413});}
      chunks.push(value);
    }
    await localUpload(auth.user.id,id,mime,Buffer.concat(chunks,length));
    return new NextResponse(null,{status:204});
  } catch {return NextResponse.json({error:"Bildet ble avvist. Kontroller format og størrelse."},{status:400});}
}

export async function GET(request:NextRequest){
  const id=request.nextUrl.searchParams.get("id");
  if(!localRegistrationConfigured()||!registrationRequestAllowed(request,false)||!id||!registrationIdPattern.test(id)) return new NextResponse(null,{status:404});
  const auth=await requireProductRegistrant();
  if(!auth.ok) return auth.response;
  const image=await localImage(auth.user.id,id);
  if(!image) return new NextResponse(null,{status:404});
  return new NextResponse(new Uint8Array(image.bytes),{headers:{
    "Content-Type":image.mime,"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store",
  }});
}

export async function POST(request:NextRequest){
  if(!pilotSelected()||!registrationRequestAllowed(request))return new NextResponse(null,{status:404});
  const auth=await requireProductRegistrant();
  if(!auth.ok)return auth.response;
  try {
    const raw=await request.text();
    if(raw.length>8_000)return new NextResponse(null,{status:413});
    const {digest,mime,bytes,complete}=JSON.parse(raw);
    if(complete!==undefined && typeof complete!=="string")return new NextResponse(null,{status:400});
    return NextResponse.json(await pilotUpload(auth.user.id,{digest,mime,bytes},complete),{headers:{"Cache-Control":"no-store"}});
  } catch {return NextResponse.json({error:"Kunne ikke klargjøre eller bekrefte Shopify-opplasting."},{status:409});}
}