# Project Rules

## Tooling

- **Always use `uv`** — never `pip`, `venv`, or `pipx`. Environment is created
  with `uv sync` (pins from `pyproject.toml`/`uv.lock`) and scripts run via
  `uv run python scripts/<script>.py`.
- Python >= 3.11. Dependencies are pinned exactly — do not loosen pins.

## Architecture

- `scripts/downloaders/` — one `BaseFundDownloader` subclass per fund,
  auto-discovered by `sync_all_funds.py` via `FUND_KEY`. Only
  `find_download_link()` and `get_output_filename()` are per-fund.
- `scripts/funds_config.py` — single source of truth for fund metadata
  (display name, normalized filename prefix, excel folder, `sheet_match`).
- `scripts/extract_all_funds.py` — converts everything in `excel-data/` to
  per-month JSON in `data/` (`{NormalizedName}-{Month}-{Year}.json`).
- `scripts/generate_manifest.py` — rebuilds `data/manifest.json` for the
  frontend after extraction. Always run it after extracting.
- Frontend: vanilla JS + Chart.js, no build step (`index.html`, `js/`, `css/`).
- **Always consult the `modern-web-guidance` skill before any HTML/CSS/
  client-JS change** — `search` for the relevant guide first, `retrieve`
  it, follow its patterns/fallbacks, and disclose which guide shaped the
  code. For broad audits use `npx -y modern-web-guidance@latest
  legacy-scan .` (covers ~20% of guides with deterministic rules; verify
  each finding against its keep/drop criteria, don't force 0 findings).
- **New visual design work** (new sections, cards, pages, or reshaping
  existing UI — not maintenance tweaks): also consult the `frontend-design`
  skill. Draft its design plan (color/type/layout/principles), critique it
  for genericness, then build. The established design system in
  `css/styles.css` (tokens, card/section patterns, Chart.js theme) wins for
  work inside it — spend novelty only on genuinely new surfaces.

## Sync workflow

- `uv run python scripts/sync_all_funds.py [--year Y --month M] [--months N]
  [--fund KEY] [--force] [--skip-extraction] [--skip-verification] [--list]`
- Default target = previous calendar month. Factsheets are typically published
  around the 5th–10th of the following month — a "not published yet" failure is
  normal early in the month; retry later rather than treating as a bug.
- Mirae Asset historically required manual download (JS-rendered site); save
  files to `excel-data/mirae-asset/` then re-run extraction.

## Data conventions

- `excel-data/` and `logs/` are gitignored — never commit them.
- Downloads are validated (min rows, fund-name keywords); files failing
  validation are deleted — do not bypass validation to force a file through.
- Company names are normalized during extraction (generic patterns, no
  hardcoded per-stock fixes). Keep it that way.

## Deferred markers

- Any `TODO`, `pending`, `review`, stub, or skipped input is an open item —
  resolve deterministically or disclose explicitly; never pass silently.
- Before finishing, grep the diff for leftover deferred markers.

## Monthly sync automation

- `.github/workflows/sync-portfolios.yml` — runs daily on days 1–15 of
  each month (07:30 IST), syncing the last 3 months so backlogged
  factsheets get backfilled. Daily cadence exists because some AMCs
  delete the previous month's file on publish (Motilal's DAM) — files
  with short live windows get captured. Fund-months whose extracted
  JSON already exists in `data/` are skipped without probing the AMC
  site (`json_exists`), so fully-synced days no-op. Commits to `main`
  only when `data/` changed; Cloudflare Pages auto-deploys on push
  (see DEPLOYMENT.md — migrated off Netlify in Dec 2026).
- Extraction skips rewriting a JSON when only `extractedAt` would change,
  so scheduled re-extractions don't produce timestamp-only commits.
- Extraction rejects a file whose positions are bit-identical to the
  previous month's JSON (impossible for real market data — signature of an
  AMC mis-uploading stale content, e.g. Quant Nov 2026). The JSON stays
  unwritten so the next sync retries automatically.
- Manual trigger: GitHub -> Actions -> "Sync monthly portfolios" ->
  "Run workflow" (optional year/month inputs).
- The "Sync Data" button is localhost-only (sync_server.py on :8001);
  it is hidden on the deployed site.
