export type PlacementStatus =
  | "location"
  | "zone"
  | "missing" | "empty";

export type ProductMeta = {
  quantity: number;
  locationCode: string | null;
  zoneLabel: string | null;
  zoneId: string | null;
  zoneCode: string | null;
  status: PlacementStatus;
};

export type ProductCollection = {
  id: string;
  active?: boolean;
  title: string;
  handle: string | null;
};

export type ProductRow = {
  id: string;
  active?: boolean;
  sku: string | null;
  product_name: string;
  variant_name: string | null;
  image_url: string | null;
  vendor: string | null;
  product_type: string | null;
  shopify_quantity: number | null;
  shopify_inventory_observed_at?: string | null;

  barcode_values?: string[];
  barcode_coverage?: 'legacy' | 'complete' | null;
  product_tags_observed?: boolean;
  preferred_barcode?: string | null;
  barcode_duplicate?: boolean;
  shared_barcode_values?: string[];
  barcode_problem?: boolean;
  product_tags?: string[];
  shopify_price_minor?: number | null;
  shopify_price_currency?: string | null;
  product_collections: ProductCollection[];

  inventory: {
    id: string;
    active?: boolean;
    location_id?: string | null;
    updated_at?: string;
    quantity: number;
    zone_id: string | null;

    zones: {
      id: string;
      active?: boolean;
      code: string;
      name: string;
    } | null;

    locations: {
      id: string;
      active?: boolean;
      code: string;
      zone_id: string | null;

      zones: {
        id: string;
        active?: boolean;
        code: string;
        name: string;
      } | null;
    } | null;
  }[];
};

export type ZoneOption = {
  id: string;
  active?: boolean;
  code: string;
  name: string;
};

export type LocationOption = {
  id: string;
  active?: boolean;
  code: string;
  zone_id: string | null;
  location_purpose?: string | null;
};
