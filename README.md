# MLR Page Creator (Figma plugin)

Turns finished desktop/mobile artboards into MLR submission-ready bleed pages and one combined PDF.
Originals are never modified. No backend, no server, no installs – everything runs inside the plugin.

## Install (development)
```bash
npm install
npm run build          # -> dist/code.js + dist/ui.html (single inlined file)
```
Figma desktop app → **Plugins ▸ Development ▸ Import plugin from manifest…** → pick `manifest.json`.
Run it from **Plugins ▸ Development ▸ MLR Page Creator**. (`npm run watch` rebuilds on save.)
Before publishing, create the plugin once in Figma (Plugins ▸ Development ▸ New plugin) and paste its real `id` into `manifest.json`.

## Use
1. **Scan** – pick a page from the dropdown (or *All pages*; each page shows its frame count), then scan. Lists top-level frames (also frames directly inside Sections). Hidden frames, components, component sets, instances and nested layers are ignored.
2. **Select** – select/deselect all, Desktop / Mobile / Oversized filters, per-row checkbox. Click a Desktop/Mobile tag to correct the guess (name keywords, else width ≤ 768 ⇒ mobile).
3. **Settings** – defaults: JPG 95 %, stroke 2 px #000000, background #FFFFFF, padding 800 px, max section 12,000 px, horizontal split, gap 400 px. *Restore Defaults* resets.
4. **Generate** – builds `MLR Submission` page: one frame `"<name> – MLR"` per artboard, children `Section 01…`, each with a black 2 px OUTSIDE stroke. Progress, cancel, failure list, duplicate protection.
5. **Preview** – original vs. final size, sections, padding, gap, stroke.
6. **Export** – *Export Combined PDF* (downloads `MLR_Submission_YYYY-MM-DD.pdf`) / *Open MLR Submission in Figma*.

## Order (generation, Figma page, PDF)
All desktop artboards come first, then all mobile artboards; the original scan sequence is kept inside each group.
- **Generate** processes desktop → mobile.
- **MLR Submission page**: row 1 = desktop frames left → right, row 2 = mobile frames left → right (re-laid out after every run, only plugin-made frames move).
- **Combined PDF** and **Preview**: desktop bleed pages first, then mobile.

## Rules implemented
- MLR width = Σ section widths + gaps × 400 + 2 × 800; MLR height = height + 2 × 800.
- **Height > 12,000 → vertical split**: 1440 × 16,000 → section 1 = 12,000 px, section 2 = 4,000 px, placed side by side on the SAME frame (800 px padding, 400 px gap, top-aligned). Frame height = tallest section + 1,600; width = sum of sections + gaps + 1,600. Setting: *Maximum Section Height* (default 12,000). Tall + wide artboards split both ways (column by column, one row).
- Width ≤ 12,000 → no split; otherwise 12,000, 12,000, … remainder (14,500 → 12,000 + 2,500; 28,000 → 12,000 + 12,000 + 4,000). Cuts are exact integer pixel coordinates; no overlap, no gap, no resize.
- All sections of one artboard live on ONE Figma frame and ONE PDF page.
- Stroke is drawn **outside** the image, so it never changes the 800 px padding or page size.

## Technical decisions you should know about
| Constraint | What the plugin does |
|---|---|
| `exportAsync` has **no JPG quality option** | Figma exports lossless **PNG** at 1×; the UI crops it 1:1 on a Canvas (smoothing off, white under transparency) and encodes the JPG at your quality setting (95 %). |
| `figma.createImage` max **4096×4096** | Each section is stored as a grid of ≤ 4096 px image rectangles (`Tile r1 c1`…) — pixel-exact, no downscale. |
| Huge artboards / browser canvas limits | Artboards > 12,000 px on a side or > 36 MP are exported in exact regions (a temporary slice on the artboard's page, removed immediately) and processed tile by tile. Frames whose whole-frame PNG isn't exactly the artboard size (e.g. shadows outside the frame) also use exact regions. |
| PDF page limit (Acrobat 14,400 pt) | 1 px = 1 pt. Pages above that keep the same physical size via PDF **/UserUnit** — never shrunk or cropped. Preview flags those pages. Use Acrobat/Preview-class viewers (Chrome's viewer ignores UserUnit). |
| JPG tiles in PDF | Embedded as-is (no second compression). |

If a step fails (export, memory, encode) the artboard is listed as **failed**, no half-built frame is left, other artboards continue, and the PDF only contains completed pages.

## Test
```bash
npm run check                 # typecheck + all tests + build
python3 scripts/ui-smoke.py   # headless Chrome run of dist/ui.html (needs playwright, Pillow, pdftoppm)
```
- `tests/geometry.test.ts` – acceptance tests A–D arithmetic, exact-coverage of splits/tiles, boundaries (12,000 / 12,001).
- `tests/pdf.test.ts` – builds real PDFs from JPG tiles, rasterises them and checks page size, one page per artboard, padding, border, 400 px gap, no missing/duplicated pixels at tile + section seams; UserUnit pages.
- `tests/main.mock.test.ts` – runs the real main thread against a mocked `figma` API: scan rules, output frame structure, originals unchanged, slices cleaned up, duplicates, failure, cancel.
- `scripts/ui-smoke.py` – real Canvas PNG→JPG pipeline, all screens, download.

### Manual checks inside Figma (Test A–G)
1. Frame 1920 wide → one MLR frame 3520 × (h+1600), 2 px black border, 800 px white padding. 2. 390 wide → same rules. 3. 14,500 wide → `Section 01` 12,000 + `Section 02` 2,500 on one frame, 400 px apart, frame width 16,500. 4. 28,000 wide → 12,000/12,000/4,000, two gaps, 30,400. 5. Mixed selection → order matches the scan list; one PDF. 6. Compare the original page before/after (layer count, positions) — unchanged. 7. Open the PDF: page sizes, no split sections on separate pages.

## Layout
`src/shared/geometry.ts` (width analysis, split, bleed, PDF geometry) · `src/code/` (scanner, exporter, outputGenerator, main) · `src/ui/` (UI, imageEngine, pdfGenerator).


---

# Live Website to MLR (second mode, same plugin)

A switch at the top of the plugin: **Figma Design | Live Website**. Both modes share the same MLR rules, bleed/section engine and PDF export, and can be combined into one PDF. Nothing to install besides the plugin.

**Reading all pages of one website:** enter one URL; the plugin reads robots.txt, sitemap.xml (plus sitemap_index.xml, sitemap-index.xml, wp-sitemap.xml, nested sitemaps) and follows links. Sites that block cross-site reading (CORS) can be read through an optional public reader (allorigins.win) — OFF by default, and it sends the page URLs to that third party. Screenshots cannot be captured automatically by a plugin: add them in step 2; the plugin matches them to the found pages.

**Important limit:** a Figma plugin runs in a browser sandbox and cannot read, crawl or screenshot other websites. So the website mode finds and shows pages where the website allows it, and **you add the screenshots** (Chrome DevTools ▸ Cmd/Ctrl+Shift+P ▸ “Capture full size screenshot”, or any full-page screenshot tool). Everything after that is automatic.

## Steps
1. **URL** – website address; optional list of page URLs (paste from `sitemap.xml`); options (crawl depth, max URLs, delay, viewport sizes, follow links, robots.txt, approved extra hosts).
2. **Find** – reads `robots.txt`, `sitemap.xml` (+ sitemap index) and follows links (same origin only, normalised/de-duplicated, tracking parameters stripped, files skipped, robots.txt and limits respected). If the site blocks cross-site reading (CORS) the plugin says so and uses your pasted list – nothing is invented.
3. **Pages** – one block per URL with **＋ Desktop / ＋ Mobile** buttons, bulk **Add screenshots…** (several files; names such as `about-mobile.png`, `home-menu-open.png` are matched to page, device and state automatically; images ≤ 768 px wide count as mobile), an “add state” row for popups/menus/tabs, ✎ edit page/state, device tag toggle, exclude, delete, filters (All, Desktop, Mobile, Homepage, Inner pages, Popups & modals, Navigation states, Error pages, Missing), select/deselect. Limits: 16,000 px wide, 40,000 px tall per screenshot (PNG/JPG/WebP).
4. **Preview** – **live view** of the page at desktop or mobile width (works only for sites that allow being embedded; otherwise use *Open in browser*), or *My screenshot* to check what you added. Add a screenshot for the current page/device/state right there.
5. **MLR** – the same settings as the Figma flow (JPG 95 %, 2 px outside stroke, 800 px padding, 12,000 px max section width and height, 400 px gap).
6. **Build** – creates the page **Website MLR Submission** (your “MLR Submission” page is never touched) with Figma Sections *Desktop*, *Mobile*, *Interaction States*; frames `001_Homepage_Desktop`, `002_Homepage_Mobile`, `005_Homepage_Desktop_MenuOpen`…; each frame stores URL, state, device and number as plugin data. Existing frames for the same URL + state + device are replaced only after you confirm. Wide screenshots are split into sections on ONE frame; tall ones are tiled ≤ 4096 px.
7. **PDF** – order: desktop then mobile · paired by URL · discovery order · custom (▲ ▼); optionally append the Figma-flow pages generated in the same session.
8. **Export** – `Website_MLR_Submission_YYYY-MM-DD.pdf` (or `Combined_MLR_Submission_…`). One screenshot state = one PDF page.

`manifest.json` uses `networkAccess.allowedDomains: ["*"]` (with a reason) so the plugin can read the website address you enter; no data is sent anywhere else.

## Not possible inside a plugin (by design of Figma/browsers)
Automatic screenshots, automatic discovery of menus/popups/tabs, headless crawling of sites that block cross-origin reads, and live views of sites that forbid embedding. Those need a server or browser extension, which this build intentionally does not use.

## Tests
```bash
npm run check                 # typecheck + 36 unit/mock tests + build
python3 scripts/ui-web.py     # Live Website flow in headless Chrome (bulk add, matching, preview, build, PDF, 17,000 px page)
python3 scripts/ui-smoke.py   # Figma flow
python3 scripts/ui-layout.py  # no overflow on any screen
```
`tests/web.mock.test.ts` drives the real main thread: page/section structure, naming, plugin data, duplicates, validation.

## Capture helper (automatic screenshots)
`capture-helper/` (source: `companion/`) is a small local Node + Playwright service (127.0.0.1 only, pairing code, Figma-origin only). In *Live Website* enter the site URL or its robots.txt address, connect the helper and press **Find & Capture All Pages**: robots.txt, sitemap and links are read, every page is captured on desktop and mobile, interaction states (menus, dropdowns, tabs, accordions, popups) are clicked and captured, and the plugin builds the MLR frames and PDF. Test: `python3 scripts/ui-helper.py`.
