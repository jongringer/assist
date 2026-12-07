#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SRT×4 설치/실행 파일의 '확장 이름 자동 변경' 검증.

이 환경에는 PowerShell 실행 파일이 없으므로
 (1) 생성된 srt-x4-desktop-setup.bat 의 구조(인코딩·CRLF·마커)와
 (2) 그 안 PowerShell / 런처 SRT-4split.ps1 의 문법(tree-sitter-powershell, 오류 0)과
 (3) Rename-ExtensionFolder 규칙을 그대로 옮긴 파이썬 이식본으로 실제 폴더 치환을 검증한다.
"""
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile

import tree_sitter_powershell as tsp
from tree_sitter import Language, Parser

HERE = os.path.dirname(os.path.abspath(__file__))
ASSIST = os.path.dirname(HERE)
BAT = os.path.join(ASSIST, "files", "srt-x4-desktop-setup.bat")
LAUNCHER = os.path.join(HERE, "build", "SRT-4split.ps1")
MARKER = "#<SRT4-PS>"

OLD = "4분할 보안 멀티뷰"
NEW = "4분할 SRT 멀티뷰"
PACKED_RE = re.compile(r"\\Extensions\\[a-p]{32}(\\[^\\]+)?$")
TEXT_FILES = ["manifest.json", "viewer.html", "popup.html", "viewer.js",
              "background.js", "viewer.css", "placement.js", "README.md"]

ok = 0
fail = []


def check(label, cond, got=None):
    global ok
    if cond:
        ok += 1
        print("  PASS  " + label)
    else:
        fail.append(label)
        print("  FAIL  " + label + ("" if got is None else "  got=" + repr(got)[:300]))


# ── PowerShell Rename-ExtensionFolder 의 파이썬 이식 ─────────────────────────
def is_packed(folder):
    # PowerShell 쪽은 Windows 경로만 받지만, 이식본은 두 구분자를 모두 받아 준다
    return bool(PACKED_RE.search(folder.replace("/", "\\").rstrip("\\")))


def rename_folder(folder):
    if not folder or not os.path.isdir(folder):
        return 0
    if is_packed(folder):
        return 0
    if not os.path.exists(os.path.join(folder, "manifest.json")):
        return 0
    targets = []
    for rel in TEXT_FILES:
        p = os.path.join(folder, rel)
        if os.path.isfile(p):
            targets.append(p)
    loc = os.path.join(folder, "_locales")
    if os.path.isdir(loc):
        for root, _dirs, files in os.walk(loc):
            for fn in files:
                if fn == "messages.json":
                    targets.append(os.path.join(root, fn))
    changed = 0
    for p in targets:
        try:
            with open(p, encoding="utf-8", newline="") as f:
                text = f.read()
        except Exception:
            continue
        if OLD not in text:
            continue
        tmp = p + ".srt4new"
        with open(tmp, "w", encoding="utf-8", newline="") as f:
            f.write(text.replace(OLD, NEW))
        os.replace(tmp, p)
        changed += 1
    return changed


# ── 테스트 ──────────────────────────────────────────────────────────────────
def make_ext(folder, locales=True):
    os.makedirs(folder, exist_ok=True)
    os.makedirs(os.path.join(folder, "icons"), exist_ok=True)
    with open(os.path.join(folder, "manifest.json"), "w", encoding="utf-8", newline="") as f:
        f.write('{\n  "name": "%s",\n  "action": {"default_title": "%s 열기"}\n}\n' % (OLD, OLD))
    with open(os.path.join(folder, "viewer.html"), "w", encoding="utf-8", newline="") as f:
        f.write('<title>%s</title>\r\n<span class="brand-title">%s</span>\r\n' % (OLD, OLD))
    with open(os.path.join(folder, "viewer.css"), "w", encoding="utf-8", newline="") as f:
        f.write("/* %s — 관제 톤 */\n" % OLD)
    with open(os.path.join(folder, "popup.html"), "w", encoding="utf-8", newline="") as f:
        f.write("<h1>%s</h1>\n" % OLD)
    with open(os.path.join(folder, "rules.json"), "w", encoding="utf-8", newline="") as f:
        f.write('[]\n')
    with open(os.path.join(folder, "icons", "icon16.png"), "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n\x00\x00")
    if locales:
        loc = os.path.join(folder, "_locales", "ko")
        os.makedirs(loc, exist_ok=True)
        with open(os.path.join(loc, "messages.json"), "w", encoding="utf-8", newline="") as f:
            f.write('{\n  "appName": {"message": "%s"}\n}\n' % OLD)
        loc2 = os.path.join(folder, "_locales", "en")
        os.makedirs(loc2, exist_ok=True)
        with open(os.path.join(loc2, "messages.json"), "w", encoding="utf-8", newline="") as f:
            f.write('{\n  "appName": {"message": "4-split multiview"}\n}\n')


def md5(path):
    return hashlib.md5(open(path, "rb").read()).hexdigest()


def run():
    print("[1] 확장 폴더 치환 — 파일 종류별")
    tmp = tempfile.mkdtemp(prefix="srt4-rename-")
    try:
        ext = os.path.join(tmp, "4split-multiview")
        make_ext(ext)
        before_rules = md5(os.path.join(ext, "rules.json"))
        before_icon = md5(os.path.join(ext, "icons", "icon16.png"))
        n = rename_folder(ext)
        check("바꾼 파일 5개 (manifest·viewer.html·css·popup·_locales/ko)", n == 5, n)
        man = json.load(open(os.path.join(ext, "manifest.json"), encoding="utf-8"))
        check("manifest.json 이름", man["name"] == NEW, man["name"])
        check("manifest.json action 제목", man["action"]["default_title"] == NEW + " 열기", man["action"]["default_title"])
        html = open(os.path.join(ext, "viewer.html"), encoding="utf-8").read()
        check("viewer.html 제목·브랜드", html.count(NEW) == 2 and OLD not in html)
        check("popup.html 이름", NEW in open(os.path.join(ext, "popup.html"), encoding="utf-8").read())
        check("_locales/ko messages.json", NEW in open(os.path.join(ext, "_locales", "ko", "messages.json"), encoding="utf-8").read())
        check("_locales/en 은 그대로", "4-split multiview" in open(os.path.join(ext, "_locales", "en", "messages.json"), encoding="utf-8").read())
        check("rules.json 손대지 않음", md5(os.path.join(ext, "rules.json")) == before_rules)
        check("아이콘 손대지 않음", md5(os.path.join(ext, "icons", "icon16.png")) == before_icon)

        print("[2] 인코딩 — UTF-8 BOM 없음, CRLF 보존")
        raw = open(os.path.join(ext, "viewer.html"), "rb").read()
        check("BOM 없음", not raw.startswith(b"\xef\xbb\xbf"), raw[:6])
        check("CRLF 보존", b"\r\n" in raw and not re.search(rb"(?<!\r)\n", raw))
        raw2 = open(os.path.join(ext, "manifest.json"), "rb").read()
        check("manifest 도 BOM 없음", not raw2.startswith(b"\xef\xbb\xbf"))
        check("한글 정상 UTF-8", NEW.encode("utf-8") in raw2)

        print("[3] 다시 실행해도 안전(멱등)")
        check("두 번째 호출은 바꿀 파일 0", rename_folder(ext) == 0)

        print("[4] 웹스토어 설치본(...\\Extensions\\<id>\\<version>)은 건드리지 않는다")
        packed = os.path.join(tmp, "User Data", "Default", "Extensions",
                              "pghgbfkhaeojiaafdpgbeiofkpnmghok", "1.2.0")
        make_ext(packed, locales=False)
        before = md5(os.path.join(packed, "manifest.json"))
        check("치환 0", rename_folder(packed) == 0)
        check("파일 그대로", md5(os.path.join(packed, "manifest.json")) == before)
        check("경로 판정", is_packed(packed) and not is_packed(ext) and not is_packed("C:\\4split"))

        print("[5] manifest.json 이 없는 폴더·없는 경로")
        empty = os.path.join(tmp, "empty")
        os.makedirs(empty)
        check("manifest 없음 → 0", rename_folder(empty) == 0)
        check("없는 경로 → 0", rename_folder(os.path.join(tmp, "nope")) == 0)
        check("빈 경로 → 0", rename_folder("") == 0)

        print("[6] 폴더 이름에 4split 이 들어가도 파일 내용 기준으로만 바뀐다")
        other = os.path.join(tmp, "4split-old")
        os.makedirs(other)
        with open(os.path.join(other, "manifest.json"), "w", encoding="utf-8") as f:
            f.write('{"name": "다른 확장"}\n')
        check("예전 이름 없는 확장 → 0", rename_folder(other) == 0)
        check("내용 그대로", "다른 확장" in open(os.path.join(other, "manifest.json"), encoding="utf-8").read())
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print("[7] 생성된 .bat 구조")
    raw = open(BAT, "rb").read()
    check("BOM 없음", not raw.startswith(b"\xef\xbb\xbf"))
    check("CRLF 만 사용", raw.count(b"\r\n") > 100 and not re.search(rb"(?<!\r)\n", raw))
    text = raw.decode("utf-8")
    check("PS 마커 1개", text.count(MARKER) == 1, text.count(MARKER))
    check("탭 문자 없음", "\t" not in text)
    check("설치 파트가 @echo off 로 시작", text.split("\r\n", 1)[0].strip().lower() == "@echo off")
    check("chcp 65001", "chcp 65001" in text)
    bat_ps = text.split(MARKER, 1)[1]
    check("성공 문구(④ 이름 변경 줄)", "Step '④' '이름 변경'" in bat_ps)
    check("ConvertFrom-Json 없음", "ConvertFrom-Json" not in bat_ps)

    print("[8] PowerShell 문법 (tree-sitter-powershell)")
    parser = Parser(Language(tsp.language()))

    def errors(label, src):
        tree = parser.parse(src.encode("utf-8"))
        found = []

        def walk(node):
            if node.type == "ERROR" or node.is_missing:
                found.append((node.type, node.start_point))
            for c in node.children:
                walk(c)

        walk(tree.root_node)
        check(label + " 오류 0", not found, found[:3])

    errors("설치 PowerShell", bat_ps)
    launcher_src = open(LAUNCHER, encoding="utf-8-sig").read()
    errors("런처 SRT-4split.ps1", launcher_src)

    print("[9] 설치·런처가 같은 치환 규칙을 쓰는지")
    for snippet in [
        "function Test-PackedExtensionFolder([string]$Folder)",
        "function Rename-ExtensionFolder([string]$Folder)",
        "$ExtNameOld = '4분할 보안 멀티뷰'",
        "$ExtNameNew = '4분할 SRT 멀티뷰'",
        "if ($text.IndexOf($ExtNameOld) -lt 0) { continue }",
        "[System.IO.File]::WriteAllText($tmp, $text.Replace($ExtNameOld, $ExtNameNew), $enc)",
        "$enc = New-Object System.Text.UTF8Encoding($false)",
        "if ($f -match '\\\\Extensions\\\\[a-p]{32}(\\\\[^\\\\]+)?$') { return $true }",
        "'_locales'",
    ]:
        check("bat 포함: " + snippet[:52], snippet in bat_ps)

    check("런처에 치환 블록", "function Rename-ExtensionFolder([string]$Folder)" in launcher_src)

    print("[11] .bat 에 박은 base64 가 build 산출물과 같은지")
    import base64 as _b64

    def embedded(name):
        m = re.search(r"\$" + name + r" = @'\r\n(.*?)\r\n'@", text, re.S)
        if not m:
            return b""
        return _b64.b64decode("".join(m.group(1).split()))

    got_ps1 = embedded("Ps1B64")
    got_cmd = embedded("CmdB64")
    got_ico = embedded("IcoB64")
    check("런처 PS1 base64 == build/SRT-4split.ps1",
          got_ps1 == open(LAUNCHER, "rb").read(), (len(got_ps1),))
    check("런처 CMD base64 == build/SRT-4split.cmd",
          got_cmd == open(os.path.join(HERE, "build", "SRT-4split.cmd"), "rb").read(), (len(got_cmd),))
    check("아이콘 base64 == files/srt-x4.ico",
          got_ico == open(os.path.join(ASSIST, "files", "srt-x4.ico"), "rb").read(), (len(got_ico),))
    check("아이콘은 ICO 헤더", got_ico[:4] == b"\x00\x00\x01\x00", got_ico[:6])
    check("런처 PS1 은 UTF-8 BOM 으로 저장", got_ps1.startswith(b"\xef\xbb\xbf"))
    check("런처가 저장된 확장 경로를 먼저 본다", "srt-x4-extpath.txt" in launcher_src)
    check("런처가 실행 때 1회 점검", "Repair-ExtensionName" in launcher_src and "try { Repair-ExtensionName }" in launcher_src)
    check("설치 때 경로 캐시 저장", "srt-x4-extpath.txt" in bat_ps and "WriteAllText($ExtPathFile" in bat_ps)

    print("[10] 설치 PowerShell 이 Preferences 의 path 로 확장 폴더를 찾는지")
    check("Path 수집", "if (-not (Test-Path -LiteralPath $e.Path)) { continue }" in bat_ps)
    check("중복 폴더 제거", "$seen.ContainsKey($k)" in bat_ps)
    check("패키지 설치본 제외", "if (Test-PackedExtensionFolder $e.Path) { continue }" in bat_ps)
    check("정규식 블록 파서", "function Get-JsonBlockText([string]$Text, [int]$OpenIndex)" in bat_ps)
    check("사용자 폴더 스캔 폴백", "function Find-ExtensionFolder([int]$Depth = 3)" in bat_ps)
    check("폴더 경로 입력 프롬프트", "Read-Host '  폴더 경로 (Enter = 건너뛰기)'" in bat_ps)
    check("manifest key 로 ID 계산", "function Get-ExtIdFromManifest([string]$ManifestPath)" in bat_ps)

    print()
    print("통과 %d / 실패 %d" % (ok, len(fail)))
    if fail:
        for f in fail:
            print("  - " + f)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(run())
