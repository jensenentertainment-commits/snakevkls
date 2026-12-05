import { randomUUID } from "node:crypto";

type Step = "configuration" | "database_connect" | "database_guard" | "shopify_auth" | "shopify_preflight";
const allowedCodes = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_ALTNAME_INVALID",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "28P01", "42501",
]);

class PreflightFailure extends Error {
  readonly step: Step;
  readonly code: string;

  constructor(step: Step, code: string) {
    super("Registration preflight failed");
    this.step = step;
    this.code = code;
  }
}

export async function preflightStep<T>(step: Step, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PreflightFailure) throw error;
    const code = (error as { code?: unknown } | null)?.code;
    if (step === "database_guard" && code === "42501" &&
      error instanceof Error && error.message === "Product registration is disabled") throw error;
    throw new PreflightFailure(step, typeof code === "string" && allowedCodes.has(code) ? code : "FAILED");
  }
}

export function logPreflightFailure(error: unknown): void {
  if (!(error instanceof PreflightFailure)) return;
  console.warn(JSON.stringify({
    event: "package4_registration_preflight_failed",
    step: error.step,
    code: error.code,
    correlationId: randomUUID(),
  }));
}
