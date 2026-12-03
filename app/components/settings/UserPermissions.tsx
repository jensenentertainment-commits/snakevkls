"use client";

import { useState } from "react";
import { Button } from "@/app/components/design-system/Button";
import { permissionKeys, permissionLabels, type Permission } from "@/lib/auth/permissions";

type Access = {
  inherited: Permission[];
  individual: Permission[];
  effective: Permission[];
  events: { id: number; permission: Permission; granted: boolean; changed_at: string; actor_name: string | null }[];
};

export default function UserPermissions({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<Access>();
  const [individual, setIndividual] = useState<Permission[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = "/api/admin/users/permissions?userId=" + encodeURIComponent(userId);
  const changed = !!access && permissionKeys.some(key => individual.includes(key) !== access.individual.includes(key));
  const valid = !individual.includes("products.cost.write") || individual.includes("products.cost.read");

  async function load(save = false) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(endpoint, save && access ? {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desired: individual, expected: access.individual }),
      } : { cache: "no-store" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Kunne ikke hente rettighetene.");
      const data: Access = await res.json();
      setAccess(data);
      setIndividual(data.individual);
      if (save) setMessage("Rettighetene er lagret.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Kunne ikke behandle rettighetene.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="border-t border-black/10 pt-3 lg:col-span-full">
    <button type="button" aria-expanded={open} aria-controls={"permissions-" + userId}
      className="rounded-xl px-2 py-1 text-sm font-semibold hover:bg-neutral-200"
      onClick={() => {
        setOpen(!open);
        if (!open) void load();
      }}>
      {open ? "Skjul rettigheter" : "Vis rettigheter"}
    </button>
    {open && <div id={"permissions-" + userId} className="mt-3 space-y-3">
      {access && <fieldset disabled={busy} className="space-y-2">
        <legend className="mb-2 text-sm font-semibold">Produktregistrering</legend>
        {permissionKeys.map(key => <div key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={individual.includes(key)} onChange={event => {
              const enabled = event.target.checked;
              setIndividual(previous => enabled ? [...previous, key] : previous.filter(item => item !== key));
            }} />
            {permissionLabels[key]}
          </label>
          <span className="text-xs text-snake-text-secondary">
            {access.inherited.includes(key) ? "Fra rollen · " : ""}
            {access.individual.includes(key) ? "Individuelt tildelt · " : ""}
            {access.effective.includes(key) ? "Har tilgang" : "Ingen effektiv tilgang"}
          </span>
        </div>)}
      </fieldset>}
      {!valid && <p className="text-sm">Endring av innkjøpspris krever også lesetilgang.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" disabled={busy || !changed || !valid} onClick={() => void load(true)}>Lagre rettigheter</Button>
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void load()}>Last inn på nytt</Button>
        <p className="text-sm" aria-live="polite">{busy ? "Henter rettigheter …" : message}</p>
      </div>
      {access && <details className="text-sm">
        <summary className="cursor-pointer font-medium">Endringslogg</summary>
        {!access.events.length ? <p className="mt-2">Ingen endringer registrert.</p> :
          <ul className="mt-2 space-y-1">{access.events.map(event => <li key={event.id}>
            {new Date(event.changed_at).toLocaleString("nb-NO")} · {event.actor_name ?? "Administrator"} · {event.granted ? "Tildelt" : "Tilbakekalt"} · {permissionLabels[event.permission]}
          </li>)}</ul>}
      </details>}
    </div>}
  </div>;
}
