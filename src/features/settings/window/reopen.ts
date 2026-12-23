import { followStores, type Shared, type Transport } from "../../../lib/bridge";
import { OPEN_EVENT } from "../../../lib/bridgeRules";
import { stopNotices } from "../../../lib/sound";
import { nav, settingsQuery } from "../../../notch/nav";
import { downloadFailed, engine } from "../../files/store";
import { requestFailed, soundFileError } from "../../notices/store";
import { install } from "../../plugins/store";
import { forgetSchema } from "../../pomelo/store";
import { forgetSetup } from "../../setup/SetupView";
import { fps } from "../../system/gaming";
import { forgetLinkedPage, savedPage } from "../SettingsView";
import { sharedStores } from "./shared";

/** What the pages keep in this window's memory only, and what a new window starts with. */
const own: Shared[] = [nav, settingsQuery, savedPage, install, soundFileError, requestFailed, downloadFailed, engine, fps];
const fresh = own.map((store) => store.get());

function startOver() {
  own.forEach((store, i) => {
    // A plugin still installing goes on, and the page shows it again.
    if (store !== install || install.get().phase !== "busy") store.set(fresh[i]);
  });
  // Pomelo's values can change in its own window meanwhile: read again when its scope opens, as in a new window.
  forgetSchema();
  forgetSetup();
  forgetLinkedPage();
  // A notice's test sound ends with the window.
  stopNotices();
}

/**
 * Settings window side: takes the notch's values, and makes a window that opens again a new one. A close hides the window and Rust
 * destroys it only after a while (settings_window.rs), so its page outlives the close: once per close `close` runs and the page
 * starts over, and once when the window shows again after one the page follows the notch again and `reopen` runs. The first open
 * runs neither: the page loads into it.
 */
export function followNotch(t: Transport, on: { close(): void; reopen(): void }) {
  let unfollow = followStores(t, sharedStores);
  let closed = false;
  t.listen(OPEN_EVENT, (open) => {
    if (open === false && !closed) {
      closed = true;
      on.close();
      startOver();
    } else if (open === true && closed) {
      closed = false;
      // The notch stopped sharing at the close and starts again on a hello.
      unfollow();
      unfollow = followStores(t, sharedStores);
      on.reopen();
    }
  });
}
