const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function productQuery(params: URLSearchParams) {
  const id = (name: string) => { const value=params.get(name); if (!value || value==='all') return null; if (!uuid.test(value)) throw Error('Ugyldig filter'); return value; };
  const page=Number(params.get('page')??1), search=params.get('q')??'', status=params.get('status')??'all', sort=params.get('sort')??'az';
  if (!Number.isSafeInteger(page)||page<1||page>1000000||search.length>200||!['all','missing','zone','location','diff'].includes(status)||!['az','za'].includes(sort)) throw Error('Ugyldig produktsøk');
  return { search_text:search,status_filter:status,sort_direction:sort,page_number:page,page_size:50,
    zone_filter:id('zone'),location_filter:id('location'),product_id:id('id'),collection_filter:params.get('collection')==='all'?null:params.get('collection') };
}
