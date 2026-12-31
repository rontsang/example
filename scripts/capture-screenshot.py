#!/usr/bin/env python3
"""Capture a timestamped full-page screenshot of NorthRunway into docs/screenshots/.

Called automatically by the git post-commit hook or manually:
    py scripts/capture-screenshot.py
    py scripts/capture-screenshot.py --url http://localhost:4201/ --slug my-feature
"""

import argparse
import datetime
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHOT_DIR = ROOT / "docs" / "screenshots"
README = SHOT_DIR / "README.md"


def git_info():
    sha = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, text=True).strip()
    subject = subprocess.check_output(["git", "log", "-1", "--pretty=%s"], cwd=ROOT, text=True).strip()
    return sha, subject


def slugify(text: str, max_len: int = 42) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "-", text.lower()).strip("-")
    return (s[:max_len].rstrip("-")) or "snapshot"


def server_up(url: str, timeout: float = 2.0) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return 200 <= resp.status < 500
    except Exception:
        return False


def append_readme_row(date_str: str, sha: str, filename: str, subject: str):
    if not README.exists():
        README.write_text(
            "# NorthRunway Visual Progress History\n\n"
            "| Date | Commit | Snapshot | Key Changes |\n"
            "|------|--------|----------|-------------|\n",
            encoding="utf-8",
        )
    text = README.read_text(encoding="utf-8")
    if filename in text:
        return
    clean_subj = subject.replace("|", "\\|")
    row = f"| {date_str} | `{sha}` | ![{clean_subj}]({filename}) | {clean_subj} |\n"
    marker = "|------|--------|----------|-------------|\n"
    if marker in text:
        idx = text.index(marker) + len(marker)
        text = text[:idx] + row + text[idx:]
    else:
        text = text.rstrip() + "\n" + row
    README.write_text(text, encoding="utf-8")


def main():
    if os.environ.get("SKIP_SCREENSHOT") == "1":
        return 0

    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://localhost:4201/")
    parser.add_argument("--slug", default="")
    parser.add_argument("--wait-ms", type=int, default=1600)
    args = parser.parse_args()

    sha, subject = git_info()
    # Skip auto-capture on screenshot-only commits to avoid noise
    if subject.lower().startswith("docs: start visual progress") or subject.lower().startswith("chore(screenshots)"):
        return 0

    if not server_up(args.url):
        print(f"[screenshot] Dev server not reachable at {args.url} — skipping capture.")
        return 0

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("[screenshot] Playwright not installed — run: pip install playwright && playwright install chromium")
        return 0

    date_str = datetime.date.today().isoformat()
    slug = args.slug or slugify(subject)
    filename = f"{date_str}_{sha}_{slug}.png"
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = SHOT_DIR / filename

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 980})
        page.goto(args.url, wait_until="networkidle")
        page.wait_for_timeout(args.wait_ms)
        page.screenshot(path=str(out_path), full_page=True)
        browser.close()

    append_readme_row(date_str, sha, filename, subject)
    print(f"[screenshot] Saved {out_path.relative_to(ROOT)} and updated docs/screenshots/README.md")
    return 0


if __name__ == "__main__":
    sys.exit(main())
