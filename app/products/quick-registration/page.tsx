import { notFound } from "next/navigation";
import { requireProductRegistrant } from "@/lib/auth/require-permission";
import { productionRegistrationConfig, registrationRequestAllowed } from "@/lib/product-registration/runtime";
import { headers } from "next/headers";
import { pilotContext } from "@/lib/product-registration/pilot-transport";
import QuickRegistration from "./QuickRegistration";

export default async function QuickRegistrationPage() {
  if (!registrationRequestAllowed({ headers: await headers() }, false)) notFound();
  const auth = await requireProductRegistrant();
  if (!auth.ok) notFound();
  if (productionRegistrationConfig()) {
    try { await pilotContext(auth.user.id); } catch { notFound(); }
  }
  return <QuickRegistration canReadCost={auth.access.costRead} canWriteCost={auth.access.costWrite} />;
}
