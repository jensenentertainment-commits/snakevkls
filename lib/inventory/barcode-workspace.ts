import type { ProductRow } from "../../app/components/products/types";

export type WorkspaceAssignment = {
  id: string;
  createdAt: string;
  confirmed: boolean;
  expired: boolean;
  confirmation: string;
  skipped: string[];
  items: {
    productId: string;
    name: string;
    code: string;
    state: "preview" | "reserved" | "error" | "writing" | "uncertain" | "conflict" | "synced";
  }[];
  history: { productId: string; state: string; at: string }[];
};

export type BarcodeWorkspace = {
  jobs: { id: string; createdAt: string; confirmed: boolean }[];
  job: WorkspaceAssignment | null;
  labels: ProductRow[];
};
