# 台灣室內排球場地圖

整合全台灣排球場的地圖，以室內與風雨球場為主，室外球場也查得到（網站上要打開「室外」才顯示），給找場地、找臨打的人當參考。

- 網站：https://arlong.is-a.dev/volley-map/
- 這是民間整理的參考資料，不是官方資訊。出發前請先向場館確認開放時間與收費。

## 資料來源

場館資料取自運動部「全國運動場館資訊網」（https://iplay.sports.gov.tw），依政府網站資料開放宣告使用。本站與運動部沒有合作關係，也不代表該機關背書。資料經過篩選與整理（只收場館頁確實有排球場的、清掉版面殘字、不放承辦人信箱），原始內容以官方場館頁為準。

## 更新

每週一早上由 GitHub Actions 重抓一次。手動更新：

```sh
python3 -m unittest scripts/test_build_data.py
sh scripts/update.sh
```

## 本機預覽

```sh
cd site && python3 -m http.server 8765 --bind 127.0.0.1
```

設定（Google 地圖金鑰、回報表單網址）在 `site/config.js`。
