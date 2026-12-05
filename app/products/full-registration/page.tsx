import { notFound } from "next/navigation";
import { requireProductRegistrant } from "@/lib/auth/require-permission";
import { productionRegistrationConfig, registrationRequestAllowed } from "@/lib/product-registration/runtime";
import { headers } from "next/headers";
import { pilotContext, pilotSelected } from "@/lib/product-registration/pilot-transport";
import { logPreflightFailure } from "@/lib/product-registration/preflight-log";
import FullRegistration from "./FullRegistration";

export default async function FullRegistrationPage() {
  if (!registrationRequestAllowed({ headers: await headers() }, false)) notFound();
  const auth = await requireProductRegistrant();
  if (!auth.ok) notFound();
  if (productionRegistrationConfig()) {
    try { await pilotContext(auth.user.id); } catch (error) { logPreflightFailure(error); notFound(); }
  }
  return <FullRegistration livePilot={pilotSelected()} canWriteCost={auth.access.costWrite} />;
}
