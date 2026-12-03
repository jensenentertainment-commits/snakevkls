import { parseShopifyMoneyToMinor } from "../shopify/catalog-sync.ts";
import type { ObservedRegistration, RegistrationRegister } from "./engine.ts";
import { categoryIdPattern, type CategoryChoice, type FullInput } from "./full-registration.ts";
import { mediaFilename, RegistrationRejected, type FileInfo, type FullProvider, type UploadTarget } from "./full-provider.ts";

type GraphQL = (query: string, variables: Record<string, unknown>) => Promise<unknown>;
const namespace = "$app:snake_4a";
const key = "registration_id";
const handle = (id: string) => "snake-registration-" + id;
const money = (minor: number) => (minor / 100).toFixed(2);
const escapeHtml = (value: string) => value.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
const descriptionHtml = (value: string) => value ? "<p>" + escapeHtml(value).replace(/\r?\n/g, "<br>") + "</p>" : "";

export function shopifyFullProvider(options: {
  read: GraphQL; mutate: GraphQL;
  register: () => Promise<RegistrationRegister>;
  verifyUnpublished: (product: string) => Promise<void>;
}): FullProvider & {
  categories: (search: string) => Promise<CategoryChoice[]>;
  stage: (file: FileInfo) => Promise<UploadTarget>;
} {
  async function change<T>(field: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const data = await options.mutate(query, variables) as Record<string, { userErrors?: unknown[] }>;
    const result = data[field];
    if (!result || !Array.isArray(result.userErrors) || result.userErrors.length) {
      // Errors may accompany a partial mutation. Always reconcile by readback.
      throw new Error("Shopify outcome requires reconciliation");
    }
    return result as T;
  }
  async function categories(search: string) {
    const { taxonomy } = await options.read(`query SnakeCategories($search:String!) {
      taxonomy { categories(first:25,search:$search) { nodes { id fullName isArchived } } }
    }`, { search }) as { taxonomy: { categories: { nodes: { id: string; fullName: string; isArchived: boolean }[] } } };
    return taxonomy.categories.nodes.filter(node => node.isArchived === false && categoryIdPattern.test(node.id))
      .map(node => ({ id: node.id, name: node.fullName }));
  }
  type Variant = {
    id: string; sku: string | null; price: string; taxable: boolean;
    selectedOptions: { name: string; value: string }[];
    inventoryItem: { id: string; unitCost: { amount: string; currencyCode: string } | null };
    barcodes: { nodes: { value: string }[]; pageInfo: { hasNextPage: boolean } };
  };
  async function getVariant(product: string, values: string[], spec: FullInput): Promise<Variant | undefined> {
    const response = await options.read(`query SnakeFullVariants($id:ID!) { shop { currencyCode }
      product(id:$id){ id variants(first:51) { pageInfo {hasNextPage} nodes {
        id sku price taxable selectedOptions {name value} inventoryItem {id unitCost{amount currencyCode}}
        barcodes(first:20){nodes{value} pageInfo{hasNextPage}}
      } } } }`, { id: product }) as { shop: {currencyCode: string}; product: {
      id: string; variants: { nodes: Variant[]; pageInfo: {hasNextPage: boolean} };
    } | null };
    const productVariants = response.product?.variants;
    if (response.shop.currencyCode !== "NOK" || response.product?.id !== product || !productVariants ||
        productVariants.pageInfo.hasNextPage !== false) throw new RegistrationRejected("Incomplete variant coverage");
    const rows = productVariants.nodes.filter(variant => values.length
      ? variant.selectedOptions.length === values.length && values.every((value, i) =>
        variant.selectedOptions.some(option => option.name === spec.axes[i].name && option.value === value))
      : productVariants.nodes.length === 1);
    if (rows.length > 1) throw new RegistrationRejected("Ambiguous Shopify variant");
    const row = rows[0];
    if (row && (!row.inventoryItem?.id || row.barcodes.pageInfo.hasNextPage !== false ||
        (row.inventoryItem.unitCost && row.inventoryItem.unitCost.currencyCode !== "NOK"))) {
      throw new RegistrationRejected("Incomplete Shopify variant");
    }
    return row;
  }
  return {
    register: options.register, categories,
    async category(id) {
      const data = await options.read(`query SnakeCategory($id:ID!){ node(id:$id) {
        ... on TaxonomyCategory { id fullName isArchived }
      } }`, { id }) as { node: { id: string; fullName: string; isArchived: boolean } | null };
      return data.node?.id === id && data.node.isArchived === false ? data.node.fullName : null;
    },
    async findProduct(id, specification) {
      type Remote = { id: string; handle: string; status: string; title: string; vendor: string; productType: string;
        descriptionHtml: string; tags: string[]; category: { id: string } | null; metafield: { type: string; value: string } | null };
      const query = `query SnakeFullProduct($identifier:ProductIdentifierInput!, $ns:String!, $key:String!){
        productByIdentifier(identifier:$identifier) { id handle status title vendor productType descriptionHtml tags category {id}
          metafield(namespace:$ns,key:$key) {type value} }
      }`;
      const read = async (identifier: object) => (await options.read(query,{ identifier, ns: namespace, key }) as
        { productByIdentifier: Remote | null }).productByIdentifier;
      const row = await read({ customId: { namespace, key, value: id } });
      if (row === null) {
        if (await read({ handle: handle(id) }) !== null) throw new RegistrationRejected("Conflicting Shopify handle");
        return null;
      }
      if (!row || row.status !== "ACTIVE" || row.handle !== handle(id) || row.metafield?.type !== "id" ||
          row.metafield.value !== id || row.title !== specification.title ||
          (specification.vendor && row.vendor !== specification.vendor) ||
          (row.productType || "") !== specification.productType || row.descriptionHtml !== descriptionHtml(specification.description) ||
          (specification.shopifyCategoryId && row.category?.id !== specification.shopifyCategoryId) ||
          JSON.stringify([...row.tags].sort()) !== JSON.stringify(specification.tags)) throw new RegistrationRejected("Product readback differs");
      await options.verifyUnpublished(row.id);
      return { id: row.id, registrationId: id };
    },
    async createProduct(id, spec) {
      await change("productCreate", `mutation SnakeFullCreate($product:ProductCreateInput!){
        productCreate(product:$product){product{id} userErrors{field message}}
      }`, { product: { title:spec.title, handle:handle(id), status:"ACTIVE", tags:spec.tags,
        descriptionHtml:descriptionHtml(spec.description), ...(spec.vendor ? { vendor: spec.vendor } : {}),
        productType:spec.productType, ...(spec.shopifyCategoryId ? {category:spec.shopifyCategoryId} : {}),
        ...(spec.axes.length ? {productOptions:spec.axes.map(axis=>({name:axis.name,values:axis.values.map(name=>({name}))}))} : {}),
        metafields:[{namespace,key,type:"id",value:id}],
      } });
    },
    async findVariant(product, values, spec): Promise<ObservedRegistration | null> {
      const row = await getVariant(product,values,spec);
      if (!row) return null;
      return { registrationId: "", productId:product, variantId:row.id, inventoryItemId:row.inventoryItem.id,
        title:spec.title,status:"ACTIVE",variantCount:spec.variants.length,currency:"NOK",tags:spec.tags,sku:row.sku || null,
        price:row.price,taxable:row.taxable,cost:row.inventoryItem.unitCost?.amount ?? null,
        barcodes:row.barcodes.nodes.map(code=>code.value),onlineStoreUrl:null };
    },
    async writeVariant(product, values, spec, index, sku) {
      const existing = await getVariant(product,values,spec);
      if (existing && (index !== 0 || existing.sku || existing.barcodes.nodes.length ||
          existing.inventoryItem.unitCost !== null || parseShopifyMoneyToMinor(existing.price) !== 0)) {
        throw new RegistrationRejected("Variant already has values");
      }
      const fields = spec.variants[index];
      const variant = {
        price:money(fields.priceMinor), ...(fields.taxable === undefined ? {} : {taxable:fields.taxable}),
        ...(sku || fields.costMinor !== undefined ? { inventoryItem:{
          ...(sku ? {sku} : {}), ...(fields.costMinor === undefined ? {} : {cost:money(fields.costMinor)}),
        } } : {}),
        ...(fields.barcode.mode === "manufacturer" ? {barcodes:[{value:fields.barcode.value}]} : {}),
      };
      if (existing) {
        await change("productVariantsBulkUpdate", `mutation SnakeFullUpdate($id:ID!,$variants:[ProductVariantsBulkInput!]!){
          productVariantsBulkUpdate(productId:$id,variants:$variants,allowPartialUpdates:false){productVariants{id}userErrors{field message}}
        }`, {id:product,variants:[{...variant,id:existing.id}]});
      } else {
        await change("productVariantsBulkCreate", `mutation SnakeFullVariant($id:ID!,$variants:[ProductVariantsBulkInput!]!){
          productVariantsBulkCreate(productId:$id,variants:$variants,strategy:PRESERVE_STANDALONE_VARIANT){productVariants{id}userErrors{field message}}
        }`, {id:product,variants:[{...variant,optionValues:values.map((name,i)=>({name,optionName:spec.axes[i].name}))}]});
      }
    },
    async stage(file) {
      const result = await change<{stagedTargets: {url:string;resourceUrl:string;parameters:UploadTarget["fields"]}[]}>("stagedUploadsCreate", `mutation SnakeUpload($input:[StagedUploadInput!]!){
        stagedUploadsCreate(input:$input){stagedTargets{url resourceUrl parameters{name value}}userErrors{field message}}
      }`, {input:[{filename:mediaFilename(file),mimeType:file.mime,fileSize:String(file.bytes),resource:"IMAGE",httpMethod:"POST"}]});
      const [target] = result.stagedTargets ?? [];
      if (!target || new URL(target.url).protocol !== "https:" || new URL(target.resourceUrl).protocol !== "https:") {
        throw new Error("Invalid Shopify upload target");
      }
      return {url:target.url, resourceUrl:target.resourceUrl,
        fields:target.parameters};
    },
    async findImage(product, file) {
      const data=await options.read(`query SnakeImage($id:ID!,$filename:String!){
        files(first:2,query:$filename){pageInfo{hasNextPage}nodes{id alt fileStatus ... on MediaImage {image{width height url}}}}
        product(id:$id){id media(first:20){pageInfo{hasNextPage}nodes{id}}}
      }`, {id:product,filename:"filename:" + mediaFilename(file)}) as {
        files:{pageInfo:{hasNextPage:boolean};nodes:{id:string;alt:string|null;fileStatus:string;image?:{width:number;height:number;url:string}|null}[]};
        product:{id:string;media:{pageInfo:{hasNextPage:boolean};nodes:{id:string}[]}} | null };
      if (data.product?.id !== product || data.product.media.pageInfo.hasNextPage !== false ||
          data.files.pageInfo.hasNextPage !== false || data.files.nodes.length > 1) throw new RegistrationRejected("Ambiguous Shopify media");
      const [image]=data.files.nodes;
      if (!image) return null;
      if ((image.alt ?? "") !== file.alt) throw new RegistrationRejected("Unexpected Shopify file metadata");
      const raster=image.image;
      if(image.fileStatus==="READY" && (!raster || raster.width<1 || raster.height<1 || raster.width*raster.height>20_000_000 ||
        Math.max(raster.width,raster.height)/Math.min(raster.width,raster.height)>100 ||
        new URL(raster.url).hostname!=="cdn.shopify.com" || new URL(raster.url).protocol!=="https:")) {
        throw new RegistrationRejected("Shopify image readback is invalid");
      }
      return {id:image.id,url:raster?.url,status:image.fileStatus === "READY" ? "ready" : image.fileStatus === "FAILED" ? "failed" : "pending",
        attached:data.product.media.nodes.some(row=>row.id===image.id)};
    },
    async createImage(file, stagedResource) {
      await change("fileCreate", `mutation SnakeFile($files:[FileCreateInput!]!){
        fileCreate(files:$files){files{id}userErrors{field message}}
      }`, {files:[{filename:mediaFilename(file),originalSource:stagedResource,contentType:"IMAGE",
        alt:file.alt,duplicateResolutionMode:"RAISE_ERROR"}]});
    },
    async verifyMembership(product,variants,images) {
      const data=await options.read(`query SnakeProductMembership($id:ID!){product(id:$id){
        id variants(first:51){pageInfo{hasNextPage}nodes{id}}
        media(first:11){pageInfo{hasNextPage}nodes{id}}
      }}`,{id:product}) as {product:{id:string;
        variants:{pageInfo:{hasNextPage:boolean};nodes:{id:string}[]};
        media:{pageInfo:{hasNextPage:boolean};nodes:{id:string}[]}}|null};
      const row=data.product;
      if(row?.id!==product || row.variants.pageInfo.hasNextPage!==false || row.media.pageInfo.hasNextPage!==false ||
        JSON.stringify(row.variants.nodes.map(node=>node.id).sort())!==JSON.stringify([...variants].sort()) ||
        JSON.stringify(row.media.nodes.map(node=>node.id))!==JSON.stringify(images)) {
        throw new RegistrationRejected("Unexpected variant or media membership");
      }
    },
    async attachImage(product,image) {
      await change("fileUpdate", `mutation SnakeAttach($files:[FileUpdateInput!]!){
        fileUpdate(files:$files){files{id}userErrors{field message}}
      }`, {files:[{id:image,referencesToAdd:[product]}]});
    },
  };
}
