#!/usr/bin/env python3
"""
Làm mới metadata_seed.json (Volume, URL Target, Ngành, Khu vực) cho các bộ Job listing từ bộ tổng,
và tạo extra_keywords.json: keyword bộ tổng chưa có trong dự án SpySERP của bộ con nhưng đang được quét
ở dự án Ưu tiên (247696) -> builder lấy ranking từ dự án đó và gộp vào đúng bộ theo Intent.

Nguồn: Google Sheet «3. [CareerViet] Content & Onpage», tab «0. Bộ KW Joblisting - Tổng».
Chạy trên máy có service account Google (~/.config/gcp/claude-sheets-credentials.json):

    python tools/build_metadata_seed.py

Blog / Tool giữ nguyên số cũ trong seed. GitHub Actions chỉ đọc 2 file JSON đã commit.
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
ROOT = Path(__file__).resolve().parent.parent
SEED = ROOT / "metadata_seed.json"
EXTRA = ROOT / "extra_keywords.json"
MEMBER = ROOT / "set_membership.json"  # keyword nào thuộc bộ nào theo Sheet; dashboard bỏ KW SpySERP không còn trên Sheet
SIDE_TABS = {"blog": ("2. Bộ KW - Blog", "Keyword"), "tool": ("3. Bộ KW - Tool", "Keywords")}
JOB_SETS = {"hub", "title", "location", "title_location", "company", "workmode"}
INTENT_SET = {
    "Hub / Tất cả việc làm": "hub", "Job × Title": "title", "Job × Location": "location",
    "Job × Title × Location": "title_location", "Job × Company": "company", "Job × Work mode": "workmode",
}
EXTRA_LABEL = "Thêm mới 14/12"  # nhãn cột «So với bộ ban đầu» của các KW lấy ranking từ dự án Ưu tiên


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", s or "").strip().lower())


def num(s: str) -> int | None:
    s = (s or "").replace(",", "").replace(".", "").strip()
    return int(s) if s.isdigit() else None


def main() -> None:
    cred = service_account.Credentials.from_service_account_file(CRED, scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"])
    api = build("sheets", "v4", credentials=cred).spreadsheets().values()
    vals = api.get(spreadsheetId=SHEET_ID, range=f"'{TAB}'").execute()["values"]
    head = vals[1]
    col = lambda name: [i for i, x in enumerate(head) if x.strip().startswith(name)][0]
    c_kw, c_int, c_vol, c_url, c_ind, c_loc, c_lbl = (col("Keyword"), col("Intent Type"), col("Volume"), col("URL Target"),
                                                       col("Ngành nghề"), col("Khu vực"), col("So với bộ ban đầu"))
    get = lambda r, i: r[i].strip() if i < len(r) else ""

    seed = json.loads(SEED.read_text(encoding="utf-8")) if SEED.exists() else {}
    tong = {}
    extra = {}
    for r in vals[2:]:
        kw = get(r, c_kw)
        if not kw:
            continue
        rec = {"vol": num(get(r, c_vol)), "ut": get(r, c_url), "ind": get(r, c_ind), "loc": get(r, c_loc)}
        tong[norm(kw)] = rec
        sid = INTENT_SET.get(get(r, c_int))
        if sid and get(r, c_lbl).startswith(EXTRA_LABEL):
            extra[norm(kw)] = sid
            seed[f"{sid}||{norm(kw)}"] = {**rec, "vol": rec["vol"] or 0}

    updated = 0
    for key, old in seed.items():
        sid, kw = key.split("||", 1)
        if sid in JOB_SETS and kw in tong:
            t = tong[kw]
            seed[key] = {"vol": t["vol"] if t["vol"] is not None else old.get("vol", 0), "ut": t["ut"], "ind": t["ind"] or old.get("ind", ""), "loc": t["loc"] or old.get("loc", "")}
            updated += 1
    SEED.write_text(json.dumps(seed, ensure_ascii=False), encoding="utf-8")

    member = {"job": {}, "blog": [], "tool": []}
    for r in vals[2:]:
        sid = INTENT_SET.get(get(r, c_int))
        if get(r, c_kw) and sid:
            member["job"].setdefault(norm(get(r, c_kw)), sid)
    for sid, (tab, name) in SIDE_TABS.items():
        v = api.get(spreadsheetId=SHEET_ID, range=f"'{tab}'").execute()["values"]
        hc = next(j for j, x in enumerate(v[1]) if x.strip().startswith(name))
        member[sid] = sorted({norm(r[hc]) for r in v[2:] if len(r) > hc and r[hc].strip()})
    MEMBER.write_text(json.dumps(member, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"[OK] membership: job {len(member['job'])} · blog {len(member['blog'])} · tool {len(member['tool'])}")
    EXTRA.write_text(json.dumps({"source_project": 247696, "keywords": extra}, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"[OK] seed {len(seed)} dòng, làm mới {updated} dòng Job listing theo bộ tổng · extra {len(extra)} KW lấy ranking từ dự án Ưu tiên")


if __name__ == "__main__":
    main()
