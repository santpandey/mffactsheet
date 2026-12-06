"""
Base Downloader - Shared logic for all mutual fund downloaders.

Each fund-specific downloader inherits from BaseFundDownloader and only
needs to implement `find_download_link()` with its own navigation logic.
"""

import os
import re
import sys
import time
import logging
import subprocess
from abc import ABC, abstractmethod
from pathlib import Path
from datetime import datetime
from typing import Optional, Tuple
from urllib.parse import quote

import requests
from bs4 import BeautifulSoup
import openpyxl
import pandas as pd

# Shared constants
MAX_RETRIES = 3
RETRY_DELAY = 5       # seconds between retries
MIN_FILE_SIZE = 50 * 1024  # 50 KB
MIN_HOLDINGS = 30     # minimum rows to consider a valid file
MAX_PAGINATION = 10   # max pages to search

MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
]

LOG_DIR = Path(__file__).parent.parent.parent / "logs"
LOG_DIR.mkdir(exist_ok=True)
ROOT_DIR = Path(__file__).parent.parent.parent

# funds_config.py lives in scripts/ (one level up from downloaders/)
_SCRIPTS_DIR = str(ROOT_DIR / "scripts")
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)


def get_target_month() -> Tuple[int, int]:
    """Return (year, month) for the previous calendar month."""
    today = datetime.now()
    if today.month == 1:
        return today.year - 1, 12
    return today.year, today.month - 1


def make_session() -> requests.Session:
    """Create a requests session with browser-like headers."""
    session = requests.Session()
    session.headers.update({
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/120.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
        "Accept-Encoding": "gzip, deflate",
        "Connection": "keep-alive",
        "Upgrade-Insecure-Requests": "1",
        "Cache-Control": "max-age=0",
    })
    return session


def punctuation_variants(name: str) -> list:
    """
    Expand a scheme name into punctuation-normalized variants.

    AMCs rename schemes cosmetically — dropping hyphens ("Multi-Asset" ->
    "Multi Asset") or switching "&" <-> "and". Probing every spelling by
    hand is brittle, so each known name is expanded mechanically:
        "HDFC Multi-Asset Allocation Fund" ->
            ["HDFC Multi-Asset Allocation Fund",
             "HDFC Multi Asset Allocation Fund",
             "HDFC MultiAsset Allocation Fund"]
    Order preserves the original first; duplicates are removed.
    """
    variants = [name]
    if "-" in name:
        variants.append(name.replace("-", " "))
        variants.append(name.replace("-", ""))
    if " & " in name:
        variants.append(name.replace(" & ", " and "))
    if re.search(r"\band\b", name, re.I):
        variants.append(re.sub(r"\band\b", "&", name))
    # collapse any double spaces the substitutions produced
    variants = [re.sub(r" {2,}", " ", v).strip() for v in variants]
    return list(dict.fromkeys(variants))


def wayback_lookup(url: str, logger: logging.Logger) -> Optional[str]:
    """
    Find an archived copy of `url` in the Wayback Machine.

    Some AMC hosts (e.g. Motilal's AEM DAM) delete the previous month's
    file when the new one publishes, so a file can be permanently gone
    from the origin yet still archived. Queries the CDX index for the
    most recent 200-capture and returns a playback URL whose body is the
    original bytes (`id_` suffix skips the archive banner rewrite).
    """
    cdx = (
        "https://web.archive.org/cdx/search/cdx?url="
        + quote(url, safe="")
        + "&output=text&limit=-5&filter=statuscode:200"
    )
    try:
        r = requests.get(cdx, timeout=30)
        r.raise_for_status()
    except requests.exceptions.RequestException as e:
        logger.info(f"  Wayback lookup failed for {url}: {e}")
        return None
    captures = [ln.split() for ln in r.text.strip().splitlines() if ln.strip()]
    for parts in reversed(captures):
        # fields: urlkey timestamp original mimetype statuscode digest length
        if len(parts) >= 5:
            ts, original, status = parts[1], parts[2], parts[4]
            if status == "200":
                playback = f"https://web.archive.org/web/{ts}id_/{original}"
                logger.info(f"  [WAYBACK] {url} -> capture {ts}")
                return playback
    logger.info(f"  Wayback: no archive of {url}")
    return None


def make_absolute(href: str, base_domain: str) -> str:
    """Convert a relative href to an absolute URL."""
    if href.startswith("http"):
        return href
    if href.startswith("//"):
        return "https:" + href
    if href.startswith("/"):
        return base_domain.rstrip("/") + href
    return base_domain.rstrip("/") + "/" + href


def fetch_page(session: requests.Session, url: str, logger: logging.Logger) -> Optional[BeautifulSoup]:
    """Fetch a URL and return a BeautifulSoup object, or None on failure."""
    try:
        response = session.get(url, timeout=30)
        response.raise_for_status()
        logger.info(f"  [OK] {url} ({response.status_code}, {len(response.content):,} bytes)")
        return BeautifulSoup(response.content, "html.parser")
    except requests.exceptions.RequestException as e:
        logger.error(f"  [ERR] Failed to fetch {url}: {e}")
        return None


def excel_links_from_soup(soup: BeautifulSoup) -> list:
    """Return all <a> tags whose href ends with .xlsx or .xls."""
    return [
        a for a in soup.find_all("a", href=True)
        if a["href"].lower().endswith((".xlsx", ".xls"))
    ]


def download_file(
    session: requests.Session,
    url: str,
    output_path: Path,
    logger: logging.Logger,
    min_size: int = MIN_FILE_SIZE,
) -> bool:
    """Download a file with retry logic. Returns True on success."""
    output_path.parent.mkdir(parents=True, exist_ok=True)

    for attempt in range(1, MAX_RETRIES + 1):
        try:
            logger.info(f"Downloading (attempt {attempt}/{MAX_RETRIES}): {url}")
            response = session.get(url, timeout=60, stream=True)
            response.raise_for_status()

            content_type = response.headers.get("Content-Type", "")
            if not any(t in content_type.lower() for t in ("excel", "spreadsheet", "octet-stream", "zip")):
                logger.warning(f"Unexpected Content-Type: {content_type}")

            temp_path = output_path.with_suffix(".tmp")
            with open(temp_path, "wb") as f:
                for chunk in response.iter_content(chunk_size=8192):
                    if chunk:
                        f.write(chunk)

            size = temp_path.stat().st_size
            if size < min_size:
                logger.error(f"File too small ({size} bytes) — likely not a valid Excel file")
                temp_path.unlink(missing_ok=True)
                return False

            os.replace(temp_path, output_path)
            logger.info(f"Saved {size:,} bytes -> {output_path.name}")
            return True

        except requests.exceptions.RequestException as e:
            logger.error(f"Download attempt {attempt} failed: {e}")
            if attempt < MAX_RETRIES:
                time.sleep(RETRY_DELAY * attempt)

    return False


def validate_excel_generic(
    file_path: Path,
    fund_name_keywords: list,
    logger: logging.Logger,
) -> bool:
    """
    Generic Excel validation:
    - File opens without error
    - At least one sheet has MIN_HOLDINGS non-empty rows
    - At least one of fund_name_keywords appears in the first 10 rows (case-insensitive)
    """
    try:
        # pandas sniffs the actual format (xlsx zip vs xls OLE2) regardless of extension
        xl = pd.ExcelFile(file_path)
        logger.info(f"Sheets found: {xl.sheet_names}")

        # Check fund name in any sheet's first 10 rows
        name_found = False
        for sheet_name in xl.sheet_names:
            try:
                df = pd.read_excel(xl, sheet_name=sheet_name, header=None, nrows=10)
            except Exception:
                continue
            row_text = " ".join(
                str(c) for c in df.values.flatten() if pd.notna(c)
            ).lower()
            if any(kw.lower() in row_text for kw in fund_name_keywords):
                logger.info(f"Fund name confirmed in sheet '{sheet_name}'")
                name_found = True
                break

        if not name_found:
            logger.warning(
                f"Fund name keywords {fund_name_keywords} not found in first 10 rows "
                f"— proceeding anyway (some AMCs omit fund name in file)"
            )

        # Check data volume
        for sheet_name in xl.sheet_names:
            try:
                df = pd.read_excel(xl, sheet_name=sheet_name, header=None, nrows=300)
            except Exception:
                continue
            data_rows = df.iloc[4:].dropna(how="all").shape[0] if len(df) > 4 else 0
            if data_rows >= MIN_HOLDINGS:
                logger.info(f"[OK] Sheet '{sheet_name}' has {data_rows} data rows — validation passed")
                return True

        logger.error(f"No sheet has >= {MIN_HOLDINGS} data rows")
        return False

    except Exception as e:
        logger.error(f"Validation error: {e}")
        return False


def run_extraction(logger: logging.Logger) -> None:
    """Trigger extract_all_funds.py after a successful download."""
    extract_script = Path(__file__).parent.parent / "extract_all_funds.py"
    try:
        result = subprocess.run(
            [sys.executable, str(extract_script)],
            capture_output=True,
            text=True,
            cwd=Path(__file__).parent.parent.parent,
        )
        if result.returncode == 0:
            logger.info("[OK] Data extraction completed")
        else:
            logger.warning("Extraction finished with warnings")
            if result.stderr:
                logger.warning(result.stderr[:500])
    except Exception as e:
        logger.warning(f"Could not auto-extract: {e}")


class BaseFundDownloader(ABC):
    """
    Abstract base class for all fund downloaders.

    Subclasses must define:
        FUND_KEY          - short identifier, e.g. "sbi"
        FUND_DISPLAY_NAME - human-readable name
        BASE_DOMAIN       - root domain for making absolute URLs
        DOWNLOAD_DIR      - Path where Excel files are saved
        FUND_NAME_KEYWORDS- list of strings to validate the downloaded file

    Subclasses must implement:
        find_download_link(session, year, month, page) -> Optional[str]
        get_output_filename(year, month) -> Path
    """

    FUND_KEY: str = ""
    FUND_DISPLAY_NAME: str = ""
    BASE_DOMAIN: str = ""
    DOWNLOAD_DIR: Path = Path("excel-data")
    FUND_NAME_KEYWORDS: list = []
    # Some AMCs publish compact per-scheme files well under the global 50KB
    # floor — lower it per-fund when needed (404 pages are <1KB anyway).
    MIN_FILE_SIZE_BYTES: int = MIN_FILE_SIZE

    def __init__(self):
        log_file = LOG_DIR / f"{self.FUND_KEY}_download_{datetime.now().strftime('%Y%m')}.log"
        self.logger = logging.getLogger(self.FUND_KEY)
        if not self.logger.handlers:
            self.logger.setLevel(logging.INFO)
            fmt = logging.Formatter("%(asctime)s - %(levelname)s - %(message)s")
            fh = logging.FileHandler(log_file, encoding="utf-8")
            fh.setFormatter(fmt)
            sh = logging.StreamHandler(sys.stdout)
            sh.setFormatter(fmt)
            self.logger.addHandler(fh)
            self.logger.addHandler(sh)

    # ------------------------------------------------------------------
    # Abstract methods — each fund implements its own navigation logic
    # ------------------------------------------------------------------

    @abstractmethod
    def find_download_link(
        self,
        session: requests.Session,
        year: int,
        month: int,
        page: int,
    ) -> Optional[str]:
        """
        Search page `page` for the Excel download link for this fund.
        Returns the absolute URL string, or None if not found.
        """

    @abstractmethod
    def get_output_filename(self, year: int, month: int) -> Path:
        """Return the full Path where the downloaded file should be saved."""

    def archived_url_candidates(self, year: int, month: int) -> list:
        """
        URLs to look up in the Wayback Machine when live probes fail.

        Opt-in hook for AMCs that host files on ephemeral locations
        (deleted when the next month publishes). Each candidate is checked
        against web.archive.org's CDX index; the first archived 200
        capture wins. Default: no fallback.
        """
        return []

    # ------------------------------------------------------------------
    # Shared orchestration
    # ------------------------------------------------------------------

    def file_exists(self, year: int, month: int) -> bool:
        path = self.get_output_filename(year, month)
        if path.exists():
            self.logger.info(f"Already exists: {path.name}")
            return True
        return False

    def json_exists(self, year: int, month: int) -> bool:
        """
        True when this fund-month's extracted JSON already exists in data/.

        excel-data/ is ephemeral in CI (fresh clone each run), so
        file_exists() alone can never skip there — every scheduled run
        would re-probe and re-download every month. data/ is committed,
        making this the durable "already synced" check: once a month is
        extracted, subsequent runs skip it without hitting the AMC site.
        """
        try:
            from funds_config import FUNDS
        except ImportError:
            return False
        folder = self.DOWNLOAD_DIR.name
        for cfg in FUNDS.values():
            if Path(cfg["excel_folder"]).name == folder:
                json_path = (
                    ROOT_DIR / cfg["data_folder"]
                    / f"{cfg['normalized_name']}-{MONTH_NAMES[month-1]}-{year}.json"
                )
                if json_path.exists():
                    self.logger.info(f"Already extracted: {json_path.name}")
                    return True
                return False
        return False

    def download(
        self,
        year: int,
        month: int,
        force: bool = False,
        auto_extract: bool = True,
    ) -> bool:
        """
        Full download pipeline:
        1. Check if file already exists
        2. Paginate through pages to find download link
        3. Download file
        4. Validate file
        5. Trigger extraction (skipped when auto_extract=False — batch
           callers like sync_all_funds run extraction once at the end
           instead of re-extracting every fund's files after each fund)
        """
        self.logger.info("=" * 70)
        self.logger.info(f"[{self.FUND_DISPLAY_NAME}] Downloading {MONTH_NAMES[month-1]} {year}")
        self.logger.info("=" * 70)

        if not force and self.file_exists(year, month):
            self.logger.info("Skipping — file already downloaded.")
            return True

        if not force and self.json_exists(year, month):
            self.logger.info("Skipping — extracted JSON already present.")
            return True

        self.DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
        session = make_session()

        # Paginate to find the link
        download_url = None
        for page in range(1, MAX_PAGINATION + 1):
            self.logger.info(f"Searching page {page}/{MAX_PAGINATION}...")
            download_url = self.find_download_link(session, year, month, page)
            if download_url:
                break
            time.sleep(1)

        if not download_url:
            # Wayback fallback: the live URL may have been published and
            # deleted between sync runs — check for an archived capture.
            for candidate in self.archived_url_candidates(year, month):
                download_url = wayback_lookup(candidate, self.logger)
                if download_url:
                    break

        if not download_url:
            self.logger.error(f"Download link not found after {MAX_PAGINATION} pages")
            return False

        output_path = self.get_output_filename(year, month)
        if not download_file(
            session, download_url, output_path, self.logger,
            min_size=self.MIN_FILE_SIZE_BYTES,
        ):
            self.logger.error("Download failed")
            return False

        if not validate_excel_generic(output_path, self.FUND_NAME_KEYWORDS, self.logger):
            self.logger.error("Validation failed — removing file")
            output_path.unlink(missing_ok=True)
            return False

        self.logger.info(f"[SUCCESS] {output_path.name}")
        if auto_extract:
            run_extraction(self.logger)
        return True
