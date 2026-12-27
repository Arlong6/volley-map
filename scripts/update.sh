#!/bin/sh
# 重新抓一次官方資料並更新 site/data/venues.json。
# 用法：sh scripts/update.sh [原始頁面快取資料夾]
# 新資料的場館數若比現有少超過 15%，視為抓取異常，不覆蓋現有檔案。
set -eu
cd "$(dirname "$0")/.."

if [ -x /usr/bin/python3 ]; then PY=/usr/bin/python3; else PY=python3; fi
CACHE="${1:-}"

"$PY" scripts/fetch_lists.py work/lists.next.json
# details.next.json 若存在，代表上次更新中斷，會從中斷處續抓
if [ -n "$CACHE" ]; then
  "$PY" scripts/fetch_details.py work/lists.next.json work/details.next.json "$CACHE"
else
  "$PY" scripts/fetch_details.py work/lists.next.json work/details.next.json
fi
MIN_RATIO=0.85 "$PY" scripts/build_data.py work/lists.next.json work/details.next.json site/data/venues.json work/review.json

mv work/lists.next.json work/lists.json
mv work/details.next.json work/details.json
echo "更新完成"
