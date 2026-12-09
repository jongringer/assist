#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
한국경제 지면 수집 — 피클비서실 `📰 경제신문 › 한국경제` 코너용 (2026-12-09)

원천: 한국경제 지면보기(pdf.hankyung.com) / 지면 이미지 서버(plusimg.hankyung.com)

  · 면 목록   https://pdf.hankyung.com/apps/newspaper.list?section=A|B|C&date=YYYYMMDD
  · 면별 기사 https://pdf.hankyung.com/apps/newspaper.index?date=YYYYMMDD
                (기사보기 목록 — 면 이름 + 기사 제목 + orgId)
  · 기사 본문 https://pdf.hankyung.com/apps/newsinside.view?date=..&face=..&orgId=..
                → plus.hankyung.com 기사로 넘어가며 aid(기사번호)와 앞 몇 문단을 준다.
                유료 면 기사는 앞 몇 문단만 공개(미리보기)이고 나머지는 로그인·결제 구역이다.
  · 면 이미지 https://plusimg.hankyung.com/apps/image.load?date=..&ftype=A&sz=myun&face=A001
                → 464×675 미리보기 (모든 면)
                sz=myun2400 → 2300×3348 (300dpi) — 무료 공개된 1~3면만 200, 나머지는 403
  · PDF 파일  내려받기는 유료 회원(1개월 결제·1일 결제) 전용이라 받지 않는다. PDF인 척하지 않는다.

정직성 규칙
  · 여기서 확인한 것만 쓴다. 기사 제목·요약·URL·이미지 주소를 지어내지 않는다.
  · 요약은 그 기사 첫 문단의 앞 2문장이다(공개된 부분만). 본문이 유료로 막힌 면은
    summary 를 비우고 paid=true 로 두어 화면이 '지면에서 보기'로 안내하게 한다.

사용
  python3 scripts/fetch_hankyung.py                # 오늘(KST) 지면 → data.json 의 newspaperHK
  python3 scripts/fetch_hankyung.py --date 20261209
  python3 scripts/fetch_hankyung.py --dry-run      # data.json 은 건드리지 않고 결과만 출력
  python3 scripts/fetch_hankyung.py --portal       # 수집 뒤 기사 링크를 네이버 뉴스 → 다음 뉴스 → 원문 순으로 정리
                                                   # (scripts/resolve_portal_news.py · --portal-sec 로 시간 제한)

기사 링크 (2026-12-09 사용자 요청)
  "기사 이동을 네이버나 다음 광고없이 나오는 뉴스로 우선순위 해주고, 거기 없으면 해당 신문사 기사로"
  → url 은 ① 네이버 뉴스 ② 다음 뉴스 ③ 한경 원문 순.  원래 원문은 originUrl 에 남기고
    portal('naver'/'daum')을 적는다. 확인된 것만 바꾸고, 못 찾으면 한경 원문 그대로 둔다.
"""

import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

BASE = 'https://pdf.hankyung.com'
IMG = 'https://plusimg.hankyung.com/apps/image.load'
MIN_GAP = float(os.environ.get('HK_GAP', '1.15'))   # 요청 간 최소 간격(초) — 너무 좁히면 429
_last = [0.0]
UA = ('Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data.json')

WEEK = ['월요일', '화요일', '수요일', '목요일', '금요일', '토요일', '일요일']

MARKET_NAMES = {'비즈니스&마켓', '비즈&테크', '비즈&이노베이션', '비즈&마케팅',
                '비즈&파이낸스', '마켓', '글로벌마켓', '마켓데이터', '시세표', 'Invest&'}
PART_NAMES = {'A': 'A·종합', 'B': 'B·2부', 'C': 'C·3부'}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def fetch(url, timeout=30, referer=None, first_byte=False, tries=5):
    """(최종 URL, 본문 bytes). first_byte=True 면 1바이트만 읽고 끊는다(존재 확인용).
    429·5xx 는 잠시 쉬었다 다시 시도한다(지면 서버가 연속 요청을 막는다)."""
    wait = 2
    for attempt in range(tries):
        # 지면 서버가 연속 요청을 막아 두 요청 사이를 벌려 둔다
        gap = _last[0] + MIN_GAP - time.time()
        if gap > 0:
            time.sleep(gap)
        _last[0] = time.time()
        req = urllib.request.Request(url, headers={
            'User-Agent': UA,
            'Accept-Language': 'ko-KR,ko;q=0.9',
            **({'Referer': referer} if referer else {}),
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read(1) if first_byte else r.read()
                return r.geturl(), body
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                log(f'    · {e.code} — {wait}초 뒤 다시')
                time.sleep(wait)
                wait = min(12, wait * 2.4)
                continue
            raise


def get_text(url, referer=None, timeout=30, tries=5):
    final, body = fetch(url, referer=referer, timeout=timeout, tries=tries)
    return final, body.decode('utf-8', 'ignore')


def norm(s):
    s = html.unescape(s or '')
    s = re.sub(r'<br\s*/?>', ' ', s, flags=re.I)
    s = re.sub(r'<[^>]+>', '', s)
    s = s.replace('\xa0', ' ')
    return re.sub(r'\s+', ' ', s).strip()


TEASER = ('한경 프리미엄9', '프리미엄9', '구독하시면 더 많은', '유료 플랫폼',
          '회원 전용', '유료 회원에게 제공')

LEAD_CAP = re.compile(r'^(?:/\s*)?(?:독자|연합뉴스|뉴스1|게티이미지뱅크|한경DB)?\s*(?:[가-힣A-Za-z0-9&]{1,12}\s*)?제공\s*')
PHOTO_CAP = re.compile(r'^사진\s*=\s*\S+\s*(?:기자)?\s*')


def strip_caption(t):
    """앞 두 문장에 붙은 사진 설명(사진=…, …제공)을 떼어 낸다."""
    parts = re.split(r'(?<=[.!?])\s+', t)
    out = []
    for i, p in enumerate(parts):
        if i < 2:
            p = PHOTO_CAP.sub('', LEAD_CAP.sub('', p))
        if p:
            out.append(p)
    return ' '.join(out).strip()


def clean_summary(text, title=''):
    """첫 두 문장. 제목만 되풀이하거나 구독 안내 문구뿐이면 빈 문자열(공개 본문 없음)."""
    t = strip_caption(first_sentences(text))
    if len(t) < 30:
        return ''
    if any(k in t for k in TEASER):
        return ''
    ttl = norm(title)
    if ttl and (t.startswith(ttl) or ttl in t) and len(t) < len(ttl) * 1.8:
        return ''
    return t


def first_sentences(text, n=2, maxlen=185):
    """첫 n문장(최대 maxlen자). 없으면 빈 문자열."""
    t = norm(text)
    if not t:
        return ''
    parts = re.split(r'(?<=[.!?])\s+', t)
    out = ''
    for p in parts:
        out = (out + ' ' + p).strip() if out else p
        if len(re.findall(r'[.!?]', out)) >= n:
            break
    if len(out) > maxlen:
        cut = out[:maxlen]
        # 낱말 중간에서 자르지 않는다
        if ' ' in cut[maxlen - 22:]:
            cut = cut[:cut.rfind(' ')]
        out = cut.rstrip(' ,·…') + '…'
    return out


# ── 1. 면 목록 ────────────────────────────────────────────────────────────
def faces_of(date, section):
    """섹션(A/B/C)의 면 목록 — [{'face','label','no','name'}]"""
    url = f'{BASE}/apps/newspaper.list?section={section}&date={date}'
    try:
        _, page = get_text(url, referer=f'{BASE}/apps/newspaper.index')
    except urllib.error.URLError as e:
        log(f'  ! {section}면 목록 실패: {e}')
        return []
    out, seen = [], set()
    for m in re.finditer(r'href="([^"]*newspaper\.view\?[^"]*)"[^>]*>(.*?)</a>', page, re.S):
        href, label = m.group(1), norm(m.group(2))
        fm = re.search(r'face=([A-Z]\d{3}[A-Z]?)', href)
        if not fm or 'date=' not in href:
            continue
        face = fm.group(1)
        if face in seen or not re.match(r'^[A-Z]\d{3}$', face):
            continue   # A024A 같은 지역판(영남판)은 수도권 지면 구성에서 뺀다
        # 'A12 비즈&테크' / 'B1 Invest&'
        lm = re.match(r'^([A-Z]\d+)\s*(.*)$', label)
        if not lm:
            continue
        seen.add(face)
        no = int(re.sub(r'\D', '', lm.group(1)))
        out.append({'face': face, 'label': label, 'no': no, 'name': lm.group(2).strip()})
    return out


# ── 2. 면별 기사 목록 ─────────────────────────────────────────────────────
def articles_by_face(date):
    """newspaper.index(기사보기) — {face: [{'orgId','title'}]} + 면 이름 보정값"""
    url = f'{BASE}/apps/newspaper.index?date={date}'
    _, page = get_text(url)
    out, names = {}, {}
    cur = None
    for chunk in re.split(r'(?=<dl>)', page):
        h = re.search(r'<h3>\s*([A-Z]\d+)면\s*</h3>\s*<span>(.*?)</span>', chunk, re.S)
        if h:
            cur = h.group(1)
            names.setdefault(cur, norm(h.group(2)))
        for m in re.finditer(
                r'<dd[^>]*newspaper-face="([A-Z]\d{3}[A-Z]?)"[^>]*newspaper-orgid="([^"]+)"[^>]*>'
                r'.*?<p>(.*?)</p>', chunk, re.S):
            face, org, title = m.group(1), m.group(2), norm(m.group(3))
            if not title:
                continue
            out.setdefault(face, [])
            if any(a['orgId'] == org for a in out[face]):
                continue
            out[face].append({'orgId': org, 'title': title})
    return out, names


# ── 3. 기사 본문(공개된 앞부분) + 기사번호 ──────────────────────────────
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None          # 302 를 따라가지 않고 Location 만 읽는다


_opener = urllib.request.build_opener(_NoRedirect)


def _aid_of(url):
    """pdf 지면기사 → 기사번호(aid). 302 의 Location 에 들어 있다."""
    gap = _last[0] + MIN_GAP - time.time()
    if gap > 0:
        time.sleep(gap)
    _last[0] = time.time()
    try:
        r = _opener.open(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=25)
        fin = r.geturl()
        r.read(1)
    except urllib.error.HTTPError as e:      # 302 는 HTTPError 로 올라온다
        fin = e.headers.get('Location') or ''
    m = re.search(r'aid=(\d{10,20})', fin)
    return m.group(1) if m else ''


def read_article(date, face, org_id):
    """{'aid','url','raw'} — 기사번호는 지면기사 리다이렉트에서, 본문은 한경 웹 기사에서(무료).
    plus.hankyung.com 지면기사 본문은 유료라 앞 몇 문단만 주므로, 공개된 www 기사 본문을 쓴다."""
    aid = _aid_of(f'{BASE}/apps/newsinside.view?date={date}&face={face}&orgId={org_id}&gnb=no')
    if not aid:
        log('    ! 기사번호를 찾지 못함')
        return None
    url = f'https://www.hankyung.com/article/{aid}'
    try:
        _, page = get_text(url, tries=3)
    except urllib.error.URLError as e:
        log(f'    ! 본문 실패 {aid}: {e}')
        return None
    bm = re.search(r'<div class="article-body"[^>]*id="articletxt"[^>]*>(.*?)</div>\s*<div class="article-copyright"', page, re.S)
    if not bm:
        bm = re.search(r'id="articletxt"[^>]*>(.*?)</div>', page, re.S)
    body = bm.group(1) if bm else ''
    return {'aid': aid, 'url': url, 'raw': body}


# ── 4. 실시간 뉴스 (한경 전체뉴스 RSS) ─────────────────────────────────
def article_summary(url, title=''):
    """한경 웹 기사 앞 두 문장 — 공개된 본문만. 못 받으면 빈 문자열."""
    try:
        _, page = get_text(url, tries=3)
    except urllib.error.URLError:
        return ''
    bm = re.search(r'<div class="article-body"[^>]*id="articletxt"[^>]*>(.*?)</div>\s*<div class="article-copyright"', page, re.S)
    if not bm:
        bm = re.search(r'id="articletxt"[^>]*>(.*?)</div>', page, re.S)
    return clean_summary(bm.group(1) if bm else '', title)


RSS = 'https://www.hankyung.com/feed/all-news'


def get_feed(url, timeout=25, tries=3):
    """한경 RSS 피드는 브라우저 UA(Chrome…)를 403으로 막는다 — 단순 UA로만 받힌다."""
    wait = 2
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode('utf-8', 'ignore')
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                time.sleep(wait)
                wait *= 2
                continue
            raise
    return ''


def realtime(limit=10):
    """한경 전체뉴스 RSS 최신 기사 — 제목·링크·시각 + 공개 본문 앞 두 문장."""
    try:
        xml = get_feed(RSS)
    except urllib.error.URLError as e:
        log(f'  ! 실시간 뉴스 피드 실패: {e}')
        return []
    out = []
    for m in re.finditer(r'<item>(.*?)</item>', xml, re.S):
        blk = m.group(1)
        tm = re.search(r'<title><!\[CDATA\[(.*?)\]\]></title>', blk, re.S) or re.search(r'<title>(.*?)</title>', blk, re.S)
        lm = re.search(r'<link><!\[CDATA\[(.*?)\]\]></link>', blk, re.S) or re.search(r'<link>(.*?)</link>', blk, re.S)
        pm = re.search(r'<pubDate>(.*?)</pubDate>', blk, re.S)
        if not (tm and lm):
            continue
        title = norm(tm.group(1))
        link = norm(lm.group(1))
        when = ''
        if pm:
            try:
                d = dt.datetime.strptime(pm.group(1).strip()[:25].strip(), '%a, %d %b %Y %H:%M:%S')
                when = d.strftime('%H:%M')
            except ValueError:
                when = ''
        out.append({'when': when, 'paper': '한국경제', 'title': title,
                    'summary': article_summary(link, title), 'url': link})
        if len(out) >= limit:
            break
    return out


# ── 4. 면 이미지 ─────────────────────────────────────────────────────────
def face_images(date, face, check_hi=True):
    prev = f'{IMG}?date={date}&ftype=A&sz=myun&face={face}'
    hi = f'{IMG}?date={date}&ftype=A&sz=myun2400&face={face}'
    ok = False
    if check_hi:
        try:
            fetch(hi, first_byte=True)
            ok = True
        except urllib.error.HTTPError as e:
            ok = False if e.code in (403, 401, 404) else False
        except urllib.error.URLError:
            ok = False
    return prev, (hi if ok else '')


# ── 4-2. 날짜 칩용 최근 발행일 (매일경제 코너의 3일 보관과 같은 구성) ──────
def day_pages(date):
    """그날 지면 면수 합계 — 지면이 없는 날(일요일 등)은 0."""
    n = 0
    for sec in ('A', 'B', 'C'):
        n += len(faces_of(date, sec))
    return n


def day_entry(date, pages, today=False):
    """날짜 칩 하나 — 그날 1~3면(무료 원본, 없으면 미리보기) 이미지."""
    y, m, d = int(date[:4]), int(date[4:6]), int(date[6:8])
    day = dt.date(y, m, d)
    images = []
    for no in (1, 2, 3):
        prev, hi = face_images(date, 'A%03d' % no)
        images.append({'face': '%d면' % no, 'page': no,
                       'w': 2300 if hi else 464, 'h': 3348 if hi else 675,
                       'url': hi or prev, 'thumb': prev})
    return {
        'date': f'{y:04d}-{m:02d}-{d:02d}',
        'label': f'{m}월 {d}일 {WEEK[day.weekday()]}',
        'chip': f'{m:02d}.{d:02d}',
        'weekday': WEEK[day.weekday()],
        'pages': pages,
        'today': today,
        'images': images,
    }


def recent_days(base, base_pages, n=3, max_back=10):
    """오늘 + 직전 발행일 n-1개 (매일경제 코너의 3일 날짜 칩과 같은 구성)."""
    out = [day_entry(base, base_pages, True)]
    day = dt.datetime.strptime(base, '%Y%m%d').date()
    back = 1
    while len(out) < n and back <= max_back:
        key = (day - dt.timedelta(days=back)).strftime('%Y%m%d')
        back += 1
        pg = day_pages(key)
        if not pg:
            continue
        out.append(day_entry(key, pg))
    return out

# ── 5. 조립 ──────────────────────────────────────────────────────────────
def build(date, only=None):
    y, m, d = int(date[:4]), int(date[4:6]), int(date[6:8])
    day = dt.date(y, m, d)
    log(f'한국경제 {date} ({WEEK[day.weekday()]}) 수집')

    sections = []
    faces = []
    for sec in ('A', 'B', 'C'):
        lst = faces_of(date, sec)
        if not lst:
            continue
        sections.append({'id': sec, 'name': PART_NAMES[sec], 'count': len(lst)})
        for f in lst:
            f['part'] = sec
            faces.append(f)
        log(f'  {sec}: {len(lst)}면')

    if not faces:
        return None

    arts, idx_names = articles_by_face(date)
    log(f'  기사보기: {sum(len(v) for v in arts.values())}건 / {len(arts)}면')

    pages = len(faces)
    out_faces = []
    for f in faces:
        face, name = f['face'], (f['name'] or '').strip()
        is_ad = '광고' in name
        kind = 'ad' if is_ad else ('data' if name in ('시세표', '마켓데이터') else 'article')
        probe = (f['part'] == 'A' and f['no'] <= 4)      # 무료 원본(1~3면) 경계만 확인
        prev, hi = face_images(date, face, check_hi=(probe and kind != 'ad'))
        # 요약(본문)은 '텍스트 읽기'에 나오는 면 — 1~3면·증권/마켓·부동산 — 만 받는다(요청 수 절감)
        if name in MARKET_NAMES:
            group = 'market'
        elif '부동산' in name:
            group = 'land'
        elif face in ('A001', 'A002', 'A003'):
            group = 'lead'
        elif kind == 'article':
            group = 'news'
        else:
            group = 'etc'
        items = []
        if kind == 'article':
            for a in arts.get(face, []):
                want = group in ('lead', 'market', 'land') and (not only or face in only)
                got = read_article(date, face, a['orgId']) if want else None
                summ = clean_summary((got or {}).get('raw', ''), a['title'])
                items.append({
                    'id': a['orgId'],
                    'title': a['title'],
                    'summary': summ,
                    'url': (got or {}).get('url', ''),
                    'aid': (got or {}).get('aid', ''),
                    'paid': not bool(summ),
                })
        out_faces.append({
            'face': face,
            'no': f['no'],
            'part': f['part'],
            'name': name or ('특집' if face == 'A017' else ''),
            'kind': kind,
            'group': group,
            'preview': prev,
            'hi': hi,
            'viewUrl': f'{BASE}/apps/newspaper.view?date={date}&face={face}',
            'articles': items,
        })
        log(f'    {face} {name} · 기사 {len(items)}건' + (' · 원본' if hi else ''))

    lead = next((x for x in out_faces if x['face'] == 'A001'), None)
    top = (lead or {}).get('articles') or []
    return {
        'date': f'{y:04d}-{m:02d}-{d:02d}',
        'dateLabel': f'{y}년 {m}월 {d}일 {WEEK[day.weekday()]}',
        'chip': f'{m:02d}.{d:02d} {WEEK[day.weekday()]}',
        'weekday': WEEK[day.weekday()],
        'pages': pages,
        'faceNote': f'오늘 지면 {pages}면 · 1~3면 원본(300dpi)·나머지 면 미리보기',
        'collectedAt': dt.datetime.now(dt.timezone(dt.timedelta(hours=9)))
                         .replace(microsecond=0).isoformat(),
        'collectedLabel': (f'한국경제 {m}.{d} 지면 {pages}면 · '
                           f'원본 1~3면 + 미리보기 {pages - 3}면 · 기사 {sum(len(x["articles"]) for x in out_faces)}건'),
        'paper': {
            'id': 'hk',
            'name': '한국경제',
            'en': 'THE HANKYUNG',
            'paperUrl': f'{BASE}/apps/newspaper.index?date={date}',
            'paperUrlNote': '한경 지면보기 · 기사보기(1~3면 무료)',
            'lead': {
                'title': (top[0]['title'] if top else ''),
                'deck': (top[0]['summary'] if top else ''),
                'face': 'A1면 · 종합',
                'url': (top[0]['url'] if top else ''),
            },
        },
        'sections': sections,
        'faces': out_faces,
        'days': recent_days(date, pages),
        'realtime': realtime(),
    }


def latest(max_back=7, start=None):
    """오늘부터 거꾸로 훑어 지면이 있는 날을 찾는다(일요일·휴간일 대비)."""
    d = start or dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).date()
    for i in range(max_back + 1):
        day = d - dt.timedelta(days=i)
        key = day.strftime('%Y%m%d')
        if faces_of(key, 'A'):
            return key
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--date', help='YYYYMMDD (기본: 오늘, 지면이 없으면 직전 발행일)')
    ap.add_argument('--dry-run', action='store_true', help='data.json 을 쓰지 않고 요약만 출력')
    ap.add_argument('--only', help='본문(요약)을 받을 면 코드 목록 — 예: A001,A002,A023 (기본: 전부)')
    ap.add_argument('--out', default=DATA)
    ap.add_argument('--portal', action='store_true',
                    help='수집 뒤 기사 링크를 네이버 뉴스 → 다음 뉴스 → 원문 순으로 정리(scripts/resolve_portal_news.py)')
    ap.add_argument('--portal-sec', type=int, default=240,
                    help='링크 정리에 쓸 시간(초). 넘으면 남은 기사는 다음 실행으로(기본 240)')
    a = ap.parse_args()

    date = a.date or latest()
    if not date:
        log('지면을 찾지 못했습니다(최근 8일).')
        return 1

    only = {x.strip() for x in a.only.split(',')} if a.only else None
    hk = build(date, only)
    if not hk:
        log('지면 목록이 비어 있습니다.')
        return 1

    if a.dry_run:
        print(json.dumps(hk, ensure_ascii=False, indent=1)[:4000])
        return 0

    with open(a.out, encoding='utf-8') as f:
        data = json.load(f)
    old = data.get('newspaperHK') or {}
    if old.get('date') == hk['date']:              # 부분 수집(--only) 때 앞서 받은 요약을 살린다
        keep = {}
        for f in old.get('faces', []):
            for it in f.get('articles', []):
                if it.get('summary') or it.get('url'):
                    keep[(f['face'], it['id'])] = (it.get('summary', ''), it.get('url', ''), it.get('aid', ''))
        for f in hk['faces']:
            for it in f.get('articles', []):
                k = keep.get((f['face'], it['id']))
                if k:
                    if not it.get('summary') and k[0]:
                        it['summary'] = k[0]
                    it['url'] = it.get('url') or k[1]
                    it['aid'] = it.get('aid') or k[2]
                    it['paid'] = not bool(it.get('summary'))
    data['newspaperHK'] = hk                       # 다른 필드는 손대지 않는다
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write('\n')
    log(f'저장: {a.out} · newspaperHK {hk["pages"]}면 / 기사 '
        f'{sum(len(x["articles"]) for x in hk["faces"])}건')

    # ── 기사 링크 정리 — 네이버 뉴스(우선) → 다음 뉴스 → 없으면 한경 원문 ──
    #   (2026-12-09 사용자 요청: "네이버나 다음 광고없이 나오는 뉴스로 우선순위, 거기 없으면 신문사 기사로")
    if a.portal and os.path.abspath(a.out) == os.path.abspath(DATA):
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import resolve_portal_news as portal
            y, m, d = int(date[:4]), int(date[4:6]), int(date[6:8])
            prev = (dt.date(y, m, d) - dt.timedelta(days=1)).strftime('%Y%m%d')
            log('링크 정리 — 네이버 뉴스 → 다음 뉴스 → 한경 원문')
            portal.run(only='hk', max_sec=a.portal_sec, dates=[date, prev])
        except Exception as e:                       # noqa: BLE001 — 링크 정리가 실패해도 지면 수집은 살린다
            log(f'  ! 네이버·다음 뉴스 링크 정리를 건너뜁니다: {e}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
