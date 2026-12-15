#!/usr/bin/env python3
"""
Standalone SpySERP Rank Tracker Data Builder for Hosted Dashboard.

Can run:
  1. Locally (uses ~/.config/spyserp/api_key or SPYSERP_API_KEY env var)
  2. In GitHub Actions / Render / Docker (uses SPYSERP_API_KEY env var)
  3. Optionally enriches keywords with metadata (URL Target, Volume, Industry, Location)
     from local metadata_seed.json (exported once from Google Sheet so CI/hosting
     needs ZERO Google credentials to keep rankings updated!).

Outputs:
  - public/data/rankings.json   (compact JSON for hosted web dashboard)
  - public/data/rankings.js     (offline/file:// fallback bundle)
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import json
import os
import re
import statistics
import time
import unicodedata
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import requests

API_URL = "https://spyserp.com/panel/api"
CRV_DOMAIN_ID = 240424537
SE_DESKTOP = "17909"
SE_MOBILE = "17910"
RANK_DEPTH = 50
OUT = 101
HISTORY_SINCE = "2026-09-15"
MAX_SCHEDULES_PER_CALL = 10

# Đối thủ theo domain_id SpySERP (tra bằng projectData 09/12/2026). Dự án nào không khai domain thì bỏ qua.
COMPETITORS: dict[str, int] = {
    "topcv": 39186197,      # topcv.vn
    "vnw": 2819176,         # vietnamworks.com
    "vl24h": 38739854,      # vieclam24h.vn
}

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DATA = BASE_DIR / "public" / "data"
# Cache lượt quét đã xong (không đổi nữa) commit vào repo để GitHub Actions không phải kéo lại lịch sử
CACHE_DIR = BASE_DIR / "spyserp-cache"
META_SEED = BASE_DIR / "metadata_seed.json"
EXTRA_SEED = BASE_DIR / "extra_keywords.json"  # KW bộ tổng chưa có ở dự án bộ con, lấy ranking từ dự án Ưu tiên (tools/build_metadata_seed.py)
MEMBER_SEED = BASE_DIR / "set_membership.json"  # KW thuộc bộ nào theo Sheet; KW SpySERP không còn trên Sheet thì không hiện
IND_SEED = BASE_DIR / "industry_seed.json"  # keyword -> ngành, 14 ngành ưu tiên (tools/build_industry_seed.py)
IND_SETS = {"title", "title_location", "company"}  # chỉ 3 bộ có intent ngành nghề: Title, Title × Location, Company

PROJECTS: list[dict[str, Any]] = [
    {"id": "hub",            "pid": 255675, "se": SE_MOBILE,  "label": "1.1 Job × Hub",              "group": "Job Listing", "competitors": True},
    {"id": "title",          "pid": 255674, "se": SE_MOBILE,  "label": "1.2 Job × Title / Ngành",    "group": "Job Listing", "competitors": True},
    {"id": "location",       "pid": 255658, "se": SE_DESKTOP, "label": "1.3 Job × Location",         "group": "Job Listing", "competitors": True},
    {"id": "title_location", "pid": 255663, "se": SE_DESKTOP, "label": "1.4 Job × Title × Location", "group": "Job Listing", "competitors": True},
    {"id": "company",        "pid": 255671, "se": SE_MOBILE,  "label": "1.5 Job × Company",          "group": "Job Listing", "competitors": True},
    {"id": "workmode",       "pid": 255673, "se": SE_MOBILE,  "label": "1.6 Job × Work mode",        "group": "Job Listing", "competitors": True},
    {"id": "blog",           "pid": 248493, "se": SE_MOBILE,  "label": "2. Blog (Talent Community)", "group": "Blog",        "competitors": True},
    {"id": "tool",           "pid": 253381, "se": SE_MOBILE,  "label": "3. Tool / Tạo CV",           "group": "Tool & CV",   "competitors": True},
]

MILESTONES = [
    {"date": "2026-10-05", "label": "05/10", "title": "Golive 02–05/10 (lỗi /viec-lam-tuong-tu/)"},
    {"date": "2026-10-22", "label": "22/10", "title": "UI Job Listing mới (HTML 4.1MB)"},
    {"date": "2026-11-19", "label": "19/11", "title": "Fix /viec-lam-tuong-tu/"},
    {"date": "2026-12-04", "label": "04/12", "title": "Dev Deploy P0 (HTML 2.07MB)"},
]


def load_token() -> str | None:
    tok = os.environ.get("SPYSERP_API_KEY", "").strip()
    if tok:
        return tok
    p = Path.home() / ".config" / "spyserp" / "api_key"
    try:
        if p.exists():
            t = p.read_text(encoding="utf-8").strip()
            if t:
                return t
    except OSError:
        pass
    return None


def vn_dt(ts: int) -> datetime.datetime:
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc) + datetime.timedelta(hours=7)


def norm_url(u: str) -> str:
    if not u or not str(u).startswith("http"):
        return ""
    u = re.sub(r"^https?://(www\.)?", "", unquote(str(u).strip())).split("?")[0].split("#")[0].rstrip("/")
    return unicodedata.normalize("NFC", u).lower()


def is_wrong_url(target: str, rank_url: str) -> bool:
    t, r = norm_url(target), norm_url(rank_url)
    if not t or not r:
        return False
    return t != r


class SpySerpClient:
    def __init__(self, token: str):
        self.token = token
        self.calls = 0
        self.cache_hits = 0
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        # Also reuse sibling ranking-diagnostic-system cache if present locally
        self.shared_cache = BASE_DIR.parent / "ranking-diagnostic-system" / "data" / "spyserp_cache"

    def call(self, method: str, **kw) -> Any:
        last = ""
        for i in range(7):
            try:
                time.sleep(0.4)  # giãn nhịp, tránh Cloudflare 429 (error 1015)
                r = requests.post(API_URL, json=dict(token=self.token, method=method, **kw), timeout=180)
                self.calls += 1
                if r.status_code == 200:
                    return r.json()
                last = f"{r.status_code} {r.text[:150]}"
                if r.status_code in (400, 401, 403, 404, 405, 422):
                    break
                if r.status_code == 429:
                    time.sleep(20 * (i + 1))  # 20s, 40s, 60s...
                    continue
            except Exception as exc:
                last = str(exc)[:150]
            time.sleep(2 + i * 3)
        raise RuntimeError(f"SpySERP {method} failed: {last}")

    def projects(self) -> dict[int, dict[str, Any]]:
        j = self.call("projects")
        out = {}
        for g in (j.get("groups") or {}).values():
            for p in g.get("projects", []):
                out[int(p["id"])] = p
        return out

    def project_domains(self, pid: int) -> set[int]:
        j = self.call("projectData", project_id=pid, settings=["domains"])
        doms = j.get("domains") or {}
        ids = doms.keys() if isinstance(doms, dict) else [d.get("domain_id") or d.get("id") for d in doms]
        return {int(x) for x in ids if str(x).isdigit()}

    def schedules(self, pid: int) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for page in range(5):
            j = self.call("projectSchedules", project_id=pid, page=page, pageSize=30)
            batch = j.get("items", [])
            items.extend(batch)
            oldest = min((vn_dt(x["time_created"]).strftime("%Y-%m-%d") for x in batch), default="0000")
            if len(batch) < 30 or oldest < HISTORY_SINCE:
                break
        return items

    @staticmethod
    def _cache_name(pid: int, sid: int, did: int) -> str:
        return f"{pid}_{sid}_{did}_L.json" if did == CRV_DOMAIN_ID else f"{pid}_{sid}_{did}.json"

    def _read_cache(self, pid: int, sid: int, did: int) -> dict[str, list] | None:
        fname = self._cache_name(pid, sid, did)
        for d in (CACHE_DIR, self.shared_cache):
            cp = d / fname
            if cp.exists():
                try:
                    self.cache_hits += 1
                    return json.loads(cp.read_text(encoding="utf-8"))
                except Exception:
                    pass
        return None

    def _fetch_chunk(self, pid: int, sids: list[int], did: int) -> dict[int, dict[str, list]]:
        res: dict[int, dict[str, list]] = {sid: {} for sid in sids}
        for page in range(60):
            extra = {"withLinks": 1} if did == CRV_DOMAIN_ID else {}
            j = self.call("statistic", project_id=pid, domain=did, schedules=",".join(map(str, sids)), keyPage=page, **extra)
            new = 0
            if isinstance(j, dict):
                for sid_s, node in j.items():
                    sid = int(sid_s)
                    if sid not in res or not node:
                        continue
                    if "__domain__" not in res[sid] and node[0].get("domain"):
                        res[sid]["__domain__"] = [node[0]["domain"], {}]
                    for blk in node[0].get("data", []):
                        for k in blk.get("data", []):
                            kid = str(k["key_id"])
                            if kid in res[sid]:
                                continue
                            res[sid][kid] = [k["keyword"], {se: [v[0] or 0, v[1] if isinstance(v[1], str) else ""] for se, v in (k.get("data") or {}).items()}]
                            new += 1
            if new == 0:
                break
        return res

    def statistic_cached(self, pid: int, sids: list[int], did: int = CRV_DOMAIN_ID) -> dict[int, dict[str, list]]:
        out: dict[int, dict[str, list]] = {}
        todo = []
        for sid in sids:
            cached = self._read_cache(pid, sid, did)
            if cached is not None:
                out[sid] = cached
            else:
                todo.append(sid)
        for i in range(0, len(todo), MAX_SCHEDULES_PER_CALL):
            chunk = todo[i : i + MAX_SCHEDULES_PER_CALL]
            got = self._fetch_chunk(pid, chunk, did)
            for sid, data in got.items():
                out[sid] = data
                if data:
                    (CACHE_DIR / self._cache_name(pid, sid, did)).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return out


def pull_project(client: SpySerpClient, cfg: dict[str, Any], proj_meta: dict[str, Any]) -> dict[str, Any]:
    pid, se_pref = cfg["pid"], cfg["se"]
    sch = client.schedules(pid)
    running = [
        {"sid": x["id"], "time": vn_dt(x["time_created"]).strftime("%d/%m %H:%M"), "progress": x.get("progress", 0)}
        for x in sch if x.get("status") != 4
    ]
    done = [x for x in sch if x.get("status") == 4 and vn_dt(x["time_created"]).strftime("%Y-%m-%d") >= HISTORY_SINCE]
    stats = client.statistic_cached(pid, [x["id"] for x in done])

    runs = []
    for x in done:
        data = {k: v for k, v in (stats.get(x["id"]) or {}).items() if k != "__domain__"}
        if not data:
            continue
        se_meas: dict[str, int] = {}
        for _, d in data.values():
            for se, v in d.items():
                if isinstance(v[0], int) and v[0] >= 0:
                    se_meas[se] = se_meas.get(se, 0) + 1
        if not se_meas:
            continue
        se = se_pref if se_meas.get(se_pref) else max(se_meas, key=se_meas.get)
        measured = se_meas[se]
        ranked = sum(1 for _, d in data.values() if isinstance(d.get(se, [-1])[0], int) and 0 < d[se][0] <= RANK_DEPTH)
        dt = vn_dt(x["time_created"])
        runs.append({
            "sid": x["id"], "iso": dt.strftime("%Y-%m-%d"), "time": dt.strftime("%d/%m/%Y %H:%M"),
            "type": "auto" if x.get("type") == 1 else "manual", "se": se,
            "rows": measured, "ranked": ranked, "data": data,
        })

    runs.sort(key=lambda r: (r["iso"], r["time"][11:]))
    prev_keys: set[str] = set()
    for r in runs:
        se = r["se"]
        meas = {kid for kid, (_, d) in r["data"].items() if isinstance(d.get(se, [-1])[0], int) and d[se][0] >= 0}
        common = meas & prev_keys if prev_keys else meas
        if len(common) < 0.5 * len(meas):
            common = meas
        rk = sum(1 for kid in common if 0 < r["data"][kid][1][se][0] <= RANK_DEPTH)
        r["ratio"] = rk / len(common) if common else 0
        if meas:
            prev_keys = meas

    med = statistics.median([r["ratio"] for r in runs]) if runs else 0
    prev_rows = 0
    for r in runs:
        r["partial"] = r["type"] == "manual" and prev_rows and r["rows"] < 0.5 * prev_rows
        r["suspicious"] = (not r["partial"]) and r["ratio"] < 0.7 * med
        r["valid"] = not r["partial"] and not r["suspicious"]
        if not r["partial"]:
            prev_rows = max(prev_rows, r["rows"])

    by_day: dict[str, dict[str, Any]] = {}
    for r in runs:
        if not r["valid"]:
            continue
        cur = by_day.get(r["iso"])
        if cur is None or r["rows"] >= cur["rows"]:
            by_day[r["iso"]] = r
    dates = sorted(by_day)

    keywords: dict[str, dict[str, Any]] = {}
    for iso in dates:
        r = by_day[iso]
        for kid, (kw, d) in r["data"].items():
            pos, url = d.get(r["se"], [-1, ""])
            if not isinstance(pos, int) or pos < 0:
                continue
            pos = pos if 0 < pos <= RANK_DEPTH else OUT
            rec = keywords.setdefault(kid, {"kid": kid, "kw": kw, "hist": {}, "urls": {}})
            rec["hist"][iso] = pos
            if url:
                rec["urls"][iso] = url
    for rec in keywords.values():
        last_u = max(rec["urls"]) if rec["urls"] else None
        rec["ur"] = rec["urls"].get(last_u, "") if last_u else ""
        del rec["urls"]

    # Lịch sử vị trí đối thủ: cùng lần quét (schedule) + cùng search engine với CRV ở từng mốc
    competitors: dict[str, dict[str, dict[str, int]]] = {}
    comp_keys: list[str] = []
    if cfg["competitors"] and dates:
        proj_doms = client.project_domains(pid)
        sids = [by_day[d]["sid"] for d in dates]
        for ckey, did in COMPETITORS.items():
            if did not in proj_doms:
                continue
            comp_keys.append(ckey)
            cstats = client.statistic_cached(pid, sids, did)
            for iso in dates:
                r = by_day[iso]
                for kid, val in (cstats.get(r["sid"]) or {}).items():
                    if kid == "__domain__" or kid not in keywords:
                        continue
                    p = (val[1] or {}).get(r["se"], [-1, ""])[0]
                    if isinstance(p, int) and p >= 0:
                        competitors.setdefault(kid, {}).setdefault(ckey, {})[iso] = p if 0 < p <= RANK_DEPTH else OUT

    # Cảnh báo mốc bất thường: domain (CRV hoặc đối thủ) có tỉ lệ KW trong Top 50 thấp hơn trung vị của bộ >= 15 điểm %.
    # Không kết luận lỗi quét hay biến động thật (vd 03/12/2026 VNW văng Top 50 hàng loạt) - chỉ hiện số để người xem kiểm.
    LBL = {"crv": "CRV", "topcv": "TopCV", "vnw": "VNW", "vl24h": "VL24h"}
    anomalies: dict[str, list[str]] = {}
    if len(dates) >= 4:
        series: dict[str, dict[str, float]] = {"crv": {}}
        for iso in dates:
            meas = [rec["hist"][iso] for rec in keywords.values() if iso in rec["hist"]]
            if meas:
                series["crv"][iso] = sum(1 for v in meas if v <= RANK_DEPTH) / len(meas)
        for ck in comp_keys:
            series[ck] = {}
            for iso in dates:
                meas = [c[ck][iso] for c in competitors.values() if ck in c and iso in c[ck]]
                if meas:
                    series[ck][iso] = sum(1 for v in meas if v <= RANK_DEPTH) / len(meas)
        for dk, ser in series.items():
            if len(ser) < 4:
                continue
            med = statistics.median(ser.values())
            for iso, v in ser.items():
                if v <= med - 0.15:
                    anomalies.setdefault(iso, []).append(f"{LBL[dk]} {round(v * 100)}% KW trong Top 50 (trung vị {round(med * 100)}%)")
        # Tỉ lệ Top 3 sụt >= 30 điểm % so với trung vị (vd 1.3 ngày 03/12: TopCV vẫn trong Top 50 nhưng rơi khỏi Top 3 hàng loạt)
        top3: dict[str, dict[str, float]] = {"crv": {}}
        for iso in dates:
            meas = [rec["hist"][iso] for rec in keywords.values() if iso in rec["hist"]]
            if meas:
                top3["crv"][iso] = sum(1 for v in meas if v <= 3) / len(meas)
        for ck in comp_keys:
            top3[ck] = {}
            for iso in dates:
                meas = [c[ck][iso] for c in competitors.values() if ck in c and iso in c[ck]]
                if meas:
                    top3[ck][iso] = sum(1 for v in meas if v <= 3) / len(meas)
        for dk, ser in top3.items():
            if len(ser) < 4:
                continue
            med = statistics.median(ser.values())
            for iso, v in ser.items():
                if v <= med - 0.30 and not any(t.startswith(LBL[dk] + " ") for t in anomalies.get(iso, [])):
                    anomalies.setdefault(iso, []).append(f"{LBL[dk]} Top 3 còn {round(v * 100)}% (trung vị {round(med * 100)}%)")

    return {
        "id": cfg["id"],
        "pid": pid,
        "anomalies": anomalies,
        "label": cfg["label"],
        "group": cfg["group"],
        "dates": dates,
        "running": running,
        "next_check": vn_dt(proj_meta["nextCheck"]).strftime("%d/%m %H:%M") if proj_meta.get("nextCheck") else None,
        "invalid_runs": sum(1 for r in runs if r["suspicious"]),
        "keywords": keywords,
        "competitors": competitors,
        "comp_keys": comp_keys,
        "device": "Desktop" if se_pref == SE_DESKTOP else "Mobile",
    }


def export_seed_from_sibling() -> dict[str, dict[str, Any]]:
    """If running locally next to ranking-diagnostic-system, extract clean metadata_seed.json (no secrets!)."""
    sibling = BASE_DIR.parent / "ranking-diagnostic-system" / "data" / "ranking-diagnostic.json"
    if sibling.exists():
        d = json.loads(sibling.read_text(encoding="utf-8"))
        seed: dict[str, dict[str, Any]] = {}
        for k in d.get("keywords", []):
            key = f"{k['cid']}||{unicodedata.normalize('NFC', k['kw']).lower().strip()}"
            seed[key] = {
                "vol": k.get("vol", 0),
                "ut": k.get("ut", ""),
                "ind": k.get("ind", ""),
                "loc": k.get("loc", ""),
            }
        META_SEED.write_text(json.dumps(seed, ensure_ascii=False), encoding="utf-8")
        return seed
    if META_SEED.exists():
        return json.loads(META_SEED.read_text(encoding="utf-8"))
    return {}


def main() -> None:
    ap = argparse.ArgumentParser(description="Build hosted SpySERP ranking volatility data")
    ap.add_argument("--from-sibling", action="store_true", help="Build offline from sibling ranking-diagnostic.json without calling API")
    args = ap.parse_args()

    t0 = time.time()
    PUBLIC_DATA.mkdir(parents=True, exist_ok=True)
    seed = export_seed_from_sibling()

    token = None if args.from_sibling else load_token()
    if not token:
        raise SystemExit("Missing SPYSERP_API_KEY (set env var or ~/.config/spyserp/api_key)")

    client = SpySerpClient(token)
    proj_map = client.projects()
    pulled: dict[str, dict[str, Any]] = {}
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            futs = {ex.submit(pull_project, client, cfg, proj_map.get(cfg["pid"], {})): cfg["id"] for cfg in PROJECTS}
            for f in concurrent.futures.as_completed(futs):
                cid = futs[f]
                pulled[cid] = f.result()
    except Exception as exc:
        # Lỗi API (429, token...) thì giữ data cũ, không ghi đè, để trang vẫn deploy được
        if (PUBLIC_DATA / "rankings.json").exists():
            print(f"::warning::SpySERP lỗi, giữ data cũ: {str(exc)[:200]}")
            return
        raise

    # KW bổ sung từ bộ Ưu tiên: lấy ranking ở dự án Ưu tiên, gộp vào đúng bộ theo Intent bộ tổng (không có số đối thủ)
    extra_dates: set[str] = set()
    if EXTRA_SEED.exists():
        ex_cfg = json.loads(EXTRA_SEED.read_text(encoding="utf-8"))
        ex_map = ex_cfg.get("keywords", {})
        xpid = ex_cfg.get("source_project")
        if ex_map and xpid:
            try:
                cx = pull_project(client, {"id": "_extra", "pid": xpid, "se": SE_MOBILE, "label": "", "group": "", "competitors": False}, proj_map.get(xpid, {}))
                nk = lambda t: re.sub(r"\s+", " ", unicodedata.normalize("NFC", t).strip().lower())
                have = {cid: {nk(r["kw"]) for r in c["keywords"].values()} for cid, c in pulled.items()}
                added = 0
                for kid, rec in cx["keywords"].items():
                    sid = ex_map.get(nk(rec["kw"]))
                    if sid in pulled and nk(rec["kw"]) not in have[sid] and rec["hist"]:
                        rec["xs"] = max(rec["hist"])
                        pulled[sid]["keywords"]["x" + kid] = rec
                        have[sid].add(nk(rec["kw"]))
                        extra_dates.update(rec["hist"])
                        added += 1
                print(f"     Extra: {added}/{len(ex_map)} KW từ dự án {xpid}")
            except Exception as exc:
                print(f"::warning::Không lấy được KW bổ sung từ dự án {xpid}: {str(exc)[:160]}")

    # Đối chiếu Sheet: bỏ KW thừa (có trên SpySERP, không còn trên Sheet); KW nằm nhầm dự án thì chuyển về bộ theo Intent bộ tổng
    if MEMBER_SEED.exists():
        mem = json.loads(MEMBER_SEED.read_text(encoding="utf-8"))
        nk2 = lambda t: re.sub(r"\s+", " ", unicodedata.normalize("NFC", t).strip().lower())
        side = {k: set(mem.get(k, [])) for k in ("blog", "tool")}
        job = mem.get("job", {})
        stat = {"bo": 0, "chuyen": 0, "trung": 0, "noi": 0}
        def nod(t: str) -> str:
            t = unicodedata.normalize("NFD", t).replace("đ", "d")
            return "".join(ch for ch in t if unicodedata.category(ch) != "Mn")
        job_nod = {nod(k): k for k in job}
        # chỉ mục KW đúng bộ: norm -> key trong cluster
        idx = {cid: {nk2(r["kw"]): kid for kid, r in c["keywords"].items() if job.get(nk2(r["kw"])) == cid} for cid, c in pulled.items()}

        def attach(tgt: str, n: str, rec: dict, comp: dict | None, src_label: str) -> str:
            """Gắn KW (lịch sử) vào bộ tgt. Bộ tgt đã có KW thì chỉ nối các mốc trước mốc đầu của nó (KW mới thêm lại vào dự án đúng)."""
            tc = pulled[tgt]
            if n in idx[tgt]:
                cur = tc["keywords"][idx[tgt][n]]
                first = min(cur["hist"]) if cur["hist"] else "9999"
                old = {d: v for d, v in rec["hist"].items() if d < first}
                if not old:
                    return "trung"
                cur["hist"].update(old)
                cur["mv"] = f"{src_label} (trước {first[8:10]}/{first[5:7]})"
                if comp:
                    cc = tc["competitors"].setdefault(idx[tgt][n], {})
                    for ck, hh in comp.items():
                        for d, v in hh.items():
                            if d < first:
                                cc.setdefault(ck, {}).setdefault(d, v)
                return "noi"
            rec["mv"] = src_label
            key = "m" + str(len(tc["keywords"])) + "_" + n[:20]
            tc["keywords"][key] = rec
            if comp:
                tc["competitors"][key] = comp
            idx[tgt][n] = key
            return "chuyen"

        for cid, c in pulled.items():
            for kid in list(c["keywords"]):
                rec = c["keywords"][kid]
                n = nk2(rec["kw"])
                if cid in side:
                    if side[cid] and n not in side[cid]:
                        del c["keywords"][kid]; stat["bo"] += 1
                    continue
                tgt = job.get(n)
                if tgt is None and job.get(job_nod.get(nod(n), "")) is not None:
                    alias = job_nod[nod(n)]  # bản không dấu / sai chính tả của KW trên Sheet
                    old_kw = rec["kw"]
                    tgt, n = job[alias], alias
                    rec["kw"] = alias
                    if tgt == cid and alias not in idx[cid]:
                        rec["mv"] = f"bản cũ: {old_kw}"
                        idx[cid][alias] = kid
                        continue
                    if tgt == cid:
                        del c["keywords"][kid]
                        stat[attach(cid, n, rec, c["competitors"].get(kid), f"bản cũ: {old_kw}")] += 1
                        continue
                if tgt is None:
                    del c["keywords"][kid]; stat["bo"] += 1
                elif tgt != cid:
                    del c["keywords"][kid]
                    if tgt in pulled:
                        stat[attach(tgt, n, rec, c["competitors"].get(kid), c["label"])] += 1
                    else:
                        stat["bo"] += 1
        print(f"     Đối chiếu Sheet: bỏ {stat['bo']} KW thừa · chuyển {stat['chuyen']} KW về đúng bộ · nối lịch sử {stat['noi']} KW · bỏ {stat['trung']} bản trùng")

    # Preserve canonical cluster order & build unified date list
    clusters_meta = []
    all_dates_set: set[str] = set()
    for cfg in PROJECTS:
        c = pulled[cfg["id"]]
        all_dates_set.update(c["dates"])
    all_dates_set.update(extra_dates)
    all_dates = sorted(all_dates_set)
    date_to_idx = {d: i for i, d in enumerate(all_dates)}

    # Compact keyword representation:
    # hist stored as sparse dict {date_index_str: rank_int_or_101} to minimize JSON payload for fast web load!
    ind_seed = json.loads(IND_SEED.read_text(encoding="utf-8")) if IND_SEED.exists() else {"kw": {}, "focus14": [], "all": []}
    compact_kws = []
    for cfg in PROJECTS:
        c = pulled[cfg["id"]]
        clusters_meta.append({
            "id": c["id"],
            "pid": c["pid"],
            "label": c["label"],
            "group": c["group"],
            "dates": [date_to_idx[d] for d in c["dates"]],
            "latest": c["dates"][-1] if c["dates"] else None,
            "kw_count": len(c["keywords"]),
            "running": c["running"],
            "next_check": c["next_check"],
            "invalid_runs": c["invalid_runs"],
            "comp": c["comp_keys"],
            "anomalies": {str(date_to_idx[d]): v for d, v in c["anomalies"].items()},
            "device": c["device"],
        })
        for kid, rec in c["keywords"].items():
            skey = f"{c['id']}||{unicodedata.normalize('NFC', rec['kw']).lower().strip()}"
            meta = seed.get(skey, {})
            ut = meta.get("ut", "")
            ur = rec.get("ur", "")
            comp = c["competitors"].get(kid)
            item = {
                "k": rec["kw"],
                "c": c["id"],
                "v": meta.get("vol", 0),
                "i": meta.get("ind", ""),
                "l": meta.get("loc", ""),
                "ut": ut,
                "ur": ur,
                "w": 1 if is_wrong_url(ut, ur) else 0,
                "h": {str(date_to_idx[d]): r for d, r in rec["hist"].items() if d in date_to_idx},
            }
            if rec.get("mv"):
                item["mv"] = rec["mv"]  # KW nằm ở dự án SpySERP của bộ khác
            if rec.get("xs"):
                item["xs"] = rec["xs"]  # KW bổ sung: lượt quét cuối ở dự án Ưu tiên
            if c["id"] in IND_SETS:
                inds = ind_seed["kw"].get(re.sub(r"\s+", " ", unicodedata.normalize("NFC", rec["kw"]).strip().lower()))
                if inds:
                    item["n"] = inds
            if comp:
                # cp = {"topcv": {date_index: rank}, ...} (101 = ngoài Top 50)
                item["cp"] = {ck: {str(date_to_idx[d]): r for d, r in hist.items() if d in date_to_idx} for ck, hist in comp.items()}
            compact_kws.append(item)

    # Sort by volume desc then keyword
    compact_kws.sort(key=lambda x: (-x["v"], x["k"]))

    now_vn = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=7)).strftime("%Y-%m-%d %H:%M:%S GMT+7")
    payload = {
        "meta": {
            "project": "CareerViet SEO — SpySERP Rank Volatility Monitor",
            "synced_at": now_vn,
            "duration_sec": round(time.time() - t0, 2),
            "depth": RANK_DEPTH,
            "api_calls": client.calls,
            "cache_hits": client.cache_hits,
            "total_kw": len(compact_kws),
            "total_vol": sum(x["v"] for x in compact_kws),
        },
        "dates": all_dates,
        "milestones": MILESTONES,
        "industries": {"focus14": ind_seed.get("focus14", []), "all": ind_seed.get("all", [])},
        "competitors": [
            {"key": "topcv", "label": "TopCV", "domain": "topcv.vn"},
            {"key": "vnw", "label": "VietnamWorks", "domain": "vietnamworks.com"},
            {"key": "vl24h", "label": "Vieclam24h", "domain": "vieclam24h.vn"},
        ],
        "clusters": clusters_meta,
        "keywords": compact_kws,
    }

    # Không có lượt quét mới (mọi thứ trừ meta giống bản cũ) thì giữ nguyên file, workflow không commit / deploy
    old_path = PUBLIC_DATA / "rankings.json"
    if old_path.exists():
        try:
            old = json.loads(old_path.read_text(encoding="utf-8"))
            if {k: v for k, v in old.items() if k != "meta"} == json.loads(json.dumps({k: v for k, v in payload.items() if k != "meta"}, ensure_ascii=False)):
                print(f"[SKIP] Không có lượt quét mới trên SpySERP · {client.calls} calls / {client.cache_hits} cache hits")
                return
        except Exception:
            pass

    raw_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    (PUBLIC_DATA / "rankings.json").write_text(raw_json, encoding="utf-8")
    (PUBLIC_DATA / "rankings.js").write_text(f"window.__CRV_TRACKER_DATA__={raw_json};\n", encoding="utf-8")

    print(f"[OK] Built hosted tracker data in {payload['meta']['duration_sec']}s")
    print(f"     Keywords: {len(compact_kws):,} · Dates: {len(all_dates)} ({all_dates[0]} -> {all_dates[-1]})")
    print(f"     Payload size: {len(raw_json)/1024:.1f} KB · SpySERP: {client.calls} calls / {client.cache_hits} cache hits")


if __name__ == "__main__":
    main()
