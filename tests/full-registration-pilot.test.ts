import assert from "node:assert/strict";
import { test } from "node:test";
import { mediaFilename, reconcileStep } from "../lib/product-registration/full-provider.ts";
import { shopifyFullProvider } from "../lib/product-registration/full-shopify.ts";
import type { FullInput } from "../lib/product-registration/full-registration.ts";

test("lost response after durable intent only reads on subsequent attempts", async () => {
  let sent=false;
  let observed:null|{id:string}=null;
  let writes=0;
  const options={
    existing:false,
    lookup:async()=>observed,
    markSent:async()=>{sent=true;},
    issue:async()=>{assert.equal(sent,true);writes++;observed={id:"verified"};throw new Error("timeout");},
  };
  await assert.rejects(reconcileStep(options),/timeout/);
  assert.deepEqual(await reconcileStep({...options,existing:sent}),{id:"verified"});
  observed=null;
  assert.equal(await reconcileStep({...options,existing:sent}),null);
  assert.equal(writes,1);
});

test("Shopify pilot stages and associates files with stable names and does not publish or set stock", async () => {
  const calls:{query:string;variables:Record<string,unknown>}[]=[];
  const provider=shopifyFullProvider({
    read:async(query)=>{
      if(query.includes("SnakeFullVariants"))return {shop:{currencyCode:"NOK"},product:{
        id:"gid://shopify/Product/10",variants:{pageInfo:{hasNextPage:false},nodes:[]}}};
      throw new Error("Unexpected read");
    },
    mutate:async(query,variables)=>{
      calls.push({query,variables});
      if(query.includes("SnakeUpload"))return {stagedUploadsCreate:{userErrors:[],stagedTargets:[{
        url:"https://shopify-staged.test/upload",resourceUrl:"https://shopify-staged.test/resource",parameters:[{name:"key",value:"provided"}],
      }]}};
      if(query.includes("SnakeFile("))return {fileCreate:{userErrors:[],files:[{id:"gid://shopify/MediaImage/1"}]}};
      if(query.includes("SnakeAttach"))return {fileUpdate:{userErrors:[]}};
      if(query.includes("SnakeFullVariant"))return {productVariantsBulkCreate:{userErrors:[]}};
      return {productCreate:{userErrors:[]}};
    },
    register:async()=>({skuOwners:new Map(),barcodeOwners:new Map()}),
    verifyUnpublished:async()=>{},
  });
  const spec:FullInput={title:"Test",description:"<text>",vendor:"Testleverandør",category:"Lokal",productType:"Testtype",
    shopifyCategoryId:"gid://shopify/TaxonomyCategory/aa",tags:["snake-4e-test"],axes:[{name:"Farge",values:["Blå"]}],
    variants:[{priceMinor:1990,costMinor:0,sku:{mode:"automatic"},barcode:{mode:"manufacturer",value:"00123"}}],images:[]};
  const file={id:"00000000-0000-4000-8000-000000000001",digest:"f".repeat(64),name:"test.png",alt:"Blå",mime:"image/png",bytes:120};
  const target=await provider.stage(file);
  assert.deepEqual(target.fields,[{name:"key",value:"provided"}]);
  await provider.createProduct("00000000-0000-4000-8000-000000000002",spec);
  await provider.writeVariant("gid://shopify/Product/10",["Blå"],spec,0,"VK-SKU-000001");
  await provider.createImage(file,target.resourceUrl);
  await provider.attachImage("gid://shopify/Product/10","gid://shopify/MediaImage/1");
  const sent=JSON.stringify(calls);
  assert.match(sent,/RAISE_ERROR/);
  assert.match(sent,new RegExp(mediaFilename(file)));
  assert.match(sent,/&lt;text&gt;/);
  assert.match(sent,/TaxonomyCategory\/aa/);
  assert.match(sent,/"inventoryItem":\{"sku":"VK-SKU-000001","cost":"0.00"\}/);
  assert.doesNotMatch(sent,/publishablePublish|inventoryQuantities|quantityAdjustments/);
});

test("pilot media waits when a known file is still processing", async () => {
  const provider=shopifyFullProvider({
    read:async()=>({ files:{pageInfo:{hasNextPage:false},nodes:[{id:"gid://shopify/MediaImage/2",alt:"",fileStatus:"PROCESSING"}]},
      product:{id:"gid://shopify/Product/10",media:{pageInfo:{hasNextPage:false},nodes:[]}}}),
    mutate:async()=>{throw new Error("No mutation expected");},
    register:async()=>({skuOwners:new Map(),barcodeOwners:new Map()}),
    verifyUnpublished:async()=>{},
  });
  const file={id:"00000000-0000-4000-8000-000000000001",digest:"f".repeat(64),name:"test.png",alt:"",mime:"image/png",bytes:120};
  assert.equal((await provider.findImage("gid://shopify/Product/10",file))?.status,"pending");
});
