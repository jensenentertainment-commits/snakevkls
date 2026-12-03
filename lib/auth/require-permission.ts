import "server-only";
import { NextResponse } from "next/server";
import { ROLES } from "./roles";
import { requireRole } from "./require-role";
import { isPermission, registrationPermissions, type Permission } from "./permissions";

export async function requirePermission(permission: Permission) {
  const auth = await requireRole(ROLES);
  if (!auth.ok) return auth;
  const { data, error } = await auth.authClient.rpc("my_permissions_v1");
  const permissions = Array.isArray(data) ? data.filter(isPermission) : [];
  if (error || !permissions.includes(permission)) {
    return { ok: false as const, response: NextResponse.json({ error: "Mangler tilgang" }, { status: 403 }) };
  }
  return { ...auth, permissions };
}

export async function requireProductRegistrant() {
  const auth = await requirePermission("products.register");
  if (!auth.ok) return auth;
  return { ...auth, access: registrationPermissions(auth.permissions) };
}
