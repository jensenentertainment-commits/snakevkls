import { NextResponse, type NextRequest } from "next/server";
import { requireProductRegistrant } from "@/lib/auth/require-permission";
import { registrationIdPattern } from "@/lib/product-registration/engine";
import { FULL_REQUEST_BYTES, type FullInput } from "@/lib/product-registration/full-registration";
import { fullDatabase, fullRegistrationVariant, normalizeFull } from "@/lib/product-registration/full-workspace";
import { fullRegistrationJournal, localFullRegistration } from "@/lib/product-registration/full-journal";
import { localCategories } from "@/lib/product-registration/full-simulator";
import { registrationRequestAllowed } from "@/lib/product-registration/runtime";

import { pilotContext } from "@/lib/product-registration/pilot-transport";
import { pilotFiles } from "@/lib/product-registration/pilot-media";

export const runtime = "nodejs";

async function readBody(request: Request): Promise<{ id?: string; variant?: string; code?: string; input?: FullInput; advance?: boolean; categorySearch?: string }> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Tom forespørsel.");
  const decoder = new TextDecoder();
  let received = 0;
  let raw = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    if (received > FULL_REQUEST_BYTES) {
      await reader.cancel();
      throw new RangeError("Bildefilene er for store.");
    }
    raw += decoder.decode(value, { stream: true });
  }
  return JSON.parse(raw + decoder.decode());
}

export async function POST(request: NextRequest) {
  if (!registrationRequestAllowed(request)) return new NextResponse(null, { status: 404 });
  const auth = await requireProductRegistrant();
  if (!auth.ok) return auth.response;
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new NextResponse(null, { status: 415 });
  let body;
  try {
    body = await readBody(request);
    if (!body || (body.id !== undefined && (typeof body.id !== "string" || !registrationIdPattern.test(body.id)))) throw new Error();
    if (body.input !== undefined) {
      if (!body.id || body.variant !== undefined || body.code !== undefined) throw new Error();
      body.input = normalizeFull(body.input);
    }
  } catch (error) {
    return NextResponse.json({ error: "Kontroller produktfelter, unike variantvalg, priser, SKU, strekkoder og bildestørrelser." },
      { status: error instanceof RangeError ? 413 : 400 });
  }
  if (body.input?.variants.some(variant => variant.costMinor !== undefined) && !auth.access.costWrite) {
    return NextResponse.json({ error: "Mangler tilgang til innkjøpspris." }, { status: 403 });
  }
  try {
    if (body.variant !== undefined) {
      if (!body.id || typeof body.variant !== "string" || !registrationIdPattern.test(body.variant) ||
          (body.code !== undefined && (typeof body.code !== "string" || !/^[ -~]{1,120}$/.test(body.code)))) {
        return new NextResponse(null, { status: 400 });
      }
      const result = await fullRegistrationVariant(auth.user.id, body.id, body.variant, body.code);
      return NextResponse.json(result, { status: result ? 200 : 404 });
    }
    const pilot = await pilotContext(auth.user.id);
    if (body.categorySearch !== undefined) {
      if (typeof body.categorySearch !== "string" || body.categorySearch.length > 100) return new NextResponse(null,{status:400});
      return NextResponse.json({ categories: pilot ? await pilot.full.categories(body.categorySearch) :
        localCategories.filter(entry => entry.name.toLowerCase().includes(body.categorySearch!.toLowerCase())) });
    }
    if (body.advance !== undefined && (body.advance !== true || !body.id || body.input)) return new NextResponse(null,{status:400});
    if (pilot) {
      if (!pilot.fullId || (body.advance && body.id !== pilot.fullId)) return new NextResponse(null,{status:403});
      return NextResponse.json(await fullRegistrationJournal(fullDatabase(),pilot.full,{
        authorize:pilot.authorizeFull,resolveFiles:pilotFiles,
      })(auth.user.id,pilot.fullId,body.input,body.advance));
    }
    return NextResponse.json(await localFullRegistration(auth.user.id, body.id, body.input, body.advance));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "Registration access denied") return NextResponse.json({ error: "Mangler tilgang." }, { status: 403 });
    const collision = /already exists|already in use|allerede i bruk/.test(message);
    return NextResponse.json({ error: collision ? "En SKU eller strekkode finnes allerede i katalogen."
      : "Registreringen kunne ikke bekreftes. Kontroller siste resultat eller prøv samme registrering igjen." }, { status: 409 });
  }
}
