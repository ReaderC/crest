# Plugins

Plugins work on Windows. On a Mac they are not available yet and the Plugins page is hidden.

A plugin is a small web page that Crest shows as a tool in the open notch, with its own icon in the tool bar. It is plain HTML, CSS and JavaScript in a folder, with a `crest-plugin.json` that says what it is and what it may do. Crest runs it isolated from everything else: it cannot read your files, keys, vault, clipboard, settings or other plugins, and it can reach the network only through Crest, only to the addresses it declares.

A working example is in [`examples/plugins/hello-crest`](../examples/plugins/hello-crest): a countdown kept in the plugin's storage and a line from GitHub's zen endpoint.

## Installing

**Settings → Plugins → Folder …** or **ZIP …** picks a plugin folder or a `.zip` of one (the files at the top of the archive, or in one folder at the top). Crest reads and checks every file first, then shows the plugin's name, version, author and description and exactly what it asks for:

- the addresses it may fetch from, or no network at all;
- whether it keeps its own data on this PC;
- whether it may show notices in the closed notch;
- whether it may show a short text in the closed notch and on the taskbar.

Nothing is installed until you press **Install**. Installing the same id again replaces the files and keeps the plugin's data; Crest says which version it replaces and marks with **New**, in orange, what this one asks for and the installed one does not. The plugin then appears in the tool bar, can be switched off there or in **Settings → Tools** like any tool, and **Remove with its data** in **Settings → Plugins** deletes its files and its storage.

Plugins live in the `plugins` folder of Crest's data folder (`%APPDATA%\io.github.andrealo20.crest\plugins\<id>`, or `data\plugins\<id>` next to a portable Crest.exe), and their storage in `plugin-data\<id>` beside it.

## The folder

```text
hello-crest/
  crest-plugin.json
  index.html
  app.js
  style.css
```

```json
{
  "id": "hello-crest",
  "name": "Hello Crest",
  "version": "1.0.0",
  "author": "Andrea Loroni",
  "description": "A countdown kept in the plugin's own storage and a line from GitHub's zen endpoint.",
  "icon": "rocket",
  "entry": "index.html",
  "size": { "w": 520, "h": 250 },
  "permissions": { "network": ["api.github.com"], "storage": true, "notices": true }
}
```

| Field | Rule |
| --- | --- |
| `id` | 3 to 32 characters: lowercase letters, digits and `-`, not starting or ending with `-`. The folder it is installed to and its tool id `plugin:<id>` |
| `name` | 1 to 40 characters, shown in the tool bar and the header |
| `version` | Three numbers, `1.2.3` |
| `author`, `description` | Optional, up to 60 and 200 characters |
| `icon` | Optional, one of the [icons](#icons) below (default `puzzle`). Crest draws it itself; no image is loaded from the plugin for the tool bar |
| `entry` | The page the tool opens, an `.html` file in the folder |
| `size` | The open notch's size for the tool, header and tool bar included: `w` 320 to 740, `h` 160 to 540; a `w` narrower than the tool bar opens as wide as the bar where the monitor holds it ([features.md](features.md)) |
| `permissions.network` | Up to 8 host names the plugin may fetch from, for example `api.github.com` |
| `permissions.storage` | `true` for a key-value storage of its own |
| `permissions.notices` | `true` to show notices in the closed notch |
| `permissions.part` | `true` to show [a short text](#a-text-in-the-closed-notch-and-on-the-taskbar) in the closed notch and on the taskbar. Newer than Crest 1.5.0, which refuses a plugin that has this field |

Text fields may not hold control characters or the characters that reverse text direction. Any other field, a wrong type or a value out of range refuses the plugin.

Files may be `html`, `js`, `mjs`, `css`, `json`, `svg`, `png`, `jpg`, `jpeg`, `gif`, `webp`, `ico`, `woff`, `woff2`, `ttf`, `otf`, `txt`, `md`, or have no extension (a `LICENSE`). Names use letters, digits, `.`, `_` and `-`, at most 8 folders deep. Names starting with a dot (`.git`) and the `__MACOSX` folder are left out. At most 200 files, 5 MB per file and 10 MB in all, 20 MB for the `.zip`.

## Writing the page

The page runs in a frame with an opaque origin and a strict content security policy:

- scripts, styles, images and fonts only from the plugin's own folder (relative paths work), plus `data:` and `blob:` images; audio and video only as `data:` or `blob:`, since sound and video files are not accepted in the folder; inline styles are allowed, inline scripts, `eval` and inline event handlers (`onclick="…"`) are not;
- no `fetch`, XHR, WebSocket, EventSource or beacon, no images from other hosts, no forms, frames, workers, pop-ups or navigation away;
- no cookies, `localStorage` or IndexedDB (an opaque origin has none): use the storage below;
- WebRTC and the clipboard are removed from the page.

The page is loaded fresh each time its tool opens and stops when the notch closes or another tool opens, so keep what must last in storage. A timer that should fire while the notch is closed is better as `crest-notify` from a script. What the closed notch and the taskbar show while the page is gone, the page gives ahead with [`crest.part`](#a-text-in-the-closed-notch-and-on-the-taskbar).

Crest adds a script to the top of every page that defines `window.crest`. Theme tokens make the page match Crest's look; a transparent background lets the notch show through.

## API (version 1)

Every call returns a promise. A refused call rejects with an `Error` whose message is a short code (`permission`, `bad-field`, `domain`, `timeout`, …).

```js
const hello = await crest.hello();
// { api: 1, plugin: { id, name, version }, permissions, theme, language }

const theme = await crest.theme();
// { design, accent, label, "label-2", "label-3", "label-4", "fill-1", "fill-2", "fill-3", separator, elevated, notch, link, green, orange, red, yellow,
//   primary, "on-primary", "primary-container", "on-primary-container", secondary, "secondary-container", "on-secondary-container",
//   tertiary, "tertiary-container", "on-tertiary-container", "surface-container", outline, font }
const stop = crest.on("theme", (theme) => { /* Crest's theme changed */ });

await crest.storage.set("count", 3);        // any JSON value
await crest.storage.get("count");           // 3, or null
await crest.storage.remove("count");
await crest.storage.keys();                 // ["…"]

const r = await crest.fetch("https://api.github.com/zen", { method: "GET", headers: { accept: "text/plain" } });
// { status, contentType, body }   body is text

await crest.notify("Countdown finished", "Optional text");
await crest.part([{ text: "Round 2", progress: 40, until: Date.now() + 25 * 60_000 }]);   // [] takes it away
await crest.resize(560, 300);               // returns the size it got
```

`design` is the style on screen, `"crest"` or `"material"`. Under Material the colours come from Material 3's scheme for the theme's accent; under the Crest style the role keys repeat what Crest's own panels paint in their place, so a page can use the same keys in both:

| Key | Material style | Crest style |
| --- | --- | --- |
| `accent`, `link` | primary | the theme's accent, whatever song plays, and its link colour |
| `notch`, `label`, `label-2` | surface (black on a dark theme with **Pure black** on), on-surface, on-surface-variant | the panel's background, its text and its quieter text |
| `label-3`, `separator` | outline, outline-variant | hints and inactive icons, lines |
| `label-4` | on-surface at 38 % | the text colour at 18 % (30 % on a light theme) |
| `fill-1`, `fill-2`, `fill-3` | on-surface at 6, 10 and 16 % (4, 7 and 12 % on a light theme) | the text colour at the same shares |
| `elevated` | surface-container-high, or surface-container-lowest on a light theme | what stands above the panel, such as a menu |
| `red` | error | errors |
| `green`, `orange`, `yellow` | Crest's own hues at Material's tone, the green drawn towards the accent | the theme's success and warning colours, Crest's yellow |
| `primary`, `on-primary` | the roles of the same names | `label`, and the black or white that reads on it |
| `secondary`, `tertiary` | the roles of the same names | `label-2`, `label` |
| `primary-container`, `secondary-container`, `tertiary-container` | the roles of the same names | `fill-3` |
| `on-primary-container`, `on-secondary-container`, `on-tertiary-container` | the roles of the same names | `label` |
| `surface-container`, `outline` | the roles of the same names | `fill-1`, `label-3` |

The fills are translucent, and so are the containers under the Crest style: they are made to lie on the panel.

Read the style from `design`: `accent` and `link` can be the same colour in both. Most dark themes have a pale accent (white on it is 1.7:1 under Material), so don't write on `accent` in a fixed white: fill with `primary` and write in `on-primary`, or take black or white, whichever reads better. A page that copies every key to a CSS variable, as the sample does, should not use these names for colours of its own.

Crest up to 1.5.0 sends neither `design` nor the keys from `primary` on, and its `accent` is `#0a84ff` under every theme. Its `theme` event still carries the colours of the theme being left: ask `theme()` again a second later.

`font` is the stack Crest draws with, so it names Crest's own faces (Inter, and Google Sans Flex under Material). A page cannot load them from Crest: it ships the face in its own folder or lets the stack fall back to the next one.

| Call | Needs | Limits |
| --- | --- | --- |
| `storage.*` | `storage: true` | Keys 1 to 128 characters; a value up to 32 KB as JSON; 256 keys and 256 KB in all |
| `fetch` | the URL's host in `network` | `https` on the default port, the host exactly as declared (no subdomains), no IP addresses, no user name in the URL; GET, POST, PUT, PATCH or DELETE; up to 16 headers (not `Cookie`, `Host`, `Origin`, `Referer`, `Proxy-*`, `Sec-*` and other connection headers); a body up to 64 KB; the answer up to 1 MB within 15 seconds; redirects are not followed; 4 requests at a time |
| `notify` | `notices: true` | A title up to 80 characters and a text up to 300; 3 a minute. It goes through the rules of **Settings → Notices** like any other notice, and needs live notices on |
| `part` | `part: true` | Up to 64 entries in order of `until`; each has a `text` up to 48 characters, a `progress` from 0 to 100, or both, and an `until` in milliseconds since 1970, still to come and at most 14 days ahead; 10 calls a minute, then `rate-limited` |
| `resize` | nothing | The panel's size, within the general limits (320 to 740 wide, 160 to 540 high); `size` is only where it starts |

### A text in the closed notch and on the taskbar

A page stops with its tool, so with `crest.part` it leaves Crest what to show until it runs again: the next tides, trains or rounds, each with the time it ends. Crest shows the first entry that is not over yet, moves to the next one by itself as that ends, and shows nothing after the last.

```js
// tides: a table of the plugin's own, [["Low 17:54", "2027-01-08T17:54:00Z"], ["High 23:58", "2027-01-08T23:58:00Z"], …]
const now = Date.now(), last = now + 14 * 24 * 60 * 60_000;
const entries = tides.map(([text, at]) => ({ text, until: Date.parse(at) })).filter((e) => e.until > now && e.until < last);
await crest.part(entries.slice(0, 64));
```

- Each call replaces all the plugin gave before, and an empty list takes it away. The entries stay through a restart of Crest; give new ones each time the page runs.
- One wrong entry refuses the whole call with `bad-field` and leaves the old entries in place. One that is over already or ends more than 14 days from now is wrong too, hence the `filter` above.
- The text is plain and on one line. The icon beside it and the name under the pointer are the ones in `crest-plugin.json`, and a click opens the plugin; the page can set none of the three.
- You choose where it shows: **Plugins** among the parts of the closed notch in **Settings → Display**, off at first, and the **Plugins** widget in **Settings → Taskbar → Widgets**. Both are there once a plugin with this permission is installed.
- At most four plugins show at a time, the first ones in the order of the tools. A plugin that is switched off shows nothing, and none does in presentation mode or in a notch on the left or right edge.

### The messages underneath

`window.crest` is a thin layer over `postMessage`; a page can also talk to Crest directly. A request is a plain object sent to `parent`:

```js
parent.postMessage({ crest: 1, id: 7, type: "storage.get", key: "count" }, "*");
```

`id` is a number or a string up to 64 characters; `type` is `hello`, `theme`, `storage.get`, `storage.set`, `storage.remove`, `storage.keys`, `fetch`, `notify`, `part` or `resize`, with the fields shown above (`key`, `value`, `url`, `method`, `headers`, `body`, `title`, `entries`, `w`, `h`). The answer comes back as a message `{ crest: 1, id, ok: true, result }` or `{ crest: 1, id, ok: false, error }`. Theme changes arrive as `{ crest: 1, event: "theme", data }`. A message with an unknown type or an unknown field is answered with an error; one without `crest: 1` or an id is ignored.

## Security model

- **Isolation.** The page runs in an `<iframe sandbox="allow-scripts">`, without `allow-same-origin`, so its origin is opaque: it cannot read Crest's window, storage or cookies. Tauri's command bridge belongs to Crest's own page; on Windows its script can also be added to a frame, but a plugin cannot use it, because its policy allows no connections and the command handler only receives messages from the top document. Crest answers a message only when it comes from that plugin's own frame, and only for the plugin that frame was opened for.
- **Its own files only.** The pages come from a protocol of their own (`crestplugin`) that serves a file only from the plugin's installed folder, only to Crest's own window, after checking every path name again. Each response carries a content security policy with `connect-src 'none'`, `default-src 'none'` and the plugin's folder as the only source of scripts, styles and images, plus `sandbox allow-scripts`, and Crest's own window lets frames load only from that protocol, so a page cannot navigate its frame elsewhere. DNS prefetching is off for plugin pages.
- **Network through Crest.** `fetch` runs in Crest's Rust side. The URL is checked against the declared hosts again there; the host name is resolved and every address must be public (no loopback, private network, link-local, carrier NAT or reserved range, including IPv4 inside IPv6), and the connection is pinned to those addresses so a name that changes its answer cannot reach your router or a local service. No proxy, cookies, credentials or redirects.
- **Install checks.** The manifest is parsed strictly. A folder with a symbolic link or junction anywhere is refused, and every file must still be inside the folder once resolved. In a `.zip`, names with `..`, a root, a drive, a backslash or a reserved Windows name are refused, links are refused, and sizes are counted on what is actually unpacked. Two names that differ only in case are refused. Files are written to a staging folder and moved into place only after you confirm.
- **No reach into Crest.** No API touches files, keys, the vault, the clipboard, other plugins or Crest's settings. Storage is a separate file per plugin, outside the folder its pages are served from.
- **What remains.** A plugin can still use what any web page has inside its own frame: it can use your CPU while its tool is open, show misleading text inside its own panel, and the declared hosts receive whatever it sends them. With `part: true` it can also show a misleading text of up to 48 characters in the closed notch and on the taskbar, for up to 14 days after its page last ran. Crest always draws the plugin's own icon beside it, names the plugin under the pointer and opens only that plugin on a click, and the text goes away when you switch the plugin off or remove it. Install plugins you trust, and check what Crest says they ask for before installing.

The Microsoft Store build supports plugins the same way. They are installed only from files you pick and run in the same sandbox as any web content; Crest downloads no code of its own accord and has no plugin store.

## crest-notify parts

Scripts can also add parts to the closed row without a plugin: `crest-notify part <id> "text" -i <icon> -p <0-100> -o <tool> -t <seconds>`, and `-o plugin:<id>` opens a plugin on click. Details: [notices.md](notices.md#custom-parts-in-the-closed-row).

## Icons

`puzzle`, `star`, `heart`, `bell`, `clock`, `timer`, `calendar`, `cloud`, `sun`, `moon`, `chart`, `code`, `terminal`, `music`, `book`, `quote`, `globe`, `rocket`, `lightning`, `check`, `warning`, `flag`, `fire`, `coffee`, `game`, `build`, `bug`, `branch`, `download`, `upload`, `cpu`, `battery`, `wifi`, `money`, `cart`, `mail`, `chat`, `user`, `home`, `leaf`, `waves`.

`waves` is newer than Crest 1.5.0, which refuses a plugin or a `crest-notify` part that names it.
