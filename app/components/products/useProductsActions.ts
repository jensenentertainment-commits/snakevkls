import { placementRequest, type PlacementAction } from "@/lib/inventory/placement";
import type { ProductRow } from "./types";

type ToastTone = "success" | "error";

type Args = {
  syncingShopify: boolean;
  setSyncingShopify: React.Dispatch<React.SetStateAction<boolean>>;
  setLastShopifySync: React.Dispatch<React.SetStateAction<string | null>>;

  editing: ProductRow | null;
  inventoryId:string;
  setEditing: React.Dispatch<React.SetStateAction<ProductRow | null>>;
  newLocation: string;
  setNewLocation: React.Dispatch<React.SetStateAction<string>>;
  newQuantity: string;
  setNewQuantity: React.Dispatch<React.SetStateAction<string>>;
  saveSaving: boolean;
  setSaveSaving: React.Dispatch<React.SetStateAction<boolean>>;


  loadData: () => Promise<void>;
  showToast: (message: string, tone?: ToastTone) => void;
  setRecentlyUpdated: React.Dispatch<React.SetStateAction<boolean>>;
};

export function useProductsActions({
  syncingShopify,
  setSyncingShopify,
  setLastShopifySync,

  editing,
  inventoryId,
  setEditing,
  newLocation,
  setNewLocation,
  newQuantity,
  setNewQuantity,
  saveSaving,
  setSaveSaving,


  loadData,
  showToast,
  setRecentlyUpdated,
}: Args) {
  async function handleShopifySync() {
    if (syncingShopify) return;

    setSyncingShopify(true);

    try {
      const res = await fetch("/api/shopify/sync-products", {
        method: "POST",
      });

      const result = await res.json();

      if (!res.ok) {
        throw new Error(result?.error || "Shopify sync feilet");
      }

      if (result.status === "completed") {
        setLastShopifySync(
          new Date().toLocaleTimeString("nb-NO", {
            hour: "2-digit",
            minute: "2-digit",
          })
        );

        showToast("Shopify sync fullført");
        await loadData();
      } else if (result.acquired === false) {
        showToast("En Shopify-sync kj\u00f8rer allerede");
      } else {
        showToast(
          `Shopify-sync lagret fremdrift etter ${result.processedCount ?? 0} produkter. Start igjen for \u00e5 fortsette.`
        );
        await loadData();
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Ukjent feil ved Shopify sync";

      showToast(message, "error");
    } finally {
      setSyncingShopify(false);
    }
  }

  async function handleSave(action: PlacementAction) {
    if (!editing || saveSaving) return;
    if (!newLocation) { showToast("Velg en konkret lokasjon", "error"); return; }

    setSaveSaving(true);

    const existing = editing.inventory.find(i=>i.id===inventoryId);

    try {
      const res = await fetch("/api/inventory/placement", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(placementRequest(editing.id, existing, newLocation, newQuantity, action)),
      });

      const result = await res.json();

      if (!res.ok) {
        throw new Error(result?.error || "Kunne ikke lagre plassering");
      }

      setEditing(null);
      setNewLocation("");
      setNewQuantity("0");

      showToast("Plassering lagret");

      await loadData();

      setRecentlyUpdated(true);
      setTimeout(() => setRecentlyUpdated(false), 1800);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Kunne ikke lagre plassering";

      showToast(message, "error");
    } finally {
      setSaveSaving(false);
    }
  }


  return {
    handleShopifySync,
    handleSave,
  };
}
