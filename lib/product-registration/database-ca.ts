import { X509Certificate } from "node:crypto";

let cached: { input: string; pem: string | null } | undefined;

export function registrationDatabaseCa(input: string | undefined): string | null {
  if (!input) return null;
  if (cached?.input === input) return cached.pem;
  const pem = input.replace(/\\r\\n|\\n|\r\n/g, "\n").trim();
  const certificate = /-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+\n-----END CERTIFICATE-----/g;
  const blocks = pem.match(certificate) ?? [];
  let result: string | null = null;
  if (blocks.length && !pem.replace(certificate, "").trim()) {
    try {
      if (blocks.every(block => new X509Certificate(block).ca)) result = blocks.join("\n") + "\n";
    } catch {
      // A malformed certificate keeps production registration closed.
    }
  }
  cached = { input, pem: result };
  return result;
}
