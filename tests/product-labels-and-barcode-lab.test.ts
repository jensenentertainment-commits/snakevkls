import assert from "node:assert/strict";
import test from "node:test";
import { labelCodeChoice } from "../lib/labels/product-label-choice.ts";
import { confirmBarcodeLab, newBarcodeLabRun, stepBarcodeLab } from "../lib/inventory/barcode-lab.ts";

test("shared codes are blocked and multiple unique values require a deliberate choice", () => {
  for (const input of [
    { codes: ["001"], shared: true, preferred: "001", scanned: "001" },
    { codes: ["001", "Ø"], shared: false, preferred: "001", scanned: "001" },
  ]) {
    const implicit = labelCodeChoice(input);
    assert.equal(implicit.requiresChoice, true);
    assert.equal(implicit.code, "");
    assert.equal(labelCodeChoice({ ...input, explicit: "001" }).code, input.shared ? "" : "001");
    assert.equal(labelCodeChoice({ ...input, explicit: "123" }).code, "");
  }
  assert.equal(labelCodeChoice({codes:["001"],shared:false}).code,"001");
  const mixed = { codes: ["001","002"], shared: true, sharedCodes: ["001"] };
  assert.deepEqual(labelCodeChoice(mixed).printable, ["002"]);
  assert.equal(labelCodeChoice({ ...mixed, explicit: "001" }).code, "");
  assert.equal(labelCodeChoice({ ...mixed, explicit: "002" }).code, "002");
});

test("local confirmation binds the preview and demonstrates recovery and conflict history", async () => {
  const run = newBarcodeLabRun("fixture-admin", { type:"all-confirmed-missing" });
  await assert.rejects(stepBarcodeLab(run));
  await assert.rejects(confirmBarcodeLab(run, "invalid"));
  await confirmBarcodeLab(run, run.plan.confirmation);
  await stepBarcodeLab(run);
  const uncertain = await stepBarcodeLab(run);
  assert.equal(uncertain.items[1].state,"uncertain");
  await stepBarcodeLab(run);
  await stepBarcodeLab(run);
  const complete = await stepBarcodeLab(run);
  assert.deepEqual(complete.items.map(item => item.state),["synced","synced","conflict","failed"]);
  assert.equal(complete.history.filter(event => event.productId === "2" && event.state === "writing").length,1);
  assert.deepEqual(run.values.get("3"),["009999999999"]);
  assert.equal(complete.history.filter(event => event.state === "failed").length,1);
});

test("local route rejects production and untrusted origin before checking credentials", async () => {
  const { readFileSync } = await import("node:fs");
  const { runInNewContext } = await import("node:vm");
  const ts = await import("typescript");
  let authorizations = 0;
  const context = {
    process: { env: { NODE_ENV: "production" } },
    exports: {} as { POST?: (request: unknown) => Promise<{ status: number }> },
    require(path: string) {
      if (path === "next/server") return { NextResponse: class {
        status: number;
        constructor(_body: unknown, options: { status: number }) { this.status = options.status; }
      } };
      if (path.endsWith("require-role")) return { requireRole: () => { authorizations++; throw new Error("Unexpected auth"); } };
      return {};
    },
  };
  runInNewContext(ts.transpileModule(readFileSync("app/api/products/barcode-lab/route.ts","utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,context);
  const req = { nextUrl: new URL("http://localhost:3046/api/products/barcode-lab"), headers: new Headers({origin:"http://localhost:3046"}) };
  assert.equal((await context.exports.POST!(req)).status,404);
  context.process.env.NODE_ENV = "development";
  req.headers.set("origin","https://example.test");
  assert.equal((await context.exports.POST!(req)).status,404);
  assert.equal(authorizations,0);
});
