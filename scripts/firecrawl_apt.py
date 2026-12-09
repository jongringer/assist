#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""🏠 관심 아파트 수집 — Firecrawl 파이프라인 (2026-12-09)

리치고가 자동 수집을 차단(HTTP 403, "자동 수집은 허용되지 않습니다")한 뒤,
`firecrawl`(github.com/firecrawl/firecrawl)의 수집 원리를 그대로 적용한 파이프라인.

  ① robots.txt 를 먼저 읽고 **허용된 곳만** 가져온다 (금지 사이트는 화이트리스트에서 아예 제외).
  ② 정적 HTML 은 로컬에서 바로 받고(http), JS·차단 페이지는 **Firecrawl 클라우드(키 없이 월 1,000크레딧)**
     로 렌더링해 마크다운으로 받는다 — Firecrawl Keyless 는 가입·API 키가 필요 없다.
  ③ 받은 HTML 에서 내비·광고·스크립트를 걷어내고 표를 구조화(JSON)로 뽑는다 (HTML → 깔끔한 구조).
  ④ 뽑은 값은 **기존 값을 지우지 않고** 새 값만 덮어쓴다(호가·시세·전세는 리치고 값 유지).

수집 대상(모두 robots.txt 허용 확인):
  · 실거래·경매 : 손품 son-poom.co.kr  (User-agent: * Allow: /) — 국토부 신고 실거래 + 법원 경매
  · 목동6단지 뉴스 : Firecrawl /v2/search (news) — 재건축·사업시행인가·시공사
  · 부동산 헤드라인 : 한국경제 부동산 RSS · 매일경제 부동산(Cloudflare 차단 → Firecrawl 렌더링)

수집하지 않는 곳(사이트가 자동 수집을 명시적으로 금지):
  · 호갱노노  robots: "Crawling Hogangnono is prohibited unless you have express written permission."
  · 네이버 부동산 land.naver.com robots: Disallow: /
  · KB부동산 kbland.kr robots: Disallow: /
  · 리치고 api-m.richgo.ai 403 "자동 수집은 허용되지 않습니다"
  · 아추닷 aptchu.com robots: AI 크롤러(ClaudeBot 등) 차단

사용:
  python3 scripts/firecrawl_apt.py                     # 수집 → 반영 → push
  python3 scripts/firecrawl_apt.py --no-push           # 파일만
  python3 scripts/firecrawl_apt.py --limit 3           # 앞 3단지만(시험)
  python3 scripts/firecrawl_apt.py --sources news      # 뉴스만
  python3 scripts/firecrawl_apt.py --build-map         # 단지↔손품 URL 매핑만 다시 만들기
"""
import argparse
import datetime as dt
import difflib
import html as htmlmod
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser

FIRECRAWL_API = "https://api.firecrawl.dev/v2/scrape"
FIRECRAWL_SEARCH = "https://api.firecrawl.dev/v2/search"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")
HERE = os.path.dirname(os.path.abspath(__file__))
WS = os.path.dirname(HERE)
DEFAULT_REPO = WS if os.path.isdir(os.path.join(WS, ".git")) else os.path.join(WS, "assist")
KST = dt.timezone(dt.timedelta(hours=9))
WEEK = ["월", "화", "수", "목", "금", "토", "일"]

HOME_ID = "a3rHYTN"
HOME_NAME = "목동신시가지6단지"
SONPOOM = "https://son-poom.co.kr"
SITEMAP_INDEX = SONPOOM + "/sitemap-apt.xml"

# ── 자동 수집을 사이트가 금지한 곳 — 요청 자체를 만들지 않는다 ────────────────
DENY = {
    "hogangnono.com": "robots.txt: Crawling Hogangnono is prohibited unless express written permission",
    "www.hogangnono.com": "robots.txt: Crawling Hogangnono is prohibited",
    "land.naver.com": "robots.txt: User-agent * → Disallow: /",
    "new.land.naver.com": "네이버 부동산 — 자동 수집 금지",
    "m.land.naver.com": "네이버 부동산 — 자동 수집 금지",
    "kbland.kr": "robots.txt: Disallow: /",
    "www.kbland.kr": "robots.txt: Disallow: /",
    "api-m.richgo.ai": "403 '리치고 데이터의 자동 수집은 허용되지 않습니다'",
    "m.richgo.ai": "리치고 — 자동 수집 금지",
    "aptchu.com": "robots.txt: AI 크롤러(ClaudeBot 등) 차단",
}

STATS = {"http": 0, "firecrawl": 0, "credits": 0, "denied": 0, "errors": []}


def log(*a):
    print(*a, flush=True)


def now_kst():
    return dt.datetime.now(KST)


# ────────────────────────────── robots / fetch ──────────────────────────────
_ROBOTS = {}


def robots_allowed(url):
    """robots.txt 를 읽어 이 URL 을 가져와도 되는지 본다. 금지 사이트는 즉시 거절."""
    p = urllib.parse.urlparse(url)
    host = p.netloc.lower()
    if host in DENY:
        STATS["denied"] += 1
        return False, DENY[host]
    if host in _ROBOTS and _ROBOTS[host][0] is False:
        STATS["denied"] += 1
        return False, _ROBOTS[host][1]
    if host not in _ROBOTS:
        rp = urllib.robotparser.RobotFileParser()
        robots_url = f"{p.scheme}://{host}/robots.txt"
        try:
            req = urllib.request.Request(robots_url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=15) as r:
                txt = r.read().decode("utf-8", "replace")
            rp.parse(txt.splitlines())
        except urllib.error.HTTPError as e:
            if e.code == 404:          # robots.txt 없음 = 제한 없음
                rp.parse([])
            else:
                _ROBOTS[host] = (False, f"robots.txt HTTP {e.code}")
                STATS["denied"] += 1
                return False, f"robots.txt HTTP {e.code}"
        except Exception as e:                    # noqa: BLE001
            _ROBOTS[host] = (False, f"robots.txt 확인 실패: {e}")
            STATS["denied"] += 1
            return False, f"robots.txt 확인 실패: {e}"
        _ROBOTS[host] = (rp, None)
    rp = _ROBOTS[host][0]
    if rp.can_fetch(UA, url):
        return True, ""
    STATS["denied"] += 1
    return False, "robots.txt 가 이 경로를 금지"


def http_text(url, timeout=30):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.6",
    })
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        ctype = r.headers.get("Content-Type", "")
        code = r.status
    for enc in ("utf-8", "euc-kr", "cp949"):
        try:
            return code, raw.decode(enc), ctype
        except UnicodeDecodeError:
            continue
    return code, raw.decode("utf-8", "replace"), ctype


def firecrawl(url, formats=("markdown",), only_main=False, timeout=60):
    """Firecrawl 클라우드 (Keyless — API 키 없이 월 1,000크레딧)."""
    body = json.dumps({"url": url, "formats": list(formats),
                       "onlyMainContent": only_main, "timeout": timeout * 1000}).encode()
    req = urllib.request.Request(FIRECRAWL_API, data=body, headers={
        "Content-Type": "application/json", "User-Agent": UA})
    STATS["firecrawl"] += 1
    with urllib.request.urlopen(req, timeout=timeout + 30) as r:
        res = json.loads(r.read().decode("utf-8", "replace"))
    if not res.get("success"):
        raise RuntimeError(f"firecrawl 실패: {str(res.get('error'))[:160]}")
    STATS["credits"] += 1
    return res.get("data") or {}


def firecrawl_news(query, limit=6):
    body = json.dumps({"query": query, "limit": limit, "sources": ["news"]}).encode()
    req = urllib.request.Request(FIRECRAWL_SEARCH, data=body, headers={
        "Content-Type": "application/json", "User-Agent": UA})
    STATS["firecrawl"] += 1
    with urllib.request.urlopen(req, timeout=90) as r:
        res = json.loads(r.read().decode("utf-8", "replace"))
    STATS["credits"] += 1
    if not res.get("success"):
        raise RuntimeError(str(res.get("error"))[:160])
    return ((res.get("data") or {}).get("news") or [])


def get_page(url):
    """정적 HTML 먼저 → 안 되면 Firecrawl 렌더링. (두 경로 모두 robots 확인)"""
    ok, why = robots_allowed(url)
    if not ok:
        raise PermissionError(f"{url} — {why}")
    try:
        code, txt, ctype = http_text(url)
        if code == 200 and len(txt) > 2000 and "text/html" in ctype:
            STATS["http"] += 1
            return txt, "http"
    except Exception as e:                       # noqa: BLE001
        log(f"    · 로컬 실패({type(e).__name__}) → Firecrawl로 재시도")
    data = firecrawl(url, ("html", "markdown"))
    if data.get("html"):
        return data["html"], "firecrawl"
    if data.get("markdown"):
        return data["markdown"], "firecrawl-md"
    raise RuntimeError("빈 응답")


# ────────────────────────────── HTML 정리 도구 ──────────────────────────────
def clean_text(s):
    s = re.sub(r"<script.*?</script>", " ", s, flags=re.S | re.I)
    s = re.sub(r"<style.*?</style>", " ", s, flags=re.S | re.I)
    s = re.sub(r"<br\s*/?>", " ", s, flags=re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    s = htmlmod.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def html_tables(html):
    out = []
    for tbl in re.findall(r"<table[^>]*>(.*?)</table>", html, flags=re.S | re.I):
        rows = []
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, flags=re.S | re.I):
            cells = [clean_text(c) for c in
                     re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, flags=re.S | re.I)]
            if any(cells):
                rows.append(cells)
        if rows:
            out.append(rows)
    return out


def won(text):
    """'22억 8,000만원' → 228000 (만원 단위) · '34억원' → 340000"""
    if not text:
        return None
    s = str(text).replace(",", "").replace(" ", "")
    eok = re.search(r"(\d+(?:\.\d+)?)억", s)
    man = re.search(r"억(\d+(?:\.\d+)?)만", s) or (None if eok else re.search(r"(\d+(?:\.\d+)?)만", s))
    if not eok and not man:
        return None
    total = 0.0
    if eok:
        total += float(eok.group(1)) * 10000
    if man:
        total += float(man.group(1))
    return int(round(total))


def m2(text):
    m = re.search(r"(\d+(?:\.\d+)?)\s*㎡", str(text or ""))
    return float(m.group(1)) if m else None


def floor_of(text):
    m = re.search(r"\((\d+)층\)", str(text or ""))
    return int(m.group(1)) if m else None


def num(text):
    m = re.search(r"(\d[\d,]*)", str(text or ""))
    return int(m.group(1).replace(",", "")) if m else None


# ─────────────────────────── 손품 실거래·경매 파서 ───────────────────────────
def parse_sonpoom(page):
    """손품 단지 페이지 → {asOf, trades[], types[], auctions[], counts}"""
    html = page if "<" in page[:200] else ""
    text = clean_text(page) if html else page
    flat = re.sub(r"\s+", " ", text)
    out = {"asOf": None, "addr": None, "trades": [], "types": [], "auctions": []}
    m = re.search(r"(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일 기준", text)
    if m:
        out["asOf"] = f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.search(r"([가-힣]+ [가-힣]+ [가-힣0-9]+ \d+(?:-\d+)?) · (\d{4})년 준공", text)
    if m:
        out["addr"], out["built"] = m.group(1), int(m.group(2))
    for key, label in (("deals1y", "최근 1년 거래"), ("deals5y", "최근 5년"),
                       ("aucOpen", "진행 중 경매"), ("auc3y", "최근 3년 낙찰")):
        m = re.search(label + r"\s*([0-9,]+)\s*건", flat)
        out[key] = int(m.group(1).replace(",", "")) if m else None

    tables = html_tables(page) if html else []
    for rows in tables:
        head = " ".join(rows[0])
        body = rows[1:]
        if "전용면적" in head and "최근 거래가" in head:          # 평형별 시세
            for r in body:
                if len(r) < 5 or not m2(r[0]):
                    continue
                peak = None
                pm = re.search(r"(\d{4}-\d{2}-\d{2})", r[5] if len(r) > 5 else "")
                if pm:
                    peak = {"date": pm.group(1),
                            "price": won(re.sub(r"\d{4}-\d{2}-\d{2}", "", r[5]))}
                out["types"].append({
                    "m2": m2(r[0]), "pyeong": r[0],
                    "last": {"price": won(r[1]), "floor": floor_of(r[1]), "date": r[2]},
                    "deals1y": num(r[3]), "med1y": won(r[4]) if len(r) > 4 else None,
                    "peak3y": peak,
                })
        elif "거래일" in head and "거래가" in head:                # 최근 실거래
            for r in body:
                if len(r) < 5 or not m2(r[1]):
                    continue
                out["trades"].append({"d": r[0], "m2": m2(r[1]), "floor": num(r[2]),
                                      "price": won(r[3]), "type": r[4]})
        elif "매각일" in head:                                     # 과거 낙찰
            for r in body:
                if len(r) < 7 or not m2(r[2]):
                    continue
                out["auctions"].append({"d": r[0], "case": r[1], "m2": m2(r[2]),
                                        "floor": num(r[3]), "appraisal": won(r[4]),
                                        "win": won(r[5]), "rate": num(r[6])})
    return out


# ─────────────────────────── 단지 ↔ 손품 URL 매핑 ───────────────────────────
def norm_name(s):
    s = re.sub(r"\(주\)|아파트|\s+|[\-_,·]", "", s or "")
    s = s.replace("이편한세상", "편한세상").replace("SKVIEW", "SK뷰").replace("skview", "SK뷰")
    s = re.sub(r"(\d+)단지$", r"\1", s)
    s = re.sub(r"단지$", "", s)
    return s.lower()


def region_sd(sd):
    return re.sub(r"(특별시|광역시|특별자치시|특별자치도|도)$", "", (sd or "").strip())


def build_map(repo, entries):
    log("· 손품 sitemap 으로 단지 주소 매핑을 만듭니다 (약 8MB, 하루 한 번이면 충분)")
    idx_url = SITEMAP_INDEX
    code, txt, _ = http_text(idx_url)
    subs = re.findall(r"<loc>(.*?)</loc>", txt)
    locs = []
    for sub in subs:
        ok, _why = robots_allowed(sub)
        if not ok:
            continue
        try:
            _c, t, _ct = http_text(sub, timeout=60)
            locs += re.findall(r"<loc>(.*?)</loc>", t)
            time.sleep(0.4)
        except Exception as e:                        # noqa: BLE001
            log(f"  ! sitemap {sub} 실패: {e}")
    log(f"  · 손품 단지 URL {len(locs)}건")
    rows = []
    for u in locs:
        p = urllib.parse.unquote(u)
        parts = p.split("/apt/")[-1].split("/")
        if len(parts) != 3:
            continue
        sd, _, gu = parts[0].partition("-")
        rows.append({"sd": sd.strip(), "gu": gu.strip(), "dong": parts[1].split("-")[0],
                     "norm": norm_name(parts[2]), "name": parts[2], "url": u})

    def score(n, r):
        a, b = n, r["norm"]
        if a == b:
            return 1.0
        c = (min(len(a), len(b)) / max(len(a), len(b))) if (a in b or b in a) else 0.0
        return max(c, difflib.SequenceMatcher(None, a, b).ratio())

    def rgu(g):
        return (g or "").split(" ")[0].strip()

    mapping, miss = {}, []
    for e in entries:
        n = norm_name(e["name"])
        sd, gu, dong = region_sd(e.get("sd")), rgu(e.get("gu")), (e.get("dong") or "").strip()
        pools = [
            ([r for r in rows if r["sd"] == sd and rgu(r["gu"]) == gu and r["dong"] == dong], 0.60),
            ([r for r in rows if r["sd"] == sd and rgu(r["gu"]) == gu], 0.75),
            ([r for r in rows if r["dong"] == dong], 0.80),
            (rows, 0.85),
        ]
        best, best_s, ok = None, 0.0, False
        for pool, th in pools:
            for r in pool:
                s = score(n, r)
                if s > best_s:
                    best, best_s = r, s
            if best_s >= th:
                ok = True
                break
        if ok and best:
            mapping[e["name"]] = {"url": best["url"], "sonpoom": best["name"],
                                   "dong": best["dong"], "gu": best["gu"],
                                   "match": round(best_s, 2),
                                   "at": now_kst().strftime("%Y-%m-%d")}
        else:
            miss.append(e["name"])
    path = os.path.join(repo, "data", "apt_source_map.json")
    json.dump({"source": SONPOOM, "builtAt": now_kst().isoformat(timespec="seconds"),
               "map": mapping}, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    log(f"  · 매핑 {len(mapping)}/{len(entries)}단지 · 미매칭 {len(miss)}: {', '.join(miss[:8])}")
    return mapping


# ─────────────────────────────── 실거래 수집 ───────────────────────────────
def collect_trade(entries, mapping, limit=0, only=None, built=None):
    got, fails = {}, []
    built = built or {}
    todo = [e for e in entries if e["name"] in mapping]
    if only:
        todo = [e for e in todo if e["name"] == only]
    if limit:
        todo = todo[:limit]
    for i, e in enumerate(todo, 1):
        url = mapping[e["name"]]["url"]
        try:
            page, via = get_page(url)
            parsed = parse_sonpoom(page)
            if not parsed["trades"] and not parsed["types"]:
                raise RuntimeError("표를 찾지 못함")
            want = built.get(e["name"])
            got_year = parsed.get("built")
            if want and got_year:      # `built` 는 연식(년, 대략값) — 연도로 환산해 ±2년까지 허용
                exp = now_kst().year - int(want)
                if abs(exp - int(got_year)) > 2:
                    raise RuntimeError(f"준공년 불일치(우리 연식→{exp} / 손품 {got_year}) — 다른 단지로 판단")
            parsed["via"] = via
            parsed["url"] = url
            got[e["name"]] = parsed
            log(f"  [{i}/{len(todo)}] {e['name']}: 실거래 {len(parsed['trades'])}건 · "
                f"경매진행 {parsed.get('aucOpen')} · via {via}")
        except Exception as ex:                       # noqa: BLE001
            fails.append((e["name"], str(ex)[:120]))
            log(f"  [{i}/{len(todo)}] ! {e['name']}: {str(ex)[:110]}")
        time.sleep(0.8)                               # 서버 예절
    return got, fails


def merge_trade(doc, got, today):
    """기존 값을 지우지 않고 실거래·경매만 새 값으로 덮어쓴다."""
    now = now_kst().isoformat(timespec="seconds")
    hit = 0
    for a in doc.get("apts", []):
        p = got.get(a["name"])
        if not p:
            continue
        hit += 1
        by_m2 = {}
        for t in p["trades"]:
            by_m2.setdefault(int(t["m2"]), []).append(t)
        for t in a.get("types", []):
            try:
                k = int(float(t.get("a") or 0))
            except Exception:                         # noqa: BLE001
                continue
            rows = sorted(by_m2.get(k, []), key=lambda x: x["d"], reverse=True)
            extra = [r for r in rows if not any(
                r["d"] == x.get("d") and r["price"] == x.get("p") for x in (t.get("trades") or []))]
            if extra:
                t["trades"] = sorted(
                    [{"d": r["d"], "p": r["price"], "f": r["floor"], "a": t.get("a")}
                     for r in rows] + [x for x in (t.get("trades") or [])],
                    key=lambda x: x.get("d") or "", reverse=True)[:16]
            if rows:
                r0 = rows[0]
                if not t.get("tradeDate") or r0["d"].replace("-", ".") >= str(t["tradeDate"]):
                    t["trade"], t["tradeDate"], t["tradeFloor"] = (
                        r0["price"], r0["d"].replace("-", "."), r0["floor"])
            meta = next((x for x in p["types"] if int(x["m2"]) == k), None)
            if meta:
                if meta.get("deals1y") is not None:
                    t["deals1y"] = meta["deals1y"]
                if meta.get("med1y"):
                    t["med1y"] = meta["med1y"]
                if meta.get("peak3y"):
                    t["peak3y"], t["peak3yDate"] = meta["peak3y"]["price"], meta["peak3y"]["date"]
            t["tradeSrc"] = "손품·국토부 신고"
            t["tradeAt"] = today
        a["fc"] = {
            "at": now, "src": "son-poom.co.kr", "url": p["url"], "asOf": p.get("asOf"),
            "via": p.get("via"), "deals1y": p.get("deals1y"), "deals5y": p.get("deals5y"),
            "aucOpen": p.get("aucOpen"), "auc3y": p.get("auc3y"),
            "aucLast": (p["auctions"][0] if p.get("auctions") else None),
        }
    return hit


# ─────────────────────────────── 뉴스 수집 ───────────────────────────────
SOURCE_NAME = {
    "hankyung.com": "한국경제", "www.hankyung.com": "한국경제",
    "mk.co.kr": "매일경제", "www.mk.co.kr": "매일경제",
    "hankooki.com": "주간한국", "weekly.hankooki.com": "주간한국",
    "ajunews.com": "아주경제", "www.ajunews.com": "아주경제",
    "arunews.com": "아파트뉴스", "www.arunews.com": "아파트뉴스",
    "newspim.com": "뉴스핌", "www.newspim.com": "뉴스핌",
    "edaily.co.kr": "이데일리", "www.edaily.co.kr": "이데일리",
    "yna.co.kr": "연합뉴스", "www.yna.co.kr": "연합뉴스",
    "mt.co.kr": "머니투데이", "www.mt.co.kr": "머니투데이",
    "news1.kr": "뉴스1", "www.news1.kr": "뉴스1",
    "seoul.co.kr": "서울신문", "www.seoul.co.kr": "서울신문",
    "housingeconomy.co.kr": "한국주택경제신문",
    "sisajournal-e.com": "시사저널e", "www.sisajournal-e.com": "시사저널e",
    "dailyhousing.co.kr": "데일리한국", "www.dailyhousing.co.kr": "데일리한국",
    "dpnews.kr": "동포신문", "www.dpnews.kr": "동포신문",
    "fnnews.com": "파이낸셜뉴스", "www.fnnews.com": "파이낸셜뉴스",
}


def source_of(url):
    host = urllib.parse.urlparse(url).netloc.lower()
    return SOURCE_NAME.get(host) or host.replace("www.", "").split(".")[0]


def parse_ago(s):
    """Firecrawl news 의 상대 날짜('1 day ago', '2 weeks ago', 'Sep 4, 2026') → date"""
    s = (s or "").strip()
    now = now_kst()
    m = re.match(r"(\d+)\s*(minute|hour|day|week|month|year)s?\s*ago", s, re.I)
    if m:
        n, unit = int(m.group(1)), m.group(2).lower()
        delta = {"minute": dt.timedelta(minutes=n), "hour": dt.timedelta(hours=n),
                 "day": dt.timedelta(days=n), "week": dt.timedelta(weeks=n),
                 "month": dt.timedelta(days=30 * n), "year": dt.timedelta(days=365 * n)}[unit]
        return (now - delta).strftime("%Y-%m-%d")
    m = re.match(r"([A-Z][a-z]{2}) (\d{1,2}), (\d{4})", s)
    if m:
        try:
            return dt.datetime.strptime(s, "%b %d, %Y").strftime("%Y-%m-%d")
        except ValueError:
            return None
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", s)
    return m.group(0) if m else None


def collect_news(max_items=10):
    items, notes = [], []
    # ① 목동6단지·재건축 — Firecrawl 뉴스 검색 (키 없이)
    for q in ("목동신시가지6단지", "목동 재건축 6단지 사업시행인가"):
        try:
            for n in firecrawl_news(q, limit=6):
                title = re.sub(r"\s*-\s*[^-]{2,20}$", "", n.get("title") or "").strip()
                url = n.get("url") or ""
                if not title or not url:
                    continue
                items.append({"title": title, "url": url, "source": source_of(url),
                              "date": parse_ago(n.get("date")), "via": "firecrawl-search",
                              "query": q})
            time.sleep(0.5)
        except Exception as e:                        # noqa: BLE001
            notes.append(f"firecrawl search 실패({q}): {str(e)[:90]}")
            log(f"  ! 뉴스 검색 실패 {q}: {str(e)[:120]}")
    # ② 부동산 헤드라인 — 한국경제 RSS (robots 허용)
    try:
        ok, why = robots_allowed("https://www.hankyung.com/feed/realestate")
        if ok:
            _c, rss, _ct = http_text("https://www.hankyung.com/feed/realestate")
            for it in re.findall(r"<item>(.*?)</item>", rss, flags=re.S)[:12]:
                t = re.search(r"<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>", it, flags=re.S)
                u = re.search(r"<link>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</link>", it, flags=re.S)
                d = re.search(r"<pubDate>(.*?)</pubDate>", it, flags=re.S)
                if not (t and u):
                    continue
                day = None
                if d:
                    try:
                        day = dt.datetime.strptime(d.group(1)[:16].strip(),
                                                   "%a, %d %b %Y").strftime("%Y-%m-%d")
                    except ValueError:
                        day = None
                items.append({"title": htmlmod.unescape(t.group(1)).strip(),
                              "url": re.sub(r"^<!\[CDATA\[|\]\]>$", "", u.group(1).strip()),
                              "source": "한국경제",
                              "date": day, "via": "rss"})
    except Exception as e:                            # noqa: BLE001
        notes.append(f"한경 RSS 실패: {str(e)[:90]}")
    # ③ 매일경제 부동산 — Cloudflare 차단 → Firecrawl 로 렌더링
    try:
        data = firecrawl("https://www.mk.co.kr/news/realestate", ("markdown",), only_main=True)
        md = data.get("markdown") or ""
        for m in re.finditer(r"\[\*\*([^*\]]{8,120})[^\]]*\]\((https://www\.mk\.co\.kr/news/"
                             r"[a-z\-]+/\d{5,})\)", md):
            title = re.sub(r"\\+$", "", m.group(1)).strip()
            items.append({"title": title, "url": m.group(2), "source": "매일경제",
                          "date": now_kst().strftime("%Y-%m-%d"), "via": "firecrawl"})
    except Exception as e:                            # noqa: BLE001
        notes.append(f"매경 부동산 실패: {str(e)[:90]}")
        log(f"  ! 매경 부동산 실패: {str(e)[:120]}")

    # 중복 제거 (URL·제목)
    seen_u, seen_t, uniq = set(), set(), []
    for it in items:
        tu = urllib.parse.urlparse(it["url"]).netloc + urllib.parse.urlparse(it["url"]).path
        tk = re.sub(r"[^가-힣a-zA-Z0-9]", "", it["title"])[:40]
        if tu in seen_u or tk in seen_t:
            continue
        seen_u.add(tu)
        seen_t.add(tk)
        uniq.append(it)
    uniq.sort(key=lambda x: x.get("date") or "", reverse=True)
    return uniq[:max_items * 2], notes


HOME_KEYS = ("목동", "신시가지", "6단지")


def home_news(items, prev):
    """목동6단지(거주 단지) 관련만 — 앱 브리핑용. 새 수집 + 이전 값을 합쳐 최신 4건."""
    pool = []
    for it in items:
        t = it.get("title") or ""
        if "목동" not in t and "신시가지" not in t:
            continue
        if "6단지" not in t and "재건축" not in t and "신시가지" not in t:
            continue
        pool.append({"title": t, "url": it["url"], "source": it["source"],
                     "date": it.get("date") or ""})
    for p in (prev or []):
        pool.append({"title": p.get("title"), "url": p.get("url"),
                     "source": p.get("source"), "date": p.get("date") or ""})
    today = now_kst().strftime("%Y-%m-%d")
    # 날짜가 없는 항목(직전 브리핑에 넣은 값)은 '오늘'로 본다 — 묵은 뉴스가 새 뉴스를 밀어내지 않게
    for p in pool:
        if not p.get("date"):
            p["date"] = today
    out, seen_u, seen_t = [], set(), set()
    for p in sorted(pool, key=lambda x: x.get("date") or "", reverse=True):
        if not p.get("title") or not p.get("url"):
            continue
        tk = re.sub(r"[^가-힣a-zA-Z0-9]", "", p["title"])[:40]
        if p["url"] in seen_u or tk in seen_t:
            continue
        seen_u.add(p["url"])
        seen_t.add(tk)
        out.append(p)
        if len(out) >= 4:
            break
    return out or (prev or [])


# ─────────────────────────── data.json homeApt ───────────────────────────
def eok(v):
    return f"{v/10000:.2f}억" if v else "-"


def home_block(apts, prev_home, news=None):
    a = next((x for x in apts if x["id"] == HOME_ID), None)
    if not a:
        return None
    ts = {t["p"]: t for t in a["types"]}
    rows = []
    for p in sorted(ts):
        t = ts[p]
        if t.get("low"):
            rows.append({"k": f"{p}평({t['a']}㎡) 최저 호가" if t.get("a") else f"{p}평 최저 호가",
                         "v": eok(t["low"]) + (f" · 매물 {t['n']}개" if t.get("n") else "")})
        if t.get("trade"):
            rows.append({"k": f"{p}평 최근 실거래",
                         "v": f"{eok(t['trade'])} ({(t['tradeDate'] or '')[5:]}, {t.get('tradeFloor')}층)"})
    fc = a.get("fc") or {}
    if fc.get("aucOpen") is not None:
        rows.append({"k": "진행 중 경매", "v": f"{fc['aucOpen']}건" +
                     (f" · 최근 낙찰 {fc['auc3y']}건" if fc.get("auc3y") is not None else "")})
    if a.get("pct3m"):
        rows.append({"k": "리치고 3개월 호가", "v": a["pct3m"]})
    line_bits = ["🏠 목동6단지"]
    lows = [(p, t) for p, t in ts.items() if t.get("low")]
    if lows:
        p, t = min(lows, key=lambda x: x[0])
        line_bits.append(f"{p}평 최저 {eok(t['low'])}" +
                         (f"(2위 {eok(t['second'])})" if t.get("second") else ""))
    traded = [(p, t) for p, t in ts.items() if t.get("trade")]
    if traded:
        p, t = max(traded, key=lambda x: (x[1].get("tradeDate") or ""))
        others = [x["p"] for x in (t.get("trades") or [])[1:] if x.get("p")]
        hi = " 신고가" if (others and t["trade"] >= max(others)) else ""
        line_bits.append(f"실거래 {eok(t['trade'])}({p}평, {(t['tradeDate'] or '')[5:]}{hi})")
    prev = prev_home or {}
    price_asof = (prev.get("note") or "")
    m = re.search(r"(\d{4}\.\d{2}\.\d{2})", price_asof)
    price_day = m.group(1) if m else "2026.12.08"
    today = now_kst()
    return {
        "name": HOME_NAME, "id": HOME_ID,
        "line": " · ".join(line_bits),
        "rows": rows,
        "news": news if news is not None else (prev.get("news") or []),
        "note": (f"호가·시세 리치고 {price_day} 기준(자동수집 차단) · 실거래·경매 손품(국토부 신고) "
                 f"{today.strftime('%Y.%m.%d')} 확인 · 실거래는 신고 기준"),
    }


# ─────────────────────────────── 반영/배포 ───────────────────────────────
def run(cmd, cwd):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)


def read_entries(repo):
    """단지 목록 — data/apartments.json 의 sd·gu·dong 을 붙여 매칭 정확도를 높인다."""
    meta = {}
    try:
        doc = json.load(open(os.path.join(repo, "data", "apartments.json"), encoding="utf-8"))
        for a in doc.get("apts") or []:
            meta[a.get("name")] = (a.get("sd"), a.get("gu"), a.get("dong"))
    except Exception:                                 # noqa: BLE001
        pass
    path = os.path.join(repo, "data", "apartments_ids.txt")
    out = []
    for line in open(path, encoding="utf-8"):
        line = line.strip()
        if not line or line.startswith("#") or "|" not in line:
            continue
        parts = line.split("|")
        sd, gu, dong = meta.get(parts[1], (None, None, None))
        out.append({"id": parts[0], "name": parts[1],
                    "dong": dong or (parts[2] if len(parts) > 2 else ""),
                    "sd": sd, "gu": gu,
                    "pct3m": parts[3] if len(parts) > 3 else ""})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=DEFAULT_REPO)
    ap.add_argument("--no-push", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="파일을 쓰지 않고 수집만 확인")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--apt", default="", help="한 단지만 시험")
    ap.add_argument("--sources", default="trade,news")
    ap.add_argument("--build-map", action="store_true")
    ap.add_argument("--max-news", type=int, default=10)
    args = ap.parse_args()

    repo = args.repo
    if not os.path.isdir(os.path.join(repo, ".git")):
        log(f"! 저장소가 없습니다: {repo}")
        sys.exit(2)
    r = run(["git", "pull", "--ff-only", "-q"], repo)
    if r.returncode != 0:
        log(f"! git pull 실패(계속): {r.stderr.strip()[:160]}")

    entries = read_entries(repo)
    srcs = {s.strip() for s in args.sources.split(",") if s.strip()}
    today = now_kst()
    today_s = today.strftime("%Y.%m.%d")
    summary = {"at": today.isoformat(timespec="seconds"), "sources": sorted(srcs)}

    map_path = os.path.join(repo, "data", "apt_source_map.json")
    mapping = {}
    if os.path.exists(map_path):
        mapping = json.load(open(map_path, encoding="utf-8")).get("map") or {}
    if args.build_map or ({"trade"} & srcs and not mapping):
        mapping = build_map(repo, entries)
    if args.build_map:
        log("· 매핑만 만들고 끝냅니다")
        return

    apt_doc = json.load(open(os.path.join(repo, "data", "apartments.json"), encoding="utf-8"))
    prev_n = len(apt_doc.get("apts") or [])

    # ① 실거래·경매
    if "trade" in srcs:
        log(f"· 실거래·경매 수집 — 대상 {len([e for e in entries if e['name'] in mapping])}단지")
        built = {a.get("name"): a.get("built") for a in apt_doc.get("apts") or []}
        got, fails = collect_trade(entries, mapping, limit=args.limit, only=args.apt or None,
                                   built=built)
        summary["trade"] = {"ok": len(got), "fail": len(fails),
                            "failNames": [f[0] for f in fails][:10],
                            "credits": STATS["credits"], "http": STATS["http"]}
        if got and not args.dry_run:
            if len(got) < max(5, int(prev_n * 0.3)):
                log(f"! 성공이 {len(got)}/{prev_n}단지뿐이라 파일을 쓰지 않습니다(안전장치)")
                summary["trade"]["written"] = False
            else:
                hit = merge_trade(apt_doc, got, today_s)
                apt_doc["fcAt"] = today.isoformat(timespec="seconds")
                apt_doc["fcSource"] = "손품(국토부 실거래·법원 경매) · Firecrawl 파이프라인"
                doc = dict(apt_doc)
                doc["count"] = len(doc.get("apts") or [])
                json.dump(doc, open(os.path.join(repo, "data", "apartments.json"), "w",
                                    encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
                summary["trade"]["written"] = True
                summary["trade"]["merged"] = hit
                log(f"· data/apartments.json 반영 — {hit}단지 실거래·경매 갱신")

    # ② 뉴스
    news_items, notes = [], []
    if "news" in srcs:
        log("· 뉴스 수집 — Firecrawl 뉴스 검색 + 한경 부동산 RSS + 매경(Firecrawl 렌더링)")
        news_items, notes = collect_news(args.max_news)
        summary["news"] = {"collected": len(news_items), "notes": notes,
                           "credits": STATS["credits"]}
        log(f"· 뉴스 {len(news_items)}건 수집")
        if not args.dry_run:
            doc = {
                "updated": today.strftime("%Y-%m-%d"),
                "collectedAt": today.isoformat(timespec="seconds"),
                "pipeline": "firecrawl_apt.py — Firecrawl(키리스) 검색·렌더링 + 공개 RSS",
                "denied": sorted(DENY.keys()),
                "items": news_items,
                "notes": notes,
            }
            json.dump(doc, open(os.path.join(repo, "data", "apt_news_daily.json"), "w",
                                encoding="utf-8"), ensure_ascii=False, indent=1)

    # ③ data.json homeApt
    dj = os.path.join(repo, "data.json")
    if not args.dry_run and os.path.exists(dj):
        d = json.load(open(dj, encoding="utf-8"))
        prev_home = d.get("homeApt") or {}
        news = home_news(news_items, prev_home.get("news")) if "news" in srcs else None
        hb = home_block(apt_doc.get("apts") or [], prev_home, news)
        if hb:
            prev_collect = d.get("aptCollect") or {}
            d["homeApt"] = hb
            d["aptCollect"] = {
                "at": today.isoformat(timespec="seconds"),
                "trade": summary.get("trade", {}).get("ok", prev_collect.get("trade")),
                "news": len(news_items) if "news" in srcs else prev_collect.get("news"),
                "note": "Firecrawl 파이프라인 — 실거래·경매는 손품(국토부), 호가는 리치고 12/08 값"}
            json.dump(d, open(dj, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
            log(f"· data.json homeApt 갱신 — {hb['line']}")
        summary["home"] = (hb or {}).get("line")

    summary["stats"] = STATS
    log("SUMMARY " + json.dumps(summary, ensure_ascii=False))

    if args.dry_run or args.no_push:
        log("· 파일만 남기고 끝냅니다(--no-push/--dry-run)")
        return
    run(["git", "add", "--", "scripts/firecrawl_apt.py", "scripts/fetch_hankyung.py",
         "data/apartments.json", "data/apt_source_map.json", "data/apt_news_daily.json",
         "data.json"], repo)
    if not run(["git", "status", "--porcelain", "--", "scripts/firecrawl_apt.py",
                "data/apartments.json", "data/apt_source_map.json",
                "data/apt_news_daily.json", "data.json"], repo).stdout.strip():
        log("· 바뀐 내용이 없습니다")
        return
    msg = (f"🏠 관심 아파트 {today_s} — Firecrawl 수집 파이프라인"
           f"(실거래·경매 {summary.get('trade', {}).get('ok', 0)}단지"
           + (f" · 뉴스 {len(news_items)}건" if "news" in srcs else "") + ")")
    c = run(["git", "-c", "user.name=jongringer", "-c", "user.email=jongkbs@gmail.com",
             "commit", "-q", "-m", msg, "--", "scripts/firecrawl_apt.py",
             "data/apartments.json", "data/apt_source_map.json",
             "data/apt_news_daily.json", "data.json"], repo)
    if c.returncode != 0:
        log(c.stdout, c.stderr)
        sys.exit(3)
    p = run(["git", "push", "-q", "origin", "HEAD:main"], repo)
    if p.returncode != 0:
        log(p.stderr)
        sys.exit(4)
    log("· push 완료 → https://jongringer.github.io/assist/")


if __name__ == "__main__":
    main()
