#!/bin/bash
# 引数なしは README 用の 3 枚。出力先を指定すると、狭幅の 3 枚も検査用に撮影する。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cp "$HERE/page.html" "$HERE/emulator.js" "$TMP/"
# 表示 API に直接書かれた寸法を撮影前に検出する。計算式や用途の妥当性は Skill で確認する。
python3 - "$ROOT/OrcaStatus.js" > "$TMP/widget-src.js" <<'PYTHON'
import json
from pathlib import Path
import re
import sys

source = Path(sys.argv[1]).read_text(encoding="utf-8")
literal = re.compile(
    r"(?:\.(?:cornerRadius|minimumScaleFactor|spacing)\s*=|"
    r"\b(?:addSpacer|setLineWidth|Font\.\w+Font)\(|"
    r"\b(?:setPadding|Size|addShape|addText|addBar|addIcon)\((?:[^;]*?,)?)\s*"
    r"(?:[1-9]\d*(?:\.\d+)?|0?\.\d+)\s*[,);]"
)
for number, line in enumerate(source.splitlines(), 1):
    if literal.search(line.split("//", 1)[0]):
        sys.exit(f"OrcaStatus.js:{number} 寸法は UI トークンを参照してください: {line.strip()}")
print("window.WIDGET_SRC = " + json.dumps(source) + ";")
PYTHON
OUT="${1:-$ROOT/docs}"
DESIGN="${2:-focus}"
case "$DESIGN" in
  focus|signal|timeline|pop) ;;
  *) echo "不明なデザイン: $DESIGN" >&2; exit 1 ;;
esac
mkdir -p "$OUT"

shot() {
  local view="$1" width="$2" height="$3" variant="$4"
  local name="$view$variant.png"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
    --user-data-dir="$TMP/profile" --virtual-time-budget=5000 --window-size="$width,$height" \
    --screenshot="$TMP/$name" --dump-dom "file://$TMP/page.html?view=$view$variant&design=$DESIGN" \
    >"$TMP/dom" 2>"$TMP/log" || { cat "$TMP/log" >&2; return 1; }
  if ! grep -q '<body data-ready="1"' "$TMP/dom" || ! test -s "$TMP/$name"; then
    echo "描画失敗: $name" >&2
    grep 'ERROR:' "$TMP/dom" | head -c 500 >&2
    return 1
  fi
  mv "$TMP/$name" "$OUT/$name"
  echo "$OUT/$name"
}

for variant in "" "-narrow"; do
  shot home-light 756 410 "$variant"
  shot home-dark 756 410 "$variant"
  shot lock 460 290 "$variant"
  if [[ $# == 0 ]]; then break; fi
done
