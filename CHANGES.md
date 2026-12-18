# Changes

## CUE Splitter

- Added `/split/` — split a whole-album FLAC (or integer-PCM WAV) into per-track FLAC files using a CUE sheet, entirely in the browser; files never leave the device.
- CUE sources, in order: an external `.cue` (UTF-8 / UTF-16 / Big5 / GBK / Shift_JIS, auto-detected with a manual override), a `CUESHEET=` Vorbis comment, or the FLAC CUESHEET metadata block.
- Cut rules match foobar2000/EAC defaults: each track starts at its INDEX 01, inter-track gaps go to the end of the previous track, audio before track 1's INDEX 01 is folded into track 1 — so the tracks concatenate back to the exact source.
- Codec is hand-written (`split/lib/flac.mjs`, no dependencies): a full FLAC decoder (fixed/LPC/escape/wasted bits/all stereo modes, CRC-8/CRC-16 checked) and an encoder (fixed + LPC up to order 12, Rice partitions with escape). Every written track is decoded again and its MD5 compared before it is handed over; the whole decode is also checked against the source's STREAMINFO MD5.
- Tags: title/performer/album/date/genre/ISRC from the CUE; other album tags kept; ReplayGain and embedded CUE dropped. Cover art is copied to each track (optional). Windows-unsafe characters in file names become their full-width forms.
- Downloads per track, as one stored (uncompressed) ZIP with UTF-8 names, or straight into a folder via the File System Access API where available.
- Tests: `backend/test/split-lib.test.js` (decoder checked against FLAC files written by libFLAC 1.4.3 and ffmpeg, encoder round trips, CUE parsing/encodings/cut rules, end-to-end splits, ZIP layout) and `backend/test/split-page.test.js`.

## FORScan Console

- Added `/forscan/` — a static, multi-dimensional reference of FORScan-adjustable items for the Ford Focus Mk3.5 (2015-2018), covering comfort, instrument cluster, infotainment, and service functions.
- Each item is tagged by module, change method, verification confidence, and risk; values are observation references only and differ per car.
- Wired the page into the homepage entry nav, `sw.js` precache, the static-site contract, the frontend smoke test, and the Pages deploy artifact list.
- Expanded the reference after further cross-verification: added a 燈光·外部 (lighting) group and more items (Auto Start-Stop default off, rear-wiper-on-reverse via BCM DID 4155, power-folding mirror, DRL modes, one-touch indicator, follow-me-home, Video/Nav in motion 7D0-02-01, DAB enable, PowerShift TCM adaptive learning, injector IQA coding) — now 6 groups / 28 item cards, each still tagged by module / method / verification / risk.
- Added a 保養套餐 · 更換件料號 (maintenance package / part numbers) section for the 1.5 EcoBoost M8DB: oil spec (WSS-M2C948-B 5W-20, 4.1L, TW 10,000km/6-month interval), oil filter (Ford 1751529 / 2468342, Bosch F026407078), engine air filter (1848220), cabin filter (1709013), spark plug (40,000km), brake fluid, coolant, and 6-speed SelectShift ATF — each tagged with interval and verification confidence, with a "confirm by VIN with Ford" caveat.
- Added `/forscan/sync3/` — a Syn3Updater (CyanLabs) SYNC 3 update guide: requirements (SYNC 3.0 not 2.5, exFAT USB 8GB non-nav / 32GB nav, Windows, 30-60 min), the three install modes (AutoInstall / Reformat / Downgrade) with pros and cons, MY20 detection via the Interrogator Log, illustrated step order, and Utility/troubleshooting notes. Leads with the irreversible-upgrade warning (1.x/2.x/3.0 → 3.2+ cannot go back to 3.0) and links to the CyanLabs sources. Wired into the main page, sw.js precache and the static-site contract.
- Split all maintenance content into a dedicated sub-page `/forscan/service/` (parts list, torque, oil / transmission / air-filter / cabin-filter illustrated step guides, full DIY steps). The main `/forscan/` page now keeps the FORScan configuration categories and links to the sub-page. Each illustrated figure uses an inline SVG placeholder that an `<img>` (under `forscan/service/img/`) auto-replaces when a real photo is dropped in (documented in that folder's README).
- Added a 維修圖解 · 機油更換 section styled like the OEM manual: numbered oil-change / oil-level steps with ※torque callouts and a 2x2 grid of labelled inline-SVG component diagrams (加油孔 / 量油尺 / 機油濾芯 / 洩油孔). Corrected torque to the official Ford Lio Ho manual values: oil filter 14 Nm, drain plug 27 Nm (previously ~28 Nm/hand-turn estimates), propagated across the maintenance cards and DIY steps.
- Added a SYNC 3 影音 DIY section: reverse-camera enable/troubleshoot (APIM menu or 7D0-01-01 first char 3=camera / A=camera+PDC, checksum auto, optional 7D0-01-02 xx8x→xx9x, wiring to APIM pin 14/15, VIN firmware update + master reset fallback; noted this trim has the camera from factory) and Nav/Video in Motion (7D0-02-01 region code 5753, record original value first) — all with a back-up-first and legal/safety caveat.
- Added a DIY 換油步驟 section with step-by-step cards for engine oil (drain, spin-on filter 3/4 turn, ~28 Nm plug with new washer, refill 4.1L, reset oil life) and 6F35 transmission fluid (MERCON LV drain & fill ~4L via 10mm-hex side level plug at the correct fluid temperature, gear cycling), full-width ordered lists.
- Confirmed the 1.5 EcoBoost spark plug OE number: Ford DS7G-12405-BA (1802090), distinct from the 1.0 EcoBoost CM5G-12405-CE; card upgraded from "confirm by VIN" to confirmed.
- Completed the transmission fluid spec: this car's SelectShift auto is the 6F35; fluid is Motorcraft MERCON LV only (WSS-M2C938-A, XT-10-QLVC), total ~8.6 L, drain & fill ~4 L, no dipstick — checked via the 10mm-hex side level plug with engine running at the specified temperature.
- Added DIY torque / fastener data to that section: sump plug ~28 Nm (26-38 Nm, confirm in manual) with new washer, spin-on oil filter (seat by hand then 3/4 turn), spark plug 15 Nm / 14mm thin-wall socket / gap ~0.7mm, wheel bolt 133 Nm / 19mm star pattern, all right-hand thread. Safety-critical values flagged to confirm against the Ford service manual.
- Added a 本車設定檔 (vehicle profile) block for the 2017 Focus 1.5T EcoBoost 180 (SYNC 3): spec chips (1,499cc 180PS@6000 / 24.5kgm, 6-speed SelectShift conventional automatic — NOT PowerShift, weights 1,428kg 5-door Sport / 1,360kg 4-door) plus an applicability map — directly applicable items, N/A items (DPF regen and injector IQA coding are diesel-only; PowerShift clutch adaptation is N/A because this car is a torque-converter SelectShift auto), and items to confirm against the actual vehicle.

## Current Public Surface

- Kept only the root entry page, `/stocks/`, `/weather/`, the legacy weather redirect, shared `assets/images` favicon assets, stock data fallback, and the two Worker projects.
- Moved the stock investment observation console to `/stocks/`, with AI supply-chain as the current observation theme.
- Moved the weather console to `/weather/`.
- Converted `bjkw_weather.html` into a query-preserving redirect to `/weather/`.
- Replaced the old themed Pages deployment with a static artifact deployment.
- Added `scripts/check-static-site.mjs` to guard against old site shells and credential leaks.

## AI Console

- Uses `/data/stock-risk-feed.json` as the same-origin static fallback from the `/stocks/` route.
- Keeps automated system observation prices, full TradingView chart links, market index quotes, EOD/MIS closing data, and 10Y yield context.
- Removes unused local observation log and compatibility helper surfaces.
- Removes material-announcement fallback data from the static feed and Worker surface.

## Weather Console

- Uses the weather proxy for both datastore and file API requests.
- Keeps weather credentials out of static HTML.
- Uses the shared `assets/images` favicon assets instead of root-level duplicates.

## Verification

- Backend, Worker, frontend smoke, observation-price, and static contract tests cover the retained surfaces.
