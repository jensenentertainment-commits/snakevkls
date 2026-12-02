import type { AssignmentStore } from "./barcode-assignment.ts";

type Query = (statement: string, parameters: readonly unknown[]) => Promise<{ value?: unknown }>;
type Claimed = Awaited<ReturnType<AssignmentStore["claim"]>>;

/** Owner-only test database transport. The private RPCs enforce the database guard. */
export function barcodeAssignmentStore(query: Query): AssignmentStore {
  return {
    async confirm(operation, actor, items) {
      await query("select private.confirm_barcode_assignment_v1($1::uuid,$2::uuid,$3::jsonb)", [
        operation, actor, JSON.stringify(items),
      ]);
    },
    async claim(operation, productId) {
      const row = await query("select private.claim_barcode_assignment_v1($1::uuid,$2::uuid) as value", [operation, productId]);
      return (row.value ?? null) as Claimed;
    },
    async record(lease, state, observed) {
      await query("select private.record_barcode_assignment_v1($1::uuid,$2::text,$3::text[])", [
        lease, state, observed ?? null,
      ]);
    },
  };
}
