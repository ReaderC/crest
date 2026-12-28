import { useState } from "react";
import { createStore } from "../../lib/store";
import { openingAmount } from "./parse";

/** The amounts typed last, in currencies and in units (#277). */
const amounts = createStore<{ currency?: string; units?: string }>({}, { persist: "convert-amounts" });

/** A converter's amount field: it opens on what it read last, and on 100 once it was emptied (`openingAmount`). */
export function useAmount(kind: "currency" | "units") {
  const [input, show] = useState(() => openingAmount(amounts.get()?.[kind]));
  const setInput = (text: string) => {
    show(text);
    amounts.set((s) => ({ ...s, [kind]: text }));
  };
  return [input, setInput] as const;
}
