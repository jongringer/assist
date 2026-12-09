#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
경제신문 기사 링크 — 네이버 뉴스(우선) → 다음 뉴스 → 없으면 신문사 원문 (2026-12-09)

사용자 요청: "기사 이동을 네이버나 다음 광고없이 나오는 뉴스로 우선순위 해주고,
            거기 없으면 해당 신문사 기사로 이동하게 해줄 수 있어?"

대상( data.json ):
  · newspaper.paper.lead / newspaper.paper.articles[] / newspaper.realtime[]   (매일경제 · oid 009)
  · newspaperHK.paper.lead / newspaperHK.faces[].articles[] / newspaperHK.realtime[] (한국경제 · oid 015)

원칙
  · 지어내지 않는다. 확인된 것만 바꾼다.
      - 신문사 기사번호(매경 12229155 / 한경 2026120874821)를 알고 있으면
        네이버 검색 결과에서 '원문 주소'가 그 번호와 같은 결과만 쓰고,
        그 네이버 기사 페이지를 한 번 더 열어 `media_end_head_origin_link` 가
        같은 원문을 가리키는지 확인한 뒤에만 링크를 바꾼다.
      - 기사번호가 없으면(유료 면 등) 언론사(oid)와 제목이 **완전히 같은** 결과만 쓰고,
        네이버 기사 페이지의 제목(og:title)이 같은 제목인지 확인한다.
      - 다음 뉴스는 언론사 이름 + 제목이 같은 결과만, 기사 페이지에 원문 번호가 있는지 확인한다.
  · 확인하지 못한 기사는 원래 신문사 원문 URL 그대로 둔다(빈 URL 이면 빈 채로 둔다).
  · 바꾼 기사는 원래 주소를 `originUrl` 에 남기고 `portal` 에 'naver'/'daum' 을 적는다.

사용
  python3 scripts/resolve_portal_news.py                 # data.json 전체(매경·한경)
  python3 scripts/resolve_portal_news.py --only hk       # 한국경제만
  python3 scripts/resolve_portal_news.py --only mk       # 매일경제만
  python3 scripts/resolve_portal_news.py --dry-run       # data.json 은 건드리지 않고 결과만
  python3 scripts/resolve_portal_news.py --max-sec 240   # 오래 걸리면 여기까지만 하고 저장(다시 실행하면 이어서)

결과 캐시: scripts/.portal-cache.json (git 에 올리지 않는다) — 같은 기사를 다시 검색하지 않는다.
"""

import argparse
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data.json')
CACHE = os.path.join(ROOT, 'scripts', '.portal-cache.json')

PRESS = {
    'mk': {'name': '매일경제', 'oid': '009',
           'origins': ('mk.co.kr',), 'idpat': r'mk\.co\.kr/(?:[a-z]+/)*?(\d{6,})'},
    'hk': {'name': '한국경제', 'oid': '015',
           'origins': ('hankyung.com',), 'idpat': r'hankyung\.com/article/(\d{6,})'},
}
PORTAL_RE = re.compile(r'^https?://(n\.news\.naver\.com|news\.naver\.com|v\.daum\.net)/')
GAP = float(os.environ.get('PORTAL_GAP', '1.8'))      # 요청 간 최소 간격(초)
_last = [0.0]
_log_lines = []


def log(*a):
    s = ' '.join(str(x) for x in a)
    _log_lines.append(s)
    print(s, file=sys.stderr, flush=True)


# ── 요청 ────────────────────────────────────────────────────────────────
def fetch(url, timeout=20, tries=3, ua=UA, gap=GAP, enc='utf-8'):
    wait = 2.0
    for attempt in range(tries):
        g = _last[0] + gap - time.time()
        if g > 0:
            time.sleep(g)
        _last[0] = time.time()
        try:
            req = urllib.request.Request(url, headers={
                'User-Agent': ua, 'Accept-Language': 'ko-KR,ko;q=0.9'})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode(enc, 'ignore')
        except urllib.error.HTTPError as e:
            if e.code == 403 and attempt < tries - 1:      # 네이버가 잠깐 막을 때 — 조금 쉬었다 다시
                log(f'    · 403 — 20초 쉬었다 다시 {url[:60]}')
                time.sleep(20)
                continue
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                log(f'    · {e.code} — {wait:.0f}초 뒤 다시')
                time.sleep(wait)
                wait = min(12, wait * 2)
                continue
            if e.code == 404:
                return ''
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < tries - 1:
                log(f'    · 연결 실패({e}) — {wait:.0f}초 뒤 다시 {url[:70]}')
                time.sleep(wait)
                wait = min(12, wait * 2)
                continue
            raise
    return ''


# ── 글자 다듬기 ─────────────────────────────────────────────────────────
def norm(s):
    """비교용 — 태그·따옴표·괄호·기호·공백을 모두 지운 제목."""
    s = html.unescape(s or '')
    s = re.sub(r'<[^>]+>', '', s)
    s = re.sub(r'[\s"\'“”‘’\[\]\(\)\{\}…·ㆍ,.\-–—~!?<>《》「」『』:;|/]', '', s)
    return s


def query_of(title):
    """검색어 — [단독]·[속보] 같은 꼬리표와 따옴표를 떼고 앞부분 위주로."""
    t = html.unescape(title or '')
    t = re.sub(r'\[[^\]]{0,12}\]|【[^】]{0,12}】', ' ', t)
    t = re.sub(r'["\'“”‘’]', ' ', t)
    t = re.sub(r'\s+', ' ', t).strip(' ·…-,')
    return t[:90]


def origin_id(url, paper):
    if not url:
        return ''
    m = re.search(PRESS[paper]['idpat'], url)
    return m.group(1) if m else ''


# ── 네이버 뉴스 검색 ─────────────────────────────────────────────────────
def naver_clusters(page):
    """검색 결과 한 덩어리씩 [(oid, naver_url, [(원문href, 제목), ...])]"""
    idx = [m.start() for m in re.finditer(r'data-heatmap-target="\.prof"', page)]
    out = []
    for k, i in enumerate(idx):
        seg = page[i: idx[k + 1] if k + 1 < len(idx) else len(page)]
        pm = re.search(r'https://media\.naver\.com/press/(\d+)', seg[:400])
        if not pm:                              # 프로필 링크가 앞쪽에 있을 수도 있다
            pm = re.search(r'https://media\.naver\.com/press/(\d+)', page[max(0, i - 500):i + 500])
        oid = pm.group(1) if pm else ''
        nav = re.search(r'https://n\.news\.naver\.com/(?:mnews/)?article/(\d{3})/(\d+)', seg)
        pairs = []
        for m in re.finditer(r'<a [^>]*href="([^"]+)"[^>]*data-heatmap-target="\.tit"[^>]*>(.*?)</a>', seg, re.S):
            href = html.unescape(m.group(1))
            txt = re.sub(r'<span class="oI8egt07i9MjmFjw">새 창 열림</span>', '', m.group(2))
            txt = html.unescape(re.sub(r'<[^>]+>', '', txt)).strip()
            pairs.append((href, txt))
        out.append({'oid': oid,
                    'naver': f'https://n.news.naver.com/mnews/article/{nav.group(1)}/{nav.group(2)}' if nav else '',
                    'pairs': pairs})
    return out


def naver_search(title):
    q = query_of(title)
    if not q:
        return []
    url = 'https://search.naver.com/search.naver?where=news&query=' + urllib.parse.quote(q)
    try:
        page = fetch(url)
    except urllib.error.HTTPError as e:
        if e.code == 403:
            BLOCK[0] = time.time()
            log('    ! 네이버 검색 403 — 20분 동안 검색은 건너뜁니다(기사 목록·다음으로 계속)')
        else:
            log(f'    ! 네이버 검색 실패: {e}')
        return []
    except Exception as e:                      # noqa: BLE001 — 검색 실패는 '없음'으로 두고 넘어간다
        log(f'    ! 네이버 검색 실패: {e}')
        return []
    return naver_clusters(page)


def naver_verify(naver_url, paper, oid_want, orig_id='', title=''):
    """네이버 기사 페이지를 열어 (원문 주소, 제목)을 확인한다."""
    try:
        page = fetch(naver_url, timeout=10, tries=1)
    except Exception as e:                      # noqa: BLE001
        log(f'    ! 네이버 기사 확인 실패: {e}')
        return None
    if not page:
        return None
    m = re.search(r'<a href="([^"]+)"[^>]*class="media_end_head_origin_link"', page)
    o_url = html.unescape(m.group(1)) if m else ''
    t = ''
    mt = re.search(r'property="og:title" content="([^"]*)"', page)
    if mt:
        t = html.unescape(mt.group(1))
    if oid_want and not re.search(r'"content_source0":"%s"' % oid_want, page):
        pass                                    # 언론사 표기는 참고만 한다(없으면 넘어감)
    if orig_id:
        return {'ok': bool(origin_id(o_url, paper) == orig_id), 'origin': o_url, 'title': t}
    return {'ok': bool(norm(t) == norm(title)), 'origin': o_url, 'title': t}


# ── 다음 뉴스 검색 ──────────────────────────────────────────────────────
def daum_results(title):
    q = query_of(title)
    if not q:
        return []
    url = 'https://search.daum.net/search?w=news&q=' + urllib.parse.quote(q)
    try:
        page = fetch(url)
    except Exception as e:                      # noqa: BLE001
        log(f'    ! 다음 검색 실패: {e}')
        return []
    out = []
    for m in re.finditer(r'<li data-docid="[^"]*">(.*?)</li>\s*(?=<li data-docid=|</ul>)', page, re.S):
        seg = m.group(1)
        pm = re.search(r'<strong class="tit_item" title="([^"]*)"', seg)
        tm = re.search(r'<a[^>]*class="tit_main fn_tit_u"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', seg, re.S)
        if not tm:
            tm = re.search(r'<a[^>]*href="([^"]+)"[^>]*class="tit_main[^"]*"[^>]*>(.*?)</a>', seg, re.S)
        if not tm:
            continue
        u = html.unescape(tm.group(1))
        u = re.sub(r'^http://', 'https://', u)
        t = html.unescape(re.sub(r'<[^>]+>', '', tm.group(2))).strip()
        out.append({'press': html.unescape(pm.group(1)) if pm else '', 'url': u, 'title': t})
    return out


def daum_verify(url, paper, orig_id='', title=''):
    try:
        page = fetch(url, timeout=10, tries=1)
    except Exception as e:                      # noqa: BLE001
        log(f'    ! 다음 기사 확인 실패: {e}')
        return None
    if not page:
        return None
    t = ''
    mt = re.search(r'property="og:title" content="([^"]*)"', page)
    if mt:
        t = html.unescape(mt.group(1))
    if orig_id:
        return {'ok': bool(re.search(re.escape(orig_id), page)), 'title': t}
    return {'ok': bool(norm(t) == norm(title)), 'title': t}


# ── 네이버 뉴스 — 언론사별 기사 목록(list.naver) ────────────────────────
#   검색(search.naver.com)은 요청이 몰리면 403 으로 잠깐 막는다. 언론사별 기사 목록은
#   막히지 않으므로, 그날 기사 '제목 → 네이버 기사 주소'를 먼저 만들어 두고 그것부터 쓴다.
SID1 = ('100', '101', '102', '103', '104', '105')
LIST_CACHE = os.path.join(ROOT, 'scripts', '.portal-listing.json')
BLOCK = [0.0]          # 검색이 403 으로 막힌 시각 — 20분 동안은 검색을 건너뛴다
BLOCK_SEC = 20 * 60


def listing_map(paper, dates, use_cache=True):
    """{제목(정규화): [네이버 기사 주소, ...]} — 언론사별 기사 목록에서 만든다."""
    oid = PRESS[paper]['oid']
    cache = {}
    if use_cache:
        try:
            with open(LIST_CACHE, encoding='utf-8') as f:
                cache = json.load(f)
        except (OSError, ValueError):
            cache = {}
    out = {}
    for d in dates:
        ck = '%s|%s' % (paper, d)
        if ck in cache:
            pairs = cache[ck]
        else:
            pairs = []
            for sid in SID1:
                seen = set()
                for page in (1, 2, 3):
                    url = ('https://news.naver.com/main/list.naver?mode=LSD&mid=sec'
                           '&sid1=%s&oid=%s&date=%s&page=%s' % (sid, oid, d, page))
                    try:
                        page_html = fetch(url, enc='euc-kr')
                    except Exception as e:          # noqa: BLE001
                        log(f'    ! 기사 목록 실패({sid} {page}p): {e}')
                        break
                    got = 0
                    for m in re.finditer(
                            r'<a href="(https://n\.news\.naver\.com/mnews/article/%s/\d+[^"]*)"[^>]*>(.*?)</a>'
                            % oid, page_html, re.S):
                        u = html.unescape(m.group(1))
                        t = html.unescape(re.sub(r'<[^>]+>', '', m.group(2))).strip()
                        if not t or u in seen:
                            continue
                        seen.add(u)
                        pairs.append([u, t])
                        got += 1
                    if got == 0:
                        break
            cache[ck] = pairs
            try:
                with open(LIST_CACHE, 'w', encoding='utf-8') as f:
                    json.dump(cache, f, ensure_ascii=False)
            except OSError:
                pass
        log(f'  · {PRESS[paper]["name"]} {d} 네이버 기사 목록 {len(pairs)}건')
        for u, t in pairs:
            out.setdefault(norm(t), []).append(u)
    return out


# ── 한 기사 풀기 ────────────────────────────────────────────────────────
def resolve_one(paper, title, origin_url, lmap=None, use_search=True):
    """{'portal','url','origin','how'} 또는 None
       순서: 네이버(기사 목록 → 검색) → 다음 → (없으면 원문 유지)"""
    p = PRESS[paper]
    oid = p['oid']
    oid_want = oid
    o_id = origin_id(origin_url, paper)

    # 1) 네이버 뉴스 — 언론사별 기사 목록에서 같은 제목 찾기
    if lmap:
        for u in (lmap.get(norm(title)) or [])[:2]:
            v = naver_verify(u, paper, oid_want, o_id, title)
            if v and v['ok']:
                return {'portal': 'naver', 'url': u, 'origin': v['origin'],
                        'how': 'list/origin-id' if o_id else 'list/title'}

    # 2) 네이버 뉴스 검색 (403 으로 막혔으면 건너뛴다)
    cands = []
    blocked = (time.time() - BLOCK[0]) < BLOCK_SEC
    if use_search and not blocked:
        for c in naver_search(title):
            if c['oid'] != oid_want or not c['naver'] or not c['pairs']:
                continue
            # 결과 덩어리의 **첫 제목**(그 기사 자신)이 우리 기사와 같은가 — 관련기사(하위 제목)는 보지 않는다
            href0, txt0 = c['pairs'][0]
            hit = (origin_id(href0, paper) == o_id) if o_id else (norm(txt0) == norm(title))
            if hit and c['naver'] not in cands:
                cands.append(c['naver'])
    for u in cands[:2]:
        v = naver_verify(u, paper, oid_want, o_id, title)
        if v and v['ok']:
            return {'portal': 'naver', 'url': u, 'origin': v['origin'], 'how': 'search/' + ('origin-id' if o_id else 'title')}

    # 3) 다음 뉴스
    for d in daum_results(title)[:8]:
        if d['press'] != p['name'] or norm(d['title']) != norm(title):
            continue
        v = daum_verify(d['url'], paper, o_id, title)
        if v and v['ok']:
            return {'portal': 'daum', 'url': d['url'], 'origin': '', 'how': 'title' if not o_id else 'origin-id'}
    return None


# ── data.json 다루기 ────────────────────────────────────────────────────
def items_of(data, only=None):
    """[(paper, title, url, setter)] — setter(item) 로 그 자리에서 값을 바꾼다."""
    out = []

    def add(paper, obj):
        out.append({'paper': paper, 'obj': obj})

    if only in (None, 'mk'):
        n = data.get('newspaper') or {}
        p = n.get('paper') or {}
        if p.get('lead'):
            add('mk', p['lead'])
        for a in p.get('articles') or []:
            add('mk', a)
        for r in n.get('realtime') or []:
            if not r.get('paper') or re.search('매일경제|매경', r.get('paper', '')):
                add('mk', r)
    if only in (None, 'hk'):
        n = data.get('newspaperHK') or {}
        p = n.get('paper') or {}
        if p.get('lead'):
            add('hk', p['lead'])
        for f in n.get('faces') or []:
            for a in f.get('articles') or []:
                add('hk', a)
        for r in n.get('realtime') or []:
            add('hk', r)
    return out


def load_cache():
    try:
        with open(CACHE, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_cache(c):
    try:
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        tmp = CACHE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(c, f, ensure_ascii=False)
        os.replace(tmp, CACHE)
    except OSError:
        pass


def key_of(paper, title, url):
    h = hashlib.sha1(('%s|%s|%s' % (paper, norm(title), origin_id(url, paper))).encode('utf-8')).hexdigest()[:16]
    return '%s:%s' % (paper, h)


def apply_item(it, res):
    """url/originUrl/portal 만 바꾼다(다른 필드는 손대지 않는다)."""
    o = it['obj']
    cur = (o.get('url') or '').strip()
    if not cur or PORTAL_RE.match(cur):
        cur = (o.get('originUrl') or '').strip()
    if cur and not PORTAL_RE.match(cur):
        o['originUrl'] = cur
    o['url'] = res['url']
    o['portal'] = res['portal']
    if res.get('origin') and PORTAL_RE.match(o.get('originUrl') or ''):
        o['originUrl'] = res['origin']


def run(only=None, dry_run=False, max_sec=0, limit=0, verbose=True, dates=None, recheck=False):
    t0 = time.time()
    with open(DATA, encoding='utf-8') as f:
        data = json.load(f)
    items = items_of(data, only)
    cache = load_cache()
    lmaps = {}
    if dates:
        for p in ('mk', 'hk'):
            if only in (None, p):
                try:
                    lmaps[p] = listing_map(p, dates)
                except Exception as e:          # noqa: BLE001
                    log(f'  ! {PRESS[p]["name"]} 기사 목록을 만들지 못했습니다: {e}')
    stat = {p: {'total': 0, 'naver': 0, 'daum': 0, 'origin': 0, 'nocache': 0} for p in ('mk', 'hk')}
    done = 0
    stop = False
    for it in items:
        paper, o, title = it['paper'], it['obj'], it['obj'].get('title') or ''
        if not title:
            continue
        stat[paper]['total'] += 1
        url = (o.get('originUrl') or '').strip() or (o.get('url') or '').strip()
        if PORTAL_RE.match(url):
            url = (o.get('originUrl') or '').strip()
        k = key_of(paper, title, url)
        if recheck and o.get('portal') == 'daum':      # 다음으로 된 기사도 네이버에 있으면 네이버로 올린다
            cache.pop(k, None)
        if k in cache:
            res = cache[k]
        else:
            if stop or (limit and done >= limit) or (max_sec and time.time() - t0 > max_sec):
                stat[paper]['nocache'] += 1
                stop = True
                continue
            try:
                res = resolve_one(paper, title, url, lmap=lmaps.get(paper))
            except Exception as e:              # noqa: BLE001 — 한 건 실패가 전체를 멈추지 않게
                log(f'  ! {title[:32]} — {e}')
                res = None
            if res:                              # 못 찾은 기사는 캐시하지 않는다 — 다음 실행에서 다시 찾는다
                cache[k] = res
            done += 1
            if done % 10 == 0:
                save_cache(cache)
                if verbose:
                    log(f'  … {done}건 처리 ({time.time() - t0:.0f}초)')
        if res:
            apply_item(it, res)
            stat[paper][res['portal']] += 1
        else:
            stat[paper]['origin'] += 1
    save_cache(cache)

    # 1면 톱(lead) — 같은 기사 목록의 링크를 그대로 따라간다
    if only in (None, 'mk'):
        p = (data.get('newspaper') or {}).get('paper') or {}
        sync_lead(p)
    if only in (None, 'hk'):
        p = (data.get('newspaperHK') or {}).get('paper') or {}
        sync_lead(p)

    if not dry_run:
        tmp = DATA + '.tmp'                     # 반쯤 쓰인 data.json 이 커밋되지 않게 한 번에 바꿔치기
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.write('\n')
        os.replace(tmp, DATA)

    left = stat['mk']['nocache'] + stat['hk']['nocache']
    log('')
    for p in ('mk', 'hk'):
        s = stat[p]
        log(f'{PRESS[p]["name"]}: 기사 {s["total"]}건 · 네이버 {s["naver"]} · 다음 {s["daum"]} · 원문 유지 {s["origin"]}'
            + (f' · 미처리 {s["nocache"]}' if s['nocache'] else ''))
    if left:
        log(f'남은 {left}건은 다시 실행하면 이어서 합니다(캐시 사용).')
    log(f'{time.time() - t0:.0f}초' + (' · dry-run(저장 안 함)' if dry_run else ' · 저장 완료'))
    return stat


def sync_lead(paper_obj):
    """지면 톱(lead)이 기사 목록의 첫 기사와 같은 기사면 그 링크를 따라간다."""
    lead = paper_obj.get('lead') or {}
    arts = paper_obj.get('articles') or []
    if lead.get('url') and not PORTAL_RE.match(lead.get('url', '')):
        for a in arts:
            if a.get('title') == lead.get('title') and a.get('url'):
                lead['originUrl'] = lead.get('originUrl') or lead['url']
                lead['url'] = a['url']
                lead['portal'] = a.get('portal', '')
                break


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', choices=['mk', 'hk'], help='한 신문만 (기본: 둘 다)')
    ap.add_argument('--dry-run', action='store_true', help='data.json 을 쓰지 않고 결과만')
    ap.add_argument('--max-sec', type=int, default=0, help='이 시간이 지나면 남은 기사는 다음 실행으로')
    ap.add_argument('--limit', type=int, default=0, help='이번 실행에서 새로 검색할 기사 수')
    ap.add_argument('--quiet', action='store_true')
    ap.add_argument('--no-search', action='store_true', help='네이버 검색은 쓰지 않고 기사 목록·다음만')
    ap.add_argument('--recheck', action='store_true', help='다음 뉴스로 된 기사를 네이버 뉴스에서 한 번 더 찾는다')
    a = ap.parse_args()
    if a.no_search:
        BLOCK[0] = time.time()
    d = (json.load(open(DATA, encoding='utf-8')).get('newspaper') or {}).get('date') or ''
    dates = []
    if re.match(r'^\d{4}-\d{2}-\d{2}$', d):
        import datetime as _dt
        day = _dt.date(*map(int, d.split('-')))
        dates = [(day - _dt.timedelta(days=k)).strftime('%Y%m%d') for k in (0, 1)]
    run(only=a.only, dry_run=a.dry_run, max_sec=a.max_sec, limit=a.limit,
        verbose=not a.quiet, dates=dates or None, recheck=a.recheck)
    return 0


if __name__ == '__main__':
    sys.exit(main())
