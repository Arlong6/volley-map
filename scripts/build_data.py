#!/usr/bin/env python3
"""第三階段：把清單與明細整理成網站用的 site/data/venues.json。

用法：build_data.py work/lists.json work/details.json site/data/venues.json [work/review.json]

收錄規則
  - 官方把排球場標為「室內設施」或「半室內(風雨型)」的場館：收錄。
  - 官方標室外或沒分類、但場館名稱像室內建物的：只有在排球場區塊寫了二樓以上／地下樓層，
    或附屬設施有空調時才收，並標 inferred（網站上會提示「推定，請先確認」）。其餘寫進 review 清單。
  - 座標不在臺澎金馬範圍內的：不收，寫進 review 清單。
文字欄位（收費、開放資訊、聯絡）一律照官方原文，不改寫。
"""
import datetime
import json
import os
import re
import sys
from pathlib import Path

SOURCE_NAME = "運動部全國運動場館資訊網"
SOURCE_URL = "https://iplay.sports.gov.tw"
UPPER_FLOOR = re.compile(r"(?:[2-9２-９二三四五六七八九十]\s*[樓F])|(?:B\s*\d)|地下", re.I)
VALID_FLOOR = re.compile(r"^(?:地下)?[1-9１-９一二三四五六七八九十]\d?\s*樓$")
VOLLEY = re.compile(r"排.{0,3}球")
UNRELATED = re.compile(r"健身|重量|桌球|撞球|游泳|泳池|韻律|舞蹈|攀岩|田徑|跑道|網球|棒球|壘球|高爾夫|射箭|射擊|技擊|柔道|跆拳|體操|溜冰|直排輪|保齡|壁球|教室")
INDOOR_NAME = re.compile(r"體育館|活動中心|禮堂|運動中心|體育中心|室內|球館")
OUTDOOR_NAME = re.compile(r"前|旁|外|操場|田徑")
CITY_RE = re.compile(r"^\s*(?:\d{3,6})?\s*(.{2}[縣市])\s*(.{1,4}?[區鄉鎮市])")


def rent_code(text):
    if not text:
        return None
    if "免費" in text:
        return "free"
    if "付費" in text:
        return "paid"
    if "不開放" in text:
        return "none"
    return None


def clean(s):
    if s is None:
        return ""
    s = str(s).replace("\r", "")
    s = re.sub(r"[ \t\u3000]+", " ", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    s = s.strip()
    return "" if s in ("無", "null", "None", "-") else s


def tidy_time(s):
    """官方把 17:00 寫成 17:0，補成兩位數；其餘文字不動。"""
    return re.sub(r"(?<!\d)(\d{1,2}):(\d)(?!\d)", lambda m: f"{int(m.group(1)):02d}:0{m.group(2)}", s)


def court_view(f):
    # 官方頁面沒填附屬設施時會留下「無」和斜線，不是設施
    amen = [a.strip() for a in f.get("amenities", []) if a and a.strip() not in ("無", "") and a.strip("/ ")]
    floor = clean(f.get("floor"))
    # 只清掉版面殘留：連結提示字、沒填內容的欄位名稱
    contact = clean(f.get("contact")).replace("寫信給租借承辦人", "")
    contact = re.sub(r"\s*(?:電子郵件信箱|傳真)：\s*無(?=\s|$)", "", contact)
    contact = re.sub(r"\s*(?:電子郵件信箱|傳真)：\s*$", "", re.sub(r"\s{2,}", " ", contact)).strip()
    return {
        "name": clean(f.get("name")),
        "floor": floor if VALID_FLOOR.match(floor) else "",
        "ac": any("空調" in a for a in amen),
        "amenities": amen,
        "rent": rent_code(f.get("rent")),
        "rentText": clean(f.get("rent")),
        "fee": clean(f.get("fee")),
        "contact": contact,
        "open": tidy_time(clean(f.get("open"))),
        "audience": clean(f.get("audience")),
        "grade": clean(f.get("grade")),
    }


EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")


def without_email(contact):
    """公開版不放承辦人信箱（不少是私人信箱）。電話與單位保留，信箱請使用者到官方場館頁看。"""
    s = re.sub(r"\s*電子郵件信箱：\s*" + EMAIL.pattern, "", contact)
    s = EMAIL.sub("", s)
    return re.sub(r"\s{2,}", " ", s).strip(" ，,")


def main():
    lists = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    details = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
    out = Path(sys.argv[3])
    review_path = Path(sys.argv[4]) if len(sys.argv) > 4 else None
    V, inout = lists["venues"], lists["inout"]
    venues, review = [], []
    # 人工判讀結果：scripts/overrides.json，{ "場館編號": {"kind": "indoor", "why": "..."} 或 {"exclude": true, "why": "..."} }
    ov_path = Path(__file__).with_name("overrides.json")
    overrides = json.loads(ov_path.read_text(encoding="utf-8")) if ov_path.exists() else {}
    overrides = {k: v for k, v in overrides.items() if not k.startswith("_")}

    for gid, d in details.items():
        od = d.get("odata") or {}
        base = V.get(gid, {})
        name = clean(od.get("Name") or base.get("Name"))
        facs = d.get("facilities", [])
        courts = [court_view(f) for f in facs if VOLLEY.search(f.get("name", "")) and "沙灘" not in f.get("name", "")]
        sand = [court_view(f) for f in facs if VOLLEY.search(f.get("name", "")) and "沙灘" in f.get("name", "")]
        in_api = gid in V
        text = f"{name} {od.get('Introduction') or ''}"
        shared = False
        official = inout.get(gid)
        sand_only = False
        if not courts:
            if sand and official not in ("indoor", "semi"):
                # 只有沙灘排球場：當室外球場收，球場名稱會寫明是沙灘
                courts, sand_only = sand, True
            elif official == "outdoor":
                # 室外場館沒有排球場區塊時，只有場館名稱或簡介明講排球才當共用場地收。
                # 官方的排球分類常把只有籃球場、網球場的操場也列進來，不能照單全收。
                rest = [court_view(f) for f in facs if not UNRELATED.search(f.get("name", ""))]
                if in_api and "排球" in text and rest:
                    courts, shared = rest, True
                else:
                    review.append({"id": gid, "name": name, "reason": "官方列為室外排球場館，但場館頁沒有排球場",
                                   "official": official, "facilities": [f.get("name") for f in facs]})
                    continue
            # 場館頁沒有名稱帶「排球」的設施。官方 API 有列它、或名稱簡介提到排球，才當成共用場地收錄
            elif in_api and ("type" in lists["via"].get(gid, []) or "排球" in text):
                courts = [court_view(f) for f in facs if not UNRELATED.search(f.get("name", ""))]
                shared = True
            else:
                review.append({"id": gid, "name": name, "reason": "官方搜尋有列，但 API 與場館頁都沒有排球場",
                               "official": inout.get(gid), "facilities": [f.get("name") for f in facs]})
                continue
        kind = inout.get(gid)
        inferred = False
        forced = overrides.get(gid)
        if forced:
            if forced.get("exclude"):
                continue
            kind, inferred = forced.get("kind", "indoor"), True
        elif kind not in ("indoor", "semi"):
            # 只有名稱像室內建物（體育館、活動中心…）的才考慮推定成室內；
            # 操場、籃球場就算寫了樓層或空調，也照官方當室外
            building = bool(INDOOR_NAME.search(name)) and not sand_only
            strong = building and any(c["ac"] or UPPER_FLOOR.search(c["floor"]) for c in courts)
            named = building and not OUTDOOR_NAME.search(name) and any(c["floor"] for c in courts)
            if strong or named:
                kind, inferred = "indoor", True
            elif sand_only or (kind == "outdoor" and (not building or OUTDOOR_NAME.search(name))):
                # 官方標室外、名稱也不像室內建物：照官方收成室外球場（網站預設不顯示，要打開「室外」）
                kind = "outdoor"
            else:
                # 名稱像室內建物、官方卻標室外或沒分類，又沒有樓層或空調佐證：兩邊都不敢寫，留給人工判讀
                review.append({"id": gid, "name": name,
                               "reason": "名稱像室內建物，但官方標室外或沒分類，且沒有樓層或空調佐證" if building
                               else "官方沒有分類室內外，且沒有樓層或空調佐證",
                               "official": inout.get(gid), "courts": [(c["name"], c["floor"]) for c in courts],
                               "intro": clean(od.get("Introduction"))})
                continue

        lat, lng = od.get("Lat"), od.get("Lng")
        if (lat is None or lng is None) and base.get("LatLng"):
            try:
                lat, lng = (float(x) for x in base["LatLng"].split(","))
            except ValueError:
                lat = lng = None
        if lat is None or lng is None or not (21.5 <= lat <= 26.6 and 117.9 <= lng <= 122.3):
            review.append({"id": gid, "name": name, "reason": "座標缺漏或超出臺灣範圍", "lat": lat, "lng": lng})
            continue

        addr = clean(od.get("Addr") or base.get("Address"))
        m = CITY_RE.match(addr)
        city = base.get("City") or (m.group(1) if m else "")
        city = city.replace("(馬祖)", "")
        dist = m.group(2) if m else ""

        court_rents = [c["rent"] for c in courts if c["rent"]]
        if "paid" in court_rents:
            rent = "paid"
        elif "free" in court_rents:
            rent = "free"
        elif court_rents:
            rent = "none"
        else:
            rent = rent_code(base.get("RentState")) or "unknown"

        year = od.get("EnableYear")
        venues.append({
            "id": int(gid),
            "name": name,
            "city": city,
            "dist": dist,
            "addr": addr,
            "tel": clean(od.get("OperationTel") or base.get("OperationTel")),
            "lat": round(float(lat), 6),
            "lng": round(float(lng), 6),
            "kind": kind,
            "inferred": inferred,
            "shared": shared,
            "rent": rent,
            "courts": courts,
            "web": clean(od.get("WebUrl")),
            "transit": clean(od.get("PublicTransport")),
            "intro": clean(od.get("Introduction")),
            "park": clean(od.get("ParkType")),
            "year": (int(year) + 1911) if isinstance(year, int) and 0 < year < 200 else None,
            "notice": clean(od.get("Declaration")),
            "owner": "國民運動中心" if "國民運動中心" in (base.get("LandAttrName") or "") else "",
        })

    # 這次沒抓到明細（官方頁面一時回錯誤）但清單裡還有的場館，沿用上次的資料，不讓它從地圖上消失。
    # 清單裡已經沒有的、或這次有抓到但被規則排除的，不沿用。
    try:
        previous = json.loads(out.read_text(encoding="utf-8")) if out.exists() else {}
    except ValueError:
        previous = {}
    kept = [v for v in previous.get("venues", [])
            if str(v.get("id")) not in details and (str(v.get("id")) in V or str(v.get("id")) in inout)]
    if kept:
        venues.extend(kept)
        print(f"沿用上次資料 {len(kept)} 處（這次沒抓到明細）: {[v['id'] for v in kept]}")

    venues.sort(key=lambda v: (v["city"], v["dist"], v["name"]))
    # 預設不公開信箱；設 KEEP_EMAIL=1 才保留
    if os.environ.get("KEEP_EMAIL") != "1":
        for v in venues:
            for c in v["courts"]:
                c["contact"] = without_email(c["contact"])
    payload = {
        "meta": {
            # 抓取日＝明細檔寫入的日子（臺灣時間），不是整理資料的日子
            "fetched": datetime.datetime.fromtimestamp(
                Path(sys.argv[2]).stat().st_mtime, datetime.timezone(datetime.timedelta(hours=8))
            ).date().isoformat(),
            "source": SOURCE_NAME,
            "sourceUrl": SOURCE_URL,
            "count": len(venues),
        },
        "venues": venues,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    # 防呆：官方網站改版或抓取中斷時，場館數會大幅減少，這時不要覆蓋現有資料
    min_ratio = float(os.environ.get("MIN_RATIO", "0"))
    if min_ratio and out.exists():
        old = (previous.get("meta") or {}).get("count", 0)
        if old and len(venues) < old * min_ratio:
            print(f"中止：新資料只有 {len(venues)} 處，現有 {old} 處，少太多，沒有覆蓋。", file=sys.stderr)
            sys.exit(1)
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if review_path:
        review_path.write_text(json.dumps(review, ensure_ascii=False, indent=1), encoding="utf-8")

    from collections import Counter
    print(f"收錄 {len(venues)}，待人工判讀 {len(review)}")
    print("類型", dict(Counter(v["kind"] for v in venues)), "| 推定室內", sum(v["inferred"] for v in venues))
    print("租借", dict(Counter(v["rent"] for v in venues)))
    print("有收費說明", sum(any(c["fee"] for c in v["courts"]) for v in venues),
          "| 有排球場區塊", sum(bool(v["courts"]) for v in venues),
          "| 有電話", sum(bool(v["tel"]) for v in venues),
          "| 有行政區", sum(bool(v["dist"]) for v in venues))
    print("檔案大小 KB", round(out.stat().st_size / 1024))


if __name__ == "__main__":
    main()
