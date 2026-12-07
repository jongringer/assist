#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SRT×4 바탕화면 아이콘 설치 .bat 생성기 (rev 5 — ConvertFrom-Json 제거판).

rev 5 에서 바뀐 것
  · 크롬 Preferences / Secure Preferences 를 ConvertFrom-Json 으로 읽지 않는다.
    (PowerShell 5.1 은 대소문자만 다른 중복 키가 있는 실제 파일에서 예외를 던진다)
    → "확장ID": { ... } 블록을 중괄호 짝으로 잘라 내고 안의 "path"·"name" 만 정규식으로 뽑는다.
  · 그래도 못 찾으면 사용자 폴더(다운로드·바탕화면·문서·OneDrive, 3단계)에서
    manifest.json 을 직접 찾아 '4분할 보안 멀티뷰'/'4분할 SRT 멀티뷰'/'4split' 폴더를 잡는다.
  · 그래도 없으면 압축을 풀어 둔 폴더 경로를 한 번만 물어본다.
  · 콘솔 출력은 ①~⑥ 진행 상태 몇 줄로 줄인다(노란 안내문 여러 줄 없음).
  · 확장 ID 는 manifest.json 의 "key" 로도 계산한다(SHA256 → a~p 32자리) — 저장 정보를 못 읽어도 주소가 맞는다.

구성(설치 .bat 한 파일, UTF-8(BOM 없음) + CRLF):
  · 앞부분: 순수 ASCII 배치 헤더 — PowerShell 을 불러 자기 파일의 PS 블록만 잘라 실행
  · 뒷부분: '#<SRT4-PS>' 마커 뒤 PowerShell 블록
      - %LOCALAPPDATA%\\SRT-4split\\ 에
          srt-x4.ico          (아이콘, base64 내장)
          SRT-4split.ps1      (실행 런처: 크롬 새 창 → 2번 모니터 최대화, base64 내장)
          SRT-4split.cmd      (런처 호출용 배치, base64 내장)
          srt-x4-url.txt      (4분할 화면 주소 = chrome-extension://<ID>/viewer.html)
        를 풀고, 바탕화면(OneDrive 포함)에 'SRT×4.lnk' 바로가기를 만든다.
      - 설치 때 확장 폴더를 찾아 '4분할 보안 멀티뷰' → '4분할 SRT 멀티뷰' 로 안전하게(UTF-8 BOM 없음) 치환한다.
        실행 런처에도 같은 치환을 가볍게 1회 넣어, 아이콘만 다시 눌러도 이름이 맞춰진다.
"""
import base64
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FILES = os.path.join(ROOT, "files")
BUILD = os.path.join(HERE, "build")

EXT_ID = "pghgbfkhaeojiaafdpgbeiofkpnmghok"   # manifest.json 'key' 로 고정된 확장 ID
VIEWER_PATH = "viewer.html"


def b64_bytes(data, width=76):
    enc = base64.b64encode(data).decode("ascii")
    return "\n".join(enc[i:i + width] for i in range(0, len(enc), width))


def b64(path, width=76):
    with open(path, "rb") as f:
        return b64_bytes(f.read(), width)


# ──────────────────────────────────────────────────────────────────────────────
# 두 스크립트(설치·런처)가 함께 쓰는 이름
# ──────────────────────────────────────────────────────────────────────────────
CONST_PS = r"""
$ExtNameOld = '4분할 보안 멀티뷰'
$ExtNameNew = '4분할 SRT 멀티뷰'
"""


# ──────────────────────────────────────────────────────────────────────────────
# 확장 이름 치환 (설치 PowerShell·실행 런처가 함께 쓰는 블록)
#   - 대상: 확장 폴더의 manifest.json · viewer.html · popup.html · viewer.js ·
#           background.js · viewer.css · placement.js · README.md · _locales/*/messages.json
#   - 읽기 UTF-8 / 쓰기 UTF-8(BOM 없음), 문자열이 있을 때만 임시 파일 → 교체(원본 보존적)
#   - 웹스토어 설치본(...\Extensions\<id>\<version>)은 서명 검증 때문에 건드리지 않는다
# ──────────────────────────────────────────────────────────────────────────────
RENAME_PS = r"""
$script:RenameErrors = New-Object 'System.Collections.Generic.List[string]'

function Test-PackedExtensionFolder([string]$Folder) {
    if (-not $Folder) { return $true }
    $f = $Folder.TrimEnd('\')
    if ($f -match '\\Extensions\\[a-p]{32}(\\[^\\]+)?$') { return $true }
    return $false
}

function Rename-ExtensionFolder([string]$Folder) {
    if (-not $Folder) { return 0 }
    if (-not (Test-Path -LiteralPath $Folder)) { return 0 }
    if (Test-PackedExtensionFolder $Folder) { return 0 }
    if (-not (Test-Path -LiteralPath (Join-Path $Folder 'manifest.json'))) { return 0 }

    $targets = New-Object 'System.Collections.Generic.List[string]'
    foreach ($rel in @('manifest.json', 'viewer.html', 'popup.html', 'viewer.js', 'background.js', 'viewer.css', 'placement.js', 'README.md')) {
        $p = Join-Path $Folder $rel
        if (Test-Path -LiteralPath $p) { $targets.Add($p) }
    }
    $loc = Join-Path $Folder '_locales'
    if (Test-Path -LiteralPath $loc) {
        foreach ($f in @(Get-ChildItem -LiteralPath $loc -Recurse -File -Filter 'messages.json' -ErrorAction SilentlyContinue)) {
            $targets.Add($f.FullName)
        }
    }

    $enc = New-Object System.Text.UTF8Encoding($false)
    $changed = 0
    foreach ($p in $targets) {
        $text = $null
        try { $text = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8) } catch { continue }
        if ($text.IndexOf($ExtNameOld) -lt 0) { continue }
        try {
            $tmp = $p + '.srt4new'
            [System.IO.File]::WriteAllText($tmp, $text.Replace($ExtNameOld, $ExtNameNew), $enc)
            try {
                $item = Get-Item -LiteralPath $p -Force -ErrorAction Stop
                if ($item.IsReadOnly) { $item.IsReadOnly = $false }
            } catch { }
            Move-Item -LiteralPath $tmp -Destination $p -Force
            $changed++
        } catch {
            try { if (Test-Path -LiteralPath ($p + '.srt4new')) { Remove-Item -LiteralPath ($p + '.srt4new') -Force } } catch { }
            try { [void]$script:RenameErrors.Add($p + ' — ' + $_.Exception.Message) } catch { }
        }
    }
    return $changed
}
"""


# ──────────────────────────────────────────────────────────────────────────────
# 크롬/엣지 저장 정보 읽기 — ConvertFrom-Json 을 쓰지 않는 파서
#   실물 Preferences 는 수 MB 이고 대소문자만 다른 중복 키가 섞여 있어
#   PowerShell 5.1 의 ConvertFrom-Json 이 예외를 던진다.
#   → "확장ID": { ... } 블록만 중괄호 짝으로 잘라 내고(문자열 안의 중괄호는 무시)
#     그 안의 "path"·"name"·"state" 만 정규식으로 뽑는다.
# ──────────────────────────────────────────────────────────────────────────────
PREFS_PS = r"""
function Get-JsonBlockText([string]$Text, [int]$OpenIndex) {
    if (-not $Text) { return '' }
    if (($OpenIndex -lt 0) -or ($OpenIndex -ge $Text.Length)) { return '' }
    $depth = 0
    $inString = $false
    $escaped = $false
    for ($i = $OpenIndex; $i -lt $Text.Length; $i++) {
        $c = $Text[$i]
        if ($inString) {
            if ($escaped) { $escaped = $false }
            elseif ($c -eq [char]'\') { $escaped = $true }
            elseif ($c -eq [char]'"') { $inString = $false }
            continue
        }
        if ($c -eq [char]'"') { $inString = $true }
        elseif ($c -eq [char]'{') { $depth = $depth + 1 }
        elseif ($c -eq [char]'}') {
            $depth = $depth - 1
            if ($depth -le 0) { return $Text.Substring($OpenIndex, $i - $OpenIndex + 1) }
        }
    }
    return ''
}

function Expand-JsonString([string]$Value) {
    # "C:\\Users\\me\\4split" → C:\Users\me\4split
    if ([string]::IsNullOrEmpty($Value)) { return '' }
    if ($Value.IndexOf('\') -lt 0) { return $Value }
    $sb = New-Object System.Text.StringBuilder
    $i = 0
    $n = $Value.Length
    while ($i -lt $n) {
        $c = $Value[$i]
        if (($c -ne [char]'\') -or (($i + 1) -ge $n)) { [void]$sb.Append($c); $i = $i + 1; continue }
        $x = $Value[$i + 1]
        if ($x -eq [char]'\') { [void]$sb.Append('\'); $i = $i + 2 }
        elseif ($x -eq [char]'"') { [void]$sb.Append('"'); $i = $i + 2 }
        elseif ($x -eq [char]'/') { [void]$sb.Append('/'); $i = $i + 2 }
        elseif ($x -eq [char]'n') { [void]$sb.Append("`n"); $i = $i + 2 }
        elseif ($x -eq [char]'r') { [void]$sb.Append("`r"); $i = $i + 2 }
        elseif ($x -eq [char]'t') { [void]$sb.Append("`t"); $i = $i + 2 }
        elseif ($x -eq [char]'u') {
            $code = 0
            if (($i + 5) -lt $n) {
                $hex = $Value.Substring($i + 2, 4)
                $ok = [int]::TryParse($hex, [System.Globalization.NumberStyles]::HexNumber, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$code)
                if ($ok) { [void]$sb.Append([char]$code) }
            }
            $i = $i + 6
        }
        else { [void]$sb.Append($x); $i = $i + 2 }
    }
    return $sb.ToString()
}

function Get-JsonField([string]$Block, [string]$Key) {
    if (-not $Block) { return '' }
    $m = [regex]::Match($Block, '"' + [regex]::Escape($Key) + '"\s*:\s*"((?:[^"\\]|\\.)*)"')
    if (-not $m.Success) { return '' }
    return (Expand-JsonString $m.Groups[1].Value)
}

function Get-ExtensionEntriesFromText([string]$Text) {
    # "확장ID": { ... } 마다 항목 1개 (값으로만 나오는 ID 는 제외)
    $list = New-Object 'System.Collections.Generic.List[object]'
    if (-not $Text) { return $list }
    $rx = [regex]'"(?<id>[a-p]{32})"\s*:\s*\{'
    foreach ($m in $rx.Matches($Text)) {
        $id = $m.Groups['id'].Value
        $open = $m.Index + $m.Length - 1
        $block = Get-JsonBlockText $Text $open
        if (-not $block) { continue }
        $name = ''
        $names = @()
        $mm = [regex]::Match($block, '"manifest"\s*:\s*\{')
        if ($mm.Success) {
            $manifestBlock = Get-JsonBlockText $block ($mm.Index + $mm.Length - 1)
            if ($manifestBlock) { $names = @([regex]::Matches($manifestBlock, '"name"\s*:\s*"((?:[^"\\]|\\.)*)"')) }
        }
        if ($names.Count -eq 0) { $names = @([regex]::Matches($block, '"name"\s*:\s*"((?:[^"\\]|\\.)*)"')) }
        $firstName = ''
        foreach ($nm in $names) {
            $v = Expand-JsonString $nm.Groups[1].Value
            if (-not $firstName) { $firstName = $v }
            if ($v -match '4분할|멀티뷰|4split|multiview') { $name = $v; break }
        }
        if (-not $name) { $name = $firstName }
        $path = Get-JsonField $block 'path'
        $state = -1
        $sm = [regex]::Match($block, '"state"\s*:\s*(-?\d+)')
        if ($sm.Success) { try { $state = [int]$sm.Groups[1].Value } catch { $state = -1 } }
        $list.Add([pscustomobject]@{ Id = $id; Name = $name; Path = $path; State = $state })
    }
    return $list
}

function Get-ExtIdFromManifest([string]$ManifestPath) {
    # manifest.json 의 "key" → SHA256 앞 16바이트 → a~p 32자리 (크롬 확장 ID 규칙)
    if (-not $ManifestPath) { return '' }
    $text = ''
    try { $text = [System.IO.File]::ReadAllText($ManifestPath, [System.Text.Encoding]::UTF8) } catch { return '' }
    $m = [regex]::Match($text, '"key"\s*:\s*"((?:[^"\\]|\\.)*)"')
    if (-not $m.Success) { return '' }
    $key = Expand-JsonString $m.Groups[1].Value
    if (-not $key) { return '' }
    try {
        $bytes = [Convert]::FromBase64String($key)
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $hash = $sha.ComputeHash($bytes)
        $sha.Dispose()
        $sb = New-Object System.Text.StringBuilder
        for ($i = 0; $i -lt 16; $i++) {
            $v = [int]$hash[$i]
            $hi = [int][math]::Floor($v / 16)
            $lo = $v % 16
            [void]$sb.Append([char]([int][char]'a' + $hi))
            [void]$sb.Append([char]([int][char]'a' + $lo))
        }
        return $sb.ToString()
    } catch { return '' }
}
"""


# ──────────────────────────────────────────────────────────────────────────────
# 사용자 폴더에서 확장 폴더 직접 찾기 (Preferences 를 못 읽을 때의 확실한 폴백)
# ──────────────────────────────────────────────────────────────────────────────
SCAN_PS = r"""
function Get-ManifestHit([string]$ManifestPath) {
    # '' 없음 / 'old' 예전 이름 / 'new' 새 이름 / 'other' 4분할·멀티뷰 단서만
    if (-not $ManifestPath) { return '' }
    $text = ''
    try { $text = [System.IO.File]::ReadAllText($ManifestPath, [System.Text.Encoding]::UTF8) } catch { return '' }
    if ($text.IndexOf('manifest_version') -lt 0) { return '' }
    if ($text.IndexOf($ExtNameOld) -ge 0) { return 'old' }
    if ($text.IndexOf($ExtNameNew) -ge 0) { return 'new' }
    if (($text.IndexOf('4split') -ge 0) -or ($text.IndexOf('멀티뷰') -ge 0) -or ($text.IndexOf('multiview') -ge 0)) { return 'other' }
    return ''
}

function Find-ManifestFolder([string]$Dir, [int]$Depth) {
    if (-not $Dir) { return '' }
    if ($Depth -lt 0) { return '' }
    $leaf = ''
    try { $leaf = [System.IO.Path]::GetFileName($Dir.TrimEnd('\')) } catch { $leaf = '' }
    if (($leaf -eq 'node_modules') -or ($leaf -eq '.git') -or ($leaf -eq '.svn')) { return '' }
    $man = Join-Path $Dir 'manifest.json'
    try {
        if (Test-Path -LiteralPath $man) {
            if ((Get-ManifestHit $man) -ne '') { return $Dir }
        }
    } catch { }
    if ($Depth -eq 0) { return '' }
    $subs = @()
    try { $subs = @(Get-ChildItem -LiteralPath $Dir -Directory -Force -ErrorAction SilentlyContinue) } catch { $subs = @() }
    foreach ($s in $subs) {
        $hit = Find-ManifestFolder $s.FullName ($Depth - 1)
        if ($hit) { return $hit }
    }
    return ''
}

function Get-ScanRoots {
    $roots = New-Object 'System.Collections.Generic.List[string]'
    $dirs = @()
    if ($env:USERPROFILE) {
        $dirs += (Join-Path $env:USERPROFILE 'Downloads')
        $dirs += (Join-Path $env:USERPROFILE 'Desktop')
        $dirs += (Join-Path $env:USERPROFILE 'Documents')
    }
    foreach ($v in @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial)) {
        if (-not $v) { continue }
        $dirs += $v
        $dirs += (Join-Path $v 'Desktop')
        $dirs += (Join-Path $v 'Downloads')
        $dirs += (Join-Path $v 'Documents')
    }
    foreach ($d in $dirs) {
        if (-not $d) { continue }
        try { if (-not (Test-Path -LiteralPath $d)) { continue } } catch { continue }
        $full = $d
        try { $full = (Get-Item -LiteralPath $d -Force -ErrorAction Stop).FullName } catch { }
        if (-not $roots.Contains($full)) { $roots.Add($full) }
    }
    return $roots
}

function Find-ExtensionFolder([int]$Depth = 3) {
    foreach ($root in @(Get-ScanRoots)) {
        $hit = Find-ManifestFolder $root $Depth
        if ($hit) { return $hit }
    }
    return ''
}
"""


# ──────────────────────────────────────────────────────────────────────────────
# 실행 런처 (PowerShell 5.1, UTF-8 BOM 으로 저장) — 크롬 새 창 → 2번 모니터 최대화
# ──────────────────────────────────────────────────────────────────────────────
LAUNCHER = r"""# ============================================================================
#  SRT×4 — '4분할 SRT 멀티뷰' 화면을 2번 모니터에 최대화로 연다
#  주소: 같은 폴더 srt-x4-url.txt 의 첫 줄(# 주석·빈 줄 제외)
#  동작: 이미 4분할 창이 떠 있으면 그 창을 2번 모니터로 / 없으면 크롬 새 창
#        + 설치된 확장 폴더의 예전 이름('4분할 보안 멀티뷰')을 새 이름으로 1회 치환
# ============================================================================
$ErrorActionPreference = 'Stop'
$Here       = Split-Path -Parent $MyInvocation.MyCommand.Path
$UrlFile    = Join-Path $Here 'srt-x4-url.txt'
$LogFile    = Join-Path $Here 'srt-x4-last.log'
$ExtPathFile = Join-Path $Here 'srt-x4-extpath.txt'
$ExtId      = '__EXT_ID__'
$DefaultUrl = 'chrome-extension://__EXT_ID__/__VIEWER__'
__CONST_PS__
function Write-Log([string]$Text) {
    try {
        $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $Text + "`r`n"
        [System.IO.File]::AppendAllText($LogFile, $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Show-Notice([string]$Text) {
    Write-Log ('NOTICE: ' + $Text)
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [void][System.Windows.Forms.MessageBox]::Show($Text, 'SRT×4', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning)
    } catch { }
}
__RENAME_PS____PREFS_PS__
function Get-ExtFolderCandidates {
    # 빠른 경로: 설치 때 저장해 둔 확장 폴더. 없을 때만 프로필 저장 정보를 한 번 읽는다.
    $out = New-Object 'System.Collections.Generic.List[string]'
    if (Test-Path -LiteralPath $ExtPathFile) {
        try {
            $first = (Get-Content -LiteralPath $ExtPathFile -Encoding UTF8 |
                      Where-Object { $_.Trim() -ne '' } | Select-Object -First 1)
            if ($first -and (Test-Path -LiteralPath $first.Trim())) { $out.Add($first.Trim()) }
        } catch { }
    }
    if ($out.Count -gt 0) { return $out }

    $profiles = @()
    if ($env:LOCALAPPDATA) {
        $profiles += (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default')
        $profiles += (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default')
    }
    foreach ($dir in $profiles) {
        if (-not (Test-Path -LiteralPath $dir)) { continue }
        foreach ($fname in @('Secure Preferences', 'Preferences')) {
            $file = Join-Path $dir $fname
            if (-not (Test-Path -LiteralPath $file)) { continue }
            $raw = ''
            try { $raw = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8) } catch { continue }
            if (($raw.IndexOf('4분할') -lt 0) -and ($raw.IndexOf('4split') -lt 0) -and ($raw.IndexOf('multiview') -lt 0) -and ($raw.IndexOf($ExtId) -lt 0)) { continue }
            foreach ($mm in [regex]::Matches($raw, '"path"\s*:\s*"((?:[^"\\]|\\.)*)"')) {
                $path = Expand-JsonString $mm.Groups[1].Value
                if (-not $path) { continue }
                if (-not (Test-Path -LiteralPath $path)) { continue }
                if ($out.Contains($path)) { continue }
                $out.Add($path)
            }
        }
    }
    return $out
}

function Repair-ExtensionName {
    $dirs = @(Get-ExtFolderCandidates)
    $changed = 0
    $where = ''
    foreach ($dir in $dirs) {
        $n = Rename-ExtensionFolder $dir
        if ($n -gt 0) {
            $changed += $n
            if ($where -eq '') { $where = $dir }
        }
    }
    if ($changed -gt 0) {
        Write-Log ('extension name -> ' + $ExtNameNew + '  files=' + $changed + '  dir=' + $where)
        try { [System.IO.File]::WriteAllText($ExtPathFile, $where + "`r`n", (New-Object System.Text.UTF8Encoding($false))) } catch { }
        Show-Notice ("확장 이름을 '4분할 SRT 멀티뷰'로 바꿨습니다.`r`n`r`n크롬 주소창에서 chrome://extensions 를 열고 이 확장의 새로고침(↻)을 한 번 누르면 이름까지 바뀝니다.`r`n`r`n확인을 누르면 4분할 화면을 이어서 엽니다.")
    } else {
        Write-Log 'extension name already up to date (no change)'
    }
}

# ---------------------------------------------------------------- Win32 헬퍼
$Win32Source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class Srt4Win
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    private delegate bool MonitorEnumProc(IntPtr hMon, IntPtr hdc, IntPtr rect, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern int GetClassName(IntPtr hWnd, StringBuilder buf, int max);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder buf, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern bool GetMonitorInfo(IntPtr hMon, ref MONITORINFO mi);

    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

    private static List<IntPtr> _list;
    private static EnumWindowsProc _cb;
    private static string _cls;

    public static IntPtr[] WindowsOfClass(string cls)
    {
        _cls = cls;
        _list = new List<IntPtr>();
        _cb = delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            StringBuilder sb = new StringBuilder(256);
            GetClassName(h, sb, 256);
            if (string.Equals(sb.ToString(), _cls, StringComparison.OrdinalIgnoreCase)) _list.Add(h);
            return true;
        };
        EnumWindows(_cb, IntPtr.Zero);
        return _list.ToArray();
    }

    public static string Title(IntPtr h)
    {
        StringBuilder sb = new StringBuilder(512);
        GetWindowText(h, sb, 512);
        return sb.ToString();
    }

    public static int PidOf(IntPtr h)
    {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        return (int)pid;
    }

    public class Mon
    {
        public int Left, Top, Right, Bottom;
        public bool Primary;
    }

    private static List<Mon> _mons;
    private static MonitorEnumProc _mcb;

    public static Mon[] Monitors()
    {
        _mons = new List<Mon>();
        _mcb = delegate (IntPtr hMon, IntPtr hdc, IntPtr rect, IntPtr data)
        {
            MONITORINFO mi = new MONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            if (GetMonitorInfo(hMon, ref mi))
            {
                Mon m = new Mon();
                m.Left = mi.rcWork.Left;
                m.Top = mi.rcWork.Top;
                m.Right = mi.rcWork.Right;
                m.Bottom = mi.rcWork.Bottom;
                m.Primary = (mi.dwFlags & 1u) == 1u;
                _mons.Add(m);
            }
            return true;
        };
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, _mcb, IntPtr.Zero);
        return _mons.ToArray();
    }
}
'@

function Enable-Win32 {
    if (-not ('Srt4Win' -as [type])) {
        Add-Type -TypeDefinition $Win32Source -Language CSharp
    }
}

function Get-Browser {
    $chrome = New-Object 'System.Collections.Generic.List[string]'
    $edge   = New-Object 'System.Collections.Generic.List[string]'
    foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if (-not $base) { continue }
        try { $chrome.Add((Join-Path $base 'Google\Chrome\Application\chrome.exe')) } catch { }
        try { $edge.Add((Join-Path $base 'Microsoft\Edge\Application\msedge.exe')) } catch { }
    }
    foreach ($c in $chrome) {
        if (Test-Path -LiteralPath $c) {
            return [pscustomobject]@{ Exe = $c; Proc = 'chrome'; Name = '크롬' }
        }
    }
    foreach ($c in $edge) {
        if (Test-Path -LiteralPath $c) {
            return [pscustomobject]@{ Exe = $c; Proc = 'msedge'; Name = '엣지' }
        }
    }
    $roots = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths'
    )
    foreach ($leaf in @('chrome.exe', 'msedge.exe')) {
        foreach ($root in $roots) {
            $key = Join-Path $root $leaf
            if (Test-Path -LiteralPath $key) {
                $v = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).'(default)'
                if ($v -and (Test-Path -LiteralPath $v)) {
                    if ($leaf -like 'chrome*') { return [pscustomobject]@{ Exe = $v; Proc = 'chrome'; Name = '크롬' } }
                    return [pscustomobject]@{ Exe = $v; Proc = 'msedge'; Name = '엣지' }
                }
            }
        }
    }
    return [pscustomobject]@{ Exe = $null; Proc = $null; Name = $null }
}

function Get-BrowserWindows([string]$ProcName) {
    $out = New-Object 'System.Collections.Generic.List[IntPtr]'
    foreach ($h in @([Srt4Win]::WindowsOfClass('Chrome_WidgetWin_1'))) {
        $p = [Srt4Win]::PidOf($h)
        if ($p -le 0) { continue }
        $pn = ''
        try { $pn = (Get-Process -Id $p -ErrorAction Stop).ProcessName.ToLower() } catch { continue }
        if ($pn -eq $ProcName) { $out.Add($h) }
    }
    return $out.ToArray()
}

function Find-ViewerWindow([string]$ProcName) {
    foreach ($h in @(Get-BrowserWindows $ProcName)) {
        $t = [Srt4Win]::Title($h)
        if ($t -and (($t -match '4분할') -or ($t -match '멀티뷰'))) { return $h.ToInt64() }
    }
    return [long]0
}

function Get-TargetMonitor {
    $mons = @([Srt4Win]::Monitors())
    if ($mons.Count -eq 0) { return [pscustomobject]@{ Monitor = $null; OnlyOne = $true } }
    foreach ($m in $mons) {
        if (-not $m.Primary) { return [pscustomobject]@{ Monitor = $m; OnlyOne = $false } }
    }
    return [pscustomobject]@{ Monitor = $mons[0]; OnlyOne = $true }
}

function Place-OnMonitor([IntPtr]$Handle, $Monitor) {
    if ($null -eq $Monitor) { return }
    $x = [int]$Monitor.Left
    $y = [int]$Monitor.Top
    $w = [int]($Monitor.Right - $Monitor.Left)
    $h = [int]($Monitor.Bottom - $Monitor.Top)

    [void][Srt4Win]::ShowWindow($Handle, 9)                 # SW_RESTORE
    Start-Sleep -Milliseconds 120
    [void][Srt4Win]::SetWindowPos($Handle, [IntPtr]::Zero, $x, $y, $w, $h, 0x0040)   # SWP_SHOWWINDOW
    Start-Sleep -Milliseconds 180
    [void][Srt4Win]::ShowWindow($Handle, 3)                 # SW_MAXIMIZE
    Start-Sleep -Milliseconds 350

    # 최대화가 먹히지 않은 창은 작업 영역 크기로 직접 채운다
    $r = New-Object 'Srt4Win+RECT'
    $ok = $false
    try { $ok = [Srt4Win]::GetWindowRect($Handle, [ref]$r) } catch { $ok = $false }
    if (-not $ok) {
        $r = New-Object 'Srt4Win+RECT'
    }
    $rw = $r.Right - $r.Left
    $rh = $r.Bottom - $r.Top
    if (($r.Left -ne $x) -or ($r.Top -ne $y) -or ($rw -lt ($w - 6)) -or ($rh -lt ($h - 6))) {
        [void][Srt4Win]::MoveWindow($Handle, $x, $y, $w, $h, $true)
    }
    [void][Srt4Win]::SetForegroundWindow($Handle)
}

# ---------------------------------------------------------------- 실행
try {
    Write-Log ('---- start  url-file=' + $UrlFile)

    $url = $DefaultUrl
    if (Test-Path -LiteralPath $UrlFile) {
        $line = $null
        try {
            $line = (Get-Content -LiteralPath $UrlFile -Encoding UTF8 |
                     Where-Object { $_.Trim() -ne '' -and (-not $_.Trim().StartsWith('#')) } |
                     Select-Object -First 1)
        } catch { }
        if ($line) { $url = $line.Trim() }
    }
    $url = $url.Trim('"').Trim("'")
    if ($url -eq '') { $url = $DefaultUrl }
    Write-Log ('target=' + $url)

    $browser = Get-Browser
    if (-not $browser.Exe) {
        Show-Notice ("크롬(또는 엣지) 실행 파일을 찾지 못했습니다.`r`n`r`n브라우저를 설치한 뒤 다시 눌러 주세요.")
        exit 1
    }
    Write-Log ('browser=' + $browser.Name + '  ' + $browser.Exe)

    # 확장 이름(4분할 SRT 멀티뷰) — 예전 이름이 남아 있으면 여기서 한 번만 가볍게 고친다
    try { Repair-ExtensionName } catch { Write-Log ('extension rename check failed: ' + $_.Exception.Message) }

    Enable-Win32
    try { [void][Srt4Win]::SetProcessDPIAware() } catch { }

    $target = Get-TargetMonitor
    if ($target.Monitor) {
        Write-Log ('monitor work area: ' + $target.Monitor.Left + ',' + $target.Monitor.Top + '  ' + ($target.Monitor.Right - $target.Monitor.Left) + 'x' + ($target.Monitor.Bottom - $target.Monitor.Top) + '  primary=' + $target.Monitor.Primary + '  onlyOne=' + $target.OnlyOne)
    }

    # 이미 열려 있는 4분할 창이 있으면 새로 열지 않고 그 창을 2번 모니터로
    $existing = [long](Find-ViewerWindow $browser.Proc)
    if ($existing -ne 0) {
        Place-OnMonitor ([IntPtr]$existing) $target.Monitor
        Write-Log 'reused existing viewer window'
        exit 0
    }

    $before = New-Object 'System.Collections.Generic.List[long]'
    foreach ($h in @(Get-BrowserWindows $browser.Proc)) { $before.Add($h.ToInt64()) }

    $launchArgs = '--new-window "' + $url + '"'
    Start-Process -FilePath $browser.Exe -ArgumentList $launchArgs | Out-Null
    Write-Log ('launched: ' + $launchArgs)

    $handle = [IntPtr]::Zero
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        foreach ($h in @(Get-BrowserWindows $browser.Proc)) {
            if (-not $before.Contains($h.ToInt64())) { $handle = $h; break }
        }
        if ($handle.ToInt64() -ne 0) { break }
        Start-Sleep -Milliseconds 300
    }
    if ($handle.ToInt64() -eq 0) {
        Start-Sleep -Milliseconds 900
        $again = [long](Find-ViewerWindow $browser.Proc)
        if ($again -ne 0) { $handle = [IntPtr]$again }
    }
    if ($handle.ToInt64() -eq 0) {
        Show-Notice ("4분할 창을 찾지 못했습니다.`r`n`r`n브라우저는 열렸지만 창 위치를 옮기지 못했습니다. 열린 창을 2번 모니터로 끌어다 놓아 주세요.`r`n`r`n주소: " + $url)
        exit 2
    }

    Place-OnMonitor $handle $target.Monitor
    Write-Log 'placed new window'
    exit 0
}
catch {
    Show-Notice ("SRT×4 실행 중 문제가 생겼습니다.`r`n`r`n" + $_.Exception.Message)
    exit 1
}
"""

LAUNCHER = (LAUNCHER.replace("__EXT_ID__", EXT_ID)
                    .replace("__VIEWER__", VIEWER_PATH)
                    .replace("__CONST_PS__", CONST_PS)
                    .replace("__RENAME_PS__", RENAME_PS)
                    .replace("__PREFS_PS__", PREFS_PS)
                    .replace("\n", "\r\n"))

# 런처 호출용 배치 (ASCII 만) — 콘솔은 최소화해서 띄우고 바로 빠진다
RUNNER_CMD = (
    "@echo off\r\n"
    "rem ===========================================================================\r\n"
    "rem  SRT x4 - open the '4 split secure multiview' extension view on the 2nd monitor\r\n"
    "rem  Target address: srt-x4-url.txt in this folder (first line that is not a comment).\r\n"
    "rem  The real work is in SRT-4split.ps1 (window placement).\r\n"
    "rem ===========================================================================\r\n"
    "setlocal\r\n"
    'set "PS=%~dp0SRT-4split.ps1"\r\n'
    'if not exist "%PS%" goto missing\r\n'
    'start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%PS%"\r\n'
    "endlocal\r\n"
    "exit /b 0\r\n"
    ":missing\r\n"
    "echo.\r\n"
    "echo   SRT-4split.ps1 not found next to this file.\r\n"
    "echo   Run srt-x4-desktop-setup.bat once to install it again.\r\n"
    "pause >nul\r\n"
    "endlocal\r\n"
    "exit /b 1\r\n"
)


# ──────────────────────────────────────────────────────────────────────────────
# 설치 PowerShell
# ──────────────────────────────────────────────────────────────────────────────
PS_TEMPLATE = r"""
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
try { $Host.UI.RawUI.WindowTitle = 'SRT×4 바탕화면 아이콘 설치' } catch { }

__CONST_PS__
$KnownId = '__EXT_ID__'

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host ('  ' + $Text) -ForegroundColor $Color }

$Root = Join-Path $env:LOCALAPPDATA 'SRT-4split'
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$LogFile = Join-Path $Root 'srt-x4-setup-log.txt'

function Log([string]$Text) {
    # 나중에 문제가 생겼을 때 이 파일 하나만 보면 되도록 진행 상황을 남긴다
    try {
        $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $Text + "`r`n"
        [System.IO.File]::AppendAllText($LogFile, $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Step([string]$No, [string]$Label, [string]$Value, [string]$Color = 'Green') {
    Write-Host ('  ' + $No + ' ' + $Label.PadRight(9) + ' ') -NoNewline -ForegroundColor $Color
    Write-Host $Value -ForegroundColor 'White'
    Log ($No + ' ' + $Label + '  ' + $Value)
}

Write-Host ''
Write-Host '  SRT×4 설치 — 4분할 화면 아이콘 (2번 모니터)' -ForegroundColor Cyan
Write-Host ('  ' + $Root) -ForegroundColor DarkGray
Write-Host ''

function Write-B64File([string]$Path, [string]$B64) {
    $clean = ($B64 -replace '\s', '')
    [System.IO.File]::WriteAllBytes($Path, [Convert]::FromBase64String($clean))
}

# ── ① 아이콘 ────────────────────────────────────────────────────────────────
$IcoPath = Join-Path $Root 'srt-x4.ico'
$IcoB64 = @'
__ICO__
'@
Write-B64File $IcoPath $IcoB64
Step '①' '아이콘' ('srt-x4.ico  ' + [Math]::Round((Get-Item -LiteralPath $IcoPath).Length / 1024, 1) + ' KB')

# ── ② 실행 런처 ─────────────────────────────────────────────────────────────
$LauncherPs1 = Join-Path $Root 'SRT-4split.ps1'
$LauncherCmd = Join-Path $Root 'SRT-4split.cmd'
$Ps1B64 = @'
__LAUNCHER__
'@
$CmdB64 = @'
__RUNNER__
'@
Write-B64File $LauncherPs1 $Ps1B64
Write-B64File $LauncherCmd $CmdB64
Step '②' '실행 런처' 'SRT-4split.ps1 · SRT-4split.cmd'

__RENAME_PS__
__PREFS_PS__
__SCAN_PS__

$UrlFile = Join-Path $Root 'srt-x4-url.txt'
$ExtPathFile = Join-Path $Root 'srt-x4-extpath.txt'

function Get-ExtensionEntries {
    # 크롬·엣지 모든 프로필의 Preferences / Secure Preferences 에서 확장 항목을 모은다
    $list = New-Object 'System.Collections.Generic.List[object]'
    $roots = @()
    if ($env:LOCALAPPDATA) {
        $roots += [pscustomobject]@{ Path = (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'); Browser = '크롬' }
        $roots += [pscustomobject]@{ Path = (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data'); Browser = '엣지' }
    }
    foreach ($root in $roots) {
        if (-not $root.Path) { continue }
        if (-not (Test-Path -LiteralPath $root.Path)) { continue }
        $dirs = @(Get-ChildItem -LiteralPath $root.Path -Directory -Force -ErrorAction SilentlyContinue)
        foreach ($d in $dirs) {
            foreach ($fname in @('Secure Preferences', 'Preferences')) {
                $file = Join-Path $d.FullName $fname
                if (-not (Test-Path -LiteralPath $file)) { continue }
                $raw = ''
                try { $raw = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8) } catch { continue }
                if (($raw.IndexOf($KnownId) -lt 0) -and ($raw.IndexOf('4분할') -lt 0) -and ($raw.IndexOf('4split') -lt 0) -and ($raw.IndexOf('multiview') -lt 0)) { continue }
                $count = 0
                foreach ($e in @(Get-ExtensionEntriesFromText $raw)) {
                    $count++
                    $list.Add([pscustomobject]@{
                        Browser = $root.Browser
                        Profile = $d.Name
                        Id      = $e.Id
                        Name    = $e.Name
                        Path    = $e.Path
                        State   = $e.State
                        Source  = $fname
                    })
                }
                if (($count -eq 0) -and ($raw.IndexOf($KnownId) -ge 0)) {
                    $list.Add([pscustomobject]@{
                        Browser = $root.Browser
                        Profile = $d.Name
                        Id      = $KnownId
                        Name    = $ExtNameNew
                        Path    = ''
                        State   = -1
                        Source  = $fname + ' (본문)'
                    })
                }
            }
        }
    }
    return $list
}

function Get-BestExtension($Entries) {
    $best = $null
    $bestScore = 0
    foreach ($e in $Entries) {
        $score = 0
        $matched = $false
        if ($e.Id -eq $KnownId) { $score += 100; $matched = $true }
        if ($e.Name -eq $ExtNameOld) { $score += 60; $matched = $true }
        elseif ($e.Name -eq $ExtNameNew) { $score += 60; $matched = $true }
        elseif ($e.Name -match '4분할|멀티뷰|4split|multiview') { $score += 40; $matched = $true }
        if ($e.Path -match '4split|multiview') { $score += 20; $matched = $true }
        if (-not $matched) { continue }
        if ($e.State -eq 1) { $score += 5 }
        if ($e.Profile -eq 'Default') { $score += 2 }
        if ($e.Browser -eq '크롬') { $score += 1 }
        if ($score -gt $bestScore) { $bestScore = $score; $best = $e }
    }
    return $best
}

function Normalize-Target([string]$Value) {
    if ($null -eq $Value) { return '' }
    $u = $Value.Trim().Trim('"').Trim("'")
    if ($u -eq '') { return '' }
    if ($u -match '^[a-zA-Z][a-zA-Z0-9+.\-]*://') { return $u }
    return 'https://' + $u
}

# ── ③ 확장 폴더 찾기 + ④ 이름 변경 ──────────────────────────────────────────
$entries = @(Get-ExtensionEntries)
$found = Get-BestExtension $entries
Log ('chrome/edge extension entries: ' + $entries.Count + '  best=' + $(if ($found) { $found.Id + ' / ' + $found.Name } else { '(none)' }))

$targetDir = ''
$changedFiles = 0
$blockedPacked = 0

$renameDirs = New-Object 'System.Collections.Generic.List[string]'
$seen = @{}
if (Test-Path -LiteralPath $ExtPathFile) {
    try {
        $first = (Get-Content -LiteralPath $ExtPathFile -Encoding UTF8 |
                  Where-Object { $_.Trim() -ne '' } | Select-Object -First 1)
        if ($first) { $renameDirs.Add($first.Trim()) }
    } catch { }
}
foreach ($e in $entries) {
    if (-not $e.Path) { continue }
    if (Test-PackedExtensionFolder $e.Path) { continue }
    if (-not (Test-Path -LiteralPath $e.Path)) { continue }
    $k = ([string]$e.Path).TrimEnd('\').ToLower()
    if ($seen.ContainsKey($k)) { continue }
    $seen[$k] = $true
    $renameDirs.Add($e.Path)
}

foreach ($dir in $renameDirs) {
    $hit = ''
    $man = Join-Path $dir 'manifest.json'
    $exists = $false
    try { $exists = Test-Path -LiteralPath $man } catch { $exists = $false }
    if ($exists) { try { $hit = Get-ManifestHit $man } catch { $hit = '' } }
    if ($hit -eq 'old') {
        $n = Rename-ExtensionFolder $dir
        if ($n -gt 0) {
            $changedFiles += $n
            if (-not $targetDir) { $targetDir = $dir }
        } elseif (Test-PackedExtensionFolder $dir) {
            $blockedPacked++
        }
    } elseif (($hit -eq 'new') -or ($hit -eq 'other')) {
        if (-not $targetDir) { $targetDir = $dir }
    }
}

if ($changedFiles -eq 0) {
    # 저장 정보에 경로가 없거나 못 읽었을 때 — 사용자 폴더에서 manifest.json 직접 찾기
    Write-Host '  · 사용자 폴더에서 확장 폴더 찾는 중…' -ForegroundColor DarkGray
    $scanHit = ''
    try { $scanHit = Find-ExtensionFolder 3 } catch { $scanHit = '' }
    if ($scanHit) {
        $hit = ''
        $man = Join-Path $scanHit 'manifest.json'
        $exists = $false
        try { $exists = Test-Path -LiteralPath $man } catch { $exists = $false }
        if ($exists) { try { $hit = Get-ManifestHit $man } catch { $hit = '' } }
        if ($hit -eq 'old') {
            $n = Rename-ExtensionFolder $scanHit
            if ($n -gt 0) { $changedFiles += $n }
        }
        if (-not $targetDir) { $targetDir = $scanHit }
    }
}

if ($targetDir) {
    Step '③' '확장 폴더' $targetDir
} else {
    Step '③' '확장 폴더' '찾지 못함' 'Yellow'
}

if ($changedFiles -gt 0) {
    Step '④' '이름 변경' ('4분할 SRT 멀티뷰  ·  파일 ' + $changedFiles + '개')
} elseif ($targetDir) {
    Step '④' '이름 변경' '이미 4분할 SRT 멀티뷰 (바꿀 것 없음)' 'Gray'
} else {
    Step '④' '이름 변경' '건너뜀' 'Gray'
}
if ($script:RenameErrors.Count -gt 0) {
    Say ('일부 파일을 바꾸지 못했습니다(권한·잠금): ' + $script:RenameErrors[0]) 'Yellow'
}
if (($changedFiles -eq 0) -and ($blockedPacked -gt 0)) {
    Say '이 확장은 웹스토어/정책 설치본이라 파일 이름을 바꿀 수 없습니다 — 새 ZIP으로 다시 로드해 주세요.' 'Yellow'
}

if ($targetDir) {
    try { [System.IO.File]::WriteAllText($ExtPathFile, $targetDir.TrimEnd('\') + "`r`n", (New-Object System.Text.UTF8Encoding($false))) } catch { }
}
Log ('targetDir=' + $targetDir + '  changedFiles=' + $changedFiles + '  blockedPacked=' + $blockedPacked)

# ── ⑤ 주소 ──────────────────────────────────────────────────────────────────
$SavedUrl = ''
if (Test-Path -LiteralPath $UrlFile) {
    try {
        $firstUrl = (Get-Content -LiteralPath $UrlFile -Encoding UTF8 |
                     Where-Object { $_.Trim() -ne '' -and (-not $_.Trim().StartsWith('#')) } |
                     Select-Object -First 1)
        if ($firstUrl) { $SavedUrl = $firstUrl.Trim() }
    } catch { }
}

$manifestId = ''
if ($targetDir) { $manifestId = Get-ExtIdFromManifest (Join-Path $targetDir 'manifest.json') }
$extId = $manifestId
if (-not $extId) { if ($found) { $extId = [string]$found.Id } }
if (-not $extId) { $extId = $KnownId }

$defaultUrl = 'chrome-extension://' + $extId + '/viewer.html'
$knownUrl = 'chrome-extension://' + $KnownId + '/viewer.html'
if ($SavedUrl -and ($SavedUrl -ne $knownUrl)) { $defaultUrl = $SavedUrl }

$targetUrl = $defaultUrl
if (-not $found -and (-not $targetDir) -and (-not $SavedUrl)) {
    Say '확장을 자동으로 찾지 못했습니다. 주소를 직접 넣어 주세요.' 'Yellow'
    Say ('  (Enter만 누르면 예전 확장의 고정 주소: ' + $knownUrl + ')') 'DarkGray'
    $answer = ''
    try { $answer = Read-Host '  주소' } catch { $answer = '' }
    if ($answer -and $answer.Trim() -ne '') { $targetUrl = Normalize-Target $answer }
} elseif (-not $targetDir) {
    Say '압축을 풀어 둔 4split-multiview 폴더 경로를 입력하면 이름까지 바꿔 드립니다.' 'Yellow'
    $folderAns = ''
    try { $folderAns = Read-Host '  폴더 경로 (Enter = 건너뛰기)' } catch { $folderAns = '' }
    if ($folderAns -and $folderAns.Trim() -ne '') {
        $p = $folderAns.Trim().Trim('"').Trim("'")
        $p = $p -replace '^file:/+', ''
        if ($p -match 'manifest\.json$') { $p = Split-Path -Parent $p }
        if (Test-Path -LiteralPath $p) {
            $n = Rename-ExtensionFolder $p
            $changedFiles += $n
            $targetDir = $p
            if ($n -gt 0) { Step '④' '이름 변경' ('4분할 SRT 멀티뷰  ·  파일 ' + $n + '개') }
            try { [System.IO.File]::WriteAllText($ExtPathFile, $p.TrimEnd('\') + "`r`n", (New-Object System.Text.UTF8Encoding($false))) } catch { }
            $mid = Get-ExtIdFromManifest (Join-Path $p 'manifest.json')
            if ($mid) { $targetUrl = 'chrome-extension://' + $mid + '/viewer.html' }
        } else {
            Say ('  폴더를 찾을 수 없습니다: ' + $p) 'Yellow'
        }
    }
}

$targetUrl = Normalize-Target $targetUrl
if ($targetUrl -eq '') { $targetUrl = $knownUrl }
if ($targetUrl -match '^(chrome|edge|about):' -and ($targetUrl -notmatch '^chrome-extension://')) {
    Say '  chrome-extension://.../viewer.html 또는 http(s) 주소를 권합니다.' 'Yellow'
}
[System.IO.File]::WriteAllText($UrlFile, $targetUrl + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
Step '⑤' '주소' $targetUrl

# ── ⑥ 바탕화면 바로가기 'SRT×4' ────────────────────────────────────────────
function Get-DesktopDirs {
    $list = New-Object 'System.Collections.Generic.List[string]'
    $reg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
    try {
        $v = (Get-ItemProperty -Path $reg -Name 'Desktop' -ErrorAction Stop).'Desktop'
        if ($v) {
            $v = [Environment]::ExpandEnvironmentVariables([string]$v)
            if ((Test-Path -LiteralPath $v) -and (-not $list.Contains($v))) { $list.Add($v) }
        }
    } catch { }
    $cands = @()
    $cands += @([Environment]::GetFolderPath('Desktop'))
    $cands += @((Join-Path $env:USERPROFILE 'Desktop'))
    if ($env:OneDrive) { $cands += @((Join-Path $env:OneDrive 'Desktop')) }
    if ($env:OneDriveCommercial) { $cands += @((Join-Path $env:OneDriveCommercial 'Desktop')) }
    if ($env:OneDriveConsumer) { $cands += @((Join-Path $env:OneDriveConsumer 'Desktop')) }
    foreach ($p in $cands) {
        if (-not $p) { continue }
        if ((Test-Path -LiteralPath $p) -and (-not $list.Contains($p))) { $list.Add($p) }
    }
    return ,$list
}

$desktops = Get-DesktopDirs
if ($desktops.Count -eq 0) {
    Say '바탕화면 폴더를 찾지 못했습니다. 아래 파일을 바탕화면에 복사한 뒤 바로가기를 직접 만들어 주세요.' 'Yellow'
    Say ('  ' + $LauncherCmd)
    Say ('  ' + $IcoPath)
    exit 1
}

$sh = New-Object -ComObject WScript.Shell
$made = 0
$lastLnk = ''
foreach ($desk in $desktops) {
    $lnk = Join-Path $desk 'SRT×4.lnk'
    if (Test-Path -LiteralPath $lnk) {
        $old = $null
        try { $old = $sh.CreateShortcut($lnk).TargetPath } catch { }
        if ($old -and ($old -ne $LauncherCmd)) {
            $bak = Join-Path $desk 'SRT×4 (예전).lnk'
            try {
                if (Test-Path -LiteralPath $bak) { Remove-Item -LiteralPath $bak -Force }
                Move-Item -LiteralPath $lnk -Destination $bak -Force
            } catch { }
        }
    }
    $sc = $sh.CreateShortcut($lnk)
    $sc.TargetPath = $LauncherCmd
    $sc.WorkingDirectory = $Root
    $sc.IconLocation = ($IcoPath + ',0')
    $sc.Description = 'SRT×4 — 4분할 확장 화면을 2번 모니터에 최대화로 열기'
    $sc.WindowStyle = 7
    $sc.Save()
    $made++
    $lastLnk = $lnk
}
Step '⑥' '바탕화면' ($made.ToString() + '곳  ' + $lastLnk)

# 아이콘 캐시 새로 고침을 요청(탐색기)
try {
    $sig = '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);'
    $t = Add-Type -MemberDefinition $sig -Name 'ShellNotify4' -Namespace 'SRT4' -PassThru
    $t::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)
} catch { }

Write-Host ''
Log ('done. url=' + $targetUrl)
Write-Host '  설치 끝.' -ForegroundColor Cyan -NoNewline
Write-Host '  바탕화면 ‘SRT×4’ 아이콘을 두 번 누르면 4분할 화면이 2번 모니터에 뜹니다.' -ForegroundColor White
if ($changedFiles -gt 0) {
    Say '이름이 아직 예전대로 보이면 chrome://extensions 에서 이 확장의 새로고침(↻)을 한 번 누르세요.' 'Gray'
}
if ($made -gt 0 -and -not ($made -eq 1)) {
    Say ('바로가기를 만든 바탕화면 폴더: ' + $desktops.Count + '곳') 'DarkGray'
}

$tryRun = ''
try { $tryRun = Read-Host '  지금 시험 실행할까요? (y = 열기 / Enter = 나중에)' } catch { $tryRun = '' }
if ($tryRun -and $tryRun.Trim().ToLower().StartsWith('y')) {
    try {
        Start-Process -FilePath 'powershell.exe' -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $LauncherPs1 + '"') | Out-Null
    } catch {
        Say ('시험 실행 실패: ' + $_.Exception.Message) 'Yellow'
    }
}

Write-Host ''
exit 0
"""


def build():
    ico_b64 = b64(os.path.join(FILES, "srt-x4.ico"))

    launcher_bytes = b"\xef\xbb\xbf" + LAUNCHER.encode("utf-8")
    launcher_b64 = b64_bytes(launcher_bytes)
    runner_b64 = b64_bytes(RUNNER_CMD.encode("ascii"))

    os.makedirs(BUILD, exist_ok=True)
    with open(os.path.join(BUILD, "SRT-4split.ps1"), "wb") as f:
        f.write(launcher_bytes)
    with open(os.path.join(BUILD, "SRT-4split.cmd"), "wb") as f:
        f.write(RUNNER_CMD.encode("ascii"))

    header = (
        "@echo off\r\n"
        "rem ===========================================================================\r\n"
        "rem  SRT x4 - desktop shortcut installer (icon + 4-split extension view)  rev 5\r\n"
        "rem  One click: writes the icon, the launcher and the target address to\r\n"
        "rem  %LOCALAPPDATA%\\SRT-4split and creates a desktop shortcut named SRT x4.\r\n"
        "rem  Finds the 4-split extension folder (Chrome/Edge profile files are read with\r\n"
        "rem  a brace/quote scanner, never with ConvertFrom-Json) or by searching the user's\r\n"
        "rem  folders for manifest.json, then renames the old Korean name to the new one.\r\n"
        "rem  Everything after the marker line below is PowerShell (read as UTF-8).\r\n"
        "rem ===========================================================================\r\n"
        "chcp 65001 >nul\r\n"
        "setlocal\r\n"
        'set "SRT4_BAT=%~f0"\r\n'
        "title SRT x4 desktop icon setup\r\n"
        'powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:SRT4_BAT,[Text.Encoding]::UTF8); $k=\'#<SRT4\'+\'-PS>\'; $i=$t.IndexOf($k); if($i -lt 0){ Write-Host \'  payload not found\'; exit 2 }; try{ Invoke-Expression $t.Substring($i+$k.Length) }catch{ Write-Host \'\'; Write-Host (\'  [ERROR] \'+$_.Exception.Message) -ForegroundColor Red; exit 1 }"\r\n'
        "\r\n"
        'set "RC=%ERRORLEVEL%"\r\n'
        'if not "%RC%"=="0" (\r\n'
        "  echo.\r\n"
        "  echo   Something went wrong. See the message above.\r\n"
        "  echo   If it keeps failing, right-click this file and Run as administrator.\r\n"
        "  pause >nul\r\n"
        ")\r\n"
        "endlocal & exit /b %RC%\r\n"
        "#<SRT4-PS>\r\n"
    )

    ps = PS_TEMPLATE
    ps = ps.replace("__ICO__", ico_b64)
    ps = ps.replace("__LAUNCHER__", launcher_b64)
    ps = ps.replace("__RUNNER__", runner_b64)
    ps = ps.replace("__CONST_PS__", CONST_PS)
    ps = ps.replace("__RENAME_PS__", RENAME_PS)
    ps = ps.replace("__PREFS_PS__", PREFS_PS)
    ps = ps.replace("__SCAN_PS__", SCAN_PS)
    ps = ps.replace("__EXT_ID__", EXT_ID)

    text = header + ps.replace("\r\n", "\n").replace("\n", "\r\n")
    out = os.path.join(FILES, "srt-x4-desktop-setup.bat")
    with open(out, "wb") as f:
        f.write(text.encode("utf-8"))
    print("launcher ps1:", len(launcher_bytes), "bytes")
    print("launcher cmd:", len(RUNNER_CMD.encode("ascii")), "bytes")
    print("bat:", out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    build()
