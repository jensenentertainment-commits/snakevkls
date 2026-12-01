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
  const {data,error}=await getSupabaseAdmin().rpc('read_product_page_v2',args);
  if(error||!data) return NextResponse.json({error:'Kunne ikke hente produkter. Prøv igjen.'},{status:503});
  return NextResponse.json(data,{headers:{'Cache-Control':'private, no-store'}});
}

export async function PATCH(request: NextRequest) {
  const auth = await requireRole(['admin', 'user', 'warehouse']);
  if (!auth.ok) return auth.response;
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    return NextResponse.json({ error: 'Ugyldig innholdstype' }, { status: 415 });
  }
  const body = await request.json().catch(() => null);
  const id = body?.id;
  const code = body?.code;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof id !== 'string' || !uuid.test(id) ||
      (code !== null && (typeof code !== 'string' || code.length > 120))) {
    return NextResponse.json({ error: 'Ugyldig variant eller strekkode' }, { status: 400 });
  }
  const { data, error } = await getSupabaseAdmin().rpc('set_product_preferred_barcode_v1', {
    variant_id: id, code,
  });
  if (error) return NextResponse.json({ error: 'Kunne ikke lagre etikettvalg' }, { status: 503 });
  if (!data) return NextResponse.json({ error: 'Koden kan ikke brukes på denne varianten' }, { status: 409 });
  return NextResponse.json({ code });
}
