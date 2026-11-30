import { NextResponse, type NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth/require-role';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { productQuery } from '@/lib/inventory/product-query';
export const dynamic='force-dynamic';
export async function GET(request: NextRequest) {
  const auth=await requireRole(['admin','user','warehouse']);
  if (!auth.ok) return auth.response;
  let args; try { args=productQuery(request.nextUrl.searchParams); }
  catch { return NextResponse.json({error:'Ugyldig produktsøk'},{status:400}); }
  const {data,error}=await getSupabaseAdmin().rpc('read_product_page_v1',args);
  if(error||!data) return NextResponse.json({error:'Kunne ikke hente produkter. Prøv igjen.'},{status:503});
  return NextResponse.json(data,{headers:{'Cache-Control':'private, no-store'}});
}
