<p align="center">
  <img src="assets/logo/crest-icon.svg" alt="Crest logo" width="112" height="112" />
</p>

<h1 align="center">Crest</h1>

<p align="center">
  <b>A Dynamic Island for the top of your screen on Windows and macOS, and a taskbar of its own on Windows.</b>
</p>

<p align="center">
  <a href="https://apps.microsoft.com/detail/9N2KXJ2924KS?referrer=appbadge&mode=full"><img src="docs/media/store/get-it-from-microsoft-dark.svg" width="161" height="44" alt="Get it from Microsoft"></a>
  <a href="https://github.com/andrealo20/crest/releases/latest"><img src="docs/media/badges/platforms-store.svg" width="161" height="44" alt="Platforms: Windows, Windows on Arm, macOS"></a>
</p>

<p align="center">
  <a href="https://github.com/andrealo20/crest/releases/latest"><img src="https://img.shields.io/github/v/release/andrealo20/crest?style=flat&label=release&color=7B61FF&logo=github&logoColor=white" alt="Latest release" /></a>
  <a href="https://github.com/andrealo20/crest/releases"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fcrestisland.app%2Fapi%2Fdownloads&query=%24.total&cacheSeconds=3600&style=flat&label=downloads&color=2EA44F&logo=github&logoColor=white" alt="Total downloads" /></a>
  <a href="https://github.com/andrealo20/crest/stargazers"><img src="https://img.shields.io/github/stars/andrealo20/crest?style=flat&color=FFD700&logo=github&logoColor=white" alt="GitHub stars" /></a>
  <a href="src/i18n"><img src="https://img.shields.io/badge/languages-EN%20%C2%B7%20zh--CN%20%C2%B7%20zh--TW%20%C2%B7%20ES%20%C2%B7%20HI%20%C2%B7%20AR%20%C2%B7%20FR%20%C2%B7%20PT%20%C2%B7%20RU%20%C2%B7%20JA%20%C2%B7%20DE%20%C2%B7%20IT%20%C2%B7%20UK-D9480F?style=flat&logo=googletranslate&logoColor=white" alt="Languages: English, Simplified Chinese, Traditional Chinese, Spanish, Hindi, Arabic, French, Portuguese, Russian, Japanese, German, Italian, Ukrainian" /></a>
  <a href="https://github.com/sponsors/andrealo20"><img src="https://img.shields.io/badge/sponsor-GitHub%20Sponsors-E0559E?style=flat&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub" /></a>
</p>

<p align="center">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/README-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-0078D4?style=flat" alt="简体中文 README" /></a>
    <a href="README.zh-TW.md"><img src="https://img.shields.io/badge/README-%E7%B9%81%E9%AB%94%E4%B8%AD%E6%96%87-4CA0E0?style=flat" alt="繁體中文 README" /></a>
</p>

<p align="center">
  <a href="https://crestisland.app/"><b>Website</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/andrealo20/crest/releases/latest"><b>Download</b></a>
  &nbsp;·&nbsp;
  <a href="#features"><b>Features</b></a>
  &nbsp;·&nbsp;
  <a href="#your-data-stays-on-your-pc"><b>Privacy</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/andrealo20/crest/issues/new/choose"><b>Suggest an idea</b></a>
</p>

<p align="center">
  <a href="https://crestisland.app/"><img src="https://img.shields.io/badge/try%20it-in%20your%20browser-FFC75F?style=for-the-badge&labelColor=0F1015" alt="Try Crest in your browser" /></a>
</p>

https://github.com/user-attachments/assets/173a5d5a-a930-4bba-ab91-0a4b0269fbba

## What it is

A notch at the edge of your Windows or Mac screen that opens on hover, click or **Ctrl + Alt + Space** and holds the tools you reach for all day: about thirty of them, each one on or off as you like. On Windows, Crest can also take the place of the taskbar, with the same tools as widgets beside your apps. Free and open source, no account, nothing to pay.

The video above shows the notch, the taskbar and Pomelo in a minute, and [the demo on the project page](https://crestisland.app/) lets you try every tool in your browser before you install anything.

<p align="center"><img src="docs/media/features/desktop.png" alt="Crest on a Windows desktop: the notch open on Hardware, with CPU, GPU, RAM, the drive, network, power, battery, ping and the busiest processes, in the Material style with Liquid Glass, and Crest's taskbar along the bottom with its widgets, Start and the apps in the middle, the tray and the clock" width="960" /></p>

Closed, Crest is a single row: the song, a running timer, your AI limits, CPU, RAM and GPU, the network, the battery, the clock, the weather, the next meeting. When something happens it turns into a card for a few seconds, then goes back. On Windows the taskbar can stand in for the Windows one: Start and your apps in the middle, live previews of their windows, and the same readings and tools as widgets around them (not in the Microsoft Store version for now).

<p align="center">
  <img src="docs/media/features/notice-code.png" alt="A notice from a bank app in the closed notch with a one-time code and a Copy code button" width="560" /><br />
  <img src="docs/media/features/notice-break.png" alt="A break reminder in the closed notch: look 20 feet away for 20 seconds, with Skip and Snooze buttons" width="560" /><br />
  <img src="docs/media/features/downloads.png" alt="Three downloads in progress in the closed notch, 1.2 GB at 18.6 MB/s" width="318" />
  <img src="docs/media/features/caps-lock.png" alt="Caps Lock on, shown for a moment in the closed notch" width="236" />
</p>

## What's new in 1.5.1

- **Faster**: the notch and the taskbar start with almost a third less code, and settings, panels and the Wi-Fi page fill at once.
- **Tools**: several notes, calendar events of your own, an encrypted Vault backup with imports from Bitwarden, Aegis and CSV, your own lyrics, other cities in Weather, and sleep, restart or shut down after a delay or at a time.
- **In the closed notch**: who is speaking on Discord, the battery's time left, and a short text from a plugin.
- **On the taskbar** (Windows): an icon of your own for any app, the music on the mouse's buttons, minimized windows in the previews, and room at the screen's edges around maximized windows.

The [1.5.1 release](https://github.com/andrealo20/crest/releases/tag/v1.5.1) has the downloads and the full notes, with the fixes and the issue behind each change.

## What's new in 1.5.0

- **Music in the closed notch**: only the cover and the lyrics while a song plays, a choice of what hides when it is paused, and the original line under a translated one.
- **In full screen** the notch can wait for a hold or a click before it opens, and with more monitors each screen can follow its own window rules.
- **Translate** with DeepL and your own API key, and Crest in **Ukrainian**.
- Screen **recordings** play everywhere with their length, and the taskbar's window previews no longer turn NVIDIA's Instant Replay off.

The [1.5.0 release](https://github.com/andrealo20/crest/releases/tag/v1.5.0) has the downloads and the full notes, with the fixes and the issue behind each change.

## What's new in 1.4.0

<p align="center"><img src="docs/media/features/crest-1.4.gif" alt="Crest 1.4: a File Explorer window slides under the taskbar's Liquid Glass +, the Pomelo wheel opens over a photo dragged in File Explorer and the photo is dropped on WEBP, and the Files tool in the notch converts four photos to WebP" width="760" /></p>

- **Search or open** on the taskbar finds apps, settings, widgets, files and quick answers, and with Ask it does what a sentence says ("set the volume to 30").
- **Pomelo comes to Crest**: the **Files** tool converts and edits images, PDFs, audio and video, and the **Pomelo wheel** works on files dragged in File Explorer. Both run on Pomelo's engine, a separate program Crest downloads only when you ask. Windows only.
- **Translate**, a new tool, on the PC with the lyrics' offline models.
- **Stocks and your Portfolio** in the crypto widget, the battery, Wi-Fi and volume drawn as on an iPhone and a Mac, **Keep room for the bar** on every shape, and auto-hide only on the screen you're working on.
- **Behind other windows** keeps the notch under every window, and Overview gets **Hibernate**.

The [1.4.0 release](https://github.com/andrealo20/crest/releases/tag/v1.4.0) has the downloads and the full notes, with the fixes and the issue behind each change.

## What's new in 1.3.3

- **Text and QR codes from copied images** in the Clipboard: Copy text, and a link opens in the browser. All of it on this PC.
- **One amount in several currencies** in the Converter, up to eight at once.
- **Arrow keys between tools** while the notch is open, Alt + arrows inside a text field (Cmd + Option on a Mac).
- **Opens on**: the notch opens on the live activity, the tool open last or one tool every time. The Launcher gets an icon size and a switch for the names.
- **On the taskbar**, emptying the Recycle Bin asks once in Crest's own panel, Search goes beside Start, Input language shows for Chinese, Japanese and Korean too, and Windows' own status icons stay out of the tray.

The [1.3.3 release](https://github.com/andrealo20/crest/releases/tag/v1.3.3) has the downloads and the full notes, with the fixes and the issue behind each change.

## What's new in 1.3.2

<p align="center">
  <img src="docs/media/features/taskbar-1.3.2.png" alt="Crest's taskbar in 1.3.2: on the left a song with its cover and controls, Screen Time at 3 h 05 min and the CPU and GPU temperatures with their line; in the middle Start, File Explorer, a folder showing the icons of its four apps, Terminal, Notepad and Calculator; on the right the time in Tokyo, a battery ring at 72, the ^ of the notification area, Wi-Fi, volume and battery, the clock and the Crest button" width="960" /><br />
  <img src="docs/media/features/folder-1.3.2.png" alt="The Creative folder open in a panel over the bar, with Photos, Paint, Music and Video, above its button among the pinned apps" width="340" />
  <img src="docs/media/features/widgets-more-1.3.2.png" alt="A crowded bar with a button with four squares at its left end, open on a panel with the widgets that did not fit: an exchange rate, the batteries of three Bluetooth devices, the song with its controls and the battery ring" width="439" /><br />
  <img src="docs/media/features/screen-time.png" alt="Screen Time for today: a day timeline from midnight to midnight with sunrise, sunset and two events, 4 h 58 min in all with a bar per hour, and the time in each of three apps" width="437" />
  <img src="docs/media/features/wallpapers.png" alt="Wallpapers on its Collection page: a grid of photos from Unsplash, with Picture fit and Change automatically below" width="340" />
</p>

- **Folders on the taskbar**: hold a pinned app over another for a moment and both go into a folder, which opens in a panel over the bar. Open apps from a folder still show on the bar. Like everything on the taskbar, on Windows only.
- **New widgets and faces** for the bar: top apps by CPU or memory, battery rings and cells, a network graph, Now Playing with cover and controls, the microphone, a stopwatch, the next to-do, the latest note, day, month and year progress, the date, world time, flip and segment clocks, weather details, the next days, sunrise and sunset, currencies, crypto, Screen Time, the day timeline, unread notifications, device batteries, temperatures with a 10-minute line, Keep awake and a wallpaper switcher.
- **Windows buttons** for light or dark theme, the on-screen keyboard, the notification center, Do not disturb, recent files, a search box, desktop icons, Eject and the mobile hotspot.
- **A Widget size slider**, and a button that opens the widgets the bar has no room for, while the clock always stays. Pinned tools such as Portfolio, Calc, Clipboard, Ask, the Launcher and the Recorder open in a panel over the bar.
- **Screen Time**, off until you turn it on: the time you spend in each app, kept only on this PC for 30 days, with a Day timeline of your focus rounds, events, sunrise and sunset.
- **Wallpapers** from Crest's collection or a folder of your own, for each screen, changed on a timer if you like. The collection's pictures are downloaded the first time you use them.
- **In the notch**, the battery of your Bluetooth devices when it is closed, a Timer that goes up to 24 hours with your last three durations and a stopwatch with laps, and your local IP in Hardware, with the public one only when you ask.

The [1.3.2 release](https://github.com/andrealo20/crest/releases/tag/v1.3.2) has the downloads and the full notes, with the issue behind each change.

## What's new in 1.3.0

- **A taskbar of its own**: Settings → Taskbar puts Crest's bar in place of the Windows taskbar, in four shapes (Docked, Floating, Capsule and Tiles), with your pinned apps and open windows, the Notification area and a quick panel for Wi-Fi, Bluetooth and the volume. On Windows, off by default, not in the Microsoft Store version for now.
- **Live previews** of an app's windows above its button, and a Crest menu with Task Manager, Add widget and Auto-hide.
- **Widgets from your tools** on the bar: Weather, Clock, Hardware and Timer, each in the version you pick, and buttons for the other tools. Drag them along the bar to move them.
- **Liquid Glass +** for the bar, a strong lens along its edge over a live copy of the screen, so the windows moving under it bend through. On Windows 11 24H2 and later on x64, not in the Microsoft Store version for now.
- **A Material style** for every Crest window: Material 3 colours from your theme, Google Sans Flex and Material Symbols, with contour lines moving behind the settings. On Windows and Mac.
- **Settings in a window of their own**, and focus mode is back: three quick clicks put the notch aside, behind a switch that is off by default.
- **AI quota rings** show the 5-hour session inside the weekly limit, and volume, brightness and the other indicators can show over full-screen apps too.

The [1.3.0 release](https://github.com/andrealo20/crest/releases/tag/v1.3.0) has the downloads and the full notes, with the issue behind each change.

## Features

Every tool below lives in the same notch, and on Windows the taskbar can carry them too, as widgets and buttons. Pick yours in **Settings → Tools** and drag them into the order you like; the rest stays out of the way. The full guide, with the setup steps of each integration, is in [docs/features.md](docs/features.md).

<p align="center"><img src="docs/media/features/tools.png" alt="Settings, Tools, in the Material style: every tool with its switch: Overview, Now Playing, Timer, To-Dos, Note, Clipboard, Shelf, Ask, Converter, Portfolio, AI Usage, Weather, Hardware, Discord, Vault, Water, Code scratchpad, Terminal, Launcher, GitHub, LeetCode, Calendar, Notices, Capture, Recorder, Camera, Habits, Colour, Clocks, Prompter, Agents and Calc" width="720" /></p>

### The closed notch

- **Three looks**: a notch that hugs the edge, a capsule you drag to any height, or a thin line with the song's progress. On the top, bottom, left or right edge, in the size you choose.
- **The row** shows the parts you pick, in your order, rotating when they don't fit: cover, timer, title or the current lyric line, AI quota rings, CPU, RAM, GPU, network, power, battery, temperature, clock, GitHub, LeetCode, weather, the next event, downloads, and parts your own scripts set.
- **Notices** take the row for a moment: a finished timer, a due to-do, a meeting about to start, a download or screenshot just saved, a quota alert, the charger, Bluetooth, the internet, Caps Lock, volume and brightness.
- **Privacy dots** turn green while the microphone or camera is in use and red while the screen is recorded (on Windows only by its own capture tools and Store apps, since Windows keeps no record for desktop recorders).
- **A pet** in a nest beside the notch, if you want one: it dances to the music and runs faster the busier the CPU is.

### The taskbar

- **In place of the Windows taskbar** (Settings → Taskbar, off by default, Windows only): Windows' Start, your pinned apps and open windows, the Notification area and the Crest menu with Task Manager, on every monitor. Turn it off, or quit Crest, and the Windows taskbar comes back.
- **Four shapes**: Docked along the whole edge, Floating, a Capsule as wide as its buttons, or Tiles. Height, icon size, background and transparency are yours.
- **Live previews** of an app's windows when the pointer rests on it, as in Windows 11.
- **Folders**: hold a pinned app over another for half a second and the two make a folder, which opens in a panel over the bar. Drag apps in and out, rename it, or ungroup it.
- **Widgets**: Weather, Clock, Hardware and Timer in the version you pick, and the bar's own, from top apps, batteries, temperatures and disk space to world time, currencies, crypto, Screen Time and unread notifications. Buttons for the other tools, most of which open in a panel over the bar, buttons for Windows' own, and Status, with a quick panel for Wi-Fi, Bluetooth, volume and brightness. Drag them along the bar to move them.
- **Widget size** from 75 to 125%, and when the bar runs out of room, a button with four squares opens the widgets that did not fit. The clock always stays on the bar.
- **Liquid Glass +**: a strong lens along the bar's edge over a live copy of the screen, on Windows 11 24H2 and later on x64.

### Music

- **Now Playing** controls any player with a Windows media session, with cover, progress and a live equalizer.
- **Synced lyrics** from LRCLIB, Kugou and NetEase, word by word where the source times words, also in the closed notch.
- **Translation and romanisation**: the source's translation, or one made on your PC with the offline models Firefox uses, into the language you pick. Japanese, Chinese and Korean in Latin letters.
- **Discord**: your voice call with who is talking, and buttons to mute, deafen and hang up.

### Time and focus

- **Timer** with focus and break presets, six alarm sounds, a background sound for focus and a dozen looks, from pixel digits to a flip clock.
- **Clocks** for up to 12 cities, with a slider that moves the time a day either way, and sunrise, sunset, golden hour and the moon.
- **Break reminders**: every 20 minutes for the eyes and every hour for a real break, counted from the time you actually spend at the computer. They wait during presentations, full-screen apps and Do Not Disturb.
- **Screen Time**, off until you turn it on: which apps you use and for how long, hour by hour, kept 30 days on your PC only and never from window titles, with a **Day timeline** of the day's events, focus rounds and daylight.
- **Habits** with five weeks of dots and a streak that forgives the odd missed day.
- **Calendar** from ICS links (Google, Outlook, iCloud) or CalDAV, with a notice before each event and a join button for online meetings.
- **Water** against a daily goal, with reminders between the hours you set.

### Writing and files

- **To-dos** with projects, due times and reminders. Type "call Marco tomorrow 9am" and the task gets the time (in English and Italian).
- **Notes** saved as you type, and a **Scratchpad** with syntax colouring for code.
- **Clipboard** history of text, links, images and files, never written to disk. Small chips decode a JWT, a Unix time, Base64, JSON or a link full of tracking.
- **Shelf** to park files by dropping them on the notch, and **Send to phone**: scan a QR code and the phone downloads them from your PC over your own network.
- **Prompter**: a teleprompter that scrolls your script at the speed you set, with a mirror mode.

### Everyday tools

- **Overview**: time, weather, the song playing, focus, keep awake, volume, brightness, and quick switches for Wi-Fi, Bluetooth, the dark theme and the microphone, each with a switch to hide it.
- **Calc**: a notebook calculator that reads units, dates, percentages, currencies and variables.
- **Converter** for units, and about 160 currencies at central bank reference rates.
- **Colour**: pick a colour anywhere on the screen, copy it as HEX, RGB, HSL or OKLCH, check its contrast and see its harmonies.
- **Weather** now, hour by hour and for the week, from Open-Meteo, for your place and the cities you add.
- **Portfolio**: your brokers in one currency, read only.

### For developers

- **Terminal**: PowerShell or Command Prompt inside the notch.
- **Hardware**: CPU, GPU, RAM, network, power, temperatures, the busiest processes and FPS in games, plus the ports your PC listens on and the program behind each one.
- **AI usage**: your limits for Claude, ChatGPT, Antigravity, Cursor and more, with a line that says where each one is heading and an optional notice when it resets.
- **Ask**: a chat with the AI provider you choose, with your own key, or with a model on your PC through LM Studio or Ollama.
- **Agents**: the Claude Code sessions running on your PC, what each one waits for, and the command to resume it.
- **GitHub** and **LeetCode** activity calendars and streaks (reads github.com and leetcode.com only), and a **Launcher** for your pinned apps.
- **crest-notify** lets scripts and builds send notices, ask a question with buttons, or put their own part in the closed row.

### Capture

- **Screenshots** of every screen, one screen or a region, and **recordings** with system audio and the microphone.
- **Recorder** for sound only, from the microphone, the system audio or both.
- **Camera** as a mirror before a call, and **Find on screen**, which reads the text on every screen and searches it.

### Notices and privacy

- **Windows notifications** in the notch, with a history page, and a **Copy code** button when one holds a one-time code. Windows' own banners can be turned off, so each notification shows once.
- **Vault** for passwords and 2FA codes, behind a PIN or Windows Hello, never in the clipboard history.
- **Presentation mode** hides the clipboard, balances, the vault and your captures while you share the screen, and **Hide Crest from screen sharing** keeps every Crest window out of Teams, Zoom, Discord and OBS.

### Make it yours

<p align="center"><img src="docs/media/features/settings-material.png" alt="The settings window in the Material style on Themes: the Crest and Material styles, contour lines behind the page, the fifteen themes, the font and coloured icons" width="760" /></p>

- **Themes**: fifteen built in, an editor, sixteen fonts, coloured icons, a day and night switch that can follow the sun, and Liquid Glass on Windows.
- **Wallpapers**, off until you turn it on: 24 pictures (18 from Unsplash, each credited) or your own folder, per screen, changing on their own every 15 minutes, hour or day.
- **Window rules** for full-screen apps and games, any **monitor** or all of them, and every panel resized to taste.
- **13 languages**: English, Simplified Chinese, Traditional Chinese, Spanish, Hindi, Arabic right to left, French, Portuguese, Russian, Japanese, German, Italian and Ukrainian.
- **Plugins**: your own tools in HTML, CSS and JavaScript, sandboxed ([docs/plugins.md](docs/plugins.md)).

What changed in each version is in the [release notes](docs/releases).

## Install

- **Microsoft Store:** [Crest Island](https://apps.microsoft.com/detail/9N2KXJ2924KS), signed by Microsoft and kept up to date by the Store. The Store version has the taskbar from 1.4.4, without the Windows keys on the bar, and does not have Liquid Glass + for now.
- **Installer:** download `Crest_x.y.z_x64-setup.exe` (or `Crest_x.y.z_arm64-setup.exe` on a Windows on ARM PC) from the [latest release](https://github.com/andrealo20/crest/releases/latest) and run it. It installs for your user only. The installer is not code-signed yet, so SmartScreen may warn on first launch: click **More info → Run anyway**.
- **Portable:** unzip `Crest-x.y.z-Portable-x64.zip` (or `-Portable-arm64.zip`) anywhere you can write to and run `Crest.exe`. Nothing is installed.
- **Mac (preview):** download `Crest_x.y.z_aarch64.dmg` for Apple silicon or `Crest_x.y.z_x64.dmg` for Intel and drag Crest to Applications. The app is not notarized yet, so macOS refuses it on first launch: open **System Settings → Privacy & Security → Open Anyway**. Up to 1.2.1 the app is not signed at all and macOS calls it damaged instead: run `xattr -dr com.apple.quarantine /Applications/Crest.app` once in Terminal. Shelf, Hardware, Discord, Vault, Terminal, Launcher, Notices, Capture, Recorder, Camera, Plugins and the taskbar are Windows-only for now and don't show on a Mac, nor do the Focus, Keep awake and volume tiles in Overview, FPS, the recording dots and the monitor modes Follow the cursor and All monitors. Find on screen has no shortcut there.
- **Linux (experimental):** there is no download yet; build it from source as [CONTRIBUTING.md](CONTRIBUTING.md#linux) explains. The port is maintained by the community and has been tried on GNOME on Wayland (through XWayland). It does not look for updates, and the Windows-only tools listed above for the Mac are missing there too.

Every release has a `SHA256SUMS` file with the SHA-256 of each download, to check with `sha256sum -c SHA256SUMS --ignore-missing` or `Get-FileHash`.

Windows 11 or Windows 10, 64-bit (x64 or ARM64), or macOS 12 or later on Apple silicon or Intel (preview).

## Your data stays on your PC

No account, no tracking. Settings and data stay on your machine, keys live in the Windows Credential Manager (the Keychain on a Mac), and Crest goes online by itself only for the weather in Overview (which has its own switch), the update check every 4 hours, the AI usage rings of the services you are signed in to and an anonymous daily count for [crestisland.app/stats](https://crestisland.app/stats/) (once a day the version, Windows or macOS and where Crest came from, with no ID; **Count this install** in Settings or the first-run setup turns it off); everything else waits until you set it up. What goes over the network, and when: [PRIVACY.md](PRIVACY.md).

## Support the project

Crest is free, with no ads and no paid tier. If it is useful to you, [sponsor it on GitHub Sponsors](https://github.com/sponsors/andrealo20), star the repository or [suggest an idea](https://github.com/andrealo20/crest/issues/new/choose).

Building from source and contributing: [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and licences

Crest is a modified version of [L4-Notchbar](https://github.com/Linux5Real/L4-Windows-NotchBar) by Linux5Real, forked from version 1.6.0 on 31 October 2026. The commit history lists every change since then.

- The Antigravity quota reader comes from an upstream pull request by [Fraustiz](https://github.com/Linux5Real/L4-Windows-NotchBar/pull/11).
- The LRCLIB lookup (exact match, search fallback by length, cleanup of video titles) follows an upstream pull request by mhmmdazizy ([L4-Notchbar PR #13](https://github.com/Linux5Real/L4-Windows-NotchBar/pull/13)).
- The layout of the collapsed row, the carousel timing, the capsule placement rules, the per-app audio capture, the way live notices learn of new Windows notifications from the event log, the screen-edge frame, the side column, the portable packaging, the window and app rules, the shortcut text and the panel sizes and scale are translated from [BrimDeck](https://github.com/MoFeng2223/BrimDeck) (Apache-2.0, license text in [licenses/BrimDeck-LICENSE](licenses/BrimDeck-LICENSE)).
- The panel themes, their readability correction and the day and night switch are translated from BrimDeck too ([docs/themes.md](docs/themes.md)). The One Dark Pro, GitHub, Dracula, Night Owl, Catppuccin, Nord, Rosé Pine, Gruvbox, Solarized and Everforest themes use the colours of those palettes under the MIT License ([licenses/theme-palettes-MIT.txt](licenses/theme-palettes-MIT.txt)).
- Hiding the Windows volume and brightness indicator follows [Bloom](https://github.com/SehajveerSingh2005/bloom) (GPL-3.0, license text in [licenses/Bloom-LICENSE](licenses/Bloom-LICENSE)).
- The glass's refraction and rim light are adapted from WinIsland (GPL-3.0, license text in [licenses/WinIsland-LICENSE](licenses/WinIsland-LICENSE)).
- The taskbar's Liquid Glass +, also drawn on the notch's tool bar, is adapted from [LiquidGlassWindows](https://github.com/pxlkeshi/LiquidGlassWindows) by pxlkeshi: the lens, the colour split, the colour and the rim light of its glass (MIT, [licenses/LiquidGlassWindows-MIT.txt](licenses/LiquidGlassWindows-MIT.txt)).
- The taskbar's rules for which windows get a button, minimizing, the window in front, and flashing and ghost windows are adapted from [ManagedShell](https://github.com/cairoshell/ManagedShell) (Apache-2.0, license text in [licenses/ManagedShell-LICENSE](licenses/ManagedShell-LICENSE)). So is the tray: the window that receives what apps send to Windows' tray ahead of Explorer and passes every message on, the format of those messages, the icon list and the messages a click sends, and the appbar calls' shared memory. So are the badges: the `TaskbandHWND` property, the taskbar list's messages, the progress and overlay payloads and the `TaskbarButtonCreated` broadcast.
- The notch proportions were derived from [NotchDrop](https://github.com/Lakr233/NotchDrop) (MIT).
- The terminal uses [xterm.js](https://github.com/xtermjs/xterm.js) (MIT, [licenses/xterm-MIT.txt](licenses/xterm-MIT.txt)).
- Pinyin for Chinese lyrics comes from [rust-pinyin](https://github.com/mozillazg/rust-pinyin) (MIT, [licenses/pinyin-MIT.txt](licenses/pinyin-MIT.txt)). Kanji readings use [JMdict](https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project) by the Electronic Dictionary Research and Development Group (CC BY-SA 4.0) in the [jmdict-simplified](https://github.com/scriptin/jmdict-simplified) format, downloaded on demand and not shipped with Crest.
- The text is set in [Inter](https://github.com/rsms/inter) (SIL Open Font License 1.1, [licenses/Inter-OFL.txt](licenses/Inter-OFL.txt)), bundled through Fontsource.
- The icons are [Phosphor](https://github.com/phosphor-icons/react) (MIT, [licenses/Phosphor-MIT.txt](licenses/Phosphor-MIT.txt)).
- The Material style follows [Stellaria](https://github.com/SMIDR76/stellaria-windows) (GPL-3.0, license text in [licenses/Stellaria-LICENSE](licenses/Stellaria-LICENSE)), itself a port of [Caelestia](https://github.com/caelestia-dots/shell) by the caelestia-dots contributors (GPL-3.0); the contour background and the navigation mark of the settings window and the load shapes of the Hardware tool are adapted from Stellaria's code. The contour shader's hash starts with David Hoskins's integer hash, whose own page could not be read; its license is taken from the MIT notice of his [Hash without Sine](https://www.shadertoy.com/view/4djSRW) (license text in [licenses/HashWithoutSine-MIT.txt](licenses/HashWithoutSine-MIT.txt)).
- Its colours are computed with [material-color-utilities](https://github.com/material-foundation/material-color-utilities) by Google (Apache-2.0, [licenses/material-color-utilities-Apache-2.0.txt](licenses/material-color-utilities-Apache-2.0.txt)).
- Its text is set in [Google Sans Flex](https://github.com/googlefonts/googlesans-flex) (SIL Open Font License 1.1, [licenses/GoogleSansFlex-OFL.txt](licenses/GoogleSansFlex-OFL.txt)), an instance of the Fontsource files, rounded at 25, latin and latin-ext only.
- Its icons are [Material Symbols Rounded](https://github.com/google/material-design-icons) by Google (Apache-2.0, [licenses/MaterialSymbols-Apache-2.0.txt](licenses/MaterialSymbols-Apache-2.0.txt)). Crest ships outlines drawn from the font for the icons it uses.
- The calendar maps Windows time zone names to IANA names with the table from [jiff](https://github.com/BurntSushi/jiff) (MIT, [licenses/jiff-LICENSE](licenses/jiff-LICENSE)), which also supplies the time zone database.
- The QR code that sends Shelf files to a phone comes from [qrcodegen](https://www.nayuki.io/page/qr-code-generator-library) by Project Nayuki (MIT, [licenses/qrcodegen-MIT.txt](licenses/qrcodegen-MIT.txt)).
- The optional enhanced text recognition uses PaddlePaddle's [PP-OCR](https://github.com/PaddlePaddle/PaddleOCR) v5 mobile and v6 small models (Apache-2.0, [licenses/PP-OCR-Apache-2.0.txt](licenses/PP-OCR-Apache-2.0.txt)), run by [ONNX Runtime](https://github.com/microsoft/onnxruntime) (MIT, [licenses/ONNXRuntime-MIT.txt](licenses/ONNXRuntime-MIT.txt) and [licenses/ONNXRuntime-ThirdPartyNotices.txt](licenses/ONNXRuntime-ThirdPartyNotices.txt)) through the [ort](https://github.com/pykeio/ort) crate (MIT or Apache-2.0, [licenses/ort-MIT-Apache-2.0.txt](licenses/ort-MIT-Apache-2.0.txt)). The models and the ONNX Runtime library do not ship with Crest: they are downloaded on demand and checked against fingerprints written in Crest. The ort crate itself is compiled into Crest.
- The wallpapers are not part of Crest's code and not under its GPL-3.0: 18 photos from [Unsplash](https://unsplash.com) under the Unsplash License, each credited to its photographer, and 6 of unknown source, left out of the Microsoft Store version ([src/assets/wallpapers/CREDITS.md](src/assets/wallpapers/CREDITS.md)). The full-size pictures are downloaded on first use, not shipped with Crest.
- The Files tool's program, `pomelo-engine.exe`, is made from Pomelo by Andrea Loroni: it is closed source, not part of Crest's code and not under its GPL-3.0, and it is downloaded on request, not shipped with Crest. This repository holds only the bridge that starts it ([docs/features.md](docs/features.md#files)).
- Weather data is by [Open-Meteo.com](https://open-meteo.com/), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the installers, the Store package and the portable zip carry the licence texts in `LICENSE` and `licenses/`.
- The design follows Apple's Dynamic Island and the macOS app OmniNotch. Crest is not affiliated with Apple or OmniNotch.
- Crest is an independent app by Andrea Loroni. It is not made, sponsored or endorsed by Microsoft or Google.

## License

[GPL-3.0](LICENSE). You may use, study, change and share this project, also commercially, but any version you distribute must stay open source under the same license and keep the copyright notices. The wallpaper pictures are not covered by it: each keeps its own terms ([src/assets/wallpapers/CREDITS.md](src/assets/wallpapers/CREDITS.md)).

Crest is a fork of L4-Notchbar 1.6.0. The source code of every release, including the Microsoft Store builds, is in this repository: each release has a version tag that points to the exact code it was built from.

## Star history

<a href="https://www.star-history.com/#andrealo20/crest&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=andrealo20/crest&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=andrealo20/crest&type=Date" />
    <img alt="Star history of Crest" src="https://api.star-history.com/svg?repos=andrealo20/crest&type=Date" />
  </picture>
</a>
