#!/usr/bin/env python3
"""第一階段：抓全國排球場館清單與室內外分類。

資料來源：運動部「全國運動場館資訊網」 https://iplay.sports.gov.tw
授權：政府網站資料開放宣告（無償、可加值利用，須註明出處、不得竄改）。

輸出 work/lists.json：
  venues    官方 API 回傳的場館基本資料（以 GymID 為鍵）
  inout     GymID -> "indoor" | "semi"（風雨型）| "outdoor"，來自官方搜尋的室內外篩選
  via       GymID -> 這筆是從哪個查詢來的（type=設施項目排球場館, keyword=關鍵字排球）
"""
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

BASE = "https://iplay.sports.gov.tw"
UA = "Mozilla/5.0 (compatible; venue-data-fetch)"
DELAY = 0.4

# 官方搜尋頁的縣市代碼
CITIES = {
    "基隆市": 4, "臺北市": 2, "新北市": 5, "桃園市": 6, "新竹市": 8, "新竹縣": 7,
    "苗栗縣": 9, "臺中市": 10, "彰化縣": 11, "南投縣": 12, "雲林縣": 13,
}
VOLLEYBALL_TYPE_ID = 142  # 設施項目「排球場館」
BALL_KIND_ID = 27         # 設施類型「球類運動設施」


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


def city_codes():
    """從搜尋頁讀出完整縣市代碼，避免寫死的對照表過期。"""
    html = get(f"{BASE}/GymSearch/SearchQuery")
    m = re.search(r'(?s)<select[^>]*id="aCityID"[^>]*>(.*?)</select>', html)
    codes = {}
    if m:
        for val, name in re.findall(r'<option[^>]*value="(\d+)"[^>]*>([^<]+)</option>', m.group(1)):
            codes[name.strip()] = int(val)
    return codes or CITIES


def api_list(city, **params):
    q = {"$format": "application/json;odata.metadata=none", "City": city}
    q.update(params)
    url = f"{BASE}/api/GymSearchAllList?" + urllib.parse.urlencode(q, quote_via=urllib.parse.quote)
    data = json.loads(get(url))
    return data["value"] if isinstance(data, dict) else data


def web_ids(city_id, inout):
    """官方搜尋頁：排球場館 + 室內外條件，逐頁收集場館編號。"""
    ids, page = [], 1
    while True:
        q = {"City": city_id, "Kind": BALL_KIND_ID, "GymType": VOLLEYBALL_TYPE_ID, "InOutID": inout}
        if page > 1:
            q["page"] = page
        html = get(f"{BASE}/GymSearch/SearchQuery?" + urllib.parse.urlencode(q))
        found = []
        for i in re.findall(r"(?i)/gyminfo/index/(\d+)", html):
            if i not in found:
                found.append(i)
        new = [i for i in found if i not in ids]
        ids.extend(new)
        pages = [int(p) for p in re.findall(r"SearchQuery\?page=(\d+)", html)]
        last = max(pages) if pages else 1
        if not new or page >= last:
            break
        page += 1
        time.sleep(DELAY)
    return ids


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "work/lists.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    codes = city_codes()
    venues, via, inout = {}, {}, {}
    for city, cid in codes.items():
        by_type = api_list(city, GymType="排球場館")
        time.sleep(DELAY)
        by_kw = api_list(city, Keyword="排球")
        time.sleep(DELAY)
        for src, rows in (("type", by_type), ("keyword", by_kw)):
            for r in rows:
                gid = str(r["GymID"])
                r["City"] = city
                venues[gid] = r
                via.setdefault(gid, [])
                if src not in via[gid]:
                    via[gid].append(src)
        counts = {}
        # 先標室外，再讓風雨型、室內覆蓋：同一場館若同時有室內與室外排球場，以室內為準
        for code, label in (("O", "outdoor"), ("IO", "semi"), ("I", "indoor")):
            ids = web_ids(cid, code)
            counts[label] = len(ids)
            for gid in ids:
                inout[gid] = label
            time.sleep(DELAY)
        print(f"{city}: 設施項目 {len(by_type)} / 關鍵字 {len(by_kw)} / 室內 {counts['indoor']} 風雨 {counts['semi']} 室外 {counts['outdoor']}", flush=True)
    out.write_text(json.dumps({"venues": venues, "via": via, "inout": inout}, ensure_ascii=False), encoding="utf-8")
    print(f"共 {len(venues)} 個場館，寫入 {out}")


if __name__ == "__main__":
    main()
