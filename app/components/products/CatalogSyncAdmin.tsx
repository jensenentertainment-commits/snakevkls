"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../design-system/Button";
import { catalogRunState, nextCatalogCommand, type CatalogStatus } from "@/lib/shopify/sync-status";

const endpoint = "/api/shopify/sync-products";
function timestamp(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString("nb-NO", { timeZone: "Europe/Oslo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "Ikke registrert";
}

export default function CatalogSyncAdmin({ onProgress }: { onProgress: () => Promise<void> }) {
  const [status, setStatus] = useState<CatalogStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const mounted = useRef(false);
  const running = useRef(false);
  const sequence = useRef(0);
  const stop = useRef(false);

  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error || "Kunne ikke hente synkstatus");
      if (!value.serverNow || !("latest" in value)) throw new Error("Ugyldig synkstatus");
      if (mounted.current && request === sequence.current) { setStatus(value); setError(null); }
      return value as CatalogStatus;
    } catch (e) {
      if (mounted.current && request === sequence.current) setError(e instanceof Error ? e.message : "Kunne ikke hente synkstatus");
      return null;
    } finally { if (mounted.current && request === sequence.current) setLoading(false); }
  }, []);

  useEffect(() => {
    mounted.current = true;
    // Fetch lifecycle. Polls read persisted checkpoints only; never starts work.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    const timer = setInterval(() => void refresh(), 10_000);
    const invalidate = () => { sequence.current++; };
    return () => { mounted.current = false; stop.current = true; invalidate(); clearInterval(timer); };
  }, [refresh]);

  async function run() {
    if (running.current || !status || error || !catalogRunState(status).canRun) return;
    running.current = true; stop.current = false; setBusy(true); setError(null);
    let command = nextCatalogCommand(status);
    try {
      // Only this explicit click starts the loop. Reload/navigation never resumes it.
      while (!stop.current && mounted.current) {
        const response = await fetch(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(command), signal: AbortSignal.timeout(90_000),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Synkroniseringen stoppet");
        await onProgress();
        const current = await refresh();
        if (!current) throw new Error("Kunne ikke bekrefte lagret fremdrift");
        if (result.status !== "paused" || !current.latest || current.latest.runId !== result.runId ||
          current.latest.status !== "paused" || current.protected) break;
        command = { action: "resume", expectedRunId: result.runId };
      }
    } catch (e) {
      await refresh();
      if (mounted.current) setError(`${e instanceof Error ? e.message : "Uavklart nettverksutfall"}. Ingen automatisk gjentakelse. Oppdater status før du fortsetter; en aktiv lease må utløpe først.`);
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const state = status ? catalogRunState(status) : null;
  const runInfo = status?.latest;
  return <details className="border-b border-snake-border-default px-4 py-2">
    <summary className="cursor-pointer text-sm font-semibold">Shopify-katalog · {loading ? "Henter status …" : state?.label ?? "Status utilgjengelig"}{busy && " · Synkroniserer"}{error && " · Feil"}<span className="ml-2 font-normal text-snake-text-muted">Sist: {timestamp(status?.lastSuccessful?.completedAt)}</span></summary>
    <div className="mt-3 space-y-3 text-sm">
      <p>Siste vellykkede synkronisering: <strong>{status ? timestamp(status.lastSuccessful?.completedAt) : "Ukjent – status ikke hentet"}</strong></p>
      {runInfo && <div aria-live="polite">
        <p>{state?.label} · {runInfo.processedCount} varianter behandlet · {runInfo.pagesProcessed} sider lagret</p>
        <p className="text-xs">Startet {timestamp(runInfo.startedAt)} · Siste checkpoint {timestamp(runInfo.lastHeartbeatAt)}</p>
        {runInfo.status === "completed" && <p>{runInfo.reconciledCount} produkter avstemt som inaktive.</p>}
        {!runInfo.hasNextPage && runInfo.status !== "completed" && <p>Alle katalogsider er lagret. Bare sluttavstemmingen gjenstår.</p>}
        {runInfo.errorMessage && runInfo.status !== "completed" && <p className="break-words text-snake-danger">{runInfo.errorMessage}</p>}
      </div>}
      {state?.label === "Sluttavstemming blokkert" && <p>Aktive lageravhengigheter må avklares før ny sluttavstemming. Ingen deaktiveringer er utført av det blokkerte forsøket. Lagrede katalogsider er bevart.</p>}
      {error && <p role="alert" className="text-snake-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void run()} loading={busy} loadingLabel="Synkroniserer …" disabled={!state?.canRun || !!error || loading}>
          {status && nextCatalogCommand(status).action === "resume" ? "Gjenoppta synkronisering" : "Start full katalogsynkronisering"}
        </Button>
        {busy && <Button size="sm" variant="secondary" onClick={() => { stop.current = true; }}>Stopp etter denne bolken</Button>}
        <Button size="sm" variant="secondary" onClick={() => void refresh()}>Oppdater status</Button>
      </div>
      <p className="text-xs">Manuell kjøring. Du kan forlate siden og senere gjenoppta fra lagret checkpoint. Totalt antall beregnes ikke på forhånd.</p>
    </div>
  </details>;
}
