import type { FullInput } from "./full-registration.ts";
import type { ObservedRegistration, RegistrationRegister } from "./engine.ts";

export type ExternalProduct = { id: string; registrationId: string };
export type ExternalImage = { id: string; status: "pending" | "ready" | "failed"; attached: boolean; url?: string };
export type FileInfo = { id: string; name: string; alt: string; mime: string; digest: string; bytes: number };
export type UploadTarget = { url: string; resourceUrl: string; fields: { name: string; value: string }[] };
export interface FullProvider {
  register(): Promise<RegistrationRegister>;
  category(id: string): Promise<string | null>;
  findProduct(id: string, spec: FullInput): Promise<ExternalProduct | null>;
  createProduct(id: string, spec: FullInput): Promise<void>;
  findVariant(product: string, values: string[], spec: FullInput): Promise<ObservedRegistration | null>;
  writeVariant(product: string, values: string[], spec: FullInput, index: number, sku: string | null): Promise<void>;
  findImage(product: string, file: FileInfo): Promise<ExternalImage | null>;
  createImage(file: FileInfo, stagedResource: string): Promise<void>;
  attachImage(product: string, image: string): Promise<void>;
  verifyMembership?(product: string, variants: string[], images: string[]): Promise<void>;
}
export class RegistrationRejected extends Error {}

export async function reconcileStep<T>(options: {
  existing: boolean;
  lookup: () => Promise<T | null>;
  markSent: () => Promise<void>;
  issue: () => Promise<void>;
  acceptExisting?: boolean;
}) {
  const existing = await options.lookup();
  if (existing !== null) {
    if (!options.existing && !options.acceptExisting) throw new RegistrationRejected("Unexpected pre-existing object");
    return existing;
  }
  if (options.existing) return null;
  await options.markSent();
  await options.issue();
  return options.lookup();
}

export function mediaFilename(file: FileInfo) {
  const extension = file.mime === "image/jpeg" ? "jpg" : file.mime.split("/")[1];
  return "snake-" + file.id + "-" + file.digest + "." + extension;
}
