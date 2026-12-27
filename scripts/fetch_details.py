#!/usr/bin/env python3
"""第二階段：抓室內／風雨型排球場館的明細。

每個場館兩個請求：
  1. 官方 API  /odata/Gym(id)       場館層級：官網、交通、簡介、停車
  2. 場館頁    /gyminfo/index/{id}  設施層級：排球場的樓層、附屬設施、租借、收費、開放資訊

用法：fetch_details.py work/lists.json work/details.json [快取資料夾]
已抓過的場館會從 details.json 續跑，不重抓。
"""
import html as htmllib
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

BASE = "https://iplay.sports.gov.tw"
UA = "Mozilla/5.0 (compatible; venue-data-fetch)"
DELAY = 0.35
INDOOR_NAME = ("體育館", "活動中心", "禮堂", "室內", "綜合球館", "運動中心", "體育中心")
LABELS = ("場地分級：", "開放對象：", "附屬設施：", "場地租借資訊", "租金收費方式：", "租借請洽：", "開放資訊", "設施照片")


def get(url, tries=3):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode("utf-8", errors="replace")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"抓取失敗 {url}: {last}")


def to_lines(fragment):
    t = re.sub(r"(?s)<(script|style)[^>]*>.*?</\1>", "", fragment)
    t = re.sub(r"(?s)<!--.*?-->", "", t)
    t = re.sub(r"(?i)<br\s*/?>", "\n", t)
    t = re.sub(r"<[^>]+>", "\n", t)
    t = htmllib.unescape(t)
    return [re.sub(r"\s+", " ", x).strip() for x in t.split("\n") if x.strip()]


def parse_facilities(page):
    """回傳場館頁裡所有設施區塊；每塊是 {name, floor, grade, audience, amenities, rent, fee, contact, open}。"""
    heads = list(re.finditer(r'<div id="heading_(\d+)" data-facility-name="([^"]*)"', page))
    out = []
    for i, m in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else len(page)
        block = page[m.start():end]
        # 最後一個設施區塊後面接的是評論、頁尾，切掉
        cut = block.find('id="heading06"')
        if cut > 0:
            block = block[:cut]
        fm = re.search(r"(?s)<h4>\s*(?:<span>\[([^\]]*)\]</span>)?", block)
        floor = (fm.group(1) or "").strip() if fm else ""
        lines = to_lines(block)
        sections, cur = {}, None
        for ln in lines:
            hit = next((lb for lb in LABELS if ln.startswith(lb)), None)
            if hit:
                cur = hit
                rest = ln[len(hit):].strip()
                sections.setdefault(cur, [])
                if rest:
                    sections[cur].append(rest)
            elif cur:
                sections[cur].append(ln)
        amen = [a.strip() for a in sections.get("附屬設施：", []) if a.strip() and a.strip() != "/"]
        rent_lines = sections.get("場地租借資訊", [])
        out.append({
            "name": htmllib.unescape(m.group(2)).strip(),
            "floor": floor,
            "grade": " ".join(sections.get("場地分級：", [])).strip(),
            "audience": " ".join(sections.get("開放對象：", [])).strip(),
            "amenities": amen,
            "rent": rent_lines[0] if rent_lines else "",
            "fee": "\n".join(sections.get("租金收費方式：", [])).strip(),
            "contact": " ".join(sections.get("租借請洽：", [])).strip(),
            "open": "\n".join(sections.get("開放資訊", [])).strip(),
        })
    return out


def candidates(lists):
    V, io = lists["venues"], lists["inout"]
    ids = [g for g, label in io.items() if label in ("indoor", "semi")]
    # 官方標室外或沒分類、但名稱明顯是室內建物的，也抓來人工判讀
    for g, v in V.items():
        if io.get(g) in (None, "outdoor") and any(k in v["Name"] for k in INDOOR_NAME):
            ids.append(g)
    return sorted(set(ids), key=int)


def main():
    lists = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    out = Path(sys.argv[2])
    cache = Path(sys.argv[3]) if len(sys.argv) > 3 else None
    if cache:
        cache.mkdir(parents=True, exist_ok=True)
    done = json.loads(out.read_text(encoding="utf-8")) if out.exists() else {}
    ids = candidates(lists)
    print(f"候選 {len(ids)} 個，已完成 {len(done)} 個", flush=True)
    fails = []
    for n, gid in enumerate(ids, 1):
        if gid in done:
            continue
        try:
            cf = cache / f"{gid}.html" if cache else None
            if cf and cf.exists():
                page = cf.read_text(encoding="utf-8")
            else:
                page = get(f"{BASE}/gyminfo/index/{gid}")
                if cf:
                    cf.write_text(page, encoding="utf-8")
                time.sleep(DELAY)
            try:
                od = json.loads(get(f"{BASE}/odata/Gym({gid})?$format=application/json;odata.metadata=none", tries=2))
            except Exception as e:  # noqa: BLE001
                # 少數場館官方 API 查不到，改用清單裡的基本資料，場館頁的設施明細照收
                print(f"API 無資料 {gid}: {e}", flush=True)
                od = {}
            time.sleep(DELAY)
            done[gid] = {
                "odata": {k: od.get(k) for k in (
                    "ID", "GymType", "Name", "Addr", "OperationTel", "WebUrl", "ParkType", "EnableYear",
                    "Introduction", "Lat", "Lng", "PublicTransport", "Declaration", "DeclarationUrl",
                    "PassEasyEle", "PassEasyToilet", "PassEasyWay", "PassEasyParking")},
                "facilities": parse_facilities(page),
            }
        except Exception as e:  # noqa: BLE001
            fails.append(gid)
            print(f"失敗 {gid}: {e}", flush=True)
        if n % 25 == 0:
            out.write_text(json.dumps(done, ensure_ascii=False), encoding="utf-8")
            print(f"進度 {n}/{len(ids)}", flush=True)
    out.write_text(json.dumps(done, ensure_ascii=False), encoding="utf-8")
    print(f"完成 {len(done)}/{len(ids)}，失敗 {len(fails)}: {fails}")


if __name__ == "__main__":
    main()
