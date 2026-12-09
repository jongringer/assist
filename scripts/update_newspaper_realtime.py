#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
경제신문 실시간 뉴스 즉시 갱신 — 피클비서실 `📰 경제신문` 코너 (2026-12-09)

  · 한국경제  data.json → newspaperHK.realtime (10건)
      https://www.hankyung.com/feed/all-news  (전체뉴스 RSS)
      요약 = 공개 기사 본문 앞 2문장 (fetch_hankyung.py 의 clean_summary 규칙 그대로)
  · 매일경제  data.json → newspaper.realtime (10건)
      경제·기업/경영·증권·부동산 RSS 4개를 합쳐 중복을 빼고 pubDate 최신순 10건
      요약 = 공개 기사 본문 앞 2문장

  · data.json 에서 건드리는 키는 오직 여섯 개다:
      newspaperHK.realtime · newspaperHK.collectedAt · newspaperHK.collectedLabel
      newspaper.realtime   · newspaper.collectedAt   · newspaper.collectedLabel
    (지면·시황·뉴스 등 다른 키는 절대 건드리지 않는다)
  · 지어낸 기사·요약·URL 을 쓰지 않는다. 확인한 것만 넣는다.

사용
  python3 scripts/update_newspaper_realtime.py             # 지금(KST) 기준으로 갱신
  python3 scripts/update_newspaper_realtime.py --dry-run   # data.json 은 그대로, 결과만 출력
  python3 scripts/update_newspaper_realtime.py --out 파일  # 다른 data.json 에 쓰기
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
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data.json')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_hankyung as fh  # noqa: E402  (요약 다듬기·정규화 규칙 재사용)

KST = dt.timezone(dt.timedelta(hours=9))
UA = fh.UA

HK_RSS = 'https://www.hankyung.com/feed/all-news'
HK_GNEWS_RSS = 'https://news.google.com/rss/search?q=site:hankyung.com+when:1d&hl=ko&gl=KR&ceid=KR:ko'
# 매일경제 RSS — 경제 · 기업/경영 · 증권 · 부동산
MK_FEEDS = [
    ('30100041', '경제'),
    ('50100032', '기업'),
    ('50200011', '증권'),
    ('50300009', '부동산'),
]
LIMIT = 10


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def http_get(url, timeout=20, tries=3):
    """브라우저 UA 로 받는다(매일경제 RSS 는 단순 UA 를 403 으로 막는다)."""
    wait = 1.5
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={
            'User-Agent': UA,
            'Accept-Language': 'ko-KR,ko;q=0.9',
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode('utf-8', 'ignore')
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                time.sleep(wait)
                wait *= 2
                continue
            log(f'    ! {url} → HTTP {e.code}')
            return ''
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < tries - 1:
                time.sleep(wait)
                wait *= 2
                continue
            log(f'    ! {url} → {e}')
            return ''
    return ''


def item(when, paper, title, summary, url):
    return {'when': when, 'paper': paper, 'title': title, 'summary': summary, 'url': url}


# ── 한국경제 ────────────────────────────────────────────────────────────
def hk_summary(url, title):
    """한경 웹 기사 공개 본문 앞 두 문장 (fetch_hankyung.article_summary 와 같은 규칙)."""
    page = http_get(url)
    if not page:
        return ''
    bm = re.search(r'<div class="article-body"[^>]*id="articletxt"[^>]*>(.*?)</div>\s*<div class="article-copyright"', page, re.S)
    if not bm:
        bm = re.search(r'id="articletxt"[^>]*>(.*?)</div>', page, re.S)
    return fh.clean_summary(bm.group(1) if bm else '', title)


def hk_gnews_fallback(limit=LIMIT):
    """GitHub Actions 등 클라우드 IP 에서 hankyung.com RSS 가 403 막힐 때 Google News RSS 로 대체."""
    import email.utils
    xml = http_get(HK_GNEWS_RSS)
    if not xml:
        return []
    parsed = []
    for m in re.finditer(r'<item>(.*?)</item>', xml, re.S):
        blk = m.group(1)
        tm = re.search(r'<title><!\[CDATA\[(.*?)\]\]></title>', blk, re.S) or re.search(r'<title>(.*?)</title>', blk, re.S)
        lm = re.search(r'<link><!\[CDATA\[(.*?)\]\]></link>', blk, re.S) or re.search(r'<link>(.*?)</link>', blk, re.S)
        pm = re.search(r'<pubDate>(.*?)</pubDate>', blk, re.S)
        if not (tm and lm and pm):
            continue
        title = re.sub(r'\s*-\s*한국경제\s*$', '', fh.norm(tm.group(1))).strip()
        link = fh.norm(lm.group(1))
        if not title or not link.startswith('http'):
            continue
        try:
            d = email.utils.parsedate_to_datetime(pm.group(1).strip()).astimezone(KST)
        except Exception:
            continue
        parsed.append((d, d.strftime('%H:%M'), title, link))
    parsed.sort(key=lambda x: x[0], reverse=True)
    seen = set()
    out = []
    for _, w, t, u in parsed:
        if t in seen:
            continue
        seen.add(t)
        out.append(item(w, '한국경제', t, '', u))
        if len(out) >= limit:
            break
    log(f'  한국경제 Google News fallback {len(out)}건')
    return out


def hk_realtime(limit=LIMIT):
    try:
        xml = fh.get_feed(HK_RSS)
    except Exception as e:
        log(f'  ! 한국경제 직접 RSS 실패({e}) → Google News fallback 시도')
        return hk_gnews_fallback(limit)
    rows = []
    for m in re.finditer(r'<item>(.*?)</item>', xml, re.S):
        blk = m.group(1)
        tm = re.search(r'<title><!\[CDATA\[(.*?)\]\]></title>', blk, re.S) or re.search(r'<title>(.*?)</title>', blk, re.S)
        lm = re.search(r'<link><!\[CDATA\[(.*?)\]\]></link>', blk, re.S) or re.search(r'<link>(.*?)</link>', blk, re.S)
        pm = re.search(r'<pubDate>(.*?)</pubDate>', blk, re.S)
        if not (tm and lm):
            continue
        title, link = fh.norm(tm.group(1)), fh.norm(lm.group(1))
        if not title or not link.startswith('http'):
            continue
        when = ''
        if pm:
            try:
                d = dt.datetime.strptime(pm.group(1).strip()[:25].strip(), '%a, %d %b %Y %H:%M:%S')
                when = d.strftime('%H:%M')
            except ValueError:
                when = ''
        rows.append((when, title, link))
        if len(rows) >= limit:
            break
    if not rows:
        return hk_gnews_fallback(limit)
    rows = list(dict.fromkeys(rows))[:limit]
    with ThreadPoolExecutor(max_workers=4) as ex:
        summaries = list(ex.map(lambda r: hk_summary(r[2], r[1]), rows))
    return [item(w, '한국경제', t, s, u) for (w, t, u), s in zip(rows, summaries)]


# ── 매일경제 ────────────────────────────────────────────────────────────
def mk_feed_rows(feed_id):
    xml = http_get(f'https://www.mk.co.kr/rss/{feed_id}/')
    out = []
    for m in re.finditer(r'<item>(.*?)</item>', xml, re.S):
        blk = m.group(1)
        tm = re.search(r'<title><!\[CDATA\[(.*?)\]\]></title>', blk, re.S) or re.search(r'<title>(.*?)</title>', blk, re.S)
        lm = re.search(r'<link><!\[CDATA\[(.*?)\]\]></link>', blk, re.S) or re.search(r'<link>(.*?)</link>', blk, re.S)
        pm = re.search(r'<pubDate>(.*?)</pubDate>', blk, re.S)
        if not (tm and lm and pm):
            continue
        title, link = fh.norm(tm.group(1)), fh.norm(lm.group(1))
        try:
            d = dt.datetime.strptime(pm.group(1).strip()[:25].strip(), '%a, %d %b %Y %H:%M:%S')
        except ValueError:
            continue
        if not title or not link.startswith('http'):
            continue
        out.append({'t': d, 'title': title, 'url': link})
    return out


def mk_summary(url):
    """매일경제 기사 공개 본문(<p refId=…>) 앞 두 문장. 못 받으면 빈 문자열."""
    page = http_get(url)
    if not page:
        return ''
    ps = re.findall(r'<p refId="\d+">(.*?)</p>', page, re.S)
    text = ' '.join(html.unescape(re.sub(r'<[^>]+>', ' ', p)) for p in ps)
    return fh.first_sentences(text, n=2, maxlen=185)


def mk_realtime(limit=LIMIT):
    merged = {}
    for feed_id, name in MK_FEEDS:
        rows = mk_feed_rows(feed_id)
        log(f'  매일경제 RSS {name}({feed_id}) {len(rows)}건')
        for r in rows:
            merged.setdefault(r['url'], r)
    rows = sorted(merged.values(), key=lambda r: r['t'], reverse=True)[:limit]
    with ThreadPoolExecutor(max_workers=4) as ex:
        summaries = list(ex.map(lambda r: mk_summary(r['url']), rows))
    return [item(r['t'].strftime('%H:%M'), '매일경제', r['title'], s, r['url'])
            for r, s in zip(rows, summaries)]


# ── 저장 ────────────────────────────────────────────────────────────────
def label(old, paper, date_label, realtime, now):
    """'매일경제 12.9 지면 36면 · 실시간 뉴스 10건 · 15:12 기준' — 지면 정보는 기존 값에서 살린다."""
    pages = old.get('pages')
    day = f'{date_label} 지면 {pages}면 · ' if (date_label and pages) else ''
    return f'{paper} {day}실시간 뉴스 {len(realtime)}건 · {now.strftime("%H:%M")} 기준'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=DATA)
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()

    started = time.time()
    now = dt.datetime.now(KST).replace(microsecond=0)

    with ThreadPoolExecutor(max_workers=2) as ex:
        hk_f = ex.submit(hk_realtime)
        mk_f = ex.submit(mk_realtime)
        try:
            hk = hk_f.result()
        except Exception as e:            # 한 쪽이 죽어도 다른 쪽은 살린다
            log(f'  ! 한국경제 실시간 실패: {e}')
            hk = []
        try:
            mk = mk_f.result()
        except Exception as e:
            log(f'  ! 매일경제 실시간 실패: {e}')
            mk = []

    log(f'한국경제 {len(hk)}건 · 매일경제 {len(mk)}건 · {time.time() - started:.1f}초')

    if a.dry_run:
        for name, rows in (('한국경제', hk), ('매일경제', mk)):
            print(f'\n[{name}] {len(rows)}건')
            for x in rows:
                print(f"  {x['when']} {x['title']}\n      {x['summary'][:90]}\n      {x['url']}")
        return 0 if (hk or mk) else 1
    if not hk and not mk:
        log('양쪽 모두 실패 — data.json 을 쓰지 않는다')
        return 1

    with open(a.out, encoding='utf-8') as f:
        data = json.load(f)

    if hk:
        old = data.get('newspaperHK') or {}
        old['realtime'] = hk
        old['collectedAt'] = now.isoformat()
        old['collectedLabel'] = label(old, '한국경제', old.get('dateLabel', ''), hk, now)
        data['newspaperHK'] = old
    if mk:
        old = data.get('newspaper') or {}
        old['realtime'] = mk
        old['collectedAt'] = now.isoformat()
        old['collectedLabel'] = label(old, '매일경제', old.get('dateLabel', ''), mk, now)
        data['newspaper'] = old

    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write('\n')
    log(f'저장: {a.out} · {now.strftime("%Y-%m-%d %H:%M")} KST · {time.time() - started:.1f}초')
    return 0


if __name__ == '__main__':
    sys.exit(main())
