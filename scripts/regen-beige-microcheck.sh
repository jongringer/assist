#!/bin/sh
# 베이지 체크 셔츠 → 미세 그레이-베이지 잔무늬(micro-check) 재생성 (v232)
# usage: regen-beige-microcheck.sh <basename> [<basename> ...]
set -e
cd /workspace
OUT=downloads/outfit-v232/stage
mkdir -p "$OUT"
PROMPT="Same man, identical face, hair, pose and hands; keep every other garment, accessory, belt and shoe exactly as in this photo, and the same warm beige studio backdrop. Only the beige check dress shirt changes: keep it a yarn-dyed cotton gingham but shrink the squares to half their size - an extremely fine micro-check, tiny 2 mm squares, thin soft warm taupe-gray lines with a faint warm beige tone crossing on a cream off-white base. Contrast stays low and soft, so it clearly reads as a fine gingham shirt up close yet looks like calm warm-gray oatmeal from a few steps away. Keep the collar, placket, white buttons, cuffs and the tucked-in hem exact. Photorealistic editorial photo, crisp fabric detail, no text."
for n in "$@"; do
  src="work/assist/outfit-img/$n"
  echo "[$(date +%T)] $n"
  images "$PROMPT" --edit "$src" --out "$OUT/$n" || echo "FAILED $n"
done
echo "[$(date +%T)] done"
