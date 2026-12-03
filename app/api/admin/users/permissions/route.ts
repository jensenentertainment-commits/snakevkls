import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { isPermission } from "@/lib/auth/permissions";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isSelection = (value: unknown) => Array.isArray(value) && value.length <= 3 &&
  new Set(value).size === value.length && value.every(isPermission);

async function handle(request: NextRequest, edit: boolean) {
  const auth = await requireRole(["admin"]);
  if (!auth.ok) return auth.response;
  const subject = request.nextUrl.searchParams.get("userId");
  if (!subject || !uuid.test(subject)) return new NextResponse(null, { status: 400 });

  let result;
  if (edit) {
    const host = request.headers.get("host");
    const origin = request.headers.get("origin");
    const scheme = request.nextUrl.protocol;
    if (!host || origin !== scheme + "//" + host) return new NextResponse(null, { status: 403 });
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return new NextResponse(null, { status: 415 });
    }
    const body = await request.json().catch(() => null);
    if (!isSelection(body?.desired) || !isSelection(body?.expected)) return new NextResponse(null, { status: 400 });
    result = await auth.authClient.rpc("set_user_permissions_admin_v1", {
      subject, desired: body.desired, expected: body.expected,
    });
  } else {
    result = await auth.authClient.rpc("user_permissions_admin_v1", { subject });
  }

  const { data, error } = result;
  if (error) {
    const status = { "40001": 409, "42501": 403, "22023": 400, P0002: 404 }[error.code] ?? 500;
    return NextResponse.json({ error: status === 409 ? "Rettighetene ble endret. Last inn på nytt." : "Kunne ikke behandle rettighetene." }, { status });
  }
  return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
}

export function GET(request: NextRequest) {
  return handle(request, false);
}

export function PATCH(request: NextRequest) {
  return handle(request, true);
}
