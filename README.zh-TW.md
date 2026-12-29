<p align="center">
  <img src="assets/logo/crest-icon.svg" alt="Crest 標誌" width="112" height="112" />
</p>

<h1 align="center">Crest</h1>

<p align="center">
  <b>Windows 與 macOS 螢幕頂端的動態島；Windows 另有專屬工作列。</b>
</p>

<p align="center">
  <a href="https://apps.microsoft.com/detail/9N2KXJ2924KS?referrer=appbadge&mode=full"><img src="docs/media/store/get-it-from-microsoft-dark.svg" width="161" height="44" alt="從 Microsoft 取得"></a>
  <a href="https://github.com/andrealo20/crest/releases/latest"><img src="docs/media/badges/platforms-store.svg" width="161" height="44" alt="支援平台：Windows、Windows ARM、macOS"></a>
</p>

<p align="center">
  <a href="https://github.com/andrealo20/crest/releases/latest"><img src="https://img.shields.io/github/v/release/andrealo20/crest?style=flat&label=release&color=7B61FF&logo=github&logoColor=white" alt="最新版本" /></a>
  <a href="https://github.com/andrealo20/crest/releases"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fcrestisland.app%2Fapi%2Fdownloads&query=%24.total&cacheSeconds=3600&style=flat&label=downloads&color=2EA44F&logo=github&logoColor=white" alt="總下載次數" /></a>
  <a href="https://github.com/andrealo20/crest/stargazers"><img src="https://img.shields.io/github/stars/andrealo20/crest?style=flat&color=FFD700&logo=github&logoColor=white" alt="GitHub 星號數" /></a>
  <a href="src/i18n"><img src="https://img.shields.io/badge/語言-EN%20%C2%B7%20zh--CN%20%C2%B7%20zh--TW%20%C2%B7%20ES%20%C2%B7%20HI%20%C2%B7%20AR%20%C2%B7%20FR%20%C2%B7%20PT%20%C2%B7%20RU%20%C2%B7%20JA%20%C2%B7%20DE%20%C2%B7%20IT-D9480F?style=flat&logo=googletranslate&logoColor=white" alt="語言：英文、簡體中文、繁體中文、西班牙文、印地文、阿拉伯文、法文、葡萄牙文、俄文、日文、德文、義大利文" /></a>
  <a href="https://github.com/sponsors/andrealo20"><img src="https://img.shields.io/badge/贊助-GitHub%20贊助-E0559E?style=flat&logo=githubsponsors&logoColor=white" alt="在 GitHub Sponsors 贊助"></a>
</p>

<p align="center">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/README-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-0078D4?style=flat" alt="簡體中文 README" /></a>
  <a href="README.md"><img src="https://img.shields.io/badge/README-English-7B61FF?style=flat" alt="English README" /></a>
</p>

<p align="center">
  <a href="https://crestisland.app/"><b>官方網站</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/andrealo20/crest/releases/latest"><b>下載</b></a>
  &nbsp;·&nbsp;
  <a href="#features"><b>功能</b></a>
  &nbsp;·&nbsp;
  <a href="#your-data-stays-on-your-pc"><b>隱私權</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/andrealo20/crest/issues/new/choose"><b>提出點子</b></a>
</p>

<p align="center">
  <a href="https://crestisland.app/"><img src="https://img.shields.io/badge/try%20it-in%20your%20browser-FFC75F?style=for-the-badge&labelColor=0F1015" alt="在瀏覽器試用 Crest" /></a>
</p>

https://github.com/user-attachments/assets/173a5d5a-a930-4bba-ab91-0a4b0269fbba

## Crest 是什麼

Crest 是 Windows 或 Mac 螢幕邊緣的一個瀏海區，將游標移上去、點一下，或按 **Ctrl + Alt + Space** 就能展開，放入你每天常用的工具：約有三十種，每項都能依喜好開啟或關閉。在 Windows 上，Crest 也能取代原本的工作列，將相同工具做成小工具，排列在應用程式旁。免費、開放原始碼，不需帳號，也不必付費。

上方影片用一分鐘介紹瀏海、工作列與 Pomelo；[專案頁面的線上示範](https://crestisland.app/)則能讓你安裝前先在瀏覽器試用所有工具。

<p align="center"><img src="docs/media/features/desktop.png" alt="Windows 桌面上的 Crest：瀏海展開於硬體頁面，顯示 CPU、GPU、記憶體、磁碟、網路、電源、電池、連線延遲及最忙碌的處理程序；採用 Material 風格與 Liquid Glass，螢幕底部則是 Crest 工作列，包含小工具、開始按鈕、置中的應用程式、系統匣與時鐘" width="960" /></p>

收合時，Crest 會顯示一列資訊：正在播放的歌曲、計時器、AI 額度、CPU、記憶體、GPU、網路、電池、時間、天氣和下一場會議。有通知時會暫時展開成卡片，幾秒後再收合。在 Windows 上，Crest 工作列可取代 Windows 工作列：開始按鈕和應用程式置中排列，支援視窗即時預覽，周圍也能放置資訊和工具小工具（Microsoft Store 版本目前尚未提供）。

<p align="center">
  <img src="docs/media/features/notice-code.png" alt="收合中的瀏海顯示銀行 App 通知，內含一次性驗證碼和複製驗證碼按鈕" width="560" /><br />
  <img src="docs/media/features/notice-break.png" alt="收合中的瀏海顯示休息提醒：看向 20 英尺外 20 秒，並提供略過和稍後提醒按鈕" width="560" /><br />
  <img src="docs/media/features/downloads.png" alt="收合中的瀏海顯示三個下載工作正在進行，速度為 18.6 MB/s，已下載 1.2 GB" width="318" />
  <img src="docs/media/features/caps-lock.png" alt="短暫顯示 Caps Lock 已開啟" width="236" />
</p>

## 1.4.0 新功能

<p align="center"><img src="docs/media/features/crest-1.4.gif" alt="Crest 1.4：檔案總管視窗滑過工作列的 Liquid Glass +，Pomelo 圓盤在拖入的照片上展開，照片拖到 WEBP 後轉檔；瀏海中的檔案工具也將四張照片轉成 WebP" width="760" /></p>

- 工作列上的 **搜尋或開啟** 可尋找應用程式、設定、小工具、檔案與快速解答；搭配 Ask，也能依照一句話執行操作（例如「把音量設為 30」）。
- **Pomelo 整合至 Crest**：**檔案**工具可轉換及編輯圖片、PDF、音訊和影片；**Pomelo 圓盤**則可處理在檔案總管中拖曳的檔案。兩者使用 Pomelo 引擎；這是獨立程式，只有在你要求時 Crest 才會下載。僅適用 Windows。
- 新工具 **翻譯**：使用電腦上的離線模型翻譯歌詞。
- 加密貨幣小工具加入**股票與投資組合**；電池、Wi-Fi 和音量改用 iPhone 與 Mac 風格呈現；所有工作列外型都可設定**保留工作列空間**；自動隱藏只會套用到目前使用的螢幕。
- **置於其他視窗下方**可讓瀏海保持在所有視窗後方；總覽新增**休眠**功能。

[1.4.0 版本](https://github.com/andrealo20/crest/releases/tag/v1.4.0)頁面提供下載與完整更新說明，列出修正內容及各項變更所處理的問題。

## 1.3.3 新功能

- 剪貼簿可從**複製的圖片擷取文字和 QR Code**：複製文字，連結就會在瀏覽器開啟。所有處理都在這台電腦上完成。
- 單位換算可同時顯示**多種貨幣的同一筆金額**，最多八種。
- 瀏海展開時可用**方向鍵切換工具**；在文字欄位中可按 Alt + 方向鍵（Mac 為 Cmd + Option）。
- **開啟時顯示**：可指定瀏海展開時顯示即時動態、上次使用的工具，或每次固定顯示同一工具。啟動器新增圖示大小設定及名稱顯示開關。
- **工作列**新增功能：清空資源回收筒時會在 Crest 面板中詢問一次；搜尋移至開始按鈕旁；輸入語言也會顯示中文、日文和韓文；Windows 內建狀態圖示不再出現在系統匣。

[1.3.3 版本](https://github.com/andrealo20/crest/releases/tag/v1.3.3)頁面提供下載與完整更新說明，列出修正內容及各項變更所處理的問題。

## 1.3.2 新功能

<p align="center">
  <img src="docs/media/features/taskbar-1.3.2.png" alt="Crest 1.3.2 工作列：左側有歌曲封面和播放控制、3 小時 05 分鐘的螢幕使用時間，以及 CPU 和 GPU 溫度折線；中央有開始、檔案總管、顯示四個 App 圖示的資料夾、終端機、記事本和計算機；右側有東京時間、72% 電量環、通知區的 ^、Wi-Fi、音量和電池、時鐘及 Crest 按鈕" width="960" /><br />
  <img src="docs/media/features/folder-1.3.2.png" alt="工作列上方展開 Creative 資料夾面板，內有相片、小畫家、音樂和影片" width="340" />
  <img src="docs/media/features/widgets-more-1.3.2.png" alt="工作列空間不足時，按下左端的四格按鈕即可開啟未能放入的匯率、三個藍牙裝置的電量、歌曲控制和電量環等小工具" width="439" /><br />
  <img src="docs/media/features/screen-time.png" alt="今日螢幕使用時間：從午夜到午夜的時間軸，標出日出、日落和兩項事件；總計 4 小時 58 分，每小時以長條表示，並列出三個 App 各自的使用時間" width="437" />
  <img src="docs/media/features/wallpapers.png" alt="桌布的精選集頁面：Unsplash 相片格狀排列，下方可設定圖片填滿方式和自動更換" width="340" />
</p>

- **工作列資料夾**：將一個已釘選的 App 暫停在另一個 App 上，兩者就會收進資料夾；資料夾會以工作列上方的面板開啟。從資料夾啟動的 App 仍會顯示在工作列。和工作列的其他新功能一樣，目前僅限 Windows，Microsoft Store 版本尚未提供。
- **全新工作列小工具與外觀**：依 CPU 或記憶體用量排序的 App、電量環與電池格、網路圖表、含封面和控制項的正在播放、麥克風、碼表、下一項待辦、最新記事、年月日進度、日期、世界時間、翻頁與數位時鐘、天氣詳情、未來幾天預報、日出日落、貨幣、加密貨幣、螢幕使用時間、每日時間軸、未讀通知、裝置電量、附 10 分鐘折線的溫度、保持喚醒和桌布切換器。
- **Windows 按鈕**：切換淺色或深色主題、螢幕小鍵盤、通知中心、勿擾、最近使用的檔案、搜尋欄、桌面圖示、退出裝置和行動熱點。
- **小工具大小滑桿**，以及用來開啟超出工作列可用空間之小工具的按鈕；時鐘則會一直顯示。投資組合、計算機、剪貼簿、Ask、啟動器和錄音機等已釘選工具會在工作列上方的面板中開啟。
- **螢幕使用時間**預設關閉，需由你自行啟用：記錄各 App 的使用時間，只保存在這台電腦上 30 天；每日時間軸會顯示專注時段、事件、日出與日落。
- **桌布**可選 Crest 收藏集或自己的資料夾，也可為每個螢幕個別設定，並選擇定時更換。收藏集圖片會在首次使用時下載。
- **瀏海功能**新增收合時顯示藍牙裝置電量；計時器最長可設 24 小時，會保留最近三次的時間，另有可記錄分段的碼表；硬體會顯示區域網路 IP，公用 IP 則僅在你要求時查詢。

[1.3.2 版本](https://github.com/andrealo20/crest/releases/tag/v1.3.2)頁面提供下載與完整更新說明，並列出各項變更所處理的問題。

## 1.3.0 新功能

- **專屬工作列**：在「設定 → 工作列」中以 Crest 工作列取代 Windows 工作列，提供四種外型（停駐、懸浮、膠囊、並排區塊）、已釘選 App、開啟中的視窗、通知區，以及 Wi-Fi、藍牙和音量快速面板。僅限 Windows，預設關閉，Microsoft Store 版本目前尚未提供。
- **即時視窗預覽**：游標移到 App 按鈕上方即可預覽視窗；Crest 選單提供工作管理員、新增小工具和自動隱藏。
- 工作列可放置工具小工具：天氣、時鐘、硬體和計時器可選擇顯示版本，其他工具則可用按鈕開啟。拖曳即可調整位置。
- 工作列支援 **Liquid Glass +**：沿著邊緣形成強烈的透鏡效果，並即時複製螢幕畫面，讓下方移動的視窗看起來像是經過折射。適用於 x64 架構的 Windows 11 24H2 及更新版本；Microsoft Store 版本目前尚未提供。
- 所有 Crest 視窗皆可套用 **Material 風格**：依照系統主題取用 Material 3 色彩、Google Sans Flex 和 Material Symbols，設定頁面後方還有流動的等高線。適用於 Windows 和 Mac。
- **設定獨立成視窗**；專注模式回歸，快速連按三下即可將瀏海收起，相關開關預設關閉。
- **AI 額度環**會同時顯示 5 小時時段及每週上限；音量、亮度等指示器也能浮現在全螢幕 App 上方。

[1.3.0 版本](https://github.com/andrealo20/crest/releases/tag/v1.3.0)頁面提供下載與完整更新說明，列出修正內容及各項變更所處理的問題。

## 功能

以下工具都集中在同一個瀏海中；Windows 工作列也能以小工具和按鈕的形式顯示這些工具。到 **設定 → 工具**選擇要使用的項目，再拖曳排列順序；其他項目會保持收起。[功能完整指南](docs/features.md)也說明了各項整合的設定方式。

<p align="center"><img src="docs/media/features/tools.png" alt="Material 風格的設定工具頁面，列出各工具及其開關：總覽、正在播放、計時器、待辦事項、筆記、剪貼簿、暫存區、Ask、單位換算、投資組合、AI 用量、天氣、硬體、Discord、保險箱、飲水、程式碼記事本、終端機、啟動器、GitHub、LeetCode、行事曆、通知、擷取、錄音機、相機、習慣、色彩、時鐘、提詞機、Agent 和計算機" width="720" /></p>

### 收合的瀏海

- **三種外型**：貼齊螢幕邊緣的瀏海、可拖曳到任意高度的膠囊，或顯示歌曲進度的細線。可放在上、下、左或右側邊緣，尺寸也能自行調整。
- **資訊列**可依喜好選擇並排列，空間不足時會輪播：專輯封面、計時器、歌曲名稱或目前歌詞、AI 額度環、CPU、記憶體、GPU、網路、電源、電池、溫度、時鐘、GitHub、LeetCode、天氣、下一個行程、下載進度，以及自訂指令碼提供的資訊。
- **通知**會暫時顯示在資訊列：計時結束、待辦到期、會議即將開始、下載或螢幕截圖完成、額度提醒、充電器、藍牙、網際網路、Caps Lock、音量和亮度。
- **隱私指示燈**：麥克風或相機使用中時亮綠燈；螢幕錄影時亮紅燈（僅適用 Windows 內建擷取工具和 Store App，因為 Windows 不會記錄桌面錄影軟體的狀態）。
- **寵物**可住在瀏海旁的小窩：會跟著音樂跳舞，CPU 越忙就跑得越快。

### 工作列

- **取代 Windows 工作列**（設定 → 工作列，預設關閉，僅限 Windows，Microsoft Store 版本目前尚未提供）：在每個螢幕上顯示 Windows 開始按鈕、已釘選的 App、開啟中的視窗、通知區，以及含工作管理員的 Crest 選單。關閉功能或結束 Crest 後，Windows 工作列就會恢復。
- **四種外型**：沿著整個邊緣排列的停駐、懸浮、寬度符合按鈕的膠囊，或並排區塊。高度、圖示大小、背景和透明度都能自行設定。
- **即時視窗預覽**：游標停在 App 上時顯示其視窗預覽，使用方式與 Windows 11 相同。
- **資料夾**：將一個已釘選的 App 停在另一個 App 上半秒，兩者就會組成資料夾，並在工作列上方的面板中開啟。可拖曳 App 加入或移出資料夾、重新命名或取消群組。
- **小工具**：天氣、時鐘、硬體和計時器可選擇顯示版本；工作列也提供 CPU 用量最高的 App、電池、溫度、磁碟空間、世界時間、貨幣、加密貨幣、螢幕使用時間和未讀通知等小工具。其他工具可用按鈕開啟（多數會顯示在工作列上方的面板中）；另有 Windows 功能按鈕和狀態快速面板，可調整 Wi-Fi、藍牙、音量和亮度。拖曳即可調整位置。
- **小工具大小**可調整為 75% 至 125%。工作列空間不足時，按下四格按鈕即可開啟未能放入的小工具；時鐘會一直留在工作列上。
- **Liquid Glass +**：工作列邊緣形成強烈的透鏡效果，並即時複製螢幕畫面；適用於 x64 架構的 Windows 11 24H2 及更新版本。

### 音樂

- **正在播放**可控制所有使用 Windows 媒體工作階段的播放器，並顯示封面、播放進度和即時等化器。
- **同步歌詞**來源包括 LRCLIB、酷狗和網易雲音樂；來源有提供逐字時間資訊時，也能逐字同步，並可在收合的瀏海中顯示。
- **翻譯與羅馬拼音**：顯示來源提供的譯文，或在電腦上使用 Firefox 採用的離線模型翻譯成指定語言。日文、中文和韓文也能轉寫成拉丁字母。
- **Discord**：顯示語音通話及發言者，並提供靜音、拒聽和掛斷按鈕。

### 時間與專注

- **計時器**提供專注與休息預設、六種鬧鈴聲、專注時的背景音，以及十多種外觀，從像素數字到翻頁時鐘都有。
- **時鐘**最多可顯示 12 個城市，並可用滑桿查看前後一天的時間，以及日出、日落、黃金時刻和月相。
- **休息提醒**：每 20 分鐘提醒休息眼睛，每小時提醒起身活動；依實際使用電腦的時間計算。簡報、全螢幕 App 和勿擾模式期間不會打擾你。
- **螢幕使用時間**預設關閉，需由你自行啟用：逐時查看使用過的 App 和時間，只在這台電腦保存 30 天，不會讀取視窗標題；**每日時間軸**也會顯示當日事件、專注時段和日照資訊。
- **習慣**以五週的圓點記錄習慣，連續紀錄也會容許偶爾漏掉一天。
- **行事曆**可匯入 ICS 連結（Google、Outlook、iCloud）或使用 CalDAV；活動開始前會提醒，線上會議也提供加入按鈕。
- **飲水**可設定每日飲水目標，並在指定時段內提醒。

### 文字與檔案

- **待辦事項**支援專案、截止時間和提醒。輸入「call Marco tomorrow 9am」即可自動設定時間（支援英文和義大利文）。
- **筆記**會隨輸入自動儲存；**程式碼記事本**則提供程式碼語法上色。
- **剪貼簿**保留文字、連結、圖片和檔案的剪貼簿記錄，只保存在記憶體中；在 Windows 上可將項目拖曳到其他應用程式。小型資訊卡可解析 JWT、Unix 時間、Base64、JSON 和含追蹤參數的連結。
- **暫存區**可將檔案拖到瀏海暫存；**傳送到手機**則會產生 QR Code，讓手機透過你的區域網路從電腦下載檔案。
- **提詞機**是可調整捲動速度並支援鏡像模式的提詞機。

### 日常工具

- **總覽**：時間、天氣、播放中的歌曲、專注狀態、保持喚醒、音量、亮度，以及 Wi-Fi、藍牙、深色主題和麥克風的快速切換；每項都可個別隱藏。
- **計算機**是支援單位、日期、百分比、貨幣和變數的筆記式計算機。
- **單位換算**可換算單位和約 160 種貨幣，匯率採用央行參考匯率。
- **色彩**可從螢幕任意位置取色，複製 HEX、RGB、HSL 或 OKLCH 色碼、檢查對比度並查看配色組合。
- **天氣**提供你所在地和你新增的城市目前、逐時和一週天氣預報，資料來自 Open-Meteo。
- **投資組合**可用同一種貨幣檢視多家券商的投資組合，只讀取資料。

### 開發者工具

- **終端機**：在瀏海中使用 PowerShell 或命令提示字元。
- **硬體**：查看 CPU、GPU、記憶體、網路、電源、溫度、最忙碌的處理程序和遊戲 FPS，也能檢視電腦正在監聽的連接埠及對應程式。
- **AI 用量**：查看 Claude、ChatGPT、Antigravity、Cursor 等服務的額度，並顯示額度趨勢；可選擇在額度重設時收到通知。
- **Ask**：使用自選 AI 服務商的聊天功能，可輸入自己的金鑰，也可透過 LM Studio 或 Ollama 使用電腦上的模型。
- **Agent**：查看電腦上執行中的 Claude Code 工作階段、各自等待的事項，以及繼續執行的命令。
- **GitHub** 和 **LeetCode**提供活動日曆和連續紀錄（只會讀取 github.com 和 leetcode.com）；另有可釘選 App 的 **啟動器**。
- **crest-notify**可讓指令碼和建置程序傳送通知、以按鈕詢問問題，或將自訂資訊放進收合列。

### 螢幕擷取

- **螢幕截圖**支援整個螢幕、單一螢幕或指定區域；**螢幕錄影**支援系統音訊和麥克風。
- **錄音機**可錄製純音訊，來源可選麥克風、系統音訊或兩者。
- **相機**可在視訊通話前預覽鏡像畫面；**在畫面上搜尋**可讀取各螢幕上的文字並搜尋。

### 通知與隱私

- **Windows 通知**會顯示在瀏海中，也有通知歷史頁面；偵測到一次性驗證碼時會提供**複製驗證碼**按鈕。可關閉 Windows 原生通知橫幅，讓每則通知只顯示一次。
- **保險箱**可在 PIN 或 Windows Hello 保護下保存密碼和雙重驗證碼，不會放入剪貼簿記錄。
- **簡報模式**會在分享畫面時隱藏剪貼簿、帳戶餘額、保險庫和擷取內容；開啟**螢幕分享時隱藏 Crest**，可讓 Crest 視窗不出現在 Teams、Zoom、Discord 和 OBS 中。

### 個人化設定

<p align="center"><img src="docs/media/features/settings-material.png" alt="Material 風格的主題設定視窗：可選 Crest 或 Material 風格，頁面有等高線背景，並提供 15 種主題、字型和彩色圖示" width="760" /></p>

- **主題**：內建 15 種主題、主題編輯器、16 種字型、彩色圖示，以及可配合日照切換的日夜模式；Windows 另支援 Liquid Glass。
- **桌布**預設關閉，需由你自行啟用：可選 24 張圖片（其中 18 張來自 Unsplash，均標註作者）或自己的資料夾，並為各螢幕分別設定；可每 15 分鐘、每小時或每天自動更換。
- 可為全螢幕 App 和遊戲設定**視窗規則**、選擇套用到特定**螢幕**或所有螢幕，並依喜好調整每個面板大小。
- 支援 **13 種語言**：英文、簡體中文、繁體中文、西班牙文、印地文、由右至左的阿拉伯文、法文、葡萄牙文、俄文、日文、德文、義大利文和烏克蘭文。
- **外掛**：以 HTML、CSS 和 JavaScript 打造自己的工具，並在沙箱中執行（[docs/plugins.md](docs/plugins.md)）。

各版本的變更內容請見[版本更新說明](docs/releases)。

## 安裝

- **Microsoft Store：**[Crest Island](https://apps.microsoft.com/detail/9N2KXJ2924KS)，由 Microsoft 簽署並透過 Store 自動更新。Store 版本目前不含工作列與 Liquid Glass +。
- **安裝程式：** 從[最新版本](https://github.com/andrealo20/crest/releases/latest)下載 `Crest_x.y.z_x64-setup.exe`（Windows ARM 電腦請下載 `Crest_x.y.z_arm64-setup.exe`）並執行。只會安裝給目前使用者。安裝程式目前尚未簽署程式碼，首次啟動時 SmartScreen 可能會警告；請點選 **更多資訊 → 仍要執行**。
- **免安裝版：** 將 `Crest-x.y.z-Portable-x64.zip`（或 `-Portable-arm64.zip`）解壓縮到有寫入權限的位置，再執行 `Crest.exe` 即可，不會安裝任何內容。
- **Mac（預覽版）：** Apple 晶片請下載 `Crest_x.y.z_aarch64.dmg`，Intel 請下載 `Crest_x.y.z_x64.dmg`，並將 Crest 拖曳到 Applications。App 尚未經 Apple 公證，因此 macOS 首次啟動時會阻擋；請開啟 **系統設定 → 隱私權與安全性 → 仍要打開**。1.2.1 以前的版本完全未簽署，macOS 會顯示 App 已損毀；請在終端機執行一次 `xattr -dr com.apple.quarantine /Applications/Crest.app`。暫存區、硬體、Discord、保險箱、終端機、啟動器、通知、擷取、錄音機、相機、外掛程式和工作列目前僅支援 Windows，在 Mac 上不會顯示。總覽中的專注、保持喚醒和音量圖磚、FPS、錄影指示燈，以及「跟隨游標」與「所有螢幕」模式也不支援；在畫面上搜尋在 Mac 上沒有快捷鍵。
- **Linux（實驗性）：** 目前沒有可下載版本，請依照 [CONTRIBUTING.md](CONTRIBUTING.md#linux) 的說明從原始碼建置。此移植版本由社群維護，已在 GNOME 搭配 Wayland（透過 XWayland）測試。不會檢查更新，且上述 Mac 說明中列出的 Windows 專用工具在 Linux 上也無法使用。

每個版本都附有 `SHA256SUMS` 檔案，列出各下載檔的 SHA-256 雜湊值；可使用 `sha256sum -c SHA256SUMS --ignore-missing` 或 `Get-FileHash` 檢查。

系統需求：64 位元 Windows 11 或 Windows 10（x64 或 ARM64），或搭載 Apple 晶片或 Intel 處理器的 macOS 12 以上版本（預覽版）。

## 你的資料只留在電腦上

不需帳號，也不追蹤使用情形。設定與資料都保存在你的裝置上；金鑰存放於 Windows 認證管理員（Mac 則使用 Keychain）。Crest 只會在以下情況自行連線：總覽的天氣資訊（可個別關閉）、每 4 小時檢查更新、你已登入服務的 AI 額度環，以及每日傳送一次匿名統計至 [crestisland.app/stats](https://crestisland.app/stats/)（僅包含版本、Windows 或 macOS、Crest 來源，不含識別資訊；在設定或首次啟動畫面關閉 **統計此安裝**即可停用）。其他連線功能都會等你自行設定後才使用。網路傳送項目及時機詳見：[PRIVACY.md](PRIVACY.md)。

## 支持專案

Crest 免費使用，沒有廣告或付費方案。如果你覺得好用，歡迎透過 [GitHub Sponsors 贊助](https://github.com/sponsors/andrealo20)、為儲存庫加星，或[提出點子](https://github.com/andrealo20/crest/issues/new/choose)。

從原始碼建置或參與開發：[CONTRIBUTING.md](CONTRIBUTING.md)。

## 致謝與授權

Crest 是 Linux5Real 開發的 [L4-Notchbar](https://github.com/Linux5Real/L4-Windows-NotchBar) 修改版，於 2026 年 10 月 31 日從 1.6.0 版分支而來。之後所有變更都列在提交紀錄中。

- Antigravity 額度讀取器取自 [Fraustiz](https://github.com/Linux5Real/L4-Windows-NotchBar/pull/11) 提交至上游的 PR。
- LRCLIB 查詢（精確比對、依長度搜尋作為後備、清理影片標題）參考 mhmmdazizy 提交至上游的 PR（[L4-Notchbar PR #13](https://github.com/Linux5Real/L4-Windows-NotchBar/pull/13)）。
- 收合列版面、輪播時間、膠囊位置規則、各 App 音訊擷取、從事件記錄取得 Windows 新通知的方法、螢幕邊框、側欄、免安裝版封裝、視窗與 App 規則、快捷鍵文字、面板大小和縮放比例，改寫自 [BrimDeck](https://github.com/MoFeng2223/BrimDeck)（Apache-2.0，授權文字見 [licenses/BrimDeck-LICENSE](licenses/BrimDeck-LICENSE)）。
- 面板主題、可讀性修正及日夜切換也改寫自 BrimDeck（[docs/themes.md](docs/themes.md)）。One Dark Pro、GitHub、Dracula、Night Owl、Catppuccin、Nord、Rosé Pine、Gruvbox、Solarized 和 Everforest 主題採用各配色方案的色彩，遵循 MIT License（[licenses/theme-palettes-MIT.txt](licenses/theme-palettes-MIT.txt)）。
- 隱藏 Windows 音量和亮度指示器的做法參考 [Bloom](https://github.com/SehajveerSingh2005/bloom)（GPL-3.0，授權文字見 [licenses/Bloom-LICENSE](licenses/Bloom-LICENSE)）。
- 玻璃效果的折射和邊緣光改編自 WinIsland（GPL-3.0，授權文字見 [licenses/WinIsland-LICENSE](licenses/WinIsland-LICENSE)）。
- 工作列的 Liquid Glass +（也用於瀏海工具列）改編自 pxlkeshi 的 [LiquidGlassWindows](https://github.com/pxlkeshi/LiquidGlassWindows)：包含透鏡、色彩分離、玻璃色彩與邊緣光（MIT，[licenses/LiquidGlassWindows-MIT.txt](licenses/LiquidGlassWindows-MIT.txt)）。
- 工作列決定哪些視窗顯示按鈕、最小化、前景視窗、閃爍和幽靈視窗的規則，改編自 [ManagedShell](https://github.com/cairoshell/ManagedShell)（Apache-2.0，授權文字見 [licenses/ManagedShell-LICENSE](licenses/ManagedShell-LICENSE)）。系統匣也採用其做法：在 Explorer 前接收 App 傳給 Windows 系統匣的內容並轉送所有訊息的視窗、訊息格式、圖示清單與點擊訊息，以及 AppBar 呼叫的共享記憶體。通知徽章也同樣參考其實作：`TaskbandHWND` 屬性、工作列清單訊息、進度與覆蓋資料，以及 `TaskbarButtonCreated` 廣播。
- 瀏海比例參考 [NotchDrop](https://github.com/Lakr233/NotchDrop)（MIT）。
- 終端機使用 [xterm.js](https://github.com/xtermjs/xterm.js)（MIT，[licenses/xterm-MIT.txt](licenses/xterm-MIT.txt)）。
- 中文歌詞拼音來自 [rust-pinyin](https://github.com/mozillazg/rust-pinyin)（MIT，[licenses/pinyin-MIT.txt](licenses/pinyin-MIT.txt)）。漢字讀音使用 Electronic Dictionary Research and Development Group 的 [JMdict](https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project)（CC BY-SA 4.0），採用 [jmdict-simplified](https://github.com/scriptin/jmdict-simplified) 格式，按需求下載，不隨 Crest 附帶。
- 文字使用 [Inter](https://github.com/rsms/inter) 字型（SIL Open Font License 1.1，[licenses/Inter-OFL.txt](licenses/Inter-OFL.txt)），透過 Fontsource 打包。
- 圖示使用 [Phosphor](https://github.com/phosphor-icons/react)（MIT，[licenses/Phosphor-MIT.txt](licenses/Phosphor-MIT.txt)）。
- Material 風格參考 [Stellaria](https://github.com/SMIDR76/stellaria-windows)（GPL-3.0，授權文字見 [licenses/Stellaria-LICENSE](licenses/Stellaria-LICENSE)）；Stellaria 本身是 caelestia-dots 貢獻者所開發之 [Caelestia](https://github.com/caelestia-dots/shell) 移植版（GPL-3.0）。設定視窗的等高線背景與導覽標記，以及硬體工具的負載圖形，改編自 Stellaria 程式碼。等高線著色器的雜湊函式源自 David Hoskins 的整數雜湊；由於無法讀取原始頁面，授權依據其 [Hash without Sine](https://www.shadertoy.com/view/4djSRW) 的 MIT 聲明（授權文字見 [licenses/HashWithoutSine-MIT.txt](licenses/HashWithoutSine-MIT.txt)）。
- Material 色彩由 Google 的 [material-color-utilities](https://github.com/material-foundation/material-color-utilities) 計算（Apache-2.0，[licenses/material-color-utilities-Apache-2.0.txt](licenses/material-color-utilities-Apache-2.0.txt)）。
- 文字使用 [Google Sans Flex](https://github.com/googlefonts/googlesans-flex) 字型（SIL Open Font License 1.1，[licenses/GoogleSansFlex-OFL.txt](licenses/GoogleSansFlex-OFL.txt)），取自 Fontsource 檔案並以 25 為圓角參數，只包含 latin 和 latin-ext 字元集。
- 圖示採用 Google 的 [Material Symbols Rounded](https://github.com/google/material-design-icons)（Apache-2.0，[licenses/MaterialSymbols-Apache-2.0.txt](licenses/MaterialSymbols-Apache-2.0.txt)）。Crest 會從字型中擷取所用圖示的外框。
- 行事曆使用 [jiff](https://github.com/BurntSushi/jiff) 的對照表將 Windows 時區名稱轉換為 IANA 名稱；jiff 也提供時區資料庫（MIT，[licenses/jiff-LICENSE](licenses/jiff-LICENSE)）。
- 將暫存區檔案傳送到手機所用的 QR Code 來自 Project Nayuki 的 [qrcodegen](https://www.nayuki.io/page/qr-code-generator-library)（MIT，[licenses/qrcodegen-MIT.txt](licenses/qrcodegen-MIT.txt)）。
- 桌布不屬於 Crest 程式碼，也不適用其 GPL-3.0：18 張照片來自 [Unsplash](https://unsplash.com)，依 Unsplash License 使用並標註攝影者；另有 6 張來源不明，因此未納入 Microsoft Store 版本（[src/assets/wallpapers/CREDITS.md](src/assets/wallpapers/CREDITS.md)）。完整尺寸圖片會在首次使用時下載，不隨 Crest 附帶。
- 檔案工具所用程式 `pomelo-engine.exe` 由 Andrea Loroni 使用 Pomelo 製作：它是閉源程式，不屬於 Crest 程式碼，也不適用 GPL-3.0；僅在提出要求時下載，不隨 Crest 附帶。本儲存庫只包含啟動它的橋接程式（[docs/features.md](docs/features.md#files)）。
- 天氣資料由 [Open-Meteo.com](https://open-meteo.com/) 提供，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)；安裝程式、Store 套件和免安裝 ZIP 均附有 `LICENSE` 與 `licenses/` 中的授權文字。
- 設計概念參考 Apple 的 Dynamic Island 和 macOS App OmniNotch。Crest 與 Apple 或 OmniNotch 無關。
- Crest 是 Andrea Loroni 獨立開發的 App，並非由 Microsoft 或 Google 製作、贊助或背書。

## 授權條款

[GPL-3.0](LICENSE)。你可以使用、研究、修改和分享本專案，也可用於商業用途；但散布任何版本時，都必須維持相同授權、公開原始碼並保留著作權聲明。桌布圖片不適用本授權，各自遵循其授權條款（[src/assets/wallpapers/CREDITS.md](src/assets/wallpapers/CREDITS.md)）。

Crest 是 L4-Notchbar 1.6.0 的分支。本儲存庫提供所有版本的原始碼，包括 Microsoft Store 版本；每個版本標籤都指向其建置所用的確切程式碼。

## 星號紀錄

<a href="https://www.star-history.com/#andrealo20/crest&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=andrealo20/crest&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=andrealo20/crest&type=Date" />
    <img alt="Crest 的 GitHub 星號紀錄" src="https://api.star-history.com/svg?repos=andrealo20/crest&type=Date" />
  </picture>
</a>
