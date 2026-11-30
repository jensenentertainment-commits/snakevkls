import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { parseCatalogCommand } from '../lib/shopify/sync-status.ts';

function route(role) {
  const calls = [];
  const source = readFileSync('app/api/shopify/sync-products/route.ts', 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const unit = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(id => {
    if (id === 'next/server') return { NextResponse: Response };
    if (id.includes('require-role')) return { requireRole: async roles => {
      assert.deepEqual(roles, ['admin']);
      return role === 'admin' ? { ok: true, user: { email: 'synthetic@example.test' } } : { ok: false, response: Response.json({ error: 'Forbidden' }, { status: role ? 403 : 401 }) };
    } };
    if (id.includes('sync-status')) return { parseCatalogCommand };
    if (id.includes('sync-products')) return {
      getLatestShopifySyncRun: async () => { calls.push('read'); return { latest: null, lastSuccessful: null, protected: false, serverNow: new Date().toISOString() }; },
      syncShopifyProducts: async options => { calls.push(options); return { status: 'paused', runId: 'synthetic' }; },
    };
    throw Error('Unexpected import: ' + id);
  }, unit, unit.exports);
  return { api: unit.exports, calls };
}
test('admin status and bounded command; no access for user/warehouse/anonymous', async () => {
  for (const role of [null, 'user', 'warehouse']) {
    const { api, calls } = route(role);
    assert.equal((await api.GET()).status, role ? 403 : 401);
    assert.equal((await api.POST(new Request('http://localhost', { method: 'POST' }))).status, role ? 403 : 401);
    assert.deepEqual(calls, []);
  }
  const { api, calls } = route('admin');
  assert.equal((await api.GET()).status, 200);
  assert.equal((await api.POST(new Request('http://localhost', { method: 'POST' }))).status, 400);
  assert.deepEqual(calls, ['read']);
  assert.equal((await api.POST(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ action: 'start', expectedRunId: null }) }))).status, 202);
  assert.equal(calls[1].maxPages, 10); assert.equal(calls[1].softDurationMs, 40000);
});
test('admin UI replaces legacy blind sync and keeps product writes separate', () => {
  const page = readFileSync('app/products/page.tsx', 'utf8');
  assert.match(page, /role === "admin" && <CatalogSyncAdmin/);
  assert.doesNotMatch(readFileSync('app/components/products/useProductsActions.ts', 'utf8'), /sync-products/);
  const ui = readFileSync('app/components/products/CatalogSyncAdmin.tsx', 'utf8');
  assert.match(ui, /AbortSignal.timeout\(90_000\)/);
  assert.match(ui, /stop.current = true/);
  assert.match(ui, /Ingen automatisk gjentakelse/);
});
