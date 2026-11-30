import { NextResponse, type NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth/require-role';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { parseWithdrawal } from '@/lib/inventory/withdrawal';
export const dynamic='force-dynamic';
export async function POST(request:NextRequest) {
 const auth=await requireRole(['admin','user','warehouse']);if(!auth.ok)return auth.response;
 let b;try{b=parseWithdrawal(await request.json());}catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Ugyldig uttak'},{status:400});}
 const {data,error}=await getSupabaseAdmin().rpc('withdraw_inventory_v1',{
 requested_operation_id:b.operationId,requested_product_id:b.productId,requested_inventory_id:b.inventoryId,expected_location_id:b.locationId,requested_quantity:b.quantity,requested_reason:b.reason,requested_note:b.note,
 requested_actor_id:auth.user.id,requested_actor_email:auth.user.email??null,requested_actor_name:auth.profile.display_name??null});
 if(error){const rejected=['22023','40001'].includes(error.code);return NextResponse.json({error:rejected?'Uttaket ble avvist. Kontroller antall og lagerpost; last produktet på nytt.':'Utfallet er uavklart. Kontroller samme uttak på nytt før du registrerer noe annet.',uncertain:!rejected},{status:rejected?409:503});}
 return NextResponse.json({ok:true,...data});
}
