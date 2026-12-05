import { NextResponse, type NextRequest } from "next/server";
import { requireProductRegistrant } from "@/lib/auth/require-permission";
import { registrationIdPattern, type RegistrationInput } from "@/lib/product-registration/engine";
import { QUICK_REGISTRATION_LIMIT } from "@/lib/product-registration/quick-registration";
import { quickWorkspace } from "@/lib/product-registration/quick-workspace";

import { productionPreflightHost, productionRegistrationConfig, registrationRequestAllowed } from "@/lib/product-registration/runtime";
import { pilotContext } from "@/lib/product-registration/pilot-transport";
import { logPreflightFailure, preflightStep } from "@/lib/product-registration/preflight-log";

export const runtime = "nodejs";

function isRegistrationInput(value: unknown): value is RegistrationInput {
  if (!value || typeof value !== "object") return false;
  const line = value as Partial<RegistrationInput>;
  return typeof line.title === "string" && typeof line.priceMinor === "number" &&
    Array.isArray(line.tags) && line.tags.every(tag => typeof tag === "string") &&
    (line.sku?.mode === "none" || line.sku?.mode === "automatic" ||
      (line.sku?.mode === "manual" && typeof line.sku.value === "string")) &&
    (line.barcode?.mode === "none" || line.barcode?.mode === "automatic" ||
      (line.barcode?.mode === "manufacturer" && typeof line.barcode.value === "string")) &&
    (line.taxable === undefined || typeof line.taxable === "boolean") &&
    (line.costMinor === undefined || typeof line.costMinor === "number");
}

export async function GET(request: NextRequest) {
  const productionHost = productionPreflightHost(request);
  const production = productionHost ? productionRegistrationConfig() : null;
  if (!productionHost && !registrationRequestAllowed(request, false)) return new NextResponse(null, { status: 404 });
  const auth = await requireProductRegistrant();
  if (!auth.ok) return productionHost && !production ? new NextResponse(null, { status: 404 }) : auth.response;
  if (productionHost) {
    try {
      await preflightStep("configuration", () => {
        if (!production) throw new Error("Registration configuration unavailable");
      });
      await pilotContext(auth.user.id);
    } catch (error) {
      logPreflightFailure(error);
      return new NextResponse(null, { status: 404 });
    }
  }
  return NextResponse.json({ available: true }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: NextRequest) {
  if (!registrationRequestAllowed(request)) return new NextResponse(null, { status: 404 });
  const auth = await requireProductRegistrant();
  if (!auth.ok) return auth.response;
  if (!request.headers.get("content-type")?.startsWith("application/json")) return new NextResponse(null, { status: 415 });
  const raw = await request.text();
  if (raw.length > 300_000) return new NextResponse(null, { status: 413 });
  let body;
  try { body = JSON.parse(raw); } catch { return new NextResponse(null, { status: 400 }); }
  const idValid = typeof body?.id === "string" && registrationIdPattern.test(body.id);
  const indexValid = Number.isInteger(body?.index) && body.index >= 0 && body.index < QUICK_REGISTRATION_LIMIT;
  const actor = { id: auth.user.id };
  const safeLine = (value: unknown): value is RegistrationInput =>
    isRegistrationInput(value) && (auth.access.costWrite || value.costMinor === undefined);
  try {
    const pilot = await pilotContext(actor.id);
    const transport = pilot ? {provider:pilot.quick,authorize:pilot.authorizeQuick} : undefined;
    if (body?.action === "status" && (body.id === undefined || idValid)) {
      return NextResponse.json(await quickWorkspace(actor, { type: "status", id: body.id }));
    }
    if (body?.action === "start" && idValid && Array.isArray(body.lines) && body.lines.length > 0 &&
        body.lines.length <= QUICK_REGISTRATION_LIMIT && body.lines.every(safeLine)) {
      return NextResponse.json(await quickWorkspace(actor, { type: "start", id: pilot?.resolveQuick(body.lines) ?? body.id, lines: body.lines }, transport));
    }
    if (idValid && indexValid) {
      if (body.action === "process" || body.action === "product") {
        return NextResponse.json(await quickWorkspace(actor, { type: body.action, id: body.id, index: body.index }, transport));
      }
      if (body.action === "correct" && safeLine(body.line)) {
        return NextResponse.json(await quickWorkspace(actor, { type: "correct", id: body.id, index: body.index, line: body.line }, transport));
      }
      if (body.action === "validate-label" && typeof body.code === "string" && /^[ -~]{1,120}$/.test(body.code)) {
        const { ok } = await quickWorkspace(actor, { type: "validate-label", id: body.id, index: body.index, code: body.code });
        return NextResponse.json({ ok }, { status: ok ? 200 : 409 });
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === "Registration access denied") {
      return NextResponse.json({ error: "Mangler tilgang." }, { status: 403 });
    }
    const message = error instanceof Error && error.message === "Repeated SKU or barcode"
      ? "Samme SKU eller strekkode forekommer på flere linjer."
      : "Forespørselen kunne ikke fullføres. Kontroller linjene og oppdater status før nytt forsøk.";
    return NextResponse.json({ error: message }, { status: 409 });
  }
  return NextResponse.json({ error: "Ugyldig forespørsel om hurtigregistrering." }, { status: 400 });
}
