import { createContext } from "react";

/** True inside the settings search's hidden copy of the pages, which is only read for its rows: live figures there skip their polls. */
export const SearchIndexContext = createContext(false);

/**
 * False in that copy until something is typed, true on every page on screen. The copy comes with the field's focus, so what starts a
 * program or goes to the internet waits for the search itself.
 */
export const SearchedContext = createContext(true);
