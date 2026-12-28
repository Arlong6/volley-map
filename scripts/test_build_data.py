"""資料整理規則的測試。執行：/usr/bin/python3 -m unittest scripts/test_build_data.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import build_data as bd  # noqa: E402
import fetch_details as fd  # noqa: E402


def fac(name="排球場(館)", floor="", amenities=(), rent="付費對外場地租借", **kw):
    return {"name": name, "floor": floor, "amenities": list(amenities), "rent": rent,
            "fee": kw.get("fee", ""), "contact": kw.get("contact", ""), "open": kw.get("open", ""),
            "audience": "", "grade": "無"}


def run_build(lists, details, old=None, min_ratio=None):
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        (t / "l.json").write_text(json.dumps(lists), encoding="utf-8")
        (t / "d.json").write_text(json.dumps(details), encoding="utf-8")
        if old is not None:
            (t / "out.json").write_text(json.dumps(old), encoding="utf-8")
        env = dict(os.environ)
        if min_ratio:
            env["MIN_RATIO"] = str(min_ratio)
        r = subprocess.run([sys.executable, str(Path(__file__).with_name("build_data.py")),
                            str(t / "l.json"), str(t / "d.json"), str(t / "out.json"), str(t / "rev.json")],
                           capture_output=True, text=True, env=env)
        out = json.loads((t / "out.json").read_text(encoding="utf-8"))
        rev = json.loads((t / "rev.json").read_text(encoding="utf-8")) if (t / "rev.json").exists() else []
        return r, out, rev


def venue(gid, name, **kw):
    return {"GymID": gid, "Name": name, "City": "臺北市", "Address": "臺北市大安區和平東路一段162號",
            "OperationTel": "02-12345678", "LatLng": "25.02,121.52", "RentState": kw.get("rent", "付費對外場地租借"),
            "LandAttrName": "", "GymFuncList": "排球場"}


def odata(gid, name, lat=25.02, lng=121.52):
    return {"ID": gid, "Name": name, "Addr": "臺北市大安區和平東路一段162號", "OperationTel": "02-12345678",
            "Lat": lat, "Lng": lng, "Introduction": "", "EnableYear": 75}


class Helpers(unittest.TestCase):
    def test_rent_code(self):
        self.assertEqual(bd.rent_code("付費對外場地租借"), "paid")
        self.assertEqual(bd.rent_code("免費對外場地租借"), "free")
        self.assertEqual(bd.rent_code("不開放對外場地租借"), "none")
        self.assertIsNone(bd.rent_code(""))

    def test_tidy_time_pads_minutes_only(self):
        self.assertEqual(bd.tidy_time("平日開放 17:0~22:0"), "平日開放 17:00~22:00")
        self.assertEqual(bd.tidy_time("8:30~21:00"), "8:30~21:00")

    def test_court_view_drops_garbage_floor_and_empty_email(self):
        c = bd.court_view(fac(floor="THERE樓", amenities=["空調", "照明"], contact="電話 02-1 ，總務處 電子郵件信箱："))
        self.assertEqual(c["floor"], "")
        self.assertTrue(c["ac"])
        self.assertEqual(c["contact"], "電話 02-1 ，總務處")
        self.assertEqual(bd.court_view(fac(floor="地下1樓"))["floor"], "地下1樓")

    def test_court_view_drops_placeholder_amenities(self):
        c = bd.court_view(fac(amenities=["無", "//", "照明", " / "]))
        self.assertEqual(c["amenities"], ["照明"])

    def test_court_view_removes_link_hint_and_empty_fax(self):
        c = bd.court_view(fac(contact="電話 07-1 ，體衛組 電子郵件信箱： a@b.tw 寫信給租借承辦人 傳真："))
        self.assertEqual(c["contact"], "電話 07-1 ，體衛組 電子郵件信箱： a@b.tw")

    def test_court_view_drops_fields_filled_with_none(self):
        c = bd.court_view(fac(contact="電話 05-1 ，民政課 電子郵件信箱： 無 傳真： 無"))
        self.assertEqual(c["contact"], "電話 05-1 ，民政課")

    def test_without_email_keeps_phone_and_unit(self):
        self.assertEqual(bd.without_email("電話 07-1 ，體衛組 電子郵件信箱： a.b@c.edu.tw"), "電話 07-1 ，體衛組")
        self.assertEqual(bd.without_email("電話 07-1 ，體衛組 電子郵件信箱： a@b.tw 傳真： 07-2"), "電話 07-1 ，體衛組 傳真： 07-2")
        self.assertEqual(bd.without_email("電話 02-1 ，總務處"), "電話 02-1 ，總務處")

    def test_parse_facilities_reads_floor_fee_and_open(self):
        page = '''<div id="heading_5" data-facility-name="排球場"><div><h4><span>[2樓]</span> - 排球場</h4></div></div>
        <div id="collapse_5"><h3>排球場</h3><h4>場地分級：<span>無</span></h4><h4>開放對象：<span></span></h4>
        <h4>附屬設施：<span><span>空調</span>/<span>照明</span></span></h4><h4>場地租借資訊 </h4>
        <ul><li><span>付費對外場地租借</span></li><li><h4>租金收費方式：<span>300/時<br>假日加倍</span></h4></li>
        <li><h4>租借請洽：<span><a href="tel:1">電話 02-1</a>，體育組</span></h4></li></ul>
        <h4>開放資訊</h4><ul><li><span>不對外開放使用</span></li></ul><h4>設施照片</h4></div>'''
        f = fd.parse_facilities(page)[0]
        self.assertEqual((f["name"], f["floor"], f["rent"]), ("排球場", "2樓", "付費對外場地租借"))
        self.assertEqual(f["amenities"], ["空調", "照明"])
        self.assertEqual(f["fee"], "300/時\n假日加倍")
        self.assertEqual(f["open"], "不對外開放使用")


class Inclusion(unittest.TestCase):
    def setUp(self):
        self.lists = {
            "venues": {str(i): venue(i, n) for i, n in [(1, "甲大學體育館"), (2, "乙國中排球場"), (3, "丙大學體育館"),
                                                         (4, "丁國小活動中心前球場"), (6, "己國中風雨球場")]},
            "via": {"1": ["type"], "2": ["type"], "3": ["type"], "4": ["type"], "6": ["type"]},
            "inout": {"1": "indoor", "2": "outdoor", "3": "outdoor", "4": "outdoor", "5": "indoor", "6": "semi"},
        }
        self.details = {
            "1": {"odata": odata(1, "甲大學體育館"), "facilities": [fac(floor="2樓", amenities=["空調"], fee="3,000/時")]},
            "2": {"odata": odata(2, "乙國中排球場"), "facilities": [fac()]},
            "3": {"odata": odata(3, "丙大學體育館"), "facilities": [fac(floor="3樓")]},
            "4": {"odata": odata(4, "丁國小活動中心前球場"), "facilities": [fac(floor="1樓")]},
            "5": {"odata": odata(5, "戊國小活動中心"), "facilities": [fac(name="羽球場(館)", floor="1樓")]},
            "6": {"odata": odata(6, "己國中風雨球場"), "facilities": [fac(name="風雨球場", rent="免費對外場地租借")]},
        }

    def test_rules(self):
        r, out, rev = run_build(self.lists, self.details)
        self.assertEqual(r.returncode, 0, r.stderr)
        got = {v["id"]: v for v in out["venues"]}
        self.assertEqual(sorted(got), [1, 2, 3, 4, 6])
        self.assertEqual((got[1]["kind"], got[1]["inferred"], got[1]["rent"]), ("indoor", False, "paid"))
        # 官方標室外但寫在 3 樓：推定室內並標記
        self.assertTrue(got[3]["inferred"])
        # 官方列為排球場館、明細沒有排球字樣：當共用場地
        self.assertEqual((got[6]["kind"], got[6]["shared"], got[6]["rent"]), ("semi", True, "free"))
        # 室外排球場、活動中心「前」球場：照官方收成室外，不推定成室內
        self.assertEqual((got[2]["kind"], got[2]["inferred"]), ("outdoor", False))
        self.assertEqual((got[4]["kind"], got[4]["inferred"]), ("outdoor", False))
        # API 與頁面都沒有排球的，不收
        self.assertEqual(sorted(x["id"] for x in rev), ["5"])
        self.assertEqual(got[1]["dist"], "大安區")
        self.assertEqual(got[1]["year"], 1986)

    def test_outdoor_needs_a_volleyball_court_or_name(self):
        # 官方把只有籃球場的操場也列進排球分類：室外的不收
        self.lists["venues"]["7"] = venue(7, "庚國小籃球場")
        self.lists["via"]["7"] = ["type"]; self.lists["inout"]["7"] = "outdoor"
        self.details["7"] = {"odata": odata(7, "庚國小籃球場"), "facilities": [fac(name="籃球場")]}
        # 名稱明講排球、但設施區塊只寫「球場」：當共用場地收成室外
        self.lists["venues"]["8"] = venue(8, "辛國中籃排球場")
        self.lists["via"]["8"] = ["type"]; self.lists["inout"]["8"] = "outdoor"
        self.details["8"] = {"odata": odata(8, "辛國中籃排球場"), "facilities": [fac(name="綜合球場")]}
        _, out, rev = run_build(self.lists, self.details)
        got = {v["id"]: v for v in out["venues"]}
        self.assertNotIn(7, got)
        self.assertIn("7", [x["id"] for x in rev])
        self.assertEqual((got[8]["kind"], got[8]["shared"]), ("outdoor", True))

    def test_indoor_is_only_inferred_for_building_names(self):
        # 籃球場寫了 2 樓和空調：名稱不是室內建物，照官方當室外
        self.lists["venues"]["10"] = venue(10, "癸高中籃球場")
        self.lists["via"]["10"] = ["type"]; self.lists["inout"]["10"] = "outdoor"
        self.details["10"] = {"odata": odata(10, "癸高中籃球場"), "facilities": [fac(floor="2樓", amenities=["空調"])]}
        # 體育館被官方標室外、又沒有樓層或空調：不收，留給人工判讀
        self.lists["venues"]["11"] = venue(11, "子國中體育館")
        self.lists["via"]["11"] = ["type"]; self.lists["inout"]["11"] = "outdoor"
        self.details["11"] = {"odata": odata(11, "子國中體育館"), "facilities": [fac()]}
        _, out, rev = run_build(self.lists, self.details)
        got = {v["id"]: v for v in out["venues"]}
        self.assertEqual((got[10]["kind"], got[10]["inferred"]), ("outdoor", False))
        self.assertNotIn(11, got)
        self.assertIn("11", [x["id"] for x in rev])

    def test_sand_only_venue_is_outdoor(self):
        self.lists["venues"]["9"] = venue(9, "壬海濱公園")
        self.lists["via"]["9"] = ["type"]
        self.details["9"] = {"odata": odata(9, "壬海濱公園"), "facilities": [fac(name="沙灘排球場")]}
        _, out, _ = run_build(self.lists, self.details)
        got = {v["id"]: v for v in out["venues"]}
        self.assertEqual(got[9]["kind"], "outdoor")
        self.assertEqual(got[9]["courts"][0]["name"], "沙灘排球場")
        # 室內場館裡的沙灘排球場不算進室內球場
        self.details["1"]["facilities"].append(fac(name="沙灘排球場"))
        _, out, _ = run_build(self.lists, self.details)
        one = next(v for v in out["venues"] if v["id"] == 1)
        self.assertEqual([c["name"] for c in one["courts"]], ["排球場(館)"])

    def test_out_of_range_coordinates_are_rejected(self):
        self.details["1"]["odata"]["Lat"] = 0.0
        _, out, rev = run_build(self.lists, self.details)
        self.assertNotIn(1, [v["id"] for v in out["venues"]])
        self.assertIn("1", [x["id"] for x in rev])

    def test_keeps_previous_entry_when_detail_fetch_failed(self):
        # 明細沒抓到（官方頁面一時回錯誤）但清單裡還有：沿用上次的資料，不要讓場館消失
        _, prev, _ = run_build(self.lists, self.details)
        one = next(v for v in prev["venues"] if v["id"] == 1)
        one["name"] = "舊的一號"
        prev["venues"].append(dict(one, id=999, name="清單已沒有"))
        details = {k: v for k, v in self.details.items() if k != "1"}
        r, out, _ = run_build(self.lists, details, old=prev)
        self.assertEqual(r.returncode, 0, r.stderr)
        got = {v["id"]: v for v in out["venues"]}
        self.assertEqual(got[1]["name"], "舊的一號")
        self.assertNotIn(999, got)
        self.assertEqual(out["meta"]["count"], len(out["venues"]))
        self.assertIn("沿用", r.stdout)

    def test_refuses_to_overwrite_when_count_collapses(self):
        old = {"meta": {"count": 100}, "venues": []}
        r, out, _ = run_build(self.lists, self.details, old=old, min_ratio=0.85)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(out["meta"]["count"], 100)


if __name__ == "__main__":
    unittest.main()
