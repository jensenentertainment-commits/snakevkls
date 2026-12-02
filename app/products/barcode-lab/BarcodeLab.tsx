"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/components/design-system/Button";
import ProductLabels from "@/app/components/products/ProductLabels";
import type { ProductRow } from "@/app/components/products/types";
import type { BarcodeWorkspace } from "@/lib/inventory/barcode-workspace";

const labels: Record<string, string> = {
  preview: "Forhåndsvisning", reserved: "Venter", writing: "Skriver",
  uncertain: "Uavklart svar", conflict: "Konflikt", synced: "Bekreftet i Snake", error: "Feil uten bekreftet endring",
};
type Selection = Pick<ProductRow, "id" | "product_name" | "variant_name">;

async function request(action: string, data?: object): Promise<BarcodeWorkspace> {
  const response = await fetch("/api/products/barcode-lab", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...data }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error ?? "Strekkodetildeling er utilgjengelig i dette miljøet.");
  return result;
}

export default function BarcodeLab({ selected = [], onBack }: { selected?: Selection[]; onBack?: () => void }) {
  const [workspace, setWorkspace] = useState<BarcodeWorkspace | null>(null);
  const [scope, setScope] = useState<"selected" | "all">(selected.length ? "selected" : "all");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [labelPage, setLabelPage] = useState(0);
  const stopped = useRef(false);
  const job = workspace?.job;
  const items = job?.items ?? [];
  const succeeded = items.filter(item => item.state === "synced").length;
  const conflicts = items.filter(item => item.state === "conflict").length;
  const uncertain = items.filter(item => item.state === "uncertain" || item.state === "writing");
  const pending = items.filter(item => item.state === "reserved");
  const errors = items.filter(item => item.state === "error");
  const names = new Map(items.map(item => [item.productId, item.name]));

  useEffect(() => {
    let mounted = true;
    stopped.current = false;
    void request("current").then(value => { if (mounted) setWorkspace(value); })
      .catch(failure => { if (mounted) setError(failure.message); })
      .finally(() => { if (mounted) setBusy(false); });
    return () => { mounted = false; stopped.current = true; };
  }, []);

  async function act(action: string, data?: object) {
    setBusy(true);
    setError("");
    setAccepted(false);
    setLabelPage(0);
    try {
      setWorkspace(await request(action, data));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Behandlingen feilet.");
    } finally {
      setBusy(false);
    }
  }

  async function process(ids: string[], reconcile: boolean) {
    if (!job) return;
    setBusy(true);
    stopped.current = false;
    setError("");
    try {
      for (let index = 0; index < ids.length; index += 8) {
        if (stopped.current) break;
        const batch = ids.slice(index, index + 8);
        const result = await request("step", { id: job.id, ids: batch });
        if (stopped.current) break;
        setWorkspace(result);
        const completed = new Set(result.job?.items.filter(row => row.state === "synced" || row.state === "conflict").map(row => row.productId));
        if (!reconcile && batch.some(id => !completed.has(id))) {
          setError("Behandlingen er pauset. Oppdater status og avstem uavklarte svar før du fortsetter.");
          break;
        }
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Behandlingen feilet.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="rounded-snake-card bg-snake-surface text-snake-text-primary">
    <header className="flex flex-wrap items-center justify-between gap-2 rounded-t-snake-card bg-snake-hero px-4 py-4 text-snake-text-on-dark sm:px-5">
      <h2 className="text-xl font-semibold">Strekkodetildeling</h2>
      {onBack && <Button type="button" size="sm" variant="secondary" onClick={onBack}>Tilbake til produktlisten</Button>}
    </header>
    <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,.75fr)_minmax(0,1fr)]">
      <section className="space-y-3">
        <fieldset disabled={busy} className="space-y-2 text-sm">
          <legend className="font-semibold">Omfang</legend>
          <label className="flex gap-2"><input type="radio" name="scope" checked={scope === "selected"} disabled={!selected.length}
            onChange={() => setScope("selected")} /> Valgte varianter ({selected.length})</label>
          <label className="flex gap-2"><input type="radio" name="scope" checked={scope === "all"}
            onChange={() => setScope("all")} /> Alle aktive med bekreftet tom strekkodeliste</label>
          {scope === "selected" && <ul className="max-h-40 overflow-auto text-snake-text-secondary">
            {selected.map(row => <li key={row.id}>{row.product_name}{row.variant_name && " · " + row.variant_name}</li>)}
          </ul>}
        </fieldset>
        <Button type="button" size="sm" variant="secondary" disabled={busy || (scope === "selected" && !selected.length)}
          onClick={() => void act("preview", scope === "all" ? { all: true } : { ids: selected.map(row => row.id) })}>Forhåndsvis tildeling</Button>
        {!!workspace?.jobs.length && <label className="block text-sm font-semibold">
          Oppdrag
          <select className="mt-1 block w-full rounded-snake-control border border-snake-border-default bg-snake-surface p-2"
            value={job?.id ?? ""} disabled={busy} onChange={e => void act("current", { id: e.target.value })}>
            {workspace.jobs.map(entry => <option key={entry.id} value={entry.id}>
              {new Date(entry.createdAt).toLocaleString("nb-NO")} · {entry.confirmed ? "Bekreftet" : "Forhåndsvisning"}
            </option>)}
          </select>
        </label>}
      </section>
      <section className="min-w-0 space-y-3 rounded-snake-card border border-snake-border-default bg-snake-surface-subtle p-3">
        <h3 className="font-semibold">{job?.confirmed ? "Fremdrift" : "Forhåndsvisning"}</h3>
        {!job && <p className="text-sm text-snake-text-secondary">Velg omfang og åpne forhåndsvisningen.</p>}
        {job && <>
          {job.confirmed ? <>
            <progress className="w-full accent-snake-primary" value={succeeded + conflicts} max={items.length || 1} aria-label="Ferdigbehandlede varianter" />
            <p role="status" className="text-sm font-semibold">{succeeded} vellykkede · {conflicts} konflikter · {errors.length} feil · {uncertain.length} uavklarte · {pending.length} venter</p>
          </> : <p role="status" className="text-sm">{items.length} varianter i planen · {job.skipped.length} valgte utelatt</p>}
          <ul className="max-h-72 divide-y divide-snake-border-default overflow-auto text-sm">
            {items.map(item => <li key={item.productId} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{item.name}</span><code>{item.code}</code><span>{labels[item.state]}</span>
            </li>)}
          </ul>
          {!job.confirmed && !!items.length && (job.expired ? <p>Forhåndsvisningen er utløpt. Lag en ny.</p> : <>
            <label className="flex gap-2 text-sm"><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} />
              Jeg har kontrollert variantene og kodene i planen.</label>
            <Button type="button" size="sm" disabled={!accepted || busy}
              onClick={() => void act("confirm", { id: job.id, confirmation: job.confirmation })}>Bekreft og reserver</Button>
          </>)}
          {job.confirmed && <div className="flex flex-wrap gap-2">
            {!!uncertain.length && <Button type="button" size="sm" disabled={busy}
              onClick={() => void process(uncertain.map(item => item.productId), true)}>Avstem uavklarte svar</Button>}
            {!!pending.length && <Button type="button" size="sm" disabled={busy}
              onClick={() => void process(pending.map(item => item.productId), false)}>Fortsett tildeling</Button>}
            {!!errors.length && <Button type="button" size="sm" variant="secondary" disabled={busy}
              onClick={() => void process(errors.map(item => item.productId), false)}>Prøv avviste steg på nytt</Button>}
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void act("current", { id: job.id })}>Oppdater status</Button>
            {!!succeeded && <Button type="button" size="sm" variant="secondary" disabled={busy}
              onClick={() => void act("labels", { id: job.id })}>Produktetiketter</Button>}
            {busy && <Button type="button" size="sm" variant="secondary" onClick={() => { stopped.current = true; }}>Pause etter gjeldende gruppe</Button>}
          </div>}
          {!!job.history.length && <details className="border-t border-snake-border-default pt-2 text-sm">
            <summary className="cursor-pointer font-semibold">Hendelser · {job.history.length}</summary>
            <ol className="mt-2 max-h-64 space-y-1 overflow-auto text-xs">{job.history.map((event, index) =>
              <li key={index}>{names.get(event.productId) ?? event.productId} · {labels[event.state] ?? event.state} · {new Date(event.at).toLocaleString("nb-NO")}</li>)}</ol>
          </details>}
        </>}
        {error && <p role="alert" className="text-sm text-snake-danger">{error}</p>}
      </section>
    </div>
    {job && !!workspace?.labels.length && <section className="space-y-3 border-t border-snake-border-default p-4">
      <h3 className="font-semibold">Etiketter for verifiserte tildelinger</h3>
      {workspace.labels.length > 500 && <label>Utskriftsgruppe <select value={labelPage}
        onChange={event => setLabelPage(Number(event.target.value))}>
        {Array.from({ length: Math.ceil(workspace.labels.length / 500) }, (_, index) =>
          <option key={index} value={index}>{index + 1}</option>)}
      </select></label>}
      <ProductLabels key={job.id + ":" + labelPage} assignmentId={job.id} bulk
        products={workspace.labels.slice(labelPage * 500, (labelPage + 1) * 500)}
        onSaved={() => void act("labels", { id: job.id })} />
    </section>}
  </section>;
}
