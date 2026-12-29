#!/var/www/html/pdf-reader/.venv/bin/python3
"""
add-section-names.py

Usage:
    python3 scripts/add-section-names.py math-oup        # loops all books in math-oup/
    python3 scripts/add-section-names.py biology-oup/1a
    python3 scripts/add-section-names.py math-oup/4a
    python3 scripts/add-section-names.py math-oup/4a/1   # only book 4a, section 1
    python3 scripts/add-section-names.py bafs-a-nss
    python3 scripts/add-section-names.py bafs-b-nss

Given a subject directory (e.g. math-oup), loops over every book subdirectory
that contains an en/ folder.  Given a specific book path (e.g. math-oup/4a),
processes just that one book.  Given a book path with a trailing section
number (e.g. math-oup/4a/1), processes only that section within that book.

Set AIGATEWAY_TEXT_EXTRACTION_SYSTEM_TOKEN and AIGATEWAY_SYSTEM_TOKEN in .env
or the environment before running. The extraction-specific token is used only
for image extraction; the general token is used for title and translation.

Extracts each English section name from the first page image of that section
and fills contents[].en.name in contents.json.

Then translates the English section names to Chinese and fills contents[].tc.name.

Image sources:
    data/biology-oup/1a/en/contents/pages/1-1.png
    data/math-oup/4a/en/contents/pages/01-1.png
    data/textbooks/bafs-a-nss/1/en/contents.tn/pages/1-1.png
    ...

Uses the AI Gateway's text-extraction function for image-to-text extraction
and its text-generation function to identify and translate section names.

BAFS reference sources:
    EDB curriculum documents:
    https://www.edb.gov.hk/en/curriculum-development/kla/technology-edu/curriculum-doc/index.html
    EDB BAFS learning and teaching resources:
    https://www.edb.gov.hk/en/curriculum-development/kla/technology-edu/resources/business-edu/resources.html
"""

import argparse
import base64
import json
import os
import re
import subprocess
import sys
import time
from io import BytesIO
from pathlib import Path

import requests
from PIL import Image


# Set by -v/--verbose — prints request details + response previews.
VERBOSE = False


# ═══════════════════════════════════════════════════════════════════════════════
#  Config
# ═══════════════════════════════════════════════════════════════════════════════

def load_env_file(env_path):
    """Parse .env file supporting single-line key=value pairs."""
    values = {}
    if not os.path.isfile(env_path):
        return values

    with open(env_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n\r")
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            if "=" not in stripped:
                continue
            key, _, remainder = stripped.partition("=")
            key = key.strip()

            val = remainder.strip()
            if len(val) >= 2 and ((val.startswith('"') and val.endswith('"')) or
                                  (val.startswith("'") and val.endswith("'"))):
                val = val[1:-1]
            elif val.startswith('"') or val.startswith("'"):
                quote_char = val[0]
                inner = val[1:]
                closing_found = False
                while not closing_found:
                    idx = inner.find(quote_char)
                    if idx >= 0:
                        inner = inner[:idx]
                        closing_found = True
                        break
                    next_line = f.readline()
                    if not next_line:
                        break
                    inner += "\n" + next_line.rstrip("\n\r")
                val = inner.strip()
            else:
                val = val.strip().strip('"').strip("'")

            values[key] = val
    return values


def get_config(base_dir):
    env_values = load_env_file(os.path.join(base_dir, ".env"))
    return {
        "url": os.environ.get("AIGATEWAY_URL") or env_values.get("AIGATEWAY_URL") or "https://gentle.aied.hku.hk/v1/system/generate",
        "system_token": os.environ.get("AIGATEWAY_SYSTEM_TOKEN") or env_values.get("AIGATEWAY_SYSTEM_TOKEN") or "",
        "text_extraction_system_token": (
            os.environ.get("AIGATEWAY_TEXT_EXTRACTION_SYSTEM_TOKEN")
            or env_values.get("AIGATEWAY_TEXT_EXTRACTION_SYSTEM_TOKEN")
            or os.environ.get("AIGATEWAY_SYSTEM_TOKEN")
            or env_values.get("AIGATEWAY_SYSTEM_TOKEN")
            or ""
        ),
    }


# ═══════════════════════════════════════════════════════════════════════════════
#  Image-to-text extraction
# ═══════════════════════════════════════════════════════════════════════════════

def crop_image_to_bytes(file_path, top=140, bottom=600):
    """Crop the image at *file_path* to (0, top) → (max_width, bottom) and return
    PNG bytes in memory. The file is never written to disk."""
    img = Image.open(file_path)
    w, h = img.size
    crop_top = max(0, top)
    crop_bottom = min(h, bottom)
    cropped = img.crop((0, crop_top, w, crop_bottom))
    buf = BytesIO()
    cropped.save(buf, format='PNG')
    buf.seek(0)
    return buf


def _call_text_generation(config, messages):
    """Call the AI Gateway's text-generation function."""
    payload = {
        "system-token": config["system_token"],
        "function-key": "text-generation",
        "messages": messages,
        "stream": True,
    }

    if VERBOSE:
        display_payload = {**payload, "system-token": "<redacted>"}
        print(f"\n[Gateway] POST {config['url']}  function=text-generation")
        print(json.dumps(display_payload, indent=2, ensure_ascii=False))

    for attempt in range(4):
        try:
            response = requests.post(
                config["url"],
                json=payload,
                headers={"Accept": "text/event-stream"},
                timeout=300,
            )
            response.raise_for_status()
            raw_response = response.content.decode("utf-8")
            if VERBOSE:
                print(f"[Gateway] HTTP {response.status_code}  ({len(raw_response)} bytes)")
                print(f"[Gateway] Response preview:\n{raw_response[:2000]}")
            return raw_response
        except requests.RequestException as error:
            status = error.response.status_code if isinstance(error, requests.HTTPError) and error.response else None
            if attempt == 3 or (status is not None and status not in (502, 503, 504)):
                raise
            delay = min(2 ** attempt, 10)
            print(f"  [Gateway] text-generation request failed ({error}); retrying in {delay}s")
            time.sleep(delay)

    raise RuntimeError("Gateway request failed for function text-generation")


def _gateway_text(value):
    """Extract text from common Gateway and OpenAI response shapes."""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "".join(_gateway_text(item) for item in value)
    if not isinstance(value, dict):
        return ""

    files = value.get("files")
    if isinstance(files, list):
        file_texts = [
            text.strip()
            for item in files if isinstance(item, dict)
            for text in [item.get("text") or item.get("response") or item.get("output")]
            if isinstance(text, str) and text.strip()
        ]
        if file_texts:
            return "\n\n".join(file_texts)

    master_summary = value.get("masterSummary")
    if master_summary:
        if isinstance(master_summary, dict):
            master_summary = master_summary.get("text") or master_summary.get("summary")
        text = _gateway_text(master_summary)
        if text:
            return text

    for key in ("response", "full_response", "text", "output"):
        text = _gateway_text(value.get(key))
        if text:
            return text

    choices = value.get("choices")
    if isinstance(choices, list):
        for choice in choices:
            if isinstance(choice, dict):
                text = _gateway_text(choice.get("delta") or choice.get("message") or choice.get("content"))
                if text:
                    return text

    candidates = value.get("candidates")
    if isinstance(candidates, list):
        for candidate in candidates:
            if isinstance(candidate, dict):
                text = _gateway_text(candidate.get("content"))
                if text:
                    return text

    if value.get("type") == "text" and isinstance(value.get("text"), str):
        return value["text"]
    text = _gateway_text(
        value.get("content") or value.get("parts") or value.get("generation") or value.get("delta")
    )
    if text:
        return text
    if "title" in value or value and all(isinstance(item, str) for item in value.values()):
        return json.dumps(value, ensure_ascii=False)
    return ""


def extract_text_from_gateway_result(raw_text):
    """Extract generated or transcribed text from a JSON or SSE Gateway response."""
    try:
        parsed = json.loads(raw_text)
    except (json.JSONDecodeError, TypeError):
        parsed = None

    if isinstance(parsed, dict):
        if parsed.get("error") and (
            parsed.get("success") is False
            or not any(parsed.get(key) for key in ("response", "text", "output"))
        ):
            return "", str(parsed["error"])
        text = _gateway_text(parsed)
        if text:
            return text.strip(), None
    elif isinstance(parsed, str):
        return parsed.strip(), None
    elif isinstance(parsed, list):
        text = _gateway_text(parsed)
        if text:
            return text.strip(), None

    chunks = []
    saw_sse_data = False
    for line in raw_text.splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        saw_sse_data = True
        data = line[5:].strip()
        if not data or data == "[DONE]":
            continue
        try:
            chunk = json.loads(data)
        except json.JSONDecodeError:
            chunks.append(data)
            continue
        if isinstance(chunk, dict) and chunk.get("success") is False and chunk.get("error"):
            return "", str(chunk["error"])
        chunks.append(_gateway_text(chunk))

    if saw_sse_data:
        text = "".join(chunks).strip()
        return text, None if text else "Gateway returned an empty stream"
    if parsed is not None:
        return raw_text.strip(), None
    return raw_text.strip(), None


def _parse_generation_json(raw_text):
    """Parse a JSON object from generated text, including fenced or wrapped output."""
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text.strip(), flags=re.IGNORECASE)
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        match = re.search(r"\{[\s\S]*\}", text)
        if not match:
            return None
        try:
            parsed = json.loads(match.group(0))
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            return None


def extract_section_page_text(config, file_path):
    """Transcribe the cropped section page through the shared Gateway library."""
    image = crop_image_to_bytes(file_path, top=140, bottom=600).getvalue()
    image_data = base64.b64encode(image).decode("ascii")
    helper_path = Path(__file__).with_name("add-section-names-gateway.mjs")
    request = {
        "systemToken": config["text_extraction_system_token"],
        "gatewayUrl": config["url"],
        "files": [{
            "name": f"{Path(file_path).stem}.png",
            "mime_type": "image/png",
            "data_url": f"data:image/png;base64,{image_data}",
        }],
    }
    try:
        response = subprocess.run(
            ["node", str(helper_path)],
            input=json.dumps(request),
            capture_output=True,
            check=False,
            text=True,
            timeout=330,
        )
    except subprocess.TimeoutExpired as error:
        raise RuntimeError("AI Gateway text-extraction timed out") from error
    if response.returncode != 0:
        detail = response.stderr.strip() or f"Node helper exited with status {response.returncode}"
        raise RuntimeError(detail)
    try:
        result = json.loads(response.stdout)
    except json.JSONDecodeError as error:
        raise RuntimeError("AI Gateway helper returned invalid JSON") from error
    text = result.get("text")
    if not isinstance(text, str):
        raise RuntimeError("AI Gateway helper response did not contain text")
    return "" if text.strip() == "NO_TEXT" else text


def extract_title_from_text(config, raw_text, section):
    """Use the Gateway's text-generation function to extract a section title."""
    if not raw_text:
        return ""

    prompt = (
        "From the following text extracted from a textbook page image, "
        "extract the English section title. The section title is the main heading "
        "that appears in the largest font, typically next to section number "
        f"{section}. Return ONLY the section title as plain text in a JSON object "
        "with key \"title\". Example: {\"title\": \"Number Systems\"}.\n\n"
        f"Extracted text:\n{raw_text}"
    )

    try:
        raw = _call_text_generation(config, [{"role": "user", "content": prompt}])
        text, warning = extract_text_from_gateway_result(raw)
        if warning:
            print(f"[generation] {warning}", end=" ")
            return ""
        parsed = _parse_generation_json(text)
        if parsed and isinstance(parsed.get("title"), str):
            return parsed["title"].strip()
        return text.strip()
    except requests.RequestException as err:
        print(f"[generation] request failed: {err}", end=" ")
        return ""
    except RuntimeError as err:
        print(f"[generation] request failed: {err}", end=" ")
        return ""


# ═══════════════════════════════════════════════════════════════════════════════
#  Translation via AI Gateway
# ═══════════════════════════════════════════════════════════════════════════════

def translate_to_chinese(config, english_names):
    """Translate section names with the Gateway's text-generation function."""
    if not english_names:
        return {}

    # Build a simple translation prompt
    names_list = "\n".join(f"{sec}: {name}" for sec, name in sorted(english_names.items(), key=lambda x: _section_sort_key(x[0])))
    prompt = (
        "Translate the following English textbook section names to Traditional Chinese (繁體中文). "
        "Return the result as a JSON object where keys are section numbers and values are the Chinese translations. "
        "Example: {\"1\": \"數系\", \"2\": \"代數\"}.\n\n"
        f"{names_list}"
    )

    try:
        raw = _call_text_generation(config, [{"role": "user", "content": prompt}])
        text, warning = extract_text_from_gateway_result(raw)
        if warning:
            print(f"  [warn] Translation request failed: {warning}")
            return {}
        parsed = _parse_generation_json(text)
        if parsed:
            translations = {
                str(section): name.strip()
                for section, name in parsed.items()
                if isinstance(name, str) and name.strip()
            }
            if translations:
                return translations

        # Fallback: parse "section: Chinese name" per line
        translations = {}
        for line in text.strip().splitlines():
            line = line.strip()
            if not line:
                continue
            match = re.match(r"^(\S+)\s*[:：]\s*(.+)$", line)
            if match:
                sec = match.group(1).strip()
                zh_name = match.group(2).strip()
                # Remove surrounding quotes if present
                zh_name = re.sub(r'^["\'""]+|["\'""]+$', '', zh_name).strip()
                translations[sec] = zh_name

        return translations

    except requests.RequestException as err:
        print(f"  [warn] Translation request failed: {err}")
        return {}
    except RuntimeError as err:
        print(f"  [warn] Translation request failed: {err}")
        return {}


# ═══════════════════════════════════════════════════════════════════════════════
#  Section name extraction helpers
# ═══════════════════════════════════════════════════════════════════════════════

def _normalize_section_id(value):
    text = str(value).strip()
    try:
        num = float(text)
        if num.is_integer():
            return str(int(num))
        return str(num)
    except ValueError:
        return text.lower()


def _section_sort_key(value):
    text = str(value).strip()
    try:
        return (0, float(text), "")
    except ValueError:
        return (1, 0, text)


def _find_first_section_page_image(data_dir, section):
    """Find the first English page image for *section*."""
    section_text = str(section).strip()
    normalized_section = _normalize_section_id(section_text)
    image_pattern = re.compile(r"^(.+)-(\d+)\.(png|jpg|jpeg|webp)$", re.IGNORECASE)
    candidates = []

    for contents_dir in ("contents", "contents.tn"):
        pages_dir = os.path.join(data_dir, "en", contents_dir, "pages")
        if not os.path.isdir(pages_dir):
            continue

        for fname in os.listdir(pages_dir):
            match = image_pattern.match(fname)
            if not match:
                continue
            file_section, page_num = match.group(1), int(match.group(2))
            if page_num != 1:
                continue
            if file_section == section_text or _normalize_section_id(file_section) == normalized_section:
                candidates.append(os.path.join(pages_dir, fname))

        if candidates:
            break

    if not candidates:
        return None

    candidates.sort(key=lambda path: (len(Path(path).stem.split("-", 1)[0]), Path(path).name))
    return candidates[0]


def _clean_extracted_section_title(raw_text, section):
    """Normalize extracted text to one plain English section title."""
    if not raw_text:
        return ""

    lines = [" ".join(line.strip().split()) for line in raw_text.splitlines()]
    lines = [line for line in lines if line]
    if not lines:
        return ""

    title = lines[0]
    title = re.sub(r"^```(?:text)?\s*", "", title, flags=re.IGNORECASE).strip()
    title = re.sub(r"\s*```$", "", title).strip()
    title = re.sub(r"^[\"'""''«»]+|[\"'""''«»]+$", "", title).strip()
    title = re.sub(r"^(?:section|chapter|unit)\s+", "", title, flags=re.IGNORECASE).strip()
    title = re.sub(r"^(?:title|section\s+title|section\s+name)\s*[:：]\s*", "", title, flags=re.IGNORECASE).strip()

    section_text = str(section).strip()
    escaped_section = re.escape(section_text)
    title = re.sub(rf"^{escaped_section}\s*[-–—.:：]?\s*", "", title).strip()
    normalized_section = _normalize_section_id(section_text)
    if normalized_section != section_text:
        title = re.sub(rf"^{re.escape(normalized_section)}\s*[-–—.:：]?\s*", "", title).strip()

    if title.upper() in {"UNKNOWN", "N/A", "NA", "NONE"}:
        return ""
    return title


def _natural_id_sort_key(value):
    """Sort key that handles mixed alphanumeric book IDs like 4a, 4b, 5a, 6."""
    text = str(value).strip()
    # Split into leading numeric part and trailing alpha part
    match = re.match(r"^(\d+)(.*)", text)
    if match:
        return (0, int(match.group(1)), match.group(2))
    try:
        return (0, int(text), "")
    except ValueError:
        return (1, 0, text)


def _discover_book_dirs(scope_dir):
    """Return book directory names under a subject dir, or None if it's already a single book."""
    if not os.path.isdir(scope_dir):
        return []
    subdirs = sorted(
        (
            d for d in os.listdir(scope_dir)
            if os.path.isdir(os.path.join(scope_dir, d))
            and os.path.isdir(os.path.join(scope_dir, d, "en"))
        ),
        key=_natural_id_sort_key,
    )
    if not subdirs:
        # Maybe this IS a book dir (has en/ directly)
        if os.path.isdir(os.path.join(scope_dir, "en")):
            return [None]
        return []
    return subdirs


# ═══════════════════════════════════════════════════════════════════════════════
#  Main logic
# ═══════════════════════════════════════════════════════════════════════════════

def add_section_names(data_dir, base_dir, section_filter=None):
    """Extract English section names from first page images and translate to Chinese.

    If *section_filter* is given, only that section (matched against the
    contents.json "section" field, normalized) is processed.
    """
    contents_path = os.path.join(data_dir, "contents.json")

    if not os.path.exists(contents_path):
        print(f"  [error] {contents_path} not found")
        sys.exit(1)

    with open(contents_path, "r", encoding="utf-8") as f:
        contents = json.load(f)

    normalized_filter = _normalize_section_id(section_filter) if section_filter is not None else None

    config = get_config(base_dir)
    if not config["text_extraction_system_token"]:
        print("  [error] AIGATEWAY_TEXT_EXTRACTION_SYSTEM_TOKEN not configured; cannot extract section names")
        sys.exit(1)
    if not config["system_token"]:
        print("  [error] AIGATEWAY_SYSTEM_TOKEN not configured; cannot generate section names")
        sys.exit(1)

    print(f"  Gateway: {config['url']}")
    print("  Functions: text-extraction, text-generation")
    print()

    extracted = {}
    missing = []
    failed = []

    for item in contents.get("contents", []):
        section = str(item.get("section", "")).strip()
        if not section:
            continue
        if normalized_filter is not None and _normalize_section_id(section) != normalized_filter:
            continue

        image_path = _find_first_section_page_image(data_dir, section)
        if not image_path:
            missing.append(section)
            continue

        rel_path = os.path.relpath(image_path, data_dir)
        print(f"  Section {section}: {rel_path} ...", end=" ", flush=True)

        try:
            raw_text = extract_section_page_text(config, image_path)
        except (requests.RequestException, RuntimeError) as error:
            print(f"ERROR ({str(error)[:100]})")
            failed.append(section)
            continue

        if not raw_text:
            print("no text extracted")
            failed.append(section)
            continue

        if VERBOSE:
            print(f"    [VERBOSE] Text-extraction response: {raw_text!r}")

        # Use text-generation to identify the title in the extracted text.
        title = extract_title_from_text(config, raw_text, section)

        if VERBOSE:
            print(f"    [VERBOSE] text-generation title: {title!r}")

        # Fallback to regex-based cleaning if LLM extraction failed
        if not title:
            title = _clean_extracted_section_title(raw_text, section)

        if not title:
            print("no title extracted")
            failed.append(section)
            continue

        extracted[section] = title
        item.setdefault("en", {})
        item["en"]["name"] = title
        print(f"→ {title}")

    if normalized_filter is not None and not extracted and not missing and not failed:
        print(f"  [warn] No section matching '{section_filter}' found in {contents_path}")

    # ── Translate to Chinese ──
    if extracted:
        print(f"\n  Translating {len(extracted)} section name(s) to Chinese...")
        translations = translate_to_chinese(config, extracted)

        if translations:
            for item in contents.get("contents", []):
                section = str(item.get("section", "")).strip()
                if section in translations:
                    item.setdefault("tc", {})
                    item["tc"]["name"] = translations[section]

            print("  Translations:")
            for sec in sorted(translations.keys(), key=_section_sort_key):
                print(f"    Section {sec}: {translations[sec]}")
        else:
            print("  [warn] No translations returned")

    # ── Save ──
    with open(contents_path, "w", encoding="utf-8") as f:
        json.dump(contents, f, ensure_ascii=False, indent=4)

    # ── Summary ──
    print(f"\n  Summary:")
    print(f"    Updated: {contents_path}")
    print(f"    Extracted: {len(extracted)} section name(s)")
    for sec in sorted(extracted.keys(), key=_section_sort_key):
        print(f"      Section {sec}: {extracted[sec]}")
    if missing:
        print(f"    Missing first-page images: {', '.join(missing)}")
    if failed:
        print(f"    No title extracted: {', '.join(failed)}")


def _split_chapter_path(data_root, chapter_path):
    """Resolve *chapter_path* to (scope_path, section_filter).

    If the full path exists as a directory under data/, it's used as-is
    (subject or book scope, section_filter=None). Otherwise, the last path
    segment is treated as a section/chapter number filter and the parent
    path (which must be a book directory) is used as the scope.
    """
    full_dir = os.path.join(data_root, chapter_path)
    if os.path.isdir(full_dir):
        return chapter_path, None

    parent_path, sep, last_seg = chapter_path.rpartition("/")
    if not sep:
        return chapter_path, None

    parent_dir = os.path.join(data_root, parent_path)
    if os.path.isdir(parent_dir):
        return parent_path, last_seg

    return chapter_path, None


def main():
    global VERBOSE

    parser = argparse.ArgumentParser(
        description="Extract English section names from first page images and translate to Chinese"
    )
    parser.add_argument(
        "chapter_path",
        help="Relative path under data/, e.g. 'math-oup' (all books), 'math-oup/4a' (one book), "
             "or 'math-oup/4a/1' (one book, one section)",
    )
    parser.add_argument(
        "-v", "--verbose",
        action="store_true",
        help="Log sanitized Gateway request details and response previews",
    )
    args = parser.parse_args()

    VERBOSE = args.verbose

    script_dir = os.path.dirname(os.path.abspath(__file__))
    base_dir = os.path.dirname(script_dir)
    data_root = os.path.join(base_dir, "data", "textbooks")

    scope_path, section_filter = _split_chapter_path(data_root, args.chapter_path)
    scope_dir = os.path.join(data_root, scope_path)
    if not os.path.isdir(scope_dir):
        print(f"ERROR: directory not found: {scope_dir}", file=sys.stderr)
        sys.exit(1)

    books = _discover_book_dirs(scope_dir)

    for i, book in enumerate(books):
        if book is not None:
            book_dir = os.path.join(scope_dir, book)
            label = f"{scope_path}/{book}"
        else:
            book_dir = scope_dir
            label = scope_path

        if section_filter is not None:
            label = f"{label}  (section {section_filter} only)"

        if i > 0:
            print("\n\n")

        print("#" * 60)
        print(f"  Book: {label}")
        print(f"  Data: {book_dir}")
        print("#" * 60)
        print()

        add_section_names(book_dir, base_dir, section_filter=section_filter)
        print()

    print("\nDone.")


if __name__ == "__main__":
    main()
