import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function route(path, authorized = true) {
  const calls = [];
  const context = {
    exports: {}, console: { error() {} },
    require(name) {
      if (name === 'next/server') return { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } };
      if (name.includes('require-role')) return { requireRole: async roles => {
        assert.deepEqual(Array.from(roles), ['admin', 'user', 'warehouse']);
        return authorized ? { ok: true, user: { id: 'actor' }, profile: {} } : { ok: false, response: { status: 403 } };
      } };
      if (name.includes('/admin')) return { getSupabaseAdmin: () => ({ rpc: async (name, args) => {
        calls.push({ name, args }); return { data: {}, error: null };
      } }) };
      throw Error(name);
    },
  };
  vm.runInNewContext(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return { post: body => context.exports.POST({ json: async () => body }), calls };
}
test('retired zone batch endpoint never calls database and retains authorization', async () => {
  const p = 'app/api/inventory/batch-zone/route.ts';
  const r = route(p);
  assert.equal((await r.post({ productIds: ['p'], zoneId: 'z' })).status, 410);
  assert.equal(r.calls.length, 0);
  assert.equal((await route(p, false).post({})).status, 403);
});
test('both product pages use location dialog; no zone-only write controls remain', () => {
  const modal = readFileSync('app/components/products/EditPlacementModal.tsx', 'utf8');
  assert.match(modal, /<LocationPicker/);
  assert.match(modal, /value=\{newLocation\}/);
  assert.doesNotMatch(modal, /setNewZone|Ingen eksakt lokasjon/);
  for (const p of ['app/products/page.tsx', 'app/products/[id]/page.tsx']) {
    const s = readFileSync(p, 'utf8');
    assert.match(s, /<EditPlacementModal/);
    assert.doesNotMatch(s, /BatchAssignModal|setInlineZone|setNewZone/);
  }
  const sql = readFileSync('supabase/migrations/20260721172143_phase_3_inventory_integrity.sql', 'utf8');
  assert.match(sql, /select location.zone_id, location.code\s+into effective_zone_id, location_code/);
  assert.match(sql, /location.id = requested_location_id and location.active = true/);
});

test('opening placement selects product and initializes existing or empty inventory', () => {
  const source = readFileSync('app/products/page.tsx', 'utf8');
  const fn = source.slice(source.indexOf('function selectInventory('), source.indexOf('const filtered=products;'));
  let editing, location, quantity, inventory;
  const ctx = { setEditing: v => editing = v, setInventoryId: v => inventory = v, setNewLocation: v => location = v, setNewQuantity: v => quantity = v };
  vm.runInNewContext(ts.transpileModule(fn, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, ctx);
  const product = { id: 'p', inventory: [{ id:'i', quantity: 7, locations: { id: 'l' } }] };
  ctx.openModal(product);
  assert.equal(editing, product); assert.equal(location, 'l'); assert.equal(quantity, '7');
  assert.equal(inventory,'i');
  const multi={id:'multi',inventory:[...product.inventory,{id:'second',quantity:3,locations:{id:'other'}}]};
  ctx.openModal(multi);assert.equal(inventory,'');assert.equal(location,'');
  ctx.selectInventory(multi,'second');assert.equal(inventory,'second');assert.equal(location,'other');assert.equal(quantity,'3');
  ctx.openModal({ id: 'new', inventory: [] });
  assert.equal(editing.id, 'new'); assert.equal(location, ''); assert.equal(quantity, '0');
});
