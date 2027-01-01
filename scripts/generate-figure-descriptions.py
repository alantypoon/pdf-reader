#!/usr/bin/env python3
"""Generate bilingual descriptions of figures in textbook page images.

Usage:
  python scripts/generate-figure-descriptions.py                         # all books
  python scripts/generate-figure-descriptions.py biology-oup             # one subject
  python scripts/generate-figure-descriptions.py biology-oup/1a/1/5      # one page
  python scripts/generate-figure-descriptions.py --dry-run biology-oup
  python scripts/generate-figure-descriptions.py --force --limit 5

Descriptions are stored in the matching ``ai-generations`` document under
``figureDescriptions`` without replacing existing study materials.
"""

import argparse
import base64
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import re
import sys
import time

import requests


SCRIPT_DIR = Path(__file__).resolve().parent
STUDY_SCRIPT = SCRIPT_DIR / "generate-study-materials.py"
_SPEC = importlib.util.spec_from_file_location("generate_study_materials", STUDY_SCRIPT)
if _SPEC is None or _SPEC.loader is None:
    raise RuntimeError(f"Could not load shared textbook helpers from {STUDY_SCRIPT}")
study = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(study)

GATEWAY_FUNCTION = "image-description"
REQUEST_TIMEOUT = 300
IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
LANGUAGES = ("en", "tc", "zh")
CONTENT_DIRS = ("contents", "contents.tn")
IMAGE_SUFFIXES = tuple(IMAGE_TYPES)


def _build_prompt(subject, book, section, page):
    return (
        "Inspect the attached textbook page and describe each meaningful figure "
        "or visual (such as a diagram, graph, chart, map, or illustrative photo). "
        "Do not summarize the page or describe decorative layout. Ground every "
        "detail in what is visibly shown; include useful labels, parts, and "
        "relationships, and do not guess illegible text or facts not visible.\n\n"
        "Return only valid JSON with this shape:\n"
        '{"figures":[{"figure":"visible caption or concise label",'
        '"en":"Concise, useful English description.",'
        '"zh":"以繁體中文撰寫的精簡實用描述。"}]}\n'
        "List figures in top-to-bottom, left-to-right order. If there are no "
        "meaningful figures, return {\"figures\":[]}. Provide both language "
        "descriptions for every figure. Use Traditional Chinese for zh.\n\n"
        f"Page context: subject={subject}; book={book}; section={section}; page={page}."
    )


def _book_dir(subject, book):
    return study.PATH_TEXTBOOKS / subject / book


def _canonical_section(section):
    try:
        value = study._to_section_id(str(section))
    except ValueError:
        return str(section)
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value)


def _section_image_paths(subject, book, section):
    """Map rendered page numbers to image files, preferring English originals."""
    pages = {}
    section_key = _canonical_section(section)
    page_pattern = re.compile(r"^(.+)-(\d+)$")
    for language in LANGUAGES:
        for content_dir in CONTENT_DIRS:
            base_dir = _book_dir(subject, book) / language / content_dir
            pages_dir = base_dir / "pages"
            if pages_dir.is_dir():
                for image in sorted(pages_dir.iterdir(), key=lambda path: path.name):
                    if image.suffix.lower() not in IMAGE_SUFFIXES:
                        continue
                    match = page_pattern.match(image.stem)
                    if match and _canonical_section(match.group(1)) == section_key:
                        pages.setdefault(int(match.group(2)), image)
            if not pages:
                if base_dir.is_dir():
                    for image in base_dir.iterdir():
                        if image.is_file() and image.suffix.lower() in IMAGE_SUFFIXES:
                            if _canonical_section(image.stem) == section_key:
                                pages.setdefault(1, image)
    return pages


def _section_pdfs(subject, book, section):
    """Return PDFs for a section from the first language that has source files."""
    for language in LANGUAGES:
        for content_dir in CONTENT_DIRS:
            directory = _book_dir(subject, book) / language / content_dir
            if not directory.is_dir():
                continue
            candidates = [
                path for path in directory.iterdir()
                if path.is_file()
                and path.suffix.lower() == ".pdf"
                and _canonical_section(path.stem.split("-", 1)[0]) == _canonical_section(section)
            ]
            if candidates:
                return sorted(candidates, key=lambda path: study._natural_id_sort_key(path.name))
    return []


def _section_pages(subject, book, section):
    page_numbers = set(_section_image_paths(subject, book, section))
    pdfs = _section_pdfs(subject, book, section)
    if pdfs:
        try:
            import fitz
        except ImportError as error:
            raise RuntimeError("PyMuPDF is required to read textbook PDF pages") from error
        pdf_page_count = 0
        for pdf_path in pdfs:
            with fitz.open(pdf_path) as document:
                pdf_page_count += document.page_count
        page_numbers.update(range(1, pdf_page_count + 1))
    return sorted(page_numbers)


def _get_page_image(subject, book, section, page):
    images = _section_image_paths(subject, book, section)
    if page in images:
        image_path = images[page]
        image_bytes, mime_type = study._read_image(image_path)
        return image_path.name, image_bytes, mime_type

    pdfs = _section_pdfs(subject, book, section)
    if pdfs:
        try:
            import fitz
        except ImportError as error:
            raise RuntimeError("PyMuPDF is required to render textbook PDF pages") from error
        page_index = page - 1
        for pdf_path in pdfs:
            with fitz.open(pdf_path) as document:
                if page_index < document.page_count:
                    matrix = fitz.Matrix(150 / 72, 150 / 72)
                    image_bytes = document[page_index].get_pixmap(matrix=matrix).tobytes("png")
                    if len(image_bytes) > study._MAX_IMAGE_BYTES:
                        raise ValueError(
                            f"Rendered page is too large: {pdf_path.name} "
                            f"({len(image_bytes)} bytes)"
                        )
                    return f"{pdf_path.name}#page={page}", image_bytes, "image/png"
                page_index -= document.page_count
    raise FileNotFoundError(f"No page image or PDF page for {subject}/{book}/{section}/{page}")


def _request_descriptions(image_name, image_bytes, mime_type, subject, book, section, page):
    encoded_image = base64.b64encode(image_bytes).decode("ascii")
    payload = {
        "system-token": study.AIGATEWAY_SYSTEM_TOKEN,
        "function-key": GATEWAY_FUNCTION,
        "messages": [{"role": "user", "content": _build_prompt(subject, book, section, page)}],
        "files": [{
            "name": image_name,
            "mime_type": mime_type,
            "data_url": f"data:{mime_type};base64,{encoded_image}",
        }],
        "stream": True,
    }

    last_error = None
    for attempt in range(4):
        try:
            response = requests.post(
                study.AIGATEWAY_URL,
                json=payload,
                headers={"Accept": "text/event-stream"},
                timeout=REQUEST_TIMEOUT,
            )
            response.raise_for_status()
            return study._parse_generated_json(response.content.decode("utf-8"))
        except requests.HTTPError as error:
            last_error = error
            status = error.response.status_code if error.response is not None else None
            if status not in (502, 503, 504) or attempt == 3:
                break
        except requests.RequestException as error:
            last_error = error
            if attempt == 3:
                break
        delay = min(2 ** attempt, 10)
        print(f"    Gateway attempt {attempt + 1} failed; retrying in {delay}s")
        time.sleep(delay)
    raise RuntimeError(f"AI Gateway request failed: {last_error}") from last_error


def _validate_descriptions(result):
    if not isinstance(result, dict) or not isinstance(result.get("figures"), list):
        raise ValueError('Response must contain a "figures" array')

    figures = []
    for index, item in enumerate(result["figures"], start=1):
        if not isinstance(item, dict):
            raise ValueError(f"figures[{index - 1}] must be an object")
        figure = item.get("figure")
        en = item.get("en")
        zh = item.get("zh")
        if not all(isinstance(value, str) and value.strip() for value in (figure, en, zh)):
            raise ValueError(
                f"figures[{index - 1}] must have non-empty figure, en, and zh strings"
            )
        figures.append({
            "figure": figure.strip(),
            "en": en.strip(),
            "zh": zh.strip(),
        })
    return figures


def _descriptions_exist(collection, subject, book, section, page):
    document = _find_description_doc(collection, subject, book, section, page)
    if not document:
        return False
    figures = document.get("figureDescriptions")
    return isinstance(figures, list) and all(
        isinstance(item, dict)
        and all(
            isinstance(item.get(field), str) and item[field].strip()
            for field in ("figure", "en", "zh")
        )
        for item in figures
    )


def _section_id(section):
    try:
        return study._to_section_id(section)
    except ValueError:
        return section


def _find_description_doc(collection, subject, book, section, page):
    identity = {
        "subjectId": str(subject),
        "bookId": str(book),
        "sectionId": _section_id(section),
        "pageId": int(page),
    }
    document = collection.find_one(identity)
    if document or isinstance(identity["sectionId"], str):
        return document
    return study._find_ai_doc(subject, book, section, page)


def _save_descriptions(collection, subject, book, section, page, figures):
    identity = {
        "subjectId": str(subject),
        "bookId": str(book),
        "sectionId": _section_id(section),
        "pageId": int(page),
    }
    now = datetime.now(timezone.utc).isoformat()
    document = _find_description_doc(collection, subject, book, section, page)
    update = {
        "$set": {
            "figureDescriptions": figures,
            "figureDescriptionsUpdatedAt": now,
        },
        "$setOnInsert": {
            **identity,
            "user": study.DEFAULT_USER,
            "createdAt": now,
        },
    }
    if document:
        collection.update_one({"_id": document["_id"]}, update)
    else:
        collection.update_one(identity, update, upsert=True)


def _parse_target(target):
    parts = target.split("/")
    if not 1 <= len(parts) <= 4 or any(not part for part in parts):
        raise ValueError("Target must be subject[/book[/section[/page]]]")
    return (parts + [None] * (4 - len(parts)))


def _looks_like_book(book_dir):
    if (book_dir / "contents.json").is_file():
        return True
    for language in LANGUAGES:
        for content_dir in CONTENT_DIRS:
            directory = book_dir / language / content_dir
            if directory.is_dir() and any(
                path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES + (".pdf",)
                for path in directory.iterdir()
            ):
                return True
            pages_dir = directory / "pages"
            if pages_dir.is_dir() and any(
                path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES
                for path in pages_dir.iterdir()
            ):
                return True
    return False


def _discover_subjects():
    return sorted(
        subject.name
        for subject in study.PATH_TEXTBOOKS.iterdir()
        if subject.is_dir()
        and not subject.name.startswith((".", "_"))
        and any(_looks_like_book(book) for book in subject.iterdir() if book.is_dir())
    )


def _discover_books(subject):
    return sorted(
        (
            book.name for book in (study.PATH_TEXTBOOKS / subject).iterdir()
            if book.is_dir() and not book.name.startswith(".") and _looks_like_book(book)
        ),
        key=study._natural_id_sort_key,
    )


def _discover_sections(subject, book):
    metadata = {
        _canonical_section(item.get("section", item.get("page", ""))): {
            **item,
            "section": _canonical_section(item.get("section", item.get("page", ""))),
        }
        for item in study.discover_sections(subject, book)
    }
    section_ids = set()
    for language in LANGUAGES:
        for content_dir in CONTENT_DIRS:
            directory = _book_dir(subject, book) / language / content_dir
            paths = list(directory.glob("*.pdf")) if directory.is_dir() else []
            if directory.is_dir():
                paths.extend(
                    path for path in directory.iterdir()
                    if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES
                )
            pages_dir = directory / "pages"
            if pages_dir.is_dir():
                paths.extend(pages_dir.iterdir())
            for path in paths:
                if not path.is_file() or path.suffix.lower() not in IMAGE_SUFFIXES + (".pdf",):
                    continue
                section = path.stem.split("-", 1)[0]
                if section:
                    section_ids.add(_canonical_section(section))
    sections = []
    for section in section_ids:
        item = metadata.get(section, {})
        sections.append({
            **item,
            "section": section,
            "en_name": item.get("en_name") or section,
            "tc_name": item.get("tc_name") or section,
        })
    return sorted(sections, key=lambda item: study._natural_id_sort_key(item["section"]))


def main():
    parser = argparse.ArgumentParser(
        description="Generate English and Traditional Chinese figure descriptions for textbook pages"
    )
    parser.add_argument(
        "target",
        nargs="?",
        help="Target scope: subject[/book[/section[/page]]] (default: all subjects)",
    )
    parser.add_argument("-f", "--force", action="store_true", help="Regenerate existing descriptions")
    parser.add_argument("--dry-run", action="store_true", help="List pages without calling AI or MongoDB")
    parser.add_argument("--limit", type=int, default=0, help="Maximum pages to process (0 = unlimited)")
    parser.add_argument("--delay", type=float, default=study.DELAY_BETWEEN_PAGES)
    args = parser.parse_args()

    if args.limit < 0 or args.delay < 0:
        parser.error("--limit and --delay must be non-negative")
    if not study.PATH_TEXTBOOKS.is_dir():
        parser.error(f"Textbooks directory does not exist: {study.PATH_TEXTBOOKS}")
    if not args.dry_run and not study.AIGATEWAY_SYSTEM_TOKEN:
        parser.error("AIGATEWAY_SYSTEM_TOKEN is not set in .env or the environment")

    subject_target = book_target = section_target = page_target = None
    if args.target:
        try:
            subject_target, book_target, section_target, page_target = _parse_target(args.target)
        except ValueError as error:
            parser.error(str(error))
        if not (study.PATH_TEXTBOOKS / subject_target).is_dir():
            parser.error(f"Subject directory does not exist: {subject_target}")
        subjects = [subject_target]
    else:
        subjects = _discover_subjects()

    if not subjects:
        parser.error(f"No subjects found under {study.PATH_TEXTBOOKS}")

    print(f"Subjects: {', '.join(subjects)}")
    print(f"Textbooks: {study.PATH_TEXTBOOKS}")
    print(f"Dry run: {args.dry_run} | Force: {args.force} | Limit: {args.limit or 'unlimited'}")

    collection = None
    visited = generated = skipped = errors = 0
    stop = False
    try:
        for subject in subjects:
            books = [book_target] if book_target else _discover_books(subject)
            for book in books:
                if not (study.PATH_TEXTBOOKS / subject / book).is_dir():
                    print(f"[skip] Book directory not found: {subject}/{book}")
                    errors += 1
                    continue
                sections = _discover_sections(subject, book)
                if section_target:
                    sections = [
                        item for item in sections
                        if _canonical_section(item.get("section")) == _canonical_section(section_target)
                    ]
                for item in sections:
                    section = str(item.get("section", ""))
                    if page_target and (
                        _canonical_section(section) != _canonical_section(section_target)
                    ):
                        continue
                    if page_target:
                        try:
                            pages = [int(page_target)]
                        except ValueError:
                            parser.error("Page ID in target must be a positive integer")
                        if pages[0] < 1:
                            parser.error("Page ID in target must be a positive integer")
                    else:
                        try:
                            pages = _section_pages(subject, book, section)
                        except (OSError, RuntimeError, ValueError) as error:
                            print(
                                f"[ERROR] Could not enumerate {subject}/{book}/{section}: {error}",
                                file=sys.stderr,
                            )
                            errors += 1
                            continue
                    for page in pages:
                        if args.limit and visited >= args.limit:
                            stop = True
                            break
                        visited += 1
                        label = f"{subject}/{book}/{section}/{page}"
                        if args.dry_run:
                            print(f"[GEN] {label}")
                            continue
                        if not args.force:
                            if collection is None:
                                collection = study._get_collection()
                            if _descriptions_exist(collection, subject, book, section, page):
                                print(f"[skip] {label} (descriptions already exist)")
                                skipped += 1
                                continue
                        try:
                            image_name, image_bytes, mime_type = _get_page_image(
                                subject, book, section, page,
                            )
                            print(f"[GEN] {label} ({image_name})")
                            result = None
                            for attempt in range(2):
                                result = _request_descriptions(
                                    image_name, image_bytes, mime_type,
                                    subject, book, section, page,
                                )
                                try:
                                    figures = _validate_descriptions(result)
                                    break
                                except ValueError:
                                    if attempt:
                                        raise
                                    print("    Invalid response shape; retrying generation")
                                    time.sleep(2)
                            if collection is None:
                                collection = study._get_collection()
                            _save_descriptions(collection, subject, book, section, page, figures)
                            print(f"    Saved {len(figures)} figure description(s)")
                            generated += 1
                        except Exception as error:
                            print(f"[ERROR] {label}: {error}", file=sys.stderr)
                            errors += 1
                        if args.delay:
                            time.sleep(args.delay)
                    if stop:
                        break
                if stop:
                    break
            if stop:
                break
    except KeyboardInterrupt:
        print("\nInterrupted.")
        return 130

    print(
        f"Done. {visited} page(s) visited | {generated} generated | "
        f"{skipped} skipped | {errors} error(s)"
    )
    if args.dry_run:
        print("(Dry run — no descriptions were generated or saved)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
