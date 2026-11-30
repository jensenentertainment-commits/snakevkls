import { placementRequest, type PlacementAction } from "@/lib/inventory/placement";
import type { ProductRow } from "./types";

type ToastTone = "success" | "error";

type Args = {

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
    handleSave,
  };
}
