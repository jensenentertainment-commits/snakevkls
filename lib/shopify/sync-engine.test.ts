import assert from "node:assert/strict";
import test from "node:test";
import {
  runPagedShopifySync,
  type ShopifySyncWorker,
} from "./sync-engine.ts";

test("large catalog crosses 1000 variants in bounded resumable chunks without duplicate application", async () => {
  let pages = 0, processed = 0, status: "running" | "paused" = "running";
  const seen = new Set<number>();
  const snapshot = () => ({ runId: "large", status: "running" as const, cursor: pages ? String(pages) : null,
    hasNextPage: pages < 63, processedCount: processed, skippedNoSku: 0, collectionsLinked: 0,
    pagesProcessed: pages, leaseExpiresAt: "2026-12-01T10:00:00Z" });
  const worker: ShopifySyncWorker<number> = {
    async claim() { status = "running"; return { ...snapshot(), acquired: true, leaseToken: "lease" }; },
    async readRun() { return snapshot(); },
    async fetchPage(cursor) {
      assert.equal(cursor, pages ? String(pages) : null);
      return { variants: Array.from({ length: 20 }, (_, i) => pages * 20 + i), endCursor: String(pages + 1), hasNextPage: pages + 1 < 63 };
    },
    async applyPage(input) {
      assert.equal(input.expectedPagesProcessed, pages);
      for (const id of input.page.variants) { assert.equal(seen.has(id), false); seen.add(id); }
      pages++; processed += input.page.variants.length; return snapshot();
    },
    async complete() { return { ...snapshot(), status: "completed", reconciledCount: 0, startedAt: "2026-11-30T10:00:00Z", completedAt: "2026-11-30T10:01:00Z" }; },
    async pause() { status = "paused"; },
    async fail() { assert.fail("Unexpected failure"); },
  };
  for (let chunk = 0; chunk < 7; chunk++) {
    const result = await runPagedShopifySync(worker, { maxPages: 10 });
    assert.equal(result.status, chunk < 6 ? "paused" : "completed");
    if (chunk < 6) assert.equal(status, "paused");
  }
  assert.equal(processed, 1260); assert.equal(seen.size, 1260); assert.equal(pages, 63);
});

function progress(cursor: string | null, pagesProcessed: number) {
  return {
    runId: "run-1",
    status: "running" as const,
    cursor,
    hasNextPage: pagesProcessed < 2,
    processedCount: pagesProcessed,
    skippedNoSku: 0,
    collectionsLinked: 0,
    pagesProcessed,
    leaseExpiresAt: "2026-07-21T12:00:00Z",
  };
}

test("completes only after the final page is applied", async () => {
  const events: string[] = [];
  const pages = [
    { variants: ["first"], endCursor: "cursor-1", hasNextPage: true },
    { variants: ["second"], endCursor: "cursor-2", hasNextPage: false },
  ];

  const worker: ShopifySyncWorker<string> = {
    async readRun() { throw new Error("Unexpected recovery read"); },
    async claim() {
      events.push("claim");
      return {
        acquired: true,
        hasNextPage: true,
        runId: "run-1",
        status: "running",
        cursor: null,
        processedCount: 0,
        pagesProcessed: 0,
        leaseToken: "lease-1",
      };
    },
    async fetchPage(cursor) {
      events.push(`fetch:${cursor ?? "start"}`);
      return pages.shift()!;
    },
    async applyPage({ page }) {
      events.push(`apply:${page.endCursor}`);
      return progress(page.endCursor, page.hasNextPage ? 1 : 2);
    },
    async complete() {
      events.push("complete");
      return {
        runId: "run-1",
        status: "completed",
        startedAt: "2026-07-21T11:00:00Z",
        completedAt: "2026-07-21T11:01:00Z",
        processedCount: 2,
        skippedNoSku: 0,
        collectionsLinked: 0,
        pagesProcessed: 2,
        reconciledCount: 1,
      };
    },
    async pause() {
      assert.fail("completed sync must not pause");
    },
    async fail() {
      assert.fail("completed sync must not fail");
    },
  };

  const result = await runPagedShopifySync(worker);

  assert.equal(result.status, "completed");
  assert.deepEqual(events, [
    "claim",
    "fetch:start",
    "apply:cursor-1",
    "fetch:cursor-1",
    "apply:cursor-2",
    "complete",
  ]);
});

test("persists a cursor and resumes an interrupted sync", async () => {
  let storedCursor: string | null = null;
  let pagesProcessed = 0;
  let paused = false;
  const fetchedCursors: (string | null)[] = [];

  function createWorker(resumed: boolean): ShopifySyncWorker<string> {
    return {
      async readRun() { throw new Error("Unexpected recovery read"); },
      async claim() {
        return {
          acquired: true,
          hasNextPage: true,
          resumed,
          runId: "run-1",
          status: "running",
          cursor: storedCursor,
          processedCount: pagesProcessed,
          pagesProcessed,
          leaseToken: resumed ? "lease-2" : "lease-1",
        };
      },
      async fetchPage(cursor) {
        fetchedCursors.push(cursor);
        return cursor === null
          ? {
              variants: ["first"],
              endCursor: "cursor-1",
              hasNextPage: true,
            }
          : {
              variants: ["second"],
              endCursor: "cursor-2",
              hasNextPage: false,
            };
      },
      async applyPage({ page }) {
        storedCursor = page.endCursor;
        pagesProcessed += 1;
        return progress(storedCursor, pagesProcessed);
      },
      async complete() {
        return {
          runId: "run-1",
          status: "completed",
          startedAt: "2026-07-21T11:00:00Z",
          completedAt: "2026-07-21T11:02:00Z",
          processedCount: 2,
          skippedNoSku: 0,
          collectionsLinked: 0,
          pagesProcessed,
          reconciledCount: 0,
        };
      },
      async pause() {
        paused = true;
      },
      async fail() {
        assert.fail("interrupted sync must remain resumable");
      },
    };
  }

  const interrupted = await runPagedShopifySync(createWorker(false), {
    maxPages: 1,
  });
  assert.equal(interrupted.status, "paused");
  assert.equal("paused" in interrupted && interrupted.paused, true);
  assert.equal(paused, true);
  assert.equal(storedCursor, "cursor-1");

  const resumed = await runPagedShopifySync(createWorker(true));
  assert.equal(resumed.status, "completed");
  assert.deepEqual(fetchedCursors, [null, "cursor-1"]);
});

test("marks a claimed run failed when a page throws", async () => {
  let failure: string | null = null;
  const worker: ShopifySyncWorker<string> = {
    async readRun() { throw new Error("Unexpected recovery read"); },
    async claim() {
      return {
        acquired: true,
        hasNextPage: true,
        runId: "run-1",
        status: "running",
        cursor: null,
        processedCount: 0,
        pagesProcessed: 0,
        leaseToken: "lease-1",
      };
    },
    async fetchPage() {
      throw new Error("Shopify unavailable");
    },
    async applyPage() {
      assert.fail("failed page must not be applied");
    },
    async complete() {
      assert.fail("failed sync must not complete");
    },
    async pause() {
      assert.fail("failed sync must not pause");
    },
    async fail({ error }) {
      failure = error;
    },
  };

  await assert.rejects(() => runPagedShopifySync(worker), /Shopify unavailable/);
  assert.equal(failure, "Shopify unavailable");
});

test("does not start work when another worker owns the run", async () => {
  const worker: ShopifySyncWorker<string> = {
    async readRun() { throw new Error("Unexpected recovery read"); },
    async claim() {
      return {
        acquired: false,
        hasNextPage: true,
        runId: "run-1",
        status: "running",
        cursor: "cursor-1",
        processedCount: 100,
        pagesProcessed: 1,
        leaseExpiresAt: "2026-07-21T12:00:00Z",
      };
    },
    async fetchPage() {
      assert.fail("locked worker must not fetch Shopify");
    },
    async applyPage() {
      assert.fail("locked worker must not update the database");
    },
    async complete() {
      assert.fail("locked worker must not complete");
    },
    async pause() {
      assert.fail("locked worker must not pause the owner");
    },
    async fail() {
      assert.fail("locked worker must not fail the owner");
    },
  };

  const result = await runPagedShopifySync(worker);
  assert.deepEqual(result, {
    runId: "run-1",
    status: "running",
    acquired: false,
    cursor: "cursor-1",
    processedCount: 100,
    pagesProcessed: 1,
    leaseExpiresAt: "2026-07-21T12:00:00Z",
  });
});
