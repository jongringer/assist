# 피클 비서실 (Pickle Office)

종철님의 AI 비서 **피클**이 챙기는 오늘을 한 화면에 모은 모바일 PWA 대시보드입니다.

- 실시간 배포: **https://jongringer.github.io/assist/**
- 스마트폰 크롬에서 위 주소를 연 뒤 **메뉴 → 앱 설치**(또는 홈 화면에 추가)를 누르면 앱처럼 열립니다.

## 화면 구성

| 탭 | 내용 |
|---|---|
| **홈** | 피클 인사 말풍선(탭하면 브리핑이 바뀜) · 3D 방 일러스트 · 상태 4종(정상/근무/알림/자동 갱신) · 시황 티커 · 2×2 카드(할 일 · 알람시계 · 일정&노트 · AI Assistant) |
| **시황** | 미국·국내 증시, 코스피200 야간선물, 코스피랩 예상가, 가상자산, 원자재, 금리·환율 |
| **캘린더** | 오늘 근무·알람, 근무 알람(다음 알람), 14일 근무표, 주요 일정 |
| **인사이트** | 주요 경제뉴스, 추적 중인 이슈, 대기 중인 건 |
| 가운데 피클 | 오늘의 브리핑 요약 시트 |

## 데이터 갱신 방법 (매일 06:00)

화면의 모든 수치는 `data.json` 하나에서 나옵니다. `index.html`은 `data.json?t=...`로 캐시를 피해 불러옵니다.

1. `my-day-preparation` 루틴에서 조사한 값을 `data.json`에 채웁니다.
2. `git commit && git push` — 페이지는 다음 접속에서 바로 새 값으로 열립니다(서비스워커가 네트워크 우선으로 받아옴).

### `data.json` 주요 키

- `bubbleLines` — 홈 말풍선 문구(탭할 때 순환)
- `market.hero`, `market.groups`, `market.homeRows`, `market.notes` — 시황
- `news` — 주요 경제뉴스 (`tag`, `title`, `summary`, `source`, `url`)
- `upcoming` — 주요 일정 (`date`가 `11/30` 형식이면 오늘/내일 자동 할 일로도 들어감)
- `insights.tracked` / `insights.waiting` — 추적 이슈, 대기 목록 (개수는 상태 뱃지에 자동 반영)
- `shifts` — 기준일·패턴·알람 시각·대근/휴가 변경(`overrides`)
- `weather`, `today`, `services`, `links`

## 기사 링크 — 네이버 뉴스 → 다음 뉴스 → 신문사 원문

`📰 경제신문`(매일경제·한국경제) 기사 링크는 **① 네이버 뉴스 ② 다음 뉴스 ③ 없으면 신문사 원문** 순으로 엽니다(2026-12-09 요청: "광고없이 나오는 뉴스로 우선순위, 거기 없으면 해당 신문사 기사로").

- `scripts/resolve_portal_news.py` 가 `data.json`의 `url`을 포털 주소로 바꾸고, 원래 원문은 `originUrl`, 어디로 바꿨는지는 `portal`(`naver`/`daum`)에 남깁니다.
- `python3 scripts/resolve_portal_news.py --only hk --max-sec 240` · `--only mk` · `--dry-run` · `--recheck`(다음으로 된 기사를 네이버에서 한 번 더)
- `python3 scripts/fetch_hankyung.py --portal` — 한국경제 지면을 받은 뒤 링크 정리까지 한 번에.
- 지어내지 않습니다: 신문사 기사번호가 같은 기사만, 그것도 네이버 기사 페이지의 `media_end_head_origin_link`가 같은 원문을 가리키는지 확인한 뒤에만 바꿉니다. 확인하지 못한 기사는 원문 그대로입니다.

## 근무표 계산

4조 3교대 규칙을 그대로 씁니다.

- 기준일 `2026-09-02` = 일근, 순서 **일근 → 야근 → 조근 → 비번** (4일 주기)
- 알람 기본값: 일근 06:00 · 조근 05:20 · 야근 15:00
- `overrides`(대근·휴가)가 있으면 그 날짜는 변경값을 우선

## 할 일 저장

- 할 일·메모는 브라우저 `localStorage`에 **노트 형식**으로 저장됩니다.
  - `pickleOffice.tasks.v1` — 구조화된 JSON(항목·완료·메모)
  - `pickleOffice.note.v1` — 사람이 읽는 마크다운 노트(`- [ ]`, `- [x]`)
- 근무표와 오늘 일정은 자동 항목으로 목록에 함께 나옵니다(체크 상태만 저장).


## 🏠 관심 아파트 (2026-12-01)

리치고 관심 단지(기본 86곳)의 **평형별 매매 최저 호가·2위 호가·실거래가**를 한 화면에 모읍니다.
좌측 삼선(≡) 서랍 메뉴의 **관심 아파트** 또는 홈의 🏠 카드로 열립니다.

- 데이터: `data/apartments.json` (평형별 `low`(최저 호가)·`second`(2위 호가)·`gapPct`(2위 대비 %)·`trade`/`trades`(실거래)·`prev`/`first`(전일·첫 조회 스냅샷))
- 관심 단지 목록: `data/apartments_ids.txt` (id|단지명|동|3개월 호가증감률)
- 갱신: `python3 scripts/update_apartments.py` — 수집·병합·`data.json`(거주 단지 `homeApt`) 갱신·push 까지. 매일 06:00 `my-day-preparation` 루틴에서 실행
- 화면: 요약 KPI(상승/하락/보합/급매 추정) → 많이 오른·내린 곳 → 🟠 급매 추정(2위보다 5% 이상 싼 단독 저가) → 단지별 표(타입·최저가·실거래가·전일 대비·첫 조회 대비)
- 실거래가 셀을 누르면 그 평형의 최근 실거래 내역(계약일·가격·층·전용면적) 팝업이 열립니다
- 거주 단지(목동신시가지6단지)는 표 맨 위에 `거주` 배지로 고정되고, `data.json` 의 `homeApt` 로 홈 브리핑 바·오늘의 브리핑 시트 맨 앞에 표시됩니다
- 단지 숨기기(✕)·복원·직접 추가는 이 기기 `localStorage`(`pickleOffice.aptHidden.v1`·`pickleOffice.aptMine.v1`)에 저장됩니다

## 파일

```
index.html        화면 뼈대
css/style.css     디자인(크림 톤·파스텔 카드)
js/app.js         데이터 렌더링·근무 계산·할 일 저장·시트/드로어
data.json         매일 06:00 갱신되는 데이터
data/apartments.json  🏠 관심 아파트(관심 단지 호가·실거래)
manifest.json     PWA 설정(피클 비서실, standalone)
sw.js             서비스워커(데이터·페이지 네트워크 우선, 이미지 캐시 우선)
img/              방 일러스트와 카드 일러스트
icons/            앱 아이콘 192/512
```
