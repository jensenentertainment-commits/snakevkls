/** Public admin view: never includes access tokens, lease tokens or actor email. */
export type CatalogRun = {
  runId: string;
  status: "running" | "paused" | "failed" | "completed";
  startedAt: string;
  completedAt: string | null;
  lastHeartbeatAt: string;
  leaseExpiresAt: string | null;
  processedCount: number;
  pagesProcessed: number;
  reconciledCount: number;
  hasNextPage: boolean;
  errorMessage: string | null;
};

export type CatalogStatus = {
  latest: CatalogRun | null;
  lastSuccessful: CatalogRun | null;
  protected: boolean;
  serverNow: string;
};

export type CatalogCommand = { action: "start" | "resume"; expectedRunId: string | null };

export function parseCatalogCommand(value: unknown): CatalogCommand {
  if (!value || typeof value !== "object") throw new Error("Ugyldig synkkommando");
  const v = value as Record<string, unknown>;
  if (!["start", "resume"].includes(String(v.action)) ||
    !(v.expectedRunId === null || typeof v.expectedRunId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.expectedRunId)) ||
    v.action === "resume" && v.expectedRunId === null) throw new Error("Ugyldig synkkommando");
  return { action: v.action as CatalogCommand["action"], expectedRunId: v.expectedRunId as string | null };
}

export function catalogRunState(status: CatalogStatus) {
  const run = status.latest;
  if (status.protected) return { label: "Beskyttet kjøring – krever operatør", canRun: false };
  if (!run) return { label: "Ingen synkronisering registrert", canRun: true };
  if (run.status === "completed") return { label: "Fullført", canRun: true };
  if (run.status === "running") {
    // Compare server times, not the administrator's device clock.
    const active = !!run.leaseExpiresAt && Date.parse(run.leaseExpiresAt) > Date.parse(status.serverNow);
    return { label: active ? "Pågår" : "Avbrutt – kan gjenopptas", canRun: !active };
  }
  if (run.errorMessage?.startsWith("SHOPIFY_DEACTIVATION_BLOCKED")) {
    return { label: "Sluttavstemming blokkert", canRun: true };
  }
  return { label: run.status === "paused" ? "Pauset – fremdrift lagret" : "Feilet – fremdrift bevart", canRun: true };
}

/** A manual request is bound to the observed run, never blindly replayed. */
export function nextCatalogCommand(status: CatalogStatus): CatalogCommand {
  return {
    action: !status.latest || status.latest.status === "completed" ? "start" : "resume",
    expectedRunId: status.latest?.runId ?? null,
  };
}
