.venv/bin/python3 - <<'PY'
import runpy
from pathlib import Path

splitter = runpy.run_path("scripts/generate-pages-and-contents.py")[
    "_split_pdf_to_pages"
]
pdf = Path("data/past-papers/math/by-years/en/2025/ans.pdf")
pages = splitter(str(pdf), str(pdf.parent / "pages"), pdf.stem, dpi=200, fmt="png")
print(f"Created {len(pages)} page images in {pdf.parent / 'pages'}")
PY


.venv/bin/python3 - <<'PY'
import runpy
from pathlib import Path

splitter = runpy.run_path("scripts/generate-pages-and-contents.py")[
    "_split_pdf_to_pages"
]
pdf = Path("data/past-papers/math/by-years/en/2023/ans.pdf")
pages = splitter(str(pdf), str(pdf.parent / "pages"), pdf.stem, dpi=200, fmt="png")
print(f"Created {len(pages)} page images in {pdf.parent / 'pages'}")
PY