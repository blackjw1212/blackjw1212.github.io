# blackjw1212.github.io — 專案事實

> 只寫「這個 repo 特有」的事。語言、四階段工作流、委派、驗證原則等**通用規則在全域
> `~/.claude/CLAUDE.md` 已生效，這裡不重抄**（重抄會分叉：全域改了專案層還留舊版）。

## 這是什麼

GitHub Pages 靜態站 + GitHub Actions ETL。**沒有建置步驟、沒有打包器、沒有 TypeScript。**
頁面是手寫 HTML + 行內 `<script>`，工具是原生 ESM `.mjs`。這是刻意的，不要引入工具鏈。

型別檢查的替代品是 **schema 測試**（`backend/test/etf-schema.test.js` 驗 `data/*.json` 的
結構與衍生欄位一致性）。加欄位就加斷言。

## 完成標準（DoD）

```
sh .claude/verify.sh
```

**`package.json` 只在 `backend/`，repo 根目錄沒有。** claude-verify-kit 的 `verify.py`
偵測 Node 專案時看的是根目錄，所以少了 `.claude/verify.sh` 這個 override，
Stop 閘門會**放行但什麼都沒驗**（實測過）。這個檔不可刪。

它跑三件事，與 CI 對齊：
1. `cd backend && npm test` — `node --test test/*.test.js`
2. `node scripts/check-static-site.mjs` — 靜態契約
3. `data/market-feed.json`、`data/etf-feed.json` 的 JSON 合法性與 `tradeDate` 格式

## 手機版量測 `scripts/mobile-audit.html`

改版面之後手動跑。起 `.claude/launch.json` 的 `static-site`，開
`http://localhost:4173/scripts/mobile-audit.html`，按「開始量測」。
它把每頁塞進 375×812 與 320×720 的 iframe 量真實版面，回報橫向溢出、
觸控目標 < 44px、頁高。`scripts/` 不在 pages-deploy 的 cp allowlist，不會上線。

**它刻意不進 `verify.sh`，不要「順手塞進去」。** 這件事在 2026-09-03 評估過並否決：
那不是多跑一支 script，是把整個驗證基礎設施從 Node-only 升級成 browser-dependent。
量的是真實排版（`getBoundingClientRect` ＋ 媒體查詢），jsdom 沒有排版引擎、回傳全是 0，
所以一定得接一個真的瀏覽器。當時查到的三個成本：

1. **`backend/` 沒有 lockfile。** 加任何 devDependency（連 `puppeteer-core` 這種只有
   幾百 KB、不自帶瀏覽器的也一樣）都得先補一份並開始維護它。
2. **CI 的測試 job 完全沒有 `npm install`。** `site-check.yml` 直接跑 `npm test`，
   因為 `node --test` 只用內建模組。要用相依就得在 CI 加一段安裝，那一步現在不存在。
3. **CI 不該假設執行環境。** 本機有系統 Chrome 不代表 runner 有；要嘛下載瀏覽器
   （慢、肥），要嘛賭 runner image 的內容。

邊界因此劃在：`verify.sh` ＝ 快速、確定性、無瀏覽器依賴的 Stop gate；
`mobile-audit.html` ＝ 改 responsive／版面時的人工瀏覽器驗證。
真的要重開這個決定，先確認上面三條是不是還成立。

**一定要用行動裝置模擬（或真手機）跑，否則結果不算數。** `/weather/` 與 `/dash/`
的觸控目標是用 `@media (pointer: coarse)` 撐開的，桌機的 pointer 是 fine、那些規則
不生效，量到的是沒撐開的值——實測就這樣誤報過 `#coastSelect` 只有 30px。工具會自己
檢查跑在哪種 pointer 底下，fine 就把整份報告標成不可信，並逐列點名哪幾頁有 coarse
規則沒被套用。Claude 的瀏覽器窗格切 mobile preset 就會給 `pointer:coarse`。

**但模擬綠燈不等於真機綠燈——最後一定要用真手機跑一次。** 桌機的行動裝置模擬給得出
`pointer:coarse`、給得出視窗尺寸，**給不出原生表單控制項的度量**。實測 2026-09-03：
模擬下 13 頁全綠，同一版在真手機上冒出 18 個違規，而且**全部是 `<select>`**
（29–38px）——那是模擬結構上看不到的一類差異，不是我漏跑。
真機用的網址是 `http://<區網 IP>:4173/...`（Node 的靜態伺服器預設就綁全介面），
那不是 secure context，所以報告的「複製」鈕會退回「選起來長按複製」。

其他寫進判準裡的事：

- 頁面清單**跟著首頁的 `data-primary-entry` 走**，不重抄第四份（那份清單已經釘在
  靜態契約與 `frontend-smoke.test.js` 兩個地方）。首頁沒連出去的 `/market/`、
  `/forscan/service/`、`/forscan/sync3/`、`/forscan/tracker/` 列在 `EXTRA_ROUTES`。
- 載入後固定等 900ms 再量。`/weather/` 的 `.ext-link`（沿海預報 CTA）要等 fetch
  回來才渲染，太早量會漏。
- **有分頁的頁面會逐一切過去量**（`/market/` 3 個、`/flight/` 6 個，選擇器
  `.tabbar .tab, nav .tabbtn`）。**這是實測踩過的洞**：先前回報「13 頁全綠」時，
  `/market/` 的「ETF」與「全股票」分頁根本沒被走到——切過去之前那些控制項是
  `display:none`，整批被當成不可見而跳過。走訪之後一次冒出 6 個不足 44px 的目標。
  只量預設分頁＝只量了一部分。
- 三條刻意的豁免：勾選框量的是包住它的 `<label>`（命中區在那裡）、`.skip` 不算
  觸控目標（螢幕外的鍵盤 affordance）、句子裡的行內文字連結不算（WCAG 2.5.8 明文
  豁免，硬撐 44px 會把行高撐開）。改判準前先看原始碼裡那段註解。

## 補觸控目標的作法（44px）

2026-09-03 全站 13 頁在 375 與 320 都已歸零。2026-09-23 複審擴到 **16 條路由＋16 個分頁**
（含之後才加的 `/bait/` 4 分頁、`/float/` 3 分頁、`/sky/`），375／320 共 56 個狀態仍是 0。
要再補時照下面幾條，不要每頁自己發明。
（**那次複審是行動裝置模擬，不是真機。** `/bait/`、`/float/`、`/sky/` 至今沒上過真機——
真機才抓得到的 `<select>` 那一類，只能用「畫面上看得到的 select 全是 `appearance:none`」
間接確認沒有復發，那不能取代實測。`/sky/` 只有 range 與 button、刻意沒有 `<select>`。）
最多的一頁是 `/market/`（一次 21 個），下面每條都有它的實例。

- **撐 `<label>`，不要撐方塊。** 勾選框／單選鈕包在 label 裡時，命中區是 label
  （點文字也會勾）。`/market/` 的 `.fld`、`/coupon/` 的 `.check`、`/flight/` 的 `.chk`
  都是撐 label 到 44px，方塊只從 17–19px 加到 20–22px。把方塊本身撐成 44px 只會變醜，
  而且沒解決問題。
- **`<select>` 要先 `appearance:none`，`min-height` 才有用。** 這條在桌機模擬上看不出來：
  模擬會乖乖套用 `min-height`，但真手機對 `appearance:menulist` 的 select 用的是 UA 的
  原生控制項度量，`min-height` 整條被忽略。實測 2026-09-03 真機上五頁共 18 個 select
  停在 29–38px，而同一版在模擬下全綠。改法是 `appearance:none` ＋ 自己補下拉箭頭，
  **箭頭用兩道 `linear-gradient` 畫，不要用 SVG data URI**——SVG 需要
  `xmlns="http://www.w3.org/2000/svg"`，那個 `http://` 會撞到 `/subtitle/` 的
  「不得出現非 huggingface 的外部網址」（實測紅過一次）。
- **特異度要對得上。** `/coupon/` 實測 `select{min-height:44px}`（0,0,1）打不贏既有的
  `.field select{min-height:40px}`（0,1,1），改完量出來仍是 40px。寫規則前先找同名的
  既有規則，跟著它的選擇器層級寫。同一個坑的另外兩種形狀：`subtitle`／`convert` 的
  `.picker select`（0,1,1）蓋掉了 `select{padding-right:30px}`，箭頭壓在文字上；
  `flight` 的 media block 原本插在 `<style>` 中段，被更後面、同特異度的
  `input,select,textarea` 蓋回去——**media query 一律收在 `<style>` 最後**。
- **句中的行內文字連結不要強拉**（WCAG 2.5.8 明文豁免，硬撐會把行高撐開）。
  **但單獨佔一行的 CTA 不算行內**——`/forscan/` 通往兩個子頁的那兩顆只有 19px，
  它們是那頁的主要導覽，補了 class 撐到 44px（2026-09-27 已改成頂端分頁列）；
  同頁 footer 句子裡那顆 14px 的維持原樣。
- **`<summary>` 只有沒掛 class 的會漏。** `/market/` 的 `.fold>summary` 本來就有
  `padding:12px 14px`（實測 46px），但另外四個裸的摺疊標題只有 18–21px。
  補 `padding` ＋ `min-height`，**不要改 `display`**——改成 flex 會讓預設的三角形箭頭消失。
- **`pointer:coarse` 還是 `max-width`，看那頁有沒有斷點。** 頁面已有 max-width 斷點就
  寫進去。`/dash/` 一個 max-width 斷點都沒有（只有 `min-width:760px`），直接改基準規則
  會連桌機 topbar 一起從 32px 長到 44px，所以照 `/weather/` 的做法用
  `@media (pointer:coarse)`——只有真的用手指點的裝置才撐開。
- **密集資料表的每列連結取 24px，不是 44px。** `/market/` 的 ETF 與全股票分頁各 100 列、
  每列一個 `a.tvlink`，全撐到 44px 會讓那張表多出 2,000px——密度本身就是那種畫面的功能。
  這類連結用 WCAG 2.5.8 AA 的 24px 下限（量測工具的 `DENSE_MIN`，判法是「`<a>` 在 `td` 裡
  且那張表在橫捲容器內」）。**其餘一律 44px**，別拿這條當通則。
- **寬表在手機上黏住第一欄。** ETF 18 欄 1,380px、全股票 9 欄 900px，而容器只有 345px——
  橫捲到第五欄就不知道自己在看哪一檔。`position:sticky;left:0` 釘住代碼欄，
  **黏住的格子一定要自己上底色**（`td`/`th` 本身透明，會透出下面的內容），
  用 `var(--panel)`——那正是 `.table-scroll` 的底色，才不會有接縫。
- **行內 CTA 可以用 padding ＋ 負 margin 而不動行高。** `/weather/` 的 `.radar-link` 用
  `padding-block:15px` + `margin-block:-15px` 把熱區撐到 45px、標題列高度不變，
  那個做法比 `min-height` 好。

規則寫在哪：`esp32`／`forscan`／`forscan/service`／`forscan/sync3`／`subtitle`／`convert`
是**同一套骨架**，共用的那段在六頁裡逐字相同（方便 diff 比對），各自寫在自己的
`@media (max-width:640px)` 裡。
`forscan`／`forscan/sync3`／`forscan/service`／`forscan/tracker` 頂端共用一條四格分頁列
`.sectabs`（2026-09-27 起取代舊的 `.subpage-cta` 子頁卡片），規則寫在 media 之外、
四頁逐字相同，`min-height:44px` 是基準值不靠斷點；`word-break:keep-all` 讓
「保養 · 維修」在 320px 只在空格處斷行。`/forscan/tracker/` 的版面與狀態判定
（`compute()`：剩 1,000 km 或 2 個月內＝即將到期）照抄使用者在 claude.ai 的保養追蹤
Artifact，唯讀、資料寫在行內 script 的 `car`／`plan`／`records`，更新時從 Artifact
資料庫手動同步。時間以今天計算、里程是快照——那句揭露被靜態契約釘住。
`market`／`stocks` 用 `@media (max-width:760px)`。
**改 `/stocks/` 那個區塊要小心**：`.header-shell{flex-direction:column` 與
`.row-del{min-height:44px}` 兩行被 `frontend-smoke.test.js` 逐字釘住，動到就紅。

## 靜態契約 `scripts/check-static-site.mjs`

比一般 lint 嚴格很多，改頁面前先知道它管什麼，否則 CI 會紅：

- **首頁主要入口被釘死**為
  `stocks:/stocks/|weather:/weather/|esp32:/esp32/|forscan:/forscan/|flight:/flight/|dash:/dash/|coupon:/coupon/|subtitle:/subtitle/|convert:/convert/|bait:/bait/|float:/float/|sky:/sky/|sonar:/sonar/|split:/split/`，
  順序與 href 都要一致（**字面值在條件與錯誤訊息各出現一次，兩處都要改**）。
  卡片數量不是硬編碼，是 `cards.length !== primaryLinks.length`。
  `data-primary-entry` 必須寫在 `href` 之前，否則抓取的正則對不上。
  **同一份清單被釘在兩個地方**：這支腳本，以及 `backend/test/frontend-smoke.test.js`
  的 `assert.deepEqual(primaryLinks, ...)`。只改一邊會讓 `npm test` 紅而靜態契約綠。
- **各頁的 `<title>`、`canonical`、`theme-color` 逐字比對**。改標題要同步改這支腳本。
- **整張卡片就是連結，沒有 CTA 按鈕**：右上的路徑列（`.topnav`）與每張卡右下的
  「開啟 /xxx/」按鈕（`.entry-button`）講的是同一份清單，已整組移除，兩者都被
  `assertNoMatch` 釘成禁止項。可點範圍改成整張卡＝`<a class="entry …">`，
  **屬性順序固定為 `class → data-primary-entry → href → aria-label`**，兩條正則都靠它。
  **不可以改用 JS 做整卡可點**——首頁不得有 body 端 `<script>`（見下一條），
  而且真連結免費附贈鍵盤操作與中鍵開新分頁。
  釘的不變式是：`aria-label` 必須**以卡片 `<h2>` 開頭**（WCAG 2.5.3 Label in Name
  ——語音控制使用者說出畫面上看到的標題要叫得動這張卡），且必須另外帶上目的地路徑。
  舊版按鈕時代抄六次文案的寫法看不出這條規則，實測 `/weather/` 與 `/flight/`
  兩顆長期違規而六條字面值斷言全綠。
- **首頁是純靜態入口，不得有 body 端 `<script>`、不得在 runtime 抓任何東西**
  （`<head>` 的 service worker 註冊除外）。三張狀態卡已整組移除——那些數字在
  `/stocks/`、`/weather/` 內頁都講得更完整，而 10Y 沒有任何頁面拿它算東西。
  契約用 `assertNoMatch` 釘住 id、markup、兩個 endpoint 與 body script 四件事。
- **禁詞是兩份不同的清單，不是一份聯集**（2026-09-19 核對過，先前這裡寫成一份是錯的）：
  首頁禁 `保證`、`可放心`、`買進`、`賣出`、`投資建議`、`安全資訊`——`買進`／`賣出`
  是**裸字**就禁，不限定「訊號」；`/market/` 禁 `保證`、`可放心`、`買進訊號`、`賣出訊號`、
  `實領淨收益`——**不含 `投資建議`**，因為同頁被釘住的揭露句「不是投資建議」本身就含
  這個子字串，禁了會自打。改任一頁文案前對照它自己那條 `assertNoMatch`，不要看另一頁的。
  **註解也算**——見下面「註解也算」那一節。
- **所有 `/` 開頭的 href/src/srcset/url() 必須指向真實存在的檔案**。
- **天氣頁呼叫的每個 endpoint 都必須在 `weather-proxy/src/index.js` 的白名單裡**，
  且頁面不得出現 CWA API key。

## 部署：`pages-deploy.yml` 的 allowlist

```
cp -R index.html bjkw_weather.html 404.html sw.js esp32 forscan stocks market weather flight dash coupon subtitle convert bait float sky sonar split data assets dist/
```

**新增頂層頁面目錄一定要加進這行**，並同步加進 `sw.js` 的 `PRECACHE`（順手 bump `VERSION`，
不然 cache key 沒變、舊使用者拿不到新清單）。否則 Site check 會過、Pages deploy 會失敗 ——
兩個 workflow 檢查的東西不同，綠燈不代表上線成功。

**推之前可以先驗這一步**：照上面那行 `cp -R` 複製到一個暫存目錄，再對它跑
`node scripts/check-static-site.mjs <該目錄>` —— 那正是 workflow 做的事，
漏掉的目錄當場就會現形，不必等 Actions 紅了才知道。

**平行分支會讓 `VERSION` 撞號，而且不會有任何徵兆**（實測 2026-09-09）：
兩條分支各自從 `v8` bump 到 `v9`，git 看到兩邊文字相同、**不判成衝突**，
合併結果就是 `v9` —— 跟已經部署的那個 `v9` 一模一樣，cache key 等於沒變，
而所有測試全綠、Pages deploy 也成功。**合併 main 之後要比對的不是
「我有沒有 bump」，而是「合併結果的 VERSION 是否不同於 `origin/main` 上的 VERSION」**：

```
git show origin/main:sw.js | grep 'VERSION ='   # 已部署的
grep 'VERSION =' sw.js                          # 合併結果
```

相同就再往上推一格。

**但撞號不會造成「新頁上線後首頁還是舊的」——那條因果是錯的，我判斷錯過一次。**
`sw.js` 的導覽從 `v7` 起就是 **network-first**（`req.mode === "navigate"` → `fetch(req)`，
只有網路失敗才回快取），所以 service worker 端不出舊的 `/`；而且即使 VERSION 相同，
`sw.js` 的檔案內容變了就會觸發更新，`cache.add("/")` 會覆蓋同名快取裡的那一份。
撞號真正的代價是「舊 cache 不會被 `activate` 的清理刪掉」，不是首頁變舊。

**「新卡片沒出現」的判別順序——第一步是看 HTML 本身，不是快取。**
實測 2026-09-09：症狀是**桌機看得到、手機直式看不到、轉成橫向又出現**，
病因是 `index.html` 的浮標卡結尾少了 `</div>` 與 `</a>`（前一次合併衝突把共用的
結尾連帶吃掉）。瀏覽器遇到未關閉的 `<a>` 會自動收掉它，把後面那張星空卡重新掛進
浮標卡的 `.entry-foot` 裡，而手機版斷點正好把 `.entry-foot` 隱藏起來；橫式寬度
超過斷點，隱藏規則不生效，卡片就「轉個方向就出現」。

**「靜態契約綠燈」不代表 artifact 裡的 HTML 是對的**——這句我寫錯過一次。
契約的每一條都是**字面值比對**：`primaryLinks` 抓的是**開始標籤**、`cards` 的正則是
非貪婪的，所以壞掉的那版照樣數得出 12 個入口，`npm test` 也全綠。
現在補了 `assertWellNested()`（堆疊比對開關標籤，套在 `<nav class="entries">` 上），
但它只保護那一段；別的區塊壞掉一樣不會有人告訴你。

所以順序是：

1. **先看渲染後的 DOM 結構**，不是原始碼的字面值。「只在某個斷點消失」幾乎一定是
   結構被瀏覽器重新掛載，不是快取——快取不會挑寬度。
2. 真的要排除快取才用**不同的 cache key** 試同一份檔案：正常模式開 `/index.html`。
   它與 `/` 內容相同、快取項目不同。
3. 逆快取的最小介入是**手動觸發一次 `pages-deploy`**（它有 `workflow_dispatch`）。

**不要一開始就怪 service worker**，理由見上一段：導覽是 network-first。
我在這件事上連續判斷錯兩次（先怪 VERSION 撞號、再怪 CDN），害使用者白清了好幾次快取。

## `/stocks/`：每一筆收盤自己帶來源與交易日

`state.today[code]` 存進 localStorage，每筆都有 `src`（mis／risk／market／worker／cache）與
`date`。表格下方的來源列由這些彙整，不再假設整張表同一個來源。三件會害人重做的事：

- **舊存檔永遠不會被換掉**是 2026-11-10 審查抓到的：`fillFromMarketRows` 原本只補「沒有價格」
  的代碼，自加標的從加入那天起價格就停住，PE／PB 還被換算到那個舊價格。現在的規則：
  這次開頁即時來源報過價的列（`liveCodes`）只在 feed 確定比較新時才換，其餘一律換。
- **`SOURCE_LABELS` 必須宣告在 `let state = loadState()` 之前。** `sanitizeState` 會讀它；
  const 在宣告前是 TDZ，ReferenceError 被 `loadState` 的 catch 吞掉，**使用者的整份清單
  靜靜變回預設值**，下一次 `saveState` 就把它覆寫掉。實測踩過，靠「回訪時自加標的要刷新」
  那條測試才抓到。
- **收盤來源順序是 MIS 13:30 → 靜態 stock-risk-feed → 全市場 feed → Worker /eod → 本機快取。**
  Worker /eod 背後是 openapi 的 STOCK_DAY_ALL：沒有上櫃、每列不帶交易日（只印得出抓取時間）、
  收盤後到深夜才換日，所以退到兩份同源 feed 之後。
- 成交額配的是 feed 那一天；本頁收盤比 feed 新一天時照印但標 ⚠ 說是哪一天的。
  距一年高在收盤比 feed 新時把當日高點併進去，不會出現正值。時間一律 `Asia/Taipei`。
- `stock-risk-feed.json` 不帶估值（2026-12-23 移除）：那是前一天的 PE 配當天收盤，又沒有日期。估值只看 `market-feed.json`。
- ⚠ 的原因：表格放 `title`，**手機卡片直接寫在卡片下方**——觸控螢幕看不到 title。
- **頁首指數卡在盤前只有昨收**（MIS 約 07:50 換日，到開盤後第一筆成交前 `z` 都是 `-`，
  Worker 傳 `price:null`）。顯示昨收並寫「昨收 · 今日尚無成交」，漲跌留白——不可以拿昨收減昨收
  印成 0.00%（讀起來是平盤），也不可以整列丟掉（2026-11-11 前就是這樣，紅字「即時指數暫無法更新」
  從換日掛到 09:00）。

## 前端測試的硬性前提

`backend/test/market-page.test.js` / `frontend-smoke.test.js` 是用 `vm` 載入頁面的
**行內 `<script>`** 來測的，抓法是這個正則：

```js
html.match(/<script>((?:(?!<\/script>)[\s\S])*)<\/script>\s*<\/body>/)
```

所以 **`market/index.html` 的主 script 必須是最後一個、且緊貼 `</body>`**。
在它後面插任何東西，測試會抓不到 script 而整批失敗。
函式要能被測到就掛進 `MarketApp.helpers`。

## 註解也算

**靜態契約與前端測試掃的都是原始 HTML 文字，不是 DOM。** 註解是那份文字的一部分，
所以「只是寫在註解裡」不會讓任何一條斷言放過你。這條踩過兩次，兩次都不明顯：

- **禁詞**：程式碼註解寫了「保證」→ `check-static-site.mjs` 當場紅。
- **數標籤**（2026-09-03）：`market/index.html` 的 CSS 註解裡寫了帶角括號的 details
  標籤字樣，而 `market-page.test.js` 是**數那串字**來判斷「摺疊層數」與「主視覺之前
  不得有摺疊」的（`(before.match(/…/g) || []).length`），三條測試同時紅。
  改寫註解之後**又紅一次**——因為新註解裡拿來解釋這件事的那段正則本身又含同一串字。

實務規則：**在被掃描的頁面裡寫註解，不要複述被掃描的字面值。**
真的要提到就換個寫法（「角括號 + details」、「禁詞那幾個字」），或把說明寫進這份
CLAUDE.md ——這個檔沒有被任何一條斷言掃到（`check-static-site.mjs` 只掃
`README.md`、`CHANGES.md`、`weather-proxy/README.md`）。

會咬人的字面值集中在三處：`check-static-site.mjs` 的每一條 `assertNoMatch`、
`frontend-smoke.test.js` 的 `assert.doesNotMatch` 清單、以及 `market-page.test.js`
那三條數標籤的斷言。

## 資料管線：踩過的坑

工具在 `scripts/`，由 `update-market-feed.yml`（每日四班）與 `update-stock-risk-feed.yml` 驅動。

- **GitHub 的排程不準時，而且差很多——cron 寫的台灣時間不是資料上線的時間。**
  2026-10-12～11-11 每一班的實際開跑時間都比 cron 晚 4.5～10 小時：`30 6`（設計 14:30）實際
  21:30～00:40、`15 10`（18:15）實際 00:30～04:45、`0 14`（22:00，每日步驟）實際隔天
  03:00～07:15、`0 1`（隔天 09:00 補抓）實際 13:15～16:00——**最後那班才是當天的第一班**，
  而它原本只排週二到週六，所以週一收盤的資料要到週二凌晨才上線。2026-11-12 起週一也排
  （`workflow-timeouts.test.js` 釘住）。`update-stock-risk-feed.yml` 的 `*/30 0-10` 同理：
  名義上每 30 分鐘，實測一天只跑到約 3 次。**判斷「為什麼還沒更新」先看 Actions 的實際開跑
  時間，不要照 cron 推。** 要準時只能靠外部觸發 `workflow_dispatch`（手動派工是準時的）。

- **「距一年高」的窗口是 13 個月桶，不是 52 週，而且以前是 14 個。** `accumulate52w`
  用月桶存高低（day 級資料量太大），剪枝界線是 `retentionFloor()` ＝ 當月回推
  `WINDOW_MONTHS`（12）個月，**那一個月會被保留**，所以留下 12 個完整月 ＋ 當月 = 13 桶。
  舊版回推 13 個月，於是留下 14 個整桶——最舊那桶整個月都落在 52 週外。
  實測 2026-09-15：1,979 檔裡 **343 檔的 `hi52` 取自那種月份**，`fromHi` 中位偏差 4.9pp、
  最糟的 4585 達明是 −64.1% 對真值 −35.4%。而 `/market/` 的「距高 ≤ −25%」低基期鈕
  就是靠這個欄位，等於選股器的主判準被推向「看起來比實際便宜」。
  **不可以再往內收成 11**——那會刪掉窗口內的日子，是反方向的錯。月桶做不出剛好 52 週
  （最舊那桶含到月初），所以**畫面上的字是「距一年高」不是「距52週高」**，
  揭露句要把「以月為單位、可能略多於 52 週」講出來。
- **`hiSince` 不等於窗口起點，畫面要顯示 `hiFrom`。** 前者是開始累積的日子
  （2025-07-01，永遠不變），後者是剪枝界線。剪枝上線後兩者分叉，講窗口就得用 `hiFrom`。
- **累積未滿 12 個月不得發布高低點**（`MIN_WINDOW_MONTHS`）。新上市股只有 1 個月的資料
  卻印出「距一年高 −30.7%」是假數字。改帶 `w52Months`，畫面顯示「累積中」＋ tooltip
  說出月數——**「—」不行**，那跟「上游掛了」長得一樣。這條規則 ETF 那側早就有了
  （`deriveDividend` 的 coverage 閘門，測試名就叫 *a newly listed fund cannot claim a
  full year*），個股側是後來才補的。`w52Months` **只在不足 12 時輸出**，1,900 多列
  都相同的值不該進 minified feed。
- **剪枝要掃全 store，不可以寫在逐列迴圈裡。** 寫在迴圈裡的話「當班沒抓到的個股永遠
  不會被剪」——實測 3 檔停牌股揹著 15 個月的桶，只要在 60 天下市清除前復牌就會上畫面。
- **`0` 是「當天沒成交」不是價格，月桶要擋。** 實測存檔裡 9110 的 2026-07 桶低點是 0，
  那會讓它的一年低點變成 0。ETF 那側早就這樣判了（*a zero close is rejected as
  no-trade*），個股側漏了。修不回來的舊桶**直接刪掉**，不要留一個 0 在那裡。
- **改了窗口規則就要跑 `scripts/migrate-52w-window.mjs --write`。** 已經 commit 的存檔
  還揹著舊界線的桶，新斷言落地當下就會紅。它重剪存檔、由存檔重算
  `hi52`/`lo52`/`fromHi`/`w52Months`/`hiFrom`，離線就做得完，跑第二次是 no-op。
  **刻意不進 CI**：它會改寫 CI 自己在寫的檔案，排進自動化只會跟排程班次互相覆蓋。
- **月桶要依股數事件還原（`scripts/corporate-actions.mjs`，2026-10-20）。** 配股、面額變更、減資
  會讓事件日之前的成交價跟之後不在同一基準：緯穎 6669 9/2 除權後畫面寫「距一年高 −75.8%」，
  還原後約 −34%。來源是證交所 TWT49U（除權）／TWTB8U（面額變更）／TWTAUU（減資）與櫃買
  exDailyQ（除權）／revivt（減資）／pvChgRslt（面額變更）。最後那個是 2026-10-20 才從櫃買
  「變更股票面額恢復交易參考價」頁的網路請求找到的——櫃買的頁面是動態載入，猜網址猜不到，
  要用瀏覽器開頁面看它實際打哪個 API。之前漏掉時寶雅 5904 畫面寫「距一年高 −90.5%」。現金股利不還原
  （使用者決定），上市「權息」同日只拿得到合計，整筆照參考價還原。三條會害人重做的事：
  1. **事件當月要抓那一檔的日資料重算**（STOCK_DAY／tradingStock），不能整桶乘比例——
     6669 的 9 月桶是 [7800, 2075]，整桶 ×0.335 會把低點壓成 696。
  2. **Yahoo 回填（2026-07-27）的高低價已經依股數調整過**（6944 6 月原始 1,115、存檔 857.69）。
     存檔的 `seededThrough` 記這個日子，回填前的事件只重算當月、不再縮放更早的月份。
  3. **已套用的事件記在 `market-52w.json` 的 `adjusted`**，那是「不重複乘」的唯一依據。
     任何寫回這個檔的程式都要把 `adjusted`／`seededThrough` 一起帶著（`migrate-52w-window.mjs`
     原本會丟掉，已補）。還原排在「灌今天行情」之前，否則今天事件後的價格也會被乘。
  每日管線回看 40 天；上線前的事件由一次性的 `scripts/migrate-52w-corporate-actions.mjs --write`
  回補（不進 CI，理由同上）。日資料抓不到時整筆不動、寫進 `errors[]`，下一班再試。
- **上市收盤用 `MI_INDEX`，不要用 `openapi` 的 `STOCK_DAY_ALL`。**
  後者當日不發佈（實測收盤後 8 小時仍是前一日），會讓頁面價比券商帳面舊一天。
  `STOCK_DAY_ALL` 保留為 fallback，因為 TWSE 曾對 GitHub runner IP 回 HTML 錯誤頁。
- **MI_INDEX 的漲跌方向藏在 HTML 顏色裡**（`color:red>+` 漲、`color:green>-` 跌），
  「漲跌價差」欄是**絕對值**——只讀該欄會讓當日近千檔下跌股全變上漲。除權息（`X`）記 `null`。
- **`tradeDate` 不可取「全體列的最大日期」。** 兩市場發佈時間不同步時，會讓一千多檔
  上市股掛著它們沒有的日期。取最小值，並輸出 `marketDates:{twse,tpex}`。
- **TPEX 回 10,000+ 列、耗時近 1 秒，runner 上常被中斷（undici `"terminated"`）。**
  兩個引擎都有 3 次指數退避重試（4xx 不重試）。
- **上游失敗絕不可歸零**：`preserveMarketRows` / `preserveEtfMarketRows` **逐市場**保留，
  `applyValuation` 逐欄保留。保留時要寫進 `errors[]`，讓畫面說得出來。
- **成分股是解析 MoneyDJ 的 HTML**（官方無此資料），每週一跑。成功率約 202/347，
  失敗大多是債券型（結構上沒有股票成分股頁），不是解析壞掉。
  `isDegraded()` 會在成功數掉到前次 70% 以下時**拒絕覆寫**。
  **人工清單（`etf-static.json` 的 `topHoldings`）與自動抓取兩份都有時，取日期新的那份**
  （`pickHoldings`）。兩者是同一個來源，原本人工清單無條件優先，於是 0050／0056／00878 等
  8 檔最常被看的 ETF 停在 2026-07-27，而 repo 裡明明有 10-30 的版本。同日才取人工的。
  那一步綁定單一 cron（`15 10` 那班的週一）——原本只判斷「今天是不是週一」，週一每一班都抓
  一次（2026-11-09 抓了 3 次、每次 358 頁）。**星期要從這一班原訂的時段推**
  （`date -u -d '615 minutes ago' +%u`），不是看開跑當下：那一班實際在週一 16:30Z～20:45Z 才跑，
  直接看 UTC 星期的話再晚 3 個多小時就跨日、那一週整個跳過。
- **配息來源有四條。「已經發生的除息」有一張涵蓋全市場的官方表，先前這裡寫「沒有一條
  涵蓋全市場」只對了一半**（2026-11-12 審查更正）：
  `etfDiv` 只有 95 檔上市、上櫃 0 檔，連 00888 這種有配息的上市 ETF 都不在內；
  **除權除息預告表**（掛 tpex 網域但實際跨市場）補得到那些孤兒，但沒有發放日欄位；
  **除權息計算結果表**（上市 `TWT49U`、上櫃 `exDailyQ`——正是股數事件那條管線本來就在抓的
  兩張表）列出期間內**每一筆**已發生的除息，兩個市場的 ETF 全在裡面，只是沒有發放日；
  還沒被前三條涵蓋的靠 `seed-etf-div-history.mjs --incremental`（Yahoo）。
  四條之間以 **±7 天去重 + 可信度分級**（官方金額+官方發放日 3 ＞ 官方金額+推估 2 ＞
  第三方 1）。**沒有分級時新接的官方來源會被先到的 Yahoo 事件永久擋住**（15 筆只進 1 筆）。
- **結果表是窮舉的，所以它確認過的期間裡不收第三方事件**（`etf-div-history.json` 的
  `official:{twse:{from,to},tpex:{from,to}}`）。實測 13 個月 1,116 筆除息：Yahoo 多給 00915
  一筆 2026-08-18 的 0.32 元（官方沒有，殖利率 6.59% → 應為 5.59%），漏了 00972 的
  2025-12-16 0.27 元。期間內官方沒有對應的第三方事件每一班都拿掉（`dropUnconfirmedThirdParty`），
  Yahoo 那支也不再往期間內補（`outsideConfirmedWindow`）——只刪不擋的話它隔天又加回來。
  三件會害人重做的事：
  1. **兩張表的日期格式不同**（上市「115年09月16日」、上櫃「115/09/16」）。第一版只認前者，
     上櫃整張表讀出 0 筆，預演時差點把 428 筆正確的上櫃配息當成「官方沒有」刪掉。
     **有資料列卻一個日期都讀不出來＝讀表失敗，要丟例外，不是「這段期間沒有除息」。**
  2. **一次要刪超過期間內事件的 2%（至少容許 3 筆）就整個市場不刪、也不延伸確認期間**
     （`THIRD_PARTY_DROP_RATIO`），寫進 `errors[]`。實測假事件是 0.09%；要刪幾十筆比較可能是表沒讀對。
  3. **確認期間只能接續、不能跳**（`extendConfirmedWindow`）。每班回看 40 天；官方表連續失敗
     超過 40 天，中間就有一段沒確認過，窗口停在原地，要重跑一次性的
     `scripts/migrate-etf-div-official.mjs --from <日期> --cache <目錄> --write`（不進 CI，
     理由同 `migrate-52w-*.mjs`；證交所那側每個請求隔 50 秒，**失敗之後也要隔**——連續三個
     307 之後連 `mis` 子網域都跟著被擋）。一個市場只要有一段沒抓到就整個不寫確認期間；
     `--cache` 讓它可以續跑，兩個市場分次補齊時期間取聯集、不會互相蓋掉。確認到 feed 的收盤日
     為止，不是「今天」——盤前跑的時候今天的表可能還沒出來。
  寫回 `etf-div-history.json` 的程式都要把 `official` 原樣帶著（Yahoo 那支原本會丟掉，已補）
  ——同 `market-52w.json` 的 `adjusted` 那條教訓。確認期間從 2024-11-01 起（保留窗 25 個月，
  只剩最舊的兩週沒核對過，會自己滾出窗口）。24 個月 2,018 筆官方除息對下來：假事件 1 筆、
  漏 3 筆（都是 00972）、第三方金額抄錯 1 筆（00932 的 2025-08-18：0.06，官方 0.18）。
- **官方表的金額是「當時每單位」的金額，ETF 分割之後要換算到現在的單位**（2026-11-13）。
  不換算的話，分割前 12 個月的配息 ÷ 分割後的收盤會被放大成分割倍數：0053 預告
  2026-12-08 1 拆 8，年配 3 元、收盤 220 → 27.5，殖利率 1.4% 會印成 11%。
  來源是「ETF 分割(反分割)恢復買賣參考價」表：上市 `rwd/zh/split/TWTCAU`、上櫃
  `bulletin/etfSplitRslt` 與 `etfRvsRslt`（兩支；2023 年起都是 0 筆，欄位名取自空表表頭）。
  `TWTB8U`／`TWTAUU` 裡沒有 ETF；兩個交易所的 OpenAPI 目錄也都沒有這份資料。
  做法（`update-etf-feed.mjs`）：
  1. 分割記在各檔的 `stocks[code].splits`（`{date, ratio, src}`，`date` 是恢復買賣日、
     `ratio` 是一個舊單位變成幾個新單位）。只記已經有配息紀錄的基金。
  2. **官方來源的事件一律由原始金額推得**：原始金額留在 `officialDps`，
     `dps = officialDps ÷ 其後所有分割比例的乘積`（`applySplits`）。每次都從原始金額重算，
     所以跑幾次結果都一樣，不需要 `market-52w.json` 那種「已套用」清單。
     第三方（Yahoo）的事件不動——抓進來的時候就已經換算過。
  3. 起訖日用**各市場自己的收盤日**（`marketDates`），不是整份 feed 的 `tradeDate`：
     兩市場換日不同步時 `tradeDate` 取較舊的，但上市那幾列可能已經是分割後的收盤。
  4. 確認到哪一天記在頂層的 `splitsChecked`，每班從上次確認到的那天接著查
     （一個請求可以查很長的期間，實測 25 個月沒問題），連續幾週讀不到也不會漏。
     寫回這個檔的程式要把 `splitsChecked` 與 `official` 一起帶著（Yahoo 那支已補）。
  表本身有四個會讓解析踩空的地方，全部是看實際資料才知道的：
  - **不帶起訖日回的是 307 的安全性錯誤頁**，連證交所自己那一頁的請求都是這樣。
    307 不一定是被限速——**打到不存在的路徑也是同一張錯誤頁**，兩者從回應分不出來。
  - **「分割(反分割)」欄會是空的**（00631L 那一列）。方向從價格比看，欄位有寫才拿來核對。
  - **比例可以很大**：00631L 1 拆 22、00685L 1 拆 24。`update-etf-returns.mjs` 的
    `snapSplitRatio` 只到 20，而且收 4:3 這類分數比——台股 ETF 只有「1 拆 N／N 併 1」，
    所以另外寫了只認整數比的 `cleanUnitRatio`（容差 0.5%：參考價會貼到升降單位，
    245.30 ÷ 35.04 是 7.0006）。
  - **Yahoo 的價格序列看不到 0050 的分割**（它已經把價格還原了），所以從價格偵測分割
    當不了這件事的來源；`etf-returns.json` 的 `splitsApplied` 只有 0052 與幾檔槓反。
  讀不懂的列讓整張表失敗，不是跳過——悄悄漏掉一次分割沒有任何東西會紅。
- **分割表讀不到的那一天，靠價格斷點把那一檔扣住**（`trackBasisBreak`）。同一檔前後兩筆
  收盤差到 1.5 倍以上（一般 ±10%、槓桿 ±20%，做不到）而沒有分割紀錄時，把日期記在
  `stocks[code].basisBreak`，那一檔**不發布任何由配息推得的欄位**（殖利率、穩定度、走勢），
  並寫 `errors[]` 的 `etf-split-unconfirmed`。記在存檔裡是因為下一班的「前一筆收盤」已經是
  新單位，光看價格看不出來了。解除只認證據：分割紀錄進來了、斷點之前已經沒有官方來源的
  配息、或分割表**確實讀到斷點那一天**而上面沒有這一檔。**不用「過了幾天」來解除**——
  表一直讀不到的話，不知道的事不會因為時間過去就變成知道。價格比只用來判斷「有沒有斷」，
  不當分割比例用（1 拆 4、當天漲 5% 的價格比是 3.8）。
  分割表單次讀不到**不寫 `errors[]`**：這支對同一個來源時好時壞（實測約一半回 307），而沒抓到
  本身不會讓任何數字變錯；連續 7 天沒確認到才寫。`etf-schema.test.js` 有兩條定義性閘門：
  官方事件「其後有分割 ⟺ 帶 `officialDps` 且金額對得上」（兩個方向都擋）、
  有 `basisBreak` 的基金不得發布配息欄位。**那條重算 CV 的舊測試要認得 `basisBreak`**，
  不然分割表抓不到的那天它會紅、整份 feed 推不上去——同 00878 讓 `data/` 停更 12 天那個坑。
- **官方與第三方金額對不上時不直接蓋**（`accumulateDivHistory`）。先看分割紀錄：官方金額 ÷
  其後的分割比例對得上存檔，就是單位不同，收官方值（0050 的 2025-01-17：2.7 對 0.675；
  0052 的 2025-04-23：3.23 對 0.4614）。沒有分割紀錄可以解釋時用分割的定義判：
  **分割會把更早的每一筆配息等比例縮放**，所以同一檔只要有一筆更早的配息兩邊對得上，
  那之後就沒有分割，這筆只能是第三方抄錯 → 官方贏（00932 的 2025-08-18：官方 0.18、
  第三方 0.06，比例剛好是 3.0，光看比例會被當成分割）。比例不是整數比也是官方贏。
  都排除不了才維持原值、把官方金額記在 `officialDps`，落在近 12 個月裡寫進 `errors[]`。
  第一版回補無條件讓官方值取代第三方，0050 的配息穩定度當場從 0.35 變 0.79。
- **Yahoo 增量刷新必須留在 workflow 裡**（每日 22:00 那班，排在 ETF feed 之前）。
  它曾經只是手動工具，導致 112 檔 ETF 的配息凍結在最後一次手動執行、
  並隨 13 個月窗剪枝逐筆消失 —— 畫面上就是「殖利率沒更新」。
  增量模式用 `range=6mo`（3mo 對季配標的會剛好落空），且**不可標記 `seeded`**，
  否則新上市 ETF 會以 6 個月歷史被判定已回填而永遠拿不到完整兩年。
- **「近 12 個月」裡同一個配息週期只算一次**（`SAME_CYCLE_DAYS` 350 天，2026-12-23）。窗口兩端都含
  當天，除息日又會前後挪，去年與今年的同一次會同時落在窗內：0051 在 11-20 由 2.55% 跳成 7.08%、
  三天後掉回 4.21%；12-23 當天有 5 檔。距最近一次除息滿 350 天的就是上一輪的同一次，不算。
- **官方自己更正過的金額要跟著改**（`accumulateDivHistory` 的 verdict `corrected`）。00980A 11-17 的公告
  先登成 0.0007、後來改成 0.688，「同等級以先到為準」把錯字永久留住（9.42%，應為 13.78%）。
  同來源同日的新金額取代舊的；結果表（實際算參考價的金額）優先於公告，發放日留公告的。
- **沿用前一班的列，日期也要沿用。** 個股列上沒有日期欄，要從前一班的 `marketDates` 拿
  （`preservedMarketDate`）；ETF 列要把 `date` 一起帶（少了它 `navForRow` 會放行別天的淨值）。
  12-23 櫃買端點回 525，858 檔上櫃股掛著 12-23、印的是 12-22 的收盤。閘門要求 `marketDates` 兩市場都在。
- **MIS 的日期對、內容卻可能是前一天的**（`navMatchesClose`）。12-17 整個凱基投信 17 檔如此，009816 寫
  溢價 0.31%、實為 4.01%；17/360＝4.7% 剛好低於當時 5% 的閘門。現在逐列比快照市價與收盤，差超過
  0.5 個百分點就不採用、寫 `errors[]` 的 `nav-stale-content`；閘門改成最多 3 列。
- **報酬的分割偵測先看官方分割紀錄**（`knownSplitFactor`）。0053 分割當天又跌 7%，價格比 0.1162
  貼不上 1/8，整檔報酬變空。海外型沒有漲跌幅限制的處理見下面
  「海外、債券、期貨型 ETF 沒有 ±10% 限制」那條。
- **ETF 的淨值與折溢價只在「快照日＝這一列的收盤日」時才寫**（`navForRow`；沿用前一班的
  值也要同日，`preserveEtfColumns`）。MIS `all_etf.txt` 約 07:50 就換日，而上櫃收盤價的
  openapi 要到晚上才換——中間那幾班會把今天的淨值配上昨天的收盤。實測 2026-11-06 那班
  115 檔上櫃 ETF 如此，006201 畫面寫溢價 +1.55%、那一列自己的收盤與淨值算出來是 +12.81%，
  而 `/market/` 的折溢價篩選就是讀這一欄。不同日就留空（畫面顯示「—」），`aum` 不受影響
  （規模差一天無妨）。`etf-schema.test.js` 的閘門：折溢價與同列收盤／淨值差超過 0.5 個百分點
  的列不得超過 5%（對齊的班次最多 1 列——MIS 最後成交價偶爾不等於收盤；錯日的班次 46～109 列）。
- **年配的頻率要往近 12 個月的窗外找上一筆才推得出來**（`deriveDividend`，2026-11-16）。
  年配的兩次除息相隔一年，窗內最多一筆，原本「年配」那條分支實際上走不到：11 檔
  （0051、0052、0053、00917…）有殖利率、頻率欄卻是「—」。只有一筆時往存檔裡找上一筆，
  相隔 300～430 天才認定年配；對不上的（停配、第一次配）仍然留空。
- **配息的截止日用那一列自己的收盤日**（`row.date`），不是整份 feed 的 `tradeDate`——上市先換日的
  那幾班，價格已除息、配息還沒算進去。閘門測試也要逐列比，否則那幾班會被自己擋下。
- **配息頻率要連窗外最近那一筆一起看間距**（`frequencyOf`）。006208 是 7 月與 11 月，窗內只隔
  124 天，原本印成「季配」；接上前一年 11 月才看得出是半年配。只有兩段間距時取平均、三段以上取
  中位數。雙月配（00907、00930）獨立一級。
- **Yahoo 的 adjclose 會漏配息，要用官方除息紀錄核對**（`reconcileDividends`）。00917 漏了
  2026-01-19 的 3.5 元，總報酬與價格報酬印成同一個 1%；00971、00928 等也有。漏的補上；官方窮舉過
  的期間內 Yahoo 自己多出來的拿掉——**期間的起點要取存檔還留著的那天**（`confirmedPeriod`），
  不然被剪掉的舊配息會被當成假的，第一次實跑就誤刪了 50 幾檔。單日價格比也要先把配息加回去再判斷，否則 00917 除息那天是
  0.8257，會被當成「無法解釋的跳動」把更早的資料全截掉。分割同理以 `splits` 為準（0053 拆分
  當天自己跌 7%，0.1162 不貼近任何整數比）。
- **海外、債券、期貨型 ETF 沒有 ±10% 限制，超限的那一天可能是真的。** 2025-04-07 關稅崩盤
  00757 一天 −16%，舊寫法判成資料錯誤而截斷，十幾檔的三年／五年回撤因此消失，而且正好少掉最糟的
  那一天。前十大不是台股的（`hasNoPriceLimit`）0.6～1.67 之間視為行情；隔天就彈回原位的才是壞報價
  （009828 2026-11-24）。分割比例只認整數比——留著 4:5 會把一天 −20% 「校正」掉。
- **掉班的交易日要補回月桶**（`missed-days.mjs`）。月桶只吃當班抓到的最新交易日，某天所有班次都
  失敗，那天的極值就永遠不在——而月桶與 feed 一起少，互相仍然一致，任何現有檢查都不會紅。對帳抓到
  8/19～8/27、10/14、10/20、10/21、10/23 共 11 天。每班比對前後兩班的收盤日，跳過的平日進
  `pendingDays`，每班最多補 3 天；寫回 `market-52w.json` 的程式都要把 `pendingDays`／
  `pendingFailed` 一起帶著，同 `adjusted` 那條。
- **官方確認過的期間內，還原價由官方配息重建，不是修補 Yahoo**（`reconcileDividends`，2026-12-23）。上一版只問
  「除息日附近有沒有跳階」，Yahoo 跳太多也算過關：00917 該跳 1.124 倍、實跳約 1.29 倍，一年總報酬印成 14.2%，
  實際接近 0%。`dividendsResized` 是被改正幅度的筆數。期間之外（約 25 個月以前）官方沒有資料，仍然相信 Yahoo。
- **找這類問題的方法是拿 git 歷史當逐日資料庫**：feed 每班都 commit，把每一版讀出來就是完整的時間
  序列。單看一份快照，週年當天才發作、隔天自己好的錯永遠看不見。
- **頁面說明文字裡的實例要從 feed 算**（`leverageExample`、`periodExample`），不要寫死某天的報酬率。
- **殖利率是「滾動 12 個月 ÷ 當日收盤」，他站多為「年度配息 ÷ 年均價」。**
  年中對照時本站必然偏高（實測 00888 13.47% vs 11.80%，差距 100% 來自時間窗、
  分母只差 0.1pp）。**兩處表頭都要寫「近12月」** —— 曾因配置產生器結果表只寫
  「殖利率%」而被誤判為算錯。
- **上游的估值離群值要標示，不是拿掉。** 實測 5314 世紀\* 的殖利率是 102.66%（PE 6.65），
  原樣印在畫面上而旁邊什麼都沒說。判準是**從資料自己算出來的定義性檢查**：
  `yield × PE ÷ 100` 就是隱含配發率，兩欄對不起來時它會大得離譜。門檻 500%
  （`PAYOUT_FLAG_RATIO`）——「動用資本公積配發」讓 100–300% 合法且常見，
  訂在 300% 會標到 26 列、其中不少正常，**標太多會讓人學會忽略這個記號**。
  實測 500% 標到 11 列。**數字照上游原樣印**，只加 `.stale` ＋ 說明：拿掉等於憑空
  製造「沒有資料」。說明不可以變成建議（那兩頁有禁詞清單）。
- **`aum` 寫進去兩位小數、印出來一位，5 檔小型 ETF 全變「0.0」。** `fmt` 的
  `minimumFractionDigits` 是 0 而 `maximumFractionDigits` 吃參數，所以 0.01 印成 `0.0`。
  `aum` 只在 `units` 與 `nav` 都拿得到時才寫，所以 `0` 是「真的很小」不是「不知道」
  ——但印成 0 讀起來像「沒有規模」，一樣是錯的。`aumCell()`：`0` → `<0.01`，
  `< 0.1` → 兩位小數，其餘不變。**寫測試前先確認 `fmt` 的實際輸出**：它用
  `toLocaleString("en-US")`，有千分位而且不補尾隨的零（`fmt(4, 2)` 是 `"4"` 不是 `"4.00"`）。
- **純函式測過不等於畫面走那條路。** 實測把殖利率欄的渲染點改回直接印數字，
  兩條剛寫好的純函式測試**一條都沒紅**——它們只呼叫函式，沒有檢查那一列真的走過去。
  這類「換一個 cell renderer」的改動要另外補一條**整合測試**：把離群列放進 feed fixture，
  看 `#mktBody` 的 innerHTML 裡有沒有那段說明。
- **驗資料正確性用 TWSE MIS**（`mis.twse.com.tw/stock/api/getStockInfo.jsp`，
  `z`=今收、`y`=昨收）當獨立來源，它與券商帳面一致。**盤前 `z` 是 `-`，要改讀 `y`。**
- **估值主來源是「指定日期」的逐日表，openapi 只是備援**（2026-11-10 審查）：上市
  `www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=…&selectType=ALL`、上櫃
  `www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date=YYYY/MM/DD`，日期用這一班的收盤日。
  openapi 的 BWIBBU_ALL 要到次日早上才換日，四班裡三班拿到前一天的估值，頁面只好換算分母
  ——那假設 EPS 沒變，而 11-10 一天就有 99 檔上市股換了財報季（3017 奇鋐換算成 37.19、
  官方 30.84）。逐日表同一天 18:44 就有資料，**而且多帶「股利年度」「財報年/季」**。
- **配股後交易所的 PE／PB／殖利率仍用舊股數的每股數字**，這是定義上的時間差，不是離群值：
  6669 緯穎 9/2 除權（股數 ×2.98），每股股利 05-04 是 165.24、11-10 仍是 164.30，殖利率
  2.3% → 9.98%；PE 一路 7.4 到 Q3 財報才回 14.5。管線的 `shareBasisFlag` 據「股利年度」與
  「財報申報期限」判斷哪幾欄還是舊基準，寫進 `row.basis`（**逐欄**：`{pe:{date,kind,ratio},…}`，
  三欄的判準時點不同，共用一個比例會講錯倍數），兩頁照印數字＋⚠。門檻看的是**同一欄累計的
  股數比**（兩次 5% 配股＝×1.104 要標；配股後又減資互相抵銷就不標），不是逐筆的參考價比。
  前一班的標記沿用時（`carryShareBasis`）要重新檢查那一欄還有數字、事件還在 `adjusted`——
  2026-11-10 程式審查抓到舊寫法會讓 commit 閘門擋下整份 feed。
  **只認兩種事件**：配股（兩市場都不重算）與上市減資（不重算）。上櫃的面額變更**會**重算
  （5904 寶雅、4747 強生）、上櫃減資有的會有的不會（3710／8277／6129 會、8059 不會）——
  那幾種標了就是假警報。改規則前用 git 歷史比對事件前後的「隱含每股數字」（價 ÷ PE 等），
  `etf-schema.test.js` 要求每個 ⚠ 都追得到 `market-52w.json` 的 `adjusted` 事件。
- **`value` 是交易所公布的成交金額（元）**，頁面的成交額用它。原本的「收盤 × 成交股數」
  與官方差中位 0.74%、最大 7.19%。定義性檢查：成交金額 ÷ 成交股數＝均價，必落在高低之間
  （鉅額／盤後交易讓約 1% 的列略出界，所以逐列只擋單位錯、整體要 95%）。
- **feed 只收當天有成交的列**（normalizeMiIndex 丟掉收盤 `--`），一天約 20 檔冷門上櫃股會
  消失。`/stocks/` 的自加標的遇到這種日子會顯示先前存下的收盤並標 ⚠ 說是哪一天的。
- **每個打外站的步驟都要有上限，job 也要有。** 2026-11-10 21:29 那班 ISIN（產業對照）上市頁
  抓了 9 分 37 秒、上櫃頁 2 分 56 秒，資料完整但整條管線停在那一步，行情晚 13 分鐘上線——
  而那張表一個月才變一次。`update-industry-map.mjs` 現在每頁 2 分鐘就放棄（兩頁同時抓）、
  留著舊表；step 有 `timeout-minutes: 5` 當後備，job 有 `timeout-minutes: 70`（GitHub 預設是
  6 小時）。兩個坑：**undici 預設的 `bodyTimeout` 攔不住慢慢滴進來的回應**（它量的是兩個區塊
  之間的間隔），要用 `AbortSignal` 蓋住整個 `arrayBuffer()`；**`AbortSignal.timeout()` 的計時器
  是 unref 的**，撐不住 event loop，要自己 `setTimeout` ＋ `AbortController`。測試用真的
  HTTP 伺服器滴 body 驗證過。**現在每一步都有 `timeout-minutes`**（取自 2026-11-06～11-10 四班
  全跑的實測、留兩到十幾倍餘裕），而 **job 的上限不可以小於各步上限的總和**——反過來的話每一步
  都還在自己的上限內、job 卻先被砍，commit 輪不到。`workflow-timeouts.test.js` 釘住這兩件事，
  新增一步忘了加上限就紅。有 continue-on-error 的步驟逾時＝那份參考資料沿用舊檔；被砍時寫到
  一半的 JSON 會在 Validate 那步被擋下、什麼都不推。這些步驟的腳本本身仍沒有逐請求的逾時
  （只有 industry map 有），慢的那天是整步放棄、不是部分成功。
- **本機跑管線要 `NODE_USE_ENV_PROXY=1`**（cloud session 的出口代理；Node 內建 fetch
  不讀 `HTTPS_PROXY`，否則全部 `fetch failed`）。**證交所 www 的 WAF 會限速**：連打十幾個
  請求就回「因為安全性考量，您所執行的頁面無法呈現」的 HTML，要隔幾秒一個。
  **限速是跨子網域的，而且會升級**（2026-11-13 實測）：單獨跑 `update-etf-feed.mjs` 會連打
  MI_INDEX → `all_etf.txt` → etfDiv → TWT49U，第四個回 HTTP 307；再跑一次連 `mis.twse.com.tw`
  的 `all_etf.txt` 都回 502（內容是同一張錯誤頁），要等幾分鐘才解除。本機重產 ETF feed 的
  做法：先用 curl **隔 50 秒一個**把 MI_INDEX 與 TWT49U 抓下來，組成
  `{twse:<MI_INDEX>, tpex:null, exRights:{from,to,twse:<TWT49U>,tpex:<exDailyQ>},
  etfSplits:{from,to,TWTCAU,etfSplitRslt,etfRvsRslt}}` 餵給 `--bulk`，
  引擎自己就只剩兩個請求。CI 不受影響（除權息表由 market 引擎的 `--emit-bulk` 帶過去）。
  即使這樣 `all_etf.txt` 仍常回 502：引擎照樣寫出一份帶錯誤的 feed，隔三分鐘重跑到乾淨為止。

## 稅務估算：級距自動抓，其餘人工

**課稅級距是自動的。** 來源是**台北國稅局「適用稅率」頁**
（`ntbt.gov.tw/multiplehtml/1b82b380e1a34de9afd204d39b007db2`），那是**真正的 HTML
表格**，逐年列出級距／稅率／累進差額，年度標籤就在表格前（`► 115年度累進稅率：`）。
不要再去解財政部公告的 PDF 附件——當初就是誤以為只有 PDF 才留成人工。

**寫入前必須通過定義性驗證**（`validateBrackets`）：在每個級距交界處，
`qd[i] === qd[i-1] + upTo[i-1] × (rate[i] − rate[i-1])` 必須成立。
累進差額抄錯一位肉眼看不出來、稅卻全錯，這條是自動寫入的唯一許可證。

決策順序（`update-tax-params.mjs`）：
- 現存與線上一致 → 不寫入（避免每天產生無意義 diff）
- 現存未通過驗證 → **用線上值修好它**（早期版本會「保護」壞存檔並 exit 0，是錯的）
- 兩份都通過驗證卻不一致 → 不猜，exit 1 交人裁決
- 修不好 → exit 1 大聲失敗

**`data/tax-params.json` 的 `note` 一度是假的**（修於 2026-09-17）：它寫著
「只偵測是否過期，永不改寫這裡的稅率」，而腳本其實會在通過 `validateBrackets` 之後
直接覆寫級距並蓋上 `bracketsSource`。那個欄位是下一個要動稅務數字的人唯一會讀到的
「哪些欄位歸誰管」，照它去理解會理解反。`etf-schema.test.js` 用**負面斷言**擋住那句
回來（`doesNotMatch(/永不改寫|只偵測是否過期|數字一律人工/)`）——負面斷言不會把整段
散文釘死，以後改字不會紅，但假宣稱回不來。

**commit 閘門不可以寫死年度。** `etf-schema.test.js` 原本斷言 `rocYear === 115`，而腳本每年元旦會自動
換年度——2027-01-01 起每一班都會被擋、整站停更（2026-12-23 抓到）。人工欄位核對到哪一年記在
`manualRocYear`，落後就由 `assessFreshness` 標過期；備援與資料檔不同年度時不逐欄比對。
找這類定時炸彈的做法：用 `--import` 一支把 `Date` 往後撥的模組跑全套測試（+12、+90 天）
（`frontend-smoke` 的「3 天未更新」那條會紅，那是 vm 裡的時鐘沒跟著撥，不是真的）。

**年底公告下一年度不等於過期**：116 年度在 2026-12-01 公告，115 要用到 12-31。提前核對的結果記在 `nextYear`
（`confirmed`／`pending`），`MOF_NEWS_URL` 是單一則公告、每年要換成新的那一則。

**仍為人工**：股利抵減率與上限、分開計稅率、免稅額／扣除額、二代健保、最低稅負。
這些不在該表格裡，各自附出處人工維護。

頁面內建 `TAX_FALLBACK` 備援（載不到 JSON 仍要能算）。
**兩份各改一邊就會給出不同稅額**，測試逐欄位鎖住一致，分叉會當場失敗。

其他要記得的事：
- **對居住者，國內 ETF 配息發放時不扣繳所得稅**，只扣二代健保；真正的稅是隔年 5 月
  申報的綜所稅。這兩件事不能混為一談。
- **ETF 配息組成（54C 國內股利／5A 國內利息／71 海外／76W 平準金）沒有任何可自動
  取得的來源**：TWSE `etfDiv` 與 TPEX 除權息預告表都只有金額，SITCA 公告頁是
  postback-only ASP.NET（有 `__VIEWSTATE`、初始載入 0 個 `<tr>`）。
  因此應稅比例只能**依標的性質推定**，每列都要標明理由。
- **名稱推定抓不到的標的靠 `etf-static.json` 的 `domesticRatio` 人工建表**，
  每筆必附 `domicileBasis`（判定依據）與 `domicileAsOf`。典型是 **00712 復華富時不動產**：
  前十大 78% 是美國 REITs，但中文譯名（安納利資本管理公司、AGNC投資公司…）
  讓名稱推定完全失效。**沒建表的標的不可寫入這個欄位**——前端靠 `null` 才會回退到
  推定，誤填 0 等於讓全市場配息變免稅。
- 有一條測試會**自動抓出「該建表卻沒建」**的標的（成分股 >70% 看起來是外國、
  名稱看不出來、且**真的有配息**）。不配息的標的產生不出應稅所得，不納入要求——
  否則會養出一張沒人維護得動的表（實測不加這個條件會一次要求建 20 檔）。
- **二代健保改革（年度結算制）已暫緩、尚未上路**（查證於 2026-07-30），
  現行仍是單筆 ≥ 2 萬 × 2.11%。
- 累進差額最容易抄錯且肉眼看不出來 → schema 測試用「在每個級距交界處兩式必須相等」
  的定義性檢查擋住。

## /coupon/：人工維護的 feed 之一

`data/coupons.json` **不由 CI 寫入**，是這個 repo 兩份人工維護的 feed 之一
（另一份是 `data/floats.json`，見下一節）。沒有 workflow 碰它，改它就是改 repo 內容。

**為什麼是人工的**（查證於 2026-09-03，不要再研究一次）：

- **政府開放資料這條路不存在**。實抓 data.gov.tw 全平台資料集清單（112,171 列），
  以 `優惠|折扣|振興|抵用|消費券|好禮` 掃描得 121 筆，**全部**是租稅優惠、優惠貸款、
  振興預算執行、公教特約商店——零筆零售折扣碼。
- **本地聯盟平台都沒有公開 API**：通路王 iChannels、AFFILIATES.one、蝦皮分潤計畫
  皆查無開發者文件。
- **國際聯盟平台有，但要帳號**：Rakuten Coupon Feed 端點是活的
  （`couponfeed.linksynergy.com/coupon`，無 token 實測回 `Access Denied Token ID Is
  Invalid or Not Approved`）、Awin 有 `POST /publisher/{id}/promotions` 文件。
  兩者都需通過廣告主逐一核准，且**台灣本地商家覆蓋率差**（momo、PChome 拿不到）。

**不可以爬的站**（robots.txt 實抓，這條是紅線）：

- `xincoupon.com` 明文 `Disallow` **`anthropic-ai`、`GPTBot`、`CCBot`、`Google-Extended`**
- `cardu.com.tw` 明文 `Disallow` **`ClaudeBot`**、`GPTBot`
- `momo` 禁 `/event/*` `/activity/*`；`foodpanda` 禁 `*/campaign/*`；Uber Eats 回 Cloudflare 403

**優惠碼一律不寫進資料檔，除非在官方頁上親眼看到。** foodpanda 官方 deals 頁的內容
停在 2026 年 1 月，網路上流傳的當月優惠碼**只存在於聯盟行銷站**。編一個看起來合理的碼
不會讓任何測試變紅，只會讓使用者到結帳頁才發現是假的——`coupon-schema.test.js`
因此要求每筆都有 `sourceUrl`（https）與 `verifiedAt`。

**誠實性是機器判準，不是自律**：來源連結夾帶聯盟追蹤參數會紅（頁面自稱不收推廣報酬）；
回饋型優惠必須明寫 `rebateBase`（折扣前/後）與 `capVerified`，查不到就填 `null`，
頁面會標成「未查證，以折後估算」；有 `cap` 就必須註明 `capPeriod`——
月上限拿來當單筆上限等於假設本月沒刷過，這件事要說出來。

**複查節奏**：信用卡回饋每季，且 6/30 與 12/31 前後強制複查（銀行權益換檔集中在這兩點）；
支付加碼每月 1 日；平台優惠碼週為單位、基本上維護不起所以不收。
`reviewedAt` 超過 21 天頁面轉警示色、60 天轉紅。
**`excludesGroups`**：國泰 CUBE 綁進第三方支付就不算指定消費，不能跟 pay 組相加；`bestCombo` 靠這個欄位互斥。
**沒有公告截止日的優惠，核對超過 60 天就不再列入試算**（`isUnconfirmed`）——它唯一的依據是
「核對那天還看得到」。街口那筆的來源網址是 7 月的活動頁，到 12 月仍被算成可用的折抵。

## 不要為了 UI 完整性製造不可驗證的連續數值

**這條是全站規則，不只 `/float/`。** 一個欄位空著很難看，於是拿手上有的數字乘一個
係數把它填滿——那種數字不會讓任何測試變紅，也不會有人在畫面上看出破綻，只會在
真正要用它的場合是錯的。**系統不知道就要說不知道，不是產生一個看起來精準的錯數字。**

`/float/` 的「沉入深度」是最典型的例子，判準寫在 `data/floats.json` 的 `depthPolicy`：

```
資料知道：                    資料不知道：
✓ 浮標標記制度                 ✗ 浮標實際外形
✓ 名義適配鉛重                 ✗ 各高度截面積
✓ 當前總負載                   ✗ 浸沒體積函數
✓ 餘浮力                       ✗ 個別型號實測吃水曲線

所以可以回答「還差多少重量會完全沒入」，不能回答「現在沉入多少公分」。
```

阻擋按硬度排序（順序有意義，schema 測試釘住第一條與最後一條）：
1. 沒有該浮標的實際幾何／浮力曲線資料
2. 阿波是非等截面形狀，沒入體積與吃水深度不是固定線性關係
3. 標、鉛、母線與其他配件共同構成受力系統，浮標不是單獨受力的物體
4. 水體密度只是讓實際結果再偏移的環境變數——**不是**主要阻擋，別把它排前面

**超過完全沒入的臨界之後沒有平衡深度**：浮力已經到頂，多出來的重量沒有東西平衡它，
浮標會持續下沉；隨速度增加流體阻力增加，最終可能趨近終端速度——但那是速度不是深度，
而且一樣算不出來。「會沉」與「立刻等速」是兩件事，措辭不要混。

三道防線，缺一不可：
- `check-static-site.mjs` 的 **`FLOAT_DEPTH_CALCULATION_INVARIANT`**：用
  「下沉語彙 ＋ 數字 ＋ 長度單位」的正則擋住印在畫面上的假深度。
  改那條之前先跑一次反向測試（故意塞一個「沉入 3.2 cm」進去，它必須紅）。
- `float-page.test.js`：`helpers` 的名稱不得出現 `depth`／`submersion`／`draft`。
  靜態契約只擋得到字串，擋不到函式。
- `float-schema.test.js`：`depthPolicy.computable` 一旦被翻成 `true`，
  **每一列浮標都必須有可驗證的幾何資料**。要加深度就得先補資料，不能只加公式。

畫面上可以給的是重量那一側：餘浮力、距離完全沒入還差多少重量、浮力使用率（百分比）。
那些都是資料真的知道的東西。

## /float/：第二份人工維護的 feed

`data/floats.json` **不由 CI 寫入**（磯釣咬鉛與浮標號數的重量對照）。頁面是 `/float/`，
骨架照 `/coupon/`：fetch 一份 `data/` 底下的人工 feed、行內 script 緊貼 `</body>`、
純函式掛 `window.FloatApp.helpers`、`__FLOAT_SKIP_AUTO_INIT__` 擋自動初始化。
下面只記這一頁**額外**的規則。

- **`loadFromShot` 是這份資料的定義性檢查**（對應稅務那邊的「累進差額在級距交界處必須相等」）。
  浮標號數的意義就是「吃得下同名咬鉛」，所以 `floats[].loadGrams` 必須等於同名
  `shots[].grams`。兩張表分叉時肉眼完全看不出來，但配鉛試算給出的**每一個**數字都會是錯的。
  `float-schema.test.js` 逐列比對。只有負浮力標（`000`／`00`）與 `0` 號可以 `loadFromShot: null`。
- **feed 的網址不加 `?v=` 日期參數，而且 `/data/floats.json` 進了 `sw.js` 的 `PRECACHE`。**
  這跟 `/coupon/` 的做法不一樣，**不要「順手統一」**。`sw.js` 對 `/data/` 走 network-first，
  線上一定拿到最新的；加日期參數等於每天換一個 cache key，隔天在沒訊號的堤防上就整頁是空的。
  釣具規格一年動不了幾次，網址固定＋預載才是對的取捨。靜態契約用
  `assertNoMatch(/floats\.json\?/)` 釘住這件事。
- **`confidence` 有四個值，而且與 `variants[]` 正交。** `cross-checked`（≥2 個來源給同一個
  數字，測試會檢查 `sourceIds.length >= 2`）／`single-source`／`conflicting`（來源分歧）／
  `off-scale`。後兩者都**值留 `null`**、把看到的數字記進 `variants`、而且必須寫 `note`。
  廠牌差異走 `variants[]`，不塞進 confidence——「這個數字有多可信」與「別家給的是多少」
  是兩件事。
- **`off-scale` 與 `conflicting` 不一樣，別混用。** `conflicting` 是「多個來源互相吵架」；
  `off-scale` 是「**唯一**說話的那個來源，我們已經在同系列的別的級距上不採信他」。
  這個標籤**必須自己賺到**：測試要求那個來源真的在同系列的**其他 ≥3 列**被降級成
  `variants`，沒有那些紀錄就不准用——否則它會退化成「我不喜歡這個來源」的萬用藉口。
  現況只有 `G10` 是 `off-scale`：它的唯一來源 `jp-deraturi` 的 G 系在本表已有六級
  被降級且系統性偏輕，而同一個理由早就被用來拒絕該來源的 7B／8B。**那原本是資料內部
  的雙重標準**，2026-09-17 的審查抓出來的。
- **7B／8B 刻意留 `null`，而且已經找過三次了，不要再「補上」。** 目前有三組互不重疊的
  數字，沒有一組拿得到獨立佐證：2.70／3.20〜3.40（商品頁）、3.30／4.00（釣具教學頁）、
  4.50／5.00（部落格）。判法是**看級距接不接得上本表**——本表 B 到 6B 是
  +0.20／+0.20／+0.25／+0.65／+0.80，所以 2.70 接在 6B（2.65）之後只差 0.05 g，
  那個來源的 6B 顯然不是 2.65，兩套不能混用；3.30／4.00 那組（+0.65／+0.70）倒是接得上，
  但只有單一來源。三組都記進 `variants[]`，主值維持 `null`。
  `float-schema.test.js` 有一條專門釘住這件事。
- **來源給的是區間就記成區間**（`variants[].gramsRange`），不要折成中點。8B 的商品頁那組
  本來就是「3.20〜3.40」，折成 3.30 會憑空生出一個沒人講過的數字，而且剛好撞上另一個
  來源的 3.30——看起來像兩個來源互相佐證，實際上正好相反。`grams` 與 `gramsRange`
  二擇一，測試會擋同時寫兩個。
- **`seenVia` 記的是「這個來源是怎麼被讀到的」**，三個值代表三種可信程度：
  `search-summary`（從搜尋摘要讀到，沒開過原始頁）／`user-supplied`（使用者提供，
  本專案沒有自己確認過）／`opened`（人開過那一頁、在上面看到那些數字）。
  改成 `opened` 的判準就是最後那句——**HTTP 200 不算，字串比對命中也不算**。
  目前 18 筆：15 筆 `search-summary`（建表時的環境沒有對外連線）＋ 3 筆 `user-supplied`，
  `opened` 0 筆。這件事同時寫在 `verificationMethod`、渲染在頁面的鮮度列上、
  並由靜態契約釘住那句揭露。
- **`sources[].url` 可以是 `null`，但條件收得很緊。** 現場經驗沒有網址，它仍然是出處
  ——「沒出處的數字不准進表」這條不變式不該因此被繞過。`url` 為 `null` 時 `kind` 必須是
  `field-knowledge` 且 `seenVia` 必須是 `user-supplied`，畫面與複查報告上才看得出
  那是經驗而非文件。`float-source-audit.mjs` 的 `--fetch` 會跳過這種來源
  （對 `null` 發請求會直接丟例外），報告也不印空白網址。
- **配鉛是兩段的，不要只做咬鉛那一半。** 號數標用**相對應號數的鉛墜當主配重穿在母線上**
  （中通鉛／転環鉛），再用**子線的咬鉛微調**。門檻有出處：「5B 以內的阿波，阿波本身
  就是主配重，不額外使用鉛垂，僅在子線上夾上小咬鉛」——所以 `mainSinker.thresholdShot`
  是 `5B`，而且 `needsMainSinker()` 比的是**浮標號數的負荷**，不是差額。
  第一版漏了這條管道：`usableShots()` 不含 `go` **是對的**（那是子線咬鉛的清單），
  但當時除了它沒有第二個配重來源，結果 2 号標的 7.75 g 目標被湊成三顆 6B。
  門檻寫在資料裡而不是 JS 常數，才附得上出處；`float-schema.test.js` 有第二條定義性
  檢查釘住 `thresholdGrams === shots["5B"].grams`。
- **配鉛建議用窮舉而不是貪婪。** 這條刻度不是線性的（2B ＝ 0.75 g，不是 B 的兩倍），
  貪婪法會湊歪；候選只有十幾種、最多三顆，窮舉最準也夠快。主鉛那一段例外——
  它是「取最大的、不超過差額的號數」，因為現場就是照標的號數配。

- **資料裡給人看的文字，每一個欄位都必須被頁面讀到。** 沒被渲染的散文是死的，
  而且更糟——維護的人會以為自己在改畫面上的東西。2026-09-17 的審查一口氣找到六段
  （`scope`、`residualBuoyancy.emptyHookTarget` 與 `.note`、`mainSinker.note`、
  `depthPolicy.allowedWhen` 與 `.note`），全部沒有任何讀者看得到。
  `float-schema.test.js` 有一條**會自動抓新欄位**的檢查：走訪整份資料，凡是值為字串、
  長度 ≥12、且欄位名不在 `INTERNAL_FIELDS` 允許清單裡的，欄位名都必須出現在頁面的
  行內 script 中。新增一個給人看的欄位而忘了渲染就當場紅。要豁免就把欄位名加進
  那份清單並在旁邊寫理由。
- **三條資料健康度的閘門**（同樣是那次審查補的，先前都沒有測試）：
  相鄰級距比值必須落在 1.15〜1.60（`G10` 當初的 ×2.33 就是被這條抓到的，
  上限 1.60 是為了容得下 B 系 4B→5B 的 ×1.54）；標 `nominal` 的号数必須真的等於
  `parseFloat(label) × 3.75`（容差 0.01，擋「填了實測值卻還標 nominal」）；
  只靠單一來源的列不得超過三成（2026-09-19 實算 9/44 ＝ 20%——這個數字會隨資料變，
  別把它當成常數抄；這是防滑坡的粗閘門不是精確門檻）。
- **新增或修改這幾條檢查之前，先跑一次反向測試。** 不會咬人的檢查沒有價值，這一頁
  已經為此驗過兩輪：深度不變式（塞「沉入 3.2 cm」）、以及上面五條（把 G10 的值填回去、
  `off-scale` 指向沒被降級的來源、`nominal` 填實測值、塞一個跳級的值、加一段不渲染的
  文字）——五條全部確認會紅，改完再還原。

### 來源複查 `scripts/float-source-audit.mjs`

人工執行，把每個來源反查成「它撐著哪幾列、那幾列宣稱的數值是什麼」。
`--fetch` 會實際拓頁面、在純文字裡比對那些數字；`--only <id>` 只跑一個來源。
**它不寫任何檔案**，`seenVia` 一律人工改。

```
node scripts/float-source-audit.mjs                  離線清單（無網路也能跑）
node scripts/float-source-audit.mjs --fetch          實際拓頁面並比對數值
node scripts/float-source-audit.mjs --only tw-neio   只處理一個來源
```

**它刻意不進 `verify.sh` 與 CI**，理由同 `mobile-audit.html` 那條界線：

1. 它要打十幾個外站。CI 不該把別人的部落格當成自己綠燈的條件——那些站掛一天，
   這個 repo 就紅一天，而那跟本站的程式碼對不對無關。
2. 那些站對 GitHub runner IP 的行為跟家用網路不同（TWSE 就對 runner 回過 HTML 錯誤頁）。
   在 CI 量到的「被擋」是假訊號，會訓練人忽略紅燈。
3. 產出是「人接下來要去看哪幾頁」，不是布林值。自動化只能縮小範圍，不能替代閱讀。

但它的**純函式被 `backend/test/float-source-audit.test.js` 蓋著**（那支不碰網路），
所以邏輯仍有 CI 迴歸保護。也因此那支工具**必須有 isMain guard**——照
`seed-market-52w.mjs` 省略 guard 的話，`npm test` 的那行 import 會真的去打十幾個外站。

只有 `dead`（404／410）會 exit 1：連結真的沒了，該列從此沒有出處。`blocked`（403／429）
與 `unreachable`（5xx／網路錯誤）都不算失敗——部落格擋機器人是常態，人開得起來。
**注意**：如果你在有出口代理的環境跑，代理擋掉的網域也會回 403，工具會報成 `blocked`，
分不出是站方擋的還是代理擋的，也不該去分。

### 真機 smoke test（每次動這頁的版面都要跑）

`mobile-audit.html` 在 `pointer:coarse` 下綠燈**不等於**真機綠燈——CLAUDE.md 上面那節
已經記過一次：模擬給不出原生表單控制項的度量。這一頁有**四個 `<select>`**，正是踩過的那類。

1. 起 `.claude/launch.json` 的 `static-site`，手機開 `http://<區網 IP>:4173/float/`。
2. **四個 select 逐一量**：`#shotFamily`（咬鉛對照的系列篩選）、`#floatPick`、
   `#residualPick`、`#mainSinker`（配鉛試算）。要看三件事：高度真的 ≥44px；
   `appearance:none` 之後自己用兩道 `linear-gradient` 畫的箭頭有畫出來、而且沒壓到文字；
   點下去的命中區對得上。
3. `.step` 步進鈕（−／＋）的命中區、分頁列三顆 tab、來源清單那十幾條連結。
4. **320 與 375 兩個寬度都要看。** 橫捲只該發生在 `.table-wrap` 內，body 不可橫捲。
5. 走訪**三個分頁**都要量——切過去之前那些控制項是 `display:none`，整批會被當成不可見跳過。

## data/ 是 CI 寫的

**每一份會上線的 CI 產出都要有一支讀它的測試，而且要掛在該 workflow 的 commit 閘門上。**
這兩件事是分開的，少任何一邊都等於沒守：

| feed | artefact 測試 | commit 閘門 |
|---|---|---|
| `market-feed` / `etf-feed` / `etf-div-history` / `etf-holdings` / `etf-static` / `tax-params` | `etf-schema.test.js` | `update-market-feed.yml` |
| `market-52w` / `etf-returns` / `industry-map` / `risk-free` | `data-artifact-schema.test.js` | 同上 |
| `stock-risk-feed` | `stock-risk-schema.test.js` | `update-stock-risk-feed.yml` |

後兩列是 2026-09-17 才補的。在那之前那五份**沒有任何測試讀過**，而
`update-stock-risk-feed.yml` 根本沒有驗證步驟、直接 `git add` → `commit` → `push`。
容易誤判的兩點：`etf-returns.test.js`／`risk-free.test.js`／`industry-map.test.js` 測的是
**解析器**不是產出的檔案；`frontend-smoke.test.js` 雖然出現 `stock-risk-feed.json`
這個字串，餵給頁面的是**合成 fixture**。

斷言優先寫**定義性檢查**而不是形狀檢查——形狀對但數字錯的檔案照樣會上線。
這個 feed 的定義性檢查是「`hi52`/`lo52` 必須等於該代碼所有月桶的極值」
（同稅務那條「累進差額在級距交界處必須相等」）。
門檻值要**從產生腳本 import**，不要在測試裡另外編一個數字：實測我寫死 360 天
擋掉了合法的 009809（349 天），而管線自己的規則是 `MIN_SPAN_DAYS = 330`。



`data/*.json` 由 Actions 自動 commit。本機重跑工具後要 push 之前先 `git pull --rebase`，
CI 的 commit 只動 `data/`，通常不衝突。feed 是 minified（`market-52w.json` 640KB），
壞掉時肉眼看不出來——靠 schema 測試擋。

## Cloudflare Workers

`weather-proxy/`（天氣）與 `backend/`（stock-risk）各是一個 Worker，
由 `deploy-weather-proxy.yml` / `deploy-stock-risk-worker.yml` 部署。
**API key 走 Worker secret，永遠不進頁面、不進 repo。** 靜態契約會檢查這件事。

## `/subtitle/`：全站唯一帶第三方函式庫的頁面

瀏覽器端 Whisper，影音檔全程留在本機。這一頁打破了「頁面是自足的單一 index.html」的慣例，
理由都寫在下面，**不要憑直覺把它改回去**。

- **`subtitle/vendor/` 是 36.67 MB 的自帶二進位檔**（transformers.min.js 0.53 + opencc-full.js 1.14
  + ORT 的 `asyncify.wasm` 22.48 + `simd-threaded.wasm` 12.34）。為什麼不用 CDN：transformers.js
  預設把 ORT 的 wasm 指向 **jsDelivr 上的 `onnxruntime-web@1.26.0-dev.20260416-b7804b056c`**
  ——一個 dev 版號。釘在那上面等於把整頁的存亡交給別人的 npm tag，而且斷網就沒了。
  兩支 wasm 的分支條件（Safari 走非 asyncify 版）是照抄 transformers.js 自己的判斷。
- **推 `vendor/` 會被 GitHub Push Protection 擋下，那是誤判，不要去改 vendor 檔。**
  `transformers.min.js` 裡有一句錯誤訊息寫著
  `word-level timestamps not available. See https://gist.github.com/hollance/<32 位 hex>`
  ——**Gist ID 與 Mistral API key 都是 32 位英數，格式撞車**，secret scanning 因此把它
  判成「Mistral AI API Key」，push 被 GH013 拒絕。查證方法：那個字串出現在 URL 的
  **路徑位置**，而且 HEAD 那個 gist 回 200（真的存在，內容就是 Whisper word-level
  timestamps 的說明）。解法是在被拒訊息裡附的 unblock 連結上放行一次；改檔案把字串
  拿掉的話，這份 vendor 就不再等同上游發行版，下次更新對不起來。
- **`.gitignore` 的 `vendor` 一度把整個 `subtitle/vendor/` 擋掉**，而靜態契約 `mustExist`
  那 6 個檔——commit 上去 Site check 必紅。已改成 `/vendor/` 只擋 repo 根目錄。
  注意這種情況**救不回來**：父目錄被 ignore 時 git 不會走進去，`!subtitle/vendor/**`
  無效。另外 `.gitattributes` 標了 `subtitle/vendor/** binary`，因為本機
  `core.autocrlf=true`，沒有理由賭 git 的啟發式會判對 22 MB 的 wasm 不該做行尾轉換。
- **模型不可能自帶**：turbo 的 `encoder_model_q4.onnx` 單檔 405 MB > GitHub 單檔 100 MB 上限。
  模型固定從 HF CDN 首次下載（q4 合計約 724 MiB），之後由 transformers.js 存進 Cache Storage。
  **所以「離線」的正確說法是「第一次之後可離線」**，頁面上必須講清楚，靜態契約有釘。
- **不要引入 `coi-serviceworker`。** WebGPU **不需要**跨來源隔離（W3C 規格、MDN WebGPU、
  MDN COEP 的依賴清單、ORT 的 WebGPU EP 文件、transformers.js 的 `'gpu' in navigator` 判斷，
  五方一致）。需要 COOP/COEP 的只有 WASM 後端的多執行緒，GitHub Pages 給不了，所以沒有
  WebGPU 的機器就是單執行緒、就是慢。網路上宣稱「WebGPU 也需要 SharedArrayBuffer」的
  部落格是錯的。
- **改了 `subtitle/worker.js` 或 `vendor/` 就必須 bump `sw.js` 的 `VERSION`。** 這兩者走
  service worker 的 **cache-first** 分支，回訪使用者會拿到舊檔且沒有任何徵兆。
  **本機開發也一樣**——實測改完 worker 重新整理，端出來的仍是舊版，連
  `fetch(url, { cache: 'reload' })` 都繞不過（SW 的 fetch handler 一律攔截）。
  本機要驗新版就先 `getRegistrations()` 逐一 `unregister()` 並 `caches.delete('bjkw-<VERSION>')`。
  這個坑會讓你以為「改了沒效果」而去改錯地方。
- **`vendor/` 刻意不進 `sw.js` 的 `PRECACHE`**：那會讓每個只想看 `/stocks/` 的訪客先吞 36 MB。
  它走既有的 cache-first 靜態資產分支，真的開這頁時才進快取。
- **主 script 是 classic、緊貼 `</body>`**，ESM 全部關在 `subtitle/worker.js`。這不是風格問題：
  `backend/test/*.test.js` 用 `<script>` 那條正則抽行內程式進 `vm`，改成 `type="module"`
  整批測試會抓不到。純函式掛 `window.SubtitleApp.helpers`，`__SUBTITLE_SKIP_AUTO_INIT__` 擋自動初始化。
- **這頁只能聽寫，不能翻譯。** 這是 Whisper 的能力邊界，不是實作沒做完。
  實測（2026-09-03，同一段 7 秒日文音檔、turbo）：

  | 設定 | 輸出 |
  |---|---|
  | 指定中文 | 森永的美味牛乳是濃烈青色的牛乳瓶 **和尚在一切的泡河** |
  | 指定日文 | 森永のおいしい牛乳は濃い青色に…（正確） |
  | 不指定（自動偵測） | The delicious牛乳 is a very dark green green wine… |
  | `task:'translate'` | 仍是日文——連官方說的「只翻成英文」都沒發生 |

  對非該語言的音檔硬指定語言，Whisper 會逐音硬套成目標語言的字；長音檔（尤其唱歌）
  還會漂回原語言。**要真的做日文→繁中，得再串一個翻譯模型**（NLLB-200-distilled-600M
  原生支援 `zho_Hant`，q8 約 853 MB；`Xenova/opus-mt-ja-zh` 不存在，只有 `opus-mt-en-zh`）。
- **夾雜語言的行為不穩定，這是設計「輸出→翻譯」那個選項的理由。** 實測同樣是「指定中文
  的中英夾雜錄音」：31.8 秒那段拿到 11 句、英文段照實轉成英文；換一段 18.4 秒的素材重跑，
  英文整段消失。頁面上不可以寫成「夾雜英文不必特別處理」——那是單次結果推出來的錯結論。
- **翻譯是第二個模型，預設關閉。** `Xenova/nllb-200-distilled-600M`（q8，encoder 399.7 MB
  ＋ decoder 453.5 MB），目標語言直接用 `zho_Hant`，不必先出簡體再轉。
  - **兩個模型不能同時常駐**：實測在同一個分頁先後建立 Whisper 與 NLLB 的推論工作階段會
    `std::bad_alloc`。所以 `ensureTranslator()` 先 `dispose()` 辨識器、`ensureTranscriber()`
    也要反向 `dispose()` 翻譯器，缺一邊第二次跑就爆。
  - **要逐句翻，不能整段翻**：長句會掉半句（`"Mr. Quilter is the apostle of the middle
    classes, and we are glad to welcome his gospel."` 只回「我們很高興迎接他的福音」，
    放寬 `max_new_tokens` 沒有用）。Whisper 切出的字幕句夠短，逐句翻反而完整。
  - **src_lang 要逐句用字形判斷**（`nllbSourceLanguage()`），不能整批套使用者選的語音語言
    ——同一批 cue 本來就可能混著兩種語言。已經是中文的句子回 `null`，交給 opencc 就好。
  - 實測成本：翻譯模型載入 81 秒、每句約 5 秒；7 秒的日文檔跑完整條（辨識＋換模型＋翻譯）
    共 2 分 10 秒。品質是 NLLB-600M q8 的水準：意思大致對、用詞生硬。
- **語言預設是中文，不是自動偵測。** 實測同一段中文音檔不指定語言時，Whisper 會自行
  把任務判成翻譯、輸出英文（`"If he doesn't want to give a date,"`）——主要用途當場壞掉。
  自動偵測留在選單裡供人選，但**不可以當預設**，靜態契約與測試都釘住了這件事。
- **Whisper 的中文輸出是簡繁混雜的**，不是設定 `language` 就會出繁體。一定要用
  `opencc-js` 的 `{ from: 'cn', to: 'twp' }` 事後轉（twp 連詞彙一起換：视频→影片、鼠标→滑鼠）。
  實測 `language: 'zh'` 這個兩字母代碼**會**被接受（官方文件只示範過 `'french'` 這種全名）。
- **簡繁轉換不可以無條件套，而且刻意放在主執行緒。** 日文有自己的漢字體系，
  `cn→twp` 會把日文句子裡的漢字換成台灣用語，得到既不是日文也不是中文的東西；韓文同理。
  判準是 `needsTraditionalConversion()`：有漢字、且沒有假名或諺文。它放在頁面的行內
  script 而不是 worker，是因為 worker 匯入 ESM、`vm` 測不到，而這條判斷值得被測試釘住。
  opencc 的字典 1.14 MB，改成只在真的需要轉時才 `import()`。
- **`return_timestamps: true` 回來的 `timestamp[1]` 可能是 `null`**，而且模型會給出超過音檔長度
  的時間、零長度區間、甚至回頭比前一句還早的 start。`normalizeChunks` 專門處理這四種髒資料，
  改它之前先看 `backend/test/subtitle-page.test.js`。
- **實測數字**（2026-09-03，AMD RDNA-2 桌機、WebGPU、turbo q4）：首次下載到「模型就緒」
  **51 秒**；**第一次辨識會多花約 20 秒做 WebGPU shader 編譯**——同一個 8.21 秒音檔冷跑 27 秒、
  暖跑 3.4 秒。暖機後 37.1 秒的中文音檔跑 9.9 秒（約 3.7 倍即時）。冷跑那 20 秒沒有任何進度
  提示，看起來就像當掉，之後要動這頁的話這是第一個該補的東西。
- **匯出時 `URL.revokeObjectURL` 不能緊接在 `link.click()` 後面**同步呼叫——會安靜地取消掉
  自己剛觸發的下載，按了沒反應而且主控台沒有任何訊息。
- 本機預覽用 `.claude/launch.json` 的 `static-site`（`node -e` 的極簡靜態伺服器，
  有 `.wasm` / `.mjs` 的 MIME 對應；用 `python -m http.server` 之類的東西發不對 wasm 型別）。

## `/convert/`：萬用轉檔台

瀏覽器端轉檔，檔案全程留在本機。骨架照抄 `/subtitle/`（classic 行內 script 緊貼
`</body>`、純函式掛 `window.ConvertApp.helpers`、`__CONVERT_SKIP_AUTO_INIT__` 擋自動初始化、
vendor 自帶且不進 `sw.js` 的 `PRECACHE`）。下面只記這一頁**額外**踩到的坑。

- **`convert/vendor/` 是 10.45 MB（逐檔加總；`du -sh` 會報 11 MB，那是區塊配置量），
  且全部按需 `import()`／`<script src>`**，所以
  `check-static-site.mjs` 掃 href/src 的迴圈一個都看不到——已在 `mustExist` 逐檔點名。
  加新函式庫要同步加，否則 pages-deploy 漏檔時 Site check 仍會綠。
- **pdf.js 的 `page.render()` 預設用 requestAnimationFrame 分批畫。使用者一切到別的
  分頁，rAF 就不再觸發，render 的 promise 永遠不 resolve**——畫面停在「第 1 頁 0/N」，
  主控台一個字都沒有。實測 pdf.js 6.3.289 在 `document.hidden` 時 display intent 逾時、
  `intent: "print"` 14 ms 完成。這頁固定用 `intent: "print"`（語意上也對：要的就是列印結果）。
  `useRequestAnimationFrame: false` **沒有用**，實測照樣卡死。
- **pdf.js 6 的 `PDFDocumentProxy` 沒有 `destroy()`**，要關的是 `pdf.loadingTask.destroy()`。
  照舊版寫 `pdf.destroy()` 會在**每一批的最後一步**丟 `is not a function`，把整批已經
  轉好的結果一起吃掉。
- **vendor 的載入順序有兩條硬相依**：`docx-preview.min.js` 前要先有全域 `JSZip`；
  `UTIF.js` 在自己的 IIFE 執行期就讀 `self.pako`，`pako.min.js` 一定要先載。
  兩者失敗時都不報錯，只是 `undefined`。
- **`docx-preview` 的全域名稱是 `docx`**，跟 dolanmiu 的 `docx` 套件撞名。目前不衝突是
  因為後者走 `import()` 不掛全域；把它換成 UMD 版就會對撞。
- **`canvas.toBlob` 對不支援的 type 會安靜地退回 PNG**（給你一個 `.webp` 副檔名配
  PNG 內容）。`canvasToBlob()` 因此比對 `blob.type`，對不上就丟錯。
- **AVIF 只能讀不能寫**：至今沒有瀏覽器能用 canvas 編碼 AVIF。頁面明講，靜態契約釘住。
- **DOCX→PDF 是 docx-preview 排版 → html2canvas 拍照 → pdf-lib 拼頁，輸出是圖片頁。**
  實測產出的 A4 頁 `getTextContent()` 回 0 個 item——「文字不可選取」是事實不是免責。
  要可選取的 PDF 只能走 DOCX→HTML 再讓使用者自己列印。
- **CSV 沒有自述編碼**，台灣的 Big5 檔用 UTF-8 讀會整片亂碼。頁面給編碼選單
  （`TextDecoder('big5')` 瀏覽器原生支援），輸出的 CSV 一律補 UTF-8 BOM。
- **丟入 → 先選格式 → 點了才轉、轉完即下載（2026-09-14 改版，同日改過一次）。**
  第一版是丟入就自動轉並下載，使用者當天退回：「應該要先讓我選格式後再下載」。
  所以 `addFiles()` **只判斷格式、列出 chips，不呼叫 `run()`**（測試用 `doesNotMatch` 釘住）；
  建議的那顆只掛「建議」小標，沒有任何一顆是亮的——亮著會讓人以為已經在轉了。
  點 chip → `run()` → 成功後 `deliver()`：一個結果直接 `<a download>` click，
  **多個結果走一個 zip**（瀏覽器對一次觸發多個下載會擋，使用者也不想按十次允許）。
  清單裡每列的「下載」是被擋掉時的退路。
- **輸出格式的 chips 只是 `#targetSelect` 的視覺**：state 仍在那個（`.sr-only`）`<select>`，
  `run()`/`renderLimits()`/`syncOptions()` 全讀它，chip 點下去只是改值、dispatch change、跑。
  `#runBtn` 也還在（隱藏），因為 `run()` 的 finally 用它的 `disabled` 當「可不可以跑」的旗標。
- **拖放綁在 `document`，不是那個框**：丟到頁面任何地方都算，用 `dragDepth` 計數處理
  dragenter/dragleave 的巢狀觸發。**已經有一批轉完再丟＝換一批**（`replace = results.length > 0`），
  跟 `<input type=file>` 的 change 語意對齊；還沒轉過就丟第二次才是加選。
  拖放區是 `<label for="fileInput">`，整塊可點；丟入後加 `.filled` 縮起來，拖曳中再以 `.hot` 暫時露出。
- **說明收在頁尾的 `<details class="about">`**。五個被靜態契約釘住的揭露字串在裡面，
  逐字搬移不改；hero 的 lead 另外再講一次「全部運算都在瀏覽器完成，檔案不會離開這台裝置」
  讓首屏也看得到。
- **一批只處理同一種來源格式**：混合時直接停下來說「無法決定輸出」，不猜。
- **SVG 的尺寸要自己讀，不能信 `<img>` 的 `naturalWidth`**（2026-09-15 審查抓到）：
  沒寫 width/height 的 SVG，Chrome 給的是 300×150（CSS 替換元素預設），不是 0，
  所以 `naturalWidth || 1024` 永遠走不到 1024——頁面上「以 1024px 寬繪製」那句當時是假的。
  現在 `svgIntrinsicSize()` 用 DOMParser 讀 width/height，沒有就照 viewBox 比例配 1024 寬。
  另外拖進來的 `.svg` 檔 `File.type` 可能是空字串（看作業系統），`<img>` 對沒有
  `image/svg+xml` 型別的 blob 直接 onerror——餵 `<img>` 前一律重新包一層型別。
- **審查驅動**：`scripts/` 不留檔，但 2026-09-15 那份 66 條的矩陣（每種來源 × 每種輸出，
  驗魔術位元組、尺寸、頁數、旋轉角、文字內容、BOM、Big5、邊界錯誤訊息）的結果記在
  `convert/AUDIT.md`。改任何轉檔器都照那張表重跑一次。
- **heic-to 是 LGPL-3.0**（內含 libheif wasm），全 repo 唯一的 LGPL 相依。以獨立檔案、
  不修改、附授權聲明分發是合規的；**不要對那個檔動手**（連刪 sourcemap 註解都不要）。
- **不做影音**：`@ffmpeg/core` 單執行緒版 unpacked 61.69 MB，而 GitHub Pages 送不出
  COOP/COEP，多執行緒在這裡開不起來。UI 上沒有假裝支援。
- vendor 的版本與來源網址記在 `convert/vendor/SOURCES.md`。

## `/sky/`：相機 + 感測器的天體辨識

`sky/lib/*.mjs` 是**原生 ESM，由 `node --test` 直接 import**，不走 `vm` 抽行內 script
那條路——天文公式需要密集數值測試，值得為它換掉那個 hack。頁面主 script 仍是 classic、
緊貼 `</body>`（`window.SkyApp.helpers`、`__SKY_SKIP_AUTO_INIT__`），數學庫用 `import()`
動態載入，那正是 `/convert/` 載 vendor 的做法。代價：`check-static-site.mjs` 掃 href/src
看不到動態 import，`sky/lib/*.mjs` 與 `sky/data/*.json` 已在 `mustExist` 逐檔點名，
加新模組要同步加。

完整規格與所有量測數字在 `sky/DESIGN.md`。下面只記會害人重做一次的事。

- **權威天文資料來源在這個環境全部連不到**（實測 2026-09-08）：CDS/VizieR、HEASARC、
  IAU 官方星名表、NOAA 磁偏角計算器都是連線被拒，Harvard TDC 回 403。唯一通得過的是
  `raw.githubusercontent.com`。**不要再花時間試那些網域。** 星表因此走
  `brettonw/YaleBrightStarCatalog` 鏡像（底層 BSC5 公有領域、鏡像轉換腳本 MIT）。
  刻意不用 HYG-Database：它是 CC BY-SA 4.0，會讓這個 repo 出現第一份帶分享相同條款的資料。
- **驗證用「不出貨的 oracle」**：天文算式對 pyerfa（IAU SOFA 的直譯版），星表對 HYG。
  兩者都在 repo 外的 venv／只在本機串流比對，**一個位元組都不進 repo**。這個模式正好
  繞開前面「手機版量測」那節列的三條成本（`backend/` 沒有 lockfile、CI 沒有 `npm install`、
  CI 不該假設執行環境）。實測殘差：GMST 對 `erfa.gmst82` 跨 60 年最大 0.00016 角秒、
  歲差係數對 `erfa.prec76` 差 0.000000000 角秒、星表位置對 HYG 中位 0.59 角秒。
- **沒有權威來源可對時，驗的是結構不變量而不是記憶中的數字**：最亮五顆的順序、
  Polaris 距北天極 0.736 度、六個星等分箱的累積數、log N 斜率、HR 不重複。
  同一組檢查**同時**是 `build-sky-catalog.mjs` 的寫入閘門與 `sky-catalog.test.js` 的斷言，
  照 `update-tax-params.mjs` 的模式——5,080 個數字壞掉時肉眼看不出來。
  字串也在閘門裡（不得含 HTML 特殊字元），因為頁面把名稱插進 `innerHTML`。
- **k-d tree 實測輸給線性掃描，不要「優化」回去。** 5,080 顆、10 度視野：線性 0.0071 ms、
  k-d 0.0036 ms；但 30 度視野是線性 0.0124 ms vs k-d 0.0176 ms，60 度是 0.0242 vs 0.0543
  ——遍歷開銷超過省下的比較。線性掃描已經是 5 ms 預算的 1/700。掃描比的是三維點積不是
  角距：整趟只有乘加、沒有三角函數，而且 0/360 接縫在向量空間裡根本不存在。
- **`acos` 在引數趨近 1 時是壞掉的量尺。** 量兩個近乎平行的向量夾角要用弦長
  （`2·asin(|u−v|/2)`）。用 `acos(點積)` 量到的是 2e-6 度的**底噪**，真正的誤差是 9e-14
  ——驗基底重建時踩過一次，差點誤判成公式有錯。`angles.mjs` 的 `angularSeparation`
  用 haversine 是同一個理由。
- **相機的視野角沒有任何標準介面問得到。** MediaStream 沒有這個欄位，也沒有跨瀏覽器的
  方法問得到焦距。預設 65 度只是起始值，頁面給滑桿讓使用者校正並存進 localStorage。
- **磁偏角沒有修正**（NOAA 計算器被擋、查不到可引用來源）。`geomag.mjs` 只有介面，
  查表回 `null`——**不可以用 0 代替未知**，那會讓畫面自信地指錯方向，同 `domesticRatio`
  那條紅線。畫面上的方位角是磁北的，靜態契約釘住頁面必須說出這件事，
  也釘住視野角拿不到那條。
- **天頂的萬向鎖是虛驚，不要改成四元數。** 平滑 (方位角, 仰角, roll) 在天頂的相機軸誤差
  0.616 度、平滑方向向量 0.578 度；畫面上方的最大轉速天頂 7.2°/s vs 低空 3.4°/s。
  方位角的誤差會被 cos(仰角) 壓掉。而且那三個角**無損保留完整姿態**
  （重建基底對旋轉矩陣最大差 9e-14 度，30 萬組隨機姿態）。
- **`deviceorientation` 的三個角都可能是 null，不是只有 alpha。** 少擋一個，座標轉換就
  丟例外，而那個例外是在 requestAnimationFrame 的回呼裡丟的——**迴圈停止排程、畫面凍結、
  相機還亮著、狀態列卻寫著「就緒」**。`readOrientationEvent()` 整筆丟掉缺角度的事件，
  `frame()` 另外包 try/catch 把錯誤寫上畫面並重新啟用開始鈕。
- **`DeviceMotionEvent.rotationRate` 的欄位沿用 alpha/beta/gamma 這三個名字，但它們是繞
  z/x/y 的角速度**，與 `deviceorientation` 的角同名不同軸。照名字對接會把三軸接錯，
  而且只表現成「轉起來怪怪的」，不會有任何錯誤訊息。
- **`screen.orientation.angle` 不進方位角的換算**：後鏡頭光軸恆為裝置 −z，螢幕內容怎麼轉
  都不會改變它。螢幕角度影響的只有 roll（世界的上方落在畫面的哪個方向）。
- **α 與方位角轉向相反**：α 繞天頂逆時針量、方位角順時針為正，直立時 `az = 360 − α`。
  直接拿 alpha 當方位角，畫面會左右相反。
- **互補濾波的權重必須是 `exp(−dt/τ)` 而不是常數**：感測器回呼的間隔本來就不規則，
  寫死 0.98 會讓平滑程度隨幀率漂移。
- **iOS 的感測器授權必須在使用者手勢的呼叫堆疊裡，排在任何 `await` 之前。**
  實測 2026-09-09 真機：`start()` 先 `await` 了載入函式庫、星表與 `getUserMedia`，
  輪到 `DeviceOrientationEvent.requestPermission()` 時手勢已經被消耗掉，回
  `Requesting device orientation access requires a user gesture to prompt`
  ——**相機拿得到、方位權限當場失敗**，所以看起來像「相機好了但感測器壞了」。
  `requestMotionPermissions()` 同步呼叫方向與動作兩個 requestPermission（iOS 上是
  兩個分開的 API），之後才串載入流程。這個順序被靜態契約釘住：抽出 `start()` 的函式體、
  去掉行註解、比對 `requestMotionPermissions(` 與第一個 `.then(` 的位置。
  **去註解那一步是必要的**——第一版沒做，抓到的是解釋這條規則的註解裡的同名字樣，
  斷言永遠通過，反向測試當場抓到。
- **錯誤路徑要把相機關掉。** 授權失敗時相機還開著，錄影指示燈亮、預覽在跑，
  但覆蓋層沒有作用——看起來像成功了。`catch` 裡 `stopCamera()`。
- **版面是滿版取景器 + 右上角半透明面板**（2026-09-09 改）。三件事被靜態契約釘住，
  都是「桌機模擬綠燈、真機壞掉」的那一類：舞台是 `100dvh`、面板用
  `env(safe-area-inset-*)`、**畫布不得禁用平移手勢**。最後那條是滿版帶來的新坑
  ——畫布鋪滿第一屏之後禁用平移＝整頁捲不動，實測拖曳 `scrollY` 停在 0，
  改成 `manipulation` 才是 439，而且壞掉時沒有任何徵兆。
  **不走 Fullscreen API**：iPhone 的 Safari 不支援對一般元素呼叫 `requestFullscreen()`。
  **改這頁不必 bump `sw.js` 的 `VERSION`**：`/sky/` 是導覽、走 network-first。
- **星表的網址不加日期版本參數，重新產生星表時改用 bump `sw.js` 的 `VERSION`。**
  星表在 `/sky/data/` 底下、不是 `/data/`，走的是 cache-first 靜態資產分支，
  而且刻意沒進 `PRECACHE`。每天換一個 cache key ＝ 隔天必定 miss ＝ **沒訊號時整頁
  不能用**，而觀星正好發生在沒訊號的地方。實測：修之前「隔一天、沒訊號」是
  `FAIL: Failed to fetch`，修之後 ok。同 `/float/` 的 `floats.json` 那條。
  靜態契約釘的是**呼叫點**（`fetchImpl(CATALOG_URL,` 要逐字如此），不是檔名後面
  有沒有問號——網址是常數、問號在別處串上去，釘字面值那版永遠不會命中。
  **改 `sky/lib/*.mjs` 也要 bump `VERSION`**，理由同 `/subtitle/` 的 worker：cache-first。
- **中文星名是人工表 `sky/data/star-names-zh.json`**（第三份人工維護的 feed）。
  範圍是 Vmag ≤ 2.5 且有西方專名的 80 顆——疊加層最多顯 8 個標籤且挑最亮的，
  這個範圍就涵蓋畫面上真的會被標到的星。**不可以從 CC BY-SA 的來源抽**：
  Stellarium 的 chinese skyculture 授權正是當初否決 HYG 的同一個，只能當
  本機核對用的 oracle（`scripts/sky-name-audit.mjs`，不進 CI，理由同
  `float-source-audit.mjs`）。來源分歧的兩筆（侯／候、尾宿七／尾宿六）**值留 `null`**、
  畫面回退英文，照 `/float/` 7B／8B 的慣例。
- **中文星名的出處必須上畫面，不能只寫在資料檔裡。** 78 筆上線名稱全部標
  `cross-checked`，但兩個 `sourceIds` 是 `classical-xingguan`（作者既有認識、`url: null`、
  自述沒開過原書）與 `stellarium-cn`（CC BY-SA、僅核對未採用）——按這個 repo 自己的
  詞彙那不算兩個可引用的來源。資料檔的 `verificationMethod`／`licenceNote` 寫得很誠實，
  但那些字一度**一個都沒有上畫面**，而 `/float/` 的同類揭露是被契約釘住必須渲染的。
  現在的做法是**靜態句寫在 HTML（契約釘得到、JS 沒跑也看得到）＋ 會變動的數字由
  `catalog.namesZhMeta` 填進 `#starNamesNote`**（`describeStarNames()`）——頁面就不會
  跟資料檔分叉。`parseStarNamesZh` 的簽名**不要動**（`sky-star-names.test.js` 有 10 條
  靠它），metadata 走另一支 `parseStarNamesMeta`，而且一樣失敗軟著陸（回 `null` → 空字串）。
  `sky-star-names.test.js` 另有一條擋住那兩個誠實性欄位被靜靜刪掉，
  並釘住 `stellarium-cn` 的 `kind` 必須是 `cross-check-only`。
- **頁面上那句 iOS 權限說明曾經跟 `CLAUDE.md` 打架，DESIGN.md 還自己跟自己打架。**
  `sky/index.html` 到 2026-09-17 都還寫著「方向與動作的授權綁在單一份文件上，重新載入
  就是新的一份」——那正是真機推翻的那句。`sky/DESIGN.md` 的 790 節是錯的版本、
  853 節是更正後的版本。**更正一條斷言時要一起搜過頁面文案與 DESIGN.md**，
  只改 `CLAUDE.md` 不夠。契約現在用 `assertNoMatch` 擋住那句復活，並用 `assertMatch`
  釘住「只有相機會再問一次」。
- **月亮（Phase 5）走自己的路徑，不碰恆星那條。** `sky/lib/moon.mjs` 是 Meeus 47 的
  截斷 ELP，給的是**當日座標**，不可以再 precess（星表才需要，因為它是 J2000）。
  三件會害人重做的事：**(1) 站心視差不可省** —— 約 1 度，接近月亮視直徑的兩倍，
  省掉會讓使用者把視差當成方位偏差校進去；**(2) 星曆的時間引數要 TT 不是 UTC** ——
  差 69.184 秒 ＝ 38 角秒的系統性落後，實測就是「黃經固定偏 −38″ 而黃緯為零」；
  **(3) 月亮不能拿來校視野角** —— 視直徑在 65 度視野下只有 3.1 px，視野角差 10%
  才動 0.3 px，比用星圖圖案差約 30 倍。
- **拖月亮量到的偏移不是磁偏角**，是整條 heading 管線的觀測偏差（磁偏角 + 磁力計
  硬鐵軟鐵 + 融合殘差）。儲存鍵是 `bjkw-sky-heading-offset`，靜態契約擋住
  `declinationDeg` 這種命名，`geomag.mjs` 仍然回 `null`。同「不可以用 0 代替未知」那條紅線。
- **驗月亮的 oracle 只驗抄寫，不驗絕對精度**：`erfa.moon98` 實作的是同一套 Meeus 截斷
  （它自己的文件寫的），所以 0.83 角秒的殘差只代表 120 個係數沒抄錯。絕對精度要引
  ERFA 的數字（對 ELP/MPP02，RMS 2.9″、最差 18.3″）。站心那一段的基準值刻意改用
  `erfa.pvtob` 向量相減產生，方法不同才算獨立驗證。
- **`hidden` 屬性會被任何帶 class 的 display 宣告蓋掉**（`.btn` 是 `inline-flex`），
  元素照樣顯示且毫無徵兆。`/sky/` 已統一加 `[hidden]{display:none !important}`。
- **iOS 重整之後只有相機會重問，方向／動作權限跨重整仍然有效**（真機實測 2026-09-10）。
  **我先前在這裡寫的是「方向與相機都會重問」，那是錯的** —— 沒有 iOS 環境、憑
  「授權綁在 document 上」推理出來的，真機一測就推翻。這條差別不是雞毛蒜皮：
  **正是因為方向權限還在，回訪自動接續才成立**。
  Safari 網站設定把相機改成「允許」之後**系統對話框還會不會跳，仍未確認** ——
  上一輪測的是「還要不要按我們自己的按鈕」，那是兩件事，不要混為一談。
  位置那一個消得掉：夠新的座標就**完全不呼叫定位**（`FIX_REFRESH_AFTER_MS`
  30 分鐘）——只快取座標、照樣呼叫 `watchPosition` 是**不夠的**，呼叫本身就會跳提示，
  第一版就是這樣，用 CDP 假造 geolocation 才量出第二次載入仍呼叫了一次。
  `/weather/` 同一招（`bjkw-weather-last-fix`）。
- **回訪自動接續（`tryAutoResume`）**：成功開過一次才寫旗標
  （`bjkw-sky-autostart`，只認字串 `"1"`），之後再開就先默默試。
  **探測方式只有一種是合法的：掛監聽、看事件有沒有來。** 掛監聽本身不會跳任何提示；
  而 `requestPermission()` 在使用者手勢之外呼叫會丟 `NotAllowedError` 且是安靜地壞掉
  ——靜態契約釘住 `tryAutoResume()` 不得出現那個呼叫。
  **絕對不可以對初次訪客自動開相機**（沒有旗標就顯示按鈕），這條有測試守著。
  CDP 五個情境都實測過：沒旗標／方向收不到／相機被拒／全部順利／旗標是垃圾值。
  相機能不能在沒有手勢下拿到，**這個環境驗證不了**，失敗就回退成按鈕，不會更差。
- **量這種東西時，測試環境自己的隔離比被測程式更容易騙人。** 五個情境跑在同一個
  分頁時，情境 1 的 `setInterval` 汙染了情境 2，量出「方向收不到卻仍呼叫相機」的
  假 bug；單獨跑情境 2 是對的。改成**每個情境開一個新分頁**才穩定。
  另外 headless Chromium 在有人掛上 `deviceorientation` 監聽時會送**一筆三個角都是
  `null` 的事件**——`readOrientationEvent()` 本來就會整筆丟掉，所以探測不受影響，
  但看事件數會誤以為「有收到方向」。
- **`watchPosition` 一定要 `clearWatch`。** `/sky/` 原本連 watch id 都沒接住，頁面開著
  就持續定位——觀星時最不該發生的耗電，而且完全沒有徵兆。靜態契約釘住「有接住 id」
  與「有呼叫 clearWatch」。
- **右上角面板收合態是「一顆裸齒輪」，沒有外框。** 底色與邊框要**明確歸零**
  （`background:none;border:0`），不能只是「不寫」——這一頁有一條泛用的
  `details` 規則（0,0,1）帶著底色與邊框，`.hud` 一旦不宣告那條就贏回去，
  實測量到「面板背景 rgb(14,19,29)、邊框 1px」。沒了外框那圈對比也沒了，
  所以收合態的齒輪要自己上 `text-shadow` 才在白天的亮畫面上看得見。
- **齒輪用文字字元 `\2699` 畫，**
  **不可以用 SVG data URI**——SVG 需要 xmlns，那個網址會撞到本頁「body 內不得出現
  外部網址」的契約，同 `<select>` 箭頭那個坑。收合後沒有可見文字，所以 `<summary>`
  要帶 `aria-label`，契約也釘住 skip link 仍指得到控制項。
- **只改頁面 HTML（`/sky/`、`/weather/`）不必 bump `VERSION`**：兩者都是導覽、走
  network-first。要 bump 的是 `sky/lib/*.mjs` 那種 cache-first 的資產。
- **真機只驗過一次，而且是失敗的那次。** 觸控目標、疊加對不對得齊都還沒驗，
  逐項的檢查單與第一次的結果在 `sky/DESIGN.md` 末尾（版面與中文星名改版後共 16 項）。

## `/sonar/`：相機盯魚探螢幕的回波提醒

單一 `index.html`，沒有資料檔、沒有函式庫。骨架照 `/float/`：行內 classic script 緊貼
`</body>`、純函式掛 `window.SonarApp.helpers`、`__SONAR_SKIP_AUTO_INIT__` 擋自動初始化，
`backend/test/sonar-page.test.js` 用合成畫面驗（藍底／白底兩種調色盤、四種擺法、裝進深色外框）。

- **為什麼是相機看螢幕**：使用者的魚探是 Lowrance Eagle 7 TripleShot，Eagle 系列沒有
  NMEA 0183／NMEA 2000／乙太網路／無線輸出（操作手冊查證 2026-12-18），螢幕是唯一的出口。
- **只判斷「水層有強回波」，不判魚種、不判大小**，頁面與靜態契約都釘住。只支援 2D 聲納：
  DownScan 的結構跟魚同色會一直誤報，SideScan 的版面（新資料從上往下、橫軸是距離）根本不同。
- **自動偵測（使用者要求）**，每秒一次、經 `smoothDetection` 穩定。2026-12-18 改了四版，
  每一版都是被使用者的實機截圖推翻的：
  1. **找螢幕＝找框，不是找亮區**（`detectScreenRect`）。前三版都靠「亮度＋彩度」分亮暗，
     手機橫拿的兩張實機截圖一次推翻：晴天下黑框被曬成灰的（框跟天空黏在一起、歪掉），
     深藍調色盤的水層比外面反光的海面還暗（「找不到魚探螢幕」）。現在的做法：
     短邊約 100 格的格子、三個色版各取差分取最大（深藍對黑框只差在藍色版）→ 橫線／直線
     候選用**最長連續邊緣**排名（海面波紋邊緣多但短）→ 窮舉四條線拼成的矩形，
     分數＝四邊平均支撐 × **最弱那一邊** ×√面積 ×（0.5＋暗框邊數/8）。
     三道篩：至少兩邊外側是暗框（逐格比，「比內側暗」或「本身不到中位數一半」，LOWRANCE
     白字只佔一段）；**外框外緣不得超過一邊**（外側亮、內側一整條平平暗色＝那是外框的外緣）——
     少了這條會拼出「螢幕兩條邊＋外框外緣兩條邊」的框；裡面要有細節（≥4% 格子有邊緣），
     整塊平平的手或天空不是螢幕。**只要兩邊暗框是因為側掃截圖**（拍的是影片，外框是灰的、
     螢幕邊緣又是黑的），改成三邊那張就會被框成只有右半邊。
     框出來的通常是**聲納那一格本身**，右側調色盤選單有自己的分隔線、會被排除——那正好。
     代價：螢幕塞滿畫面找不到外框；全黑底調色盤的邊不明顯。
  2. **分深淺：捲動優先**。2D 畫面原生是深度往下、新資料在右、往左捲，所以捲動方向
     決定深淺方向（`detectScrollDir`：兩個軸、正負平移投票）：內容往左捲→海底在下、
     往上捲→海底在左、往右捲→海底在上、往下捲→海底在右。**這跟調色盤無關**。
     顏色與紋理（`detectDepthDir`）只在還沒看到捲動時用：先用「跟起點那一緣差多少」選軸，
     再用紋理（海底是顆粒狀）定哪端是深處，暖度只當備援，預設偏向「海底在下」。
     踩過的坑：比對邊顏色→被下緣藍色選單騙成「海底在上」；只看暖度→被右側彩色調色盤選單
     與白底調色盤深處的藍色弱回波騙成「海底在右」。**靜態色彩線索一定有反例**（合成的
     「水層有雜點、海底純色」那張紋理會判反），所以才改成捲動優先。優先順序：
     手動指定＞捲動＞顏色（`currentTarget`）。
  3. **最新資料那一緣也從捲動找**（`locateNewest`，標準方向圖上逐欄比對半秒前）：會捲的是
     聲納影像，刻度、A-scope、選單不會捲，自動排除。平移量用**投票**選，不能用整張平均誤差——
     合成影片裡不會捲的右側佔三成寬，平均下來壓過真正在捲的區域，第一版因此一直回 null。
     判讀條＝最新那一緣再往內 3%；還沒看到捲動時退回固定 12%。
  4. **側掃（SideScan）認得出來就停**（`looksLikeSideScan`：窄的暗水柱、緊貼兩側亮且相近）。
     實機截圖上把側掃當 2D、報過一個不存在的「2.6 m」。水柱的位置左右掃 0.3〜0.7
     （側掃旁邊常分割出海圖，框到整個螢幕時水柱在 37%–45%）；上下分（轉 90 度的側掃）只掃
     0.4〜0.6，而且兩側只看緊貼水柱的那一段——深藍 2D 的暗水層很寬，放寬會被當成側掃。
     門檻取自實機：側掃 水柱/兩側 0.29、對稱 0.97；被誤認的 2D 0.38、0.76 → 定在 0.35、0.7。
     DownScan 認不出來。
- **捲動判斷跟 1.5 秒前比**（`updateMotionDir`），魚探一個畫面寬捲二、三十秒，半秒只捲幾個像素、
  跟對位誤差一樣大。第一次定方向七票要四票；**定了之後十二票要十票才能換**（`voteDir`）——
  舊的七票四票會被晃動翻掉，合成的手持影片偶爾 1 秒內輪過三個方向。
- **2026-12-22 全面審查改的事**（量測腳本在本機 `/tmp/bench`，不進 repo；用有標準答案的合成畫面）：
  1. **每幀追蹤螢幕位移**（`edgeProfiles`／`estimateShift`）：找螢幕一秒以上才跑一次，中間靠四條邊的
     亮度剖面對位。上下晃 ±30 px 的影片，手動框時海底讀數由 5.9〜7.2 縮到 6.5〜6.9。
     手動框選也會跟著走。判讀的像素改從**原始影格**直接取、重取樣成長邊 400（`grabRoi`）——
     舊版從縮成 640 寬的整張圖裡切，橫拿實機截圖的聲納區只剩 142×94。
  2. **淺水時水與海底會對調**：背景色原本固定取上半部中位數，海底在 20〜25% 時中位數就是海底。
     `estimateBackground` 現在會看水面帶正下方有沒有一段平滑、不偏暖、跟中位數差很多的顏色。
     「不偏暖」不可拿掉：少了它，深色調色盤＋厚水面雜訊會把雜訊當成水（改的當下就踩到）。
  3. **二次回波**：硬底淺水會在兩倍深度多一條弱海底，舊版取「最後一段」＝水深報成兩倍，12 張全錯，
     而且淺水提醒剛好不會響。`findBottom(profile, strength)` 遇到 2／3 倍關係且上面那條比較強就取上面。
     靠「畫面最上緣＝0」，所以最淺刻度不是 0 時不套用。
  4. **門檻跟著對比度降**（`adaptiveThreshold`）：洗白到 60〜70% 時舊版海底與魚大半抓不到。
  5. **刻度數字用逐像素遮罩**（`updatePixelStatic`），不是整列。數字疊在捲動區上、判讀條會壓到，
     整列遮罩讓每個刻度旁邊都是盲區（合成影片 4.2 m 的魚就是這樣漏的）。整列那層保留當第二道。
  6. **提醒**：五幀三幀才報、冷卻用距離不用分格、暖機期不吃冷卻、同時多條一次報完。
  7. **沉默的失敗要講出來**：相機停格 3 秒、軌道被系統關掉、10 秒看不到螢幕都會用語音講。
  找螢幕加了分數上限剪枝（結果不變，快 1.5〜7 倍），鎖定後三秒一次；腳本時間 17% → 10%。
  歪斜 6 度以上框的準確度會掉（IoU 約 0.7），沒有做透視校正。
- **顏色很確定深度軸時，另一個軸的捲動票不算**（`colorAxisFrom`／`reconcileDir`）。聲納只沿
  時間軸捲，那條軸一定跟深度軸垂直；捲動投出另一個軸＝整個螢幕在鏡頭裡移動。實機截圖
  （2026-12-18，拍 YouTube 上手持拍攝的魚探）：顏色判對「海底在下」，捲動被畫面上下晃動
  騙成「海底在右」並蓋過顏色，判讀條跑到上緣、一次報出十一個假回波。「很確定」＝一軸
  ≥0.5 且另一軸 <0.25（五張實機截圖：直的 0.70／0.18、0.79／0.04、0.70／0；橫的 0／0.79；
  深藍那張 0.27／0.06 不算確定）。同一軸時捲動仍然優先（決定海底在上還是在下）。
  合成的晃動影片（上下晃 ±30 px、2.3 秒一週期）修之前左右輪流跳，修之後穩定在下。
- **海底＝合併過短縫之後的最後一段**（`findBottom`）。海底回波裡常夾一兩列淡的（底部數字、
  反光），不併的話最後一段從縫的下面才開始：同一張截圖海底約 6 m 報成 9.3 m。縫 ≤3% 高度就併。
  代價：緊貼海底只隔一兩列的魚會被算成海底上緣（那條魚本來就因為離底太近不報）。
- **手機橫拿時底部資訊列縮成左下角一塊**（`@media (orientation:landscape) and (max-height:540px)`）。
  原本整排橫跨、漸層蓋掉取景器下半部，橫拿截圖上魚探有一半被蓋住。
- 驗證素材（2026-12-18，全部只在本機、不進 repo）：使用者六張實機截圖（白底轉 90 度＋選單、
  影片裡的側掃＋天空、影片裡的白底 2D＋調色盤選單＋A-scope、橫拿白底＋曬灰的外框、橫拿深藍
  調色盤＋反光海面、直拿 YouTube 手持拍攝的白底 2D）；合成影片六段（轉 90 度＋刻度字；天空＋LOWRANCE 字＋刻度＋亂跳的
  A-scope＋調色盤選單；顏色會誤導的捲動畫面；橫拿手持抖動＋深藍調色盤；整個螢幕上下晃）。
  **截圖上有頁面自己畫的疊圖**（橘帶、藍線、標籤）會污染偵測——實際相機畫面沒有，
  拿截圖驗之前要先想到這件事（第二張截圖判不出方向就是被疊圖蓋到邊緣帶；橫拿那張的
  藍色框線本身被當成矩形框到）。做法：底部資訊列的漸層（0.82 不透明、從列頂往下 40% 漸入）
  可以反算回來；疊圖的四種顏色與白字用 `cv2.inpaint` 補掉。補完才拿來驗。
- **判讀條寬 6%**，位置見上面第 3 點。固定留邊的備援值是 12%：第一版貼邊 4%，
  實機截圖上正好壓在刻度數字那一排。
- **回波＝判讀條裡的 8 連通團塊**，面積門檻跟靈敏度走。第一版用「一列有幾成是回波」，
  小魚在 2D 上是細斜線、每列只佔一兩個像素，實機截圖上 13 ft 那幾個藍色記號整個漏掉。
  碰到水面帶的團塊不算（水面雜訊、斜拍被包進來的外框黑角——實機截圖上抓到過）。
- **固定不動的列用「哪幾列一直被回波團蓋到」累積**（`rowHits`→`updateStaticEma`）。用比例算的
  舊版壓不掉選單細字。開頭 25 幀 alpha 0.12（約 1 秒學會），之後 0.02（約 6 秒）；
  **開頭 2.5 秒暖機不出聲**。代價：停在船下不動的魚群報過一次之後不再報，頁面有寫。
- **深度是線性換算，前提是魚探量程固定**。量程不合理時 `rowToDepth` 回 `null`、不回 0。
  自動外框通常比聲納區大一點，所以有「用魚探顯示的水深校正」（倍數 0.5〜2 之外不收）。
- **取景器滿版用 `object-fit: cover`**（第一版是 contain＋手動框選）。點擊與疊圖都走 `coverRect`。
- **真機（手機實拍、反光、防水袋）還沒驗過**。

## `/split/`：整軌＋CUE 分成單曲 FLAC

骨架照 `/sky/`：頁面主 script 是 classic、緊貼 `</body>`（`window.SplitApp.helpers`、
`__SPLIT_SKIP_AUTO_INIT__`），編解碼庫是 `split/lib/*.mjs` 原生 ESM，`node --test` 直接 import；
分割跑在 `split/worker.mjs`（module worker）。lib 與 worker 都靠 `import()`／`new Worker()` 取用，
已在 `mustExist` 逐檔點名。**改了 lib 或 worker 就要 bump `sw.js` 的 `VERSION`**（cache-first）。

- **為什麼自己寫 FLAC 編解碼，不用 ffmpeg.wasm**：`/convert/` 那節記過，`@ffmpeg/core` 單執行緒版
  61.69 MB、多執行緒在 Pages 開不起來。整個 `split/lib/` 是幾十 KB、零相依。
- **無損的證據有兩條，畫面兩條都講**：(1) 每一首寫出後用同一個解碼器解回來比 MD5，不符就停；
  (2) 整條原檔的解碼結果對原檔 STREAMINFO 的 MD5——那是原編碼器寫的，所以它是解碼器的獨立錨點。
  `split-lib.test.js` 用 libFLAC 1.4.3（-8、-5、帶 CUESHEET）與 ffmpeg（compression 12、mid_side、
  exact rice）產生的三個參考檔釘住解碼器，檔在 `backend/test/fixtures/split/`。CI 沒有 `flac`，
  所以參考檔是 commit 進去的，不是測試時產生的。
- **重新編碼的檔案比原檔大一點**：固定預測＋最多 12 階 LPC、只用一種窗。真實音樂實測
  （2026-12-18，使用者的田馥甄《渺小》整軌，libFLAC 1.3.1 編的 289.4 MB）十首合計 290.1 MB，
  **大 0.23%**；合成測試素材上比 `flac -8` 大 1〜5%（合成訊號比真實音樂難壓）。
  頁面寫「通常大幾個百分比」，不要寫成「一樣大」。
  LPC 階數估計會漏掉低階，所以 `encodeSubframe` 另外實算 3 個候選階數（實測省 2.6 個百分點、
  慢約 30%）。
- **切點規則**＝foobar2000／EAC 預設：從 INDEX 01 起；軌間間隙（下一首 INDEX 00〜01）歸前一首；
  第一軌 INDEX 01 之前的音訊併進第一首。定義性檢查：全部單曲首尾相接＝原檔逐樣本（測試釘住）。
  多 FILE 的 CUE（每軌一檔）直接拒絕，不猜。
- **CUE 編碼判斷**：BOM → UTF-16 零位元組 → 嚴格 UTF-8 → Big5／GBK／Shift_JIS 用常用字表打分
  （錯的那種解出來多是罕用字）。頁面留手動選單，因為打分只是啟發式；換編碼會作廢已切好的檔
  （標籤是用舊曲名寫的），換檔名格式則只改名。
- **速度**（2026-12-18，這個雙核雲端容器的 headless Chrome）：10 分鐘合成整軌 20.5 秒；
  使用者那張 44:35 的真實整軌 92.8 秒（含逐首驗證），約 29 倍即時——頁面寫的「50 分鐘一到兩分鐘」
  由此而來。瀏覽器產出與 Node 跑同一套 lib 的產出逐位元組相同。手機沒量過。
- **真實 CUE 的形狀**：那張的 CUE 是 **GBK 編碼、內容卻是繁體字**（GBK 收得下繁體），偵測判對；
  而且 `REM GENRE/DATE/COMMENT` 寫在**每一首底下**而不是整張那層，所以 `buildTrackComments`
  讀 `track.rem` 優先、再退回整張的 `rem`、再退回原檔標籤。
- **真機沒驗過**：Android／iOS 上的記憶體上限（切好的檔都以 Blob 留在分頁裡）與 module worker
  行為都還沒在真手機上跑。

## `/weather/`：版面基線與已接受的取捨

**`0bbc64dd` 是這頁版面的穩定基線**（2026-09-24，經兩輪外部版面審查後定案）。
下面每一條都是量過之後的取捨，**不是待修的 bug**。之後動版面只針對新的具體問題；
遇到這幾條，先說它是已接受的取捨，不要主動再調——調其中一條會把另一條已解決的問題打開。

- **≥1280 三欄比例是 `1.1 / .8 / 1.0`（天氣／潮汐／海況）。** 三塊各自要的寬度實測是：
  逐時預報 7 格不橫捲約 546px、海況一列不斷行約 453px、潮汐 2×2 最少 270px。
  1440 寬時三欄合計只有 1305px，放不下三個。把潮汐壓到 284px 能讓前兩者都達標，
  但潮窗與潮況斷行、潮汐卡變高，天氣與海況下方各空出 167／288px——那正是使用者
  最早抱怨的「下方空白」。這組比例在 1440 空白合計 80px、逐時溢出 51px；
  1600 以上三欄共 1480px，全部放得下。**審查建議過 1.15/1/0.95，那會讓海況欄更窄，別照做。**
- **中欄潮汐固定 `repeat(2, …)`。** 原本的 `auto-fit, minmax(150px, 1fr)` 在窄欄會
  退成單欄，卡片高度暴增。
- **1440 寬時逐時預報橫捲約 51px 是接受的。** 不要為了消它去縮字或把間距壓到極限。
- **1920 寬時海況卡下方約 131px 空白是接受的。** 海況內容本來就比較少，不強制等高。
- **不用 `zoom`／`transform: scale` 整頁放大。** 試過（≥1840 `zoom:1.125`、≥2040
  `zoom:1.25`）後拿掉，改成**分層字級**：≥1280／≥1600 只放大決策結果、核心數值、
  第二層區塊標題；輔助資料維持、註記縮到 12px；第三、四層卡片（未來 3 天、測站、
  明後天）收掉陰影、底色降一階。
- **768–1279 是兩欄，排法是「天氣｜海況」並排，其餘各佔滿版一列。** 先前測站疊在
  海況下方，天氣卡旁邊空出 494px。
- **「未來 3 天」是 72 小時窗口，不是 3 個日曆日**，所以常跨到第 4 個日期
  （從 06:00 起算時是 24 格、最後一格是第 4 天的 03:00）。前三天標今天／明天／後天，
  **第 4 天不標**——不要為了看起來像 3 天而錯標日期。
- **`.hz-scroll` 設了 `scrollbar-width` 之後，Chrome 就不讀 `::-webkit-scrollbar` 的顏色**，
  會退回瀏覽器預設的淺色軌道。主題色要靠 `scrollbar-color`。

這頁**本機驗不到真資料**：Worker 的 CORS 只放行 `https://blackjw1212.github.io`，
從 `localhost` 打 proxy 會被擋、頁面只剩錯誤態。做法是在 Node 端（不受 CORS 限制）
把 proxy 的回應抓成 `weather/_fixtures/*.json`，頁面載入後 stub `window.fetch` 導到
那些檔，再手動呼叫 `loadAll()`。**要抓齊 22 個縣市的鄉鎮預報**——只抓一個縣市的話，
GPS 永遠只比對得到那個縣市的鄉鎮，「依定位挑海域」的前兩層根本測不到。
`_fixtures/` 測完一定要刪，不能 commit。

其他這頁特有、會害人重做的事：

- **陣風幾乎拿不到。** `O-A0001-001` 實測 876 站只有 39 站有 `PeakGustSpeed`，其餘是 `-99`，
  而且集中在北部與屏東。沒回報就不顯示，**不要去抓幾十公里外的站充數**（布袋最近的
  有陣風站是 76km 外的七美）。
- **不推估即時潮位。** 官方只給滿乾潮時刻與潮高，沒有連續潮位；頁面只說得出漲／退與
  距下個極值多久。同「不要為了 UI 完整性製造不可驗證的連續數值」那條。
- **警特報的「生效中」格式沒有實測過。** 接上時全台沒有任何特報、颱風只有一則已解除的
  舊資料。`W-C0033-001` 的 hazard 結構取自兩個獨立的開源客戶端
  （`kerkerj/cwa-weather`、`breezy-weather`），不是活資料。下一次有強風特報或颱風時要
  親眼看一次橫幅與初判降級。`W-C0033-001` 的類別**沒有「海上強風」**，只有陸上強風。
- **資料審查的做法（2026-11-03）**：用 vm 載入頁面真正的行內 script，對真實 fixture
  逐項比對頁面輸出與原始值。**同一份資料可能剛好掩蓋錯誤**——當天臺南全是 0% 與「晴」，
  比「值」全對；改比「取到的是哪個時段」才量出 48 個整點錯 16 個。找到的四類錯：
  - **地名要完全相等，不能 `includes`**：「南區」⊂「安南區」、「南區沿海」⊂「安南區沿海」
    （全台 489 個名稱只有這兩組）。舊版臺南市南區拿到的是安南區的預報。
  - **鄉鎮預報有兩種時間結構**：溫度、濕度、體感是 `DataTime` 逐時點；`3小時降雨機率`、
    `天氣現象` 是 `StartTime/EndTime` 區間，要取「包含該時刻」的那段，不是起點最近的。
    `parseForecast` 把區間結束時間記在 `FORECAST_INTERVAL_ENDS`（WeakMap），`nearestEntry` 據此分流。
  - **沿海預報是每 3 小時一筆**，列表要直接列預報時段、標該筆自己的時間；
    拿「現在 +2h」去找最近點會讓兩列同一筆資料標成不同時間。
  - **蒲福風級照氣象署表 0–17 級**（`BEAUFORT_MIN_MS`，出處
    `cwa.gov.tw/V8/C/K/Encyclopedia/nous/overview-09.txt`，該站擋腳本、瀏覽器開得到）。
- **O-A0001-001 的 `Now.Precipitation` 是「當日降水量」**（氣象署 `O-A0001-001.pdf`），
  特殊值 `T` 雨跡、`-99` 缺值、`-98` 連續 6 小時無雨。頁面標「今日雨量」。
- **時間一律用臺灣時間**：`fmtTime` 用 `Intl` + `Asia/Taipei`，`floorHour` 對 UTC 取整。
  `toTimeString()`／`setHours()`／`setMinutes()` 都是裝置時區，測試用 `TZ=` 子程序驗。
- **截圖做不到時的驗證方式**：瀏覽器窗格隱藏時截圖會逾時，版面數字全靠
  `getBoundingClientRect()` 量；也因此 `requestAnimationFrame` 不會觸發，潮汐曲線要
  手動呼叫 `syncTideCurves()` 才會畫——那是環境限制，不是程式壞掉。

## 計劃審查閘門

`.claude/plan.md` 一存在就會觸發 `plan-review.py`，要求 Codex 跨模型審核通過才放行。
不需要審查時**刪掉該檔**解除，不要偽造 marker。
