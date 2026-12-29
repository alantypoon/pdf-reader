#!/usr/bin/env python3
"""Render each PDF in one past-paper year folder into page images."""

import argparse
import importlib.util
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DEFAULT_FOLDER = Path("data/past-papers/math/by-years/en/2026")
GENERATOR = Path(__file__).with_name("generate-pages-and-contents.py")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "folder",
        nargs="?",
        default=str(DEFAULT_FOLDER),
        help="Year folder containing PDFs (default: %(default)s)",
    )
    parser.add_argument("--dpi", type=int, default=200, help="Image resolution (default: 200)")
    parser.add_argument(
        "--format",
        choices=("png", "jpg"),
        default="png",
        help="Output image format (default: png)",
    )
    args = parser.parse_args()
    if args.dpi <= 0:
        parser.error("--dpi must be positive")

    folder = Path(args.folder)
    if not folder.is_absolute():
        folder = ROOT / folder
    if not folder.is_dir():
        parser.error(f"year folder not found: {folder}")

    pdfs = sorted(
        (path for path in folder.iterdir() if path.is_file() and path.suffix.lower() == ".pdf"),
        key=lambda path: path.name.lower(),
    )
    if not pdfs:
        parser.error(f"no PDF files found in: {folder}")

    spec = importlib.util.spec_from_file_location("pages_and_contents", GENERATOR)
    if spec is None or spec.loader is None:
        print(f"Could not load PDF page renderer: {GENERATOR}", file=sys.stderr)
        return 1
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    pages_dir = folder / "pages"
    total_pages = 0
    for pdf in pdfs:
        prefix = module._normalize_past_paper_stem(pdf.stem)
        pages = module._split_pdf_to_pages(
            str(pdf),
            str(pages_dir),
            prefix,
            dpi=args.dpi,
            fmt=args.format,
        )
        total_pages += len(pages)
        print(f"{pdf.name}: {len(pages)} pages -> {pages_dir}/")

    print(f"Done: {total_pages} page images across {len(pdfs)} PDFs.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
