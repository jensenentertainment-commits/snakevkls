import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth/require-role";
import BarcodeLab from "./BarcodeLab";
import { barcodeWorkspaceConfigured } from "@/lib/inventory/barcode-workspace-server";

export const dynamic = "force-dynamic";

export default async function LocalBarcodeLabPage() {
  if (!barcodeWorkspaceConfigured()) notFound();
  const auth = await requireRole(["admin"]);
  if (!auth.ok) notFound();
  return <BarcodeLab />;
}
