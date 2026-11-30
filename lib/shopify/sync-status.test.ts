import test from "node:test";
import assert from "node:assert/strict";
import { catalogRunState, nextCatalogCommand, parseCatalogCommand, type CatalogStatus, type CatalogRun } from "./sync-status.ts";
import { catalogApiVersion } from "./catalog-api-version.ts";

const run: CatalogRun = {
  runId: "11111111-1111-4111-8111-111111111111", status: "running", startedAt: "2026-11-30T10:00:00Z",
  completedAt: null, lastHeartbeatAt: "2026-11-30T10:00:10Z", leaseExpiresAt: "2026-11-30T10:01:30Z",
  processedCount: 1200, pagesProcessed: 60, reconciledCount: 0, hasNextPage: true, errorMessage: null,
};
function status(latest: CatalogRun | null = run): CatalogStatus {
  return { latest, lastSuccessful: null, protected: false, serverNow: "2026-11-30T10:01:00Z" };
}
test("catalog status separates no run, active lease, interruption and pause", () => {
  assert.equal(catalogRunState(status(null)).label, "Ingen synkronisering registrert");
  assert.equal(catalogRunState(status()).canRun, false);
  assert.match(catalogRunState({ ...status(), serverNow: "2026-11-30T10:02:00Z" }).label, /Avbrutt/);
  assert.match(catalogRunState(status({ ...run, status: "paused" })).label, /Pauset/);
  assert.equal(catalogRunState({ ...status(null), protected: true }).canRun, false);
});
test("blocked finalization is distinct from API failure; last success is independent", () => {
  const success = { ...run, status: "completed" as const, completedAt: "2026-11-29T12:00:00Z" };
  const s = { ...status({ ...run, status: "failed", hasNextPage: false, errorMessage: "SHOPIFY_DEACTIVATION_BLOCKED: 2 products" }), lastSuccessful: success };
  assert.equal(catalogRunState(s).label, "Sluttavstemming blokkert");
  assert.equal(s.lastSuccessful.completedAt, "2026-11-29T12:00:00Z");
  assert.match(catalogRunState(status({ ...run, status: "failed", errorMessage: "HTTP 503" })).label, /Feilet/);
});
test("manual commands bind to observed run and reject malformed/legacy empty POST", () => {
  assert.deepEqual(nextCatalogCommand(status(null)), { action: "start", expectedRunId: null });
  assert.deepEqual(parseCatalogCommand(nextCatalogCommand(status())), { action: "resume", expectedRunId: run.runId });
  assert.equal(nextCatalogCommand(status({ ...run, status: "completed" })).action, "start");
  for (const bad of [null, {}, { action: "resume", expectedRunId: null }, { action: "start", expectedRunId: "wrong" }, { action: "force", expectedRunId: run.runId }]) {
    assert.throws(() => parseCatalogCommand(bad));
  }
});
test("API override is catalog-specific and does not silently select unstable versions", () => {
  const env = { SHOPIFY_API_VERSION: "2026-04", SHOPIFY_CATALOG_API_VERSION: "2026-10" };
  assert.equal(catalogApiVersion({}), "2026-04");
  assert.equal(catalogApiVersion(env), "2026-10");
  assert.equal(env.SHOPIFY_API_VERSION, "2026-04");
  assert.throws(() => catalogApiVersion({ SHOPIFY_CATALOG_API_VERSION: "unstable" }));
});
