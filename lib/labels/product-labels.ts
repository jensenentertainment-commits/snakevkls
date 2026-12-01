import { splitLabelSheets } from "./a4.ts";

export function productLabelSheets<T extends { copies: number }>(items: T[], capacity: number) {
  const copies = items.flatMap(item =>
    Number.isInteger(item.copies) && item.copies >= 1 && item.copies <= 99
      ? Array<T>(item.copies).fill(item)
      : []
  );
  return splitLabelSheets(copies, capacity);
}
