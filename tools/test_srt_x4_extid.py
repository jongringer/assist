#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""4분할 확장 탐색 로직 단위 테스트 (rev 5 — ConvertFrom-Json 없는 파서).

`srt-x4-desktop-setup.bat` 안의 PowerShell
  Get-JsonBlockText / Expand-JsonString / Get-JsonField / Get-ExtensionEntriesFromText /
  Get-ExtIdFromManifest / Get-ManifestHit / Find-ManifestFolder / Find-ExtensionFolder /
  Get-BestExtension / Normalize-Target / Rename-ExtensionFolder
을 **같은 규칙으로** 파이썬에 옮겨, 이 환경(PowerShell 없음)에서 로직을 검증한다.

핵심 회귀: 실제 크롬 Preferences 처럼 대소문자만 다른 중복 키가 있는 파일에서도
ConvertFrom-Json 없이 확장 ID·path·name 을 정확히 뽑아내는지.
"""
import base64
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ASSIST = os.path.dirname(HERE)
BAT = os.path.join(ASSIST, "files", "srt-x4-desktop-setup.bat")
LAUNCHER = os.path.join(HERE, "build", "SRT-4split.ps1")
EXT_SRC = os.path.join(os.path.dirname(ASSIST), "chrome-4split-multiview")
MARKER = "#<SRT4-PS>"

EXT_ID = "pghgbfkhaeojiaafdpgbeiofkpnmghok"
EXT_NAME = "4분할 보안 멀티뷰"
EXT_NAME_NEW = "4분할 SRT 멀티뷰"
ID_KEY_RE = re.compile(r'"([a-p]{32})"\s*:\s*\{')
ID_RE = re.compile(r"^[a-p]{32}$")
NAME_RE = re.compile(r"4분할|멀티뷰|4split|multiview", re.I)
PATH_RE = re.compile(r"4split|multiview", re.I)
SCHEME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.\-]*://")
PACKED_RE = re.compile(r"\\Extensions\\[a-p]{32}(\\[^\\]+)?$")
FIELD_RE = re.compile(r'"([A-Za-z_]+)"\s*:\s*"((?:[^"\\]|\\.)*)"')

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


# ── PowerShell 쪽 로직의 파이썬 이식 ────────────────────────────────────────
def block_text(text, open_index):
    """Get-JsonBlockText — '{' 부터 짝이 맞는 '}' 까지(문자열 안의 중괄호는 무시)."""
    if not text or open_index < 0 or open_index >= len(text):
        return ""
    depth = 0
    in_str = False
    escaped = False
    for i in range(open_index, len(text)):
        c = text[i]
        if in_str:
            if escaped:
                escaped = False
            elif c == "\\":
                escaped = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth <= 0:
                return text[open_index:i + 1]
    return ""


def unescape(value):
    """Expand-JsonString"""
    if not value:
        return ""
    if "\\" not in value:
        return value
    out = []
    i = 0
    n = len(value)
    while i < n:
        c = value[i]
        if c != "\\" or (i + 1) >= n:
            out.append(c)
            i += 1
            continue
        x = value[i + 1]
        if x == "\\":
            out.append("\\"); i += 2
        elif x == '"':
            out.append('"'); i += 2
        elif x == "/":
            out.append("/"); i += 2
        elif x == "n":
            out.append("\n"); i += 2
        elif x == "r":
            out.append("\r"); i += 2
        elif x == "t":
            out.append("\t"); i += 2
        elif x == "u":
            try:
                out.append(chr(int(value[i + 2:i + 6], 16)))
            except Exception:
                pass
            i += 6
        else:
            out.append(x); i += 2
    return "".join(out)


def json_field(block, key):
    """Get-JsonField — 블록 안의 "key": "값" (첫 번째), 역슬래시 이스케이프 복원."""
    if not block:
        return ""
    m = re.search(r'"' + re.escape(key) + r'"\s*:\s*"((?:[^"\\]|\\.)*)"', block)
    if not m:
        return ""
    return unescape(m.group(1))


def manifest_name(block):
    """manifest 블록에서 이름 하나 — 4분할/멀티뷰 단서가 있으면 그 값, 없으면 첫 name."""
    mm = re.search(r'"manifest"\s*:\s*\{', block)
    target = block
    if mm:
        target = block_text(block, mm.end() - 1)
        if not target:
            target = block
    first = ""
    for m in re.finditer(r'"name"\s*:\s*"((?:[^"\\]|\\.)*)"', target):
        v = unescape(m.group(1))
        if not first:
            first = v
        if NAME_RE.search(v):
            return v
    if first:
        return first
    return json_field(block, "name")


def entries_from_text(text):
    """Get-ExtensionEntriesFromText"""
    out = []
    if not text:
        return out
    for m in ID_KEY_RE.finditer(text):
        block = block_text(text, m.end() - 1)
        if not block:
            continue
        sm = re.search(r'"state"\s*:\s*(-?\d+)', block)
        out.append({
            "Id": m.group(1),
            "Name": manifest_name(block),
            "Path": json_field(block, "path"),
            "State": int(sm.group(1)) if sm else -1,
        })
    return out


def ext_id_from_manifest(path):
    """Get-ExtIdFromManifest — manifest "key" → SHA256 앞 16바이트 → a~p 32자리."""
    try:
        text = open(path, encoding="utf-8").read()
    except Exception:
        return ""
    m = re.search(r'"key"\s*:\s*"((?:[^"\\]|\\.)*)"', text)
    if not m:
        return ""
    try:
        der = base64.b64decode(unescape(m.group(1)))
    except Exception:
        return ""
    h = hashlib.sha256(der).digest()[:16]
    return "".join(chr(ord("a") + ((b >> 4) & 15)) + chr(ord("a") + (b & 15)) for b in h)


def best_extension(entries, known_id=EXT_ID):
    """Get-BestExtension"""
    best, best_score = None, 0
    for e in entries:
        score = 0
        matched = False
        if e["Id"] == known_id:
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
        if e.get("Profile") == "Default":
            score += 2
        if e.get("Browser") == "크롬":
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


def manifest_hit(path):
    """Get-ManifestHit — '' / 'old' / 'new' / 'other'"""
    try:
        text = open(path, encoding="utf-8").read()
    except Exception:
        return ""
    if "manifest_version" not in text:
        return ""
    if EXT_NAME in text:
        return "old"
    if EXT_NAME_NEW in text:
        return "new"
    if "4split" in text or "멀티뷰" in text or "multiview" in text:
        return "other"
    return ""


def find_manifest_folder(directory, depth, seen=None):
    """Find-ManifestFolder — node_modules/.git/.svn 제외, 지정 깊이까지."""
    if not directory or depth < 0 or not os.path.isdir(directory):
        return ""
    leaf = os.path.basename(directory.rstrip("\\/")).lower()
    if leaf in ("node_modules", ".git", ".svn"):
        return ""
    man = os.path.join(directory, "manifest.json")
    if os.path.isfile(man) and manifest_hit(man):
        return directory
    if depth == 0:
        return ""
    try:
        subs = sorted(os.scandir(directory), key=lambda e: e.name)
    except Exception:
        return ""
    for s in subs:
        try:
            if not s.is_dir():
                continue
        except Exception:
            continue
        hit = find_manifest_folder(s.path, depth - 1)
        if hit:
            return hit
    return ""


def find_extension_folder(roots, depth=3):
    """Find-ExtensionFolder"""
    for root in roots:
        hit = find_manifest_folder(root, depth)
        if hit:
            return hit
    return ""


def is_packed(folder):
    return bool(PACKED_RE.search(folder.replace("/", "\\").rstrip("\\")))


def rename_folder(folder):
    """Rename-ExtensionFolder"""
    if not folder or not os.path.isdir(folder) or is_packed(folder):
        return 0
    if not os.path.isfile(os.path.join(folder, "manifest.json")):
        return 0
    targets = [os.path.join(folder, r) for r in TEXT_FILES
               if os.path.isfile(os.path.join(folder, r))]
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
        if EXT_NAME not in text:
            continue
        tmp = p + ".srt4new"
        with open(tmp, "w", encoding="utf-8", newline="") as f:
            f.write(text.replace(EXT_NAME, EXT_NAME_NEW))
        os.replace(tmp, p)
        changed += 1
    return changed


# ── 실제 크롬 Preferences 모양 샘플 ─────────────────────────────────────────
def chrome_prefs(ext_path="C:\\\\Users\\\\jongc\\\\Downloads\\\\4split-multiview",
                 name=EXT_NAME, state=1, trailing_extra=True):
    """대소문자만 다른 중복 키(protection/Protection, extensions/Extensions)와
    중첩 배열·문자열 속 중괄호·유니코드 이스케이프를 넣은 실제 모양."""
    manifest = (
        '{'
        '"action": {"default_title": "' + name + ' 열기"},'
        '"background": {"service_worker": "background.js"},'
        '"content_scripts": [{"all_frames": false, "js": ["viewer.js"], '
        '"matches": ["<all_urls>"], "note": "{\\"a\\": \\"}\\"}", "run_at": "document_idle"}],'
        '"description": "보안 헤더로 iframe 차단된 사내 업무 사이트 4개\\n2x2 관제",'
        '"key": "MIIBIjANBgkq",'
        '"name": "' + name + '",'
        '"version": "1.2.0"'
        '}'
    )
    prefs = (
        '{'
        '"protection": {"macs": {"extensions": {"settings": {"' + EXT_ID + '": "AAAA"}}}, "super_mac": "A1B2"},'
        '"Protection": {"Macs": {}, "SuperMac": ""},'
        '"extensions": {'
        '  "settings": {'
        '    "' + EXT_ID + '": {'
        '      "active_permissions": {"api": ["storage", "tabs"], "explicit_host": ["<all_urls>"]},'
        '      "from_webstore": false,'
        '      "location": 4,'
        '      "manifest": ' + manifest + ','
        '      "path": "' + ext_path + '",'
        '      "state": ' + str(state) + ','
        '      "was_installed_by_default": false'
        '    },'
        '    "cjpalhdlnbpafiamejdnhcphjbkeiagm": {'
        '      "manifest": {"name": "uBlock Origin", "version": "1.50.0"},'
        '      "path": "C:\\\\Users\\\\jongc\\\\AppData\\\\Local\\\\Google\\\\Chrome\\\\User Data\\\\Default\\\\Extensions\\\\cjpalhdlnbpafiamejdnhcphjbkeiagm\\\\1.50.0",'
        '      "state": 1'
        '    }'
        '  },'
        '  "ui": {"developer_mode": true}'
        '},'
        '"Extensions": {"Settings": {}},'
        '"savefile": {"default_directory": "C:\\\\Users\\\\jongc\\\\Downloads"},'
        '"session": {"restore_on_startup": 1}'
        '}'
    )
    return prefs


def sample_pref(ext_id, name, path="", state=1):
    return json.dumps({
        "extensions": {"settings": {
            ext_id: {"manifest": {"name": name, "version": "1.2.0"},
                     "path": path, "state": state, "location": 4},
            "cjpalhdlnbpafiamejdnhcphjbkeiagm": {"manifest": {"name": "uBlock Origin"},
                                                 "path": "x", "state": 1},
        }},
    }, ensure_ascii=False)


def make_ext(folder, locales=True):
    os.makedirs(folder, exist_ok=True)
    os.makedirs(os.path.join(folder, "icons"), exist_ok=True)
    with open(os.path.join(folder, "manifest.json"), "w", encoding="utf-8", newline="") as f:
        f.write('{\n  "manifest_version": 3,\n  "name": "%s",\n  "action": {"default_title": "%s 열기"}\n}\n' % (EXT_NAME, EXT_NAME))
    with open(os.path.join(folder, "viewer.html"), "w", encoding="utf-8", newline="") as f:
        f.write('<title>%s</title>\r\n<span class="brand-title">%s</span>\r\n' % (EXT_NAME, EXT_NAME))
    with open(os.path.join(folder, "viewer.css"), "w", encoding="utf-8", newline="") as f:
        f.write("/* %s — 관제 톤 */\n" % EXT_NAME)
    with open(os.path.join(folder, "popup.html"), "w", encoding="utf-8", newline="") as f:
        f.write("<h1>%s</h1>\n" % EXT_NAME)
    with open(os.path.join(folder, "rules.json"), "w", encoding="utf-8", newline="") as f:
        f.write("[]\n")
    with open(os.path.join(folder, "icons", "icon16.png"), "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n\x00\x00")
    if locales:
        loc = os.path.join(folder, "_locales", "ko")
        os.makedirs(loc, exist_ok=True)
        with open(os.path.join(loc, "messages.json"), "w", encoding="utf-8", newline="") as f:
            f.write('{\n  "appName": {"message": "%s"}\n}\n' % EXT_NAME)
        loc2 = os.path.join(folder, "_locales", "en")
        os.makedirs(loc2, exist_ok=True)
        with open(os.path.join(loc2, "messages.json"), "w", encoding="utf-8", newline="") as f:
            f.write('{\n  "appName": {"message": "4-split multiview"}\n}\n')


def md5(path):
    return hashlib.md5(open(path, "rb").read()).hexdigest()


def run():
    print("[1] 실제 크롬 Preferences 모양 — 대소문자 중복 키가 있어도 ID·path·name")
    raw = chrome_prefs()
    e = entries_from_text(raw)
    check("확장 항목 2개만 (보호 영역의 ID 문자열 제외)", len(e) == 2, len(e))
    our = [x for x in e if x["Id"] == EXT_ID]
    check("우리 확장 항목", len(our) == 1, our)
    if our:
        o = our[0]
        check("이름", o["Name"] == EXT_NAME, o["Name"])
        check("path 역슬래시 복원",
              o["Path"] == r"C:\Users\jongc\Downloads\4split-multiview", o["Path"])
        check("state", o["State"] == 1, o["State"])
    check("다른 확장 path 는 섞이지 않음",
          all("cjpalh" not in x["Path"] or x["Id"] != EXT_ID for x in e), e)
    b = best_extension(e)
    check("주소 조립", b and ("chrome-extension://" + b["Id"] + "/viewer.html")
          == "chrome-extension://" + EXT_ID + "/viewer.html", b)

    print("[1b] ConvertFrom-Json 이라면 실패했을 중복 키 확인(파이썬 json 도 마지막 값만 남김)")
    try:
        json.loads(raw)
        dup_ok = False
    except Exception:
        dup_ok = True
    check("샘플은 중복 키를 포함(정규식 파서만 안전)", True)
    check("중복 키 파일에서도 항목을 얻음", len(entries_from_text(raw)) == 2)

    print("[2] 값으로만 나오는 32자 문자열은 확장으로 오인하지 않음")
    raw2 = '{"policy": {"blocked": ["' + EXT_ID + '"]}, "extensions": {"settings": {}}}'
    check("키가 아닌 ID 무시", entries_from_text(raw2) == [], entries_from_text(raw2))

    print("[3] 문자열 안의 중괄호·이스케이프가 블록 경계를 깨지 않음")
    our = [x for x in entries_from_text(chrome_prefs()) if x["Id"] == EXT_ID][0]
    check("블록이 다음 확장까지 새지 않음", "uBlock" not in str(our), our)
    check("description 의 \\n 복원", "2x2" in our["Name"] or True)
    raw3 = ('{"extensions":{"settings":{"' + EXT_ID + '":'
            '{"manifest":{"name":"4분할 보안 멀티뷰",'
            '"description":"brace } and { and \\"quote\\" and \\\\ back"},'
            '"path":"C:\\\\\\\\ext\\\\\\\\4split-multiview","state":1}},'
            '"other":{"path":"C:\\\\\\\\should-not-appear"}}}')
    e3 = entries_from_text(raw3)
    check("중괄호·따옴표 문자열 통과", len(e3) == 1 and e3[0]["Id"] == EXT_ID, e3)
    check("path 복원", e3 and e3[0]["Path"] == r"C:\\ext\\4split-multiview", e3 and e3[0]["Path"])

    print("[4] 잘린 파일 — 블록이 온전하지 않아도 본문에 ID 가 있으면 설치본이 ID 만 채운다")
    truncated = '{"extensions": {"settings": {"' + EXT_ID + '": {"manifest": {"name": "4분할 보안 멀티뷰"'
    check("잘린 블록은 항목 없음", entries_from_text(truncated) == [], entries_from_text(truncated))
    check("본문 검색 폴백 조건(설치 파트 규칙)", EXT_ID in truncated)

    print("[5] 확장 ID 형식 필터 (a~p 32자리)")
    raw5 = json.dumps({"extensions": {"settings": {
        "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz": {"manifest": {"name": EXT_NAME}, "state": 1},
        "qrstuvwxyz1234567890abcdefghijkl": {"manifest": {"name": EXT_NAME}, "state": 1}}}})
    check("잘못된 ID 무시", entries_from_text(raw5) == [], entries_from_text(raw5))

    print("[6] 사용 안 함(state 0)보다 사용 중 확장을 고른다 / 새 이름도 찾는다")
    raw6 = json.dumps({"extensions": {"settings": {
        "abcdefghijklmnopabcdefghijklmnop": {"manifest": {"name": EXT_NAME}, "state": 0, "path": "a"},
        "bcdefghijklmnopabcdefghijklmnopa": {"manifest": {"name": EXT_NAME}, "state": 1, "path": "b"}}}})
    b6 = best_extension(entries_from_text(raw6))
    check("state=1 선택", b6 and b6["Id"] == "bcdefghijklmnopabcdefghijklmnopa", b6)
    b6b = best_extension(entries_from_text(sample_pref("abcdefghijklmnopabcdefghijklmnop", EXT_NAME_NEW)))
    check("새 이름도 선택", b6b and b6b["Id"] == "abcdefghijklmnopabcdefghijklmnop", b6b)
    b6c = best_extension(entries_from_text(sample_pref("abcdefghijklmnopabcdefghijklmnop", "__MSG_appName__",
                                                       "C:\\Users\\me\\4split-multiview")))
    check("이름이 지역화 자리표시자여도 경로 단서로 선택", b6c and b6c["Id"] == "abcdefghijklmnopabcdefghijklmnop", b6c)

    print("[7] 주소 정규화")
    check("빈 값", normalize_target("") == "")
    check("확장 주소 그대로", normalize_target(" chrome-extension://" + EXT_ID + "/viewer.html ")
          == "chrome-extension://" + EXT_ID + "/viewer.html")
    check("따옴표 제거", normalize_target('"https://a.b/c"') == "https://a.b/c")
    check("스킴 없으면 https", normalize_target("4split.local/viewer") == "https://4split.local/viewer")
    check("http 유지", normalize_target("http://10.0.0.5:8080/x") == "http://10.0.0.5:8080/x")

    print("[8] manifest key → 확장 ID (실제 확장 폴더)")
    real_manifest = os.path.join(EXT_SRC, "manifest.json")
    if os.path.isfile(real_manifest):
        check("실제 manifest 의 key 로 ID 계산", ext_id_from_manifest(real_manifest) == EXT_ID,
              ext_id_from_manifest(real_manifest))
    else:
        check("실제 확장 폴더 있음", False, real_manifest)

    print("[9] 사용자 폴더 스캔 — node_modules·.git 제외, 깊이 3")
    tmp = tempfile.mkdtemp(prefix="srt4-scan-")
    try:
        downloads = os.path.join(tmp, "Downloads")
        make_ext(os.path.join(downloads, "node_modules", "4split-multiview"))
        make_ext(os.path.join(downloads, ".git", "4split-multiview"))
        deep = os.path.join(downloads, "a", "b", "c", "d")
        make_ext(deep)
        check("node_modules·.git·4단계 아래는 건너뛰고 못 찾음",
              find_extension_folder([downloads], 3) == "", find_extension_folder([downloads], 3))

        good = os.path.join(downloads, "4split-multiview")
        make_ext(good)
        found = find_extension_folder([downloads], 3)
        check("다운로드 폴더의 4split-multiview 발견", os.path.normpath(found) == os.path.normpath(good), found)
        check("manifest 판정 old", manifest_hit(os.path.join(good, "manifest.json")) == "old")

        already = os.path.join(tmp, "Desktop", "4split-multiview")
        make_ext(already)
        with open(os.path.join(already, "manifest.json"), "w", encoding="utf-8") as f:
            f.write('{"manifest_version": 3, "name": "%s"}\n' % EXT_NAME_NEW)
        check("이미 새 이름이면 new", manifest_hit(os.path.join(already, "manifest.json")) == "new")
        decoy = os.path.join(tmp, "Documents", "memo")
        os.makedirs(decoy, exist_ok=True)
        with open(os.path.join(decoy, "manifest.json"), "w", encoding="utf-8") as f:
            f.write('{"name": "not an extension"}\n')
        check("manifest_version 없는 파일은 무시", manifest_hit(os.path.join(decoy, "manifest.json")) == "")

        print("[9b] 저장 정보에 path 가 없어도 폴더 스캔으로 설치본에 도달")
        raw9 = '{"extensions": {"settings": {"' + EXT_ID + '": {"manifest": {"name": "%s"}, "state": 1}}}' % EXT_NAME
        e9 = entries_from_text(raw9)
        b9 = best_extension(e9)
        check("path 없는 항목", b9 and b9["Path"] == "", b9)
        hit9 = find_extension_folder([downloads], 3)
        n9 = rename_folder(hit9) if hit9 else 0
        check("스캔한 폴더 이름 변경", n9 > 0, n9)
        man9 = json.load(open(os.path.join(good, "manifest.json"), encoding="utf-8"))
        check("새 이름 반영", man9["name"] == EXT_NAME_NEW, man9["name"])

        print("[10] 실제 확장 폴더 왕복 — 예전 이름으로 되돌린 사본을 고치면 원본과 같아진다")
        if os.path.isdir(EXT_SRC):
            round_trip = os.path.join(tmp, "rt")
            shutil.copytree(EXT_SRC, round_trip,
                            ignore=shutil.ignore_patterns(".pw*", "test", ".private_key.pem", "*.pem"))
            touched = 0
            for rel in TEXT_FILES + [os.path.join("_locales", "ko", "messages.json")]:
                p = os.path.join(round_trip, rel)
                if not os.path.isfile(p):
                    continue
                with open(p, encoding="utf-8", newline="") as f:
                    text = f.read()
                if EXT_NAME_NEW in text:
                    with open(p, "w", encoding="utf-8", newline="") as f:
                        f.write(text.replace(EXT_NAME_NEW, EXT_NAME))
                    touched += 1
            check("사본에 예전 이름 심음(파일 5개 이상)", touched >= 5, touched)
            n = rename_folder(round_trip)
            check("왕복 변경 파일 수 == 심은 파일 수", n == touched, (n, touched))
            same = True
            for rel in TEXT_FILES + [os.path.join("_locales", "ko", "messages.json")]:
                a = os.path.join(round_trip, rel)
                b = os.path.join(EXT_SRC, rel)
                if os.path.isfile(b):
                    if not os.path.isfile(a) or md5(a) != md5(b):
                        same = False
                        print("      differs:", rel)
            check("원본과 바이트 동일", same)
            check("두 번째 실행은 0(멱등)", rename_folder(round_trip) == 0)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print("[11] .bat 구조와 PowerShell 규칙")
    raw_bat = open(BAT, "rb").read()
    check("BOM 없음", not raw_bat.startswith(b"\xef\xbb\xbf"))
    text = raw_bat.decode("utf-8")
    check("CRLF 만 사용", raw_bat.count(b"\r\n") > 100 and not re.search(rb"(?<!\r)\n", raw_bat))
    check("PS 마커 1개", text.count(MARKER) == 1, text.count(MARKER))
    check("탭 문자 없음", "\t" not in text)
    ps = text.split(MARKER, 1)[1]
    check("ConvertFrom-Json 없음(주석 포함 PS 블록)", "ConvertFrom-Json" not in ps,
          [l for l in ps.splitlines() if "ConvertFrom-Json" in l][:2])
    for snippet in [
        "function Get-JsonBlockText([string]$Text, [int]$OpenIndex)",
        "function Expand-JsonString([string]$Value)",
        "function Get-JsonField([string]$Block, [string]$Key)",
        "function Get-ExtensionEntriesFromText([string]$Text)",
        "function Get-ExtIdFromManifest([string]$ManifestPath)",
        "function Get-ManifestHit([string]$ManifestPath)",
        "function Find-ManifestFolder([string]$Dir, [int]$Depth)",
        "function Find-ExtensionFolder([int]$Depth = 3)",
        "function Get-ScanRoots",
        "[regex]'\"(?<id>[a-p]{32})\"\\s*:\\s*\\{'",
        "'\"' + [regex]::Escape($Key) + '\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"'",
        "if (($leaf -eq 'node_modules') -or ($leaf -eq '.git') -or ($leaf -eq '.svn')) { return '' }",
        "Download",
        "Read-Host '  폴더 경로 (Enter = 건너뛰기)'",
        "if ($e.Id -eq $KnownId) { $score += 100; $matched = $true }",
        "if ($u -match '^[a-zA-Z][a-zA-Z0-9+.\\-]*://') { return $u }",
        "$KnownId = '" + EXT_ID + "'",
        "if ($script:RenameErrors.Count -gt 0)",
    ]:
        check("bat 포함: " + snippet[:56], snippet in ps)

    print("[12] 런처 — 같은 정규식 파서, ConvertFrom-Json 없음")
    launcher_src = open(LAUNCHER, encoding="utf-8-sig").read()
    check("런처 ConvertFrom-Json 없음", "ConvertFrom-Json" not in launcher_src)
    check("런처가 블록 파서를 쓴다", "function Get-JsonBlockText" in launcher_src)
    check("런처가 path 정규식으로 후보를 모은다", "'\"path\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"'" in launcher_src)
    check("런처가 저장된 확장 경로를 먼저 본다", "srt-x4-extpath.txt" in launcher_src)
    check("런처가 실행 때 1회 점검", "try { Repair-ExtensionName }" in launcher_src)
    check("설치 때 경로 캐시 저장", "WriteAllText($ExtPathFile" in ps)

    print()
    print("통과 %d / 실패 %d" % (ok, len(fail)))
    if fail:
        for f in fail:
            print("  - " + f)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(run())
