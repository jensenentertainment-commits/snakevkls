import { isPrintableBarcode } from "./code128.ts";

export function labelCodeChoice(input: {
  codes: readonly string[];
  shared: boolean;
  sharedCodes?: readonly string[];
  preferred?: string | null;
  scanned?: string;
  explicit?: string;
}) {
  // Older responses report only whether the variant has a conflict.
  const blocked = new Set(input.sharedCodes ?? (input.shared ? input.codes : []));
  const printable = input.codes.filter(code => !blocked.has(code) && isPrintableBarcode(code));
  const requiresChoice = input.shared || input.codes.length > 1;
  let code = "";
  if (input.explicit !== undefined) {
    if (printable.includes(input.explicit)) code = input.explicit;
  } else if (!requiresChoice) {
    const fallback = input.scanned || input.preferred || printable[0];
    if (fallback && printable.includes(fallback)) code = fallback;
  }
  return { code, printable, requiresChoice, blocked };
}
