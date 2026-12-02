import { type NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { barcodeWorkspace, barcodeWorkspaceConfigured } from "@/lib/inventory/barcode-workspace-server";

export const runtime = "nodejs";
export const maxDuration = 120;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  if (process.env.NODE_ENV !== "development" || !host ||
      !/^(?:localhost|127[.]0[.]0[.]1|\[::1\])(?::[0-9]{1,5})?$/i.test(host) ||
      (origin !== "http://" + host && origin !== "https://" + host) || !barcodeWorkspaceConfigured()) {
    return new NextResponse(null, { status: 404 });
  }
  const auth = await requireRole(["admin"]);
  if (!auth.ok) return auth.response;
  const body = request.headers.get("content-type")?.startsWith("application/json")
    ? await request.json().catch(() => null) : null;
  const idsValid = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length > 0 && ids.length <= 5000 &&
    ids.every(id => typeof id === "string" && uuid.test(id));
  if (!body || !["current", "preview", "confirm", "step", "labels", "validate"].includes(body.action) ||
      (body.id !== undefined && (typeof body.id !== "string" || !uuid.test(body.id))) ||
      (["confirm", "step", "labels", "validate"].includes(body.action) && !body.id) ||
      (body.action === "preview" && body.all !== true && !idsValid(body.ids)) ||
      (body.action === "step" && (!idsValid(body.ids) || body.ids.length > 8)) ||
      (body.action === "confirm" && (typeof body.confirmation !== "string" || !/^[0-9a-f]{64}$/.test(body.confirmation)))) {
    return NextResponse.json({ error: "Ugyldig forespørsel om strekkodetildeling." }, { status: 400 });
  }
  try {
    if (body.action === "validate") {
      if (!Array.isArray(body.labels) || body.labels.length < 1 || body.labels.length > 500 ||
          body.labels.some((item: { id?: unknown; code?: unknown } | null) => typeof item?.id !== "string" ||
            !uuid.test(item.id) || typeof item.code !== "string" || !/^VK[0-9]{6}$/.test(item.code))) {
        return NextResponse.json({ error: "Ugyldig utskriftsliste." }, { status: 400 });
      }
      const current = await barcodeWorkspace(auth.user.id, { action: "labels", id: body.id });
      const allowed = new Map(current.labels.map(product => [product.id, product.barcode_values?.[0]]));
      const ok = body.labels.every(({ id, code }: { id: string; code: string }) => allowed.get(id) === code);
      return NextResponse.json({ ok }, { status: ok ? 200 : 409 });
    }
    const result = await barcodeWorkspace(auth.user.id, {
      action: body.action, id: body.action !== "preview" ? body.id : undefined,
      ids: body.action === "step" || (body.action === "preview" && body.all !== true) ? body.ids : undefined,
      all: body.action === "preview" && body.all === true, confirmation: body.confirmation,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: body.action === "step"
      ? "Behandlingen kunne ikke fullføres. Oppdater status før du fortsetter, og kontroller skrivetilgang og redigeringsvindu."
      : "Forespørselen kunne ikke fullføres. Oppdater oppdraget, eller lag en ny forhåndsvisning." }, { status: 409 });
  }
}
