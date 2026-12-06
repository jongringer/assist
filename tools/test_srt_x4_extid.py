#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""4분할 확장 ID 자동 탐색 로직 단위 테스트.

`srt-x4-desktop-setup.bat` 안의 PowerShell `Get-ExtensionEntries` / `Get-BestExtension` /
`Normalize-Target` 을 같은 규칙으로 파이썬에 옮겨, 실제 크롬 Preferences 모양의 샘플로
검증한다(Windows/PowerShell 없이 로직만 확인하는 용도).
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BAT = os.path.join(os.path.dirname(HERE), "files", "srt-x4-desktop-setup.bat")

EXT_ID = "pghgbfkhaeojiaafdpgbeiofkpnmghok"
EXT_NAME = "4분할 보안 멀티뷰"
EXT_NAME_NEW = "4분할 SRT 멀티뷰"
ID_RE = re.compile(r"^[a-p]{32}$")
NAME_RE = re.compile(r"4분할|멀티뷰|4split|multiview", re.I)
PATH_RE = re.compile(r"4split|multiview", re.I)
SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.\-]*://")


# ── PowerShell 쪽 로직의 파이썬 이식 ────────────────────────────────────────
def entries_from_text(raw, browser="크롬", profile="Default", source="Secure Preferences"):
    """파일 본문 → 확장 항목 목록(PS Get-ExtensionEntries 의 한 프로필 처리 부분)."""
    out = []
    settings = None
    try:
        settings = (json.loads(raw).get("extensions") or {}).get("settings")
    except Exception:
        settings = None
    if isinstance(settings, dict):
        for ext_id, s in settings.items():
            if not ID_RE.match(str(ext_id)):
                continue
            s = s if isinstance(s, dict) else {}
            manifest = s.get("manifest") or {}
            name = manifest.get("name") or ""
            out.append({
                "Browser": browser, "Profile": profile, "Id": ext_id,
                "Name": str(name), "Path": str(s.get("path") or ""),
                "State": s.get("state", -1), "Source": source,
            })
    if not out and EXT_ID in raw:
        out.append({
            "Browser": browser, "Profile": profile, "Id": EXT_ID,
            "Name": EXT_NAME, "Path": "", "State": -1, "Source": source,
        })
    return out


def best_extension(entries):
    best, best_score = None, 0
    for e in entries:
        score = 0
        matched = False
        if e["Id"] == EXT_ID:
            score += 100
            matched = True
        if e["Name"] == EXT_NAME or e["Name"] == EXT_NAME_NEW:
            score += 60
            matched = True
        elif NAME_RE.search(e["Name"]):
            score += 40
            matched = True
        if PATH_RE.search(e["Path"]):
            score += 20
            matched = True
        if not matched:
            continue
        if e["State"] == 1:
            score += 5
        if e["Profile"] == "Default":
            score += 2
        if e["Browser"] == "크롬":
            score += 1
        if score > best_score:
            best, best_score = e, score
    return best


def normalize_target(value):
    if value is None:
        return ""
    u = value.strip().strip('"').strip("'")
    if u == "":
        return ""
    if SCHEME_RE.match(u):
        return u
    return "https://" + u


# ── 테스트 ──────────────────────────────────────────────────────────────────
def sample_pref(ext_id, name, path="", state=1):
    return json.dumps({
        "browser": {"last_clear_browsing_data_time": "13300000000000000"},
        "extensions": {
            "settings": {
                ext_id: {
                    "manifest": {"name": name, "version": "1.2.0"},
                    "path": path, "state": state, "location": 4,
                    "from_webstore": False,
                },
                "cjpalhdlnbpafiamejdnhcphjbkeiagm": {
                    "manifest": {"name": "uBlock Origin"}, "path": "x", "state": 1,
                },
            }
        },
    }, ensure_ascii=False)


def run():
    ok = 0
    fail = []

    def check(label, cond, got=None):
        nonlocal ok
        if cond:
            ok += 1
            print("  PASS  " + label)
        else:
            fail.append(label)
            print("  FAIL  " + label + ("" if got is None else "  got=" + repr(got)))

    print("[1] 이름으로 찾기 — 실제 설치본 모양")
    e = entries_from_text(sample_pref(EXT_ID, EXT_NAME, "C:\\ext\\4split-multiview"), profile="Profile 1")
    b = best_extension(e)
    check("ID 추출", b and b["Id"] == EXT_ID, b)
    check("이름 일치", b and b["Name"] == EXT_NAME)
    check("주소 조립", b and ("chrome-extension://" + b["Id"] + "/viewer.html")
          == "chrome-extension://" + EXT_ID + "/viewer.html")

    print("[1b] 새 이름(4분할 SRT 멀티뷰)으로 설치된 뒤에도 찾기")
    e = entries_from_text(sample_pref(EXT_ID, EXT_NAME_NEW, "C:\\ext\\4split-multiview"), profile="Default")
    b = best_extension(e)
    check("새 이름 일치", b and b["Name"] == EXT_NAME_NEW, b)
    e = entries_from_text(sample_pref("abcdefghijklmnopabcdefghijklmnop", EXT_NAME_NEW), profile="Profile 2")
    b = best_extension(e)
    check("새 이름(고정 ID 없음)도 선택", b and b["Id"] == "abcdefghijklmnopabcdefghijklmnop", b)

    print("[2] 이름은 지역화 자리표시자, 경로에 단서")
    e = entries_from_text(sample_pref("abcdefghijklmnopabcdefghijklmnop", "__MSG_appName__",
                                      "C:\\Users\\me\\4split-multiview"))
    b = best_extension(e)
    check("경로 점수로 선택", b and b["Id"] == "abcdefghijklmnopabcdefghijklmnop", b)

    print("[3] 이름·경로 단서 없이 고정 ID 만 있는 경우")
    raw = json.dumps({"extensions": {"settings": {
        EXT_ID: {"manifest": {"name": "Something"}, "state": 1}}}})
    b = best_extension(entries_from_text(raw))
    check("고정 ID 우선", b and b["Id"] == EXT_ID, b)

    print("[4] 4분할 확장이 없을 때 — 탐색 실패")
    raw = json.dumps({"extensions": {"settings": {
        "cjpalhdlnbpafiamejdnhcphjbkeiagm": {"manifest": {"name": "uBlock Origin"}, "state": 1}}}})
    b = best_extension(entries_from_text(raw))
    check("없음 → None", b is None, b)

    print("[5] Preferences JSON 이 깨져도 본문에 ID 가 있으면 인정")
    raw = '{"extensions": {"settings": {' + EXT_ID + ': {broken...'
    b = best_extension(entries_from_text(raw))
    check("본문 검색 폴백", b and b["Id"] == EXT_ID, b)

    print("[6] 확장 ID 형식 필터 (a~p 32자리)")
    raw = json.dumps({"extensions": {"settings": {
        "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz": {"manifest": {"name": EXT_NAME}, "state": 1},
        "qrstuvwxyz1234567890abcdefghijkl": {"manifest": {"name": EXT_NAME}, "state": 1}}}})
    b = best_extension(entries_from_text(raw))
    check("잘못된 ID 무시", b is None, b)

    print("[7] 사용 안 함(state 0) 확장보다 사용 중 확장을 고른다")
    raw = json.dumps({"extensions": {"settings": {
        "abcdefghijklmnopabcdefghijklmnop": {"manifest": {"name": "4분할 보안 멀티뷰"}, "state": 0, "path": "a"},
        "bcdefghijklmnopabcdefghijklmnopa": {"manifest": {"name": "4분할 보안 멀티뷰"}, "state": 1, "path": "b"}}}})
    b = best_extension(entries_from_text(raw))
    check("state=1 선택", b and b["Id"] == "bcdefghijklmnopabcdefghijklmnopa", b)

    print("[8] 주소 정규화")
    check("빈 값", normalize_target("") == "")
    check("확장 주소 그대로", normalize_target(" chrome-extension://" + EXT_ID + "/viewer.html ")
          == "chrome-extension://" + EXT_ID + "/viewer.html")
    check("따옴표 제거", normalize_target('"https://a.b/c"') == "https://a.b/c")
    check("스킴 없으면 https", normalize_target("4split.local/viewer") == "https://4split.local/viewer")
    check("http 유지", normalize_target("http://10.0.0.5:8080/x") == "http://10.0.0.5:8080/x")
    check("file 유지", normalize_target("file:///C:/x.html") == "file:///C:/x.html")

    print("[9] 생성된 .bat 안의 PowerShell 규칙과 이식본이 같은 규칙인지")
    bat = open(BAT, encoding="utf-8").read()
    for snippet in [
        "if ($id -notmatch '^[a-p]{32}$') { continue }",
        "if ($e.Id -eq $KnownId) { $score += 100; $matched = $true }",
        "elseif ($e.Name -eq $ExtNameNew) { $score += 60; $matched = $true }",
        "elseif ($e.Name -match '4분할|멀티뷰|4split|multiview') { $score += 40; $matched = $true }",
        "if ($e.Path -match '4split|multiview') { $score += 20; $matched = $true }",
        "if (-not $matched) { continue }",
        "if ($e.State -eq 1) { $score += 5 }",
        "if (($list.Count -eq $countBefore) -and ($raw -match [regex]::Escape($KnownId))) {",
        "if ($u -match '^[a-zA-Z][a-zA-Z0-9+.\\-]*://') { return $u }",
        "return 'https://' + $u",
        "$KnownId = '" + EXT_ID + "'",
    ]:
        check("bat 포함: " + snippet[:48], snippet in bat)

    print()
    print("통과 %d / 실패 %d" % (ok, len(fail)))
    if fail:
        for f in fail:
            print("  - " + f)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(run())
