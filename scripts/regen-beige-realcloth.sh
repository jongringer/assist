#!/bin/sh
# v233: 카운테스 마라 체크 셔츠를 실제 원단 접사(attachments/2026-12-12/1000185323-...) 패턴으로 재생성
# usage: regen-beige-realcloth.sh <basename> [<basename> ...]
set -e
cd /workspace
SW=downloads/outfit-v233/ref/sw-a.jpg
COMP=downloads/outfit-v233/comp
OUT=downloads/outfit-v233/stage
mkdir -p "$COMP" "$OUT"
PROMPT=$(cat downloads/outfit-v233/prompt.txt)
for n in "$@"; do
  src="work/assist/outfit-img/$n.jpg"
  python3 - "$src" "$COMP/$n.jpg" "$SW" <<'PY'
import sys
from PIL import Image, ImageDraw
src, dst, swp = sys.argv[1], sys.argv[2], sys.argv[3]
base = Image.open(src).convert('RGB')
sw = Image.open(swp).convert('RGB')
side = 250
c = base.copy(); d = ImageDraw.Draw(c)
c.paste(sw.resize((side, side), Image.LANCZOS), (12, 12))
d.rectangle([10, 10, 10+side, 10+side], outline=(255, 255, 255), width=2)
c.save(dst, quality=95)
PY
  echo "[$(date +%T)] $n"
  images "$PROMPT" --edit "$COMP/$n.jpg" --out "$OUT/$n.jpg" >/dev/null || echo "FAILED $n"
done
echo "[$(date +%T)] batch done"
