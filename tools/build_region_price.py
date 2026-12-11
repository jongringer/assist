#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""피클비서 '지역 시세 지도'용 데이터 빌드 스크립트.
  입력:
    - data/apt_search_index.json (리치고 지도 단지 데이터, 27,661단지)
      [id, 단지명, 시도, 시군구, 동, lat, lng, 세대수, 대표평형(평), 최저호가(만원), 실거래가(만원)]
    - 시군구 경계 GeoJSON (KOSTAT 2018, southkorea/southkorea-maps, 공유·재가공 자유)
      기본 URL: https://raw.githubusercontent.com/southkorea/southkorea-maps/master/kostat/2018/json/skorea-municipalities-2018-geo.json
      (--bounds 로 로컬 파일을 지정하면 그걸 쓰고, 없으면 위 URL에서 받는다)
  출력:
    - data/region_price.json  (구·시별 전용 평당가/총액 중앙값 + 기준일 + 밴드 정의)
    - data/geo/regions.json  (서울/경기/인천 구·시 경계 폴리곤 + 구별 통계, 간소화)
  가격 계산(절대 지어내지 않음):
    - 단지 평당가 = 가격 / 대표평형 (만원/평 = 만원/3.3m2)
    - 가격 = 실거래가(있으면) else 최저호가. 둘 다 없으면 가격 없음.
    - 구 통계 = 그 구 단지들의 평당가 중앙값(median) + 총액 중앙값. 3개월 이력 없음 → "최근 3개월 중앙값" 같은 문구 사용 금지.
  경계 처리(2026-07-01 인천 행정체제 개편 + 화성시·부천시 일반구):
    - 2018 경계는 개편 전(중구/동구/서구, 남구, 부천시·화성시 단일)이라 아래처럼 묶는다. 경계선을 새로 긋지 않음.
    - 중구(23010) MultiPolygon 14개 링: 중심 경도 126.60 미만(섬 쪽) → 영종구, 이상(내륙) → 제물포구.
      (링 중심 경도: 섬 쪽 최대 126.5886, 내륙 126.6107 — 경계가 뚜렷하게 갈림)
    - 동구(23020) 전체 → 제물포구에 합침 (제물포구 = 옛 동구 + 옛 중구 내륙).
    - 서구(23080) 전체 → 표시명 "검단·서해구" (아라뱃길 기준 분구선은 공개 경계 파일에 없어 합산 표시).
    - 남구(23030) → 미추홀구로 이름만 변경 (2018-07-01 개칭).
    - 부천시(31050) → 부천시 소사구/오정구/원미구 합산 표시 (일반구 폐지 2016-07-04).
    - 화성시(31240) → 화성시 동탄구/만세구/병점구/효행구 합산 표시.
    - 그 외: 경계 이름과 인덱스 시군구 이름이 1:1로 일치 (수원시 장안구 등 띄어쓰기만 정규화).
  사용법: python3 tools/build_region_price.py [--index data/apt_search_index.json]
           [--bounds tools/skorea-municipalities-2018-geo.json] [--out .]
"""
import argparse
import json
import math
import os
import statistics
import sys
import urllib.request

BOUNDS_URL = ("https://raw.githubusercontent.com/southkorea/"
              "southkorea-maps/master/kostat/2018/json/skorea-municipalities-2018-geo.json")

# 가격대 밴드 (인서울아파트 스크린샷 범례와 동일, 총액 기준, 만원)
BANDS = [
    {"max": 50000, "label": "5억 미만", "color": "#38BDF8"},
    {"max": 100000, "label": "5억~10억", "color": "#22C55E"},
    {"max": 150000, "label": "10억~15억", "color": "#EAB308"},
    {"max": 200000, "label": "15억~20억", "color": "#F97316"},
    {"max": 300000, "label": "20억~30억", "color": "#EF4444"},
    {"max": 500000, "label": "30억~50억", "color": "#A855F7"},
    {"max": None, "label": "50억 이상", "color": "#1D4ED8"},
]
NO_PRICE_COLOR = "#9CA3AF"


def band_of(total):
    """총액(만원) -> 밴드 인덱스. 가격 없음이면 None."""
    if total is None:
        return None
    for i, b in enumerate(BANDS):
        if b["max"] is None or total < b["max"]:
            return i
    return len(BANDS) - 1


def ring_centroid(ring):
    n = len(ring)
    return (sum(p[0] for p in ring) / n, sum(p[1] for p in ring) / n)


def ring_area2(ring):
    """shoelace 절댓값(라벨 지점용 크기 비교)."""
    s = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2.0


def _perp_dist(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    if dx == 0 and dy == 0:
        return math.hypot(px - x1, py - y1)
    t = ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    return math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))


def douglas_peucker(pts, tol):
    """순수 파이썬 Douglas-Peucker. pts는 [x, y] 리스트(닫힌 링)."""
    if len(pts) <= 2:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        x1, y1 = pts[a]
        x2, y2 = pts[b]
        dmax, idx = 0.0, -1
        for i in range(a + 1, b):
            d = _perp_dist(pts[i][0], pts[i][1], x1, y1, x2, y2)
            if d > dmax:
                dmax, idx = d, i
        if dmax > tol:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    out = [p for p, k in zip(pts, keep) if k]
    if out[0] != out[-1]:
        out.append(out[0])
    return out


def simplify_geom(geom, tol):
    if geom["type"] == "MultiPolygon":
        polys = []
        for poly in geom["coordinates"]:
            sp = []
            for ring in poly:
                r = douglas_peucker([list(p) for p in ring], tol)
                if len(r) >= 4:
                    sp.append([[round(x, 4), round(y, 4)] for x, y in r])
            if sp:
                polys.append(sp)
        return {"type": "MultiPolygon", "coordinates": polys}
    raise ValueError("unexpected geometry type: " + geom["type"])


def label_point(geom):
    """가장 큰 링의 중심점(라벨 위치)."""
    best, best_a = None, -1.0
    for poly in geom["coordinates"]:
        for ring in poly:
            a = ring_area2(ring)
            if a > best_a:
                best_a, best = a, ring
    if best is None:
        return None
    return ring_centroid(best)


def norm_gu_name(feat_name):
    """경계 이름(붙여쓰기) -> 인덱스 시군구 이름(띄어쓰기). 예: 수원시장안구 -> 수원시 장안구."""
    n = feat_name
    if n.endswith("구") and "시" in n:
        i = n.index("시")
        city, gu = n[:i + 1], n[i + 1:]
        if gu:
            return city + " " + gu
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", default="data/apt_search_index.json")
    ap.add_argument("--bounds", default="tools/skorea-municipalities-2018-geo.json")
    ap.add_argument("--out", default=".")
    ap.add_argument("--tol", type=float, default=0.0008, help="간소화 허용오차(도, 약 90m)")
    args = ap.parse_args()

    if os.path.exists(args.bounds):
        print("경계 파일 사용:", args.bounds)
        with open(args.bounds, encoding="utf-8") as f:
            bounds = json.load(f)
    else:
        print("경계 파일 다운로드:", BOUNDS_URL)
        with urllib.request.urlopen(BOUNDS_URL, timeout=120) as r:
            bounds = json.loads(r.read().decode("utf-8"))
        os.makedirs(os.path.dirname(args.bounds) or ".", exist_ok=True)
        with open(args.bounds, "w", encoding="utf-8") as f:
            json.dump(bounds, f, ensure_ascii=False)
        print("저장:", args.bounds)

    with open(args.index, encoding="utf-8") as f:
        idx = json.load(f)
    print("인덱스:", idx.get("count"), "단지, 기준일:", idx.get("generatedAt"))

    # ---- 1) 경계 폴리곤 구성 ----
    # key -> {sido, gu(표시명), gus(합산할 인덱스 시군구명), geometry}
    polys = {}

    def add_poly(key, sido, gu, gus, geom):
        polys[key] = {"sido": sido, "gu": gu, "gus": gus, "geom": geom}

    for feat in bounds["features"]:
        code = feat["properties"]["code"]
        name = feat["properties"]["name"]
        geom = feat["geometry"]
        if code.startswith("11"):  # 서울 25구
            gu = name
            add_poly("서울/" + gu, "서울", gu, [gu], geom)
        elif code.startswith("31"):  # 경기
            gu = norm_gu_name(name)
            add_poly("경기/" + gu, "경기", gu, [gu], geom)
        elif code.startswith("23"):  # 인천 (2018년 기준 이름)
            if code == "23030":  # 남구 -> 미추홀구
                add_poly("인천/미추홀구", "인천", "미추홀구", ["미추홀구"], geom)
            elif code == "23010":  # 중구: 섬 쪽/내륙 분리
                island, inland = [], []
                for poly in geom["coordinates"]:
                    ring = poly[0]
                    cx, _cy = ring_centroid(ring)
                    (island if cx < 126.60 else inland).append(poly)
                add_poly("인천/영종구", "인천", "영종구", ["영종구"],
                         {"type": "MultiPolygon", "coordinates": island})
                add_poly("인천/제물포구", "인천", "제물포구", ["제물포구"],
                         {"type": "MultiPolygon", "coordinates": inland})
            elif code == "23020":  # 동구 -> 제물포구에 합침
                jp = polys["인천/제물포구"]
                jp["geom"] = {"type": "MultiPolygon",
                              "coordinates": jp["geom"]["coordinates"] + geom["coordinates"]}
            elif code == "23080":  # 서구 -> 검단·서해구 합산 표시
                add_poly("인천/검단·서해구", "인천", "검단·서해구",
                         ["검단구", "서해구"], geom)
            else:
                gu = name
                add_poly("인천/" + gu, "인천", gu, [gu], geom)

    # 부천시·화성시는 단일 폴리곤에 일반구 합산
    polys["경기/부천시"]["gus"] = ["부천시 소사구", "부천시 오정구", "부천시 원미구"]
    polys["경기/화성시"]["gus"] = ["화성시 동탄구", "화성시 만세구", "화성시 병점구", "화성시 효행구"]
    print("폴리곤:", len(polys), "개 (서울/경기/인천)")

    # ---- 2) 단지별 평당가 + 구별 통계 ----
    # rows: {sd, sgg, price(만원), pyeongPrice(만원/평)}
    gu_stats = {}
    gu_rows = {}
    for a in idx["apts"]:
        sd, sgg = a[2], a[3]
        if sd not in ("서울", "경기", "인천"):
            continue
        price = a[10] if a[10] is not None else a[9]
        p = a[8]
        pp = (price / p) if (price is not None and p) else None
        k = sd + "/" + sgg
        s = gu_stats.setdefault(k, {"n": 0, "nPriced": 0, "pp": [], "tot": []})
        s["n"] += 1
        if pp is not None:
            s["nPriced"] += 1
            s["pp"].append(pp)
            s["tot"].append(price)
        gu_rows.setdefault(k, 0)
        gu_rows[k] += 1

    def stats_of(pp_list, tot_list, n, n_priced):
        if not pp_list:
            return {"n": n, "nPriced": n_priced, "medPyeong": None, "medTotal": None, "band": None}
        return {"n": n, "nPriced": n_priced,
                "medPyeong": int(round(statistics.median(pp_list))),
                "medTotal": int(round(statistics.median(tot_list))),
                "band": band_of(int(round(statistics.median(tot_list))))}

    regions = {"서울": {}, "경기": {}, "인천": {}}
    for k, s in sorted(gu_stats.items()):
        sd, sgg = k.split("/", 1)
        regions[sd][sgg] = stats_of(s["pp"], s["tot"], s["n"], s["nPriced"])

    # 매핑되지 않은 인덱스 구가 있는지 검사
    mapped_gus = set()
    for p in polys.values():
        mapped_gus.update(p["sido"] + "/" + g for g in p["gus"])
    unmapped = sorted(set(gu_stats) - mapped_gus)
    if unmapped:
        print("!! 매핑 안 된 인덱스 구:", unmapped, file=sys.stderr)

    # ---- 3) 폴리곤별 통계 + GeoJSON ----
    features = []
    poly_rows = []
    for key in sorted(polys):
        p = polys[key]
        pp_all, tot_all, n, n_priced = [], [], 0, 0
        for g in p["gus"]:
            s = gu_stats.get(p["sido"] + "/" + g)
            if not s:
                continue
            n += s["n"]
            n_priced += s["nPriced"]
            pp_all.extend(s["pp"])
            tot_all.extend(s["tot"])
        st = stats_of(pp_all, tot_all, n, n_priced)
        geom = simplify_geom(p["geom"], args.tol)
        lp = label_point(geom)
        props = {"sido": p["sido"], "gu": p["gu"], "key": key,
                 "n": st["n"], "nPriced": st["nPriced"],
                 "medPyeong": st["medPyeong"], "medTotal": st["medTotal"],
                 "band": st["band"], "lx": round(lp[0], 4), "ly": round(lp[1], 4)}
        features.append({"type": "Feature", "properties": props, "geometry": geom})
        poly_rows.append({"key": key, "sido": p["sido"], "gu": p["gu"], "gus": p["gus"],
                          "n": st["n"], "nPriced": st["nPriced"],
                          "medPyeong": st["medPyeong"], "medTotal": st["medTotal"],
                          "band": st["band"]})

    geo_out = {"type": "FeatureCollection", "features": features}
    price_out = {
        "generatedAt": idx.get("generatedAt"),
        "source": idx.get("source"),
        "basis": ("단지 평당가 = 가격/대표평형 (만원/평). 가격은 실거래가 우선, 없으면 최저호가. "
                  "구 값 = 그 구 단지들 평당가의 중앙값(median). 인덱스에 최근 실거래가 1건만 있어 "
                  "3개월 중앙값 등은 계산하지 않음. 경계는 KOSTAT 2018 시군구 경계 "
                  "(southkorea/southkorea-maps) 기준, 인천 2026-07-01 개편은 중구 링 분리·동구 합병·서구 합산으로 반영."),
        "bands": [{"label": b["label"], "color": b["color"]} for b in BANDS] +
                 [{"label": "가격 없음", "color": NO_PRICE_COLOR}],
        "bandNote": "폴리곤 색 = 구 단지 총액(실거래가 우선) 중앙값 구간. 라벨 숫자 = 전용 평당가 중앙값(만원/3.3m2).",
        "regions": regions,
        "polygons": poly_rows,
    }

    geo_path = os.path.join(args.out, "data", "geo", "regions.json")
    price_path = os.path.join(args.out, "data", "region_price.json")
    os.makedirs(os.path.dirname(geo_path), exist_ok=True)
    with open(geo_path, "w", encoding="utf-8") as f:
        json.dump(geo_out, f, ensure_ascii=False, separators=(",", ":"))
    with open(price_path, "w", encoding="utf-8") as f:
        json.dump(price_out, f, ensure_ascii=False, indent=1)
    print("작성:", geo_path, os.path.getsize(geo_path), "bytes,",
          len(features), "폴리곤")
    print("작성:", price_path, os.path.getsize(price_path), "bytes")
    # 요약 출력 (검증용)
    for sd in ("서울", "경기", "인천"):
        tops = sorted(regions[sd].items(),
                      key=lambda kv: (kv[1]["medPyeong"] or 0), reverse=True)[:3]
        print(sd, "평당가 상위:", [(g, v["medPyeong"]) for g, v in tops])
    zero = [r["key"] for r in poly_rows if r["n"] == 0]
    print("단지 0개 폴리곤:", zero)


if __name__ == "__main__":
    main()
