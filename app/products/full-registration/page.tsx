import { notFound } from "next/navigation";
import { requireProductRegistrant } from "@/lib/auth/require-permission";
import { productionRegistrationConfig, registrationRequestAllowed } from "@/lib/product-registration/runtime";
import { headers } from "next/headers";
import { pilotContext, pilotSelected } from "@/lib/product-registration/pilot-transport";
import FullRegistration from "./FullRegistration";

export default async function FullRegistrationPage() {
  if (!registrationRequestAllowed({ headers: await headers() }, false)) notFound();
  const auth = await requireProductRegistrant();
  if (!auth.ok) notFound();
  if (productionRegistrationConfig()) {
    try { await pilotContext(auth.user.id); } catch { notFound(); }
  }
  return <FullRegistration livePilot={pilotSelected()} canWriteCost={auth.access.costWrite} />;
}
