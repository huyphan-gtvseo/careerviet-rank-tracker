#!/usr/bin/env python3
"""
Tạo industry_seed.json: keyword -> ngành (taxonomy careerviet.vn) + danh sách 14 ngành ưu tiên.

Nguồn: Google Sheet «3. [CareerViet] Content & Onpage», tab «0. Bộ KW Joblisting - Tổng»
(cột Keyword, Ngành nghề, Nhóm ngành ưu tiên). Chạy trên máy có service account Google
(~/.config/gcp/claude-sheets-credentials.json) mỗi khi bộ tổng đổi ngành / thêm keyword:

    python tools/build_industry_seed.py

GitHub Actions không cần quyền Google: chỉ đọc file industry_seed.json đã commit.
"""
from __future__ import annotations

import json
import os
import re
import unicodedata
from pathlib import Path

from google.oauth2 import service_account
from googleapiclient.discovery import build

SHEET_ID = "1U38hUAiNd5mZu_lywhPfGES-A_ROKq1c_8P-6xhwfus"
TAB = "0. Bộ KW Joblisting - Tổng"
CRED = os.path.expanduser("~/.config/gcp/claude-sheets-credentials.json")
OUT = Path(__file__).resolve().parent.parent / "industry_seed.json"

# Ngành có trên careerviet.vn (link /viec-lam/<slug>-c<id>-vi.html, kiểm 10/12/2026) nhưng chưa có keyword trong bộ tổng
EXTRA_INDUSTRIES = [
    "Giải trí",
    "Lao động phổ thông",
    "Lâm nghiệp",
    "Mới tốt nghiệp / Thực tập",
    "Phi chính phủ / Phi lợi nhuận",
    "Thống kê",
]


def norm_kw(s: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", s or "").strip().lower())


def split_ind(s: str) -> list[str]:
    # "Kế toán / Kiểm toán, Ngân hàng" -> 2 ngành (dấu phẩy trước chữ hoa)
    return [x.strip() for x in re.split(r",\s*(?=[A-ZĐÁÀẢÃẠÂĂÉÈÊÍÓÔƠÚƯÝ])", s or "") if x.strip()]


def main() -> None:
    cred = service_account.Credentials.from_service_account_file(CRED, scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"])
    vals = build("sheets", "v4", credentials=cred).spreadsheets().values().get(spreadsheetId=SHEET_ID, range=f"'{TAB}'").execute()["values"]
    head = vals[1]
    col = lambda name: [i for i, x in enumerate(head) if x.strip() == name][-1]
    c_kw, c_ind, c_f14 = col("Keyword"), col("Ngành nghề"), col("Nhóm ngành ưu tiên")
    get = lambda r, i: r[i].strip() if i < len(r) else ""

    kw_map: dict[str, list[str]] = {}
    all_ind: set[str] = set()
    focus: set[str] = set()
    for r in vals[2:]:
        inds = split_ind(get(r, c_ind))
        if not get(r, c_kw) or not inds:
            continue
        kw_map[norm_kw(get(r, c_kw))] = inds
        all_ind.update(inds)
        if get(r, c_f14):
            focus.update(inds)

    all_ind.update(EXTRA_INDUSTRIES)
    seed = {
        "source": f"{TAB} (cột Ngành nghề, Nhóm ngành ưu tiên)",
        "focus14": sorted(focus),
        "all": sorted(all_ind),
        "kw": kw_map,
    }
    OUT.write_text(json.dumps(seed, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"[OK] {len(kw_map)} keyword có ngành · {len(seed['all'])} ngành · {len(seed['focus14'])} ngành ưu tiên -> {OUT.name}")


if __name__ == "__main__":
    main()
